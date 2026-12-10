use std::collections::HashSet;
use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::{do_connect_server_with_opts, ensure_server_connected};
use crate::core::{shell_quote, shell_quote_path, validate_git_ref, AppError, Result};
use crate::AppState;

/// Executes a remote Git/GitHub CLI command and automatically performs one forced SSH
/// reconnect + retry when the underlying SSH channel/session fails.
pub(crate) async fn exec_git_command_with_reconnect(
    server_id: &str,
    cmd: &str,
    timeout: std::time::Duration,
    state: &AppState,
    app: Option<&tauri::AppHandle>,
) -> Result<String> {
    ensure_server_connected(server_id, state, app).await?;
    match state
        .connection
        .exec_command_with_timeout(server_id, cmd, timeout)
        .await
    {
        Ok(out) => Ok(out),
        Err(AppError::Connection(first_err)) => {
            if !state.connection.has_live_handle(server_id).await {
                tracing::warn!(
                    "Git SSH exec failed for server {} ({}), reconnecting dead session and retrying",
                    server_id,
                    first_err
                );
                do_connect_server_with_opts(server_id, None, false, state, app).await?;
            } else {
                tracing::warn!(
                    "Git SSH exec failed for server {} ({}) while pooled connections remain active; retrying once without force-disconnecting",
                    server_id,
                    first_err
                );
            }
            state
                .connection
                .exec_command_with_timeout(server_id, cmd, timeout)
                .await
        }
        Err(other) => Err(other),
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
    #[serde(default)]
    pub unstaged: bool,
    pub raw_status: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GitCommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date_relative: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitStatusResult {
    pub is_repo: bool,
    pub current_branch: Option<String>,
    pub branches: Vec<String>,
    #[serde(default)]
    pub remote_branches: Vec<String>,
    pub changes: Vec<GitFileChange>,
    pub ignored: Vec<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub outgoing_commits: Vec<GitCommitInfo>,
    pub incoming_commits: Vec<GitCommitInfo>,
    pub recent_commits: Vec<GitCommitInfo>,
    pub error: Option<String>,
}

pub fn parse_git_commit_line(line: &str) -> Option<GitCommitInfo> {
    let parts: Vec<&str> = line.split('\t').collect();
    if parts.len() >= 5 {
        Some(GitCommitInfo {
            hash: parts[0].to_string(),
            short_hash: parts[1].to_string(),
            subject: parts[2].to_string(),
            author: parts[3].to_string(),
            date_relative: parts[4].to_string(),
        })
    } else if parts.len() >= 3 {
        Some(GitCommitInfo {
            hash: parts[0].to_string(),
            short_hash: parts[0].chars().take(7).collect(),
            subject: parts[1].to_string(),
            author: parts[2].to_string(),
            date_relative: String::new(),
        })
    } else {
        None
    }
}

fn parse_porcelain_status_line(line: &str) -> Option<GitFileChange> {
    if line.len() < 4 || line.starts_with("!! ") {
        return None;
    }
    let raw_code = &line[0..2];
    let mut file_path = line[3..].trim().to_string();
    if let Some(pos) = file_path.find(" -> ") {
        file_path = file_path[pos + 4..].trim().to_string();
    }
    file_path = file_path.trim_matches('"').to_string();

    let bytes = raw_code.as_bytes();
    let idx_char = bytes[0] as char;
    let wt_char = bytes[1] as char;

    let (status_type, staged, unstaged) = if raw_code == "??" {
        ("U".to_string(), false, true)
    } else {
        let is_staged = matches!(idx_char, 'M' | 'A' | 'D' | 'R' | 'C');
        let is_unstaged = wt_char != ' ' && wt_char != '?';
        let label = match (idx_char, wt_char) {
            ('A', _) => "A",
            ('D', _) | (_, 'D') => "D",
            ('R', _) => "R",
            _ => "M",
        };
        (label.to_string(), is_staged, is_unstaged)
    };

    Some(GitFileChange {
        path: file_path,
        status: status_type,
        staged,
        unstaged,
        raw_status: raw_code.to_string(),
    })
}

fn sanitize_git_file_arg(file_path: &str) -> Result<String> {
    let cleaned = file_path.replace(['\0', '\r', '\n'], "");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("Git file path cannot be empty".into()));
    }
    Ok(trimmed.to_string())
}

