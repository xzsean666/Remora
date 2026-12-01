use std::sync::Arc;
use tauri::{Emitter, State};
use crate::commands::storage::{
    ssh_key_passphrase_keyring_id, ssh_key_private_keyring_id, MASKED_SSH_KEY_MARKER,
};
use crate::connection::{ConnectionState, HostKeyPolicy};
use crate::core::{AppError, AuthType, Result};
use crate::AppState;

pub async fn do_connect_server(
    server_id: &str,
    trust_mode: Option<&str>,
    state: &AppState,
    app: Option<&tauri::AppHandle>,
) -> Result<()> {
    do_connect_server_with_opts(server_id, trust_mode, false, state, app).await
}

pub async fn do_connect_server_with_opts(
    server_id: &str,
    trust_mode: Option<&str>,
    force_reconnect: bool,
    state: &AppState,
    app: Option<&tauri::AppHandle>,
) -> Result<()> {
    let already_healthy = !force_reconnect
        && state.connection.get_state(server_id).await == ConnectionState::Connected
        && state.connection.get_active_handle(server_id).await.is_ok();
    if !already_healthy {
        state.sftp.close_session(server_id).await;
    }

    let mut server = state
        .storage
        .get_server(server_id)?
        .ok_or_else(|| AppError::NotFound(format!("Server {} not found", server_id)))?;
    let mut secret = state.keyring.get_secret(server_id)?;

    // Resolve saved private key & passphrase securely from OS keyring (falling back to DB row if legacy)
    if server.auth_type == AuthType::PrivateKey {
        if let Some(key_id) = server
            .key_path
            .as_deref()
            .map(|kp| kp.strip_prefix("key:").unwrap_or(kp).to_string())
        {
            if let Ok(Some(ssh_key)) = state.storage.get_ssh_key(&key_id) {
                let priv_key = match state.keyring.get_secret(&ssh_key_private_keyring_id(&key_id)) {
                    Ok(Some(v)) if !v.is_empty() => v,
                    _ if !ssh_key.private_key.contains(MASKED_SSH_KEY_MARKER) => ssh_key.private_key,
                    _ => {
                        return Err(AppError::Security(format!(
                            "Saved SSH private key '{}' could not be retrieved from keyring",
                            ssh_key.name
                        )));
                    }
                };
                server.key_path = Some(priv_key);
                if secret.is_none() || secret.as_deref() == Some("") {
                    if let Ok(Some(key_pass)) =
                        state.keyring.get_secret(&ssh_key_passphrase_keyring_id(&key_id))
                    {
                        if !key_pass.is_empty() {
                            secret = Some(key_pass);
                        }
                    } else if ssh_key.passphrase.as_ref().is_some_and(|p| !p.is_empty()) {
                        secret = ssh_key.passphrase;
                    }
                }
            }
        }
    }

    let policy = match trust_mode {
        Some("tofu") => HostKeyPolicy::TrustOnFirstUse {
            expected_fingerprint: server.host_key_fingerprint.clone(),
        },
        Some("override") => HostKeyPolicy::TrustMismatchOverride,
        _ => HostKeyPolicy::Strict {
            expected_fingerprint: server.host_key_fingerprint.clone(),
        },
    };

    let res = state
        .connection
        .connect_with_policy_opts(&server, secret.as_deref(), policy, force_reconnect)
        .await;

    if let Ok(ref host_info) = res {
        if !host_info.fingerprint.is_empty()
            && server.host_key_fingerprint.as_deref() != Some(host_info.fingerprint.as_str())
        {
            if let Err(e) = state
                .storage
                .update_server_host_key_fingerprint(server_id, &host_info.fingerprint)
            {
                tracing::warn!("Failed to persist host key fingerprint for {}: {}", server_id, e);
            }
        }
    }

    let current_state = state.connection.get_state(server_id).await;
    if let Some(app) = app {
        let _ = app.emit(
            "connection-state-changed",
            serde_json::json!({
                "serverId": server_id,
                "state": current_state
            }),
        );
    }

    res.map(|_| ())
}

pub async fn ensure_server_connected(
    server_id: &str,
    state: &AppState,
    app: Option<&tauri::AppHandle>,
) -> Result<()> {
    let current_state = state.connection.get_state(server_id).await;
    if current_state != ConnectionState::Connected
        || state.connection.get_active_handle(server_id).await.is_err()
    {
        tracing::info!(
            "Server {} is not connected (state: {:?}), attempting auto-reconnect before SFTP operation",
            server_id,
            current_state
        );
        do_connect_server_with_opts(server_id, None, false, state, app).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn connect_server(
    server_id: String,
    trust_mode: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    do_connect_server(&server_id, trust_mode.as_deref(), &state, Some(&app)).await
}

#[tauri::command]
pub async fn disconnect_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    state.terminal.close_all_for_server(&server_id).await;
    state.sftp.close_session(&server_id).await;
    state.transfer.close_session(&server_id).await;
    state.overview.clear_cache(&server_id).await;
    let res = state.connection.disconnect(&server_id).await;

    let _ = app.emit(
        "connection-state-changed",
        serde_json::json!({
            "serverId": server_id,
            "state": ConnectionState::Disconnected
        }),
    );

    res
}

#[tauri::command]
pub async fn reconnect_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    state.sftp.close_session(&server_id).await;
    state.transfer.close_session(&server_id).await;
    state.connection.reconnect(&server_id, Some(app)).await
}

#[tauri::command]
pub async fn get_connection_state(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ConnectionState> {
    Ok(state.connection.get_state(&server_id).await)
}

#[tauri::command]
pub async fn get_all_connection_states(
    state: State<'_, Arc<AppState>>,
) -> Result<std::collections::HashMap<String, ConnectionState>> {
    Ok(state.connection.get_all_states().await)
}
