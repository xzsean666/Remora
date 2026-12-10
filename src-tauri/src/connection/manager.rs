use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::{Mutex, RwLock, Semaphore};
use tracing::{error, info, warn};
use russh::client::Handle;
use crate::connection::client_handler::{verify_host_key, ClientHandler, HostKeyInfo, HostKeyPolicy};
use crate::connection::state::ConnectionState;
use crate::core::{AppError, AuthType, Result, ServerConfig};

#[derive(Clone)]
pub struct JumpServerSpec {
    pub server: ServerConfig,
    pub secret: Option<String>,
    pub policy: HostKeyPolicy,
}

pub struct ConnectionSession {
    pub server_id: String,
    pub server: ServerConfig,
    pub secret: Option<String>,
    pub jump: Option<JumpServerSpec>,
    pub state: Arc<RwLock<ConnectionState>>,
    pub handle: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
    pub jump_handle: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
    pub active_generation: Arc<AtomicU64>,
    pub next_generation: Arc<AtomicU64>,
}

/// Parses a jump host string (`[user@]host[:port]`) into `(username, host, port)`.
pub fn parse_jump_host_spec(raw: &str, default_username: &str) -> Result<(String, String, u16)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("Jump host cannot be empty".into()));
    }

    let (user, host_port) = if let Some(at_idx) = trimmed.rfind('@') {
        let u = trimmed[..at_idx].trim();
        let rest = trimmed[at_idx + 1..].trim();
        (
            if u.is_empty() { default_username } else { u },
            rest,
        )
    } else {
        (default_username, trimmed)
    };

    let (host, port) = if let Some(after_bracket) = host_port.strip_prefix('[') {
        let close_idx = after_bracket
            .find(']')
            .ok_or_else(|| AppError::InvalidArgument("Invalid IPv6 jump host".into()))?;
        let h = &after_bracket[..close_idx];
        let rem = &after_bracket[close_idx + 1..];
        let p = if let Some(port_str) = rem.strip_prefix(':') {
            port_str
                .parse::<u16>()
                .map_err(|_| AppError::InvalidArgument("Invalid jump host port".into()))?
        } else {
            22
        };
        (h.to_string(), p)
    } else if host_port.matches(':').count() == 1 {
        let idx = host_port.find(':').unwrap();
        let h = host_port[..idx].trim();
        let p = host_port[idx + 1..]
            .trim()
            .parse::<u16>()
            .map_err(|_| AppError::InvalidArgument("Invalid jump host port".into()))?;
        (h.to_string(), p)
    } else {
        (host_port.to_string(), 22)
    };

    if host.is_empty() || port == 0 {
        return Err(AppError::InvalidArgument("Invalid jump host specification".into()));
    }
    Ok((user.to_string(), host, port))
}

const MAX_CONCURRENT_EXEC_PER_SERVER: usize = 3;

