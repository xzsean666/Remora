use russh::client::{DisconnectReason, Handle, Handler};
use russh::keys::{HashAlg, PublicKeyOrCertificate};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::RwLock;
use tracing::{debug, warn};
use crate::connection::state::ConnectionState;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostKeyInfo {
    pub algorithm: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKeyPolicy {
    /// Strict check: requires `expected_fingerprint == Some(offered)` and rejects unseen keys.
    Strict { expected_fingerprint: Option<String> },
    /// Trust On First Use: trusts unseen key (`expected_fingerprint == None`),
    /// STILL rejects if an existing expected fingerprint mismatches!
    TrustOnFirstUse { expected_fingerprint: Option<String> },
    /// Explicit user override when host key changed and user confirmed updating it.
    TrustMismatchOverride,
}

#[derive(Clone)]
pub struct PooledHandle {
    pub id: u64,
    pub handle: Arc<Handle<ClientHandler>>,
    pub jump_handle: Option<Arc<Handle<ClientHandler>>>,
}

#[derive(Clone)]
pub struct ClientHandler {
    pub server_id: String,
    pub state: Arc<RwLock<ConnectionState>>,
    pub handle: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
    pub generation: u64,
    pub active_generation: Arc<AtomicU64>,
    pub policy: HostKeyPolicy,
    pub observed_key: Arc<Mutex<Option<HostKeyInfo>>>,
    pub key_mismatch: Arc<Mutex<Option<(String, HostKeyInfo)>>>,
    pub pool_handles: Option<Arc<RwLock<Vec<PooledHandle>>>>,
}

impl ClientHandler {
    pub fn new(
        server_id: String,
        state: Arc<RwLock<ConnectionState>>,
        handle: Arc<RwLock<Option<Arc<Handle<ClientHandler>>>>>,
        generation: u64,
        active_generation: Arc<AtomicU64>,
        policy: HostKeyPolicy,
    ) -> Self {
        Self {
            server_id,
            state,
            handle,
            generation,
            active_generation,
            policy,
            observed_key: Arc::new(Mutex::new(None)),
            key_mismatch: Arc::new(Mutex::new(None)),
            pool_handles: None,
        }
    }

    pub fn with_pool(mut self, pool_handles: Arc<RwLock<Vec<PooledHandle>>>) -> Self {
        self.pool_handles = Some(pool_handles);
        self
    }
}

pub fn verify_host_key(
    policy: &HostKeyPolicy,
    offered: &HostKeyInfo,
) -> std::result::Result<(), Option<String>> {
    match policy {
        HostKeyPolicy::Strict {
            expected_fingerprint: Some(expected),
        }
        | HostKeyPolicy::TrustOnFirstUse {
            expected_fingerprint: Some(expected),
        } => {
            if expected == &offered.fingerprint {
                Ok(())
            } else {
                Err(Some(expected.clone()))
            }
        }
        HostKeyPolicy::Strict {
            expected_fingerprint: None,
        } => Err(None),
        HostKeyPolicy::TrustOnFirstUse {
            expected_fingerprint: None,
        }
        | HostKeyPolicy::TrustMismatchOverride => Ok(()),
    }
}

impl Handler for ClientHandler {
    type Error = russh::Error;

    fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> impl std::future::Future<Output = Result<bool, Self::Error>> + Send {
        let pk = server_public_key.public_key();
        let offered = HostKeyInfo {
            algorithm: pk.algorithm().to_string(),
            fingerprint: pk.fingerprint(HashAlg::Sha256).to_string(),
        };

        {
            let mut guard = self.observed_key.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(offered.clone());
        }

        let allowed = match verify_host_key(&self.policy, &offered) {
            Ok(()) => true,
            Err(Some(expected)) => {
                warn!(
                    "SSH host key mismatch for server {}! Expected {}, got {} ({})",
                    self.server_id, expected, offered.fingerprint, offered.algorithm
                );
                let mut mismatch = self.key_mismatch.lock().unwrap_or_else(|e| e.into_inner());
                *mismatch = Some((expected, offered));
                false
            }
            Err(None) => {
                warn!(
                    "SSH host key not yet trusted for server {}: {} ({})",
                    self.server_id, offered.fingerprint, offered.algorithm
                );
                false
            }
        };

        async move { Ok(allowed) }
    }

    fn disconnected(
        &mut self,
        reason: DisconnectReason<Self::Error>,
    ) -> impl std::future::Future<Output = Result<(), Self::Error>> + Send {
        let server_id = self.server_id.clone();
        let state = self.state.clone();
        let handle = self.handle.clone();
        let generation = self.generation;
        let active_generation = self.active_generation.clone();
        let pool_handles = self.pool_handles.clone();
        async move {
            let current_active = active_generation.load(Ordering::SeqCst);
            if let Some(pool) = pool_handles {
                if current_active == 0 {
                    debug!(
                        "Ignoring disconnect for already-disconnected server {} (handle {}): {:?}",
                        server_id, generation, reason
                    );
                    return Ok(());
                }
                let (removed_jump, surviving_primary, pool_empty, removed_any) = {
                    let mut list = pool.write().await;
                    let mut found_jump = None;
                    let mut removed = false;
                    if let Some(pos) = list.iter().position(|p| p.id == generation) {
                        let entry = list.remove(pos);
                        found_jump = entry.jump_handle;
                        removed = true;
                    }
                    let primary = list.first().map(|p| p.handle.clone());
                    (found_jump, primary, list.is_empty(), removed)
                };
                if let Some(jh) = removed_jump {
                    if !jh.is_closed() {
                        let _ = jh.disconnect(russh::Disconnect::ByApplication, "", "").await;
                    }
                }
                if !removed_any {
                    debug!(
                        "Ignoring stale SSH pool disconnect for server {} (handle {}): {:?}",
                        server_id, generation, reason
                    );
                    return Ok(());
                }
                warn!(
                    "SSH pooled handle {} for server {} disconnected (pool_empty={}): {:?}",
                    generation, server_id, pool_empty, reason
                );
                *handle.write().await = surviving_primary;
                if pool_empty {
                    *state.write().await = ConnectionState::Disconnected;
                }
                return Ok(());
            }

            if generation == 0 || generation != current_active {
                debug!(
                    "Ignoring stale SSH disconnect for server {} (gen {} != active {}): {:?}",
                    server_id, generation, current_active, reason
                );
                return Ok(());
            }
            warn!(
                "SSH connection for server {} (gen {}) disconnected: {:?}",
                server_id, generation, reason
            );
            *handle.write().await = None;
            *state.write().await = ConnectionState::Disconnected;
            Ok(())
        }
    }
}
