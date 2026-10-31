use russh::client::{DisconnectReason, Handler};
use russh::keys::PublicKeyOrCertificate;
use std::sync::Arc;
use tokio::sync::RwLock;
use tracing::warn;
use crate::connection::state::ConnectionState;

#[derive(Clone)]
pub struct ClientHandler {
    pub server_id: String,
    pub state: Arc<RwLock<ConnectionState>>,
}

impl ClientHandler {
    pub fn new(server_id: String, state: Arc<RwLock<ConnectionState>>) -> Self {
        Self { server_id, state }
    }
}

impl Handler for ClientHandler {
    type Error = russh::Error;

    fn check_server_key(
        &mut self,
        _server_public_key: &PublicKeyOrCertificate,
    ) -> impl std::future::Future<Output = Result<bool, Self::Error>> + Send {
        async { Ok(true) }
    }

    fn disconnected(
        &mut self,
        reason: DisconnectReason<Self::Error>,
    ) -> impl std::future::Future<Output = Result<(), Self::Error>> + Send {
        let server_id = self.server_id.clone();
        let state = self.state.clone();
        async move {
            warn!(
                "SSH connection for server {} disconnected: {:?}",
                server_id, reason
            );
            *state.write().await = ConnectionState::Disconnected;
            Ok(())
        }
    }
}