#[derive(Clone)]
pub struct ConnectionManager {
    sessions: Arc<RwLock<HashMap<String, Arc<RwLock<ConnectionSession>>>>>,
    connect_locks: Arc<RwLock<HashMap<String, Arc<Mutex<()>>>>>,
    exec_semaphores: Arc<RwLock<HashMap<String, Arc<Semaphore>>>>,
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
            exec_semaphores: Arc::new(RwLock::new(HashMap::new())),
            reconnecting: Arc::new(RwLock::new(HashSet::new())),
        }
    }

    async fn get_exec_semaphore(&self, server_id: &str) -> Arc<Semaphore> {
        {
            let semaphores = self.exec_semaphores.read().await;
            if let Some(sem) = semaphores.get(server_id) {
                return sem.clone();
            }
        }
        let mut semaphores = self.exec_semaphores.write().await;
        semaphores
            .entry(server_id.to_string())
            .or_insert_with(|| Arc::new(Semaphore::new(MAX_CONCURRENT_EXEC_PER_SERVER)))
            .clone()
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
        self.connect_with_jump_opts(server, secret, policy, force_reconnect, None)
            .await
    }

    async fn connect_and_auth_raw(
        server: &ServerConfig,
        secret: Option<&str>,
        policy: HostKeyPolicy,
        state_arc: Arc<RwLock<ConnectionState>>,
        handle_arc: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
        conn_gen: u64,
        active_gen_arc: Arc<AtomicU64>,
        jump_stream: Option<russh::ChannelStream<russh::client::Msg>>,
    ) -> Result<(Handle<ClientHandler>, HostKeyInfo)> {
        let config = Arc::new(russh::client::Config {
            nodelay: true,
            keepalive_interval: Some(Duration::from_secs(20)),
            keepalive_max: 6,
            ..Default::default()
        });

        let handler = ClientHandler::new(
            server.id.clone(),
            state_arc.clone(),
            handle_arc,
            conn_gen,
            active_gen_arc,
            policy,
        );
        let observed_key_ref = handler.observed_key.clone();
        let mismatch_ref = handler.key_mismatch.clone();
        let addr = format!("{}:{}", server.host, server.port);

        let connect_fut = async {
            if let Some(stream) = jump_stream {
                russh::client::connect_stream(config, stream, handler).await
            } else {
                russh::client::connect(config, addr.as_str(), handler).await
            }
        };

        let mut handle = match tokio::time::timeout(Duration::from_secs(12), connect_fut).await {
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
                    *state_arc.write().await = ConnectionState::Failed {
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
                        *state_arc.write().await = ConnectionState::Disconnected;
                        return Err(AppError::Security(err_msg));
                    }
                }

                let err_msg = format!("SSH TCP connect failed: {}", e);
                *state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                return Err(AppError::Connection(err_msg));
            }
            Err(_) => {
                let err_msg = "SSH connection timed out".to_string();
                *state_arc.write().await = ConnectionState::Failed {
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

        let auth_res = Self::authenticate_handle(&mut handle, server, secret, &state_arc).await?;
        match auth_res {
            russh::client::AuthResult::Success => Ok((handle, verified_info)),
            other => {
                let err_msg = format!("SSH authentication rejected: {:?}", other);
                warn!("{}", err_msg);
                let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "").await;
                *state_arc.write().await = ConnectionState::Failed {
                    error: err_msg.clone(),
                };
                Err(AppError::Connection(err_msg))
            }
        }
    }

    async fn authenticate_handle(
        handle: &mut Handle<ClientHandler>,
        server: &ServerConfig,
        secret: Option<&str>,
        session_state_arc: &Arc<RwLock<ConnectionState>>,
    ) -> Result<russh::client::AuthResult> {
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

        auth_res.map_err(|e| {
            let err_msg = format!("SSH authentication failed: {}", e);
            warn!("{}", err_msg);
            AppError::Connection(err_msg)
        })
    }

    pub async fn connect_with_jump_opts(
        &self,
        server: &ServerConfig,
        secret: Option<&str>,
        policy: HostKeyPolicy,
        force_reconnect: bool,
        jump: Option<JumpServerSpec>,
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
                    && existing.server.key_path == server.key_path
                    && existing.server.jump_host == server.jump_host;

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
        let jump_handle_arc: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>> =
            Arc::new(RwLock::new(None));

        // Preserve any active handle while attempting new connect so a failed connect
        // does not destroy an active session prematurely; register session if missing.
        {
            let mut sessions = self.sessions.write().await;
            if let Some(existing_lock) = sessions.get(&server.id) {
                let mut existing = existing_lock.write().await;
                existing.server = server.clone();
                existing.jump = jump.clone();
                if secret.is_some() {
                    existing.secret = secret.map(|s| s.to_string());
                }
                *existing.state.write().await = ConnectionState::Connecting;
            } else {
                let session = Arc::new(RwLock::new(ConnectionSession {
                    server_id: server.id.clone(),
                    server: server.clone(),
                    secret: secret.map(|s| s.to_string()),
                    jump: jump.clone(),
                    state: state_arc.clone(),
                    handle: handle_arc.clone(),
                    jump_handle: jump_handle_arc.clone(),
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

        // Optional ProxyJump tunnel establishment
        let mut new_jump_handle: Option<Arc<Handle<ClientHandler>>> = None;
        let mut jump_stream: Option<russh::ChannelStream<russh::client::Msg>> = None;

        if let Some(ref jump_spec) = jump {
            info!(
                "Connecting through ProxyJump host {}:{} for target {}",
                jump_spec.server.host, jump_spec.server.port, server.name
            );
            let jump_state = Arc::new(RwLock::new(ConnectionState::Connecting));
            let jump_hdl_slot = Arc::new(RwLock::new(None));
            let jump_gen_arc = Arc::new(AtomicU64::new(1));
            let (jh, _) = Self::connect_and_auth_raw(
                &jump_spec.server,
                jump_spec.secret.as_deref(),
                jump_spec.policy.clone(),
                jump_state.clone(),
                jump_hdl_slot,
                1,
                jump_gen_arc,
                None,
            )
            .await
            .map_err(|e| {
                let err_msg = format!("ProxyJump ({}) failed: {}", jump_spec.server.host, e);
                AppError::Connection(err_msg)
            })?;

            let channel = tokio::time::timeout(
                Duration::from_secs(12),
                jh.channel_open_direct_tcpip(
                    server.host.clone(),
                    server.port as u32,
                    "127.0.0.1",
                    0,
                ),
            )
            .await
            .map_err(|_| AppError::Connection("ProxyJump direct-tcpip channel timed out".into()))?
            .map_err(|e| {
                AppError::Connection(format!("ProxyJump failed to forward to {}:{}: {}", server.host, server.port, e))
            })?;

            jump_stream = Some(channel.into_stream());
            new_jump_handle = Some(Arc::new(jh));
        }

        info!("Connecting to SSH server {} at {}:{}", server.name, server.host, server.port);
        let (handle, verified_info) = match Self::connect_and_auth_raw(
            server,
            secret,
            policy,
            session_state_arc.clone(),
            session_handle_arc,
            conn_gen,
            active_gen_arc,
            jump_stream,
        )
        .await
        {
            Ok(pair) => pair,
            Err(e) => {
                if let Some(jh) = new_jump_handle {
                    let _ = jh.disconnect(russh::Disconnect::ByApplication, "", "").await;
                }
                *session_state_arc.write().await = ConnectionState::Failed {
                    error: e.to_string(),
                };
                return Err(e);
            }
        };

        info!("SSH authentication succeeded for {}", server.name);
        let mut updated_server = server.clone();
        if !verified_info.fingerprint.is_empty() {
            updated_server.host_key_fingerprint = Some(verified_info.fingerprint.clone());
        }

        let (old_handle, old_jump_handle) = {
            let sessions = self.sessions.read().await;
            let session_lock = sessions.get(&server.id).unwrap();
            let mut session = session_lock.write().await;
            session.server = updated_server;
            session.active_generation.store(conn_gen, Ordering::SeqCst);
            *session.state.write().await = ConnectionState::Connected;
            let prev_h = session.handle.write().await.replace(Arc::new(handle));
            let mut jg = session.jump_handle.write().await;
            let prev_jh = match new_jump_handle {
                Some(nj) => jg.replace(nj),
                None => jg.take(),
            };
            (prev_h, prev_jh)
        };

        if let Some(prev) = old_handle {
            if !prev.is_closed() {
                let _ = prev.disconnect(russh::Disconnect::ByApplication, "", "").await;
            }
        }
        if let Some(prev_j) = old_jump_handle {
            if !prev_j.is_closed() {
                let _ = prev_j.disconnect(russh::Disconnect::ByApplication, "", "").await;
            }
        }

        Ok(verified_info)
    }

    pub async fn disconnect(&self, server_id: &str) -> Result<()> {
        let (old_handle, old_jump) = {
            let mut sessions = self.sessions.write().await;
            if let Some(session_lock) = sessions.remove(server_id) {
                let session = session_lock.read().await;
                session.active_generation.store(0, Ordering::SeqCst);
                *session.state.write().await = ConnectionState::Disconnected;
                let h = session.handle.write().await.take();
                let jh = session.jump_handle.write().await.take();
                (h, jh)
            } else {
                (None, None)
            }
        };

        if let Some(handle) = old_handle {
            let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "").await;
        }
        if let Some(jh) = old_jump {
            let _ = jh.disconnect(russh::Disconnect::ByApplication, "", "").await;
        }
        Ok(())
    }

    /// Measures SSH round-trip time (ms) by opening and closing a lightweight session channel.
    pub async fn ping_rtt_ms(&self, server_id: &str) -> Result<u64> {
        let started = Instant::now();
        let ch = self.open_channel(server_id).await?;
        let rtt = started.elapsed().as_millis() as u64;
        let _ = ch.close().await;
        Ok(rtt.max(1))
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

    /// Clears a wedged or broken handle even if `handle.is_closed()` has not flipped yet,
    /// ensuring the next reconnect attempt creates a fresh SSH session.
    pub async fn invalidate_handle_if_same(
        &self,
        server_id: &str,
        dead_handle: &Arc<Handle<ClientHandler>>,
    ) {
        let sessions = self.sessions.read().await;
        if let Some(session_lock) = sessions.get(server_id) {
            let session = session_lock.read().await;
            let mut guard = session.handle.write().await;
            if guard.as_ref().is_some_and(|h| Arc::ptr_eq(h, dead_handle)) {
                *guard = None;
                *session.state.write().await = ConnectionState::Disconnected;
            }
        }
    }

    pub async fn open_channel(&self, server_id: &str) -> Result<russh::Channel<russh::client::Msg>> {
        // Retrieve Arc<Handle> and immediately release all locks BEFORE awaiting channel_open_session.
        // This guarantees channel multiplexing is lock-free across SFTP, Terminal, and Git commands.
        let handle = self.get_active_handle(server_id).await?;
        let retry_delays_ms = [120u64, 300u64];

        for attempt in 0..=retry_delays_ms.len() {
            match tokio::time::timeout(Duration::from_secs(15), handle.channel_open_session()).await
            {
                Ok(Ok(ch)) => return Ok(ch),
                Ok(Err(e)) => {
                    let is_transient_open_failure = matches!(e, russh::Error::ChannelOpenFailure(_));
                    if !handle.is_closed()
                        && is_transient_open_failure
                        && attempt < retry_delays_ms.len()
                    {
                        warn!(
                            "Transient SSH channel open failure for {} (attempt {}): {}. Retrying...",
                            server_id,
                            attempt + 1,
                            e
                        );
                        tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
                        continue;
                    }
                    self.invalidate_handle_if_same(server_id, &handle).await;
                    return Err(AppError::Connection(format!(
                        "Failed to open SSH channel: {}",
                        e
                    )));
                }
                Err(_) => {
                    self.invalidate_handle_if_same(server_id, &handle).await;
                    return Err(AppError::Connection(
                        "SSH channel open timed out after 15s. Remote host or connection may be temporarily busy.".to_string(),
                    ));
                }
            }
        }

        self.invalidate_handle_if_same(server_id, &handle).await;
        Err(AppError::Connection(
            "Failed to open SSH channel after retries".to_string(),
        ))
    }

    pub async fn reconnect(
        &self,
        server_id: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<()> {
        let (server, secret, jump) = {
            let sessions = self.sessions.read().await;
            let session_lock = sessions.get(server_id).ok_or_else(|| {
                AppError::NotFound(format!("No previous connection session found for {}", server_id))
            })?;
            let session = session_lock.read().await;
            (session.server.clone(), session.secret.clone(), session.jump.clone())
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

                let reconnect_policy = HostKeyPolicy::Strict {
                    expected_fingerprint: server.host_key_fingerprint.clone(),
                };
                match this
                    .connect_with_jump_opts(&server, secret.as_deref(), reconnect_policy, false, jump.clone())
                    .await
                {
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
        // Limit concurrent short-lived exec channels per server so polling + Git queries
        // do not burst-saturate OpenSSH MaxSessions.
        let _permit = self
            .get_exec_semaphore(server_id)
            .await
            .acquire_owned()
            .await
            .map_err(|_| AppError::Connection("SSH exec semaphore closed".to_string()))?;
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
