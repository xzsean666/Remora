pub mod connection;
pub mod core;
pub mod overview;
pub mod security;
pub mod search;
pub mod sftp;
pub mod storage;
pub mod terminal;
pub mod transfer;

use std::sync::Arc;
use tauri::{Emitter, Manager, State};
use crate::connection::{ConnectionManager, ConnectionState, HostKeyPolicy};
use crate::core::{
    sanitize_remote_entry_name, shell_quote, shell_quote_path, validate_git_ref,
    AppError, AuthType, FileEntry, LayoutPreferences, QuickSnippet, ReadBinaryFileResult,
    ReadFileResult, RecentProject, Result, ServerConfig, ServerOverview, SshKey, WriteFileResult,
};
use crate::overview::OverviewService;
use crate::search::{SearchParams, SearchResult, SearchService};
use crate::security::KeyringService;
use crate::sftp::SftpService;
use crate::storage::StorageService;
use crate::terminal::TerminalManager;
use crate::transfer::{TransferItem, TransferManager};

pub struct AppState {
    pub storage: StorageService,
    pub storage_warning: Option<String>,
    pub keyring: KeyringService,
    pub connection: Arc<ConnectionManager>,
    pub sftp: Arc<SftpService>,
    pub terminal: TerminalManager,
    pub transfer: TransferManager,
    pub overview: Arc<OverviewService>,
}

const KEYRING_AI_API_KEY: &str = "remora:ai_api_key";
const MASKED_SSH_KEY_MARKER: &str = "[SECURED IN KEYRING]";

fn ssh_key_private_keyring_id(id: &str) -> String {
    format!("sshkey:{}:private", id)
}

fn ssh_key_passphrase_keyring_id(id: &str) -> String {
    format!("sshkey:{}:passphrase", id)
}

fn mask_ssh_key_preview(raw: &str) -> String {
    if raw.contains(MASKED_SSH_KEY_MARKER) {
        return raw.to_string();
    }
    let header = raw
        .lines()
        .next()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .unwrap_or("-----BEGIN PRIVATE KEY-----");
    format!("{}\n{}", header, MASKED_SSH_KEY_MARKER)
}

fn migrate_plaintext_ssh_keys_to_keyring(storage: &StorageService, keyring: &KeyringService) {
    let Ok(keys) = storage.get_ssh_keys() else {
        return;
    };
    for key in keys {
        let mut needs_redact = false;
        if !key.private_key.is_empty() && !key.private_key.contains(MASKED_SSH_KEY_MARKER) {
            if keyring
                .set_secret(&ssh_key_private_keyring_id(&key.id), &key.private_key)
                .is_ok()
            {
                needs_redact = true;
            }
        }
        let has_pass = if let Some(ref pass) = key.passphrase {
            if !pass.is_empty() {
                let _ = keyring.set_secret(&ssh_key_passphrase_keyring_id(&key.id), pass);
                needs_redact = true;
                true
            } else {
                key.has_passphrase.unwrap_or(false)
            }
        } else {
            key.has_passphrase.unwrap_or(false)
        };

        if needs_redact {
            let redacted = SshKey {
                id: key.id.clone(),
                name: key.name.clone(),
                private_key: mask_ssh_key_preview(&key.private_key),
                passphrase: None,
                public_key: key.public_key.clone(),
                has_passphrase: Some(has_pass),
                created_at: key.created_at,
                updated_at: key.updated_at,
            };
            let _ = storage.save_ssh_key(&redacted);
        }
    }
}

#[tauri::command]
fn ping(message: String) -> String {
    format!("Backend connected: pong ({})", message)
}

// --- Storage Commands ---

#[tauri::command]
fn get_servers(state: State<'_, Arc<AppState>>) -> Result<Vec<ServerConfig>> {
    state.storage.get_servers()
}

#[tauri::command]
fn save_server(
    server: ServerConfig,
    secret: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.save_server(&server)?;
    if let Some(sec) = secret {
        state.keyring.set_secret(&server.id, &sec)?;
    }
    Ok(())
}

#[tauri::command]
fn delete_server(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_server(&id)?;
    let _ = state.keyring.delete_secret(&id);
    Ok(())
}

#[tauri::command]
fn get_recent_projects(limit: usize, state: State<'_, Arc<AppState>>) -> Result<Vec<RecentProject>> {
    state.storage.get_recent_projects(limit)
}

#[tauri::command]
fn add_recent_project(project: RecentProject, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.add_recent_project(&project)
}

#[tauri::command]
fn remove_recent_project(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.remove_recent_project(&id)
}

#[tauri::command]
fn get_preference(key: String, state: State<'_, Arc<AppState>>) -> Result<Option<String>> {
    state.storage.get_preference(&key)
}

#[tauri::command]
fn set_preference(key: String, value: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.set_preference(&key, &value)
}

#[tauri::command]
fn get_layout_preferences(state: State<'_, Arc<AppState>>) -> Result<LayoutPreferences> {
    state.storage.get_layout_preferences()
}

#[tauri::command]
fn set_layout_preferences(
    prefs: LayoutPreferences,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.set_layout_preferences(&prefs)
}

// --- Quick Snippets Commands ---

#[tauri::command]
fn get_quick_snippets(state: State<'_, Arc<AppState>>) -> Result<Vec<QuickSnippet>> {
    state.storage.get_quick_snippets()
}

#[tauri::command]
fn save_quick_snippet(
    snippet: QuickSnippet,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.save_quick_snippet(&snippet)
}

#[tauri::command]
fn delete_quick_snippet(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_quick_snippet(&id)
}

#[tauri::command]
fn delete_quick_snippet_group(group_name: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_quick_snippet_group(&group_name)
}

#[tauri::command]
fn rename_quick_snippet_group(
    old_name: String,
    new_name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.rename_quick_snippet_group(&old_name, &new_name)
}

#[tauri::command]
fn import_quick_snippets(
    snippets: Vec<QuickSnippet>,
    overwrite: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<usize> {
    state.storage.import_quick_snippets(&snippets, overwrite)
}

#[tauri::command]
fn get_startup_warning(state: State<'_, Arc<AppState>>) -> Option<String> {
    state.storage_warning.clone()
}

#[tauri::command]
fn get_ai_api_key(state: State<'_, Arc<AppState>>) -> Result<Option<String>> {
    state.keyring.get_secret(KEYRING_AI_API_KEY)
}

#[tauri::command]
fn set_ai_api_key(api_key: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        state.keyring.delete_secret(KEYRING_AI_API_KEY)
    } else {
        state.keyring.set_secret(KEYRING_AI_API_KEY, trimmed)
    }
}

