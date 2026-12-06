use std::sync::Arc;
use tauri::State;
use crate::core::{AppError, Result};
use crate::transfer::{TransferItem, TransferManager};
use crate::AppState;

#[tauri::command]
pub async fn transfer_upload(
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
pub async fn transfer_download(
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
pub async fn transfer_download_folder(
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
pub fn get_default_download_dir() -> Result<String> {
    let dir = TransferManager::get_default_download_dir();
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn open_download_dir<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = TransferManager::get_default_download_dir();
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
pub async fn show_item_in_folder<R: tauri::Runtime>(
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
                let _ = app
                    .opener()
                    .open_path(parent.to_string_lossy().to_string(), None::<&str>);
            }
        }
    } else if let Some(parent) = p.parent() {
        if parent.exists() {
            let _ = app
                .opener()
                .open_path(parent.to_string_lossy().to_string(), None::<&str>);
        } else {
            let default_dir = TransferManager::get_default_download_dir();
            let _ = app
                .opener()
                .open_path(default_dir.to_string_lossy().to_string(), None::<&str>);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn transfer_cancel(
    task_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.transfer.cancel_transfer(&task_id).await
}

#[tauri::command]
pub async fn transfer_retry(
    task_id: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    state.transfer.retry_transfer(&task_id, Some(app)).await
}

#[tauri::command]
pub async fn transfer_list(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<TransferItem>> {
    Ok(state.transfer.list_transfers().await)
}

#[tauri::command]
pub async fn transfer_clear_completed(
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.transfer.clear_completed().await;
    Ok(())
}
