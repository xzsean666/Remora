use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::{Mutex, RwLock};
use tracing::{error, info, warn};
use russh::client::Handle;
use crate::connection::client_handler::{verify_host_key, ClientHandler, HostKeyInfo, HostKeyPolicy};
use crate::connection::state::ConnectionState;
use crate::core::{AppError, AuthType, Result, ServerConfig};

pub struct ConnectionSession {
    pub server_id: String,
    pub server: ServerConfig,
    pub secret: Option<String>,
    pub state: Arc<RwLock<ConnectionState>>,
    pub handle: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
    pub active_generation: Arc<AtomicU64>,
    pub next_generation: Arc<AtomicU64>,
}

#[derive(Clone)]
pub struct ConnectionManager {
    sessions: Arc<RwLock<HashMap<String, Arc<RwLock<ConnectionSession>>>>>,
    connect_locks: Arc<RwLock<HashMap<String, Arc<Mutex<()>>>>>,
    reconnecting: Arc<RwLock<HashSet<String>>>,
}

pub fn expand_home_dir(path_str: &str) -> std::path::PathBuf {
    let clean_path = path_str.trim().trim_matches('\'').trim_matches('"');
    if let Some(stripped) = clean_path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(stripped);
        }
    } else if clean_path == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    std::path::PathBuf::from(clean_path)
}

