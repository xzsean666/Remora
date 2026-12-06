use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    Password,
    PrivateKey,
    Agent,
}

impl AuthType {
    pub fn as_str(&self) -> &'static str {
        match self {
            AuthType::Password => "password",
            AuthType::PrivateKey => "private_key",
            AuthType::Agent => "agent",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "password" => AuthType::Password,
            "private_key" => AuthType::PrivateKey,
            "agent" => AuthType::Agent,
            _ => AuthType::Password,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerConfig {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub key_path: Option<String>,
    pub default_workspace: Option<String>,
    pub remote_proxy: Option<String>,
    pub remote_no_proxy: Option<String>,
    #[serde(default)]
    pub host_key_fingerprint: Option<String>,
    #[serde(default)]
    pub jump_host: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshConfigHost {
    pub alias: String,
    pub host_name: String,
    pub user: String,
    pub port: u16,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PortForwardRule {
    pub id: String,
    pub server_id: String,
    pub label: Option<String>,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(default)]
    pub auto_start: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortForwardStatus {
    pub rule: PortForwardRule,
    pub active: bool,
    pub active_connections: u32,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ListeningPortInfo {
    pub protocol: String,
    pub bind_address: String,
    pub port: u16,
    pub process: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentProject {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    pub project_name: String,
    pub remote_path: String,
    pub last_opened_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LayoutPreferences {
    pub sidebar_width: Option<u32>,
    pub terminal_height: Option<u32>,
    pub sidebar_visible: Option<bool>,
    pub terminal_visible: Option<bool>,
    pub active_sidebar_tab: Option<String>,
    pub editor_visible: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadFileResult {
    pub content: String,
    pub mtime: u64,
    pub size: u64,
    #[serde(default)]
    pub lossy_encoding: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadBinaryFileResult {
    pub data_base64: String,
    pub mime_type: String,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WriteFileResult {
    pub success: bool,
    pub new_mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickSnippet {
    pub id: String,
    pub title: String,
    pub command: String,
    pub group_name: String,
    pub auto_execute: bool,
    pub description: Option<String>,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshKey {
    pub id: String,
    pub name: String,
    pub private_key: String,
    pub passphrase: Option<String>,
    pub public_key: Option<String>,
    #[serde(default)]
    pub has_passphrase: Option<bool>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ServerOverview {
    pub cpu_usage: f32,
    pub cpu_cores: u32,
    pub load_avg: [f32; 3],
    pub mem_total: u64,
    pub mem_used: u64,
    pub mem_usage: f32,
    pub disk_total: u64,
    pub disk_used: u64,
    pub disk_usage: f32,
    pub disk_mount: String,
    pub net_rx_speed: u64,
    pub net_tx_speed: u64,
    pub uptime_seconds: u64,
    pub timestamp: u64,
}


