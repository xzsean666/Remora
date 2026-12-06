use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::Emitter;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{Mutex, RwLock};
use tracing::{error, info, warn};
use uuid::Uuid;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;

use crate::connection::ConnectionManager;
use crate::core::{sanitize_remote_entry_name, shell_quote, AppError, Result};
use crate::sftp::SftpService;
use crate::transfer::model::{TransferDirection, TransferItem, TransferStatus};

const CHUNK_SIZE: usize = 32 * 1024; // 32 KB chunk size aligned with SSH max packet size

type TransferSessionMap = Arc<RwLock<HashMap<String, Arc<SftpSession>>>>;
type TransferSessionLockMap = Arc<RwLock<HashMap<String, Arc<Mutex<()>>>>>;
type TasksMap = Arc<RwLock<HashMap<String, Arc<TaskHandle>>>>;

struct TaskHandle {
    item: Arc<RwLock<TransferItem>>,
    cancelled: Arc<AtomicBool>,
    is_folder_archive: bool,
}

#[derive(Clone)]
struct TransferContext {
    transfer_sessions: TransferSessionMap,
    transfer_session_locks: TransferSessionLockMap,
    connection: Option<Arc<ConnectionManager>>,
    sftp_service: Arc<SftpService>,
    app_handle: Option<tauri::AppHandle>,
}

pub struct TransferManager {
    sftp: Arc<SftpService>,
    connection: Option<Arc<ConnectionManager>>,
    tasks: TasksMap,
    transfer_sessions: TransferSessionMap,
    transfer_session_locks: TransferSessionLockMap,
}

