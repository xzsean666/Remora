use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use base64::Engine;
use tauri::State;
use crate::commands::git::{exec_git_command_with_reconnect, parse_gh_auth_status, parse_git_commit_line};
use crate::core::{build_proxy_export_cmd, shell_quote, shell_quote_path, validate_git_ref, AppError, Result};
use crate::AppState;

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrCommitStatus {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date_relative: String,
    /// "pending" | "patch_merged" | "pr_merged"
    pub cherry_status: String,
    pub is_pushed: bool,
    pub merged_pr_number: Option<u64>,
    pub merged_pr_url: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrInfo {
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: String,
    pub state: String,
    pub is_draft: bool,
    pub base_ref: String,
    pub head_ref: String,
    pub merged_at: Option<String>,
    pub commit_shas: Vec<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrPreviewResult {
    pub current_branch: String,
    pub target_base_branch: String,
    pub default_base_branch: String,
    pub available_base_branches: Vec<String>,
    pub is_github_repo: bool,
    pub remote_url: Option<String>,
    pub gh_installed: bool,
    pub gh_active_account: Option<String>,
    pub has_uncommitted_changes: bool,
    pub has_remote_head_branch: bool,
    pub unpushed_count: u32,
    pub has_net_diff: bool,
    pub fetch_warning: Option<String>,
    pub commits: Vec<GitPrCommitStatus>,
    pub open_pr: Option<GitPrInfo>,
    #[serde(default)]
    pub other_open_prs: Vec<GitPrInfo>,
    pub merged_prs: Vec<GitPrInfo>,
    pub pr_template: Option<String>,
    pub diff_stat: String,
    pub diff_patch: String,
    pub commit_log: String,
    pub error: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrActionResult {
    pub action: String,
    pub pushed: bool,
    pub pr: GitPrInfo,
}

#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RawGhCommit {
    #[serde(default, alias = "sha")]
    oid: String,
}

#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RawGhPr {
    #[serde(default)]
    number: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    is_draft: bool,
    #[serde(default)]
    base_ref_name: String,
    #[serde(default)]
    head_ref_name: String,
    #[serde(default)]
    merged_at: Option<String>,
    #[serde(default)]
    commits: Vec<RawGhCommit>,
}

impl From<RawGhPr> for GitPrInfo {
    fn from(raw: RawGhPr) -> Self {
        let commit_shas = raw
            .commits
            .into_iter()
            .map(|c| c.oid.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        GitPrInfo {
            number: raw.number,
            title: raw.title,
            body: raw.body,
            url: raw.url,
            state: raw.state,
            is_draft: raw.is_draft,
            base_ref: raw.base_ref_name,
            head_ref: raw.head_ref_name,
            merged_at: raw.merged_at.filter(|s| !s.trim().is_empty()),
            commit_shas,
        }
    }
}

fn empty_pr_preview_error(msg: impl Into<String>) -> GitPrPreviewResult {
    GitPrPreviewResult {
        current_branch: String::new(),
        target_base_branch: String::new(),
        default_base_branch: String::new(),
        available_base_branches: Vec::new(),
        is_github_repo: false,
        remote_url: None,
        gh_installed: false,
        gh_active_account: None,
        has_uncommitted_changes: false,
        has_remote_head_branch: false,
        unpushed_count: 0,
        has_net_diff: false,
        fetch_warning: None,
        commits: Vec::new(),
        open_pr: None,
        other_open_prs: Vec::new(),
        merged_prs: Vec::new(),
        pr_template: None,
        diff_stat: String::new(),
        diff_patch: String::new(),
        commit_log: String::new(),
        error: Some(msg.into()),
    }
}

fn build_remote_proxy_prefix(state: &AppState, server_id: &str) -> String {
    let server_cfg = state.storage.get_server(server_id).ok().flatten();
    let proxy = server_cfg.as_ref().and_then(|s| s.remote_proxy.as_deref());
    let no_proxy = server_cfg.as_ref().and_then(|s| s.remote_no_proxy.as_deref());
    match build_proxy_export_cmd(proxy, no_proxy) {
        Some((export_cmd, _)) => format!("{export_cmd}\n"),
        None => String::new(),
    }
}

pub fn normalize_base_branch_input(branch: &str) -> Result<String> {
    let trimmed = branch.trim();
    let stripped = trimmed.strip_prefix("origin/").unwrap_or(trimmed);
    validate_git_ref(stripped)
}

pub fn is_github_remote_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("github.com") || lower.contains("github.")
}

pub fn parse_gh_pr_list_json(raw_json: &str) -> Vec<GitPrInfo> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() || !trimmed.starts_with('[') {
        return Vec::new();
    }
    serde_json::from_str::<Vec<RawGhPr>>(trimmed)
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.number > 0)
        .map(GitPrInfo::from)
        .collect()
}

pub fn parse_gh_single_pr_json(raw_json: &str) -> Option<GitPrInfo> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str::<RawGhPr>(trimmed)
        .ok()
        .filter(|p| p.number > 0)
        .map(GitPrInfo::from)
}

pub fn extract_pr_number_from_url(url: &str) -> Option<u64> {
    let marker = "/pull/";
    let idx = url.rfind(marker)?;
    let tail = &url[idx + marker.len()..];
    let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u64>().ok()
}