fn empty_git_status_result(error: Option<String>) -> GitStatusResult {
    GitStatusResult {
        is_repo: false,
        current_branch: None,
        branches: Vec::new(),
        remote_branches: Vec::new(),
        changes: Vec::new(),
        ignored: Vec::new(),
        upstream: None,
        ahead: 0,
        behind: 0,
        outgoing_commits: Vec::new(),
        incoming_commits: Vec::new(),
        recent_commits: Vec::new(),
        error,
    }
}

pub fn parse_git_status_output(output: &str) -> GitStatusResult {
    if !output.contains("===IS_REPO===") {
        if let Some(pos) = output.find("===GIT_ERR===") {
            let err_msg = output[pos + "===GIT_ERR===".len()..].trim();
            return empty_git_status_result(if err_msg.is_empty() {
                Some("Git 仓库状态检测失败".to_string())
            } else {
                Some(err_msg.to_string())
            });
        }
        return empty_git_status_result(None);
    }

    if output.contains("===NOT_REPO===") {
        return empty_git_status_result(None);
    }

    let mut current_branch = None;
    let mut upstream = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut outgoing_commits = Vec::new();
    let mut incoming_commits = Vec::new();
    let mut recent_commits = Vec::new();
    let mut branches = Vec::new();
    let mut branch_set = HashSet::new();
    let mut remote_branches = Vec::new();
    let mut remote_branch_set = HashSet::new();
    let mut changes = Vec::new();
    let mut ignored = Vec::new();
    let mut ignored_set = HashSet::new();

    let mut section = "";
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed == "===IS_REPO===" {
            section = "branch";
            continue;
        } else if trimmed == "===UPSTREAM===" {
            section = "upstream";
            continue;
        } else if trimmed == "===AHEAD_BEHIND===" {
            section = "ahead_behind";
            continue;
        } else if trimmed == "===OUTGOING===" {
            section = "outgoing";
            continue;
        } else if trimmed == "===INCOMING===" {
            section = "incoming";
            continue;
        } else if trimmed == "===RECENT===" {
            section = "recent";
            continue;
        } else if trimmed == "===BRANCHES===" {
            section = "branches";
            continue;
        } else if trimmed == "===REMOTE_BRANCHES===" {
            section = "remote_branches";
            continue;
        } else if trimmed == "===STATUS===" {
            section = "status";
            continue;
        }

        match section {
            "branch" => {
                if !trimmed.is_empty() && current_branch.is_none() {
                    current_branch = Some(trimmed.to_string());
                }
            }
            "upstream" => {
                if !trimmed.is_empty() && upstream.is_none() {
                    upstream = Some(trimmed.to_string());
                }
            }
            "ahead_behind" => {
                let parts: Vec<&str> = trimmed.split_whitespace().collect();
                if parts.len() >= 2 {
                    ahead = parts[0].parse::<u32>().unwrap_or(0);
                    behind = parts[1].parse::<u32>().unwrap_or(0);
                }
            }
            "outgoing" => {
                if let Some(info) = parse_git_commit_line(line) {
                    outgoing_commits.push(info);
                }
            }
            "incoming" => {
                if let Some(info) = parse_git_commit_line(line) {
                    incoming_commits.push(info);
                }
            }
            "recent" => {
                if let Some(info) = parse_git_commit_line(line) {
                    recent_commits.push(info);
                }
            }
            "branches" => {
                if !trimmed.is_empty() {
                    let clean_branch = trimmed.trim_start_matches('*').trim();
                    if !clean_branch.is_empty() && branch_set.insert(clean_branch.to_string()) {
                        branches.push(clean_branch.to_string());
                    }
                }
            }
            "remote_branches" => {
                if !trimmed.is_empty() && !trimmed.contains(" -> ") {
                    let clean_branch = trimmed.trim_start_matches('*').trim();
                    if !clean_branch.is_empty() && remote_branch_set.insert(clean_branch.to_string()) {
                        remote_branches.push(clean_branch.to_string());
                    }
                }
            }
            "status" => {
                if let Some(stripped) = line.strip_prefix("!! ") {
                    let ign_path = stripped
                        .trim()
                        .trim_matches('"')
                        .trim_end_matches('/')
                        .to_string();
                    if !ign_path.is_empty() && ignored_set.insert(ign_path.clone()) {
                        ignored.push(ign_path);
                    }
                } else if let Some(change) = parse_porcelain_status_line(line) {
                    changes.push(change);
                }
            }
            _ => {}
        }
    }

    if branches.is_empty() {
        if let Some(ref cur) = current_branch {
            if !cur.is_empty() && cur != "HEAD" {
                branches.push(cur.clone());
            }
        }
    }

    if ahead == 0 && !outgoing_commits.is_empty() {
        ahead = outgoing_commits.len() as u32;
    }
    if behind == 0 && !incoming_commits.is_empty() {
        behind = incoming_commits.len() as u32;
    }

    GitStatusResult {
        is_repo: true,
        current_branch,
        branches,
        remote_branches,
        changes,
        ignored,
        upstream,
        ahead,
        behind,
        outgoing_commits,
        incoming_commits,
        recent_commits,
        error: None,
    }
}