#[tauri::command]
fn delete_ai_api_key(state: State<'_, Arc<AppState>>) -> Result<()> {
    state.keyring.delete_secret(KEYRING_AI_API_KEY)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiChatRequest {
    endpoint: String,
    api_key: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
    body: serde_json::Value,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatResponse {
    status: u16,
    content_type: String,
    body: String,
}

fn validate_ai_endpoint(endpoint: &str) -> Result<String> {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("AI endpoint cannot be empty".into()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::InvalidArgument(
            "AI endpoint contains invalid whitespace or control characters".into(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return Err(AppError::InvalidArgument(
            "AI endpoint must start with https:// or http://".into(),
        ));
    };
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err(AppError::InvalidArgument("AI endpoint is missing a valid host".into()));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
async fn ai_chat_completion(
    request: AiChatRequest,
    state: State<'_, Arc<AppState>>,
) -> Result<AiChatResponse> {
    let endpoint = validate_ai_endpoint(&request.endpoint)?;

    let resolved_key = match request.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) => k.to_string(),
        None => state
            .keyring
            .get_secret(KEYRING_AI_API_KEY)?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::InvalidArgument("AI API key is not configured".into())
            })?,
    };

    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Internal(format!("Failed to build HTTP client: {}", e)))?;

    let payload = serde_json::to_string(&request.body)
        .map_err(|e| AppError::InvalidArgument(format!("Invalid AI request body: {}", e)))?;

    let mut req_builder = client
        .post(&endpoint)
        .header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", resolved_key),
        )
        .header(reqwest::header::CONTENT_TYPE, "application/json");

    if let Some(extra_headers) = request.headers {
        for (name, value) in extra_headers {
            let lower_name = name.to_ascii_lowercase();
            if lower_name == "authorization" || lower_name == "content-type" {
                continue;
            }
            if let (Ok(header_name), Ok(header_val)) = (
                reqwest::header::HeaderName::from_bytes(name.as_bytes()),
                reqwest::header::HeaderValue::from_str(&value),
            ) {
                req_builder = req_builder.header(header_name, header_val);
            }
        }
    }

    let resp = req_builder
        .body(payload)
        .send()
        .await
        .map_err(|e| AppError::Connection(format!("AI request failed: {}", e)))?;

    let status = resp.status().as_u16();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Connection(format!("Failed to read AI response body: {}", e)))?;

    Ok(AiChatResponse {
        status,
        content_type,
        body,
    })
}

// --- SSH Key Commands ---

#[tauri::command]
fn get_ssh_keys(state: State<'_, Arc<AppState>>) -> Result<Vec<SshKey>> {
    let mut keys = state.storage.get_ssh_keys()?;
    for k in &mut keys {
        let has_pass = k.has_passphrase.unwrap_or(false)
            || k.passphrase.as_ref().is_some_and(|p| !p.is_empty());
        k.private_key = mask_ssh_key_preview(&k.private_key);
        k.passphrase = None;
        k.has_passphrase = Some(has_pass);
    }
    Ok(keys)
}

#[tauri::command]
fn get_ssh_key(id: String, state: State<'_, Arc<AppState>>) -> Result<Option<SshKey>> {
    let Some(mut k) = state.storage.get_ssh_key(&id)? else {
        return Ok(None);
    };
    let has_pass = k.has_passphrase.unwrap_or(false)
        || state
            .keyring
            .get_secret(&ssh_key_passphrase_keyring_id(&id))?
            .is_some_and(|p| !p.is_empty());
    k.private_key = mask_ssh_key_preview(&k.private_key);
    k.passphrase = None;
    k.has_passphrase = Some(has_pass);
    Ok(Some(k))
}

#[tauri::command]
fn save_ssh_key(key: SshKey, state: State<'_, Arc<AppState>>) -> Result<()> {
    let mut stored_private_preview = key.private_key.clone();
    if !key.private_key.is_empty() && !key.private_key.contains(MASKED_SSH_KEY_MARKER) {
        state
            .keyring
            .set_secret(&ssh_key_private_keyring_id(&key.id), &key.private_key)?;
        stored_private_preview = mask_ssh_key_preview(&key.private_key);
    }

    let has_pass = match key.passphrase {
        Some(ref pass) if !pass.is_empty() => {
            state
                .keyring
                .set_secret(&ssh_key_passphrase_keyring_id(&key.id), pass)?;
            true
        }
        _ => {
            let _ = state.keyring.delete_secret(&ssh_key_passphrase_keyring_id(&key.id));
            false
        }
    };

    let redacted = SshKey {
        id: key.id,
        name: key.name,
        private_key: stored_private_preview,
        passphrase: None,
        public_key: key.public_key,
        has_passphrase: Some(has_pass),
        created_at: key.created_at,
        updated_at: key.updated_at,
    };
    state.storage.save_ssh_key(&redacted)
}

#[tauri::command]
fn delete_ssh_key(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    let _ = state.keyring.delete_secret(&ssh_key_private_keyring_id(&id));
    let _ = state.keyring.delete_secret(&ssh_key_passphrase_keyring_id(&id));
    state.storage.delete_ssh_key(&id)
}

// --- Connection Commands ---

async fn do_connect_server(
    server_id: &str,
    trust_mode: Option<&str>,
    state: &AppState,
    app: Option<&tauri::AppHandle>,
) -> Result<()> {
    do_connect_server_with_opts(server_id, trust_mode, false, state, app).await
}

async fn do_connect_server_with_opts(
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
        let _ = app.emit("connection-state-changed", serde_json::json!({
            "serverId": server_id,
            "state": current_state
        }));
    }

    res.map(|_| ())
}

async fn ensure_server_connected(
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
async fn connect_server(
    server_id: String,
    trust_mode: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    do_connect_server(&server_id, trust_mode.as_deref(), &state, Some(&app)).await
}

#[tauri::command]
async fn disconnect_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    state.terminal.close_all_for_server(&server_id).await;
    state.sftp.close_session(&server_id).await;
    state.overview.clear_cache(&server_id).await;
    let res = state.connection.disconnect(&server_id).await;

    let _ = app.emit("connection-state-changed", serde_json::json!({
        "serverId": server_id,
        "state": ConnectionState::Disconnected
    }));

    res
}

#[tauri::command]
async fn reconnect_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    state.sftp.close_session(&server_id).await;
    state.connection.reconnect(&server_id, Some(app)).await
}