const KNOWN_PR_SECTIONS: &[&str] = &[
    "PR_ERR",
    "FETCH_WARN",
    "CUR_BRANCH",
    "REMOTE_URL",
    "REMOTE_BRANCHES",
    "LOCAL_BRANCHES",
    "GH_INSTALLED",
    "GH_ACCOUNT",
    "GH_AUTH_STATUS",
    "GH_REPO_OK",
    "DEFAULT_BASE",
    "TARGET_BASE",
    "DIRTY",
    "HAS_REMOTE_HEAD",
    "UNPUSHED_SHAS",
    "HAS_NET_DIFF",
    "CHERRY",
    "COMMITS",
    "GH_PRS",
    "PR_TEMPLATE",
    "DIFF_STAT",
    "DIFF_PATCH",
    "COMMIT_LOG",
];

fn parse_section_header<'a>(line: &'a str, marker_prefix: &str) -> Option<&'a str> {
    let trimmed = line.trim();
    let inner = trimmed.strip_prefix("===")?.strip_suffix("===")?;
    let name = if marker_prefix.is_empty() {
        inner
    } else {
        inner.strip_prefix(marker_prefix)?
    };
    if KNOWN_PR_SECTIONS.contains(&name) {
        Some(name)
    } else {
        None
    }
}

pub fn parse_pr_preview_output(output: &str) -> GitPrPreviewResult {
    parse_pr_preview_output_with_marker(output, "")
}

pub fn parse_pr_preview_output_with_marker(output: &str, marker_prefix: &str) -> GitPrPreviewResult {
    let mut sections: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut current_section = "";
    for line in output.lines() {
        if let Some(sec_name) = parse_section_header(line, marker_prefix) {
            current_section = sec_name;
            continue;
        }
        if !current_section.is_empty() {
            sections.entry(current_section).or_default().push(line);
        }
    }

    let get_joined = |key: &str| -> String {
        sections
            .get(key)
            .map(|lines| lines.join("\n"))
            .unwrap_or_default()
    };
    let get_first = |key: &str| -> String {
        sections
            .get(key)
            .and_then(|lines| lines.iter().map(|s| s.trim()).find(|s| !s.is_empty()))
            .unwrap_or("")
            .to_string()
    };

    let pr_err = get_joined("PR_ERR").trim().to_string();
    if !pr_err.is_empty() {
        return empty_pr_preview_error(pr_err);
    }

    let current_branch = get_first("CUR_BRANCH");
    if current_branch.is_empty() || current_branch == "HEAD" {
        return empty_pr_preview_error("当前处于 detached HEAD 状态，请先切换到具体分支后再创建 PR");
    }

    let target_base_branch = get_first("TARGET_BASE");
    let default_base_branch = {
        let d = get_first("DEFAULT_BASE");
        if d.is_empty() {
            target_base_branch.clone()
        } else {
            d
        }
    };

    let remote_url = {
        let u = get_first("REMOTE_URL");
        if u.is_empty() {
            None
        } else {
            Some(u)
        }
    };

    let mut available_base_branches = Vec::new();
    let mut seen_branches = HashSet::new();
    for line in sections.get("REMOTE_BRANCHES").into_iter().flatten() {
        let t = line.trim();
        if t.is_empty() || t.contains(" -> ") {
            continue;
        }
        let clean = t.strip_prefix("origin/").unwrap_or(t).trim();
        if !clean.is_empty() && clean != "HEAD" && seen_branches.insert(clean.to_string()) {
            available_base_branches.push(clean.to_string());
        }
    }
    if available_base_branches.is_empty() {
        for line in sections.get("LOCAL_BRANCHES").into_iter().flatten() {
            let clean = line.trim().trim_start_matches('*').trim();
            if !clean.is_empty() && seen_branches.insert(clean.to_string()) {
                available_base_branches.push(clean.to_string());
            }
        }
    }

    let gh_installed = get_first("GH_INSTALLED") == "1";
    let gh_auth_parsed = parse_gh_auth_status(&get_joined("GH_AUTH_STATUS"));
    let gh_active_account = {
        let acc = get_first("GH_ACCOUNT");
        if !acc.is_empty() {
            Some(acc)
        } else {
            gh_auth_parsed.active_account
        }
    };
    let gh_repo_ok = get_first("GH_REPO_OK") == "1";
    let is_github_repo = gh_repo_ok
        || remote_url
            .as_deref()
            .is_some_and(is_github_remote_url);

    let has_uncommitted_changes = get_first("DIRTY") == "1";
    let has_remote_head_branch = get_first("HAS_REMOTE_HEAD") == "1";
    let has_net_diff = get_first("HAS_NET_DIFF") == "1";
    let fetch_warning = {
        let w = get_joined("FETCH_WARN").trim().to_string();
        if w.is_empty() {
            None
        } else {
            Some(w)
        }
    };

    let unpushed_shas: HashSet<String> = sections
        .get("UNPUSHED_SHAS")
        .into_iter()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // Parse `git cherry "$BASE_REF" HEAD`: '+' pending, '-' equivalent patch already in base
    let mut cherry_map: HashMap<String, &str> = HashMap::new();
    for line in sections.get("CHERRY").into_iter().flatten() {
        let trimmed = line.trim();
        if let Some(sha) = trimmed.strip_prefix("- ") {
            cherry_map.insert(sha.trim().to_string(), "patch_merged");
        } else if let Some(sha) = trimmed.strip_prefix("+ ") {
            cherry_map.insert(sha.trim().to_string(), "pending");
        }
    }

    let all_prs = parse_gh_pr_list_json(&get_joined("GH_PRS"));
    let open_pr = all_prs
        .iter()
        .find(|p| p.state.eq_ignore_ascii_case("OPEN") && p.base_ref == target_base_branch)
        .cloned();

    let other_open_prs: Vec<GitPrInfo> = all_prs
        .iter()
        .filter(|p| p.state.eq_ignore_ascii_case("OPEN") && p.base_ref != target_base_branch)
        .cloned()
        .collect();

    let merged_prs: Vec<GitPrInfo> = all_prs
        .into_iter()
        .filter(|p| p.state.eq_ignore_ascii_case("MERGED"))
        .collect();

    // Map commit SHAs from merged PRs (prefer PRs targeting the selected base branch)
    let mut merged_sha_to_pr: HashMap<String, (u64, String)> = HashMap::new();
    for pr in merged_prs.iter().filter(|p| p.base_ref == target_base_branch) {
        for sha in &pr.commit_shas {
            merged_sha_to_pr
                .entry(sha.clone())
                .or_insert_with(|| (pr.number, pr.url.clone()));
        }
    }
    for pr in merged_prs.iter().filter(|p| p.base_ref != target_base_branch) {
        for sha in &pr.commit_shas {
            merged_sha_to_pr
                .entry(sha.clone())
                .or_insert_with(|| (pr.number, pr.url.clone()));
        }
    }

    let mut commits = Vec::new();
    for line in sections.get("COMMITS").into_iter().flatten() {
        if let Some(info) = parse_git_commit_line(line) {
            let (cherry_status, merged_pr_number, merged_pr_url) =
                if let Some((pr_num, pr_url)) = merged_sha_to_pr.get(&info.hash) {
                    (
                        "pr_merged".to_string(),
                        Some(*pr_num),
                        Some(pr_url.clone()),
                    )
                } else if cherry_map.get(&info.hash).copied() == Some("patch_merged") {
                    ("patch_merged".to_string(), None, None)
                } else {
                    ("pending".to_string(), None, None)
                };

            let is_pushed = has_remote_head_branch && !unpushed_shas.contains(&info.hash);
            commits.push(GitPrCommitStatus {
                hash: info.hash,
                short_hash: info.short_hash,
                subject: info.subject,
                author: info.author,
                date_relative: info.date_relative,
                cherry_status,
                is_pushed,
                merged_pr_number,
                merged_pr_url,
            });
        }
    }

    let unpushed_count = if has_remote_head_branch {
        unpushed_shas.len() as u32
    } else {
        commits
            .iter()
            .filter(|c| c.cherry_status == "pending")
            .count() as u32
    };

    let clean_utf8_tail = |s: String| -> String {
        s.trim().trim_end_matches('\u{FFFD}').trim_end().to_string()
    };

    let pr_template = {
        let tpl = clean_utf8_tail(get_joined("PR_TEMPLATE"));
        if tpl.is_empty() {
            None
        } else {
            Some(tpl)
        }
    };

    GitPrPreviewResult {
        current_branch,
        target_base_branch,
        default_base_branch,
        available_base_branches,
        is_github_repo,
        remote_url,
        gh_installed,
        gh_active_account,
        has_uncommitted_changes,
        has_remote_head_branch,
        unpushed_count,
        has_net_diff,
        fetch_warning,
        commits,
        open_pr,
        other_open_prs,
        merged_prs,
        pr_template,
        diff_stat: clean_utf8_tail(get_joined("DIFF_STAT")),
        diff_patch: clean_utf8_tail(get_joined("DIFF_PATCH")),
        commit_log: clean_utf8_tail(get_joined("COMMIT_LOG")),
        error: None,
    }
}

