use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use base64::Engine;
use tauri::State;
use crate::commands::git::{exec_git_command_with_reconnect, parse_gh_auth_status};
use crate::commands::git_pr::is_github_remote_url;
use crate::core::{build_proxy_export_cmd, shell_quote, shell_quote_path, validate_git_ref, AppError, Result};
use crate::AppState;

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitWorkflowSummary {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub state: String,
    pub yaml_content: String,
    /// "working_tree" | "local_ref" | "remote_ref" | "missing"
    pub yaml_source: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitWorkflowRunInfo {
    pub database_id: u64,
    pub workflow_database_id: u64,
    pub workflow_name: String,
    pub display_title: String,
    pub event: String,
    pub head_branch: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub created_at: String,
    pub url: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitWorkflowsOverviewResult {
    pub current_branch: String,
    pub target_ref: String,
    pub available_refs: Vec<String>,
    pub is_github_repo: bool,
    pub remote_url: Option<String>,
    pub gh_installed: bool,
    pub gh_active_account: Option<String>,
    pub has_uncommitted_changes: bool,
    pub has_remote_ref: bool,
    pub unpushed_count: u32,
    pub workflows: Vec<GitWorkflowSummary>,
    pub recent_runs: Vec<GitWorkflowRunInfo>,
    pub fetch_warning: Option<String>,
    pub error: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitTriggerWorkflowResult {
    pub workflow_id: u64,
    pub workflow_path: String,
    pub ref_branch: String,
    pub pushed: bool,
    pub dispatched: bool,
    pub message: String,
    pub latest_run: Option<GitWorkflowRunInfo>,
    pub recent_runs: Vec<GitWorkflowRunInfo>,
}

#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RawGhWorkflow {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    state: String,
}

#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RawGhRun {
    #[serde(default)]
    database_id: u64,
    #[serde(default)]
    workflow_database_id: u64,
    #[serde(default)]
    workflow_name: String,
    #[serde(default)]
    display_title: String,
    #[serde(default)]
    event: String,
    #[serde(default)]
    head_branch: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    url: String,
}

impl From<RawGhRun> for GitWorkflowRunInfo {
    fn from(raw: RawGhRun) -> Self {
        GitWorkflowRunInfo {
            database_id: raw.database_id,
            workflow_database_id: raw.workflow_database_id,
            workflow_name: raw.workflow_name,
            display_title: raw.display_title,
            event: raw.event,
            head_branch: raw.head_branch,
            status: raw.status,
            conclusion: raw.conclusion.filter(|s| !s.trim().is_empty()),
            created_at: raw.created_at,
            url: raw.url,
        }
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

fn empty_overview_error(msg: impl Into<String>) -> GitWorkflowsOverviewResult {
    GitWorkflowsOverviewResult {
        current_branch: String::new(),
        target_ref: String::new(),
        available_refs: Vec::new(),
        is_github_repo: false,
        remote_url: None,
        gh_installed: false,
        gh_active_account: None,
        has_uncommitted_changes: false,
        has_remote_ref: false,
        unpushed_count: 0,
        workflows: Vec::new(),
        recent_runs: Vec::new(),
        fetch_warning: None,
        error: Some(msg.into()),
    }
}

pub fn normalize_ref_input(ref_name: &str) -> Result<String> {
    let trimmed = ref_name.trim();
    let stripped = trimmed.strip_prefix("origin/").unwrap_or(trimmed);
    validate_git_ref(stripped)
}

pub fn resolve_workflow_cli_target(workflow_id: u64, workflow_path: &str) -> Result<String> {
    if workflow_id > 0 {
        return Ok(workflow_id.to_string());
    }
    let cleaned = workflow_path.replace(['\0', '\r', '\n'], "");
    let trimmed = cleaned.trim();
    let file_name = trimmed.rsplit('/').next().unwrap_or("").trim();
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.starts_with('-')
        || file_name.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::InvalidArgument(format!(
            "无效的 Workflow 标识: {}",
            workflow_path
        )));
    }
    Ok(file_name.to_string())
}

pub fn normalize_workflow_inputs_json(inputs_json: &str) -> Result<Option<String>> {
    let trimmed = inputs_json.trim();
    if trimmed.is_empty() || trimmed == "{}" {
        return Ok(None);
    }
    let parsed: serde_json::Value = serde_json::from_str(trimmed).map_err(|e| {
        AppError::InvalidArgument(format!("Workflow 参数 JSON 格式无效: {}", e))
    })?;
    let obj = parsed.as_object().ok_or_else(|| {
        AppError::InvalidArgument("Workflow 参数必须是 JSON 对象".to_string())
    })?;
    if obj.is_empty() {
        return Ok(None);
    }
    let mut string_map = serde_json::Map::new();
    for (k, v) in obj {
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let str_val = match v {
            serde_json::Value::Null => continue,
            serde_json::Value::String(s) => s.clone(),
            serde_json::Value::Bool(b) => b.to_string(),
            serde_json::Value::Number(n) => n.to_string(),
            other => other.to_string(),
        };
        string_map.insert(key.to_string(), serde_json::Value::String(str_val));
    }
    if string_map.is_empty() {
        return Ok(None);
    }
    let serialized = serde_json::to_string(&serde_json::Value::Object(string_map))
        .map_err(|e| AppError::Internal(format!("序列化 Workflow 参数失败: {}", e)))?;
    Ok(Some(serialized))
}

pub fn parse_gh_run_list_json(raw_json: &str) -> Vec<GitWorkflowRunInfo> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() || !trimmed.starts_with('[') {
        return Vec::new();
    }
    serde_json::from_str::<Vec<RawGhRun>>(trimmed)
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.database_id > 0)
        .map(GitWorkflowRunInfo::from)
        .collect()
}

