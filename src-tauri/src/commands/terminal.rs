use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::{do_connect_server, do_connect_server_with_opts, ensure_server_connected};
use crate::connection::ConnectionState;
use crate::core::{shell_quote, shell_quote_path, AppError, Result};
use crate::terminal::TerminalOpenConfig;
use crate::AppState;

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn terminal_open(
    server_id: String,
    cols: u32,
    rows: u32,
    initial_dir: Option<String>,
    remote_proxy: Option<String>,
    remote_no_proxy: Option<String>,
    on_data: tauri::ipc::Channel<Vec<u8>>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let server_config = state.storage.get_server(&server_id).ok().flatten();
    let proxy = remote_proxy.or_else(|| server_config.as_ref().and_then(|s| s.remote_proxy.clone()));
    let no_proxy =
        remote_no_proxy.or_else(|| server_config.as_ref().and_then(|s| s.remote_no_proxy.clone()));

    let current_state = state.connection.get_state(&server_id).await;
    if current_state != ConnectionState::Connected {
        tracing::info!(
            "Server {} is not connected (state: {:?}), attempting auto-reconnect before opening terminal",
            server_id, current_state
        );
        do_connect_server(&server_id, None, &state, Some(&app)).await?;
    }

    let cfg = TerminalOpenConfig {
        cols,
        rows,
        initial_dir: initial_dir.clone(),
        remote_proxy: proxy.clone(),
        remote_no_proxy: no_proxy.clone(),
    };

    let first_try = state
        .terminal
        .open(&server_id, cfg, on_data.clone(), Some(app.clone()))
        .await;

    match first_try {
        Ok(backend_id) => Ok(backend_id),
        Err(e) => {
            if !state.connection.has_live_handle(&server_id).await {
                tracing::warn!(
                    "First attempt to open terminal failed for {} with no live SSH handle ({}), reconnecting SSH server and retrying...",
                    server_id, e
                );
                do_connect_server_with_opts(&server_id, None, false, &state, Some(&app)).await?;
                let retry_cfg = TerminalOpenConfig {
                    cols,
                    rows,
                    initial_dir,
                    remote_proxy: proxy,
                    remote_no_proxy: no_proxy,
                };
                state
                    .terminal
                    .open(&server_id, retry_cfg, on_data, Some(app))
                    .await
            } else {
                tracing::warn!(
                    "Terminal open failed for {} while existing SSH connections remain active: {}",
                    server_id, e
                );
                Err(e)
            }
        }
    }
}

#[tauri::command]
pub async fn terminal_write(
    session_id: String,
    data: Vec<u8>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.write(&session_id, data).await
}

#[tauri::command]
pub async fn terminal_resize(
    session_id: String,
    cols: u32,
    rows: u32,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.resize(&session_id, cols, rows).await
}

#[tauri::command]
pub async fn terminal_close(
    session_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.close(&session_id).await
}

#[tauri::command]
pub async fn terminal_close_all_for_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.close_all_for_server(&server_id).await;
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct TmuxSessionInfo {
    pub name: String,
    pub windows: u32,
    pub attached: bool,
    pub created_at: i64,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct TmuxListResult {
    pub installed: bool,
    pub sessions: Vec<TmuxSessionInfo>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn tmux_list_sessions(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<TmuxListResult> {
    if let Err(e) = ensure_server_connected(&server_id, &state, Some(&app)).await {
        return Ok(TmuxListResult {
            installed: false,
            sessions: vec![],
            error: Some(e.to_string()),
        });
    }
    let script = r##"if ! command -v tmux >/dev/null 2>&1; then echo "NOT_INSTALLED"; else echo "INSTALLED"; tmux list-sessions -F "#{session_name}|#{session_windows}|#{session_attached}|#{session_created}" 2>/dev/null || true; fi"##;
    let output = match state.connection.exec_command(&server_id, script).await {
        Ok(out) => out,
        Err(e) => {
            return Ok(TmuxListResult {
                installed: false,
                sessions: vec![],
                error: Some(e.to_string()),
            });
        }
    };

    let mut lines = output.lines();
    let first_line = lines.next().unwrap_or("").trim();

    if first_line == "NOT_INSTALLED" {
        return Ok(TmuxListResult {
            installed: false,
            sessions: vec![],
            error: None,
        });
    }

    let mut sessions = Vec::new();
    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('|').collect();
        if parts.len() >= 4 {
            let name = parts[0].to_string();
            let windows = parts[1].parse::<u32>().unwrap_or(1);
            let attached = parts[2] == "1" || parts[2].eq_ignore_ascii_case("true");
            let created_at = parts[3].parse::<i64>().unwrap_or(0);
            sessions.push(TmuxSessionInfo {
                name,
                windows,
                attached,
                created_at,
            });
        }
    }

    Ok(TmuxListResult {
        installed: true,
        sessions,
        error: None,
    })
}

#[tauri::command]
pub async fn tmux_kill_session(
    server_id: String,
    session_name: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    let clean_name = session_name.replace(['\0', '\r', '\n'], "");
    if clean_name.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "TMUX session name cannot be empty".to_string(),
        ));
    }
    let cmd = format!(
        "tmux kill-session -t {} 2>/dev/null || true",
        shell_quote(clean_name.trim())
    );
    state.connection.exec_command(&server_id, &cmd).await?;
    Ok(())
}

pub(crate) fn build_tmux_kill_all_cmd() -> &'static str {
    "tmux kill-server 2>/dev/null || true"
}

#[tauri::command]
pub async fn tmux_kill_all_sessions(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    state
        .connection
        .exec_command(&server_id, build_tmux_kill_all_cmd())
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn tmux_new_session(
    server_id: String,
    session_name: String,
    initial_dir: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    let clean_name = session_name.replace(['\0', '\r', '\n'], "");
    if clean_name.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "TMUX session name cannot be empty".to_string(),
        ));
    }
    let mut cmd = format!("tmux new-session -d -s {}", shell_quote(clean_name.trim()));
    if let Some(ref dir) = initial_dir {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            cmd.push_str(&format!(" -c {}", shell_quote_path(trimmed)));
        }
    }
    cmd.push_str(" \\; set -g mouse on \\; unbind-key -n MouseDown3Pane \\; unbind-key -n MouseDown3Status \\; unbind-key -n MouseDown3StatusLeft \\; unbind-key -n M-MouseDown3Pane");
    state.connection.exec_command(&server_id, &cmd).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::build_tmux_kill_all_cmd;

    #[test]
    fn tmux_kill_all_cmd_is_idempotent() {
        assert_eq!(
            build_tmux_kill_all_cmd(),
            "tmux kill-server 2>/dev/null || true"
        );
    }
}