#[tauri::command]
async fn get_connection_state(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ConnectionState> {
    Ok(state.connection.get_state(&server_id).await)
}

#[tauri::command]
async fn get_all_connection_states(
    state: State<'_, Arc<AppState>>,
) -> Result<std::collections::HashMap<String, ConnectionState>> {
    Ok(state.connection.get_all_states().await)
}

// --- SFTP Commands ---

#[tauri::command]
async fn sftp_read_dir(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<FileEntry>> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state.sftp.read_dir(&server_id, &path).await {
        Ok(entries) => Ok(entries),
        Err(e) => {
            tracing::warn!(
                "sftp_read_dir initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.read_dir(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_read_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<ReadFileResult> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state.sftp.read_file(&server_id, &path).await {
        Ok(res) => Ok(res),
        Err(e) => {
            tracing::warn!(
                "sftp_read_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.read_file(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_read_binary_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<ReadBinaryFileResult> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state.sftp.read_binary_file(&server_id, &path).await {
        Ok(res) => Ok(res),
        Err(e) => {
            tracing::warn!(
                "sftp_read_binary_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.read_binary_file(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_write_file(
    server_id: String,
    path: String,
    content: String,
    expected_mtime: Option<u64>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<WriteFileResult> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state
        .sftp
        .write_file(&server_id, &path, &content, expected_mtime)
        .await
    {
        Ok(res) => Ok(res),
        Err(e) => {
            if let AppError::Sftp(ref msg) = e {
                if msg.contains("Conflict detected") {
                    return Err(e);
                }
            }
            tracing::warn!(
                "sftp_write_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state
                .sftp
                .write_file(&server_id, &path, &content, expected_mtime)
                .await
        }
    }
}

#[tauri::command]
async fn sftp_write_binary_file(
    server_id: String,
    path: String,
    data_base64: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state
        .sftp
        .write_binary_file(&server_id, &path, &data_base64)
        .await
    {
        Ok(()) => Ok(()),
        Err(e) => {
            tracing::warn!(
                "sftp_write_binary_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state
                .sftp
                .write_binary_file(&server_id, &path, &data_base64)
                .await
        }
    }
}

pub fn encode_rgba_to_png_base64(width: u32, height: u32, rgba_bytes: &[u8]) -> Result<String> {
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use base64::Engine;

    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| AppError::Internal(format!("PNG header error: {}", e)))?;
        writer
            .write_image_data(rgba_bytes)
            .map_err(|e| AppError::Internal(format!("PNG write error: {}", e)))?;
    }
    Ok(BASE64_STANDARD.encode(&png_bytes))
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn read_clipboard_image_native() -> Result<Option<String>> {
    tokio::task::spawn_blocking(|| {
        let mut cb = match arboard::Clipboard::new() {
            Ok(cb) => cb,
            Err(e) => {
                tracing::warn!("Failed to initialize native clipboard: {}", e);
                return Ok(None);
            }
        };

        match cb.get_image() {
            Ok(img) => {
                let b64 = encode_rgba_to_png_base64(img.width as u32, img.height as u32, &img.bytes)?;
                Ok(Some(b64))
            }
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(e) => {
                tracing::debug!("Clipboard does not contain image: {}", e);
                Ok(None)
            }
        }
    })
    .await
    .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?
}

#[cfg(target_os = "android")]
#[tauri::command]
async fn read_clipboard_image_native() -> Result<Option<String>> {
    Ok(None)
}

#[cfg(any(target_os = "windows", test))]
fn strip_windows_verbatim_prefix(path_str: &str) -> std::borrow::Cow<'_, str> {
    if let Some(rest) = path_str.strip_prefix(r"\\?\UNC\") {
        return std::borrow::Cow::Owned(format!(r"\\{}", rest));
    }
    if let Some(rest) = path_str.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' {
            return std::borrow::Cow::Borrowed(rest);
        }
    }
    std::borrow::Cow::Borrowed(path_str)
}

#[cfg(target_os = "linux")]
fn build_linux_clipboard_payloads(
    paths: &[std::path::PathBuf],
) -> Result<(Vec<String>, String, String)> {
    let mut uris = Vec::with_capacity(paths.len());
    let mut plain_paths = Vec::with_capacity(paths.len());

    for path in paths {
        let abs = std::fs::canonicalize(path).unwrap_or_else(|_| path.clone());
        let uri = glib::filename_to_uri(&abs, None).map_err(|e| {
            AppError::Internal(format!(
                "Failed to convert path {:?} to file URI: {}",
                abs, e
            ))
        })?;
        uris.push(uri.to_string());
        plain_paths.push(abs.to_string_lossy().to_string());
    }

    if uris.is_empty() {
        return Err(AppError::InvalidArgument(
            "No valid files to copy to clipboard".to_string(),
        ));
    }

    let gnome_copied = format!("copy\n{}", uris.join("\n"));
    let plain_text = plain_paths.join("\n");
    Ok((uris, gnome_copied, plain_text))
}

#[cfg(target_os = "linux")]
fn set_linux_clipboard_file_list(
    app: &tauri::AppHandle,
    paths: &[std::path::PathBuf],
) -> Result<()> {
    let (uris, gnome_copied, plain_text) = build_linux_clipboard_payloads(paths)?;
    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<()>>(1);

    app.run_on_main_thread(move || {
        let res = (|| -> Result<()> {
            let display = gdk::Display::default().ok_or_else(|| {
                AppError::Internal("No active GDK display found for Linux clipboard".to_string())
            })?;
            let clipboard = gtk::Clipboard::for_display(&display, &gdk::SELECTION_CLIPBOARD);
            let targets = [
                gtk::TargetEntry::new(
                    "x-special/gnome-copied-files",
                    gtk::TargetFlags::empty(),
                    1,
                ),
                gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 2),
                gtk::TargetEntry::new(
                    "application/x-kde-cutselection",
                    gtk::TargetFlags::empty(),
                    3,
                ),
                gtk::TargetEntry::new("UTF8_STRING", gtk::TargetFlags::empty(), 4),
            ];

            let ok = clipboard.set_with_data(&targets, move |_cb, selection_data, info| {
                match info {
                    1 => {
                        let atom = gdk::Atom::intern("x-special/gnome-copied-files");
                        selection_data.set(&atom, 8, gnome_copied.as_bytes());
                    }
                    2 => {
                        let refs: Vec<&str> = uris.iter().map(|s| s.as_str()).collect();
                        let _ = selection_data.set_uris(&refs);
                    }
                    3 => {
                        let atom = gdk::Atom::intern("application/x-kde-cutselection");
                        selection_data.set(&atom, 8, b"0");
                    }
                    4 => {
                        let _ = selection_data.set_text(&plain_text);
                    }
                    _ => {}
                }
            });

            if !ok {
                return Err(AppError::Internal(
                    "GTK clipboard set_with_data failed (window may have lost focus)".to_string(),
                ));
            }
            clipboard.store();
            Ok(())
        })();
        let _ = tx.send(res);
    })
    .map_err(|e| {
        AppError::Internal(format!(
            "Failed to dispatch Linux clipboard task to main thread: {}",
            e
        ))
    })?;

    rx.recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| AppError::Internal("Timed out setting Linux system clipboard".to_string()))?
}

#[cfg(target_os = "windows")]
fn set_windows_clipboard_file_list(paths: &[std::path::PathBuf]) -> Result<()> {
    use windows_sys::Win32::Foundation::{GlobalFree, HANDLE, POINT};
    use windows_sys::Win32::System::DataExchange::SetClipboardData;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GHND};
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::DROPFILES;

    let mut wide_paths: Vec<Vec<u16>> = Vec::with_capacity(paths.len());
    let header_size = std::mem::size_of::<DROPFILES>();
    let mut data_len = header_size;

    for p in paths {
        let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.clone());
        let raw_str = abs.to_string_lossy();
        let clean = strip_windows_verbatim_prefix(&raw_str);
        if clean.is_empty() {
            continue;
        }
        let wide: Vec<u16> = clean.encode_utf16().chain(std::iter::once(0)).collect();
        data_len += wide.len() * std::mem::size_of::<u16>();
        wide_paths.push(wide);
    }

    if wide_paths.is_empty() {
        return Err(AppError::InvalidArgument(
            "No valid files to copy to Windows clipboard".to_string(),
        ));
    }
    data_len += std::mem::size_of::<u16>(); // Double-null terminator

    let mut attempts = 5usize;
    let _clipboard = loop {
        match clipboard_win::Clipboard::new() {
            Ok(cb) => break cb,
            Err(err) => {
                if attempts == 0 {
                    return Err(AppError::Internal(format!(
                        "Windows clipboard is occupied (error code: {})",
                        err
                    )));
                }
                attempts -= 1;
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
    };

    clipboard_win::raw::empty().map_err(|e| {
        AppError::Internal(format!(
            "Failed to empty Windows clipboard before writing files (error code: {})",
            e
        ))
    })?;

    let dropfiles = DROPFILES {
        pFiles: header_size as u32,
        pt: POINT { x: 0, y: 0 },
        fNC: 0,
        fWide: 1,
    };

    unsafe {
        let h_global = GlobalAlloc(GHND, data_len);
        if h_global.is_null() {
            return Err(AppError::Internal(format!(
                "Failed to allocate clipboard global memory: {}",
                std::io::Error::last_os_error()
            )));
        }

        let data_ptr = GlobalLock(h_global).cast::<u8>();
        if data_ptr.is_null() {
            let err = std::io::Error::last_os_error();
            GlobalFree(h_global);
            return Err(AppError::Internal(format!(
                "Failed to lock clipboard global memory: {}",
                err
            )));
        }

        (data_ptr as *mut DROPFILES).write(dropfiles);
        let mut ptr = data_ptr.add(header_size) as *mut u16;
        for wide in wide_paths {
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            ptr = ptr.add(wide.len());
        }
        ptr.write(0);

        GlobalUnlock(h_global);

        if SetClipboardData(CF_HDROP as u32, h_global as HANDLE).is_null() {
            let err = std::io::Error::last_os_error();
            GlobalFree(h_global);
            return Err(AppError::Internal(format!(
                "SetClipboardData(CF_HDROP) failed: {}",
                err
            )));
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn set_macos_clipboard_file_list(paths: &[std::path::PathBuf]) -> Result<()> {
    let mut cb = arboard::Clipboard::new().map_err(|e| {
        AppError::Internal(format!("Failed to initialize macOS clipboard: {}", e))
    })?;
    cb.set().file_list(paths).map_err(|e| {
        AppError::Internal(format!("Failed to set macOS clipboard file list: {}", e))
    })?;
    Ok(())
}

async fn set_system_clipboard_file_list_for_app(
    app: &tauri::AppHandle,
    paths: &[std::path::PathBuf],
) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        return set_linux_clipboard_file_list(app, paths);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        return tokio::task::spawn_blocking(move || set_windows_clipboard_file_list(&paths_owned))
            .await
            .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        return tokio::task::spawn_blocking(move || set_macos_clipboard_file_list(&paths_owned))
            .await
            .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?;
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, paths);
        return Err(AppError::Internal(
            "Android 暂不支持将文件写入系统剪贴板".to_string(),
        ));
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "windows",
        target_os = "macos",
        target_os = "android"
    )))]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        return tokio::task::spawn_blocking(move || {
            let mut cb = arboard::Clipboard::new().map_err(|e| {
                AppError::Internal(format!("Failed to initialize clipboard: {}", e))
            })?;
            cb.set().file_list(&paths_owned).map_err(|e| {
                AppError::Internal(format!("Failed to set clipboard file list: {}", e))
            })
        })
        .await
        .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?;
    }
}