const KNOWN_ACTION_SECTIONS: &[&str] = &[
    "ACT_ERR",
    "FETCH_WARN",
    "CUR_BRANCH",
    "TARGET_REF",
    "REMOTE_URL",
    "REMOTE_BRANCHES",
    "LOCAL_BRANCHES",
    "GH_INSTALLED",
    "GH_ACCOUNT",
    "GH_AUTH_STATUS",
    "GH_REPO_OK",
    "DIRTY",
    "HAS_REMOTE_REF",
    "UNPUSHED_COUNT",
    "GH_WORKFLOWS",
    "WF_YAMLS",
    "GH_RUNS",
];

fn parse_section_header<'a>(line: &'a str, marker_prefix: &str) -> Option<&'a str> {
    let trimmed = line.trim();
    let inner = trimmed.strip_prefix("===")?.strip_suffix("===")?;
    let name = if marker_prefix.is_empty() {
        inner
    } else {
        inner.strip_prefix(marker_prefix)?
    };
    if KNOWN_ACTION_SECTIONS.contains(&name) {
        Some(name)
    } else {
        None
    }
}

pub fn build_workflows_overview_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    explicit_ref: Option<&str>,
    should_fetch: bool,
    sec_marker: &str,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    let explicit_ref_assign = match explicit_ref {
        Some(r) => format!("EXPLICIT_REF={}", shell_quote(r)),
        None => "EXPLICIT_REF=\"\"".to_string(),
    };
    let fetch_block = if should_fetch {
        format!(
            r##"FETCH_OUT=$(git fetch --prune origin 2>&1)
if [ $? -ne 0 ]; then
    echo "==={m}FETCH_WARN==="
    printf "%s\n" "$FETCH_OUT"
fi"##,
            m = sec_marker
        )
    } else {
        String::new()
    };

    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "==={m}ACT_ERR==="; echo "无法进入项目目录"; exit 0; }}
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" != "true" ]; then
    echo "==={m}ACT_ERR==="
    echo "当前目录不是有效的 Git 仓库"
    exit 0
fi

{fetch_block}

CUR_B=$(git branch --show-current 2>/dev/null || git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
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
GH_DEFAULT_BRANCH=""
if command -v gh >/dev/null 2>&1; then
    GH_INSTALLED=1
    GH_ACCOUNT=$(gh api user --jq .login 2>/dev/null || echo "")
    GH_DEFAULT_BRANCH=$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null || echo "")
    if [ -n "$GH_DEFAULT_BRANCH" ]; then
        GH_REPO_OK=1
    fi
fi

echo "==={m}GH_INSTALLED==="
echo "$GH_INSTALLED"
echo "==={m}GH_ACCOUNT==="
printf "%s\n" "$GH_ACCOUNT"
echo "==={m}GH_AUTH_STATUS==="
if [ "$GH_INSTALLED" = "1" ] && [ -z "$GH_ACCOUNT" ]; then
    gh auth status 2>&1 || true
fi
echo "==={m}GH_REPO_OK==="
echo "$GH_REPO_OK"

{explicit_ref_assign}
TARGET_REF="$EXPLICIT_REF"
if [ -z "$TARGET_REF" ] && [ -n "$CUR_B" ] && [ "$CUR_B" != "HEAD" ]; then
    TARGET_REF="$CUR_B"
fi
if [ -z "$TARGET_REF" ]; then
    TARGET_REF="$GH_DEFAULT_BRANCH"
