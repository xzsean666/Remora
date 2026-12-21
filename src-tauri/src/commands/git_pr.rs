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

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitOpenPrSummary {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub is_draft: bool,
    pub base_ref: String,
    pub head_ref: String,
    pub author_login: String,
    pub created_at: String,
    pub updated_at: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub mergeable: String,
    pub review_decision: String,
    pub viewer_review_state: Option<String>,
    pub is_review_requested: bool,
    pub ci_status: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitOpenPrListResult {
    pub is_github_repo: bool,
    pub gh_installed: bool,
    pub gh_active_account: Option<String>,
    pub prs: Vec<GitOpenPrSummary>,
    pub error: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrChangedFile {
    pub path: String,
    pub additions: u64,
    pub deletions: u64,
    pub status: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrReviewItem {
    pub author_login: String,
    pub state: String,
    pub body: String,
    pub submitted_at: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrCommentItem {
    pub id: String,
    pub author_login: String,
    pub body: String,
    pub created_at: String,
    pub url: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrCommitItem {
    pub oid: String,
    pub short_oid: String,
    pub message_headline: String,
    pub author_login: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrReviewThreadComment {
    pub id: String,
    pub database_id: Option<u64>,
    pub author_login: String,
    pub body: String,
    pub created_at: String,
    pub url: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrReviewThread {
    pub id: String,
    pub is_resolved: bool,
    pub is_outdated: bool,
    pub path: String,
    pub line: Option<u64>,
    pub original_line: Option<u64>,
    pub diff_side: String,
    pub comments: Vec<GitPrReviewThreadComment>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitPrInlineCommentInput {
    pub path: String,
    pub line: u64,
    pub side: Option<String>,
    pub body: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrResolveThreadResult {
    pub thread_id: String,
    pub is_resolved: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrReplyThreadResult {
    pub thread_id: String,
    pub comment: GitPrReviewThreadComment,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrDetailResult {
    pub summary: GitOpenPrSummary,
    pub body: String,
    pub gh_active_account: Option<String>,
    pub files: Vec<GitPrChangedFile>,
    pub commits: Vec<GitPrCommitItem>,
    pub reviews: Vec<GitPrReviewItem>,
    #[serde(default)]
    pub review_threads: Vec<GitPrReviewThread>,
    #[serde(default)]
    pub comments: Vec<GitPrCommentItem>,
    pub diff_patch: String,
    pub diff_truncated: bool,
    pub error: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrReviewSubmitResult {
    pub pr_number: u64,
    pub event: String,
    pub pr: Option<GitPrInfo>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitPrMergeResult {
    pub pr_number: u64,
    pub method: String,
    pub pr: Option<GitPrInfo>,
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

fn parse_section_header_from<'a>(
    line: &'a str,
    marker_prefix: &str,
    allowed: &[&str],
) -> Option<&'a str> {
    let trimmed = line.trim();
    let inner = trimmed.strip_prefix("===")?.strip_suffix("===")?;
    let name = if marker_prefix.is_empty() {
        inner
    } else {
        inner.strip_prefix(marker_prefix)?
    };
    if allowed.contains(&name) {
        Some(name)
    } else {
        None
    }
}

fn split_marked_sections<'a>(
    output: &'a str,
    marker_prefix: &str,
    allowed: &[&str],
) -> HashMap<&'a str, Vec<&'a str>> {
    let mut sections: HashMap<&'a str, Vec<&'a str>> = HashMap::new();
    let mut current_section = "";
    for line in output.lines() {
        if let Some(sec_name) = parse_section_header_from(line, marker_prefix, allowed) {
            current_section = sec_name;
            continue;
        }
        if !current_section.is_empty() {
            sections.entry(current_section).or_default().push(line);
        }
    }
    sections
}

fn parse_section_header<'a>(line: &'a str, marker_prefix: &str) -> Option<&'a str> {
    parse_section_header_from(line, marker_prefix, KNOWN_PR_SECTIONS)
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

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhUser {
    #[serde(default)]
    login: String,
    #[serde(default)]
    name: String,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhReviewRequest {
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhReview {
    #[serde(default)]
    author: Option<RawGhUser>,
    #[serde(default)]
    state: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    submitted_at: String,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhIssueComment {
    #[serde(default)]
    id: String,
    #[serde(default)]
    author: Option<RawGhUser>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    url: String,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhStatusCheck {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    state: Option<String>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhPrFile {
    #[serde(default)]
    path: String,
    #[serde(default)]
    additions: u64,
    #[serde(default)]
    deletions: u64,
    #[serde(default)]
    change_type: String,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhDetailCommit {
    #[serde(default)]
    oid: String,
    #[serde(default)]
    message_headline: String,
    #[serde(default)]
    authors: Vec<RawGhUser>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhRichPr {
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
    author: Option<RawGhUser>,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    additions: u64,
    #[serde(default)]
    deletions: u64,
    #[serde(default)]
    changed_files: u64,
    #[serde(default)]
    mergeable: String,
    #[serde(default)]
    review_decision: String,
    #[serde(default)]
    review_requests: Vec<RawGhReviewRequest>,
    #[serde(default)]
    reviews: Vec<RawGhReview>,
    #[serde(default)]
    comments: Vec<RawGhIssueComment>,
    #[serde(default)]
    status_check_rollup: Vec<RawGhStatusCheck>,
    #[serde(default)]
    files: Vec<RawGhPrFile>,
    #[serde(default)]
    commits: Vec<RawGhDetailCommit>,
}

fn compute_ci_status(checks: &[RawGhStatusCheck]) -> String {
    if checks.is_empty() {
        return "none".to_string();
    }
    let mut has_pending = false;
    for chk in checks {
        let conclusion = chk
            .conclusion
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        let status = chk
            .status
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        let state = chk
            .state
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();

        if matches!(
            conclusion.as_str(),
            "FAILURE" | "TIMED_OUT" | "STARTUP_FAILURE" | "ACTION_REQUIRED" | "CANCELLED"
        ) || matches!(state.as_str(), "FAILURE" | "ERROR")
        {
            return "failure".to_string();
        }
        if (!status.is_empty() && status != "COMPLETED")
            || matches!(state.as_str(), "PENDING" | "EXPECTED")
        {
            has_pending = true;
        }
    }
    if has_pending {
        "pending".to_string()
    } else {
        "success".to_string()
    }
}

fn compute_viewer_review_state(
    reviews: &[RawGhReview],
    active_account: Option<&str>,
) -> Option<String> {
    let viewer = active_account?.trim();
    if viewer.is_empty() {
        return None;
    }
    let mut latest_strong: Option<String> = None;
    let mut has_comment = false;
    for rev in reviews {
        let login = rev
            .author
            .as_ref()
            .map(|u| u.login.trim())
            .unwrap_or("");
        if !login.eq_ignore_ascii_case(viewer) {
            continue;
        }
        let state = rev.state.trim().to_ascii_uppercase();
        if state.is_empty() || state == "PENDING" {
            continue;
        }
        if matches!(state.as_str(), "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED") {
            latest_strong = Some(state);
        } else if state == "COMMENTED" {
            has_comment = true;
        }
    }
    match latest_strong {
        Some(s) if s == "DISMISSED" => {
            if has_comment {
                Some("COMMENTED".to_string())
            } else {
                None
            }
        }
        Some(s) => Some(s),
        None if has_comment => Some("COMMENTED".to_string()),
        None => None,
    }
}

fn raw_rich_pr_to_summary(
    raw: &RawGhRichPr,
    active_account: Option<&str>,
) -> GitOpenPrSummary {
    let author_login = raw
        .author
        .as_ref()
        .map(|a| a.login.trim().to_string())
        .unwrap_or_default();
    let is_review_requested = active_account
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(|viewer| {
            raw.review_requests.iter().any(|req| {
                req.login
                    .as_deref()
                    .or(req.name.as_deref())
                    .map(|l| l.trim().eq_ignore_ascii_case(viewer))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    let changed_files = if raw.changed_files > 0 {
        raw.changed_files
    } else {
        raw.files.len() as u64
    };

    GitOpenPrSummary {
        number: raw.number,
        title: raw.title.clone(),
        url: raw.url.clone(),
        state: raw.state.clone(),
        is_draft: raw.is_draft,
        base_ref: raw.base_ref_name.clone(),
        head_ref: raw.head_ref_name.clone(),
        author_login,
        created_at: raw.created_at.clone(),
        updated_at: raw.updated_at.clone(),
        additions: raw.additions,
        deletions: raw.deletions,
        changed_files,
        mergeable: raw.mergeable.clone(),
        review_decision: raw.review_decision.clone(),
        viewer_review_state: compute_viewer_review_state(&raw.reviews, active_account),
        is_review_requested,
        ci_status: compute_ci_status(&raw.status_check_rollup),
    }
}

const KNOWN_OPEN_PR_LIST_SECTIONS: &[&str] = &[
    "PR_ERR",
    "REMOTE_URL",
    "GH_INSTALLED",
    "GH_ACCOUNT",
    "GH_REPO_OK",
    "OPEN_PRS_JSON",
];

pub fn build_list_open_prs_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    limit: u32,
    marker_prefix: &str,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    let safe_limit = limit.clamp(1, 100);
    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "==={m}PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" != "true" ]; then
    echo "==={m}PR_ERR==="
    echo "当前目录不是有效的 Git 仓库"
    exit 0
fi

REMOTE_URL=$(git remote get-url origin 2>/dev/null || echo "")
echo "==={m}REMOTE_URL==="
printf "%s\n" "$REMOTE_URL"

GH_INSTALLED=0
GH_REPO_OK=0
GH_ACCOUNT=""
if command -v gh >/dev/null 2>&1; then
    GH_INSTALLED=1
    GH_ACCOUNT=$(gh api user --jq .login 2>/dev/null || echo "")
    if gh repo view --json name >/dev/null 2>&1; then
        GH_REPO_OK=1
    fi
fi

echo "==={m}GH_INSTALLED==="
echo "$GH_INSTALLED"
echo "==={m}GH_ACCOUNT==="
printf "%s\n" "$GH_ACCOUNT"
echo "==={m}GH_REPO_OK==="
echo "$GH_REPO_OK"

echo "==={m}OPEN_PRS_JSON==="
if [ "$GH_INSTALLED" = "1" ] && [ "$GH_REPO_OK" = "1" ]; then
    LIST_OUT=$(gh pr list --state open --limit {limit} --json number,title,url,state,isDraft,baseRefName,headRefName,author,createdAt,updatedAt,additions,deletions,changedFiles,mergeable,reviewDecision,reviewRequests,reviews,statusCheckRollup 2>/dev/null)
    if [ $? -ne 0 ] || [ -z "$LIST_OUT" ]; then
        LIST_OUT=$(gh pr list --state open --limit {limit} --json number,title,url,state,isDraft,baseRefName,headRefName,author,createdAt,updatedAt,reviewRequests,reviews 2>/dev/null || echo "[]")
    fi
    printf "%s\n" "$LIST_OUT"
else
    echo "[]"
fi
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        limit = safe_limit,
        m = marker_prefix,
    )
}

pub fn parse_list_open_prs_output_with_marker(
    output: &str,
    marker_prefix: &str,
) -> GitOpenPrListResult {
    let sections = split_marked_sections(output, marker_prefix, KNOWN_OPEN_PR_LIST_SECTIONS);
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
        return GitOpenPrListResult {
            is_github_repo: false,
            gh_installed: false,
            gh_active_account: None,
            prs: Vec::new(),
            error: Some(pr_err),
        };
    }

    let gh_installed = get_first("GH_INSTALLED") == "1";
    let gh_repo_ok = get_first("GH_REPO_OK") == "1";
    let remote_url = get_first("REMOTE_URL");
    let is_github_repo = gh_repo_ok || (!remote_url.is_empty() && is_github_remote_url(&remote_url));
    let gh_active_account = {
        let a = get_first("GH_ACCOUNT");
        if a.is_empty() { None } else { Some(a) }
    };

    let raw_json = get_joined("OPEN_PRS_JSON").trim().to_string();
    let prs = if raw_json.starts_with('[') {
        serde_json::from_str::<Vec<RawGhRichPr>>(&raw_json)
            .unwrap_or_default()
            .into_iter()
            .filter(|p| p.number > 0)
            .map(|p| raw_rich_pr_to_summary(&p, gh_active_account.as_deref()))
            .collect()
    } else {
        Vec::new()
    };

    GitOpenPrListResult {
        is_github_repo,
        gh_installed,
        gh_active_account,
        prs,
        error: None,
    }
}

#[tauri::command]
pub async fn gh_list_open_prs(
    server_id: String,
    repo_path: String,
    limit: Option<u32>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitOpenPrListResult> {
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let sec_marker = format!("REMORA_PRL_{}_", uuid::Uuid::new_v4().simple());
    let cmd = build_list_open_prs_cmd(
        &proxy_prefix,
        &repo_path,
        limit.unwrap_or(50),
        &sec_marker,
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    Ok(parse_list_open_prs_output_with_marker(&output, &sec_marker))
}

const KNOWN_PR_DETAIL_SECTIONS: &[&str] = &[
    "PR_ERR",
    "GH_ACCOUNT",
    "PR_DETAIL_JSON",
    "PR_THREADS_JSON",
    "PR_DIFF_TRUNCATED",
    "PR_DIFF_PATCH",
];

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhThreadCommentNode {
    #[serde(default)]
    id: String,
    #[serde(default)]
    database_id: Option<u64>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    author: Option<RawGhUser>,
}

#[derive(serde::Deserialize, Debug, Default)]
struct RawGhThreadCommentsConn {
    #[serde(default)]
    nodes: Vec<RawGhThreadCommentNode>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhReviewThreadNode {
    #[serde(default)]
    id: String,
    #[serde(default)]
    is_resolved: bool,
    #[serde(default)]
    is_outdated: bool,
    #[serde(default)]
    path: String,
    #[serde(default)]
    line: Option<u64>,
    #[serde(default)]
    original_line: Option<u64>,
    #[serde(default)]
    diff_side: Option<String>,
    #[serde(default)]
    comments: Option<RawGhThreadCommentsConn>,
}

#[derive(serde::Deserialize, Debug, Default)]
struct RawGhReviewThreadsConn {
    #[serde(default)]
    nodes: Vec<RawGhReviewThreadNode>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhGraphqlPrThreads {
    #[serde(default)]
    review_threads: Option<RawGhReviewThreadsConn>,
}

#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct RawGhGraphqlRepoThreads {
    #[serde(default)]
    pull_request: Option<RawGhGraphqlPrThreads>,
}

#[derive(serde::Deserialize, Debug, Default)]
struct RawGhGraphqlDataThreads {
    #[serde(default)]
    repository: Option<RawGhGraphqlRepoThreads>,
}

#[derive(serde::Deserialize, Debug, Default)]
struct RawGhGraphqlThreadsResponse {
    #[serde(default)]
    data: Option<RawGhGraphqlDataThreads>,
}

fn parse_review_threads_json(raw_json: &str) -> Vec<GitPrReviewThread> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return Vec::new();
    }
    let Ok(parsed) = serde_json::from_str::<RawGhGraphqlThreadsResponse>(trimmed) else {
        return Vec::new();
    };
    let nodes = parsed
        .data
        .and_then(|d| d.repository)
        .and_then(|r| r.pull_request)
        .and_then(|pr| pr.review_threads)
        .map(|conn| conn.nodes)
        .unwrap_or_default();

    nodes
        .into_iter()
        .filter(|t| !t.id.trim().is_empty())
        .map(|t| {
            let comments = t
                .comments
                .map(|c| c.nodes)
                .unwrap_or_default()
                .into_iter()
                .map(|cm| GitPrReviewThreadComment {
                    id: cm.id,
                    database_id: cm.database_id,
                    author_login: cm
                        .author
                        .map(|a| a.login.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "unknown".to_string()),
                    body: cm.body,
                    created_at: cm.created_at,
                    url: cm.url,
                })
                .collect();

            GitPrReviewThread {
                id: t.id,
                is_resolved: t.is_resolved,
                is_outdated: t.is_outdated,
                path: t.path,
                line: t.line,
                original_line: t.original_line,
                diff_side: t
                    .diff_side
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| s == "LEFT" || s == "RIGHT")
                    .unwrap_or_else(|| "RIGHT".to_string()),
                comments,
            }
        })
        .collect()
}

pub fn build_get_pr_detail_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    pr_number: u64,
    marker_prefix: &str,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "==={m}PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "==={m}PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi

GH_ACCOUNT=$(gh api user --jq .login 2>/dev/null || echo "")
echo "==={m}GH_ACCOUNT==="
printf "%s\n" "$GH_ACCOUNT"

PR_JSON=$(gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,author,createdAt,updatedAt,additions,deletions,changedFiles,mergeable,reviewDecision,reviewRequests,reviews,comments,commits,files,statusCheckRollup 2>&1)
PR_CODE=$?
if [ $PR_CODE -ne 0 ]; then
    PR_JSON_FALLBACK=$(gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,author,createdAt,updatedAt,reviewRequests,reviews,comments,commits,files 2>&1)
    if [ $? -ne 0 ]; then
        PR_JSON_FALLBACK=$(gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,author,createdAt,updatedAt,reviewRequests,reviews,commits,files 2>&1)
        if [ $? -ne 0 ]; then
            echo "==={m}PR_ERR==="
            printf "%s\n" "$PR_JSON"
            exit 0
        fi
    fi
    PR_JSON="$PR_JSON_FALLBACK"
fi

echo "==={m}PR_DETAIL_JSON==="
printf "%s\n" "$PR_JSON"

echo "==={m}PR_THREADS_JSON==="
THREADS_QUERY='query($owner: String!, $repo: String!, $number: Int!) {{ repository(owner: $owner, name: $repo) {{ pullRequest(number: $number) {{ reviewThreads(first: 100) {{ nodes {{ id isResolved isOutdated path line originalLine diffSide comments(first: 50) {{ nodes {{ id databaseId body createdAt url author {{ login }} }} }} }} }} }} }} }}'
gh api graphql -F owner='{{owner}}' -F repo='{{repo}}' -F number={pr_num} -f query="$THREADS_QUERY" </dev/null 2>/dev/null || echo "{{}}"

DIFF_FILE=$(mktemp)
trap 'rm -f "$DIFF_FILE"' EXIT
gh pr diff {pr_num} --color=never </dev/null > "$DIFF_FILE" 2>/dev/null || true
DIFF_BYTES=$(wc -c < "$DIFF_FILE" 2>/dev/null | tr -d '[:space:]')
DIFF_TRUNC=0
if [ -n "$DIFF_BYTES" ] && [ "$DIFF_BYTES" -gt 240000 ] 2>/dev/null; then
    DIFF_TRUNC=1
fi
echo "==={m}PR_DIFF_TRUNCATED==="
echo "$DIFF_TRUNC"
echo "==={m}PR_DIFF_PATCH==="
head -c 240000 "$DIFF_FILE" 2>/dev/null || true
echo ""
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        pr_num = pr_number,
        m = marker_prefix,
    )
}

pub fn parse_get_pr_detail_output_with_marker(
    output: &str,
    marker_prefix: &str,
) -> Result<GitPrDetailResult> {
    let sections = split_marked_sections(output, marker_prefix, KNOWN_PR_DETAIL_SECTIONS);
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
        return Err(AppError::Internal(pr_err));
    }

    let gh_active_account = {
        let a = get_first("GH_ACCOUNT");
        if a.is_empty() { None } else { Some(a) }
    };

    let json_str = get_joined("PR_DETAIL_JSON").trim().to_string();
    let raw: RawGhRichPr = serde_json::from_str(&json_str).map_err(|e| {
        AppError::Internal(format!("解析 PR 详情 JSON 失败: {}", e))
    })?;
    if raw.number == 0 {
        return Err(AppError::Internal("未获取到有效的 PR 详情".to_string()));
    }

    let summary = raw_rich_pr_to_summary(&raw, gh_active_account.as_deref());
    let files = raw
        .files
        .into_iter()
        .filter(|f| !f.path.trim().is_empty())
        .map(|f| GitPrChangedFile {
            path: f.path,
            additions: f.additions,
            deletions: f.deletions,
            status: f.change_type,
        })
        .collect();
    let commits = raw
        .commits
        .into_iter()
        .map(|c| {
            let short_oid = c.oid.chars().take(7).collect();
            let author_login = c
                .authors
                .first()
                .map(|a| {
                    if !a.login.trim().is_empty() {
                        a.login.trim().to_string()
                    } else {
                        a.name.trim().to_string()
                    }
                })
                .unwrap_or_default();
            GitPrCommitItem {
                oid: c.oid,
                short_oid,
                message_headline: c.message_headline,
                author_login,
            }
        })
        .collect();
    let reviews = raw
        .reviews
        .into_iter()
        .filter(|r| !r.state.trim().eq_ignore_ascii_case("PENDING"))
        .map(|r| GitPrReviewItem {
            author_login: r
                .author
                .map(|a| a.login.trim().to_string())
                .unwrap_or_default(),
            state: r.state,
            body: r.body,
            submitted_at: r.submitted_at,
        })
        .collect();

    let review_threads = parse_review_threads_json(&get_joined("PR_THREADS_JSON"));

    let comments = raw
        .comments
        .into_iter()
        .filter(|c| !c.body.trim().is_empty())
        .map(|c| GitPrCommentItem {
            id: c.id,
            author_login: c
                .author
                .map(|a| a.login.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unknown".to_string()),
            body: c.body,
            created_at: c.created_at,
            url: c.url,
        })
        .collect();

    let diff_truncated = get_first("PR_DIFF_TRUNCATED") == "1";
    let diff_patch = get_joined("PR_DIFF_PATCH").trim_end().to_string();

    Ok(GitPrDetailResult {
        summary,
        body: raw.body,
        gh_active_account,
        files,
        commits,
        reviews,
        review_threads,
        comments,
        diff_patch,
        diff_truncated,
        error: None,
    })
}

#[tauri::command]
pub async fn gh_get_pr_detail(
    server_id: String,
    repo_path: String,
    pr_number: u64,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrDetailResult> {
    if pr_number == 0 {
        return Err(AppError::InvalidArgument("无效的 PR 编号".to_string()));
    }
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let sec_marker = format!("REMORA_PRD_{}_", uuid::Uuid::new_v4().simple());
    let cmd = build_get_pr_detail_cmd(&proxy_prefix, &repo_path, pr_number, &sec_marker);

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(35),
        &state,
        Some(&app),
    )
    .await?;

    parse_get_pr_detail_output_with_marker(&output, &sec_marker)
}

pub fn build_submit_pr_review_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    pr_number: u64,
    event: &str,
    body: &str,
    comments: &[GitPrInlineCommentInput],
) -> Result<String> {
    let (event_flag, api_event) = match event {
        "approve" => ("--approve", "APPROVE"),
        "comment" => ("--comment", "COMMENT"),
        "request_changes" => ("--request-changes", "REQUEST_CHANGES"),
        _ => {
            return Err(AppError::InvalidArgument(format!(
                "不支持的 Review 类型: {}",
                event
            )));
        }
    };
    let trimmed_body = body.trim();
    if comments.is_empty() && matches!(event, "comment" | "request_changes") && trimmed_body.is_empty() {
        return Err(AppError::InvalidArgument(
            "Comment 或 Request Changes 时必须填写评审意见".to_string(),
        ));
    }

    let quoted_path = shell_quote_path(repo_path);
    let review_exec = if !comments.is_empty() {
        let mut normalized_comments = Vec::with_capacity(comments.len());
        for c in comments {
            let path = c.path.trim();
            let c_body = c.body.trim();
            if path.is_empty() || path.contains('\0') {
                return Err(AppError::InvalidArgument("行内评论文件路径无效".to_string()));
            }
            if c.line == 0 {
                return Err(AppError::InvalidArgument(format!(
                    "行内评论行号无效 ({}:{})",
                    path, c.line
                )));
            }
            if c_body.is_empty() {
                return Err(AppError::InvalidArgument(format!(
                    "行内评论内容不能为空 ({}:{})",
                    path, c.line
                )));
            }
            let side = match c.side.as_deref().map(str::trim) {
                Some(s) if s.eq_ignore_ascii_case("LEFT") => "LEFT",
                _ => "RIGHT",
            };
            normalized_comments.push(serde_json::json!({
                "path": path,
                "line": c.line,
                "side": side,
                "body": c_body,
            }));
        }

        let payload = serde_json::json!({
            "event": api_event,
            "body": trimmed_body,
            "comments": normalized_comments,
        });
        let b64_payload = base64::prelude::BASE64_STANDARD.encode(payload.to_string().as_bytes());
        format!(
            r##"decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
REVIEW_OUT=$(printf '%s' "{b64}" | decode_b64 | gh api --method POST "repos/{{owner}}/{{repo}}/pulls/{pr_num}/reviews" --input - </dev/null 2>&1)"##,
            b64 = b64_payload,
            pr_num = pr_number,
        )
    } else if trimmed_body.is_empty() {
        format!(
            r#"REVIEW_OUT=$(gh pr review {pr_num} {flag} </dev/null 2>&1)"#,
            pr_num = pr_number,
            flag = event_flag
        )
    } else {
        let b64_body = base64::prelude::BASE64_STANDARD.encode(trimmed_body.as_bytes());
        format!(
            r##"decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
REVIEW_BODY_FILE=$(mktemp)
trap 'rm -f "$REVIEW_BODY_FILE"' EXIT
printf '%s' "{b64}" | decode_b64 > "$REVIEW_BODY_FILE"
REVIEW_OUT=$(gh pr review {pr_num} {flag} --body-file "$REVIEW_BODY_FILE" </dev/null 2>&1)"##,
            b64 = b64_body,
            pr_num = pr_number,
            flag = event_flag
        )
    };

    Ok(format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
{review_exec}
REVIEW_CODE=$?
if [ $REVIEW_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$REVIEW_OUT"
    exit 0
fi
echo "===REMORA_PR_REVIEWED=1==="
echo "===REMORA_PR_JSON==="
gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt 2>/dev/null || echo "{{}}"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        review_exec = review_exec,
        pr_num = pr_number,
    ))
}

pub fn parse_submit_pr_review_output(
    output: &str,
    pr_number: u64,
    event: &str,
) -> Result<GitPrReviewSubmitResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            format!("提交 PR #{} Review 失败", pr_number)
        } else {
            err_detail.to_string()
        }));
    }

    if !output.contains("===REMORA_PR_REVIEWED=1===") {
        let raw_trimmed = output.trim();
        return Err(AppError::Internal(if raw_trimmed.is_empty() {
            format!("提交 PR #{} Review 未正常完成，未收到远端输出", pr_number)
        } else {
            format!("提交 PR #{} Review 未正常完成:\n{}", pr_number, raw_trimmed)
        }));
    }

    let pr_json = output
        .split("===REMORA_PR_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();

    Ok(GitPrReviewSubmitResult {
        pr_number,
        event: event.to_string(),
        pr: parse_gh_single_pr_json(pr_json),
    })
}

#[tauri::command]
pub async fn gh_submit_pr_review(
    server_id: String,
    repo_path: String,
    pr_number: u64,
    event: String,
    body: String,
    comments: Option<Vec<GitPrInlineCommentInput>>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrReviewSubmitResult> {
    if pr_number == 0 {
        return Err(AppError::InvalidArgument("无效的 PR 编号".to_string()));
    }
    let inline_comments = comments.unwrap_or_default();
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_submit_pr_review_cmd(
        &proxy_prefix,
        &repo_path,
        pr_number,
        &event,
        &body,
        &inline_comments,
    )?;

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    parse_submit_pr_review_output(&output, pr_number, &event)
}

fn validate_graphql_node_id(id: &str) -> Result<String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '=' | ':'))
    {
        return Err(AppError::InvalidArgument("无效的 Review Thread ID".to_string()));
    }
    Ok(trimmed.to_string())
}

fn extract_graphql_error_message(raw_json: &str) -> Option<String> {
    let val: serde_json::Value = serde_json::from_str(raw_json.trim()).ok()?;
    let errs = val.get("errors")?.as_array()?;
    let msgs: Vec<String> = errs
        .iter()
        .filter_map(|e| e.get("message").and_then(|m| m.as_str()).map(str::trim))
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    if msgs.is_empty() {
        None
    } else {
        Some(msgs.join("; "))
    }
}

pub fn build_resolve_thread_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    thread_id: &str,
    resolved: bool,
) -> Result<String> {
    let valid_id = validate_graphql_node_id(thread_id)?;
    let query = if resolved {
        "mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }"
    } else {
        "mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }"
    };
    let payload = serde_json::json!({
        "query": query,
        "variables": { "threadId": valid_id },
    });
    let b64 = base64::prelude::BASE64_STANDARD.encode(payload.to_string().as_bytes());
    let quoted_path = shell_quote_path(repo_path);

    Ok(format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
GQL_OUT=$(printf '%s' "{b64}" | decode_b64 | gh api graphql --input - </dev/null 2>&1)
GQL_CODE=$?
if [ $GQL_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$GQL_OUT"
    exit 0
fi
echo "===REMORA_THREAD_RESOLVED=1==="
echo "===REMORA_THREAD_JSON==="
printf "%s\n" "$GQL_OUT"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        b64 = b64,
    ))
}

pub fn parse_resolve_thread_output(
    output: &str,
    thread_id: &str,
    expected_resolved: bool,
) -> Result<GitPrResolveThreadResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "更新讨论解决状态失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }
    if !output.contains("===REMORA_THREAD_RESOLVED=1===") {
        let raw_trimmed = output.trim();
        return Err(AppError::Internal(if raw_trimmed.is_empty() {
            "更新讨论解决状态未收到远端响应".to_string()
        } else {
            format!("更新讨论解决状态失败:\n{}", raw_trimmed)
        }));
    }

    let raw_json = output
        .split("===REMORA_THREAD_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();
    if let Some(gql_err) = extract_graphql_error_message(raw_json) {
        return Err(AppError::Internal(gql_err));
    }

    let field_key = if expected_resolved {
        "resolveReviewThread"
    } else {
        "unresolveReviewThread"
    };
    let parsed: serde_json::Value = serde_json::from_str(raw_json).map_err(|e| {
        AppError::Internal(format!("解析 Resolve 响应失败: {}", e))
    })?;
    let thread_val = parsed
        .get("data")
        .and_then(|d| d.get(field_key))
        .and_then(|r| r.get("thread"))
        .ok_or_else(|| AppError::Internal("GitHub 未返回更新后的 Thread 状态".to_string()))?;

    let id = thread_val
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or(thread_id)
        .to_string();
    let is_resolved = thread_val
        .get("isResolved")
        .and_then(|v| v.as_bool())
        .unwrap_or(expected_resolved);

    Ok(GitPrResolveThreadResult {
        thread_id: id,
        is_resolved,
    })
}

#[tauri::command]
pub async fn gh_resolve_pr_review_thread(
    server_id: String,
    repo_path: String,
    thread_id: String,
    resolved: bool,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrResolveThreadResult> {
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_resolve_thread_cmd(&proxy_prefix, &repo_path, &thread_id, resolved)?;

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    parse_resolve_thread_output(&output, &thread_id, resolved)
}

pub fn build_reply_thread_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    thread_id: &str,
    body: &str,
) -> Result<String> {
    let valid_id = validate_graphql_node_id(thread_id)?;
    let trimmed_body = body.trim();
    if trimmed_body.is_empty() {
        return Err(AppError::InvalidArgument("回复内容不能为空".to_string()));
    }
    let query = "mutation($threadId: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { id databaseId body createdAt url author { login } } } }";
    let payload = serde_json::json!({
        "query": query,
        "variables": { "threadId": valid_id, "body": trimmed_body },
    });
    let b64 = base64::prelude::BASE64_STANDARD.encode(payload.to_string().as_bytes());
    let quoted_path = shell_quote_path(repo_path);

    Ok(format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
GQL_OUT=$(printf '%s' "{b64}" | decode_b64 | gh api graphql --input - </dev/null 2>&1)
GQL_CODE=$?
if [ $GQL_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$GQL_OUT"
    exit 0
fi
echo "===REMORA_THREAD_REPLIED=1==="
echo "===REMORA_THREAD_JSON==="
printf "%s\n" "$GQL_OUT"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        b64 = b64,
    ))
}

pub fn parse_reply_thread_output(output: &str, thread_id: &str) -> Result<GitPrReplyThreadResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "回复讨论失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }
    if !output.contains("===REMORA_THREAD_REPLIED=1===") {
        let raw_trimmed = output.trim();
        return Err(AppError::Internal(if raw_trimmed.is_empty() {
            "回复讨论未收到远端响应".to_string()
        } else {
            format!("回复讨论失败:\n{}", raw_trimmed)
        }));
    }

    let raw_json = output
        .split("===REMORA_THREAD_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();
    if let Some(gql_err) = extract_graphql_error_message(raw_json) {
        return Err(AppError::Internal(gql_err));
    }

    #[derive(serde::Deserialize, Default)]
    struct ReplyPayload {
        #[serde(default)]
        comment: Option<RawGhThreadCommentNode>,
    }
    #[derive(serde::Deserialize, Default)]
    struct ReplyData {
        #[serde(default, rename = "addPullRequestReviewThreadReply")]
        add_pull_request_review_thread_reply: Option<ReplyPayload>,
    }
    #[derive(serde::Deserialize, Default)]
    struct ReplyResp {
        #[serde(default)]
        data: Option<ReplyData>,
    }

    let parsed: ReplyResp = serde_json::from_str(raw_json)
        .map_err(|e| AppError::Internal(format!("解析回复响应失败: {}", e)))?;
    let node = parsed
        .data
        .and_then(|d| d.add_pull_request_review_thread_reply)
        .and_then(|p| p.comment)
        .ok_or_else(|| AppError::Internal("GitHub 未返回新增回复内容".to_string()))?;

    Ok(GitPrReplyThreadResult {
        thread_id: thread_id.to_string(),
        comment: GitPrReviewThreadComment {
            id: node.id,
            database_id: node.database_id,
            author_login: node
                .author
                .map(|a| a.login.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unknown".to_string()),
            body: node.body,
            created_at: node.created_at,
            url: node.url,
        },
    })
}

#[tauri::command]
pub async fn gh_reply_pr_review_thread(
    server_id: String,
    repo_path: String,
    thread_id: String,
    body: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrReplyThreadResult> {
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_reply_thread_cmd(&proxy_prefix, &repo_path, &thread_id, &body)?;

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(30),
        &state,
        Some(&app),
    )
    .await?;

    parse_reply_thread_output(&output, &thread_id)
}

pub fn build_merge_pr_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    pr_number: u64,
    method: &str,
    delete_branch: bool,
) -> Result<String> {
    let method_flag = match method {
        "merge" => "--merge",
        "squash" => "--squash",
        "rebase" => "--rebase",
        _ => {
            return Err(AppError::InvalidArgument(format!(
                "不支持的合并策略: {}",
                method
            )));
        }
    };
    let delete_flag = if delete_branch { " --delete-branch" } else { "" };
    let quoted_path = shell_quote_path(repo_path);

    Ok(format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_PR_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_PR_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
MERGE_OUT=$(gh pr merge {pr_num} {method_flag}{delete_flag} </dev/null 2>&1)
MERGE_CODE=$?
if [ $MERGE_CODE -ne 0 ]; then
    echo "===REMORA_PR_ERR==="
    printf "%s\n" "$MERGE_OUT"
    exit 0
fi
echo "===REMORA_PR_MERGED=1==="
echo "===REMORA_PR_JSON==="
gh pr view {pr_num} --json number,title,body,url,state,isDraft,baseRefName,headRefName,mergedAt 2>/dev/null || echo "{{}}"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        pr_num = pr_number,
        method_flag = method_flag,
        delete_flag = delete_flag,
    ))
}

pub fn parse_merge_pr_output(
    output: &str,
    pr_number: u64,
    method: &str,
) -> Result<GitPrMergeResult> {
    if let Some(pos) = output.find("===REMORA_PR_ERR===") {
        let err_detail = output[pos + "===REMORA_PR_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            format!("合并 PR #{} 失败", pr_number)
        } else {
            err_detail.to_string()
        }));
    }

    if !output.contains("===REMORA_PR_MERGED=1===") {
        let raw_trimmed = output.trim();
        return Err(AppError::Internal(if raw_trimmed.is_empty() {
            format!("合并 PR #{} 未正常完成，未收到远端输出", pr_number)
        } else {
            format!("合并 PR #{} 未正常完成:\n{}", pr_number, raw_trimmed)
        }));
    }

    let pr_json = output
        .split("===REMORA_PR_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();

    Ok(GitPrMergeResult {
        pr_number,
        method: method.to_string(),
        pr: parse_gh_single_pr_json(pr_json),
    })
}

#[tauri::command]
pub async fn gh_merge_pr(
    server_id: String,
    repo_path: String,
    pr_number: u64,
    method: Option<String>,
    delete_branch: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitPrMergeResult> {
    if pr_number == 0 {
        return Err(AppError::InvalidArgument("无效的 PR 编号".to_string()));
    }
    let method_str = method.unwrap_or_else(|| "merge".to_string());
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_merge_pr_cmd(
        &proxy_prefix,
        &repo_path,
        pr_number,
        &method_str,
        delete_branch.unwrap_or(false),
    )?;

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(45),
        &state,
        Some(&app),
    )
    .await?;

    parse_merge_pr_output(&output, pr_number, &method_str)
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

    #[test]
    fn test_list_open_prs_cmd_and_parse() {
        let m = "REMORA_PRL_TEST_";
        let cmd = build_list_open_prs_cmd(
            "export http_proxy='http://127.0.0.1:1080'\n",
            "/ssd0/git/Remora",
            30,
            m,
        );
        if cfg!(unix) {
            let status = std::process::Command::new("bash")
                .arg("-n")
                .arg("-c")
                .arg(&cmd)
                .status()
                .expect("failed to run bash -n");
            assert!(status.success(), "bash -n failed for list_open_prs cmd");
        }

        let sample = format!(
            "==={m}REMOTE_URL===\nhttps://github.com/xzsean666/Remora.git\n\
             ==={m}GH_INSTALLED===\n1\n\
             ==={m}GH_ACCOUNT===\nxzsean666\n\
             ==={m}GH_REPO_OK===\n1\n\
             ==={m}OPEN_PRS_JSON===\n[\
               {{\"number\":101,\"title\":\"feat: review tab\",\"url\":\"https://github.com/xzsean666/Remora/pull/101\",\"state\":\"OPEN\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"feat/review\",\"author\":{{\"login\":\"alice\"}},\"createdAt\":\"2026-12-15T10:00:00Z\",\"updatedAt\":\"2026-12-16T01:00:00Z\",\"additions\":42,\"deletions\":8,\"changedFiles\":2,\"mergeable\":\"MERGEABLE\",\"reviewDecision\":\"REVIEW_REQUIRED\",\"reviewRequests\":[{{\"login\":\"xzsean666\"}}],\"reviews\":[{{\"author\":{{\"login\":\"xzsean666\"}},\"state\":\"COMMENTED\",\"body\":\"looks good so far\",\"submittedAt\":\"2026-12-16T00:00:00Z\"}},{{\"author\":{{\"login\":\"xzsean666\"}},\"state\":\"APPROVED\",\"body\":\"LGTM\",\"submittedAt\":\"2026-12-16T00:30:00Z\"}}],\"statusCheckRollup\":[{{\"status\":\"COMPLETED\",\"conclusion\":\"SUCCESS\"}}]}}\
             ]\n"
        );
        let res = parse_list_open_prs_output_with_marker(&sample, m);
        assert!(res.error.is_none());
        assert!(res.gh_installed);
        assert!(res.is_github_repo);
        assert_eq!(res.gh_active_account.as_deref(), Some("xzsean666"));
        assert_eq!(res.prs.len(), 1);
        let pr = &res.prs[0];
        assert_eq!(pr.number, 101);
        assert_eq!(pr.author_login, "alice");
        assert!(pr.is_review_requested);
        assert_eq!(pr.viewer_review_state.as_deref(), Some("APPROVED"));
        assert_eq!(pr.ci_status, "success");
    }

    #[test]
    fn test_get_pr_detail_cmd_and_parse_with_marker_hijack_protection() {
        let m = "REMORA_PRD_TEST_";
        let cmd = build_get_pr_detail_cmd("", "/ssd0/git/Remora", 101, m);
        if cfg!(unix) {
            let status = std::process::Command::new("bash")
                .arg("-n")
                .arg("-c")
                .arg(&cmd)
                .status()
                .expect("failed to run bash -n");
            assert!(status.success(), "bash -n failed for get_pr_detail cmd");
        }

        let sample = format!(
            "==={m}GH_ACCOUNT===\nxzsean666\n\
             ==={m}PR_DETAIL_JSON===\n{{\"number\":101,\"title\":\"feat: review\",\"body\":\"### Summary\",\"url\":\"https://github.com/xzsean666/Remora/pull/101\",\"state\":\"OPEN\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"feat/review\",\"author\":{{\"login\":\"alice\"}},\"createdAt\":\"2026-12-15T10:00:00Z\",\"updatedAt\":\"2026-12-16T01:00:00Z\",\"additions\":10,\"deletions\":2,\"changedFiles\":1,\"mergeable\":\"CONFLICTING\",\"reviewDecision\":\"\",\"reviewRequests\":[],\"reviews\":[],\"comments\":[{{\"id\":\"IC_1\",\"author\":{{\"login\":\"alice\"}},\"body\":\"Already guarded upstream in middleware.\",\"createdAt\":\"2026-12-16T01:20:00Z\",\"url\":\"https://github.com/xzsean666/Remora/pull/101#issuecomment-1\"}},{{\"id\":\"IC_2\",\"author\":null,\"body\":\"   \",\"createdAt\":\"2026-12-16T01:25:00Z\",\"url\":\"\"}}],\"commits\":[{{\"oid\":\"1234567890abcdef\",\"messageHeadline\":\"feat: init\",\"authors\":[{{\"login\":\"alice\"}}]}}],\"files\":[{{\"path\":\"src/App.tsx\",\"additions\":10,\"deletions\":2,\"changeType\":\"MODIFIED\"}}],\"statusCheckRollup\":[{{\"status\":\"COMPLETED\",\"conclusion\":\"FAILURE\"}}]}}\n\
             ==={m}PR_THREADS_JSON===\n{{\"data\":{{\"repository\":{{\"pullRequest\":{{\"reviewThreads\":{{\"nodes\":[{{\"id\":\"PRRT_kwDO123\",\"isResolved\":false,\"isOutdated\":false,\"path\":\"src/App.tsx\",\"line\":12,\"originalLine\":12,\"diffSide\":\"RIGHT\",\"comments\":{{\"nodes\":[{{\"id\":\"PRRC_1\",\"databaseId\":999,\"body\":\"Please guard null\",\"createdAt\":\"2026-12-16T01:10:00Z\",\"url\":\"https://github.com/xzsean666/Remora/pull/101#discussion_r999\",\"author\":{{\"login\":\"xzsean666\"}}}}]}}}}]}}}}}}}}}}\n\
             ==={m}PR_DIFF_TRUNCATED===\n0\n\
             ==={m}PR_DIFF_PATCH===\ndiff --git a/src/App.tsx b/src/App.tsx\n+===PR_ERR===\n+const x = 1;\n"
        );
        let detail = parse_get_pr_detail_output_with_marker(&sample, m).unwrap();
        assert_eq!(detail.summary.number, 101);
        assert_eq!(detail.summary.mergeable, "CONFLICTING");
        assert_eq!(detail.summary.ci_status, "failure");
        assert_eq!(detail.commits.len(), 1);
        assert_eq!(detail.commits[0].short_oid, "1234567");
        assert_eq!(detail.files.len(), 1);
        assert_eq!(detail.files[0].path, "src/App.tsx");
        assert_eq!(detail.comments.len(), 1);
        assert_eq!(detail.comments[0].id, "IC_1");
        assert_eq!(detail.comments[0].author_login, "alice");
        assert_eq!(detail.comments[0].body, "Already guarded upstream in middleware.");
        assert_eq!(detail.review_threads.len(), 1);
        assert_eq!(detail.review_threads[0].id, "PRRT_kwDO123");
        assert!(!detail.review_threads[0].is_resolved);
        assert_eq!(detail.review_threads[0].line, Some(12));
        assert_eq!(detail.review_threads[0].comments[0].body, "Please guard null");
        assert!(!detail.diff_truncated);
        assert!(detail.diff_patch.contains("===PR_ERR==="));
    }

    #[test]
    fn test_submit_pr_review_and_merge_cmds_and_parsers() {
        assert!(build_submit_pr_review_cmd("", "/repo", 12, "invalid", "ok", &[]).is_err());
        assert!(build_submit_pr_review_cmd("", "/repo", 12, "request_changes", "   ", &[]).is_err());

        let inline_comments = vec![GitPrInlineCommentInput {
            path: "src/App.tsx".to_string(),
            line: 12,
            side: Some("RIGHT".to_string()),
            body: "Missing null guard".to_string(),
        }];

        let approve_cmd =
            build_submit_pr_review_cmd("", "/repo", 12, "approve", "LGTM!", &[]).unwrap();
        let empty_approve_cmd =
            build_submit_pr_review_cmd("", "/repo", 12, "approve", "", &[]).unwrap();
        let inline_comment_cmd =
            build_submit_pr_review_cmd("", "/repo", 12, "comment", "", &inline_comments).unwrap();
        let merge_cmd = build_merge_pr_cmd("", "/repo", 12, "squash", true).unwrap();

        if cfg!(unix) {
            for (label, script) in [
                ("approve", &approve_cmd),
                ("empty_approve", &empty_approve_cmd),
                ("inline_comment", &inline_comment_cmd),
                ("merge", &merge_cmd),
            ] {
                let status = std::process::Command::new("bash")
                    .arg("-n")
                    .arg("-c")
                    .arg(script)
                    .status()
                    .expect("failed to run bash -n");
                assert!(status.success(), "bash -n failed for {label}");
            }
        }

        assert!(approve_cmd.contains("--approve --body-file"));
        assert!(empty_approve_cmd.contains("gh pr review 12 --approve </dev/null"));
        assert!(inline_comment_cmd.contains("repos/{owner}/{repo}/pulls/12/reviews"));
        assert!(merge_cmd.contains("gh pr merge 12 --squash --delete-branch"));

        let rev_res = parse_submit_pr_review_output(
            "===REMORA_PR_REVIEWED=1===\n===REMORA_PR_JSON===\n{\"number\":12,\"title\":\"feat\",\"body\":\"\",\"url\":\"https://github.com/a/b/pull/12\",\"state\":\"OPEN\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"feat\",\"mergedAt\":null}\n",
            12,
            "approve",
        )
        .unwrap();
        assert_eq!(rev_res.pr_number, 12);
        assert_eq!(rev_res.event, "approve");
        assert_eq!(rev_res.pr.unwrap().number, 12);

        let merge_res = parse_merge_pr_output(
            "===REMORA_PR_MERGED=1===\n===REMORA_PR_JSON===\n{\"number\":12,\"title\":\"feat\",\"body\":\"\",\"url\":\"https://github.com/a/b/pull/12\",\"state\":\"MERGED\",\"isDraft\":false,\"baseRefName\":\"main\",\"headRefName\":\"feat\",\"mergedAt\":\"2026-12-16T02:00:00Z\"}\n",
            12,
            "squash",
        )
        .unwrap();
        assert_eq!(merge_res.pr_number, 12);
        assert_eq!(merge_res.method, "squash");
        assert_eq!(merge_res.pr.unwrap().state, "MERGED");
    }

    #[test]
    fn test_resolve_and_reply_review_thread_cmds_and_parsers() {
        assert!(build_resolve_thread_cmd("", "/repo", "bad id; rm -rf", true).is_err());
        assert!(build_reply_thread_cmd("", "/repo", "PRRT_abc", "   ").is_err());

        let resolve_cmd = build_resolve_thread_cmd("", "/repo", "PRRT_kwDO123", true).unwrap();
        let reply_cmd = build_reply_thread_cmd("", "/repo", "PRRT_kwDO123", "Fixed in latest commit").unwrap();

        if cfg!(unix) {
            for (label, script) in [("resolve", &resolve_cmd), ("reply", &reply_cmd)] {
                let status = std::process::Command::new("bash")
                    .arg("-n")
                    .arg("-c")
                    .arg(script)
                    .status()
                    .expect("failed to run bash -n");
                assert!(status.success(), "bash -n failed for {label}");
            }
        }

        let resolved = parse_resolve_thread_output(
            "===REMORA_THREAD_RESOLVED=1===\n===REMORA_THREAD_JSON===\n{\"data\":{\"resolveReviewThread\":{\"thread\":{\"id\":\"PRRT_kwDO123\",\"isResolved\":true}}}}\n",
            "PRRT_kwDO123",
            true,
        )
        .unwrap();
        assert_eq!(resolved.thread_id, "PRRT_kwDO123");
        assert!(resolved.is_resolved);

        let gql_err = parse_resolve_thread_output(
            "===REMORA_THREAD_RESOLVED=1===\n===REMORA_THREAD_JSON===\n{\"errors\":[{\"message\":\"Resource not accessible\"}]}\n",
            "PRRT_kwDO123",
            true,
        )
        .unwrap_err();
        assert!(gql_err.to_string().contains("Resource not accessible"));

        let replied = parse_reply_thread_output(
            "===REMORA_THREAD_REPLIED=1===\n===REMORA_THREAD_JSON===\n{\"data\":{\"addPullRequestReviewThreadReply\":{\"comment\":{\"id\":\"PRRC_2\",\"databaseId\":1000,\"body\":\"Fixed in latest commit\",\"createdAt\":\"2026-12-16T02:30:00Z\",\"url\":\"https://github.com/a/b/pull/12#discussion_r1000\",\"author\":{\"login\":\"alice\"}}}}}\n",
            "PRRT_kwDO123",
        )
        .unwrap();
        assert_eq!(replied.thread_id, "PRRT_kwDO123");
        assert_eq!(replied.comment.author_login, "alice");
        assert_eq!(replied.comment.body, "Fixed in latest commit");
    }
}