impl TransferManager {
    pub fn new(sftp: Arc<SftpService>) -> Self {
        Self {
            sftp,
            connection: None,
            tasks: Arc::new(RwLock::new(HashMap::new())),
            transfer_sessions: Arc::new(RwLock::new(HashMap::new())),
            transfer_session_locks: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn with_connection(sftp: Arc<SftpService>, connection: Arc<ConnectionManager>) -> Self {
        Self {
            sftp,
            connection: Some(connection),
            tasks: Arc::new(RwLock::new(HashMap::new())),
            transfer_sessions: Arc::new(RwLock::new(HashMap::new())),
            transfer_session_locks: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn close_session(&self, server_id: &str) {
        let mut sessions = self.transfer_sessions.write().await;
        sessions.remove(server_id);
    }

    pub async fn get_transfer_sftp_session(
        &self,
        server_id: &str,
    ) -> Result<Arc<SftpSession>> {
        Self::get_or_open_transfer_sftp_session(
            &self.transfer_sessions,
            &self.transfer_session_locks,
            &self.connection,
            &self.sftp,
            server_id,
        )
        .await
    }

    async fn get_or_open_transfer_sftp_session(
        transfer_sessions: &TransferSessionMap,
        transfer_session_locks: &TransferSessionLockMap,
        connection: &Option<Arc<ConnectionManager>>,
        sftp_service: &Arc<SftpService>,
        server_id: &str,
    ) -> Result<Arc<SftpSession>> {
        {
            let sessions = transfer_sessions.read().await;
            if let Some(session) = sessions.get(server_id) {
                return Ok(session.clone());
            }
        }

        let lock = {
            let existing = transfer_session_locks.read().await.get(server_id).cloned();
            match existing {
                Some(l) => l,
                None => transfer_session_locks
                    .write()
                    .await
                    .entry(server_id.to_string())
                    .or_insert_with(|| Arc::new(Mutex::new(())))
                    .clone(),
            }
        };
        let _guard = lock.lock().await;

        {
            let sessions = transfer_sessions.read().await;
            if let Some(session) = sessions.get(server_id) {
                return Ok(session.clone());
            }
        }

        if let Some(conn) = connection {
            match conn.open_channel(server_id).await {
                Ok(channel) => match channel.request_subsystem(true, "sftp").await {
                    Ok(_) => match SftpSession::new(channel.into_stream()).await {
                        Ok(sftp) => {
                            let session_arc = Arc::new(sftp);
                            let mut sessions = transfer_sessions.write().await;
                            sessions.insert(server_id.to_string(), session_arc.clone());
                            return Ok(session_arc);
                        }
                        Err(e) => {
                            warn!("Failed to initialize dedicated SFTP session for transfer, falling back: {}", e);
                        }
                    },
                    Err(e) => {
                        warn!("Failed to request SFTP subsystem for transfer, falling back: {}", e);
                    }
                },
                Err(e) => {
                    warn!("Failed to open dedicated SSH channel for transfer, falling back: {}", e);
                }
            }
        }
        sftp_service.get_or_create_session(server_id).await
    }

    async fn invalidate_transfer_session(
        transfer_sessions: &TransferSessionMap,
        server_id: &str,
    ) {
        let mut sessions = transfer_sessions.write().await;
        sessions.remove(server_id);
    }

    pub async fn clear_completed(&self) {
        let candidate_ids: Vec<String> = {
            let tasks = self.tasks.read().await;
            tasks.keys().cloned().collect()
        };
        let mut to_remove = Vec::new();
        for id in candidate_ids {
            let item_arc = {
                let tasks = self.tasks.read().await;
                tasks.get(&id).map(|t| t.item.clone())
            };
            if let Some(item_arc) = item_arc {
                let status = item_arc.read().await.status;
                if matches!(
                    status,
                    TransferStatus::Completed | TransferStatus::Failed | TransferStatus::Cancelled
                ) {
                    to_remove.push(id);
                }
            }
        }
        let mut tasks = self.tasks.write().await;
        for id in to_remove {
            tasks.remove(&id);
        }
    }

    async fn prune_finished_if_needed(tasks_map: &TasksMap, max_total: usize) {
        let current_len = tasks_map.read().await.len();
        if current_len <= max_total {
            return;
        }
        let entries: Vec<(String, Arc<RwLock<TransferItem>>)> = {
            let tasks = tasks_map.read().await;
            tasks.iter().map(|(id, h)| (id.clone(), h.item.clone())).collect()
        };
        let mut finished: Vec<(i64, String)> = Vec::new();
        for (id, item_arc) in entries {
            let item = item_arc.read().await;
            if matches!(
                item.status,
                TransferStatus::Completed | TransferStatus::Failed | TransferStatus::Cancelled
            ) {
                finished.push((item.updated_at, id));
            }
        }
        finished.sort_by_key(|(ts, _)| *ts);
        let to_prune = current_len.saturating_sub(max_total);
        let mut tasks = tasks_map.write().await;
        for (_, id) in finished.into_iter().take(to_prune) {
            tasks.remove(&id);
        }
    }

    pub async fn list_transfers(&self) -> Vec<TransferItem> {
        let tasks = self.tasks.read().await;
        let mut items = Vec::new();
        for task in tasks.values() {
            items.push(task.item.read().await.clone());
        }
        items.sort_by_key(|item| std::cmp::Reverse(item.started_at));
        items
    }

    pub async fn get_transfer(&self, id: &str) -> Option<TransferItem> {
        let tasks = self.tasks.read().await;
        if let Some(task) = tasks.get(id) {
            Some(task.item.read().await.clone())
        } else {
            None
        }
    }

    pub async fn cancel_transfer(&self, id: &str) -> Result<()> {
        let tasks = self.tasks.read().await;
        if let Some(task) = tasks.get(id) {
            task.cancelled.store(true, Ordering::SeqCst);
            let mut item = task.item.write().await;
            if item.status == TransferStatus::Pending || item.status == TransferStatus::Transferring {
                item.status = TransferStatus::Cancelled;
                item.updated_at = chrono::Utc::now().timestamp_millis();
            }
            Ok(())
        } else {
            Err(AppError::NotFound(format!("Transfer task {} not found", id)))
        }
    }

    async fn compute_local_dir_size(dir: &Path) -> u64 {
        let mut total = 0u64;
        let mut stack = vec![dir.to_path_buf()];
        while let Some(current) = stack.pop() {
            let Ok(mut entries) = tokio::fs::read_dir(&current).await else {
                continue;
            };
            while let Ok(Some(entry)) = entries.next_entry().await {
                let Ok(ft) = entry.file_type().await else {
                    continue;
                };
                if ft.is_dir() {
                    stack.push(entry.path());
                } else if let Ok(meta) = entry.metadata().await {
                    total = total.saturating_add(meta.len());
                }
            }
        }
        total
    }

    pub async fn start_upload(
        &self,
        server_id: &str,
        local_path: &str,
        remote_path: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<String> {
        let local_meta = tokio::fs::metadata(local_path)
            .await
            .map_err(|e| AppError::Sftp(format!("Local file metadata error: {}", e)))?;

        let total_bytes = if local_meta.is_dir() {
            Self::compute_local_dir_size(Path::new(local_path)).await
        } else {
            local_meta.len()
        };

        let filename = Path::new(local_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();

        let task_id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp_millis();

        let item = TransferItem {
            id: task_id.clone(),
            server_id: server_id.to_string(),
            direction: TransferDirection::Upload,
            local_path: local_path.to_string(),
            remote_path: remote_path.to_string(),
            filename,
            total_bytes,
            transferred_bytes: 0,
            status: TransferStatus::Pending,
            error_message: None,
            speed_bps: 0,
            started_at: now,
            updated_at: now,
        };

        let task_handle = Arc::new(TaskHandle {
            item: Arc::new(RwLock::new(item)),
            cancelled: Arc::new(AtomicBool::new(false)),
            is_folder_archive: false,
        });

        {
            Self::prune_finished_if_needed(&self.tasks, 200).await;
            let mut tasks = self.tasks.write().await;
            tasks.insert(task_id.clone(), task_handle.clone());
        }

        let ctx = TransferContext {
            transfer_sessions: self.transfer_sessions.clone(),
            transfer_session_locks: self.transfer_session_locks.clone(),
            connection: self.connection.clone(),
            sftp_service: self.sftp.clone(),
            app_handle,
        };
        let server_id_owned = server_id.to_string();
        let local_path_owned = local_path.to_string();
        let remote_path_owned = remote_path.to_string();
        let task_handle_clone = task_handle.clone();

        tokio::spawn(async move {
            Self::execute_upload(
                ctx,
                server_id_owned,
                local_path_owned,
                remote_path_owned,
                total_bytes,
                task_handle_clone,
            )
            .await;
        });

        Ok(task_id)
    }

    async fn execute_upload(
        ctx: TransferContext,
        server_id: String,
        local_path: String,
        remote_path: String,
        total_bytes: u64,
        task: Arc<TaskHandle>,
    ) {
        {
            let mut item = task.item.write().await;
            item.status = TransferStatus::Transferring;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
        }

        let is_dir = match tokio::fs::metadata(&local_path).await {
            Ok(m) => m.is_dir(),
            Err(e) => {
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to stat local file: {}", e)).await;
                return;
            }
        };

        if is_dir {
            if let Err(e) = Self::upload_directory_recursive(
                &ctx,
                &server_id,
                Path::new(&local_path),
                &remote_path,
                &task,
            )
            .await
            {
                Self::fail_task(&task, &ctx.app_handle, e.to_string()).await;
                return;
            }

            let mut item = task.item.write().await;
            item.status = TransferStatus::Completed;
            item.transferred_bytes = item.transferred_bytes.max(total_bytes);
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
            info!("Directory upload task {} completed successfully", item.id);
            return;
        }

        let session = match Self::get_or_open_transfer_sftp_session(
            &ctx.transfer_sessions,
            &ctx.transfer_session_locks,
            &ctx.connection,
            &ctx.sftp_service,
            &server_id,
        )
        .await
        {
            Ok(s) => s,
            Err(e) => {
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to get SFTP session: {}", e)).await;
                return;
            }
        };

        let mut local_file = match tokio::fs::File::open(&local_path).await {
            Ok(f) => f,
            Err(e) => {
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to open local file: {}", e)).await;
                return;
            }
        };

        let mut remote_file = match session
            .open_with_flags(
                &remote_path,
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE,
            )
            .await
        {
            Ok(f) => f,
            Err(e) => {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to open remote file: {}", e)).await;
                return;
            }
        };

        let mut buffer = vec![0u8; CHUNK_SIZE];
        let mut transferred = 0u64;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();

        loop {
            if task.cancelled.load(Ordering::SeqCst) {
                info!("Upload task {} was cancelled", task.item.read().await.id);
                let mut item = task.item.write().await;
                item.status = TransferStatus::Cancelled;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                return;
            }

            let read_bytes = match local_file.read(&mut buffer).await {
                Ok(0) => break, // EOF reached
                Ok(n) => n,
                Err(e) => {
                    Self::fail_task(&task, &ctx.app_handle, format!("Read local file error: {}", e)).await;
                    return;
                }
            };

            if let Err(e) = remote_file.write_all(&buffer[..read_bytes]).await {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Write SFTP file error: {}", e)).await;
                return;
            }

            transferred += read_bytes as u64;

            if last_emit.elapsed().as_millis() >= 100 || transferred == total_bytes {
                let elapsed_sec = start_time.elapsed().as_secs_f64();
                let speed_bps = if elapsed_sec > 0.0 {
                    (transferred as f64 / elapsed_sec) as u64
                } else {
                    0
                };

                let mut item = task.item.write().await;
                item.transferred_bytes = transferred;
                item.speed_bps = speed_bps;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                last_emit = Instant::now();
            }

            // Adaptive breathing: yield and briefly sleep every 128KB to prevent starving terminal and other channels
            if transferred % (128 * 1024) < (CHUNK_SIZE as u64) {
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
            } else {
                tokio::task::yield_now().await;
            }
        }

        if let Err(e) = remote_file.flush().await {
            Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
            Self::fail_task(&task, &ctx.app_handle, format!("Flush SFTP file error: {}", e)).await;
            return;
        }

        let mut item = task.item.write().await;
        item.status = TransferStatus::Completed;
        item.transferred_bytes = total_bytes;
        item.updated_at = chrono::Utc::now().timestamp_millis();
        Self::emit_progress(&ctx.app_handle, &item);
        info!("Upload task {} completed successfully", item.id);
    }

    async fn upload_directory_recursive(
        ctx: &TransferContext,
        server_id: &str,
        local_dir: &Path,
        remote_dir: &str,
        task: &Arc<TaskHandle>,
    ) -> Result<()> {
        let _ = ctx.sftp_service.create_dir(server_id, remote_dir).await;

        let mut dir_reader = tokio::fs::read_dir(local_dir)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to read local dir: {}", e)))?;

        while let Some(entry) = dir_reader
            .next_entry()
            .await
            .map_err(|e| AppError::Sftp(e.to_string()))?
        {
            if task.cancelled.load(Ordering::SeqCst) {
                return Ok(());
            }
            let file_type = entry
                .file_type()
                .await
                .map_err(|e| AppError::Sftp(e.to_string()))?;
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            let child_remote = format!("{}/{}", remote_dir.trim_end_matches('/'), name_str);
            let child_local = entry.path();

            if file_type.is_dir() {
                Box::pin(Self::upload_directory_recursive(
                    ctx,
                    server_id,
                    &child_local,
                    &child_remote,
                    task,
                ))
                .await?;
            } else {
                Self::upload_file_stream(ctx, server_id, &child_local, &child_remote, task).await?;
            }
        }
        Ok(())
    }

    async fn upload_file_stream(
        ctx: &TransferContext,
        server_id: &str,
        local_path: &Path,
        remote_path: &str,
        task: &Arc<TaskHandle>,
    ) -> Result<()> {
        let session = Self::get_or_open_transfer_sftp_session(
            &ctx.transfer_sessions,
            &ctx.transfer_session_locks,
            &ctx.connection,
            &ctx.sftp_service,
            server_id,
        )
        .await?;
        let mut local_file = tokio::fs::File::open(local_path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open local file: {}", e)))?;

        let remote_file_res = session
            .open_with_flags(
                remote_path,
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE,
            )
            .await;

        let mut remote_file = match remote_file_res {
            Ok(f) => f,
            Err(e) => {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, server_id).await;
                return Err(AppError::Sftp(format!("Failed to open remote file: {}", e)));
            }
        };

        let mut buffer = vec![0u8; CHUNK_SIZE];
        let mut transferred = 0u64;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();
        loop {
            if task.cancelled.load(Ordering::SeqCst) {
                return Ok(());
            }
            let read_bytes = local_file
                .read(&mut buffer)
                .await
                .map_err(|e| AppError::Sftp(format!("Read local file error: {}", e)))?;
            if read_bytes == 0 {
                break;
            }
            if let Err(e) = remote_file.write_all(&buffer[..read_bytes]).await {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, server_id).await;
                return Err(AppError::Sftp(format!("Write SFTP file error: {}", e)));
            }

            transferred += read_bytes as u64;

            let mut item = task.item.write().await;
            item.transferred_bytes += read_bytes as u64;
            item.total_bytes = item.total_bytes.max(item.transferred_bytes);
            if last_emit.elapsed().as_millis() >= 100 {
                let elapsed_sec = start_time.elapsed().as_secs_f64();
                if elapsed_sec > 0.0 {
                    item.speed_bps = (transferred as f64 / elapsed_sec) as u64;
                }
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                last_emit = Instant::now();
            }
            drop(item);

            // Adaptive breathing: yield and briefly sleep every 128KB to prevent starving terminal
            if transferred % (128 * 1024) < (CHUNK_SIZE as u64) {
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
            } else {
                tokio::task::yield_now().await;
            }
        }

        {
            let mut item = task.item.write().await;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
        }

        if let Err(e) = remote_file.flush().await {
            Self::invalidate_transfer_session(&ctx.transfer_sessions, server_id).await;
            return Err(AppError::Sftp(format!("Flush SFTP file error: {}", e)));
        }
        Ok(())
    }

    pub fn get_default_download_dir() -> std::path::PathBuf {
        let base = dirs::download_dir()
            .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        base.join("Remora")
    }

    pub fn get_safe_local_download_path(desired_path: &Path) -> std::path::PathBuf {
        if !desired_path.exists() {
            return desired_path.to_path_buf();
        }
        let parent = desired_path.parent().unwrap_or_else(|| Path::new("."));
        let filename_str = desired_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");

        let (base_name, ext) = if let Some(stripped) = filename_str.strip_suffix(".tar.gz") {
            (stripped, ".tar.gz")
        } else if let Some(dot_pos) = filename_str.rfind('.') {
            (&filename_str[..dot_pos], &filename_str[dot_pos..])
        } else {
            (filename_str, "")
        };

        let mut counter = 1;
        loop {
            let candidate = parent.join(format!("{}-{}{}", base_name, counter, ext));
            if !candidate.exists() {
                return candidate;
            }
            counter += 1;
        }
    }

    pub fn build_folder_pack_script(remote_path: &str, remote_archive_path: &str) -> String {
        use base64::prelude::*;
        let target_b64 = BASE64_STANDARD.encode(remote_path.as_bytes());
        let archive_b64 = BASE64_STANDARD.encode(remote_archive_path.as_bytes());

        format!(
            r#"decode_b64() {{ base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null; }}
TARGET_DIR=$(printf "%s" "{target_b64}" | decode_b64)
ARCHIVE_PATH=$(printf "%s" "{archive_b64}" | decode_b64)

if [ ! -d "$TARGET_DIR" ]; then
    echo "ERROR: Target directory does not exist or is not a directory: $TARGET_DIR" >&2
    exit 1
fi

mkdir -p "$(dirname "$ARCHIVE_PATH")" || exit 1
FOLDER_NAME="$(basename "$TARGET_DIR")"
PARENT_DIR="$(dirname "$TARGET_DIR")"
SAFE_FOLDER_NAME=$(echo "$FOLDER_NAME" | sed 's/[,|\/]/_/g')

if git -C "$TARGET_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    FILES_COUNT=$(git -C "$TARGET_DIR" ls-files --cached --others --exclude-standard 2>/dev/null | head -n 1 | wc -l)
    if [ "$FILES_COUNT" -gt 0 ]; then
        if tar --version 2>/dev/null | grep -qi "GNU tar"; then
            git -C "$TARGET_DIR" ls-files -z --cached --others --exclude-standard 2>/dev/null | \
                tar -czf "$ARCHIVE_PATH" -C "$TARGET_DIR" --null -T - --transform "s,^,$SAFE_FOLDER_NAME/," 2>/dev/null
        else
            # Portable fallback for BSD/macOS/BusyBox tar (no GNU --transform/--null)
            STAGE_LINK="/tmp/remora_stage_$$"
            ln -s "$TARGET_DIR" "$STAGE_LINK" 2>/dev/null || true
            if [ -L "$STAGE_LINK" ]; then
                git -C "$TARGET_DIR" ls-files --cached --others --exclude-standard 2>/dev/null | \
                    sed "s|^|remora_stage_$$/|" | \
                    tar -czhf "$ARCHIVE_PATH" -C /tmp -T - 2>/dev/null || \
                    tar --exclude='.git' --exclude='node_modules' --exclude='target' -czf "$ARCHIVE_PATH" -C "$PARENT_DIR" "$FOLDER_NAME" 2>/dev/null
                rm -f "$STAGE_LINK"
            else
                tar --exclude='.git' --exclude='node_modules' --exclude='target' -czf "$ARCHIVE_PATH" -C "$PARENT_DIR" "$FOLDER_NAME" 2>/dev/null
            fi
        fi
    else
        tar -czf "$ARCHIVE_PATH" -C "$PARENT_DIR" "$FOLDER_NAME" 2>/dev/null
    fi
elif tar --help 2>&1 | grep -q "exclude-vcs-ignores"; then
    tar --exclude-vcs --exclude-vcs-ignores -czf "$ARCHIVE_PATH" -C "$PARENT_DIR" "$FOLDER_NAME" 2>/dev/null
else
    tar --exclude-vcs --exclude='.git' --exclude='node_modules' --exclude='target' --exclude='dist' --exclude='.cache' \
        -czf "$ARCHIVE_PATH" -C "$PARENT_DIR" "$FOLDER_NAME" 2>/dev/null
fi

if [ -f "$ARCHIVE_PATH" ]; then
    ARCHIVE_SIZE=$(stat -c%s "$ARCHIVE_PATH" 2>/dev/null || stat -f%z "$ARCHIVE_PATH" 2>/dev/null || wc -c < "$ARCHIVE_PATH")
    echo "SUCCESS:$ARCHIVE_SIZE"
else
    echo "ERROR: Failed to create archive" >&2
    exit 1
fi"#,
            target_b64 = target_b64,
            archive_b64 = archive_b64
        )
    }

    pub async fn start_download_folder(
        &self,
        server_id: &str,
        remote_path: &str,
        local_path: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<String> {
        let connection = self.connection.clone().ok_or_else(|| {
            AppError::Internal("SSH ConnectionManager is not initialized for folder archiving".into())
        })?;

        let trimmed_remote = remote_path.trim_end_matches('/');
        let raw_folder_name = Path::new(trimmed_remote)
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty())
            .unwrap_or("archive");
        let folder_name = sanitize_remote_entry_name(raw_folder_name)?.to_string();

        let archive_filename = format!("{}.tar.gz", folder_name);

        let effective_local_path = if local_path.trim().is_empty() {
            let dir = Self::get_default_download_dir();
            let desired = dir.join(&archive_filename);
            Self::get_safe_local_download_path(&desired).to_string_lossy().to_string()
        } else {
            let desired = Path::new(local_path);
            Self::get_safe_local_download_path(desired).to_string_lossy().to_string()
        };

        let task_id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp_millis();

        let item = TransferItem {
            id: task_id.clone(),
            server_id: server_id.to_string(),
            direction: TransferDirection::Download,
            local_path: effective_local_path.clone(),
            remote_path: remote_path.to_string(),
            filename: archive_filename,
            total_bytes: 0,
            transferred_bytes: 0,
            status: TransferStatus::Pending,
            error_message: None,
            speed_bps: 0,
            started_at: now,
            updated_at: now,
        };

        let task_handle = Arc::new(TaskHandle {
            item: Arc::new(RwLock::new(item)),
            cancelled: Arc::new(AtomicBool::new(false)),
            is_folder_archive: true,
        });

        {
            Self::prune_finished_if_needed(&self.tasks, 200).await;
            let mut tasks = self.tasks.write().await;
            tasks.insert(task_id.clone(), task_handle.clone());
        }

        let ctx = TransferContext {
            transfer_sessions: self.transfer_sessions.clone(),
            transfer_session_locks: self.transfer_session_locks.clone(),
            connection: Some(connection),
            sftp_service: self.sftp.clone(),
            app_handle,
        };
        let server_id_owned = server_id.to_string();
        let remote_path_owned = remote_path.to_string();
        let local_path_owned = effective_local_path;
        let task_handle_clone = task_handle.clone();

        tokio::spawn(async move {
            Self::execute_download_folder(
                ctx,
                server_id_owned,
                remote_path_owned,
                local_path_owned,
                task_handle_clone,
            )
            .await;
        });

        Ok(task_id)
    }

    pub async fn start_download(
        &self,
        server_id: &str,
        remote_path: &str,
        local_path: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<String> {
        let session = Self::get_or_open_transfer_sftp_session(
            &self.transfer_sessions,
            &self.transfer_session_locks,
            &self.connection,
            &self.sftp,
            server_id,
        )
        .await?;

        let meta_res = session.metadata(remote_path).await;
        let total_bytes = match meta_res {
            Ok(meta) => meta.len(),
            Err(e) => {
                warn!(
                    "Metadata fetch failed on transfer session for {}: {}. Invalidating session and retrying...",
                    server_id, e
                );
                Self::invalidate_transfer_session(&self.transfer_sessions, server_id).await;
                let fresh_session = Self::get_or_open_transfer_sftp_session(
                    &self.transfer_sessions,
                    &self.transfer_session_locks,
                    &self.connection,
                    &self.sftp,
                    server_id,
                )
                .await?;
                let meta = fresh_session
                    .metadata(remote_path)
                    .await
                    .map_err(|err| AppError::Sftp(format!("Stat remote file failed: {}", err)))?;
                meta.len()
            }
        };

        let raw_filename = Path::new(remote_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let filename = sanitize_remote_entry_name(raw_filename)?.to_string();

        let effective_local_path = if local_path.trim().is_empty() {
            let dir = Self::get_default_download_dir();
            let desired = dir.join(&filename);
            Self::get_safe_local_download_path(&desired)
                .to_string_lossy()
                .to_string()
        } else {
            local_path.to_string()
        };

        let task_id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp_millis();

        let item = TransferItem {
            id: task_id.clone(),
            server_id: server_id.to_string(),
            direction: TransferDirection::Download,
            local_path: effective_local_path.clone(),
            remote_path: remote_path.to_string(),
            filename,
            total_bytes,
            transferred_bytes: 0,
            status: TransferStatus::Pending,
            error_message: None,
            speed_bps: 0,
            started_at: now,
            updated_at: now,
        };

        let task_handle = Arc::new(TaskHandle {
            item: Arc::new(RwLock::new(item)),
            cancelled: Arc::new(AtomicBool::new(false)),
            is_folder_archive: false,
        });

        {
            Self::prune_finished_if_needed(&self.tasks, 200).await;
            let mut tasks = self.tasks.write().await;
            tasks.insert(task_id.clone(), task_handle.clone());
        }

        let ctx = TransferContext {
            transfer_sessions: self.transfer_sessions.clone(),
            transfer_session_locks: self.transfer_session_locks.clone(),
            connection: self.connection.clone(),
            sftp_service: self.sftp.clone(),
            app_handle,
        };
        let server_id_owned = server_id.to_string();
        let remote_path_owned = remote_path.to_string();
        let local_path_owned = effective_local_path;
        let task_handle_clone = task_handle.clone();

        tokio::spawn(async move {
            Self::execute_download(
                ctx,
                server_id_owned,
                remote_path_owned,
                local_path_owned,
                total_bytes,
                task_handle_clone,
            )
            .await;
        });

        Ok(task_id)
    }

    async fn execute_download(
        ctx: TransferContext,
        server_id: String,
        remote_path: String,
        local_path: String,
        total_bytes: u64,
        task: Arc<TaskHandle>,
    ) {
        {
            let mut item = task.item.write().await;
            item.status = TransferStatus::Transferring;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
        }

        let session = match Self::get_or_open_transfer_sftp_session(
            &ctx.transfer_sessions,
            &ctx.transfer_session_locks,
            &ctx.connection,
            &ctx.sftp_service,
            &server_id,
        )
        .await
        {
            Ok(s) => s,
            Err(e) => {
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to get SFTP session: {}", e)).await;
                return;
            }
        };

        let mut remote_file = match session.open_with_flags(&remote_path, OpenFlags::READ).await {
            Ok(f) => f,
            Err(e) => {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to open remote file: {}", e)).await;
                return;
            }
        };

        if let Some(parent) = Path::new(&local_path).parent() {
            if !parent.exists() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    Self::fail_task(&task, &ctx.app_handle, format!("Failed to create download directory: {}", e)).await;
                    return;
                }
            }
        }

        let part_path = format!("{}.remora.part", local_path);
        let mut local_file = match tokio::fs::File::create(&part_path).await {
            Ok(f) => f,
            Err(e) => {
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to create local file: {}", e)).await;
                return;
            }
        };

        let mut buffer = vec![0u8; CHUNK_SIZE];
        let mut transferred = 0u64;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();

        loop {
            if task.cancelled.load(Ordering::SeqCst) {
                info!("Download task {} was cancelled", task.item.read().await.id);
                drop(local_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                let mut item = task.item.write().await;
                item.status = TransferStatus::Cancelled;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                return;
            }

            let read_bytes = match remote_file.read(&mut buffer).await {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    drop(local_file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                    Self::fail_task(&task, &ctx.app_handle, format!("Read SFTP error: {}", e)).await;
                    return;
                }
            };

            if let Err(e) = local_file.write_all(&buffer[..read_bytes]).await {
                drop(local_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Write local file error: {}", e)).await;
                return;
            }

            transferred += read_bytes as u64;

            if last_emit.elapsed().as_millis() >= 100 || transferred == total_bytes {
                let elapsed_sec = start_time.elapsed().as_secs_f64();
                let speed_bps = if elapsed_sec > 0.0 {
                    (transferred as f64 / elapsed_sec) as u64
                } else {
                    0
                };

                let mut item = task.item.write().await;
                item.transferred_bytes = transferred;
                item.speed_bps = speed_bps;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                last_emit = Instant::now();
            }

            // Adaptive breathing: yield and briefly sleep every 128KB to prevent starving terminal and other channels
            if transferred % (128 * 1024) < (CHUNK_SIZE as u64) {
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
            } else {
                tokio::task::yield_now().await;
            }
        }

        if let Err(e) = local_file.flush().await {
            drop(local_file);
            let _ = tokio::fs::remove_file(&part_path).await;
            Self::fail_task(&task, &ctx.app_handle, format!("Flush local file error: {}", e)).await;
            return;
        }
        drop(local_file);

        if let Err(e) = tokio::fs::rename(&part_path, &local_path).await {
            let _ = tokio::fs::remove_file(&part_path).await;
            Self::fail_task(&task, &ctx.app_handle, format!("Finalize local file error: {}", e)).await;
            return;
        }

        let mut item = task.item.write().await;
        item.status = TransferStatus::Completed;
        item.transferred_bytes = total_bytes;
        item.updated_at = chrono::Utc::now().timestamp_millis();
        Self::emit_progress(&ctx.app_handle, &item);
        info!("Download task {} completed successfully", item.id);
    }

    async fn execute_download_folder(
        ctx: TransferContext,
        server_id: String,
        remote_path: String,
        local_path: String,
        task: Arc<TaskHandle>,
    ) {
        let Some(connection) = ctx.connection.clone() else {
            Self::fail_task(
                &task,
                &ctx.app_handle,
                "SSH ConnectionManager is not initialized for folder archiving".into(),
            )
            .await;
            return;
        };

        {
            let mut item = task.item.write().await;
            item.status = TransferStatus::Transferring;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
        }

        let remote_archive = format!("/tmp/remora_archive_{}.tar.gz", Uuid::new_v4());
        let script = Self::build_folder_pack_script(&remote_path, &remote_archive);

        info!("Packaging folder {} on server {}", remote_path, server_id);
        let pack_res = connection
            .exec_command_with_timeout(&server_id, &script, std::time::Duration::from_secs(300))
            .await;

        let cleanup_cmd = format!("rm -f {}", shell_quote(&remote_archive));
        let total_bytes = match pack_res {
            Ok(output) => {
                if let Some(pos) = output.find("SUCCESS:") {
                    let size_str = output[pos + 8..].lines().next().unwrap_or("0").trim();
                    size_str.parse::<u64>().unwrap_or(0)
                } else {
                    let err = format!("Remote packaging failed: {}", output.trim());
                    let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                    Self::fail_task(&task, &ctx.app_handle, err).await;
                    return;
                }
            }
            Err(e) => {
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Folder packaging error: {}", e)).await;
                return;
            }
        };

        if task.cancelled.load(Ordering::SeqCst) {
            info!("Download task {} was cancelled after packaging", task.item.read().await.id);
            let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
            let mut item = task.item.write().await;
            item.status = TransferStatus::Cancelled;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
            return;
        }

        {
            let mut item = task.item.write().await;
            item.total_bytes = total_bytes;
            item.updated_at = chrono::Utc::now().timestamp_millis();
            Self::emit_progress(&ctx.app_handle, &item);
        }

        let session = match Self::get_or_open_transfer_sftp_session(
            &ctx.transfer_sessions,
            &ctx.transfer_session_locks,
            &Some(connection.clone()),
            &ctx.sftp_service,
            &server_id,
        )
        .await
        {
            Ok(s) => s,
            Err(e) => {
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to get SFTP session: {}", e)).await;
                return;
            }
        };

        let mut remote_file = match session.open_with_flags(&remote_archive, OpenFlags::READ).await {
            Ok(f) => f,
            Err(e) => {
                Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                Self::fail_task(
                    &task,
                    &ctx.app_handle,
                    format!("Failed to open remote archive file: {}", e),
                )
                .await;
                return;
            }
        };

        if let Some(parent) = Path::new(&local_path).parent() {
            if !parent.exists() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                    Self::fail_task(
                        &task,
                        &ctx.app_handle,
                        format!("Failed to create download directory: {}", e),
                    )
                    .await;
                    return;
                }
            }
        }

        let part_path = format!("{}.remora.part", local_path);
        let mut local_file = match tokio::fs::File::create(&part_path).await {
            Ok(f) => f,
            Err(e) => {
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Failed to create local file: {}", e)).await;
                return;
            }
        };

        let mut buffer = vec![0u8; CHUNK_SIZE];
        let mut transferred = 0u64;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();

        loop {
            if task.cancelled.load(Ordering::SeqCst) {
                info!("Download task {} was cancelled", task.item.read().await.id);
                drop(local_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                let mut item = task.item.write().await;
                item.status = TransferStatus::Cancelled;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                return;
            }

            let read_bytes = match remote_file.read(&mut buffer).await {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    drop(local_file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    Self::invalidate_transfer_session(&ctx.transfer_sessions, &server_id).await;
                    let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                    Self::fail_task(&task, &ctx.app_handle, format!("Read SFTP error: {}", e)).await;
                    return;
                }
            };

            if let Err(e) = local_file.write_all(&buffer[..read_bytes]).await {
                drop(local_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
                Self::fail_task(&task, &ctx.app_handle, format!("Write local file error: {}", e)).await;
                return;
            }

            transferred += read_bytes as u64;

            if last_emit.elapsed().as_millis() >= 100 || transferred == total_bytes {
                let elapsed_sec = start_time.elapsed().as_secs_f64();
                let speed_bps = if elapsed_sec > 0.0 {
                    (transferred as f64 / elapsed_sec) as u64
                } else {
                    0
                };

                let mut item = task.item.write().await;
                item.transferred_bytes = transferred;
                item.speed_bps = speed_bps;
                item.updated_at = chrono::Utc::now().timestamp_millis();
                Self::emit_progress(&ctx.app_handle, &item);
                last_emit = Instant::now();
            }

            // Adaptive breathing: yield and briefly sleep every 128KB to prevent starving terminal and other channels
            if transferred % (128 * 1024) < (CHUNK_SIZE as u64) {
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
            } else {
                tokio::task::yield_now().await;
            }
        }

        if let Err(e) = local_file.flush().await {
            drop(local_file);
            let _ = tokio::fs::remove_file(&part_path).await;
            let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
            Self::fail_task(&task, &ctx.app_handle, format!("Flush local file error: {}", e)).await;
            return;
        }
        drop(local_file);

        if let Err(e) = tokio::fs::rename(&part_path, &local_path).await {
            let _ = tokio::fs::remove_file(&part_path).await;
            let _ = connection.exec_command(&server_id, &cleanup_cmd).await;
            Self::fail_task(&task, &ctx.app_handle, format!("Finalize local file error: {}", e)).await;
            return;
        }

        // Clean up remote temporary archive
        let _ = connection.exec_command(&server_id, &cleanup_cmd).await;

        let mut item = task.item.write().await;
        item.status = TransferStatus::Completed;
        item.transferred_bytes = if total_bytes > 0 {
            total_bytes
        } else {
            transferred
        };
        item.updated_at = chrono::Utc::now().timestamp_millis();
        Self::emit_progress(&ctx.app_handle, &item);
        info!(
            "Folder archive download task {} completed successfully",
            item.id
        );
    }

    pub async fn retry_transfer(
        &self,
        id: &str,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<String> {
        let (snapshot, is_folder_archive) = {
            let tasks = self.tasks.read().await;
            let task = tasks
                .get(id)
                .ok_or_else(|| AppError::NotFound(format!("Transfer task {} not found", id)))?;
            let item = task.item.read().await.clone();
            (item, task.is_folder_archive)
        };

        if !matches!(
            snapshot.status,
            TransferStatus::Failed | TransferStatus::Cancelled
        ) {
            return Err(AppError::InvalidArgument(
                "Only failed or cancelled transfers can be retried".into(),
            ));
        }

        match snapshot.direction {
            TransferDirection::Upload => {
                self.start_upload(
                    &snapshot.server_id,
                    &snapshot.local_path,
                    &snapshot.remote_path,
                    app_handle,
                )
                .await
            }
            TransferDirection::Download => {
                if is_folder_archive {
                    self.start_download_folder(
                        &snapshot.server_id,
                        &snapshot.remote_path,
                        &snapshot.local_path,
                        app_handle,
                    )
                    .await
                } else {
                    self.start_download(
                        &snapshot.server_id,
                        &snapshot.remote_path,
                        &snapshot.local_path,
                        app_handle,
                    )
                    .await
                }
            }
        }
    }

    async fn fail_task(task: &Arc<TaskHandle>, app_handle: &Option<tauri::AppHandle>, error_message: String) {
        error!("Transfer error: {}", error_message);
        let mut item = task.item.write().await;
        item.status = TransferStatus::Failed;
        item.error_message = Some(error_message);
        item.updated_at = chrono::Utc::now().timestamp_millis();
        Self::emit_progress(app_handle, &item);
    }

    fn emit_progress(app_handle: &Option<tauri::AppHandle>, item: &TransferItem) {
        if let Some(app) = app_handle {
            if let Err(err) = app.emit("transfer-progress", item) {
                warn!("Failed to emit transfer-progress: {}", err);
            }
        }
    }
}