impl ConnectionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            connect_locks: Arc::new(RwLock::new(HashMap::new())),
            reconnecting: Arc::new(RwLock::new(HashSet::new())),
        }
    }

    async fn get_connect_lock(&self, server_id: &str) -> Arc<Mutex<()>> {
        {
            let locks = self.connect_locks.read().await;
            if let Some(lock) = locks.get(server_id) {
                return lock.clone();
            }
        }
        let mut locks = self.connect_locks.write().await;
        locks
            .entry(server_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn get_state(&self, server_id: &str) -> ConnectionState {
        let sessions = self.sessions.read().await;
        if let Some(session_lock) = sessions.get(server_id) {
            let session = session_lock.read().await;
            let current_state = session.state.read().await.clone();
            current_state
        } else {
            ConnectionState::Disconnected
        }
    }

    pub async fn get_all_states(&self) -> HashMap<String, ConnectionState> {
        let sessions = self.sessions.read().await;
        let mut map = HashMap::new();
        for (id, session_lock) in sessions.iter() {
            let session = session_lock.read().await;
            let current_state = session.state.read().await.clone();
            map.insert(id.clone(), current_state);
        }
        map
    }

    pub async fn set_state(&self, server_id: &str, new_state: ConnectionState) {
        let sessions = self.sessions.read().await;
        if let Some(session_lock) = sessions.get(server_id) {
            let session = session_lock.read().await;
            *session.state.write().await = new_state;
        }
    }

    pub async fn connect(
        &self,
        server: &ServerConfig,
        secret: Option<&str>,
    ) -> Result<()> {
        let policy = HostKeyPolicy::Strict {
            expected_fingerprint: server.host_key_fingerprint.clone(),
        };
        let _ = self.connect_with_policy(server, secret, policy).await?;
        Ok(())
    }

    pub async fn connect_with_policy(
        &self,
        server: &ServerConfig,
        secret: Option<&str>,
        policy: HostKeyPolicy,
    ) -> Result<HostKeyInfo> {
        self.connect_with_policy_opts(server, secret, policy, false)
            .await
    }

    pub async fn connect_with_policy_opts(
        &self,
        server: &ServerConfig,
        secret: Option<&str>,
        policy: HostKeyPolicy,
        force_reconnect: bool,
    ) -> Result<HostKeyInfo> {
        let per_server_lock = self.get_connect_lock(&server.id).await;
        let _guard = per_server_lock.lock().await;

        // Coalesce concurrent connect/ensure requests onto an already-healthy active session
        // unless caller explicitly requested a forced reconnect or connection settings changed.
        if !force_reconnect {
            let sessions = self.sessions.read().await;
            if let Some(existing_lock) = sessions.get(&server.id) {
                let mut existing = existing_lock.write().await;
                let is_connected = *existing.state.read().await == ConnectionState::Connected;
                let has_live_handle = existing
                    .handle
                    .read()
                    .await
                    .as_ref()
                    .is_some_and(|h| !h.is_closed());
                let same_endpoint = existing.server.host == server.host
                    && existing.server.port == server.port
                    && existing.server.username == server.username
                    && existing.server.auth_type == server.auth_type
                    && existing.server.key_path == server.key_path;

                if is_connected && has_live_handle && same_endpoint {
                    if let Some(ref fp) = existing.server.host_key_fingerprint {
                        let existing_info = HostKeyInfo {
                            algorithm: "cached".to_string(),
                            fingerprint: fp.clone(),
                        };
                        if verify_host_key(&policy, &existing_info).is_ok() {
                            if secret.is_some() {
                                existing.secret = secret.map(|s| s.to_string());
                            }
                            existing.server.remote_proxy = server.remote_proxy.clone();
                            existing.server.remote_no_proxy = server.remote_no_proxy.clone();
                            info!(
                                "Reusing existing active SSH connection for server {}",
                                server.name
                            );
                            return Ok(existing_info);
                        }
                    }
                }
            }
        }

        let state_arc = Arc::new(RwLock::new(ConnectionState::Connecting));
        let handle_arc: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>> =
            Arc::new(RwLock::new(None));

        // Preserve any active handle while attempting new connect so a failed connect
        // does not destroy an active session prematurely; register session if missing.
        {
            let mut sessions = self.sessions.write().await;
            if let Some(existing_lock) = sessions.get(&server.id) {
                let mut existing = existing_lock.write().await;
                existing.server = server.clone();
                if secret.is_some() {
                    existing.secret = secret.map(|s| s.to_string());
                }
                *existing.state.write().await = ConnectionState::Connecting;
            } else {
                let session = Arc::new(RwLock::new(ConnectionSession {
                    server_id: server.id.clone(),
                    server: server.clone(),
                    secret: secret.map(|s| s.to_string()),
                    state: state_arc.clone(),
                    handle: handle_arc.clone(),
                    active_generation: Arc::new(AtomicU64::new(0)),
                    next_generation: Arc::new(AtomicU64::new(0)),
                }));
                sessions.insert(server.id.clone(), session);
            }
        }

        let (session_state_arc, session_handle_arc, active_gen_arc, conn_gen) = {
            let sessions = self.sessions.read().await;
            let session = sessions.get(&server.id).unwrap().read().await;
            let gen = session.next_generation.fetch_add(1, Ordering::SeqCst) + 1;
            (
                session.state.clone(),
                session.handle.clone(),
                session.active_generation.clone(),
                gen,
            )
        };

        let mut config = russh::client::Config::default();
        config.nodelay = true;
        config.keepalive_interval = Some(Duration::from_secs(20));
        config.keepalive_max = 6;
        let config = Arc::new(config);

        let handler = ClientHandler::new(
            server.id.clone(),
            session_state_arc.clone(),
            session_handle_arc,
            conn_gen,
            active_gen_arc.clone(),
            policy,
        );
        let observed_key_ref = handler.observed_key.clone();
        let mismatch_ref = handler.key_mismatch.clone();
        let addr = format!("{}:{}", server.host, server.port);

        info!("Connecting to SSH server {} at {}", server.name, addr);
        let mut handle = match tokio::time::timeout(
            Duration::from_secs(10),
            russh::client::connect(config, addr.as_str(), handler),
        )
        .await
        {
            Ok(Ok(h)) => h,
            Ok(Err(e)) => {
                let mismatch = mismatch_ref
                    .lock()
                    .unwrap_or_else(|err| err.into_inner())
                    .clone();
                if let Some((expected, offered)) = mismatch {
                    let err_msg = format!(
                        "HOST_KEY_MISMATCH|{}|{}|{}|{}|{}",
                        server.host, server.port, offered.algorithm, expected, offered.fingerprint
                    );
                    *session_state_arc.write().await = ConnectionState::Failed {
                        error: err_msg.clone(),
                    };
                    return Err(AppError::Security(err_msg));
                }

                let observed = observed_key_ref
                    .lock()
                    .unwrap_or_else(|err| err.into_inner())
                    .clone();
                if let Some(offered) = observed {
                    if server.host_key_fingerprint.is_none() {
                        let err_msg = format!(
                            "HOST_KEY_UNVERIFIED|{}|{}|{}|{}",
                            server.host, server.port, offered.algorithm, offered.fingerprint
                        );
                        *session_state_arc.write().await = ConnectionState::Disconnected;
                        return Err(AppError::Security(err_msg));
                    }
                }

                let err_msg = format!("SSH TCP connect failed: {}", e);
                *session_state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                return Err(AppError::Connection(err_msg));
            }
            Err(_) => {
                let err_msg = "SSH connection timed out".to_string();
                *session_state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                return Err(AppError::Connection(err_msg));
            }
        };

        let verified_info = observed_key_ref
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or(HostKeyInfo {
                algorithm: "unknown".to_string(),
                fingerprint: String::new(),
            });

        // Authenticate based on AuthType
        let auth_res = match server.auth_type {
            AuthType::Password => {
                let pwd = secret.unwrap_or("");
                handle.authenticate_password(&server.username, pwd).await
            }
            AuthType::PrivateKey => {
                if let Some(ref path_or_content) = server.key_path {
                    let key = if path_or_content.contains("BEGIN ") || path_or_content.contains("PRIVATE KEY") {
                        match russh::keys::decode_secret_key(path_or_content, secret) {
                            Ok(k) => k,
                            Err(e) => {
                                let err_msg = format!("Failed to decode private key: {}", e);
                                warn!("{}", err_msg);
                                *session_state_arc.write().await = ConnectionState::Failed {
                                    error: err_msg.clone(),
                                };
                                return Err(AppError::Security(err_msg));
                            }
                        }
                    } else {
                        let expanded_path = expand_home_dir(path_or_content);
                        match russh::keys::load_secret_key(&expanded_path, secret) {
                            Ok(k) => k,
                            Err(e) => {
                                let err_msg = format!(
                                    "Failed to load private key from '{}': {}",
                                    expanded_path.display(),
                                    e
                                );
                                warn!("{}", err_msg);
                                *session_state_arc.write().await = ConnectionState::Failed {
                                    error: err_msg.clone(),
                                };
                                return Err(AppError::Security(err_msg));
                            }
                        }
                    };
                    let key_with_alg = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None);
                    handle
                        .authenticate_publickey(&server.username, key_with_alg)
                        .await
                } else {
                    let err_msg = "Private key path or content not specified".to_string();
                    *session_state_arc.write().await = ConnectionState::Failed {
                        error: err_msg.clone(),
                    };
                    return Err(AppError::Security(err_msg));
                }
            }
            #[cfg(unix)]
            AuthType::Agent => {
                match russh::keys::agent::client::AgentClient::connect_env().await {
                    Ok(mut agent) => {
                        let mut authenticated = false;
                        if let Ok(identities) = agent.request_identities().await {
                            for identity in identities {
                                let key = identity.public_key().into_owned();
                                if let Ok(russh::client::AuthResult::Success) =
                                    handle
                                        .authenticate_publickey_with(
                                            &server.username,
                                            key,
                                            None,
                                            &mut agent,
                                        )
                                        .await
                                {
                                    authenticated = true;
                                    break;
                                }
                            }
                        }
                        if authenticated {
                            Ok(russh::client::AuthResult::Success)
                        } else {
                            Err(russh::Error::NoAuthMethod)
                        }
                    }
                    Err(e) => {
                        warn!("SSH Agent unavailable: {}", e);
                        Err(russh::Error::NoAuthMethod)
                    }
                }
            }
            #[cfg(windows)]
            AuthType::Agent => {
                let mut authenticated = false;
                if let Ok(mut agent) = russh::keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
                    if let Ok(identities) = agent.request_identities().await {
                        for identity in identities {
                            let key = identity.public_key().into_owned();
                            if let Ok(russh::client::AuthResult::Success) =
                                handle
                                    .authenticate_publickey_with(
                                        &server.username,
                                        key,
                                        None,
                                        &mut agent,
                                    )
                                    .await
                            {
                                authenticated = true;
                                break;
                            }
                        }
                    }
                }
                if !authenticated {
                    if let Ok(mut agent) = russh::keys::agent::client::AgentClient::connect_pageant().await {
                        if let Ok(identities) = agent.request_identities().await {
                            for identity in identities {
                                let key = identity.public_key().into_owned();
                                if let Ok(russh::client::AuthResult::Success) =
                                    handle
                                        .authenticate_publickey_with(
                                            &server.username,
                                            key,
                                            None,
                                            &mut agent,
                                        )
                                        .await
                                {
                                    authenticated = true;
                                    break;
                                }
                            }
                        }
                    }
                }
                if authenticated {
                    Ok(russh::client::AuthResult::Success)
                } else {
                    warn!("SSH Agent (named pipe / Pageant) unavailable or failed to authenticate");
                    Err(russh::Error::NoAuthMethod)
                }
            }
            #[cfg(not(any(unix, windows)))]
            AuthType::Agent => {
                warn!("SSH Agent is not supported on this platform");
                Err(russh::Error::NoAuthMethod)
            }
        };

        match auth_res {
            Ok(russh::client::AuthResult::Success) => {
                info!("SSH authentication succeeded for {}", server.name);
                let mut updated_server = server.clone();
                if !verified_info.fingerprint.is_empty() {
                    updated_server.host_key_fingerprint = Some(verified_info.fingerprint.clone());
                }

                let old_handle = {
                    let sessions = self.sessions.read().await;
                    let session_lock = sessions.get(&server.id).unwrap();
                    let mut session = session_lock.write().await;
                    session.server = updated_server;
                    // Advance active generation BEFORE replacing/disconnecting old_handle so
                    // the old handle's async disconnected() callback ignores this transition.
                    session.active_generation.store(conn_gen, Ordering::SeqCst);
                    *session.state.write().await = ConnectionState::Connected;
                    let mut handle_guard = session.handle.write().await;
                    handle_guard.replace(Arc::new(handle))
                };

                if let Some(prev) = old_handle {
                    if !prev.is_closed() {
                        let _ = prev.disconnect(russh::Disconnect::ByApplication, "", "").await;
                    }
                }

                Ok(verified_info)
            }
            Ok(other) => {
                let err_msg = format!("SSH authentication rejected: {:?}", other);
                warn!("{}", err_msg);
                let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "").await;
                *session_state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                Err(AppError::Connection(err_msg))
            }
            Err(e) => {
                let err_msg = format!("SSH authentication failed: {}", e);
                warn!("{}", err_msg);
                let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "").await;
                *session_state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                Err(AppError::Connection(err_msg))
            }
        }
    }

    pub async fn disconnect(&self, server_id: &str) -> Result<()> {
        let old_handle = {
            let mut sessions = self.sessions.write().await;
            if let Some(session_lock) = sessions.remove(server_id) {
                let session = session_lock.read().await;
                session.active_generation.store(0, Ordering::SeqCst);
                *session.state.write().await = ConnectionState::Disconnected;
                let mut handle_guard = session.handle.write().await;
                handle_guard.take()
            } else {
                None
            }
        };

        if let Some(handle) = old_handle {
            let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "").await;
        }
        Ok(())
    }

    pub async fn get_active_handle(&self, server_id: &str) -> Result<Arc<Handle<ClientHandler>>> {
        let handle_opt = {
            let sessions = self.sessions.read().await;
            let session_lock = sessions.get(server_id).ok_or_else(|| {
                AppError::Connection(format!("Server {} not connected", server_id))
            })?;
            let session = session_lock.read().await;
            let guard = session.handle.read().await;
            guard.clone()
        };

        let handle = handle_opt.ok_or_else(|| {
            AppError::Connection(format!("Server {} handle is not active", server_id))
        })?;

        if handle.is_closed() {
            self.clear_closed_handle(server_id).await;
            return Err(AppError::Connection(format!(
                "SSH connection for {} has terminated",
                server_id
            )));
        }

        Ok(handle)
    }

    async fn clear_closed_handle(&self, server_id: &str) {
        let sessions = self.sessions.read().await;
        if let Some(session_lock) = sessions.get(server_id) {
            let session = session_lock.read().await;
            let mut guard = session.handle.write().await;
            if guard.as_ref().is_some_and(|h| h.is_closed()) {
                *guard = None;
                *session.state.write().await = ConnectionState::Disconnected;
            }
        }
    }

    pub async fn open_channel(&self, server_id: &str) -> Result<russh::Channel<russh::client::Msg>> {
        // Retrieve Arc<Handle> and immediately release all locks BEFORE awaiting channel_open_session.
        // This guarantees channel multiplexing is lock-free across SFTP, Terminal, and Git commands.
        let handle = self.get_active_handle(server_id).await?;
        match tokio::time::timeout(Duration::from_secs(15), handle.channel_open_session()).await {
            Ok(Ok(ch)) => Ok(ch),
            Ok(Err(e)) => {
                if handle.is_closed() {
                    self.clear_closed_handle(server_id).await;
                }
                Err(AppError::Connection(format!("Failed to open SSH channel: {}", e)))
            }
            Err(_) => {
                if handle.is_closed() {
                    self.clear_closed_handle(server_id).await;
                }
                Err(AppError::Connection(
                    "SSH channel open timed out after 15s. Remote host or connection may be temporarily busy.".to_string(),
                ))
            }
        }
    }

    pub async fn reconnect(
        &self,
        server_id: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<()> {
        let (server, secret) = {
            let sessions = self.sessions.read().await;
            let session_lock = sessions.get(server_id).ok_or_else(|| {
                AppError::NotFound(format!("No previous connection session found for {}", server_id))
            })?;
            let session = session_lock.read().await;
            (session.server.clone(), session.secret.clone())
        };

        {
            let mut active = self.reconnecting.write().await;
            if !active.insert(server_id.to_string()) {
                info!("Reconnect already in progress for {}, skipping duplicate request", server_id);
                return Ok(());
            }
        }

        let this = self.clone();
        let server_id_owned = server_id.to_string();

        tokio::spawn(async move {
            let max_attempts = 5;
            for attempt in 1..=max_attempts {
                info!(
                    "Reconnecting to server {} (attempt {}/{})",
                    server_id_owned, attempt, max_attempts
                );

                let state = ConnectionState::Reconnecting { attempt };
                this.set_state(&server_id_owned, state.clone()).await;
                if let Some(ref app) = app_handle {
                    let _ = app.emit(
                        "connection-state-changed",
                        serde_json::json!({
                            "serverId": server_id_owned,
                            "state": state
                        }),
                    );
                }

                let backoff_secs = 1u64 << (attempt - 1);
                tokio::time::sleep(Duration::from_secs(backoff_secs)).await;

                // If another concurrent path already restored an active healthy connection during backoff,
                // preserve it instead of tearing it down.
                if this.get_state(&server_id_owned).await == ConnectionState::Connected
                    && this.get_active_handle(&server_id_owned).await.is_ok()
                {
                    info!(
                        "Server {} already became connected during reconnect backoff; keeping active connection",
                        server_id_owned
                    );
                    if let Some(ref app) = app_handle {
                        let _ = app.emit(
                            "connection-state-changed",
                            serde_json::json!({
                                "serverId": server_id_owned,
                                "state": ConnectionState::Connected
                            }),
                        );
                    }
                    this.reconnecting.write().await.remove(&server_id_owned);
                    return;
                }

                match this.connect(&server, secret.as_deref()).await {
                    Ok(_) => {
                        info!("Reconnected successfully to {}", server_id_owned);
                        let state = ConnectionState::Connected;
                        this.set_state(&server_id_owned, state.clone()).await;
                        if let Some(ref app) = app_handle {
                            let _ = app.emit(
                                "connection-state-changed",
                                serde_json::json!({
                                    "serverId": server_id_owned,
                                    "state": state
                                }),
                            );
                        }
                        this.reconnecting.write().await.remove(&server_id_owned);
                        return;
                    }
                    Err(e) => {
                        warn!(
                            "Reconnect attempt {} failed for {}: {}",
                            attempt, server_id_owned, e
                        );
                        // Stop retrying immediately if host key changed / verification failed
                        if matches!(e, AppError::Security(_)) || attempt == max_attempts {
                            if !matches!(e, AppError::Security(_)) {
                                error!(
                                    "All {} reconnect attempts failed for {}",
                                    max_attempts, server_id_owned
                                );
                            }
                            let state = ConnectionState::Failed {
                                error: e.to_string(),
                            };
                            this.set_state(&server_id_owned, state.clone()).await;
                            if let Some(ref app) = app_handle {
                                let _ = app.emit(
                                    "connection-state-changed",
                                    serde_json::json!({
                                        "serverId": server_id_owned,
                                        "state": state
                                    }),
                                );
                            }
                            this.reconnecting.write().await.remove(&server_id_owned);
                            return;
                        }
                    }
                }
            }
            this.reconnecting.write().await.remove(&server_id_owned);
        });

        Ok(())
    }

    pub async fn exec_command(&self, server_id: &str, command: &str) -> Result<String> {
        self.exec_command_with_timeout(server_id, command, Duration::from_secs(8))
            .await
    }

    pub async fn exec_command_with_timeout(
        &self,
        server_id: &str,
        command: &str,
        timeout_dur: Duration,
    ) -> Result<String> {
        let mut channel = self.open_channel(server_id).await?;
        channel
            .exec(true, command)
            .await
            .map_err(|e| AppError::Internal(format!("Failed to exec command: {}", e)))?;

        let mut output = Vec::new();

        let read_result = tokio::time::timeout(timeout_dur, async {
            while let Some(msg) = channel.wait().await {
                match msg {
                    russh::ChannelMsg::Data { ref data } => {
                        output.extend_from_slice(data);
                    }
                    russh::ChannelMsg::ExtendedData { ref data, .. } => {
                        output.extend_from_slice(data);
                    }
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => {
                        break;
                    }
                    _ => {}
                }
            }
        })
        .await;

        let _ = channel.close().await;

        match read_result {
            Ok(_) => Ok(String::from_utf8_lossy(&output).to_string()),
            Err(_) => Err(AppError::Internal(format!(
                "SSH command execution timed out after {}s",
                timeout_dur.as_secs()
            ))),
        }
    }
}

impl Default for ConnectionManager {
    fn default() -> Self {
        Self::new()
    }
}
