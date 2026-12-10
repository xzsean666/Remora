#[cfg(test)]
mod cases {
    use super::super::manager::ConnectionManager;
    use super::super::state::ConnectionState;
    use crate::core::{AuthType, ServerConfig};

    #[tokio::test]
    async fn test_connection_state_lifecycle() {
        let manager = ConnectionManager::new();

        // Initially disconnected
        let state = manager.get_state("srv-1").await;
        assert_eq!(state, ConnectionState::Disconnected);

        // Transition to Connecting
        manager
            .set_state("srv-1", ConnectionState::Connecting)
            .await;
        // Since srv-1 wasn't inserted yet, get_state returns Disconnected
        assert_eq!(manager.get_state("srv-1").await, ConnectionState::Disconnected);

        // Attempting connect to an unreachable port triggers Failed status
        let server = ServerConfig {
            id: "srv-fail".to_string(),
            name: "Unreachable".to_string(),
            host: "127.0.0.1".to_string(),
            port: 59999, // Unreachable port
            username: "nobody".to_string(),
            auth_type: AuthType::Password,
            key_path: None,
            default_workspace: None,
            remote_proxy: None,
            remote_no_proxy: None,
            host_key_fingerprint: None,
            jump_host: None,
            created_at: 0,
            updated_at: 0,
        };

        let result = manager.connect(&server, Some("dummy")).await;
        assert!(result.is_err());

        let final_state = manager.get_state("srv-fail").await;
        match final_state {
            ConnectionState::Failed { error } => {
                assert!(!error.is_empty());
            }
            _ => panic!("Expected Failed state, got {:?}", final_state),
        }

        // Test disconnect resets or clears
        let _ = manager.disconnect("srv-fail").await;
        let disconnected_state = manager.get_state("srv-fail").await;
        assert_eq!(disconnected_state, ConnectionState::Disconnected);
    }

    #[tokio::test]
    async fn test_reconnect_nonexistent() {
        let manager = ConnectionManager::new();
        let res = manager.reconnect("non-existent-server", None).await;
        assert!(res.is_err());
    }

    #[test]
    fn test_expand_home_dir() {
        use super::super::manager::expand_home_dir;

        let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("/home/test"));

        let p1 = expand_home_dir("~/ssh/sean");
        assert_eq!(p1, home.join("ssh/sean"));

        let p2 = expand_home_dir("~");
        assert_eq!(p2, home);

        let p3 = expand_home_dir("/etc/ssh/ssh_host_rsa_key");
        assert_eq!(p3, std::path::PathBuf::from("/etc/ssh/ssh_host_rsa_key"));

