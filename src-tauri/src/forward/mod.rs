use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::{watch, RwLock};
use tracing::{info, warn};

use crate::connection::ConnectionManager;
use crate::core::{AppError, ListeningPortInfo, PortForwardRule, PortForwardStatus, Result};

struct ForwardRuntimeHandle {
    server_id: String,
    shutdown_tx: watch::Sender<bool>,
    active_connections: Arc<AtomicU32>,
    last_error: Arc<RwLock<Option<String>>>,
}

#[derive(Clone)]
pub struct PortForwardManager {
    connection: Arc<ConnectionManager>,
    active: Arc<RwLock<HashMap<String, ForwardRuntimeHandle>>>,
}

impl PortForwardManager {
    pub fn new(connection: Arc<ConnectionManager>) -> Self {
        Self {
            connection,
            active: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn start_forward(&self, rule: PortForwardRule) -> Result<()> {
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

        // Stop existing forward with same ID if running
        self.stop_forward(&rule.id).await;

        // Verify SSH connection is active before binding local port
        let _ = self.connection.get_active_handle(&rule.server_id).await?;

        let bind_addr = format!("127.0.0.1:{}", rule.local_port);
        let listener = TcpListener::bind(&bind_addr).await.map_err(|e| {
            AppError::Connection(format!(
                "Failed to bind local port {}: {}",
                rule.local_port, e
            ))
        })?;

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let active_connections = Arc::new(AtomicU32::new(0));
        let last_error: Arc<RwLock<Option<String>>> = Arc::new(RwLock::new(None));

        let runtime = ForwardRuntimeHandle {
            server_id: rule.server_id.clone(),
            shutdown_tx,
            active_connections: active_connections.clone(),
            last_error: last_error.clone(),
        };

        {
            let mut map = self.active.write().await;
            map.insert(rule.id.clone(), runtime);
        }

        let conn_mgr = self.connection.clone();
        let active_map = self.active.clone();
        let rule_id = rule.id.clone();
        let server_id = rule.server_id.clone();
        let remote_host = rule.remote_host.clone();
        let remote_port = rule.remote_port;
        let local_port = rule.local_port;

        info!(
            "Started SSH local port forward {}: 127.0.0.1:{} -> {}:{} (server {})",
            rule_id, local_port, remote_host, remote_port, server_id
        );

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        let (mut tcp_stream, peer_addr) = match accept_res {
                            Ok(pair) => pair,
                            Err(e) => {
                                warn!("Port forward {} accept error: {}", rule_id, e);
                                *last_error.write().await = Some(e.to_string());
                                break;
                            }
                        };

                        let conn_clone = conn_mgr.clone();
                        let srv_id = server_id.clone();
                        let r_host = remote_host.clone();
                        let active_cnt = active_connections.clone();
                        let err_slot = last_error.clone();
                        let mut conn_shutdown = shutdown_rx.clone();

                        tokio::spawn(async move {
                            active_cnt.fetch_add(1, Ordering::SeqCst);
                            let handle = match conn_clone.get_active_handle(&srv_id).await {
                                Ok(h) => h,
                                Err(e) => {
                                    *err_slot.write().await = Some(e.to_string());
                                    active_cnt.fetch_sub(1, Ordering::SeqCst);
                                    return;
                                }
                            };

                            let ssh_chan = match handle
                                .channel_open_direct_tcpip(
                                    r_host.clone(),
                                    remote_port as u32,
                                    "127.0.0.1",
                                    peer_addr.port() as u32,
                                )
                                .await
                            {
                                Ok(ch) => ch,
                                Err(e) => {
                                    let msg = format!("Remote dial {}:{} failed: {}", r_host, remote_port, e);
                                    warn!("{}", msg);
                                    *err_slot.write().await = Some(msg);
                                    active_cnt.fetch_sub(1, Ordering::SeqCst);
                                    return;
                                }
                            };

                            let mut ssh_stream = ssh_chan.into_stream();
                            tokio::select! {
                                _ = tokio::io::copy_bidirectional(&mut tcp_stream, &mut ssh_stream) => {}
                                _ = conn_shutdown.changed() => {}
                            }
                            active_cnt.fetch_sub(1, Ordering::SeqCst);
                        });
                    }
                }
            }
            active_map.write().await.remove(&rule_id);
            info!("Stopped SSH port forward {}", rule_id);
        });

        Ok(())
    }

    pub async fn stop_forward(&self, rule_id: &str) {
        let removed = self.active.write().await.remove(rule_id);
        if let Some(handle) = removed {
            let _ = handle.shutdown_tx.send(true);
        }
    }

    pub async fn stop_all_for_server(&self, server_id: &str) {
        let mut active = self.active.write().await;
        let to_stop: Vec<String> = active
            .iter()
            .filter(|(_, h)| h.server_id == server_id)
            .map(|(id, _)| id.clone())
            .collect();
        for id in to_stop {
            if let Some(h) = active.remove(&id) {
                let _ = h.shutdown_tx.send(true);
            }
        }
    }

    pub async fn get_statuses(&self, rules: Vec<PortForwardRule>) -> Vec<PortForwardStatus> {
        let active = self.active.read().await;
        let mut result = Vec::with_capacity(rules.len());
        for rule in rules {
            if let Some(rt) = active.get(&rule.id) {
                let err = rt.last_error.read().await.clone();
                result.push(PortForwardStatus {
                    rule,
                    active: true,
                    active_connections: rt.active_connections.load(Ordering::SeqCst),
                    error: err,
                });
            } else {
                result.push(PortForwardStatus {
                    rule,
                    active: false,
                    active_connections: 0,
                    error: None,
                });
            }
        }
        result
    }
}