fi
if [ -z "$TARGET_REF" ]; then
    GIT_SYM_HEAD=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo "")
    TARGET_REF=${{GIT_SYM_HEAD#origin/}}
fi
if [ -z "$TARGET_REF" ]; then
    TARGET_REF="main"
fi

echo "==={m}TARGET_REF==="
printf "%s\n" "$TARGET_REF"

echo "==={m}DIRTY==="
if [ -n "$(git status --porcelain=v1 2>/dev/null)" ]; then echo "1"; else echo "0"; fi

HAS_REMOTE_REF=0
if git rev-parse --verify "refs/remotes/origin/$TARGET_REF" >/dev/null 2>&1; then
    HAS_REMOTE_REF=1
fi
echo "==={m}HAS_REMOTE_REF==="
echo "$HAS_REMOTE_REF"

UNPUSHED_CNT=0
if [ -n "$CUR_B" ] && [ "$CUR_B" != "HEAD" ] && [ "$TARGET_REF" = "$CUR_B" ]; then
    if [ "$HAS_REMOTE_REF" = "1" ]; then
        UNPUSHED_CNT=$(git rev-list --count "refs/remotes/origin/$TARGET_REF..HEAD" 2>/dev/null || echo 0)
    else
        UNPUSHED_CNT=$(git rev-list --count HEAD 2>/dev/null || echo 0)
    fi
fi
echo "==={m}UNPUSHED_COUNT==="
echo "$UNPUSHED_CNT"

echo "==={m}GH_WORKFLOWS==="
if [ "$GH_INSTALLED" = "1" ]; then
    gh workflow list --all --json id,name,path,state 2>/dev/null || echo "[]"
else
    echo "[]"
fi

echo "==={m}WF_YAMLS==="
WF_PATHS=""
if [ "$TARGET_REF" = "$CUR_B" ] && [ -d ".github/workflows" ]; then
    WF_PATHS=$(find .github/workflows -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) 2>/dev/null)
fi
if git rev-parse --verify "refs/heads/$TARGET_REF" >/dev/null 2>&1; then
    TREE_LOCAL=$(git ls-tree --name-only "refs/heads/$TARGET_REF:.github/workflows" 2>/dev/null | grep -E '\.(yml|yaml)$' | sed 's|^|.github/workflows/|')
    if [ -n "$TREE_LOCAL" ]; then
        WF_PATHS=$(printf "%s\n%s\n" "$WF_PATHS" "$TREE_LOCAL")
    fi
fi
if git rev-parse --verify "refs/remotes/origin/$TARGET_REF" >/dev/null 2>&1; then
    TREE_REMOTE=$(git ls-tree --name-only "refs/remotes/origin/$TARGET_REF:.github/workflows" 2>/dev/null | grep -E '\.(yml|yaml)$' | sed 's|^|.github/workflows/|')
    if [ -n "$TREE_REMOTE" ]; then
        WF_PATHS=$(printf "%s\n%s\n" "$WF_PATHS" "$TREE_REMOTE")
    fi
fi
UNIQUE_WF_PATHS=$(printf "%s\n" "$WF_PATHS" | sed 's|^\./||' | grep -v '^$' | sort -u)
if [ -n "$UNIQUE_WF_PATHS" ]; then
    printf "%s\n" "$UNIQUE_WF_PATHS" | while IFS= read -r wf_file; do
        [ -z "$wf_file" ] && continue
        WF_SRC=""
        WF_B64=""
        if [ "$TARGET_REF" = "$CUR_B" ] && [ -f "$wf_file" ]; then
            WF_SRC="working_tree"
            WF_B64=$(base64 < "$wf_file" 2>/dev/null | tr -d '\r\n')
        elif git cat-file -e "refs/heads/$TARGET_REF:$wf_file" 2>/dev/null; then
            WF_SRC="local_ref"
            WF_B64=$(git show "refs/heads/$TARGET_REF:$wf_file" 2>/dev/null | base64 | tr -d '\r\n')
        elif git cat-file -e "refs/remotes/origin/$TARGET_REF:$wf_file" 2>/dev/null; then
            WF_SRC="remote_ref"
            WF_B64=$(git show "refs/remotes/origin/$TARGET_REF:$wf_file" 2>/dev/null | base64 | tr -d '\r\n')
        fi
        if [ -n "$WF_SRC" ] && [ -n "$WF_B64" ]; then
            printf "%s\t%s\t%s\n" "$wf_file" "$WF_SRC" "$WF_B64"
        fi
    done
fi

echo "==={m}GH_RUNS==="
if [ "$GH_INSTALLED" = "1" ]; then
    gh run list --limit 15 --json databaseId,workflowDatabaseId,workflowName,displayTitle,event,headBranch,status,conclusion,createdAt,url 2>/dev/null || echo "[]"
else
    echo "[]"
fi
"##,
        m = sec_marker,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        fetch_block = fetch_block,
        explicit_ref_assign = explicit_ref_assign,
    )
}

