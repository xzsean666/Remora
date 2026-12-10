use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::{do_connect_server, ensure_server_connected};
use crate::connection::ConnectionState;
use crate::core::{
    FileEntry, ReadBinaryFileResult, ReadFileResult, Result, WriteFileResult,
};
use crate::sftp::service::is_sftp_transport_error;
use crate::AppState;

async fn ensure_or_reconnect(
    server_id: &str,
    state: &AppState,
    app: &tauri::AppHandle,
) -> Result<()> {
    state.sftp.close_session(server_id).await;
    if state.connection.get_state(server_id).await != ConnectionState::Connected
        || !state.connection.has_live_handle(server_id).await
    {
        do_connect_server(server_id, None, state, Some(app)).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sftp_read_dir(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<FileEntry>> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state.sftp.read_dir(&server_id, &path).await {
        Ok(entries) => Ok(entries),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_read_dir initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.read_dir(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_read_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<ReadFileResult> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state.sftp.read_file(&server_id, &path).await {
        Ok(res) => Ok(res),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_read_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.read_file(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_read_binary_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<ReadBinaryFileResult> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state.sftp.read_binary_file(&server_id, &path).await {
        Ok(res) => Ok(res),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_read_binary_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.read_binary_file(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_read_binary_raw(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<tauri::ipc::Response> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    let bytes = match state.sftp.read_binary_raw(&server_id, &path).await {
        Ok(res) => res,
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_read_binary_raw initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.read_binary_raw(&server_id, &path).await?
        }
        Err(e) => return Err(e),
    };

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn sftp_write_file(
    server_id: String,
    path: String,
    content: String,
    expected_mtime: Option<u64>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<WriteFileResult> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state
        .sftp
        .write_file(&server_id, &path, &content, expected_mtime)
        .await
    {
        Ok(res) => Ok(res),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_write_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state
                .sftp
                .write_file(&server_id, &path, &content, expected_mtime)
                .await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_write_binary_file(
    server_id: String,
    path: String,
    data_base64: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state
        .sftp
        .write_binary_file(&server_id, &path, &data_base64)
        .await
    {
        Ok(()) => Ok(()),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_write_binary_file initial attempt failed for {} at {}: {}. Attempting auto-reconnect...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state
                .sftp
                .write_binary_file(&server_id, &path, &data_base64)
                .await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_create_file(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    match state.sftp.create_file(&server_id, &path).await {
        Ok(()) => Ok(()),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!("sftp_create_file failed for {} at {}: {}. Retrying...", server_id, path, e);
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.create_file(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_create_dir(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    match state.sftp.create_dir(&server_id, &path).await {
        Ok(()) => Ok(()),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!("sftp_create_dir failed for {} at {}: {}. Retrying...", server_id, path, e);
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.create_dir(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_rename(
    server_id: String,
    old_path: String,
    new_path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    match state.sftp.rename(&server_id, &old_path, &new_path).await {
        Ok(()) => Ok(()),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!("sftp_rename failed for {}: {}. Retrying...", server_id, e);
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.rename(&server_id, &old_path, &new_path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_remove(
    server_id: String,
    path: String,
    is_dir: bool,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    match state.sftp.remove(&server_id, &path, is_dir).await {
        Ok(()) => Ok(()),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!("sftp_remove failed for {}: {}. Retrying...", server_id, e);
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.remove(&server_id, &path, is_dir).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_trash(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    match state.sftp.trash(&server_id, &path).await {
        Ok(dest) => Ok(dest),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!("sftp_trash failed for {}: {}. Retrying...", server_id, e);
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.trash(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_stat(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<FileEntry> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;

    match state.sftp.stat(&server_id, &path).await {
        Ok(entry) => Ok(entry),
        Err(e) if is_sftp_transport_error(&e) => {
            tracing::warn!(
                "sftp_stat initial attempt failed for {} at {}: {}. Retrying...",
                server_id, path, e
            );
            ensure_or_reconnect(&server_id, &state, &app).await?;
            state.sftp.stat(&server_id, &path).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn sftp_canonicalize(
    server_id: String,
    path: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<String> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    state.sftp.canonicalize(&server_id, &path).await
}
