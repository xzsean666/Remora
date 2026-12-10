use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinSet;
use tracing::{info, warn};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use crate::connection::ConnectionManager;
use crate::core::{AppError, FileEntry, ReadBinaryFileResult, ReadFileResult, Result, WriteFileResult};
use crate::sftp::file_entry::{from_dir_entry, sort_file_entries};

pub(crate) fn is_sftp_transport_error(err: &AppError) -> bool {
    match err {
        AppError::Connection(_) => true,
        AppError::Sftp(msg) => {
            let lower = msg.to_ascii_lowercase();
            // Any SFTP Status packet from remote sshd proves the SFTP channel is alive;
            // local validation/size/conflict errors also do not indicate a dead session.
            if lower.contains("statuscode")
                || lower.contains("status {")
                || lower.contains("no such file")
                || lower.contains("not found")
                || lower.contains("permission denied")
                || lower.contains("already exists")
                || lower.contains("conflict detected")
                || lower.contains("exceeds maximum")
                || lower.contains("cannot overwrite directory")
                || lower.contains("not a directory")
                || lower.contains("is a directory")
                || lower.contains("failed to decode base64")
            {
                return false;
            }
            lower.contains("channel")
                || lower.contains("closed")
                || lower.contains("eof")
                || lower.contains("broken pipe")
                || lower.contains("connection")
                || lower.contains("reset")
                || lower.contains("timed out")
                || lower.contains("timeout")
                || lower.contains("disconnect")
                || lower.contains("failed to initialize sftp")
                || lower.contains("failed to request sftp")
                || lower.contains("io(")
                || lower.contains("io error")
        }
        _ => false,
    }
}

pub struct SftpService {
    connection: Arc<ConnectionManager>,
    sessions: Arc<RwLock<HashMap<String, Arc<SftpSession>>>>,
    session_locks: Arc<RwLock<HashMap<String, Arc<Mutex<()>>>>>,
}