#[tauri::command]
pub async fn git_get_pr_preview(
    server_id: String,
    repo_path: String,
    base_branch: Option<String>,
    do_fetch: Option<bool>,
    strict_base: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrPreviewResult> {
    let explicit_base = match base_branch.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(b) => Some(normalize_base_branch_input(b)?),
        None => None,
    };
    let quoted_path = shell_quote_path(&repo_path);
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let should_fetch = do_fetch.unwrap_or(true);
    let is_strict_base = strict_base.unwrap_or(true);
    let sec_marker = format!("REMORA_PR_{}_", uuid::Uuid::new_v4().simple());

    let fetch_block = if should_fetch {
        format!(
            r#"FETCH_OUT=$(git fetch --prune origin 2>&1)
if [ $? -ne 0 ]; then
    echo "==={m}FETCH_WARN==="
    printf "%s\n" "$FETCH_OUT"
fi"#,
            m = sec_marker
        )
    } else {
        String::new()
    };

    let explicit_base_assign = match explicit_base {
        Some(ref b) => format!("EXPLICIT_BASE={}", shell_quote(b)),
        None => "EXPLICIT_BASE=\"\"".to_string(),
    };
    let strict_base_flag = if is_strict_base { "1" } else { "0" };

    let cmd = format!(
        r#"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "==={m}PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" != "true" ]; then
    echo "==={m}PR_ERR==="
    echo "当前目录不是有效的 Git 仓库"
    exit 0
fi

{fetch_block}

CUR_B=$(git branch --show-current 2>/dev/null || git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
if [ -z "$CUR_B" ] || [ "$CUR_B" = "HEAD" ]; then
    echo "==={m}PR_ERR==="
    echo "当前处于 detached HEAD 状态，请先切换到具体分支后再发起 PR"
    exit 0
fi

echo "==={m}CUR_BRANCH==="
printf "%s\n" "$CUR_B"

REMOTE_URL=$(git remote get-url origin 2>/dev/null || echo "")
echo "==={m}REMOTE_URL==="
printf "%s\n" "$REMOTE_URL"

echo "==={m}REMOTE_BRANCHES==="
git branch -r --no-color 2>/dev/null || true

echo "==={m}LOCAL_BRANCHES==="
git branch --list --no-color 2>/dev/null || true

GH_INSTALLED=0
GH_REPO_OK=0
GH_ACCOUNT=""
GH_DEFAULT_BASE=""
if command -v gh >/dev/null 2>&1; then
    GH_INSTALLED=1
    GH_ACCOUNT=$(gh api user --jq .login 2>/dev/null || echo "")
    GH_DEFAULT_BASE=$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null || echo "")
    if [ -n "$GH_DEFAULT_BASE" ]; then
        GH_REPO_OK=1
    fi
fi

echo "==={m}GH_INSTALLED==="
echo "$GH_INSTALLED"
echo "==={m}GH_ACCOUNT==="
printf "%s\n" "$GH_ACCOUNT"
echo "==={m}GH_AUTH_STATUS==="
if [ "$GH_INSTALLED" = "1" ]; then
    gh auth status 2>&1 || true
fi
echo "==={m}GH_REPO_OK==="
echo "$GH_REPO_OK"

GIT_SYM_HEAD=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo "")
GIT_SYM_HEAD=${{GIT_SYM_HEAD#origin/}}

DEFAULT_BASE="$GH_DEFAULT_BASE"
if [ -z "$DEFAULT_BASE" ]; then
    DEFAULT_BASE="$GIT_SYM_HEAD"
fi
if [ -z "$DEFAULT_BASE" ]; then
    for cand in main master develop dev; do
        if git rev-parse --verify "refs/remotes/origin/$cand" >/dev/null 2>&1 || git rev-parse --verify "refs/heads/$cand" >/dev/null 2>&1; then
            DEFAULT_BASE="$cand"
            break
        fi
    done
fi
if [ -z "$DEFAULT_BASE" ]; then
    DEFAULT_BASE=$(git branch -r --no-color 2>/dev/null | grep -v ' -> ' | sed 's/^[[:space:]]*origin\///' | grep -Fxv "$CUR_B" | head -n 1)
fi

{explicit_base_assign}
STRICT_BASE="{strict_base_flag}"
TARGET_BASE="$EXPLICIT_BASE"
if [ -z "$TARGET_BASE" ]; then
    TARGET_BASE="$DEFAULT_BASE"
fi
if [ -z "$TARGET_BASE" ]; then
    echo "==={m}PR_ERR==="
    echo "无法自动识别目标分支，请先 fetch 远程分支或新建目标分支"
    exit 0
fi

BASE_REF=""
if git rev-parse --verify "refs/remotes/origin/$TARGET_BASE" >/dev/null 2>&1; then
    BASE_REF="origin/$TARGET_BASE"
elif git rev-parse --verify "refs/heads/$TARGET_BASE" >/dev/null 2>&1; then
    BASE_REF="$TARGET_BASE"
elif [ "$STRICT_BASE" = "0" ] && [ -n "$DEFAULT_BASE" ] && [ "$DEFAULT_BASE" != "$TARGET_BASE" ]; then
    TARGET_BASE="$DEFAULT_BASE"
    if git rev-parse --verify "refs/remotes/origin/$TARGET_BASE" >/dev/null 2>&1; then
        BASE_REF="origin/$TARGET_BASE"
    elif git rev-parse --verify "refs/heads/$TARGET_BASE" >/dev/null 2>&1; then
        BASE_REF="$TARGET_BASE"
    fi
fi

if [ -z "$BASE_REF" ]; then
    echo "==={m}PR_ERR==="
    printf "未找到目标分支 %s（本地及 origin 均不存在）\n" "$TARGET_BASE"
    exit 0
fi

echo "==={m}DEFAULT_BASE==="
printf "%s\n" "$DEFAULT_BASE"
echo "==={m}TARGET_BASE==="
printf "%s\n" "$TARGET_BASE"

echo "==={m}DIRTY==="
if [ -n "$(git status --porcelain=v1 2>/dev/null)" ]; then echo "1"; else echo "0"; fi

HAS_REMOTE_HEAD=0
if git rev-parse --verify "refs/remotes/origin/$CUR_B" >/dev/null 2>&1; then
    HAS_REMOTE_HEAD=1
fi
echo "==={m}HAS_REMOTE_HEAD==="
echo "$HAS_REMOTE_HEAD"

echo "==={m}UNPUSHED_SHAS==="
if [ "$HAS_REMOTE_HEAD" = "1" ]; then
    git rev-list "origin/$CUR_B..HEAD" 2>/dev/null || true
fi

echo "==={m}HAS_NET_DIFF==="
if git diff --quiet "$BASE_REF...HEAD" 2>/dev/null; then echo "0"; else echo "1"; fi

echo "==={m}CHERRY==="
git cherry "$BASE_REF" HEAD 2>/dev/null || true

echo "==={m}COMMITS==="
git log --no-merges --format="%H%x09%h%x09%s%x09%an%x09%cr" "$BASE_REF..HEAD" -n 80 2>/dev/null || true

echo "==={m}GH_PRS==="
if [ "$GH_INSTALLED" = "1" ]; then
    gh pr list --head "$CUR_B" --state all --limit 20 --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt,commits 2>/dev/null || echo "[]"
else
    echo "[]"
fi

echo "==={m}PR_TEMPLATE==="
for tpl in .github/pull_request_template.md .github/PULL_REQUEST_TEMPLATE.md docs/pull_request_template.md; do
    if [ -f "$tpl" ]; then
        head -c 3000 "$tpl"
        echo ""
        break
    fi
done

echo "==={m}DIFF_STAT==="
git -c core.quotepath=false diff --stat=120 "$BASE_REF...HEAD" 2>/dev/null | head -c 4000 || true
echo ""

echo "==={m}DIFF_PATCH==="
CODE_DIFF=$(git -c core.quotepath=false diff "$BASE_REF...HEAD" -- . ':!pnpm-lock.yaml' ':!package-lock.json' ':!Cargo.lock' ':!yarn.lock' ':!bun.lockb' ':!*.lock' ':!*.md' ':!*.mdx' 2>/dev/null | head -c 16000 || true)
DOC_DIFF=$(git -c core.quotepath=false diff "$BASE_REF...HEAD" -- '*.md' '*.mdx' 2>/dev/null | head -c 4000 || true)
if [ -n "$CODE_DIFF" ] || [ -n "$DOC_DIFF" ]; then
    {{
        if [ -n "$CODE_DIFF" ]; then printf "%s\n" "$CODE_DIFF"; fi
        if [ -n "$DOC_DIFF" ]; then printf "%s\n" "$DOC_DIFF"; fi
    }} | head -c 18000 || true
else
    (git -c core.quotepath=false diff "$BASE_REF...HEAD" -- . ':!pnpm-lock.yaml' ':!package-lock.json' ':!Cargo.lock' ':!yarn.lock' ':!bun.lockb' ':!*.lock' 2>/dev/null || git -c core.quotepath=false diff "$BASE_REF...HEAD" 2>/dev/null) | head -c 18000 || true
fi
echo ""

echo "==={m}COMMIT_LOG==="
git log --no-merges --format="%h %s%n%b" "$BASE_REF..HEAD" -n 40 2>/dev/null | head -c 4000 || true
echo ""
"#,
        m = sec_marker,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        fetch_block = fetch_block,
        explicit_base_assign = explicit_base_assign,
        strict_base_flag = strict_base_flag,
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    Ok(parse_pr_preview_output_with_marker(&output, &sec_marker))
}

pub fn build_create_or_update_pr_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    valid_base: &str,
    trimmed_title: &str,
    body: &str,
    is_draft: bool,
    should_push: bool,
    existing_pr_number: Option<u64>,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    let quoted_base = shell_quote(valid_base);
    let b64_title = base64::prelude::BASE64_STANDARD.encode(trimmed_title.as_bytes());
    let b64_body = base64::prelude::BASE64_STANDARD.encode(body.trim_end().as_bytes());

    let push_block = if should_push {
        r##"PUSH_OUT=$(git push 2>&1)
PUSH_CODE=$?
if [ $PUSH_CODE -ne 0 ] && printf "%s" "$PUSH_OUT" | grep -qiE "no upstream|set-upstream"; then
    PUSH_OUT=$(git push -u origin HEAD 2>&1)
    PUSH_CODE=$?
fi
if [ $PUSH_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "推送分支失败:\n%s\n" "$PUSH_OUT"
    exit 0
fi
echo "===REMORA_PUSHED=1===""##
    } else {
        r##"echo "===REMORA_PUSHED=0===""##
    };

    let pr_exec_block = match existing_pr_number {
        Some(pr_num) => format!(
            r##"PR_OUT=$(gh pr edit {pr_num} --base {base} --title "$PR_TITLE" --body-file "$PR_BODY_FILE" 2>&1)
PR_CODE=$?
if [ $PR_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$PR_OUT"
    exit 0
fi
echo "===REMORA_PR_JSON==="
gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt 2>/dev/null || echo "{{}}""##,
            pr_num = pr_num,
            base = quoted_base,
        ),
        None => {
            let draft_flag = if is_draft { " --draft" } else { "" };
            format!(
                r##"PR_OUT=$(gh pr create --base {base} --head "$CUR_B" --title "$PR_TITLE" --body-file "$PR_BODY_FILE"{draft_flag} 2>&1)
PR_CODE=$?
if [ $PR_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$PR_OUT"
    exit 0
fi
PR_URL=$(printf "%s\n" "$PR_OUT" | grep -Eo 'https?://[^[:space:]]+/pull/[0-9]+' | tail -n 1)
echo "===REMORA_PR_URL==="
printf "%s\n" "$PR_OUT"
echo "===REMORA_PR_JSON==="
gh pr view "${{PR_URL:-$CUR_B}}" --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt 2>/dev/null || echo "{{}}""##,
                base = quoted_base,
                draft_flag = draft_flag,
            )
        }
    };

    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
CUR_B=$(git branch --show-current 2>/dev/null || git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
if [ -z "$CUR_B" ] || [ "$CUR_B" = "HEAD" ]; then
    echo "===REMORA_PR_ERR==="
    echo "当前处于 detached HEAD 状态，无法发起 PR"
    exit 0
fi
if [ "$CUR_B" = {base} ]; then
    echo "===REMORA_PR_ERR==="
    echo "当前分支与目标分支相同，无法创建 PR"
    exit 0
fi

{push_block}

decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
PR_TITLE=$(printf '%s' "{b64_title}" | decode_b64)
PR_BODY_FILE=$(mktemp)
trap 'rm -f "$PR_BODY_FILE"' EXIT
printf '%s' "{b64_body}" | decode_b64 > "$PR_BODY_FILE"

{pr_exec_block}
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        base = quoted_base,
        push_block = push_block,
        b64_title = b64_title,
        b64_body = b64_body,
        pr_exec_block = pr_exec_block,
    )
}

pub fn parse_pr_action_output(
    output: &str,
    valid_base: &str,
    trimmed_title: &str,
    trimmed_body: &str,
    is_draft: bool,
    existing_pr_number: Option<u64>,
) -> Result<GitPrActionResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "PR 操作失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    let raw_trimmed = output.trim();
    if existing_pr_number.is_none() && !output.contains("===REMORA_PR_URL===") {
        let msg = if raw_trimmed.is_empty() {
            "PR 创建命令未正常完成，未收到远端输出".to_string()
        } else {
            format!("PR 创建命令未正常完成:\n{}", raw_trimmed)
        };
        return Err(AppError::Internal(msg));
    }
    if !output.contains("===REMORA_PR_JSON===") {
        let msg = if raw_trimmed.is_empty() {
            "PR 操作未返回结果标记".to_string()
        } else {
            format!("PR 操作未返回有效结果:\n{}", raw_trimmed)
        };
        return Err(AppError::Internal(msg));
    }

    let pushed = output.contains("===REMORA_PUSHED=1===");
    let pr_json = output
        .split("===REMORA_PR_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();

    let pr = if let Some(parsed) = parse_gh_single_pr_json(pr_json) {
        parsed
    } else {
        let pr_url_section = output
            .split("===REMORA_PR_URL===")
            .nth(1)
            .and_then(|s| s.split("===REMORA_PR_JSON===").next())
            .unwrap_or("");
        let fallback_url = pr_url_section
            .lines()
            .rev()
            .map(str::trim)
            .find(|l| l.starts_with("http") && extract_pr_number_from_url(l).is_some())
            .or_else(|| {
                pr_url_section
                    .lines()
                    .map(str::trim)
                    .find(|l| l.starts_with("http"))
            })
            .unwrap_or("")
            .to_string();
        let pr_number = existing_pr_number
            .or_else(|| extract_pr_number_from_url(&fallback_url))
            .unwrap_or(0);

        if pr_number == 0 {
            let detail = pr_url_section.trim();
            return Err(AppError::Internal(if detail.is_empty() {
                "未能确认 Pull Request 是否创建成功，未返回 PR 编号或链接".to_string()
            } else {
                format!("未能解析 Pull Request 结果:\n{}", detail)
            }));
        }

        GitPrInfo {
            number: pr_number,
            title: trimmed_title.to_string(),
            body: trimmed_body.to_string(),
            url: fallback_url,
            state: "OPEN".to_string(),
            is_draft,
            base_ref: valid_base.to_string(),
            head_ref: String::new(),
            merged_at: None,
            commit_shas: Vec::new(),
        }
    };

    Ok(GitPrActionResult {
        action: if existing_pr_number.is_some() {
            "updated".to_string()
        } else {
            "created".to_string()
        },
        pushed,
        pr,
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn gh_create_or_update_pr(
    server_id: String,
    repo_path: String,
    base_branch: String,
    title: String,
    body: String,
    draft: Option<bool>,
    auto_push: Option<bool>,
    existing_pr_number: Option<u64>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrActionResult> {
    let valid_base = normalize_base_branch_input(&base_branch)?;
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err(AppError::InvalidArgument("PR 标题不能为空".to_string()));
    }

    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let should_push = auto_push.unwrap_or(true);
    let is_draft = draft.unwrap_or(false);
    let cmd = build_create_or_update_pr_cmd(
        &proxy_prefix,
        &repo_path,
        &valid_base,
        trimmed_title,
        &body,
        is_draft,
        should_push,
        existing_pr_number,
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(45),
        &state,
        Some(&app),
    )
    .await?;

    parse_pr_action_output(
        &output,
        &valid_base,
        trimmed_title,
        body.trim_end(),
        is_draft,
        existing_pr_number,
    )
}

pub fn build_close_pr_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    pr_number: u64,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
CLOSE_OUT=$(gh pr close {pr_num} 2>&1)
CLOSE_CODE=$?
if [ $CLOSE_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$CLOSE_OUT"
    exit 0
fi
echo "===REMORA_PR_CLOSED=1==="
echo "===REMORA_PR_JSON==="
gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt 2>/dev/null || echo "{{}}"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        pr_num = pr_number,
    )
}

pub fn parse_close_pr_output(output: &str, pr_number: u64) -> Result<GitPrActionResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            format!("关闭 PR #{} 失败", pr_number)
        } else {
            err_detail.to_string()
        }));
    }

    let raw_trimmed = output.trim();
    if !output.contains("===REMORA_PR_CLOSED=1===") || !output.contains("===REMORA_PR_JSON===") {
        let msg = if raw_trimmed.is_empty() {
            format!("关闭 PR #{} 命令未正常完成，未收到远端输出", pr_number)
        } else {
            format!("关闭 PR #{} 命令未正常完成:\n{}", pr_number, raw_trimmed)
        };
        return Err(AppError::Internal(msg));
    }

    let pr_json = output
        .split("===REMORA_PR_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();

    let pr = parse_gh_single_pr_json(pr_json).unwrap_or_else(|| GitPrInfo {
        number: pr_number,
        title: String::new(),
        body: String::new(),
        url: String::new(),
        state: "CLOSED".to_string(),
        is_draft: false,
        base_ref: String::new(),
        head_ref: String::new(),
        merged_at: None,
        commit_shas: Vec::new(),
    });

    Ok(GitPrActionResult {
        action: "closed".to_string(),
        pushed: false,
        pr,
    })
}

#[tauri::command]
pub async fn gh_close_pr(
    server_id: String,
    repo_path: String,
    pr_number: u64,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrActionResult> {
    if pr_number == 0 {
        return Err(AppError::InvalidArgument("无效的 PR 编号".to_string()));
    }

    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_close_pr_cmd(&proxy_prefix, &repo_path, pr_number);

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    parse_close_pr_output(&output, pr_number)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_pr_preview_detects_cherry_and_squash_merged_commits() {
        let sample = r#"===CUR_BRANCH===
feat/ai-pr
===REMOTE_URL===
https://github.com/xzsean666/Remora.git
===REMOTE_BRANCHES===
  origin/HEAD -> origin/main
  origin/main
  origin/feat/ai-pr
===LOCAL_BRANCHES===
* feat/ai-pr
  main
===GH_INSTALLED===
1
===GH_ACCOUNT===
xzsean666
===GH_REPO_OK===
1
===DEFAULT_BASE===
main
===TARGET_BASE===
main
===DIRTY===
0
===HAS_REMOTE_HEAD===
1
===UNPUSHED_SHAS===
3333333333333333333333333333333333333333
===HAS_NET_DIFF===
1
===CHERRY===
- 1111111111111111111111111111111111111111
+ 2222222222222222222222222222222222222222
+ 3333333333333333333333333333333333333333
===COMMITS===
3333333333333333333333333333333333333333	3333333	feat: add pr modal	alice	5 mins ago
2222222222222222222222222222222222222222	2222222	feat: squashed earlier	alice	1 hour ago
1111111111111111111111111111111111111111	1111111	fix: rebased patch	alice	2 hours ago
===GH_PRS===
[
  {
    "number": 42,
    "title": "Previous squash PR",
    "body": "body",
    "url": "https://github.com/xzsean666/Remora/pull/42",
    "state": "MERGED",
    "isDraft": false,
    "baseRefName": "main",
    "headRefName": "feat/ai-pr",
    "mergedAt": "2026-12-10T01:00:00Z",
    "commits": [
      { "oid": "2222222222222222222222222222222222222222" }
    ]
  }
]
===PR_TEMPLATE===
## Summary
===DIFF_STAT===
 src/App.tsx | 12 ++++++++++--
===DIFF_PATCH===
+console.log("pr");
===COMMIT_LOG===
3333333 feat: add pr modal
"#;

        let res = parse_pr_preview_output(sample);
        assert!(res.error.is_none());
        assert_eq!(res.current_branch, "feat/ai-pr");
        assert_eq!(res.target_base_branch, "main");
        assert_eq!(res.default_base_branch, "main");
        assert_eq!(res.available_base_branches, vec!["main", "feat/ai-pr"]);
        assert!(res.is_github_repo);
        assert!(res.gh_installed);
        assert_eq!(res.gh_active_account.as_deref(), Some("xzsean666"));
        assert_eq!(res.unpushed_count, 1);
        assert!(res.has_net_diff);
        assert_eq!(res.commits.len(), 3);

        // Commit 3333: pending & unpushed
        assert_eq!(res.commits[0].cherry_status, "pending");
        assert!(!res.commits[0].is_pushed);
        assert_eq!(res.commits[0].merged_pr_number, None);

        // Commit 2222: detected via gh merged PR commits (Squash & Merge)
        assert_eq!(res.commits[1].cherry_status, "pr_merged");
        assert!(res.commits[1].is_pushed);
        assert_eq!(res.commits[1].merged_pr_number, Some(42));
        assert_eq!(
            res.commits[1].merged_pr_url.as_deref(),
            Some("https://github.com/xzsean666/Remora/pull/42")
        );

        // Commit 1111: detected via git cherry '-' (Rebase / Cherry-pick)
        assert_eq!(res.commits[2].cherry_status, "patch_merged");
        assert!(res.commits[2].is_pushed);
        assert_eq!(res.pr_template.as_deref(), Some("## Summary"));
        assert_eq!(res.merged_prs.len(), 1);
        assert!(res.open_pr.is_none());
    }

    #[test]
    fn test_parse_pr_preview_detached_head_error() {
        let sample = "===PR_ERR===\n当前处于 detached HEAD 状态\n";
        let res = parse_pr_preview_output(sample);
        assert_eq!(res.error.as_deref(), Some("当前处于 detached HEAD 状态"));
    }

    #[test]
    fn test_extract_pr_number_and_normalize_base() {
        assert_eq!(
            extract_pr_number_from_url("https://github.com/xzsean666/Remora/pull/128\n"),
            Some(128)
        );
        assert_eq!(normalize_base_branch_input("origin/main").unwrap(), "main");
        assert!(normalize_base_branch_input("--bad-flag").is_err());
    }

    #[test]
    fn test_pr_preview_marker_prevents_diff_delimiter_hijack_and_matches_open_pr_by_base() {
        let m = "REMORA_PR_TEST_";
        let sample = format!(
            "==={m}CUR_BRANCH===\nfeat/x\n\
             ==={m}DEFAULT_BASE===\nmain\n\
             ==={m}TARGET_BASE===\ndevelop\n\
             ==={m}GH_INSTALLED===\n1\n\
             ==={m}GH_PRS===\n[\
               {{\"number\":10,\"title\":\"PR to main\",\"body\":\"b\",\"url\":\"https://github.com/a/b/pull/10\",\"state\":\"OPEN\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"feat/x\",\"commits\":[]}}\
             ]\n\
             ==={m}DIFF_PATCH===\n ===CUR_BRANCH===\n ===PR_ERR===\n hijacked!\n+real diff line\n"
        );

        let res = parse_pr_preview_output_with_marker(&sample, m);
        assert!(res.error.is_none());
        assert_eq!(res.current_branch, "feat/x");
        assert_eq!(res.target_base_branch, "develop");
        // Must NOT match PR #10 targeting `main` when target base is `develop`
        assert!(res.open_pr.is_none());
        assert_eq!(res.other_open_prs.len(), 1);
        assert_eq!(res.other_open_prs[0].number, 10);
        assert!(res.diff_patch.contains("===CUR_BRANCH==="));
        assert!(res.diff_patch.contains("===PR_ERR==="));
    }

    #[test]
    fn test_build_create_or_update_pr_cmd_quotes_and_flags() {
        for should_push in [false, true] {
            for is_draft in [false, true] {
                for existing in [None, Some(42)] {
                    let cmd = build_create_or_update_pr_cmd(
                        "export http_proxy='http://127.0.0.1:1080'\n",
                        "/ssd0/ems/soneium-portal/soneium-portal",
                        "main",
                        "feat: add lookup",
                        "## Verification\n- test",
                        is_draft,
                        should_push,
                        existing,
                    );

                    if should_push {
                        assert!(cmd.contains("echo \"===REMORA_PUSHED=1===\""));
                    } else {
                        assert!(cmd.contains("echo \"===REMORA_PUSHED=0===\""));
                    }
                    if existing.is_none() && is_draft {
                        assert!(cmd.contains(" --draft"));
                    }
                    if cfg!(unix) {
                        let status = std::process::Command::new("bash")
                            .arg("-n")
                            .arg("-c")
                            .arg(&cmd)
                            .status()
                            .expect("failed to run bash -n");
                        assert!(
                            status.success(),
                            "bash -n failed for push={should_push}, draft={is_draft}, existing={existing:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn test_parse_pr_action_output_rejects_unconfirmed_or_zero_pr() {
        // Simulates bash syntax error or aborted script with no REMORA markers
        let err = parse_pr_action_output(
            "bash: -c: line 28: unexpected EOF while looking for matching `\"'\n",
            "main",
            "feat: x",
            "body",
            false,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("PR 创建命令未正常完成"));

        // Simulates REMORA_PR_URL + empty JSON + no URL (must NOT return PR #0)
        let err_zero = parse_pr_action_output(
            "===REMORA_PUSHED=0===\n===REMORA_PR_URL===\n===REMORA_PR_JSON===\n{}\n",
            "main",
            "feat: x",
            "body",
            true,
            None,
        )
        .unwrap_err();
        assert!(err_zero.to_string().contains("未能确认 Pull Request 是否创建成功"));

        // Valid JSON creation succeeds
        let ok_json = parse_pr_action_output(
            "===REMORA_PUSHED=0===\n===REMORA_PR_URL===\nhttps://github.com/org/repo/pull/17\n===REMORA_PR_JSON===\n{\"number\":17,\"title\":\"feat: x\",\"body\":\"body\",\"url\":\"https://github.com/org/repo/pull/17\",\"state\":\"OPEN\",\"isDraft\":true,\"baseRefName\":\"main\",\"headRefName\":\"dev\",\"mergedAt\":null}\n",
            "main",
            "feat: x",
            "body",
            true,
            None,
        )
        .unwrap();
        assert_eq!(ok_json.action, "created");
        assert!(!ok_json.pushed);
        assert_eq!(ok_json.pr.number, 17);
        assert!(ok_json.pr.is_draft);

        // Fallback to PR_URL when gh pr view returns {}
        let ok_fallback = parse_pr_action_output(
            "===REMORA_PUSHED=1===\n===REMORA_PR_URL===\nhttps://github.com/org/repo/pull/18\n===REMORA_PR_JSON===\n{}\n",
            "main",
            "feat: x",
            "body",
            false,
            None,
        )
        .unwrap();
        assert_eq!(ok_fallback.action, "created");
        assert!(ok_fallback.pushed);
        assert_eq!(ok_fallback.pr.number, 18);
        assert_eq!(ok_fallback.pr.url, "https://github.com/org/repo/pull/18");
    }

    #[test]
    fn test_build_and_parse_close_pr_cmd() {
        let cmd = build_close_pr_cmd(
            "export http_proxy='http://127.0.0.1:1080'\n",
            "/ssd0/ems/soneium-portal/soneium-portal",
            8,
        );
        assert!(cmd.contains("gh pr close 8"));
        assert!(cmd.contains("===REMORA_PR_CLOSED=1==="));
        if cfg!(unix) {
            let status = std::process::Command::new("bash")
                .arg("-n")
                .arg("-c")
                .arg(&cmd)
                .status()
                .expect("failed to run bash -n");
            assert!(status.success(), "bash -n failed for close_pr cmd");
        }

        let err = parse_close_pr_output("===REMORA_PR_ERR===\nPull request #8 is already closed", 8)
            .unwrap_err();
        assert!(err.to_string().contains("already closed"));

        let unconfirmed = parse_close_pr_output("unexpected exit", 8).unwrap_err();
        assert!(unconfirmed.to_string().contains("关闭 PR #8 命令未正常完成"));

        let ok = parse_close_pr_output(
            "===REMORA_PR_CLOSED=1===\n===REMORA_PR_JSON===\n{\"number\":8,\"title\":\"feat: wallet\",\"body\":\"b\",\"url\":\"https://github.com/org/repo/pull/8\",\"state\":\"CLOSED\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"dev\",\"mergedAt\":null}\n",
            8,
        )
        .unwrap();
        assert_eq!(ok.action, "closed");
        assert!(!ok.pushed);
        assert_eq!(ok.pr.number, 8);
        assert_eq!(ok.pr.state, "CLOSED");
    }
}