pub fn parse_workflows_overview_output(output: &str, marker_prefix: &str) -> GitWorkflowsOverviewResult {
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

    let join_section = |name: &str| -> String {
        sections
            .get(name)
            .map(|lines| lines.join("\n"))
            .unwrap_or_default()
    };

    let err_text = join_section("ACT_ERR").trim().to_string();
    if !err_text.is_empty() {
        return empty_overview_error(err_text);
    }

    if !sections.contains_key("TARGET_REF") {
        let trimmed = output.trim();
        return empty_overview_error(if trimmed.is_empty() {
            "未能获取 GitHub Actions 工作流列表".to_string()
        } else {
            trimmed.to_string()
        });
    }

    let current_branch = join_section("CUR_BRANCH").trim().to_string();
    let target_ref = join_section("TARGET_REF").trim().to_string();
    let remote_url_raw = join_section("REMOTE_URL").trim().to_string();
    let remote_url = if remote_url_raw.is_empty() {
        None
    } else {
        Some(remote_url_raw.clone())
    };
    let gh_installed = join_section("GH_INSTALLED").trim() == "1";
    let gh_account_raw = join_section("GH_ACCOUNT").trim().to_string();
    let gh_auth_fallback = parse_gh_auth_status(&join_section("GH_AUTH_STATUS"));
    let gh_active_account = if !gh_account_raw.is_empty() {
        Some(gh_account_raw)
    } else {
        gh_auth_fallback.active_account
    };
    let gh_repo_ok = join_section("GH_REPO_OK").trim() == "1";
    let is_github_repo = gh_repo_ok || remote_url.as_deref().map(is_github_remote_url).unwrap_or(false);
    let has_uncommitted_changes = join_section("DIRTY").trim() == "1";
    let has_remote_ref = join_section("HAS_REMOTE_REF").trim() == "1";
    let unpushed_count = join_section("UNPUSHED_COUNT")
        .trim()
        .parse::<u32>()
        .unwrap_or(0);
    let fetch_warning_raw = join_section("FETCH_WARN").trim().to_string();
    let fetch_warning = if fetch_warning_raw.is_empty() {
        None
    } else {
        Some(fetch_warning_raw)
    };

    let mut available_refs = Vec::new();
    let mut ref_set = HashSet::new();
    let mut add_ref = |r: &str| {
        let clean = r.trim();
        if !clean.is_empty() && clean != "HEAD" && ref_set.insert(clean.to_string()) {
            available_refs.push(clean.to_string());
        }
    };
    if !current_branch.is_empty() {
        add_ref(&current_branch);
    }
    if !target_ref.is_empty() {
        add_ref(&target_ref);
    }
    if let Some(lines) = sections.get("LOCAL_BRANCHES") {
        for line in lines {
            let b = line.trim().trim_start_matches('*').trim();
            add_ref(b);
        }
    }
    if let Some(lines) = sections.get("REMOTE_BRANCHES") {
        for line in lines {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.contains(" -> ") {
                continue;
            }
            let b = trimmed.strip_prefix("origin/").unwrap_or(trimmed);
            add_ref(b);
        }
    }

    // Decode workflow YAML files keyed by normalized repo-relative path
    let mut yaml_map: BTreeMap<String, (String, String)> = BTreeMap::new();
    if let Some(lines) = sections.get("WF_YAMLS") {
        for line in lines {
            let mut parts = line.splitn(3, '\t');
            let path = parts.next().unwrap_or("").trim().trim_start_matches("./");
            let source = parts.next().unwrap_or("").trim();
            let b64 = parts.next().unwrap_or("").trim();
            if path.is_empty() || b64.is_empty() {
                continue;
            }
            if let Ok(bytes) = base64::prelude::BASE64_STANDARD.decode(b64) {
                let text = String::from_utf8_lossy(&bytes).into_owned();
                yaml_map.insert(path.to_string(), (source.to_string(), text));
            }
        }
    }

    let raw_workflows_json = join_section("GH_WORKFLOWS");
    let raw_workflows: Vec<RawGhWorkflow> = if raw_workflows_json.trim().starts_with('[') {
        serde_json::from_str(raw_workflows_json.trim()).unwrap_or_default()
    } else {
        Vec::new()
    };

    let mut workflows = Vec::new();
    let mut seen_paths = HashSet::new();
    for wf in raw_workflows {
        let norm_path = wf.path.trim().trim_start_matches("./").to_string();
        if norm_path.is_empty() {
            continue;
        }
        seen_paths.insert(norm_path.clone());
        let (yaml_source, yaml_content) = yaml_map
            .get(&norm_path)
            .cloned()
            .unwrap_or_else(|| ("missing".to_string(), String::new()));
        workflows.push(GitWorkflowSummary {
            id: wf.id,
            name: if wf.name.trim().is_empty() {
                norm_path.rsplit('/').next().unwrap_or(&norm_path).to_string()
            } else {
                wf.name.trim().to_string()
            },
            path: norm_path,
            state: if wf.state.trim().is_empty() {
                "active".to_string()
            } else {
                wf.state.trim().to_string()
            },
            yaml_content,
            yaml_source,
        });
    }

    // Include local/branch-only workflow files not yet registered on GitHub default branch
    for (path, (source, content)) in yaml_map {
        if !seen_paths.contains(&path) {
            let file_name = path.rsplit('/').next().unwrap_or(&path).to_string();
            workflows.push(GitWorkflowSummary {
                id: 0,
                name: file_name,
                path,
                state: "local_only".to_string(),
                yaml_content: content,
                yaml_source: source,
            });
        }
    }

    let recent_runs = parse_gh_run_list_json(&join_section("GH_RUNS"));

    GitWorkflowsOverviewResult {
        current_branch,
        target_ref,
        available_refs,
        is_github_repo,
        remote_url,
        gh_installed,
        gh_active_account,
        has_uncommitted_changes,
        has_remote_ref,
        unpushed_count,
        workflows,
        recent_runs,
        fetch_warning,
        error: None,
    }
}