        // Quotes should be trimmed
        let p4 = expand_home_dir("\"~/ssh/sean\"");
        assert_eq!(p4, home.join("ssh/sean"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn test_keyring_inside_tokio_worker_runtime() {
        use crate::security::KeyringService;

        // This verifies that invoking keyring inside a multi-threaded Tokio worker thread
        // NEVER causes 'Cannot start a runtime from within a runtime' panic!
        let keyring = KeyringService::new();
        let set_res = keyring.set_secret("srv-tokio-test", "tokio-pass-123");
        assert!(set_res.is_ok());

        let get_res = keyring.get_secret("srv-tokio-test");
        assert!(get_res.is_ok());
        assert_eq!(get_res.unwrap(), Some("tokio-pass-123".to_string()));

        let del_res = keyring.delete_secret("srv-tokio-test");
        assert!(del_res.is_ok());
    }

    #[tokio::test]
    async fn test_get_all_states() {
        let manager = ConnectionManager::new();
        let all_states = manager.get_all_states().await;
        assert!(all_states.is_empty());
    }

    #[test]
    fn test_host_key_verification_strict_tofu_and_mismatch() {
        use super::super::client_handler::{verify_host_key, HostKeyInfo, HostKeyPolicy};

        let key_a = HostKeyInfo {
            algorithm: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:AAAA1111".to_string(),
        };
        let key_b = HostKeyInfo {
            algorithm: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:BBBB2222".to_string(),
        };

        // Strict policy rejects unknown servers and mismatched keys
        assert_eq!(
            verify_host_key(&HostKeyPolicy::Strict { expected_fingerprint: None }, &key_a),
            Err(None)
        );
        assert_eq!(
            verify_host_key(
                &HostKeyPolicy::Strict {
                    expected_fingerprint: Some("SHA256:AAAA1111".to_string())
                },
                &key_a
            ),
            Ok(())
        );
        assert_eq!(
            verify_host_key(
                &HostKeyPolicy::Strict {
                    expected_fingerprint: Some("SHA256:AAAA1111".to_string())
                },
                &key_b
            ),
            Err(Some("SHA256:AAAA1111".to_string()))
        );

        // TOFU allows unseen keys once confirmed, but STILL rejects key changes!
        assert_eq!(
            verify_host_key(
                &HostKeyPolicy::TrustOnFirstUse {
                    expected_fingerprint: None
                },
                &key_a
            ),
            Ok(())
        );
        assert_eq!(
            verify_host_key(
                &HostKeyPolicy::TrustOnFirstUse {
                    expected_fingerprint: Some("SHA256:AAAA1111".to_string())
                },
                &key_b
            ),
            Err(Some("SHA256:AAAA1111".to_string()))
        );
    }

    #[tokio::test]
    async fn test_stale_client_handler_disconnected_does_not_clobber_active_state() {
        use super::super::client_handler::{ClientHandler, HostKeyPolicy};
        use russh::client::{DisconnectReason, Handler};
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::Arc;
        use tokio::sync::RwLock;

        let state = Arc::new(RwLock::new(ConnectionState::Connected));
        let handle = Arc::new(RwLock::new(None));
        let active_generation = Arc::new(AtomicU64::new(2));

        // Stale handler from generation 1 fires asynchronously after generation 2 took over
        let mut stale_handler = ClientHandler::new(
            "srv-gen".to_string(),
            state.clone(),
            handle.clone(),
            1,
            active_generation.clone(),
            HostKeyPolicy::TrustMismatchOverride,
        );
        stale_handler
            .disconnected(DisconnectReason::ReceivedDisconnect(
                russh::client::RemoteDisconnectInfo {
                    reason_code: russh::Disconnect::ByApplication,
                    message: "replaced".to_string(),
                    lang_tag: String::new(),
                },
            ))
            .await
            .unwrap();

        // Active generation 2 MUST remain Connected
        assert_eq!(*state.read().await, ConnectionState::Connected);

        // Current active handler (generation 2) disconnecting SHOULD transition to Disconnected
        let mut active_handler = ClientHandler::new(
            "srv-gen".to_string(),
            state.clone(),
            handle.clone(),
            2,
            active_generation.clone(),
            HostKeyPolicy::TrustMismatchOverride,
        );
        active_handler
            .disconnected(DisconnectReason::Error(russh::Error::Disconnect))
            .await
            .unwrap();

        assert_eq!(*state.read().await, ConnectionState::Disconnected);
        assert_eq!(active_generation.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn test_parse_jump_host_spec_variants() {
        use super::super::manager::parse_jump_host_spec;

        assert_eq!(
            parse_jump_host_spec("bastion.example.com", "ubuntu").unwrap(),
            ("ubuntu".to_string(), "bastion.example.com".to_string(), 22)
        );
        assert_eq!(
            parse_jump_host_spec("ops@10.0.0.1:2222", "root").unwrap(),
            ("ops".to_string(), "10.0.0.1".to_string(), 2222)
        );
        assert_eq!(
            parse_jump_host_spec("admin@[::1]:2200", "root").unwrap(),
            ("admin".to_string(), "::1".to_string(), 2200)
        );
        assert!(parse_jump_host_spec("", "root").is_err());
        assert!(parse_jump_host_spec("host:0", "root").is_err());
    }

    #[tokio::test]
    async fn test_has_live_handle_false_when_not_connected() {
        let manager = ConnectionManager::new();
        assert!(!manager.has_live_handle("srv-missing").await);
    }
}
