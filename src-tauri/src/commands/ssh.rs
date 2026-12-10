use std::sync::Arc;
use tauri::{Emitter, State};
use crate::commands::storage::{
    ssh_key_passphrase_keyring_id, ssh_key_private_keyring_id, MASKED_SSH_KEY_MARKER,
};
use crate::connection::{parse_jump_host_spec, ConnectionState, HostKeyPolicy, JumpServerSpec};
use crate::core::{AppError, AuthType, Result, ServerConfig, SshConfigHost};
use crate::ssh_config::load_local_ssh_config_hosts;
use crate::AppState;

fn resolve_server_credentials(
    mut server: ServerConfig,
    state: &AppState,
) -> Result<(ServerConfig, Option<String>)> {
    let mut secret = state.keyring.get_secret(&server.id)?;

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

    Ok((server, secret))
}

fn resolve_jump_spec(target_server: &ServerConfig, state: &AppState) -> Result<Option<JumpServerSpec>> {
    let Some(raw_jump) = target_server.jump_host.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };

    if let Some(jump_srv_id) = raw_jump.strip_prefix("srv:") {
        if jump_srv_id == target_server.id {
            return Err(AppError::InvalidArgument(
                "Jump host cannot reference the target server itself".into(),
            ));
        }
        let jump_cfg = state
            .storage
            .get_server(jump_srv_id)?
            .ok_or_else(|| AppError::NotFound(format!("Jump server '{}' not found", jump_srv_id)))?;
        if jump_cfg.host_key_fingerprint.is_none() {
            return Err(AppError::Security(format!(
                "请先单独连接一次跳板机「{}」以确认其 SSH 主机指纹，再通过它跳转。",
                jump_cfg.name
            )));
        }
        let expected_fp = jump_cfg.host_key_fingerprint.clone();
        let (resolved_cfg, jump_secret) = resolve_server_credentials(jump_cfg, state)?;
        return Ok(Some(JumpServerSpec {
            server: resolved_cfg,
            secret: jump_secret,
            policy: HostKeyPolicy::Strict {
                expected_fingerprint: expected_fp,
            },
        }));
    }

    let (j_user, j_host, j_port) = parse_jump_host_spec(raw_jump, &target_server.username)?;

    // If user entered a jump host matching an existing saved server, reuse its credentials/host key
    if let Ok(all_servers) = state.storage.get_servers() {
        if let Some(matched) = all_servers.into_iter().find(|s| {
            s.id != target_server.id
                && s.host == j_host
                && s.port == j_port
                && s.username == j_user
        }) {
            let fp = matched.host_key_fingerprint.clone();
            let (resolved_cfg, jump_secret) = resolve_server_credentials(matched, state)?;
            return Ok(Some(JumpServerSpec {
                server: resolved_cfg,
                secret: jump_secret,
                policy: HostKeyPolicy::TrustOnFirstUse {
                    expected_fingerprint: fp,
                },
            }));
        }
    }

    // Ad-hoc `[user@]host[:port]` jump host: try default key if present, otherwise SSH Agent
    let default_key = dirs::home_dir().and_then(|home| {
        ["id_ed25519", "id_rsa", "id_ecdsa"]
            .iter()
            .map(|name| home.join(".ssh").join(name))
            .find(|p| p.exists())
            .map(|p| p.to_string_lossy().to_string())
    });

    let ad_hoc = ServerConfig {
        id: format!("jump:{}:{}", j_host, j_port),
        name: format!("Jump {}", raw_jump),
        host: j_host,
        port: j_port,
        username: j_user,
        auth_type: if default_key.is_some() {
            AuthType::PrivateKey
        } else {
            AuthType::Agent
        },
        key_path: default_key,
        default_workspace: None,
        remote_proxy: None,
        remote_no_proxy: None,
        host_key_fingerprint: None,
        jump_host: None,
        created_at: 0,
        updated_at: 0,
    };

    Ok(Some(JumpServerSpec {
        server: ad_hoc,
        secret: None,
        policy: HostKeyPolicy::TrustOnFirstUse {
            expected_fingerprint: None,
        },
    }))
}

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

    let raw_server = state
        .storage
        .get_server(server_id)?
        .ok_or_else(|| AppError::NotFound(format!("Server {} not found", server_id)))?;
    let jump_spec = resolve_jump_spec(&raw_server, state)?;
    let (server, secret) = resolve_server_credentials(raw_server, state)?;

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
        .connect_with_jump_opts(&server, secret.as_deref(), policy, force_reconnect, jump_spec)
        .await;

    if res.is_ok() {
        if let Ok(rules) = state.storage.get_port_forwards(Some(server_id)) {
            for rule in rules.into_iter().filter(|r| r.auto_start) {
                let fwd = state.forward.clone();
                tokio::spawn(async move {
                    if let Err(e) = fwd.start_forward(rule).await {
                        tracing::warn!("Auto-start port forward failed: {}", e);
                    }
                });
            }
        }
    }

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
    state.forward.stop_all_for_server(&server_id).await;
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
    if !state.connection.has_live_handle(&server_id).await {
        state.sftp.close_session(&server_id).await;
        state.transfer.close_session(&server_id).await;
    }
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

#[tauri::command]
pub async fn ssh_ping(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<u64> {
    state.connection.ping_rtt_ms(&server_id).await
}

#[tauri::command]
pub fn list_local_ssh_config_hosts() -> Vec<SshConfigHost> {
    load_local_ssh_config_hosts()
}