#[tauri::command]
pub async fn gh_get_workflows_overview(
    server_id: String,
    repo_path: String,
    target_ref: Option<String>,
    do_fetch: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitWorkflowsOverviewResult> {
    let explicit_ref = match target_ref {
        Some(ref r) if !r.trim().is_empty() => Some(normalize_ref_input(r)?),
        _ => None,
    };
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let should_fetch = do_fetch.unwrap_or(false);
    let sec_marker = format!("REMORA_ACT_{}_", uuid::Uuid::new_v4().simple());

    let cmd = build_workflows_overview_cmd(
        &proxy_prefix,
        &repo_path,
        explicit_ref.as_deref(),
        should_fetch,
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

    Ok(parse_workflows_overview_output(&output, &sec_marker))
}

pub fn build_trigger_workflow_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    workflow_target: &str,
    ref_branch: &str,
    normalized_inputs_json: Option<&str>,
    should_push: bool,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    let quoted_wf = shell_quote(workflow_target);
    let quoted_ref = shell_quote(ref_branch);

    let push_block = if should_push {
        format!(
            r##"CUR_B=$(git branch --show-current 2>/dev/null || git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
if [ -z "$CUR_B" ] || [ "$CUR_B" != {ref_branch} ]; then
    echo "===REMORA_WF_ERR==="
    printf "当前检出分支 (%s) 与目标触发分支 (%s) 不一致，无法执行自动 Push\n" "$CUR_B" {ref_branch}
    exit 0
fi
PUSH_OUT=$(git push 2>&1)
PUSH_CODE=$?
if [ $PUSH_CODE -ne 0 ] && printf "%s" "$PUSH_OUT" | grep -qiE "no upstream|set-upstream"; then
    PUSH_OUT=$(git push -u origin HEAD 2>&1)
    PUSH_CODE=$?
fi
if [ $PUSH_CODE -ne 0 ]; then
    echo "===REMORA_WF_ERR==="
    printf "推送分支失败:\n%s\n" "$PUSH_OUT"
    exit 0
fi
echo "===REMORA_WF_PUSHED=1===""##,
            ref_branch = quoted_ref
        )
    } else {
        r##"echo "===REMORA_WF_PUSHED=0===""##.to_string()
    };

    let run_block = match normalized_inputs_json {
        Some(json_str) => {
            let b64_inputs = base64::prelude::BASE64_STANDARD.encode(json_str.as_bytes());
            format!(
                r##"decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
RUN_OUT=$(printf '%s' "{b64_inputs}" | decode_b64 | gh workflow run {wf} --ref {ref_branch} --json 2>&1)
RUN_CODE=$?"##,
                b64_inputs = b64_inputs,
                wf = quoted_wf,
                ref_branch = quoted_ref,
            )
        }
        None => format!(
            r##"RUN_OUT=$(gh workflow run {wf} --ref {ref_branch} 2>&1)
RUN_CODE=$?"##,
            wf = quoted_wf,
            ref_branch = quoted_ref,
        ),
    };

    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_WF_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_WF_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi

{push_block}

{run_block}

if [ $RUN_CODE -ne 0 ]; then
    echo "===REMORA_WF_ERR==="
    printf "%s\n" "$RUN_OUT"
    exit 0
fi

echo "===REMORA_WF_DISPATCH_OK==="
printf "%s\n" "$RUN_OUT"
sleep 1
echo "===REMORA_WF_RUNS==="
gh run list --workflow {wf} --branch {ref_branch} --limit 5 --json databaseId,workflowDatabaseId,workflowName,displayTitle,event,headBranch,status,conclusion,createdAt,url 2>/dev/null || echo "[]"
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        push_block = push_block,
        run_block = run_block,
        wf = quoted_wf,
        ref_branch = quoted_ref,
    )
}

