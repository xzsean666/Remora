pub mod commands;
pub mod connection;
pub mod core;
pub mod forward;
pub mod overview;
pub mod search;
pub mod security;
pub mod sftp;
pub mod ssh_config;
pub mod storage;
pub mod terminal;
pub mod transfer;

use std::sync::Arc;
use tauri::Manager;
use crate::commands::storage::migrate_plaintext_ssh_keys_to_keyring;
use crate::commands::system::open_new_window;
use crate::connection::ConnectionManager;
use crate::forward::PortForwardManager;
use crate::overview::OverviewService;
use crate::security::KeyringService;
use crate::sftp::SftpService;
use crate::storage::StorageService;
use crate::terminal::TerminalManager;
use crate::transfer::TransferManager;

pub struct AppState {
    pub storage: StorageService,
    pub storage_warning: Option<String>,
    pub keyring: KeyringService,
    pub connection: Arc<ConnectionManager>,
    pub sftp: Arc<SftpService>,
    pub terminal: TerminalManager,
    pub transfer: TransferManager,
    pub forward: PortForwardManager,
    pub overview: Arc<OverviewService>,
    pub ai_http_client: reqwest::Client,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }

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
                        db_path, e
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
            let forward = PortForwardManager::new(connection.clone());
            let overview = Arc::new(OverviewService::new(connection.clone()));
            let ai_http_client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(60))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());

            let app_state = Arc::new(AppState {
                storage,
                storage_warning,
                keyring,
                connection,
                sftp,
                terminal,
                transfer,
                forward,
                overview,
                ai_http_client,
            });

            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::storage::get_startup_warning,
            commands::ai::get_ai_api_key,
            commands::ai::set_ai_api_key,
            commands::ai::delete_ai_api_key,
            commands::ai::ai_chat_completion,
            commands::system::create_new_window,
            commands::system::check_update,
            commands::system::install_update,
            commands::storage::get_servers,
            commands::storage::save_server,
            commands::storage::delete_server,
            commands::storage::get_ssh_keys,
            commands::storage::get_ssh_key,
            commands::storage::save_ssh_key,
            commands::storage::delete_ssh_key,
            commands::storage::get_recent_projects,
            commands::storage::add_recent_project,
            commands::storage::remove_recent_project,
            commands::storage::get_preference,
            commands::storage::set_preference,
            commands::storage::get_layout_preferences,
            commands::storage::set_layout_preferences,
            commands::ssh::connect_server,
            commands::ssh::disconnect_server,
            commands::ssh::reconnect_server,
            commands::ssh::get_connection_state,
            commands::ssh::get_all_connection_states,
            commands::ssh::ssh_ping,
            commands::ssh::list_local_ssh_config_hosts,
            commands::forward::forward_list,
            commands::forward::forward_save,
            commands::forward::forward_start,
            commands::forward::forward_stop,
            commands::forward::forward_delete,
            commands::forward::probe_remote_listening_ports,
            commands::sftp::sftp_read_dir,
            commands::sftp::sftp_read_file,
            commands::sftp::sftp_read_binary_file,
            commands::sftp::sftp_read_binary_raw,
            commands::sftp::sftp_write_file,
            commands::sftp::sftp_write_binary_file,
            commands::clipboard::read_clipboard_image_native,
            commands::sftp::sftp_create_file,
            commands::sftp::sftp_create_dir,
            commands::sftp::sftp_rename,
            commands::sftp::sftp_remove,
            commands::sftp::sftp_trash,
            commands::sftp::sftp_stat,
            commands::sftp::sftp_canonicalize,
            commands::terminal::terminal_open,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
            commands::terminal::terminal_close_all_for_server,
            commands::transfer::transfer_upload,
            commands::transfer::transfer_download,
            commands::transfer::transfer_download_folder,
            commands::transfer::transfer_cancel,
            commands::transfer::transfer_retry,
            commands::transfer::transfer_list,
            commands::transfer::transfer_clear_completed,
            commands::transfer::get_default_download_dir,
            commands::transfer::open_download_dir,
            commands::transfer::show_item_in_folder,
            commands::storage::get_quick_snippets,
            commands::storage::save_quick_snippet,
            commands::storage::delete_quick_snippet,
            commands::storage::delete_quick_snippet_group,
            commands::storage::rename_quick_snippet_group,
            commands::storage::import_quick_snippets,
            commands::terminal::tmux_list_sessions,
            commands::terminal::tmux_kill_session,
            commands::terminal::tmux_kill_all_sessions,
            commands::terminal::tmux_new_session,
            commands::git::git_get_status,
            commands::git::git_checkout,
            commands::git::git_get_diff,
            commands::git::git_get_file_head,
            commands::git::git_stage,
            commands::git::git_unstage,
            commands::git::git_discard,
            commands::git::git_commit,
            commands::git::git_push,
            commands::git::git_pull,
            commands::git::git_sync,
            commands::git::git_fetch,
            commands::git::git_show_commit,
            commands::git::git_sync_merge_branch,
            commands::git::git_get_summary_diff,
            commands::git::gh_get_auth_status,
            commands::git::gh_switch_account,
            commands::git_pr::git_get_pr_preview,
            commands::git_pr::gh_create_or_update_pr,
            commands::git_pr::gh_close_pr,
            commands::git_pr::gh_list_open_prs,
            commands::git_pr::gh_get_pr_detail,
            commands::git_pr::gh_submit_pr_review,
            commands::git_pr::gh_resolve_pr_review_thread,
            commands::git_pr::gh_reply_pr_review_thread,
            commands::git_pr::gh_merge_pr,
            commands::git_actions::gh_get_workflows_overview,
            commands::git_actions::gh_trigger_workflow,
            commands::git_actions::gh_list_workflow_runs,
            commands::system::get_server_overview,
            commands::system::search_in_files,
            commands::system::list_workspace_files,
            commands::clipboard::copy_remote_files_to_clipboard,
            commands::clipboard::remote_copy_items
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
