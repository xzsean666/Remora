use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::ensure_server_connected;
use crate::core::{AppError, ListeningPortInfo, PortForwardRule, PortForwardStatus, Result};
use crate::forward::parse_listening_ports_output;
use crate::AppState;

#[tauri::command]
pub async fn forward_list(
    server_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PortForwardStatus>> {
    let rules = state.storage.get_port_forwards(server_id.as_deref())?;
    Ok(state.forward.get_statuses(rules).await)
}

#[tauri::command]
pub async fn forward_save(
    rule: PortForwardRule,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    if rule.local_port == 0 || rule.remote_port == 0 {
        return Err(AppError::InvalidArgument(
            "Local and remote ports must be between 1 and 65535".into(),
        ));
    }
    if rule.remote_host.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "Remote host cannot be empty".into(),
        ));
    }
    state.storage.save_port_forward(&rule)
}

#[tauri::command]
pub async fn forward_start(
    rule_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let rules = state.storage.get_port_forwards(None)?;
    let rule = rules
        .into_iter()
        .find(|r| r.id == rule_id)
        .ok_or_else(|| AppError::NotFound(format!("Port forward rule '{}' not found", rule_id)))?;
    ensure_server_connected(&rule.server_id, &state, Some(&app)).await?;
    state.forward.start_forward(rule).await
}

#[tauri::command]
pub async fn forward_stop(
    rule_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.forward.stop_forward(&rule_id).await;
    Ok(())
}

#[tauri::command]
pub async fn forward_delete(
    rule_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.forward.stop_forward(&rule_id).await;
    state.storage.delete_port_forward(&rule_id)
}

#[tauri::command]
pub async fn probe_remote_listening_ports(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<ListeningPortInfo>> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    let cmd = "ss -tlnp 2>/dev/null || ss -tln 2>/dev/null || netstat -tln 2>/dev/null || true";
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, cmd, std::time::Duration::from_secs(6))
        .await?;
    Ok(parse_listening_ports_output(&output))
}