impl SftpService {
    pub fn new(connection: Arc<ConnectionManager>) -> Self {
        Self {
            connection,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            session_locks: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    async fn get_session_lock(&self, server_id: &str) -> Arc<Mutex<()>> {
        {
            let locks = self.session_locks.read().await;
            if let Some(lock) = locks.get(server_id) {
                return lock.clone();
            }
        }
        let mut locks = self.session_locks.write().await;
        locks
            .entry(server_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn get_or_create_session(&self, server_id: &str) -> Result<Arc<SftpSession>> {
        {
            let sessions = self.sessions.read().await;
            if let Some(sftp_session) = sessions.get(server_id) {
                return Ok(sftp_session.clone());
            }
        }

        // Single-flight lock per server_id prevents opening duplicate SFTP channels on concurrent startups
        let lock = self.get_session_lock(server_id).await;
        let _guard = lock.lock().await;

        {
            let sessions = self.sessions.read().await;
            if let Some(sftp_session) = sessions.get(server_id) {
                return Ok(sftp_session.clone());
            }
        }

        info!("Opening new SFTP subsystem channel for server {}", server_id);
        let channel = self.connection.open_channel(server_id).await?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to request SFTP subsystem: {}", e)))?;

        let sftp = SftpSession::new(channel.into_stream())
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to initialize SFTP session: {}", e)))?;

        let session_arc = Arc::new(sftp);
        {
            let mut sessions = self.sessions.write().await;
            sessions.insert(server_id.to_string(), session_arc.clone());
        }
        Ok(session_arc)
    }

    pub async fn close_session(&self, server_id: &str) {
        let mut sessions = self.sessions.write().await;
        sessions.remove(server_id);
    }

    pub async fn canonicalize(&self, server_id: &str, path: &str) -> Result<String> {
        let sftp = self.get_or_create_session(server_id).await?;
        sftp.canonicalize(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to canonicalize {}: {}", path, e)))
    }

    pub async fn read_dir(&self, server_id: &str, path: &str) -> Result<Vec<FileEntry>> {
        match self.do_read_dir(server_id, path).await {
            Ok(entries) => Ok(entries),
            Err(e) if is_sftp_transport_error(&e) => {
                warn!(
                    "SFTP read_dir transport failure on server {} for path {}: {:?}. Resetting SFTP session and retrying...",
                    server_id, path, e
                );
                self.close_session(server_id).await;
                self.do_read_dir(server_id, path).await
            }
            Err(e) => Err(e),
        }
    }

    async fn do_read_dir(&self, server_id: &str, path: &str) -> Result<Vec<FileEntry>> {
        let sftp = self.get_or_create_session(server_id).await?;

        let target_path = if path == "~" {
            sftp.canonicalize(".").await.unwrap_or_else(|_| "/root".to_string())
        } else if let Some(sub) = path.strip_prefix("~/") {
            let home = sftp.canonicalize(".").await.unwrap_or_else(|_| "/root".to_string());
            format!("{}/{}", home.trim_end_matches('/'), sub)
        } else {
            path.to_string()
        };

        let entries_res = sftp.read_dir(&target_path).await;
        match entries_res {
            Ok(dir_stream) => {
                let mut entries = Vec::new();
                let mut symlink_indices = Vec::new();
                for entry in dir_stream {
                    let name = entry.file_name();
                    if name == "." || name == ".." {
                        continue;
                    }
                    let item = from_dir_entry(&entry);
                    if item.is_symlink && !item.is_dir {
                        symlink_indices.push((entries.len(), item.path.clone()));
                    }
                    entries.push(item);
                }

                // Resolve symlink directory targets concurrently in bounded batches without holding a mutex
                if !symlink_indices.is_empty() {
                    const MAX_CONCURRENT_STATS: usize = 16;
                    let mut join_set = JoinSet::new();
                    let mut pending = symlink_indices.into_iter();

                    for _ in 0..MAX_CONCURRENT_STATS {
                        if let Some((idx, sym_path)) = pending.next() {
                            let sftp_clone = sftp.clone();
                            join_set.spawn(async move {
                                let is_dir = sftp_clone
                                    .metadata(&sym_path)
                                    .await
                                    .map(|m| m.is_dir())
                                    .unwrap_or(false);
                                (idx, is_dir)
                            });
                        }
                    }

                    while let Some(res) = join_set.join_next().await {
                        if let Ok((idx, is_dir)) = res {
                            if is_dir {
                                entries[idx].is_dir = true;
                            }
                        }
                        if let Some((idx, sym_path)) = pending.next() {
                            let sftp_clone = sftp.clone();
                            join_set.spawn(async move {
                                let is_dir = sftp_clone
                                    .metadata(&sym_path)
                                    .await
                                    .map(|m| m.is_dir())
                                    .unwrap_or(false);
                                (idx, is_dir)
                            });
                        }
                    }
                }

                sort_file_entries(&mut entries);
                Ok(entries)
            }
            Err(e) => {
                Err(AppError::Sftp(format!("Failed to read directory {}: {}", path, e)))
            }
        }
    }

    pub async fn read_file(&self, server_id: &str, path: &str) -> Result<ReadFileResult> {
        match self.do_read_file(server_id, path).await {
            Ok(res) => Ok(res),
            Err(e) if is_sftp_transport_error(&e) => {
                warn!(
                    "SFTP read_file transport failure on server {} for path {}: {:?}. Resetting SFTP session and retrying...",
                    server_id, path, e
                );
                self.close_session(server_id).await;
                self.do_read_file(server_id, path).await
            }
            Err(e) => Err(e),
        }
    }

    async fn do_read_file(&self, server_id: &str, path: &str) -> Result<ReadFileResult> {
        let sftp = self.get_or_create_session(server_id).await?;

        let meta = sftp
            .metadata(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to stat file {}: {}", path, e)))?;

        let size = meta.len();
        let mtime = meta.mtime.unwrap_or(0) as u64;

        // Protect backend and WebView IPC from unbounded memory spikes on huge files
        const MAX_TEXT_FILE_SIZE: u64 = 20 * 1024 * 1024;
        if size > MAX_TEXT_FILE_SIZE {
            return Err(AppError::Sftp(format!(
                "File size ({:.1} MB) exceeds maximum text editor limit of 20 MB. Please download it instead.",
                (size as f64) / (1024.0 * 1024.0)
            )));
        }

        let mut file = sftp
            .open_with_flags(path, OpenFlags::READ)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open file {}: {}", path, e)))?;

        let mut raw_bytes = Vec::with_capacity(size.min(4 * 1024 * 1024) as usize);
        file.read_to_end(&mut raw_bytes)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to read file {}: {}", path, e)))?;

        let (content, lossy_encoding) = match String::from_utf8(raw_bytes) {
            Ok(utf8) => (utf8, None),
            Err(err) => {
                let bytes = err.into_bytes();
                (String::from_utf8_lossy(&bytes).into_owned(), Some(true))
            }
        };

        Ok(ReadFileResult {
            content,
            mtime,
            size,
            lossy_encoding,
        })
    }

    pub async fn read_binary_raw(&self, server_id: &str, path: &str) -> Result<Vec<u8>> {
        match self.do_read_binary_raw(server_id, path).await {
            Ok(res) => Ok(res),
            Err(e) if is_sftp_transport_error(&e) => {
                warn!(
                    "SFTP read_binary_raw transport failure on server {} for path {}: {:?}. Resetting SFTP session and retrying...",
                    server_id, path, e
                );
                self.close_session(server_id).await;
                self.do_read_binary_raw(server_id, path).await
            }
            Err(e) => Err(e),
        }
    }

    async fn do_read_binary_raw(&self, server_id: &str, path: &str) -> Result<Vec<u8>> {
        let sftp = self.get_or_create_session(server_id).await?;

        let meta = sftp
            .metadata(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to stat file {}: {}", path, e)))?;

        let size = meta.len();
        const MAX_BINARY_PREVIEW_SIZE: u64 = 50 * 1024 * 1024;
        if size > MAX_BINARY_PREVIEW_SIZE {
            return Err(AppError::Sftp(format!(
                "File size ({:.1} MB) exceeds maximum preview limit of 50 MB",
                (size as f64) / (1024.0 * 1024.0)
            )));
        }

        let mut file = sftp
            .open_with_flags(path, OpenFlags::READ)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open file {}: {}", path, e)))?;

        let mut buffer = Vec::with_capacity(size.min(10 * 1024 * 1024) as usize);
        file.read_to_end(&mut buffer)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to read binary file {}: {}", path, e)))?;

        Ok(buffer)
    }

    pub async fn read_binary_file(&self, server_id: &str, path: &str) -> Result<ReadBinaryFileResult> {
        match self.do_read_binary_file(server_id, path).await {
            Ok(res) => Ok(res),
            Err(e) if is_sftp_transport_error(&e) => {
                warn!(
                    "SFTP read_binary_file transport failure on server {} for path {}: {:?}. Resetting SFTP session and retrying...",
                    server_id, path, e
                );
                self.close_session(server_id).await;
                self.do_read_binary_file(server_id, path).await
            }
            Err(e) => Err(e),
        }
    }

    async fn do_read_binary_file(&self, server_id: &str, path: &str) -> Result<ReadBinaryFileResult> {
        let sftp = self.get_or_create_session(server_id).await?;

        let meta = sftp
            .metadata(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to stat file {}: {}", path, e)))?;

        let size = meta.len();
        let mtime = meta.mtime.unwrap_or(0) as u64;

        // 50MB protection limit
        const MAX_BINARY_PREVIEW_SIZE: u64 = 50 * 1024 * 1024;
        if size > MAX_BINARY_PREVIEW_SIZE {
            return Err(AppError::Sftp(format!(
                "File size ({:.1} MB) exceeds maximum preview limit of 50 MB",
                (size as f64) / (1024.0 * 1024.0)
            )));
        }

        let mut file = sftp
            .open_with_flags(path, OpenFlags::READ)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open file {}: {}", path, e)))?;

        let mut buffer = Vec::with_capacity(size.min(10 * 1024 * 1024) as usize);
        file.read_to_end(&mut buffer)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to read binary file {}: {}", path, e)))?;

        let mime_type = guess_image_mime(path, &buffer).to_string();
        let data_base64 = BASE64_STANDARD.encode(&buffer);

        Ok(ReadBinaryFileResult {
            data_base64,
            mime_type,
            size,
            mtime,
        })
    }

    pub async fn write_binary_file(
        &self,
        server_id: &str,
        path: &str,
        data_base64: &str,
    ) -> Result<()> {
        let res = self.do_write_binary_file(server_id, path, data_base64).await;
        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    async fn do_write_binary_file(
        &self,
        server_id: &str,
        path: &str,
        data_base64: &str,
    ) -> Result<()> {
        let bytes = BASE64_STANDARD
            .decode(data_base64)
            .map_err(|e| AppError::Sftp(format!("Failed to decode base64 binary data: {}", e)))?;

        let sftp = self.get_or_create_session(server_id).await?;

        let mut file = sftp
            .open_with_flags(
                path,
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE,
            )
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open file for binary writing {}: {}", path, e)))?;

        file.write_all(&bytes)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to write binary content to {}: {}", path, e)))?;

        file.flush()
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to flush binary file {}: {}", path, e)))?;

        Ok(())
    }

    pub async fn write_file(
        &self,
        server_id: &str,
        path: &str,
        content: &str,
        expected_mtime: Option<u64>,
    ) -> Result<WriteFileResult> {
        let res = self.do_write_file(server_id, path, content, expected_mtime).await;
        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    async fn do_write_file(
        &self,
        server_id: &str,
        path: &str,
        content: &str,
        expected_mtime: Option<u64>,
    ) -> Result<WriteFileResult> {
        let sftp = self.get_or_create_session(server_id).await?;

        // Conflict Detection & safety check: verify target is not a directory and mtime matches
        if let Ok(current_meta) = sftp.metadata(path).await {
            if current_meta.is_dir() {
                return Err(AppError::Sftp(format!("Cannot overwrite directory '{}'", path)));
            }
            if let Some(expected) = expected_mtime {
                let current_mtime = current_meta.mtime.unwrap_or(0) as u64;
                if current_mtime > expected {
                    warn!(
                        "File conflict detected on {}: remote mtime {} > expected {}",
                        path, current_mtime, expected
                    );
                    return Err(AppError::Sftp(format!(
                        "Conflict detected: remote file has been modified externally (mtime: {}, opened at: {})",
                        current_mtime, expected
                    )));
                }
            }
        }

        let mut file = sftp
            .open_with_flags(
                path,
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE,
            )
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open file for writing {}: {}", path, e)))?;

        file.write_all(content.as_bytes())
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to write content to {}: {}", path, e)))?;

        file.flush()
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to flush file {}: {}", path, e)))?;

        let new_meta = sftp.metadata(path).await.ok();
        let new_mtime = new_meta.and_then(|m| m.mtime).unwrap_or(0) as u64;

        Ok(WriteFileResult {
            success: true,
            new_mtime,
        })
    }

    pub async fn create_file(&self, server_id: &str, path: &str) -> Result<()> {
        let res = async {
            let sftp = self.get_or_create_session(server_id).await?;

            let mut file = sftp
                .open_with_flags(path, OpenFlags::WRITE | OpenFlags::CREATE)
                .await
                .map_err(|e| AppError::Sftp(format!("Failed to create file {}: {}", path, e)))?;

            file.flush()
                .await
                .map_err(|e| AppError::Sftp(format!("Failed to flush new file {}: {}", path, e)))?;

            Ok(())
        }
        .await;

        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    pub async fn create_dir(&self, server_id: &str, path: &str) -> Result<()> {
        let res = async {
            let sftp = self.get_or_create_session(server_id).await?;

            sftp.create_dir(path)
                .await
                .map_err(|e| AppError::Sftp(format!("Failed to create directory {}: {}", path, e)))?;
            Ok(())
        }
        .await;

        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    pub async fn rename(&self, server_id: &str, old_path: &str, new_path: &str) -> Result<()> {
        let res = async {
            let sftp = self.get_or_create_session(server_id).await?;

            sftp.rename(old_path, new_path)
                .await
                .map_err(|e| AppError::Sftp(format!("Failed to rename {} to {}: {}", old_path, new_path, e)))?;
            Ok(())
        }
        .await;

        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    pub async fn remove(&self, server_id: &str, path: &str, is_dir: bool) -> Result<()> {
        let res = async {
            let sftp = self.get_or_create_session(server_id).await?;

            if is_dir {
                Self::remove_remote_dir_recursive(&sftp, path).await?;
            } else {
                sftp.remove_file(path)
                    .await
                    .map_err(|e| AppError::Sftp(format!("Failed to remove file {}: {}", path, e)))?;
            }
            Ok(())
        }
        .await;

        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    async fn remove_remote_dir_recursive(sftp: &SftpSession, path: &str) -> Result<()> {
        let entries = sftp
            .read_dir(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to read directory {}: {}", path, e)))?;

        for entry in entries {
            let name = entry.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let child_path = format!("{}/{}", path.trim_end_matches('/'), name);
            let ft = entry.file_type();
            if ft.is_dir() && !ft.is_symlink() {
                Box::pin(Self::remove_remote_dir_recursive(sftp, &child_path)).await?;
            } else {
                sftp.remove_file(&child_path)
                    .await
                    .map_err(|e| AppError::Sftp(format!("Failed to remove file {}: {}", child_path, e)))?;
            }
        }
        sftp.remove_dir(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to remove directory {}: {}", path, e)))?;
        Ok(())
    }

    async fn ensure_remote_dir_recursive(sftp: &SftpSession, path: &str) -> Result<()> {
        let clean = path.trim_end_matches('/');
        let parts: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
        let mut current = String::new();
        for part in parts {
            current.push('/');
            current.push_str(part);
            if sftp.metadata(&current).await.is_err() {
                let _ = sftp.create_dir(&current).await;
            }
        }
        Ok(())
    }

    pub async fn trash(&self, server_id: &str, path: &str) -> Result<String> {
        let res = self.do_trash(server_id, path).await;
        if let Err(ref e) = res {
            if is_sftp_transport_error(e) {
                self.close_session(server_id).await;
            }
        }
        res
    }

    async fn do_trash(&self, server_id: &str, path: &str) -> Result<String> {
        let sftp = self.get_or_create_session(server_id).await?;

        // 1. Resolve remote user home directory via canonicalize(".")
        let home = match sftp.canonicalize(".").await {
            Ok(h) if !h.trim().is_empty() && h != "/" => h.trim().to_string(),
            _ => {
                let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
                if segments.len() >= 2 && segments[0] == "home" {
                    format!("/home/{}", segments[1])
                } else {
                    "/tmp".to_string()
                }
            }
        };

        let trash_base = format!("{}/.local/share/Trash", home.trim_end_matches('/'));
        let files_dir = format!("{}/files", trash_base);
        let info_dir = format!("{}/info", trash_base);

        let _ = Self::ensure_remote_dir_recursive(&sftp, &files_dir).await;
        let _ = Self::ensure_remote_dir_recursive(&sftp, &info_dir).await;

        let file_name = path.split('/').next_back().unwrap_or("item");
        let now = chrono::Local::now();
        let timestamp_str = now.format("%Y%m%d_%H%M%S").to_string();

        let mut dest_name = file_name.to_string();
        let mut dest_path = format!("{}/{}", files_dir, dest_name);

        if sftp.metadata(&dest_path).await.is_ok() {
            let (stem, ext) = match file_name.rfind('.') {
                Some(idx) if idx > 0 => (&file_name[..idx], &file_name[idx..]),
                _ => (file_name, ""),
            };
            dest_name = format!("{}_{}{}", stem, timestamp_str, ext);
            dest_path = format!("{}/{}", files_dir, dest_name);
        }

        match sftp.rename(path, &dest_path).await {
            Ok(_) => {
                // FreeDesktop .trashinfo metadata
                let trashinfo_path = format!("{}/{}.trashinfo", info_dir, dest_name);
                let deletion_date = now.format("%Y-%m-%dT%H:%M:%S").to_string();
                let trashinfo_content = format!(
                    "[Trash Info]\nPath={}\nDeletionDate={}\n",
                    path, deletion_date
                );
                if let Ok(mut info_file) = sftp
                    .open_with_flags(
                        &trashinfo_path,
                        OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::TRUNCATE,
                    )
                    .await
                {
                    let _ = info_file.write_all(trashinfo_content.as_bytes()).await;
                }
                info!("Successfully moved '{}' to remote trash at '{}'", path, dest_path);
                Ok(dest_path)
            }
            Err(e) => {
                // Cross-device fallback: move to .remora_trash in parent folder
                let parent = path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                if !parent.is_empty() {
                    let fallback_trash = format!("{}/.remora_trash", parent);
                    if Self::ensure_remote_dir_recursive(&sftp, &fallback_trash).await.is_ok() {
                        let fallback_dest = format!("{}/{}", fallback_trash, dest_name);
                        if sftp.rename(path, &fallback_dest).await.is_ok() {
                            info!("Moved '{}' to local fallback trash at '{}'", path, fallback_dest);
                            return Ok(fallback_dest);
                        }
                    }
                }
                Err(AppError::Sftp(format!("Failed to move {} to trash: {}", path, e)))
            }
        }
    }

    pub async fn stat(&self, server_id: &str, path: &str) -> Result<FileEntry> {
        match self.do_stat(server_id, path).await {
            Ok(entry) => Ok(entry),
            Err(e) if is_sftp_transport_error(&e) => {
                warn!(
                    "SFTP stat transport failure on server {} for path {}: {:?}. Resetting SFTP session and retrying...",
                    server_id, path, e
                );
                self.close_session(server_id).await;
                self.do_stat(server_id, path).await
            }
            Err(e) => Err(e),
        }
    }

    async fn do_stat(&self, server_id: &str, path: &str) -> Result<FileEntry> {
        let sftp = self.get_or_create_session(server_id).await?;

        let meta = sftp
            .metadata(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to stat {}: {}", path, e)))?;

        let name = path.split('/').next_back().unwrap_or(path).to_string();
        Ok(FileEntry {
            name,
            path: path.to_string(),
            is_dir: meta.is_dir(),
            is_symlink: meta.is_symlink(),
            size: meta.len(),
            mtime: meta.mtime.unwrap_or(0) as u64,
        })
    }
}

pub fn guess_image_mime(path: &str, bytes: &[u8]) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".avif") {
        "image/avif"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"<?xml") || bytes.starts_with(b"<svg") {
        "image/svg+xml"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else {
        "application/octet-stream"
    }
}