#[tauri::command]
pub async fn git_get_status(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GitStatusResult> {
    let quoted_path = shell_quote_path(&repo_path);
    // Prefer --ignored=matching so large ignored directories (node_modules, target, etc.)
    // emit a single directory line instead of tens of thousands of child paths, while
    // falling back to --ignored for older Git (< 2.16) releases.
    let cmd = format!(
        r#"PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
export PATH
if git -C {path} rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    IS_WT=$(git -C {path} rev-parse --is-inside-work-tree 2>/dev/null || echo "")
    if [ "$IS_WT" = "true" ]; then
        echo "===IS_REPO==="
        CUR_B=$(git -C {path} branch --show-current 2>/dev/null || git -C {path} rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
        echo "$CUR_B"
        echo "===UPSTREAM==="
        UPSTREAM=$(git -C {path} rev-parse --abbrev-ref @{{upstream}} 2>/dev/null || echo "")
        echo "$UPSTREAM"
        echo "===AHEAD_BEHIND==="
        if [ -n "$UPSTREAM" ]; then
            git -C {path} rev-list --left-right --count HEAD...@{{upstream}} 2>/dev/null || echo "0	0"
        else
            if [ -n "$CUR_B" ] && git -C {path} rev-parse --verify "origin/$CUR_B" >/dev/null 2>&1; then
                git -C {path} rev-list --left-right --count HEAD..."origin/$CUR_B" 2>/dev/null || echo "0	0"
            else
                BASE=$(git -C {path} merge-base HEAD origin/main 2>/dev/null || git -C {path} merge-base HEAD origin/master 2>/dev/null || echo "")
                if [ -n "$BASE" ]; then
                    CNT=$(git -C {path} rev-list --count "$BASE"..HEAD 2>/dev/null || echo 0)
                    echo "$CNT	0"
                else
                    CNT=$(git -C {path} rev-list --count HEAD 2>/dev/null || echo 0)
                    echo "$CNT	0"
                fi
            fi
        fi
        echo "===OUTGOING==="
        if [ -n "$UPSTREAM" ]; then
            git -C {path} log @{{upstream}}..HEAD --format="%H%x09%h%x09%s%x09%an%x09%cr" -n 50 2>/dev/null || true
        elif [ -n "$CUR_B" ] && git -C {path} rev-parse --verify "origin/$CUR_B" >/dev/null 2>&1; then
            git -C {path} log origin/"$CUR_B"..HEAD --format="%H%x09%h%x09%s%x09%an%x09%cr" -n 50 2>/dev/null || true
        elif [ -n "$BASE" ]; then
            git -C {path} log "$BASE"..HEAD --format="%H%x09%h%x09%s%x09%an%x09%cr" -n 50 2>/dev/null || true
        else
            git -C {path} log -n 50 --format="%H%x09%h%x09%s%x09%an%x09%cr" 2>/dev/null || true
        fi
        echo "===INCOMING==="
        if [ -n "$UPSTREAM" ]; then
            git -C {path} log HEAD..@{{upstream}} --format="%H%x09%h%x09%s%x09%an%x09%cr" -n 20 2>/dev/null || true
        fi
        echo "===RECENT==="
        git -C {path} log -n 5 --format="%H%x09%h%x09%s%x09%an%x09%cr" 2>/dev/null || true
        echo "===BRANCHES==="
        git -C {path} branch --list --no-color 2>/dev/null
        echo "===REMOTE_BRANCHES==="
        git -C {path} branch -r --no-color 2>/dev/null || true
        echo "===STATUS==="
        (git -C {path} -c core.quotepath=false status --porcelain=v1 --ignored=matching -uall 2>/dev/null || git -C {path} -c core.quotepath=false status --porcelain=v1 --ignored -uall 2>/dev/null || true)
    else
        echo "===NOT_REPO==="
    fi
else
    REV_ERR=$(git -C {path} rev-parse --is-inside-work-tree 2>&1 || true)
    if printf "%s" "$REV_ERR" | grep -qi "dubious ownership"; then
        echo "===GIT_ERR==="
        printf "%s\n" "$REV_ERR"
    else
        echo "===NOT_REPO==="
    fi
fi"#,
        path = quoted_path
    );

    let output = match exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(20),
        &state,
        Some(&app),
    )
    .await
    {
        Ok(out) => out,
        Err(e) => {
            return Ok(empty_git_status_result(Some(e.to_string())));
        }
    };

    Ok(parse_git_status_output(&output))
}

pub fn build_git_checkout_command(
    repo_path: &str,
    branch: &str,
    create_new: bool,
    is_remote: bool,
) -> Result<String> {
    let quoted_path = shell_quote_path(repo_path);
    let valid_branch = validate_git_ref(branch)?;
    let quoted_branch = shell_quote(&valid_branch);

    if create_new {
        return Ok(format!("git -C {} checkout -b {}", quoted_path, quoted_branch));
    }

    if is_remote {
        if let Some((_, local_part)) = valid_branch.split_once('/') {
            if !local_part.is_empty() {
                let valid_local = validate_git_ref(local_part)?;
                let quoted_local = shell_quote(&valid_local);
                let quoted_local_ref = shell_quote(&format!("refs/heads/{}", valid_local));
                return Ok(format!(
                    "if git -C {p} show-ref --verify --quiet {local_ref}; then git -C {p} checkout {local}; else git -C {p} checkout -b {local} --track {remote}; fi",
                    p = quoted_path,
                    local_ref = quoted_local_ref,
                    local = quoted_local,
                    remote = quoted_branch
                ));
            }
        }
        return Ok(format!(
            "git -C {} checkout --track {}",
            quoted_path, quoted_branch
        ));
    }

    Ok(format!("git -C {} checkout {}", quoted_path, quoted_branch))
}

#[tauri::command]
pub async fn git_checkout(
    server_id: String,
    repo_path: String,
    branch: String,
    create_new: Option<bool>,
    is_remote: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let cmd = build_git_checkout_command(
        &repo_path,
        &branch,
        create_new.unwrap_or(false),
        is_remote.unwrap_or(false),
    )?;

    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct GhAuthStatus {
    pub is_installed: bool,
    pub active_account: Option<String>,
    pub accounts: Vec<String>,
    pub error: Option<String>,
}

pub fn parse_gh_auth_status(output: &str) -> GhAuthStatus {
    let lower = output.to_lowercase();
    if lower.contains("command not found")
        || lower.contains("not found")
        || lower.contains("no such file")
    {
        return GhAuthStatus {
            is_installed: false,
            active_account: None,
            accounts: Vec::new(),
            error: Some("GitHub CLI (gh) 未在远端服务器安装".to_string()),
        };
    }

    let mut accounts = Vec::new();
    let mut active_account = None;
    let mut current_account: Option<String> = None;

    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(pos) = trimmed.find("account ") {
            let rest = &trimmed[pos + 8..];
            let username = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches('(')
                .trim_matches(')')
                .trim_matches('\'')
                .trim_matches('"');
            if !username.is_empty() {
                let user_str = username.to_string();
                if !accounts.contains(&user_str) {
                    accounts.push(user_str.clone());
                }
                current_account = Some(user_str);
            }
        }

        if trimmed.contains("Active account: true") {
            if let Some(ref cur) = current_account {
                active_account = Some(cur.clone());
            }
        }
    }

    if active_account.is_none() && accounts.len() == 1 {
        active_account = Some(accounts[0].clone());
    }

    GhAuthStatus {
        is_installed: true,
        active_account,
        accounts,
        error: None,
    }
}

#[tauri::command]
pub async fn gh_get_auth_status(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GhAuthStatus> {
    let output = match exec_git_command_with_reconnect(
        &server_id,
        "gh auth status 2>&1",
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
    {
        Ok(out) => out,
        Err(e) => {
            return Ok(GhAuthStatus {
                is_installed: false,
                active_account: None,
                accounts: Vec::new(),
                error: Some(e.to_string()),
            });
        }
    };

    Ok(parse_gh_auth_status(&output))
}

#[tauri::command]
pub async fn gh_switch_account(
    server_id: String,
    username: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<GhAuthStatus> {
    let safe_username: String = username
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    if safe_username.is_empty() {
        return Err(AppError::InvalidArgument(
            "Invalid GitHub username".to_string(),
        ));
    }

    let cmd = format!("gh auth switch --user {} 2>&1", shell_quote(&safe_username));
    let _ = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await?;

    gh_get_auth_status(server_id, state, app).await
}

#[tauri::command]
pub async fn git_get_diff(
    server_id: String,
    repo_path: String,
    file_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let safe_file = sanitize_git_file_arg(&file_path)?;
    let quoted_file = shell_quote(&safe_file);
    let cmd = format!(
        "git -C {path} diff HEAD -- {file} 2>/dev/null || git -C {path} diff --cached -- {file} 2>/dev/null || git -C {path} diff -- {file} 2>&1",
        path = quoted_path,
        file = quoted_file
    );

    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
}

#[tauri::command]
pub async fn git_get_file_head(
    server_id: String,
    repo_path: String,
    file_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let safe_file = sanitize_git_file_arg(&file_path)?;
    let spec = format!("HEAD:{}", safe_file.trim_start_matches("./"));
    let cmd = format!(
        "git -C {} show {} 2>/dev/null || true",
        quoted_path,
        shell_quote(&spec)
    );
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
}

#[tauri::command]
pub async fn git_stage(
    server_id: String,
    repo_path: String,
    file_path: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = match file_path {
        Some(ref fp) if fp.trim() != "." => {
            let safe_file = sanitize_git_file_arg(fp)?;
            format!("git -C {} add -A -- {}", quoted_path, shell_quote(&safe_file))
        }
        _ => format!("git -C {} add -A", quoted_path),
    };
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn git_unstage(
    server_id: String,
    repo_path: String,
    file_path: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = match file_path {
        Some(ref fp) if fp.trim() != "." => {
            let safe_file = sanitize_git_file_arg(fp)?;
            let qf = shell_quote(&safe_file);
            format!(
                "if git -C {p} rev-parse --verify HEAD >/dev/null 2>&1; then git -C {p} reset HEAD -- {f}; else git -C {p} rm --cached -r -- {f}; fi",
                p = quoted_path,
                f = qf
            )
        }
        _ => format!(
            "if git -C {p} rev-parse --verify HEAD >/dev/null 2>&1; then git -C {p} reset HEAD; else git -C {p} rm --cached -r . 2>/dev/null || true; fi",
            p = quoted_path
        ),
    };
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn git_discard(
    server_id: String,
    repo_path: String,
    file_path: String,
    is_untracked: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let quoted_path = shell_quote_path(&repo_path);
    let safe_file = sanitize_git_file_arg(&file_path)?;
    let quoted_file = shell_quote(&safe_file);
    let cmd = if is_untracked.unwrap_or(false) {
        format!(
            "cd {p} && rm -rf -- {f}",
            p = quoted_path,
            f = quoted_file
        )
    } else {
        format!(
            "git -C {p} checkout HEAD -- {f} 2>/dev/null || git -C {p} checkout -- {f}",
            p = quoted_path,
            f = quoted_file
        )
    };
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn git_commit(
    server_id: String,
    repo_path: String,
    message: String,
    stage_all: Option<bool>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    if message.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "Commit message cannot be empty".to_string(),
        ));
    }
    let quoted_path = shell_quote_path(&repo_path);
    use base64::Engine;
    let b64_msg = base64::prelude::BASE64_STANDARD.encode(message.as_bytes());

    let do_stage = stage_all.unwrap_or(true);
    let stage_part = if do_stage {
        format!("git -C {} add -A 2>&1 || true\n", quoted_path)
    } else {
        String::new()
    };

    let cmd = format!(
        r#"
if ! git -C {path} config user.name >/dev/null 2>&1; then
    GH_USER=$(gh api user --jq .login 2>/dev/null || echo "")
    if [ -n "$GH_USER" ]; then
        git -C {path} config user.name "$GH_USER"
    fi
fi
if ! git -C {path} config user.email >/dev/null 2>&1; then
    GH_EMAIL=$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"' 2>/dev/null || echo "")
    if [ -n "$GH_EMAIL" ]; then
        git -C {path} config user.email "$GH_EMAIL"
    else
        GH_USER=$(git -C {path} config user.name 2>/dev/null || echo "")
        if [ -n "$GH_USER" ]; then
            git -C {path} config user.email "${{GH_USER}}@users.noreply.github.com"
        fi
    fi
fi
{stage_part}printf "%s" "{b64}" | base64 -d | git -C {path} commit -F - 2>&1
EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo "===REMORA_GIT_ERR:$EXIT_CODE==="
fi
"#,
        path = quoted_path,
        stage_part = stage_part,
        b64 = b64_msg
    );

    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(15),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_GIT_ERR:") {
        let err_detail = output[..pos].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "Git commit 失败 (未知错误)".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    Ok(output)
}

#[tauri::command]
pub async fn git_push(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"
OUT=$(git -C {path} push 2>&1)
EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ] && printf "%s" "$OUT" | grep -qiE "no upstream|set-upstream"; then
    OUT=$(git -C {path} push -u origin HEAD 2>&1)
    EXIT_CODE=$?
fi
printf "%s\n" "$OUT"
if [ $EXIT_CODE -ne 0 ]; then
    echo "===REMORA_GIT_ERR:$EXIT_CODE==="
fi
"#,
        path = quoted_path
    );
    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(35),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_GIT_ERR:") {
        let err_detail = output[..pos].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "Git push 失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    Ok(output)
}

#[tauri::command]
pub async fn git_pull(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"
git -C {path} pull 2>&1
EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo "===REMORA_GIT_ERR:$EXIT_CODE==="
fi
"#,
        path = quoted_path
    );
    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(35),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_GIT_ERR:") {
        let err_detail = output[..pos].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "Git pull 失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    Ok(output)
}

#[tauri::command]
pub async fn git_sync(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"
OUT=$(git -C {path} pull 2>&1)
EXIT_CODE=$?
if [ $EXIT_CODE -eq 0 ]; then
    PUSH_OUT=$(git -C {path} push 2>&1)
    EXIT_CODE=$?
    if [ $EXIT_CODE -ne 0 ] && printf "%s" "$PUSH_OUT" | grep -qiE "no upstream|set-upstream"; then
        PUSH_OUT=$(git -C {path} push -u origin HEAD 2>&1)
        EXIT_CODE=$?
    fi
    OUT="$OUT
$PUSH_OUT"
fi
printf "%s\n" "$OUT"
if [ $EXIT_CODE -ne 0 ]; then
    echo "===REMORA_GIT_ERR:$EXIT_CODE==="
fi
"#,
        path = quoted_path
    );
    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(45),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_GIT_ERR:") {
        let err_detail = output[..pos].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "Git sync 失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    Ok(output)
}