pub fn parse_trigger_workflow_output(
    output: &str,
    workflow_id: u64,
    workflow_path: &str,
    ref_branch: &str,
) -> Result<GitTriggerWorkflowResult> {
    if let Some(pos) = output.find("===REMORA_WF_ERR===") {
        let err_detail = output[pos + "===REMORA_WF_ERR===".len()..].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "触发 GitHub Actions 工作流失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    let raw_trimmed = output.trim();
    if !output.contains("===REMORA_WF_DISPATCH_OK===") {
        let msg = if raw_trimmed.is_empty() {
            "触发工作流命令未正常完成，未收到远端输出".to_string()
        } else {
            format!("触发工作流命令未正常完成:\n{}", raw_trimmed)
        };
        return Err(AppError::Internal(msg));
    }

    let pushed = output.contains("===REMORA_WF_PUSHED=1===");
    let dispatch_section = output
        .split("===REMORA_WF_DISPATCH_OK===")
        .nth(1)
        .and_then(|s| s.split("===REMORA_WF_RUNS===").next())
        .unwrap_or("")
        .trim();

    let runs_json = output
        .split("===REMORA_WF_RUNS===")
        .nth(1)
        .unwrap_or("")
        .trim();
    let recent_runs = parse_gh_run_list_json(runs_json);
    let latest_run = recent_runs.first().cloned();

    let message = if dispatch_section.is_empty() {
        format!("已成功向分支 {} 触发工作流", ref_branch)
    } else {
        dispatch_section.to_string()
    };

    Ok(GitTriggerWorkflowResult {
        workflow_id,
        workflow_path: workflow_path.to_string(),
        ref_branch: ref_branch.to_string(),
        pushed,
        dispatched: true,
        message,
        latest_run,
        recent_runs,
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn gh_trigger_workflow(
    server_id: String,
    repo_path: String,
    workflow_id: u64,
    workflow_path: String,
    ref_branch: String,
    inputs_json: String,
    auto_push: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitTriggerWorkflowResult> {
    let valid_ref = normalize_ref_input(&ref_branch)?;
    let wf_target = resolve_workflow_cli_target(workflow_id, &workflow_path)?;
    let normalized_inputs = normalize_workflow_inputs_json(&inputs_json)?;
    let should_push = auto_push.unwrap_or(false);
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);

    let cmd = build_trigger_workflow_cmd(
        &proxy_prefix,
        &repo_path,
        &wf_target,
        &valid_ref,
        normalized_inputs.as_deref(),
        should_push,
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(45),
        &state,
        Some(&app),
    )
    .await?;

    parse_trigger_workflow_output(&output, workflow_id, &workflow_path, &valid_ref)
}

pub fn build_list_workflow_runs_cmd(
    proxy_prefix: &str,
    repo_path: &str,
    workflow_target: Option<&str>,
    ref_branch: Option<&str>,
) -> String {
    let quoted_path = shell_quote_path(repo_path);
    let wf_flag = match workflow_target {
        Some(w) => format!(" --workflow {}", shell_quote(w)),
        None => String::new(),
    };
    let branch_flag = match ref_branch {
        Some(b) => format!(" --branch {}", shell_quote(b)),
        None => String::new(),
    };

    format!(
        r##"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
{proxy_prefix}cd {path} 2>/dev/null || {{ echo "===REMORA_RUNS_ERR==="; echo "无法进入项目目录"; exit 0; }}
if ! command -v gh >/dev/null 2>&1; then
    echo "===REMORA_RUNS_ERR==="
    echo "远端服务器未安装 GitHub CLI (gh)"
    exit 0
fi
echo "===REMORA_RUNS_JSON==="
gh run list{wf_flag}{branch_flag} --limit 15 --json databaseId,workflowDatabaseId,workflowName,displayTitle,event,headBranch,status,conclusion,createdAt,url 2>&1
"##,
        proxy_prefix = proxy_prefix,
        path = quoted_path,
        wf_flag = wf_flag,
        branch_flag = branch_flag,
    )
}

#[tauri::command]
pub async fn gh_list_workflow_runs(
    server_id: String,
    repo_path: String,
    workflow_id: Option<u64>,
    workflow_path: Option<String>,
    ref_branch: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<GitWorkflowRunInfo>> {
    let wf_target = match (workflow_id, workflow_path.as_deref()) {
        (Some(id), _) if id > 0 => Some(id.to_string()),
        (_, Some(path)) if !path.trim().is_empty() => {
            Some(resolve_workflow_cli_target(0, path)?)
        }
        _ => None,
    };
    let valid_ref = match ref_branch {
        Some(ref r) if !r.trim().is_empty() => Some(normalize_ref_input(r)?),
        _ => None,
    };
    let proxy_prefix = build_remote_proxy_prefix(&state, &server_id);
    let cmd = build_list_workflow_runs_cmd(
        &proxy_prefix,
        &repo_path,
        wf_target.as_deref(),
        valid_ref.as_deref(),
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(20),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_RUNS_ERR===") {
        let err_detail = output[pos + "===REMORA_RUNS_ERR===".len()..].trim();
        return Err(AppError::Internal(err_detail.to_string()));
    }

    let json_part = output
        .split("===REMORA_RUNS_JSON===")
        .nth(1)
        .unwrap_or("")
        .trim();
    if !json_part.starts_with('[') && !json_part.is_empty() {
        return Err(AppError::Internal(json_part.to_string()));
    }
    Ok(parse_gh_run_list_json(json_part))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_workflows_overview_cmd_bash_syntax() {
        for should_fetch in [false, true] {
            for explicit_ref in [None, Some("feat/release-test")] {
                let cmd = build_workflows_overview_cmd(
                    "export http_proxy='http://127.0.0.1:1080'\n",
                    "/ssd0/git/Remora",
                    explicit_ref,
                    should_fetch,
                    "REMORA_ACT_TEST_",
                );
                if cfg!(unix) {
                    let status = std::process::Command::new("bash")
                        .arg("-n")
                        .arg("-c")
                        .arg(&cmd)
                        .status()
                        .expect("failed to run bash -n");
                    assert!(
                        status.success(),
                        "bash -n failed for fetch={should_fetch}, ref={explicit_ref:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_build_trigger_workflow_cmd_bash_syntax_all_combinations() {
        for should_push in [false, true] {
            for inputs in [None, Some(r#"{"target":"desktop","release_tag":""}"#)] {
                let cmd = build_trigger_workflow_cmd(
                    "export http_proxy='http://127.0.0.1:1080'\n",
                    "/ssd0/git/Remora",
                    "353070304",
                    "feat/my-branch",
                    inputs,
                    should_push,
                );
                if should_push {
                    assert!(cmd.contains("echo \"===REMORA_WF_PUSHED=1===\""));
                } else {
                    assert!(cmd.contains("echo \"===REMORA_WF_PUSHED=0===\""));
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
                        "bash -n failed for push={should_push}, has_inputs={}",
                        inputs.is_some()
                    );
                }
            }
        }
    }

    #[test]
    fn test_parse_workflows_overview_decodes_base64_yaml_and_local_only() {
        let m = "REMORA_ACT_TEST_";
        let release_yaml = "'on':\n  workflow_dispatch:\n    inputs:\n      target:\n        type: choice\n        options:\n          - all\n          - desktop\n";
        let custom_yaml = "on: workflow_dispatch\njobs:\n  test:\n    runs-on: ubuntu-latest\n";
        let b64_release = base64::prelude::BASE64_STANDARD.encode(release_yaml.as_bytes());
        let b64_custom = base64::prelude::BASE64_STANDARD.encode(custom_yaml.as_bytes());

        let sample = format!(
            "==={m}CUR_BRANCH===\nfeat/actions\n\
             ==={m}REMOTE_URL===\nhttps://github.com/xzsean666/Remora.git\n\
             ==={m}LOCAL_BRANCHES===\n* feat/actions\n  main\n\
             ==={m}REMOTE_BRANCHES===\n  origin/HEAD -> origin/main\n  origin/main\n\
             ==={m}GH_INSTALLED===\n1\n\
             ==={m}GH_ACCOUNT===\nxzsean666\n\
             ==={m}GH_REPO_OK===\n1\n\
             ==={m}TARGET_REF===\nfeat/actions\n\
             ==={m}DIRTY===\n1\n\
             ==={m}HAS_REMOTE_REF===\n0\n\
             ==={m}UNPUSHED_COUNT===\n2\n\
             ==={m}GH_WORKFLOWS===\n[{{\"id\":353070304,\"name\":\"Release Remora\",\"path\":\".github/workflows/release.yml\",\"state\":\"active\"}}]\n\
             ==={m}WF_YAMLS===\n.github/workflows/release.yml\tworking_tree\t{b64_release}\n.github/workflows/custom.yml\tlocal_ref\t{b64_custom}\n\
             ==={m}GH_RUNS===\n[{{\"databaseId\":48550657438,\"workflowDatabaseId\":353070304,\"workflowName\":\"Release Remora\",\"displayTitle\":\"Release Remora\",\"event\":\"workflow_dispatch\",\"headBranch\":\"main\",\"status\":\"completed\",\"conclusion\":\"success\",\"createdAt\":\"2026-12-10T12:55:26Z\",\"url\":\"https://github.com/xzsean666/Remora/actions/runs/48550657438\"}}]\n"
        );

        let res = parse_workflows_overview_output(&sample, m);
        assert!(res.error.is_none());
        assert_eq!(res.current_branch, "feat/actions");
        assert_eq!(res.target_ref, "feat/actions");
        assert_eq!(res.available_refs, vec!["feat/actions", "main"]);
        assert!(res.is_github_repo);
        assert!(res.gh_installed);
        assert_eq!(res.gh_active_account.as_deref(), Some("xzsean666"));
        assert!(res.has_uncommitted_changes);
        assert!(!res.has_remote_ref);
        assert_eq!(res.unpushed_count, 2);
        assert_eq!(res.workflows.len(), 2);
        assert_eq!(res.workflows[0].id, 353070304);
        assert_eq!(res.workflows[0].yaml_source, "working_tree");
        assert!(res.workflows[0].yaml_content.contains("workflow_dispatch"));
        assert_eq!(res.workflows[1].id, 0);
        assert_eq!(res.workflows[1].state, "local_only");
        assert_eq!(res.workflows[1].path, ".github/workflows/custom.yml");
        assert_eq!(res.recent_runs.len(), 1);
        assert_eq!(res.recent_runs[0].database_id, 48550657438);
    }

    #[test]
    fn test_parse_trigger_workflow_output_rejects_error_or_missing_marker() {
        let err_missing = parse_trigger_workflow_output(
            "bash: -c: line 12: unexpected EOF\n",
            353070304,
            ".github/workflows/release.yml",
            "main",
        )
        .unwrap_err();
        assert!(err_missing.to_string().contains("未正常完成"));

        let err_gh = parse_trigger_workflow_output(
            "===REMORA_WF_PUSHED=0===\n===REMORA_WF_ERR===\ncould not create workflow dispatch event: HTTP 422\n",
            353070304,
            ".github/workflows/release.yml",
            "main",
        )
        .unwrap_err();
        assert!(err_gh.to_string().contains("HTTP 422"));

        let ok = parse_trigger_workflow_output(
            "===REMORA_WF_PUSHED=1===\n===REMORA_WF_DISPATCH_OK===\n✓ Created workflow_dispatch event for release.yml at main\n===REMORA_WF_RUNS===\n[{\"databaseId\":999,\"workflowDatabaseId\":353070304,\"workflowName\":\"Release Remora\",\"displayTitle\":\"Release Remora\",\"event\":\"workflow_dispatch\",\"headBranch\":\"main\",\"status\":\"queued\",\"conclusion\":null,\"createdAt\":\"2026-12-10T13:00:00Z\",\"url\":\"https://github.com/xzsean666/Remora/actions/runs/999\"}]\n",
            353070304,
            ".github/workflows/release.yml",
            "main",
        )
        .unwrap();
        assert!(ok.dispatched);
        assert!(ok.pushed);
        assert_eq!(ok.latest_run.as_ref().map(|r| r.database_id), Some(999));
    }

    #[test]
    fn test_normalize_workflow_inputs_and_resolve_target() {
        assert_eq!(normalize_workflow_inputs_json("{}").unwrap(), None);
        assert_eq!(normalize_workflow_inputs_json("").unwrap(), None);
        let normalized = normalize_workflow_inputs_json(
            r#"{"target":"desktop","dry_run":true,"count":3,"empty":null}"#,
        )
        .unwrap()
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&normalized).unwrap();
        assert_eq!(parsed["target"], "desktop");
        assert_eq!(parsed["dry_run"], "true");
        assert_eq!(parsed["count"], "3");
        assert!(parsed.get("empty").is_none());

        assert_eq!(
            resolve_workflow_cli_target(353070304, ".github/workflows/release.yml").unwrap(),
            "353070304"
        );
        assert_eq!(
            resolve_workflow_cli_target(0, ".github/workflows/build.yml").unwrap(),
            "build.yml"
        );
        assert!(resolve_workflow_cli_target(0, "--bad").is_err());
    }
}