fn prepare_clipboard_staging_batch(base_dir: &std::path::Path) -> Result<std::path::PathBuf> {
    if !base_dir.exists() {
        std::fs::create_dir_all(base_dir).map_err(|e| {
            AppError::Internal(format!(
                "Failed to create clipboard staging directory: {}",
                e
            ))
        })?;
    }

    let mut existing_batches = Vec::new();
    if let Ok(entries) = std::fs::read_dir(base_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if p.is_dir() && name.starts_with("batch_") {
                existing_batches.push((name, p));
            } else if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    existing_batches.sort_by(|a, b| a.0.cmp(&b.0));
    const KEEP_PREVIOUS_BATCHES: usize = 2;
    let to_remove = existing_batches.len().saturating_sub(KEEP_PREVIOUS_BATCHES);
    for (_, old_path) in existing_batches.into_iter().take(to_remove) {
        let _ = std::fs::remove_dir_all(old_path);
    }

    let ts = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
    let batch_dir = base_dir.join(format!("batch_{:016}_{}", ts, suffix));
    std::fs::create_dir_all(&batch_dir).map_err(|e| {
        AppError::Internal(format!("Failed to create clipboard staging batch: {}", e))
    })?;
    Ok(batch_dir)
}

fn build_remote_copy_script(source_paths: &[String], target_dir: &str) -> String {
    let clean_target = target_dir.trim_end_matches('/');
    let target_dir_str = if clean_target.is_empty() { "/" } else { clean_target };
    let quoted_target = shell_quote(target_dir_str);

    let mut script = format!("DST_DIR={}; ", quoted_target);
    for src in source_paths {
        let clean_src = src.trim_end_matches('/');
        if clean_src.is_empty() {
            continue;
        }
        let quoted_src = shell_quote(clean_src);
        script.push_str(&format!(
            concat!(
                "SRC={src}; ",
                "BASE=$(basename -- \"$SRC\"); ",
                "DEST=\"$DST_DIR/$BASE\"; ",
                "if [ -e \"$DEST\" ] || [ -L \"$DEST\" ]; then ",
                "STEM=\"$BASE\"; EXT=\"\"; ",
                "if [ ! -d \"$SRC\" ]; then case \"$BASE\" in ?*.*) STEM=\"${{BASE%.*}}\"; EXT=\".${{BASE##*.}}\";; esac; fi; ",
                "DEST=\"$DST_DIR/${{STEM}}_copy${{EXT}}\"; ",
                "if [ -e \"$DEST\" ] || [ -L \"$DEST\" ]; then ",
                "IDX=2; ",
                "while [ -e \"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\" ] || [ -L \"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\" ]; do IDX=$((IDX + 1)); done; ",
                "DEST=\"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\"; ",
                "fi; ",
                "fi; ",
                "cp -r -- \"$SRC\" \"$DEST\" || {{ echo \"__REMORA_COPY_ERR__\"; exit 1; }}; "
            ),
            src = quoted_src
        ));
    }
    script
}

async fn copy_file_sftp_to_local(
    session: &Arc<tokio::sync::Mutex<russh_sftp::client::SftpSession>>,
    remote_path: &str,
    local_path: &std::path::Path,
) -> Result<()> {
    use tokio::io::AsyncReadExt;

    if let Some(parent) = local_path.parent() {
        if !parent.exists() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| {
                AppError::Internal(format!("Failed to create local directory: {}", e))
            })?;
        }
    }

    let mut remote_file = {
        let sftp = session.lock().await;
        sftp.open_with_flags(remote_path, russh_sftp::protocol::OpenFlags::READ)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e)))?
    };

    let mut local_file = tokio::fs::File::create(local_path).await.map_err(|e| {
        AppError::Internal(format!("Failed to create local file {:?}: {}", local_path, e))
    })?;

    let mut buffer = vec![0u8; 128 * 1024];
    let mut chunk_count = 0usize;

    loop {
        let n = remote_file.read(&mut buffer).await.map_err(|e| {
            AppError::Sftp(format!("Failed to read remote file: {}", e))
        })?;
        if n == 0 {
            break;
        }
        tokio::io::AsyncWriteExt::write_all(&mut local_file, &buffer[..n]).await.map_err(|e| {
            AppError::Internal(format!("Failed to write local file: {}", e))
        })?;

        chunk_count += 1;
        if chunk_count % 4 == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
    }

    tokio::io::AsyncWriteExt::flush(&mut local_file).await.map_err(|e| {
        AppError::Internal(format!("Failed to flush local file: {}", e))
    })?;

    Ok(())
}

fn copy_dir_recursive_sftp<'a>(
    session: &'a Arc<tokio::sync::Mutex<russh_sftp::client::SftpSession>>,
    remote_dir: &'a str,
    local_dir: &'a std::path::Path,
    depth: usize,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > 20 {
            return Ok(());
        }
        if !local_dir.exists() {
            tokio::fs::create_dir_all(local_dir).await.map_err(|e| {
                AppError::Internal(format!("Failed to create local directory: {}", e))
            })?;
        }

        let entries = {
            let sftp = session.lock().await;
            let dir_res = sftp.read_dir(remote_dir).await.map_err(|e| {
                AppError::Sftp(format!("Failed to read remote directory {}: {}", remote_dir, e))
            })?;
            let mut list = Vec::new();
            for entry in dir_res {
                let name = entry.file_name();
                if name != "." && name != ".." {
                    list.push((name, entry.metadata().is_dir()));
                }
            }
            list
        };

        for (name, is_dir) in entries {
            let safe_name = sanitize_remote_entry_name(&name)?;
            let remote_child = format!("{}/{}", remote_dir.trim_end_matches('/'), safe_name);
            let local_child = local_dir.join(safe_name);
            if is_dir {
                copy_dir_recursive_sftp(session, &remote_child, &local_child, depth + 1).await?;
            } else {
                copy_file_sftp_to_local(session, &remote_child, &local_child).await?;
            }
        }

        Ok(())
    })
}