#[tauri::command]
pub async fn git_get_summary_diff(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"echo "===STATUS==="
git -C {path} -c core.quotepath=false status --short 2>&1
echo "===STAT==="
if git -C {path} diff --cached --stat=120 2>/dev/null | grep -q .; then
    git -C {path} -c core.quotepath=false diff --cached --stat=120 2>/dev/null | head -c 4000
    echo "===DIFF==="
    (git -C {path} -c core.quotepath=false diff --cached -- . ':!pnpm-lock.yaml' ':!package-lock.json' ':!Cargo.lock' ':!yarn.lock' ':!bun.lockb' 2>/dev/null || git -C {path} -c core.quotepath=false diff --cached 2>/dev/null) | head -c 16000
else
    (git -C {path} -c core.quotepath=false diff HEAD --stat=120 2>/dev/null || git -C {path} -c core.quotepath=false diff --stat=120 2>/dev/null) | head -c 4000
    echo "===DIFF==="
    (git -C {path} -c core.quotepath=false diff HEAD -- . ':!pnpm-lock.yaml' ':!package-lock.json' ':!Cargo.lock' ':!yarn.lock' ':!bun.lockb' 2>/dev/null || git -C {path} -c core.quotepath=false diff HEAD 2>/dev/null || git -C {path} -c core.quotepath=false diff 2>/dev/null) | head -c 16000
    UNTRACKED=$(git -C {path} -c core.quotepath=false ls-files --others --exclude-standard 2>/dev/null | head -n 10)
    if [ -n "$UNTRACKED" ]; then
        echo ""
        echo "===UNTRACKED==="
        (cd {path} && printf '%s\n' "$UNTRACKED" | while IFS= read -r uf; do
            [ -f "$uf" ] && echo "--- new file: $uf ---" && head -n 25 "$uf" 2>/dev/null
        done) | head -c 3000
    fi
fi"#,
        path = quoted_path
    );
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
}