/// Parses output of `ss -tulnp` / `ss -tln` / `netstat -tuln` into deduplicated TCP listening ports.
pub fn parse_listening_ports_output(output: &str) -> Vec<ListeningPortInfo> {
    let mut ports = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("Netid")
            || trimmed.starts_with("State")
            || trimmed.starts_with("Proto")
            || trimmed.starts_with("Active ")
        {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let proto = cols[0].to_ascii_lowercase();
        if !proto.starts_with("tcp") {
            continue;
        }

        // `ss -tln` typically puts Local Address:Port at col 3 (with State LISTEN at col 1) or col 4 (`ss -tulnp` has Netid State Recv-Q Send-Q Local)
        let addr_col = cols.iter().find(|c| {
            let s = **c;
            s.contains(':') && !s.starts_with("users:") && s != "*:*"
        });
        let Some(local_addr) = addr_col else {
            continue;
        };

        let Some(colon_idx) = local_addr.rfind(':') else {
            continue;
        };
        let bind_raw = &local_addr[..colon_idx];
        let port_str = &local_addr[colon_idx + 1..];
        let Ok(port) = port_str.parse::<u16>() else {
            continue;
        };
        if port == 0 || port == 22 {
            continue;
        }

        let bind_address = bind_raw
            .trim_matches(['[', ']'])
            .replace('*', "0.0.0.0")
            .to_string();

        let process = cols.iter().find(|c| c.starts_with("users:")).and_then(|u| {
            let start = u.find('"')? + 1;
            let end = u[start..].find('"')?;
            Some(u[start..start + end].to_string())
        });

        if seen.insert(port) {
            ports.push(ListeningPortInfo {
                protocol: "tcp".to_string(),
                bind_address,
                port,
                process,
            });
        }
    }

    ports.sort_by_key(|p| p.port);
    ports
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_listening_ports_output() {
        let ss_output = r#"
Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process
tcp   LISTEN 0      128        127.0.0.1:8888       0.0.0.0:*    users:(("jupyter-lab",pid=1234,fd=7))
tcp   LISTEN 0      4096         0.0.0.0:3000       0.0.0.0:*    users:(("node",pid=5678,fd=20))
tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=99,fd=3))
tcp   LISTEN 0      128             [::]:5432          [::]:*    users:(("postgres",pid=444,fd=5))
"#;
        let list = parse_listening_ports_output(ss_output);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].port, 3000);
        assert_eq!(list[0].process.as_deref(), Some("node"));
        assert_eq!(list[1].port, 5432);
        assert_eq!(list[1].process.as_deref(), Some("postgres"));
        assert_eq!(list[2].port, 8888);
        assert_eq!(list[2].bind_address, "127.0.0.1");
        assert_eq!(list[2].process.as_deref(), Some("jupyter-lab"));
    }

    #[tokio::test]
    async fn test_port_forward_manager_validation_and_empty_status() {
        let conn = Arc::new(ConnectionManager::new());
        let mgr = PortForwardManager::new(conn);

        let bad_rule = PortForwardRule {
            id: "f1".into(),
            server_id: "srv-missing".into(),
            label: None,
            local_port: 0,
            remote_host: "127.0.0.1".into(),
            remote_port: 8000,
            auto_start: false,
            created_at: 0,
        };
        assert!(mgr.start_forward(bad_rule).await.is_err());

        let rule = PortForwardRule {
            id: "f2".into(),
            server_id: "srv-missing".into(),
            label: Some("Web".into()),
            local_port: 18000,
            remote_host: "127.0.0.1".into(),
            remote_port: 8000,
            auto_start: false,
            created_at: 0,
        };
        // Disconnected server should fail cleanly without binding port
        assert!(mgr.start_forward(rule.clone()).await.is_err());
        let statuses = mgr.get_statuses(vec![rule]).await;
        assert_eq!(statuses.len(), 1);
        assert!(!statuses[0].active);
    }
}