#[tauri::command]
async fn copy_remote_files_to_clipboard(
    server_id: String,
    paths: Vec<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<String>> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    if paths.is_empty() {
        return Ok(Vec::new());
    }

    #[cfg(target_os = "android")]
    {
        return Err(AppError::Internal(
            "Android 暂不支持将远程文件复制到系统剪贴板".to_string(),
        ));
    }

    #[cfg(not(target_os = "android"))]
    {
        let download_root = TransferManager::get_default_download_dir();
        let legacy_hidden = download_root.join(".clipboard_staging");
        if legacy_hidden.exists() {
            let _ = tokio::fs::remove_dir_all(&legacy_hidden).await;
        }

        let staging_base = download_root.join("clipboard_staging");
        let staging_dir = tokio::task::spawn_blocking(move || {
            prepare_clipboard_staging_batch(&staging_base)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Staging directory task error: {}", e)))??;

        let mut staged_paths = Vec::new();

        // Use transfer SFTP session to ensure no interference with UI tree browsing
        let transfer_session = match state.transfer.get_transfer_sftp_session(&server_id).await {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(
                    "Failed to get transfer session, falling back to main SFTP session: {}",
                    e
                );
                state.sftp.get_or_create_session(&server_id).await?
            }
        };

        for remote_path in &paths {
            let raw_name = std::path::Path::new(remote_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file");
            let name = sanitize_remote_entry_name(raw_name)?;
            let local_dest = staging_dir.join(name);

            // Check if remote is directory or file
            let is_dir = {
                let sftp = transfer_session.lock().await;
                match sftp.metadata(remote_path).await {
                    Ok(meta) => meta.is_dir(),
                    Err(e) => {
                        tracing::warn!("Failed to stat remote path {}: {}", remote_path, e);
                        false
                    }
                }
            };

            if is_dir {
                copy_dir_recursive_sftp(&transfer_session, remote_path, &local_dest, 0).await?;
            } else {
                copy_file_sftp_to_local(&transfer_session, remote_path, &local_dest).await?;
            }

            staged_paths.push(local_dest);
        }

        set_system_clipboard_file_list_for_app(&app, &staged_paths).await?;

        Ok(staged_paths
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect())
    }
}

#[tauri::command]
async fn remote_copy_items(
    server_id: String,
    source_paths: Vec<String>,
    target_dir: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    if source_paths.is_empty() {
        return Ok(());
    }

    let script = build_remote_copy_script(&source_paths, &target_dir);
    let output = state.connection.exec_command(&server_id, &script).await?;
    if output.contains("__REMORA_COPY_ERR__") {
        return Err(AppError::Sftp(format!(
            "Failed to copy remote items to {}: {}",
            target_dir,
            output.replace("__REMORA_COPY_ERR__", "").trim()
        )));
    }
    Ok(())
}

#[tauri::command]
async fn sftp_create_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    match state.sftp.create_file(&server_id, &path).await {
        Ok(()) => Ok(()),
        Err(e) => {
            tracing::warn!(
                "sftp_create_file failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.create_file(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_create_dir(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    match state.sftp.create_dir(&server_id, &path).await {
        Ok(()) => Ok(()),
        Err(e) => {
            tracing::warn!(
                "sftp_create_dir failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.create_dir(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_rename(
    server_id: String,
    old_path: String,
    new_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    match state.sftp.rename(&server_id, &old_path, &new_path).await {
        Ok(()) => Ok(()),
        Err(e) => {
            tracing::warn!(
                "sftp_rename failed for {}: {}. Attempting auto-reconnect...",
                server_id,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.rename(&server_id, &old_path, &new_path).await
        }
    }
}

#[tauri::command]
async fn sftp_remove(
    server_id: String,
    path: String,
    is_dir: bool,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    match state.sftp.remove(&server_id, &path, is_dir).await {
        Ok(()) => Ok(()),
        Err(e) => {
            tracing::warn!(
                "sftp_remove failed for {}: {}. Attempting auto-reconnect...",
                server_id,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.remove(&server_id, &path, is_dir).await
        }
    }
}

#[tauri::command]
async fn sftp_trash(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    match state.sftp.trash(&server_id, &path).await {
        Ok(dest) => Ok(dest),
        Err(e) => {
            tracing::warn!(
                "sftp_trash failed for {}: {}. Attempting auto-reconnect...",
                server_id,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.trash(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_stat(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<FileEntry> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;

    match state.sftp.stat(&server_id, &path).await {
        Ok(entry) => Ok(entry),
        Err(e) => {
            tracing::warn!(
                "sftp_stat initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id,
                path,
                e
            );
            state.sftp.close_session(&server_id).await;
            if state.connection.get_state(&server_id).await != ConnectionState::Connected {
                let _ = do_connect_server(&server_id, None, &state, Some(&app)).await;
            }
            state.sftp.stat(&server_id, &path).await
        }
    }
}

#[tauri::command]
async fn sftp_canonicalize(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let _ = ensure_server_connected(&server_id, &state, Some(&app)).await;
    state.sftp.canonicalize(&server_id, &path).await
}

// --- Terminal Commands ---

#[tauri::command]
async fn terminal_open(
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
    let no_proxy = remote_no_proxy.or_else(|| server_config.as_ref().and_then(|s| s.remote_no_proxy.clone()));

    // If the server connection is not in Connected state, attempt auto-reconnect first
    let current_state = state.connection.get_state(&server_id).await;
    if current_state != ConnectionState::Connected {
        tracing::info!(
            "Server {} is not connected (state: {:?}), attempting auto-reconnect before opening terminal",
            server_id,
            current_state
        );
        do_connect_server(&server_id, None, &state, Some(&app)).await?;
    }

    let first_try = state
        .terminal
        .open(&server_id, cols, rows, initial_dir.clone(), proxy.clone(), no_proxy.clone(), on_data.clone(), Some(app.clone()))
        .await;

    match first_try {
        Ok(backend_id) => Ok(backend_id),
        Err(e) => {
            tracing::warn!(
                "First attempt to open terminal failed for {}: {}, attempting to reconnect SSH server and retry...",
                server_id,
                e
            );
            do_connect_server_with_opts(&server_id, None, true, &state, Some(&app)).await?;
            state
                .terminal
                .open(&server_id, cols, rows, initial_dir, proxy, no_proxy, on_data, Some(app))
                .await
        }
    }
}

#[tauri::command]
async fn terminal_write(
    session_id: String,
    data: Vec<u8>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.write(&session_id, data).await
}

#[tauri::command]
async fn terminal_resize(
    session_id: String,
    cols: u32,
    rows: u32,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.resize(&session_id, cols, rows).await
}

#[tauri::command]
async fn terminal_close(
    session_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.close(&session_id).await
}

#[tauri::command]
async fn terminal_close_all(
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.close_all().await;
    Ok(())
}

#[tauri::command]
async fn terminal_close_all_for_server(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.terminal.close_all_for_server(&server_id).await;
    Ok(())
}

// --- Transfer Commands ---

#[tauri::command]
async fn transfer_upload(
    server_id: String,
    local_path: String,
    remote_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    state
        .transfer
        .start_upload(&server_id, &local_path, &remote_path, Some(app))
        .await
}

#[tauri::command]
async fn transfer_download(
    server_id: String,
    remote_path: String,
    local_path: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let local_path_str = local_path.unwrap_or_default();
    state
        .transfer
        .start_download(&server_id, &remote_path, &local_path_str, Some(app))
        .await
}

#[tauri::command]
async fn transfer_download_folder(
    server_id: String,
    remote_path: String,
    local_path: Option<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    let local_path_str = local_path.unwrap_or_default();
    state
        .transfer
        .start_download_folder(&server_id, &remote_path, &local_path_str, Some(app))
        .await
}

#[tauri::command]
fn get_default_download_dir() -> Result<String> {
    let dir = crate::transfer::TransferManager::get_default_download_dir();
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
async fn open_download_dir<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = crate::transfer::TransferManager::get_default_download_dir();
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    let dir_str = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&dir_str, None::<&str>)
        .map_err(|e| AppError::Internal(format!("Failed to open download folder: {}", e)))?;
    Ok(dir_str)
}

#[tauri::command]
async fn show_item_in_folder<R: tauri::Runtime>(
    path: String,
    app: tauri::AppHandle<R>,
) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let p = std::path::Path::new(&path);
    if p.exists() {
        if p.is_dir() {
            let _ = app.opener().open_path(&path, None::<&str>);
        } else if app.opener().reveal_item_in_dir(p).is_err() {
            if let Some(parent) = p.parent() {
                let _ = app.opener().open_path(parent.to_string_lossy().to_string(), None::<&str>);
            }
        }
    } else if let Some(parent) = p.parent() {
        if parent.exists() {
            let _ = app.opener().open_path(parent.to_string_lossy().to_string(), None::<&str>);
        } else {
            let default_dir = crate::transfer::TransferManager::get_default_download_dir();
            let _ = app.opener().open_path(default_dir.to_string_lossy().to_string(), None::<&str>);
        }
    }
    Ok(())
}

#[tauri::command]
async fn transfer_cancel(
    task_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.transfer.cancel_transfer(&task_id).await
}

#[tauri::command]
async fn transfer_list(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<TransferItem>> {
    Ok(state.transfer.list_transfers().await)
}

#[tauri::command]
async fn transfer_clear_completed(
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.transfer.clear_completed().await;
    Ok(())
}

// --- TMUX Management Commands ---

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
async fn tmux_list_sessions(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<TmuxListResult> {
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
async fn tmux_kill_session(
    server_id: String,
    session_name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    let clean_name = session_name.replace(['\0', '\r', '\n'], "");
    if clean_name.trim().is_empty() {
        return Err(AppError::InvalidArgument("TMUX session name cannot be empty".to_string()));
    }
    let cmd = format!("tmux kill-session -t {} 2>/dev/null || true", shell_quote(clean_name.trim()));
    state.connection.exec_command(&server_id, &cmd).await?;
    Ok(())
}

#[tauri::command]
async fn tmux_new_session(
    server_id: String,
    session_name: String,
    initial_dir: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    let clean_name = session_name.replace(['\0', '\r', '\n'], "");
    if clean_name.trim().is_empty() {
        return Err(AppError::InvalidArgument("TMUX session name cannot be empty".to_string()));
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

// --- Git Integration Commands ---

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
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

fn parse_git_commit_line(line: &str) -> Option<GitCommitInfo> {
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

#[tauri::command]
async fn git_get_status(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<GitStatusResult> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"if git -C {path} rev-parse --is-inside-work-tree >/dev/null 2>&1; then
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
    echo "===STATUS==="
    git -C {path} -c core.quotepath=false status --porcelain=v1 -uall 2>/dev/null
    echo "===IGNORED==="
    git -C {path} -c core.quotepath=false status --porcelain=v1 --ignored 2>/dev/null | grep '^!!' || true
else
    echo "===NOT_REPO==="
fi"#,
        path = quoted_path
    );

    let output = match state.connection.exec_command(&server_id, &cmd).await {
        Ok(out) => out,
        Err(e) => {
            return Ok(GitStatusResult {
                is_repo: false,
                current_branch: None,
                branches: Vec::new(),
                changes: Vec::new(),
                ignored: Vec::new(),
                upstream: None,
                ahead: 0,
                behind: 0,
                outgoing_commits: Vec::new(),
                incoming_commits: Vec::new(),
                recent_commits: Vec::new(),
                error: Some(e.to_string()),
            });
        }
    };

    if output.contains("===NOT_REPO===") || !output.contains("===IS_REPO===") {
        return Ok(GitStatusResult {
            is_repo: false,
            current_branch: None,
            branches: Vec::new(),
            changes: Vec::new(),
            ignored: Vec::new(),
            upstream: None,
            ahead: 0,
            behind: 0,
            outgoing_commits: Vec::new(),
            incoming_commits: Vec::new(),
            recent_commits: Vec::new(),
            error: None,
        });
    }

    let mut current_branch = None;
    let mut upstream = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut outgoing_commits = Vec::new();
    let mut incoming_commits = Vec::new();
    let mut recent_commits = Vec::new();
    let mut branches = Vec::new();
    let mut changes = Vec::new();
    let mut ignored = Vec::new();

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
        } else if trimmed == "===STATUS===" {
            section = "status";
            continue;
        } else if trimmed == "===IGNORED===" {
            section = "ignored";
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
                    if !clean_branch.is_empty() && !branches.contains(&clean_branch.to_string()) {
                        branches.push(clean_branch.to_string());
                    }
                }
            }
            "status" => {
                if line.len() >= 4 {
                    let raw_code = &line[0..2];
                    let mut file_path = line[3..].trim().to_string();
                    if let Some(pos) = file_path.find(" -> ") {
                        file_path = file_path[pos + 4..].trim().to_string();
                    }
                    file_path = file_path.trim_matches('"').to_string();

                    let (status_type, staged) = if raw_code == "??" {
                        ("U".to_string(), false)
                    } else if raw_code.starts_with('A') {
                        ("A".to_string(), true)
                    } else if raw_code.starts_with('D') {
                        ("D".to_string(), true)
                    } else if raw_code.ends_with('D') {
                        ("D".to_string(), false)
                    } else if raw_code.starts_with('R') {
                        ("R".to_string(), true)
                    } else if raw_code.starts_with('M') {
                        ("M".to_string(), true)
                    } else {
                        ("M".to_string(), false)
                    };

                    changes.push(GitFileChange {
                        path: file_path,
                        status: status_type,
                        staged,
                        raw_status: raw_code.to_string(),
                    });
                }
            }
            "ignored" => {
                if line.starts_with("!! ") {
                    let mut ign_path = line[3..].trim().to_string();
                    ign_path = ign_path.trim_matches('"').trim_end_matches('/').to_string();
                    if !ign_path.is_empty() && !ignored.contains(&ign_path) {
                        ignored.push(ign_path);
                    }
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

    // Keep ahead count consistent with outgoing_commits if ahead was 0 but commits exist
    if ahead == 0 && !outgoing_commits.is_empty() {
        ahead = outgoing_commits.len() as u32;
    }
    if behind == 0 && !incoming_commits.is_empty() {
        behind = incoming_commits.len() as u32;
    }

    Ok(GitStatusResult {
        is_repo: true,
        current_branch,
        branches,
        changes,
        ignored,
        upstream,
        ahead,
        behind,
        outgoing_commits,
        incoming_commits,
        recent_commits,
        error: None,
    })
}

#[tauri::command]
async fn git_checkout(
    server_id: String,
    repo_path: String,
    branch: String,
    create_new: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let valid_branch = validate_git_ref(&branch)?;
    let quoted_branch = shell_quote(&valid_branch);
    let cmd = if create_new.unwrap_or(false) {
        format!("git -C {} checkout -b {}", quoted_path, quoted_branch)
    } else {
        format!("git -C {} checkout {}", quoted_path, quoted_branch)
    };

    let output = state.connection.exec_command(&server_id, &cmd).await?;
    Ok(output)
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
    if lower.contains("command not found") || lower.contains("not found") || lower.contains("no such file") {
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
async fn gh_get_auth_status(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<GhAuthStatus> {
    let output = match state
        .connection
        .exec_command_with_timeout(&server_id, "gh auth status 2>&1", std::time::Duration::from_secs(10))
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
async fn gh_switch_account(
    server_id: String,
    username: String,
    state: State<'_, Arc<AppState>>,
) -> Result<GhAuthStatus> {
    let safe_username: String = username
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    if safe_username.is_empty() {
        return Err(AppError::InvalidArgument("Invalid GitHub username".to_string()));
    }

    let cmd = format!("gh auth switch --user {} 2>&1", shell_quote(&safe_username));
    let _ = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(10))
        .await?;

    gh_get_auth_status(server_id, state).await
}

#[tauri::command]
async fn git_get_diff(
    server_id: String,
    repo_path: String,
    file_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let quoted_file = shell_quote(&file_path.replace(['\0', '\r', '\n'], ""));
    let cmd = format!(
        "git -C {path} diff HEAD -- {file} 2>/dev/null || git -C {path} diff --cached -- {file} 2>/dev/null || git -C {path} diff -- {file} 2>&1",
        path = quoted_path,
        file = quoted_file
    );

    let output = state.connection.exec_command(&server_id, &cmd).await?;
    Ok(output)
}

#[tauri::command]
async fn git_commit(
    server_id: String,
    repo_path: String,
    message: String,
    stage_all: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<String> {
    if message.trim().is_empty() {
        return Err(AppError::InvalidArgument("Commit message cannot be empty".to_string()));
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

    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(15))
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
async fn git_push(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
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
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(35))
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
async fn git_pull(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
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
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(35))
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
async fn git_sync(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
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
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(45))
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
async fn git_get_summary_diff(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let cmd = format!(
        r#"echo "===STATUS==="; git -C {path} -c core.quotepath=false status --short 2>&1; echo "===DIFF==="; (git -C {path} diff HEAD 2>/dev/null || git -C {path} diff --cached 2>/dev/null || git -C {path} diff 2>/dev/null) | head -c 4000"#,
        path = quoted_path
    );
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(10))
        .await?;
    Ok(output)
}

#[tauri::command]
async fn git_fetch(
    server_id: String,
    repo_path: String,
    state: State<'_, Arc<AppState>>,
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
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(20))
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
async fn git_show_commit(
    server_id: String,
    repo_path: String,
    commit_hash: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String> {
    let quoted_path = shell_quote_path(&repo_path);
    let valid_hash = validate_git_ref(&commit_hash)?;
    let cmd = format!(
        r#"git -C {path} show --stat -p {hash} -- 2>&1 | head -c 100000"#,
        path = quoted_path,
        hash = shell_quote(&valid_hash)
    );
    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(10))
        .await?;
    Ok(output)
}

// --- Server Overview Command ---

#[tauri::command]
async fn get_server_overview(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ServerOverview> {
    state.overview.get_overview(&server_id).await
}

// --- Search Command ---

#[tauri::command]
async fn search_in_files(
    params: SearchParams,
    state: State<'_, Arc<AppState>>,
) -> Result<SearchResult> {
    SearchService::search_in_files(&state.connection, params).await
}

// --- Window & Lifecycle Commands ---

pub fn open_new_window(app: &tauri::AppHandle) -> Result<()> {
    #[cfg(desktop)]
    {
        let window_id = format!("window-{}", uuid::Uuid::new_v4());
        tauri::WebviewWindowBuilder::new(
            app,
            &window_id,
            tauri::WebviewUrl::App("index.html?new_window=1".into()),
        )
        .title("Remora")
        .inner_size(1280.0, 800.0)
        .min_inner_size(800.0, 600.0)
        .resizable(true)
        .decorations(true)
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
    }
    Ok(())
}

#[tauri::command]
async fn create_new_window(app: tauri::AppHandle) -> Result<()> {
    open_new_window(&app)
}

#[derive(serde::Serialize)]
pub struct AppUpdateMetadata {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<AppUpdateMetadata> {
    use tauri_plugin_updater::UpdaterExt;
    let current_version = app.package_info().version.to_string();

    match app.updater() {
        Ok(updater) => match updater.check().await {
            Ok(Some(update)) => Ok(AppUpdateMetadata {
                available: true,
                current_version,
                latest_version: Some(update.version.clone()),
                body: update.body.clone(),
                date: update.date.map(|d| d.to_string()),
            }),
            Ok(None) => Ok(AppUpdateMetadata {
                available: false,
                current_version,
                latest_version: None,
                body: None,
                date: None,
            }),
            Err(e) => {
                tracing::warn!("Failed to check for updates: {}", e);
                Ok(AppUpdateMetadata {
                    available: false,
                    current_version,
                    latest_version: None,
                    body: None,
                    date: None,
                })
            }
        },
        Err(e) => {
            tracing::warn!("Updater not configured: {}", e);
            Ok(AppUpdateMetadata {
                available: false,
                current_version,
                latest_version: None,
                body: None,
                date: None,
            })
        }
    }
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<()> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| AppError::Internal(e.to_string()))?;
    if let Some(update) = updater.check().await.map_err(|e| AppError::Internal(e.to_string()))? {
        update
            .download_and_install(|_chunk, _total| {}, || {})
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        app.restart();
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            tracing::info!("Single instance notification received: {:?}", argv);
            let has_new_window_arg = argv.iter().any(|arg| arg == "--new-window" || arg == "-n");
            if has_new_window_arg {
                let _ = open_new_window(app);
            } else if let Some(window) = app.webview_windows().values().next() {
                let _ = window.show();
                let _ = window.set_focus();
            } else {
                let _ = open_new_window(app);
            }
        }));
    }

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // 获取 Tauri 2 官方标准跨平台应用持久化数据沙盒目录（Android 下为 /data/user/0/com.remora.app/files）
            let app_data_dir = match app.path().app_data_dir() {
                Ok(dir) => dir,
                Err(e) => {
                    tracing::warn!(
                        "Failed to resolve app_data_dir from Tauri: {}, falling back to default",
                        e
                    );
                    StorageService::default_db_path()
                        .parent()
                        .map(|p| p.to_path_buf())
                        .unwrap_or_else(|| std::path::PathBuf::from("."))
                }
            };

            if let Err(e) = std::fs::create_dir_all(&app_data_dir) {
                tracing::warn!("Failed to create app_data_dir {:?}: {}", app_data_dir, e);
            }

            let db_path = app_data_dir.join("remora.db");
            StorageService::migrate_legacy_db(&db_path);

            tracing::info!("Initializing Remora SQLite database at: {:?}", db_path);
            let mut storage_warning = None;
            let storage = match StorageService::new(&db_path) {
                Ok(s) => s,
                Err(e) => {
                    let msg = format!(
                        "本地数据库打开失败 ({}), 已降级为临时内存模式，重启后配置可能丢失",
                        e
                    );
                    tracing::error!(
                        "Failed to open SQLite database at {:?}: {}, falling back to in-memory",
                        db_path,
                        e
                    );
                    storage_warning = Some(msg);
                    StorageService::new_in_memory().expect("in-memory fallback failed")
                }
            };

            let keyring = KeyringService::with_data_dir(app_data_dir);
            migrate_plaintext_ssh_keys_to_keyring(&storage, &keyring);
            let connection = Arc::new(ConnectionManager::new());
            let sftp = Arc::new(SftpService::new(connection.clone()));
            let terminal = TerminalManager::new(connection.clone());
            let transfer = TransferManager::with_connection(sftp.clone(), connection.clone());
            let overview = Arc::new(OverviewService::new(connection.clone()));

            let app_state = Arc::new(AppState {
                storage,
                storage_warning,
                keyring,
                connection,
                sftp,
                terminal,
                transfer,
                overview,
            });

            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ping,
            get_startup_warning,
            get_ai_api_key,
            set_ai_api_key,
            delete_ai_api_key,
            ai_chat_completion,
            create_new_window,
            check_update,
            install_update,
            get_servers,
            save_server,
            delete_server,
            get_ssh_keys,
            get_ssh_key,
            save_ssh_key,
            delete_ssh_key,
            get_recent_projects,
            add_recent_project,
            remove_recent_project,
            get_preference,
            set_preference,
            get_layout_preferences,
            set_layout_preferences,
            connect_server,
            disconnect_server,
            reconnect_server,
            get_connection_state,
            get_all_connection_states,
            sftp_read_dir,
            sftp_read_file,
            sftp_read_binary_file,
            sftp_write_file,
            sftp_write_binary_file,
            read_clipboard_image_native,
            sftp_create_file,
            sftp_create_dir,
            sftp_rename,
            sftp_remove,
            sftp_trash,
            sftp_stat,
            sftp_canonicalize,
            terminal_open,
            terminal_write,
            terminal_resize,
            terminal_close,
            terminal_close_all,
            terminal_close_all_for_server,
            transfer_upload,
            transfer_download,
            transfer_download_folder,
            transfer_cancel,
            transfer_list,
            transfer_clear_completed,
            get_default_download_dir,
            open_download_dir,
            show_item_in_folder,
            get_quick_snippets,
            save_quick_snippet,
            delete_quick_snippet,
            delete_quick_snippet_group,
            rename_quick_snippet_group,
            import_quick_snippets,
            tmux_list_sessions,
            tmux_kill_session,
            tmux_new_session,
            git_get_status,
            git_checkout,
            git_get_diff,
            git_commit,
            git_push,
            git_pull,
            git_sync,
            git_fetch,
            git_show_commit,
            git_get_summary_diff,
            gh_get_auth_status,
            gh_switch_account,
            get_server_overview,
            search_in_files,
            copy_remote_files_to_clipboard,
            remote_copy_items
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_rgba_to_png_base64() {
        use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
        use base64::Engine;

        // 2x2 RGBA image (red, green, blue, white)
        let rgba = vec![
            255, 0, 0, 255,   // Red
            0, 255, 0, 255,   // Green
            0, 0, 255, 255,   // Blue
            255, 255, 255, 255, // White
        ];
        let res = encode_rgba_to_png_base64(2, 2, &rgba).expect("encode failed");
        assert!(!res.is_empty());

        let decoded = BASE64_STANDARD.decode(&res).expect("decode failed");
        // PNG magic number: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
        assert_eq!(&decoded[0..8], b"\x89PNG\r\n\x1a\n");
    }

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
        let line = "48d6d0327c6109a091d4844338b6ca337bcec965\t48d6d03\tfeat(editor): add mermaid diagram\txzsean666\t2 hours ago";
        let info = parse_git_commit_line(line).expect("must parse");
        assert_eq!(info.hash, "48d6d0327c6109a091d4844338b6ca337bcec965");
        assert_eq!(info.short_hash, "48d6d03");
        assert_eq!(info.subject, "feat(editor): add mermaid diagram");
        assert_eq!(info.author, "xzsean666");
        assert_eq!(info.date_relative, "2 hours ago");
    }

    #[test]
    fn test_strip_windows_verbatim_prefix() {
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\C:\Users\demo\a.txt"), r"C:\Users\demo\a.txt");
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\UNC\server\share\a.txt"), r"\\server\share\a.txt");
        assert_eq!(strip_windows_verbatim_prefix(r"D:\work\test"), r"D:\work\test");
    }

    #[test]
    fn test_prepare_clipboard_staging_batch_prunes_old_batches() {
        let root = std::env::temp_dir().join(format!("remora_stage_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("batch_0000000000000001_aaaaaa")).unwrap();
        std::fs::create_dir_all(root.join("batch_0000000000000002_bbbbbb")).unwrap();
        std::fs::create_dir_all(root.join("batch_0000000000000003_cccccc")).unwrap();

        let new_batch = prepare_clipboard_staging_batch(&root).expect("batch creation failed");
        assert!(new_batch.exists());
        assert!(!root.join("batch_0000000000000001_aaaaaa").exists());
        assert!(root.join("batch_0000000000000002_bbbbbb").exists());
        assert!(root.join("batch_0000000000000003_cccccc").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_build_remote_copy_script_escapes_and_handles_collisions() {
        let script = build_remote_copy_script(
            &["/home/user/it's file.txt".to_string()],
            "/home/user",
        );
        assert!(script.contains("DST_DIR='/home/user';"));
        assert!(script.contains("SRC='/home/user/it'\\''s file.txt';"));
        assert!(script.contains("_copy"));
        assert!(script.contains("__REMORA_COPY_ERR__"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn test_build_linux_clipboard_payloads() {
        let temp_dir = std::env::temp_dir();
        let test_file = temp_dir.join("remora test clip.txt");
        std::fs::write(&test_file, "hello clipboard").unwrap();

        let (uris, gnome_copied, plain_text) =
            build_linux_clipboard_payloads(&[test_file.clone()]).expect("payload build failed");

        assert_eq!(uris.len(), 1);
        assert!(uris[0].starts_with("file:///"));
        assert!(uris[0].contains("remora%20test%20clip.txt"));
        assert!(gnome_copied.starts_with("copy\nfile:///"));
        assert!(plain_text.ends_with("remora test clip.txt"));

        let _ = std::fs::remove_file(&test_file);
    }

    #[test]
    fn test_validate_ai_endpoint() {
        assert_eq!(
            validate_ai_endpoint("  https://integrate.api.nvidia.com/v1/chat/completions  ")
                .unwrap(),
            "https://integrate.api.nvidia.com/v1/chat/completions"
        );
        assert_eq!(
            validate_ai_endpoint("http://127.0.0.1/v1/chat/completions").unwrap(),
            "http://127.0.0.1/v1/chat/completions"
        );
        assert!(validate_ai_endpoint("").is_err());
        assert!(validate_ai_endpoint("file:///etc/passwd").is_err());
        assert!(validate_ai_endpoint("https://").is_err());
        assert!(validate_ai_endpoint("https://example.com/v1\nHeader: bad").is_err());
    }
}