#[tauri::command]
pub async fn git_fetch(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"
git -C {path} fetch --prune 2>&1
EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo "===REMORA_GIT_ERR:$EXIT_CODE==="
fi
"#,
        path = quoted_path
    );
    let output = exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(20),
        &state,
        Some(&app),
    )
    .await?;

    if let Some(pos) = output.find("===REMORA_GIT_ERR:") {
        let err_detail = output[..pos].trim();
        return Err(AppError::Internal(if err_detail.is_empty() {
            "Git fetch 失败".to_string()
        } else {
            err_detail.to_string()
        }));
    }

    Ok(output)
}

#[tauri::command]
pub async fn git_show_commit(
    server_id: String,
    repo_path: String,
    commit_hash: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let valid_hash = validate_git_ref(&commit_hash)?;
    let cmd = format!(
        r#"git -C {path} show --stat -p {hash} -- 2>&1 | head -c 100000"#,
        path = quoted_path,
        hash = shell_quote(&valid_hash)
    );
    exec_git_command_with_reconnect(
        &server_id,
        &cmd,
        std::time::Duration::from_secs(10),
        &state,
        Some(&app),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_gh_auth_status() {
        let sample = r#"
github.com
  ✓ Logged in to github.com account 0xcube-666 (/root/.config/gh/hosts.yml)
  - Active account: false
  - Git operations protocol: https

  ✓ Logged in to github.com account xzsean666 (/root/.config/gh/hosts.yml)
  - Active account: true
  - Git operations protocol: https
"#;
        let status = parse_gh_auth_status(sample);
        assert!(status.is_installed);
        assert_eq!(status.active_account.as_deref(), Some("xzsean666"));
        assert_eq!(status.accounts, vec!["0xcube-666".to_string(), "xzsean666".to_string()]);
        assert!(status.error.is_none());
    }

    #[test]
    fn test_parse_gh_not_installed() {
        let sample = "bash: line 1: gh: command not found";
        let status = parse_gh_auth_status(sample);
        assert!(!status.is_installed);
        assert!(status.active_account.is_none());
        assert!(status.accounts.is_empty());
        assert!(status.error.is_some());
    }

    #[test]
    fn test_parse_git_commit_line() {
        let line = "48d6d0327c6109a091d4844338b6ca337bcec965\t48d6d03\tfeat(editor): add mermaid diagram\tdemo-user\t2 hours ago";
        let info = parse_git_commit_line(line).expect("must parse");
        assert_eq!(info.hash, "48d6d0327c6109a091d4844338b6ca337bcec965");
        assert_eq!(info.short_hash, "48d6d03");
        assert_eq!(info.subject, "feat(editor): add mermaid diagram");
        assert_eq!(info.author, "demo-user");
        assert_eq!(info.date_relative, "2 hours ago");
    }

    #[test]
    fn test_parse_porcelain_status_line() {
        let staged_mod = parse_porcelain_status_line("M  src/App.tsx").unwrap();
        assert!(staged_mod.staged);
        assert!(!staged_mod.unstaged);
        assert_eq!(staged_mod.status, "M");

        let both_mod = parse_porcelain_status_line("MM src/App.tsx").unwrap();
        assert!(both_mod.staged);
        assert!(both_mod.unstaged);

        let untracked = parse_porcelain_status_line("?? new_file.ts").unwrap();
        assert!(!untracked.staged);
        assert!(untracked.unstaged);
        assert_eq!(untracked.status, "U");

        assert!(parse_porcelain_status_line("!! node_modules/").is_none());
    }

    #[test]
    fn test_parse_git_status_output_repo_and_ignored_dedup() {
        let sample = "\
===IS_REPO===
main
===UPSTREAM===
origin/main
===AHEAD_BEHIND===
1\t0
===OUTGOING===
===INCOMING===
===RECENT===
===BRANCHES===
* main
  dev
===REMOTE_BRANCHES===
  origin/HEAD -> origin/main
  origin/main
  origin/feat/remote-ide
===STATUS===
 M src/App.tsx
?? new.ts
!! node_modules/
!! node_modules/
!! \"dist/\"
";
        let res = parse_git_status_output(sample);
        assert!(res.is_repo);
        assert!(res.error.is_none());
        assert_eq!(res.current_branch.as_deref(), Some("main"));
        assert_eq!(res.upstream.as_deref(), Some("origin/main"));
        assert_eq!(res.ahead, 1);
        assert_eq!(res.behind, 0);
        assert_eq!(res.branches, vec!["main", "dev"]);
        assert_eq!(res.remote_branches, vec!["origin/main", "origin/feat/remote-ide"]);
        assert_eq!(res.changes.len(), 2);
        assert_eq!(res.ignored, vec!["node_modules", "dist"]);
    }

    #[test]
    fn test_build_git_checkout_command_remote_and_local() {
        let local_cmd = build_git_checkout_command("/repo", "dev", false, false).unwrap();
        assert_eq!(local_cmd, "git -C '/repo' checkout 'dev'");

        let create_cmd = build_git_checkout_command("/repo", "feat/x", true, false).unwrap();
        assert_eq!(create_cmd, "git -C '/repo' checkout -b 'feat/x'");

        let remote_cmd =
            build_git_checkout_command("/repo", "origin/feat/remote-ide", false, true).unwrap();
        assert!(remote_cmd.contains("refs/heads/feat/remote-ide"));
        assert!(remote_cmd.contains("checkout 'feat/remote-ide'"));
        assert!(remote_cmd.contains("checkout -b 'feat/remote-ide' --track 'origin/feat/remote-ide'"));
    }

    #[test]
    fn test_parse_git_status_output_dubious_ownership_error() {
        let sample = "\
===GIT_ERR===
fatal: detected dubious ownership in repository at '/ssd0/git/Remora'
";
        let res = parse_git_status_output(sample);
        assert!(!res.is_repo);
        assert!(res
            .error
            .as_deref()
            .is_some_and(|e| e.contains("dubious ownership")));
    }

    #[test]
    fn test_parse_git_status_output_not_repo() {
        let res = parse_git_status_output("===NOT_REPO===\n");
        assert!(!res.is_repo);
        assert!(res.error.is_none());
    }
}
