use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::ensure_server_connected;
use crate::core::{sanitize_remote_entry_name, shell_quote, AppError, Result};
use crate::transfer::TransferManager;
use crate::AppState;

const MAX_CLIPBOARD_PIXELS: usize = 4096 * 4096;
const MAX_CLIPBOARD_RGBA_BYTES: usize = 64 * 1024 * 1024;
const MAX_CLIPBOARD_PNG_BYTES: usize = 16 * 1024 * 1024;

pub fn encode_rgba_to_png_base64(width: u32, height: u32, rgba_bytes: &[u8]) -> Result<String> {
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use base64::Engine;

    let pixels = (width as usize).saturating_mul(height as usize);
    if pixels == 0 || pixels > MAX_CLIPBOARD_PIXELS || rgba_bytes.len() > MAX_CLIPBOARD_RGBA_BYTES {
        return Err(AppError::InvalidArgument(format!(
            "Clipboard image ({}x{}, {} bytes) exceeds maximum supported size (4096x4096 / 64 MB)",
            width,
            height,
            rgba_bytes.len()
        )));
    }

    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| AppError::Internal(format!("PNG header error: {}", e)))?;
        writer
            .write_image_data(rgba_bytes)
            .map_err(|e| AppError::Internal(format!("PNG write error: {}", e)))?;
    }

    if png_bytes.len() > MAX_CLIPBOARD_PNG_BYTES {
        return Err(AppError::InvalidArgument(format!(
            "Encoded PNG ({:.1} MB) exceeds 16 MB clipboard upload limit",
            png_bytes.len() as f64 / (1024.0 * 1024.0)
        )));
    }

    Ok(BASE64_STANDARD.encode(&png_bytes))
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn read_clipboard_image_native() -> Result<Option<String>> {
    tokio::task::spawn_blocking(|| {
        let mut cb = match arboard::Clipboard::new() {
            Ok(cb) => cb,
            Err(e) => {
                tracing::warn!("Failed to initialize native clipboard: {}", e);
                return Ok(None);
            }
        };

        match cb.get_image() {
            Ok(img) => {
                let b64 =
                    encode_rgba_to_png_base64(img.width as u32, img.height as u32, &img.bytes)?;
                Ok(Some(b64))
            }
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(e) => {
                tracing::debug!("Clipboard does not contain image: {}", e);
                Ok(None)
            }
        }
    })
    .await
    .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn read_clipboard_image_native() -> Result<Option<String>> {
    Ok(None)
}

#[cfg(any(target_os = "windows", test))]
pub fn strip_windows_verbatim_prefix(path_str: &str) -> std::borrow::Cow<'_, str> {
    if let Some(rest) = path_str.strip_prefix(r"\\?\UNC\") {
        return std::borrow::Cow::Owned(format!(r"\\{}", rest));
    }
    if let Some(rest) = path_str.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' {
            return std::borrow::Cow::Borrowed(rest);
        }
    }
    std::borrow::Cow::Borrowed(path_str)
}

#[cfg(target_os = "linux")]
pub fn build_linux_clipboard_payloads(
    paths: &[std::path::PathBuf],
) -> Result<(Vec<String>, String, String)> {
    let mut uris = Vec::with_capacity(paths.len());
    let mut plain_paths = Vec::with_capacity(paths.len());

    for path in paths {
        let abs = std::fs::canonicalize(path).unwrap_or_else(|_| path.clone());
        let uri = glib::filename_to_uri(&abs, None).map_err(|e| {
            AppError::Internal(format!(
                "Failed to convert path {:?} to file URI: {}",
                abs, e
            ))
        })?;
        uris.push(uri.to_string());
        plain_paths.push(abs.to_string_lossy().to_string());
    }

    if uris.is_empty() {
        return Err(AppError::InvalidArgument(
            "No valid files to copy to clipboard".to_string(),
        ));
    }

    let gnome_copied = format!("copy\n{}", uris.join("\n"));
    let plain_text = plain_paths.join("\n");
    Ok((uris, gnome_copied, plain_text))
}

#[cfg(target_os = "linux")]
fn set_linux_clipboard_file_list(
    app: &tauri::AppHandle,
    paths: &[std::path::PathBuf],
) -> Result<()> {
    let (uris, gnome_copied, plain_text) = build_linux_clipboard_payloads(paths)?;
    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<()>>(1);

    app.run_on_main_thread(move || {
        let res = (|| -> Result<()> {
            let display = gdk::Display::default().ok_or_else(|| {
                AppError::Internal("No active GDK display found for Linux clipboard".to_string())
            })?;
            let clipboard = gtk::Clipboard::for_display(&display, &gdk::SELECTION_CLIPBOARD);
            let targets = [
                gtk::TargetEntry::new(
                    "x-special/gnome-copied-files",
                    gtk::TargetFlags::empty(),
                    1,
                ),
                gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 2),
                gtk::TargetEntry::new(
                    "application/x-kde-cutselection",
                    gtk::TargetFlags::empty(),
                    3,
                ),
                gtk::TargetEntry::new("UTF8_STRING", gtk::TargetFlags::empty(), 4),
            ];

            let ok = clipboard.set_with_data(&targets, move |_cb, selection_data, info| {
                match info {
                    1 => {
                        let atom = gdk::Atom::intern("x-special/gnome-copied-files");
                        selection_data.set(&atom, 8, gnome_copied.as_bytes());
                    }
                    2 => {
                        let refs: Vec<&str> = uris.iter().map(|s| s.as_str()).collect();
                        let _ = selection_data.set_uris(&refs);
                    }
                    3 => {
                        let atom = gdk::Atom::intern("application/x-kde-cutselection");
                        selection_data.set(&atom, 8, b"0");
                    }
                    4 => {
                        let _ = selection_data.set_text(&plain_text);
                    }
                    _ => {}
                }
            });

            if !ok {
                return Err(AppError::Internal(
                    "GTK clipboard set_with_data failed (window may have lost focus)".to_string(),
                ));
            }
            clipboard.store();
            Ok(())
        })();
        let _ = tx.send(res);
    })
    .map_err(|e| {
        AppError::Internal(format!(
            "Failed to dispatch Linux clipboard task to main thread: {}",
            e
        ))
    })?;

    rx.recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| AppError::Internal("Timed out setting Linux system clipboard".to_string()))?
}

#[cfg(target_os = "windows")]
fn set_windows_clipboard_file_list(paths: &[std::path::PathBuf]) -> Result<()> {
    use windows_sys::Win32::Foundation::{GlobalFree, HANDLE, POINT};
    use windows_sys::Win32::System::DataExchange::SetClipboardData;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GHND};
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::DROPFILES;

    let mut wide_paths: Vec<Vec<u16>> = Vec::with_capacity(paths.len());
    let header_size = std::mem::size_of::<DROPFILES>();
    let mut data_len = header_size;

    for p in paths {
        let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.clone());
        let raw_str = abs.to_string_lossy();
        let clean = strip_windows_verbatim_prefix(&raw_str);
        if clean.is_empty() {
            continue;
        }
        let wide: Vec<u16> = clean.encode_utf16().chain(std::iter::once(0)).collect();
        data_len += wide.len() * std::mem::size_of::<u16>();
        wide_paths.push(wide);
    }

    if wide_paths.is_empty() {
        return Err(AppError::InvalidArgument(
            "No valid files to copy to Windows clipboard".to_string(),
        ));
    }
    data_len += std::mem::size_of::<u16>(); // Double-null terminator

    let mut attempts = 5usize;
    let _clipboard = loop {
        match clipboard_win::Clipboard::new() {
            Ok(cb) => break cb,
            Err(err) => {
                if attempts == 0 {
                    return Err(AppError::Internal(format!(
                        "Windows clipboard is occupied (error code: {})",
                        err
                    )));
                }
                attempts -= 1;
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
    };

    clipboard_win::raw::empty().map_err(|e| {
        AppError::Internal(format!(
            "Failed to empty Windows clipboard before writing files (error code: {})",
            e
        ))
    })?;

    let dropfiles = DROPFILES {
        pFiles: header_size as u32,
        pt: POINT { x: 0, y: 0 },
        fNC: 0,
        fWide: 1,
    };

    unsafe {
        let h_global = GlobalAlloc(GHND, data_len);
        if h_global.is_null() {
            return Err(AppError::Internal(format!(
                "Failed to allocate clipboard global memory: {}",
                std::io::Error::last_os_error()
            )));
        }

        let data_ptr = GlobalLock(h_global).cast::<u8>();
        if data_ptr.is_null() {
            let err = std::io::Error::last_os_error();
            GlobalFree(h_global);
            return Err(AppError::Internal(format!(
                "Failed to lock clipboard global memory: {}",
                err
            )));
        }

        (data_ptr as *mut DROPFILES).write(dropfiles);
        let mut ptr = data_ptr.add(header_size) as *mut u16;
        for wide in wide_paths {
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            ptr = ptr.add(wide.len());
        }
        ptr.write(0);

        GlobalUnlock(h_global);

        if SetClipboardData(CF_HDROP as u32, h_global as HANDLE).is_null() {
            let err = std::io::Error::last_os_error();
            GlobalFree(h_global);
            return Err(AppError::Internal(format!(
                "SetClipboardData(CF_HDROP) failed: {}",
                err
            )));
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn set_macos_clipboard_file_list(paths: &[std::path::PathBuf]) -> Result<()> {
    let mut cb = arboard::Clipboard::new().map_err(|e| {
        AppError::Internal(format!("Failed to initialize macOS clipboard: {}", e))
    })?;
    cb.set().file_list(paths).map_err(|e| {
        AppError::Internal(format!("Failed to set macOS clipboard file list: {}", e))
    })?;
    Ok(())
}

async fn set_system_clipboard_file_list_for_app(
    app: &tauri::AppHandle,
    paths: &[std::path::PathBuf],
) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        set_linux_clipboard_file_list(app, paths)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        tokio::task::spawn_blocking(move || set_windows_clipboard_file_list(&paths_owned))
            .await
            .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        tokio::task::spawn_blocking(move || set_macos_clipboard_file_list(&paths_owned))
            .await
            .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, paths);
        Err(AppError::Internal(
            "Android 暂不支持将文件写入系统剪贴板".to_string(),
        ))
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "windows",
        target_os = "macos",
        target_os = "android"
    )))]
    {
        let _ = app;
        let paths_owned = paths.to_vec();
        tokio::task::spawn_blocking(move || {
            let mut cb = arboard::Clipboard::new().map_err(|e| {
                AppError::Internal(format!("Failed to initialize clipboard: {}", e))
            })?;
            cb.set().file_list(&paths_owned).map_err(|e| {
                AppError::Internal(format!("Failed to set clipboard file list: {}", e))
            })
        })
        .await
        .map_err(|e| AppError::Internal(format!("Clipboard task join error: {}", e)))?
    }
}

pub fn prepare_clipboard_staging_batch(base_dir: &std::path::Path) -> Result<std::path::PathBuf> {
    if !base_dir.exists() {
        std::fs::create_dir_all(base_dir).map_err(|e| {
            AppError::Internal(format!(
                "Failed to create clipboard staging directory: {}",
                e
            ))
        })?;
    }

    let mut existing_batches = Vec::new();
    if let Ok(entries) = std::fs::read_dir(base_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if p.is_dir() && name.starts_with("batch_") {
                existing_batches.push((name, p));
            } else if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    existing_batches.sort_by(|a, b| a.0.cmp(&b.0));
    const KEEP_PREVIOUS_BATCHES: usize = 2;
    let to_remove = existing_batches.len().saturating_sub(KEEP_PREVIOUS_BATCHES);
    for (_, old_path) in existing_batches.into_iter().take(to_remove) {
        let _ = std::fs::remove_dir_all(old_path);
    }

    let ts = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
    let batch_dir = base_dir.join(format!("batch_{:016}_{}", ts, suffix));
    std::fs::create_dir_all(&batch_dir).map_err(|e| {
        AppError::Internal(format!("Failed to create clipboard staging batch: {}", e))
    })?;
    Ok(batch_dir)
}

pub fn build_remote_copy_script(source_paths: &[String], target_dir: &str) -> String {
    let clean_target = target_dir.trim_end_matches('/');
    let target_dir_str = if clean_target.is_empty() { "/" } else { clean_target };
    let quoted_target = shell_quote(target_dir_str);

    let mut script = format!("DST_DIR={}; ", quoted_target);
    for src in source_paths {
        let clean_src = src.trim_end_matches('/');
        if clean_src.is_empty() {
            continue;
        }
        let quoted_src = shell_quote(clean_src);
        script.push_str(&format!(
            concat!(
                "SRC={src}; ",
                "BASE=$(basename -- \"$SRC\"); ",
                "DEST=\"$DST_DIR/$BASE\"; ",
                "if [ -e \"$DEST\" ] || [ -L \"$DEST\" ]; then ",
                "STEM=\"$BASE\"; EXT=\"\"; ",
                "if [ ! -d \"$SRC\" ]; then case \"$BASE\" in ?*.*) STEM=\"${{BASE%.*}}\"; EXT=\".${{BASE##*.}}\";; esac; fi; ",
                "DEST=\"$DST_DIR/${{STEM}}_copy${{EXT}}\"; ",
                "if [ -e \"$DEST\" ] || [ -L \"$DEST\" ]; then ",
                "IDX=2; ",
                "while [ -e \"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\" ] || [ -L \"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\" ]; do IDX=$((IDX + 1)); done; ",
                "DEST=\"$DST_DIR/${{STEM}}_copy${{IDX}}${{EXT}}\"; ",
                "fi; ",
                "fi; ",
                "cp -r -- \"$SRC\" \"$DEST\" || {{ echo \"__REMORA_COPY_ERR__\"; exit 1; }}; "
            ),
            src = quoted_src
        ));
    }
    script
}

#[cfg(not(target_os = "android"))]
async fn copy_file_sftp_to_local(
    sftp: &Arc<russh_sftp::client::SftpSession>,
    remote_path: &str,
    local_path: &std::path::Path,
) -> Result<()> {
    use tokio::io::AsyncReadExt;

    if let Some(parent) = local_path.parent() {
        if !parent.exists() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| {
                AppError::Internal(format!("Failed to create local directory: {}", e))
            })?;
        }
    }

    let mut remote_file = sftp
        .open_with_flags(remote_path, russh_sftp::protocol::OpenFlags::READ)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e)))?;

    let mut local_file = tokio::fs::File::create(local_path).await.map_err(|e| {
        AppError::Internal(format!("Failed to create local file {:?}: {}", local_path, e))
    })?;

    let mut buffer = vec![0u8; 128 * 1024];
    let mut chunk_count = 0usize;

    loop {
        let n = remote_file.read(&mut buffer).await.map_err(|e| {
            AppError::Sftp(format!("Failed to read remote file: {}", e))
        })?;
        if n == 0 {
            break;
        }
        tokio::io::AsyncWriteExt::write_all(&mut local_file, &buffer[..n])
            .await
            .map_err(|e| AppError::Internal(format!("Failed to write local file: {}", e)))?;

        chunk_count += 1;
        if chunk_count.is_multiple_of(4) {
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
    }

    tokio::io::AsyncWriteExt::flush(&mut local_file)
        .await
        .map_err(|e| AppError::Internal(format!("Failed to flush local file: {}", e)))?;

    Ok(())
}

#[cfg(not(target_os = "android"))]
fn copy_dir_recursive_sftp<'a>(
    sftp: &'a Arc<russh_sftp::client::SftpSession>,
    remote_dir: &'a str,
    local_dir: &'a std::path::Path,
    depth: usize,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > 20 {
            return Ok(());
        }
        if !local_dir.exists() {
            tokio::fs::create_dir_all(local_dir).await.map_err(|e| {
                AppError::Internal(format!("Failed to create local directory: {}", e))
            })?;
        }

        let dir_res = sftp.read_dir(remote_dir).await.map_err(|e| {
            AppError::Sftp(format!("Failed to read remote directory {}: {}", remote_dir, e))
        })?;
        let mut entries = Vec::new();
        for entry in dir_res {
            let name = entry.file_name();
            if name != "." && name != ".." {
                entries.push((name, entry.metadata().is_dir()));
            }
        }

        for (name, is_dir) in entries {
            let safe_name = sanitize_remote_entry_name(&name)?;
            let remote_child = format!("{}/{}", remote_dir.trim_end_matches('/'), safe_name);
            let local_child = local_dir.join(safe_name);
            if is_dir {
                copy_dir_recursive_sftp(sftp, &remote_child, &local_child, depth + 1).await?;
            } else {
                copy_file_sftp_to_local(sftp, &remote_child, &local_child).await?;
            }
        }

        Ok(())
    })
}

#[tauri::command]
pub async fn copy_remote_files_to_clipboard(
    server_id: String,
    paths: Vec<String>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<String>> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    if paths.is_empty() {
        return Ok(Vec::new());
    }

    #[cfg(target_os = "android")]
    {
        let _ = set_system_clipboard_file_list_for_app;
        Err(AppError::Internal(
            "Android 暂不支持将远程文件复制到系统剪贴板".to_string(),
        ))
    }

    #[cfg(not(target_os = "android"))]
    {
        let download_root = TransferManager::get_default_download_dir();
        let legacy_hidden = download_root.join(".clipboard_staging");
        if legacy_hidden.exists() {
            let _ = tokio::fs::remove_dir_all(&legacy_hidden).await;
        }

        let staging_base = download_root.join("clipboard_staging");
        let staging_dir = tokio::task::spawn_blocking(move || {
            prepare_clipboard_staging_batch(&staging_base)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Staging directory task error: {}", e)))??;

        let mut staged_paths = Vec::new();

        // Use transfer SFTP session to ensure no interference with UI tree browsing
        let transfer_session = match state.transfer.get_transfer_sftp_session(&server_id).await {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(
                    "Failed to get transfer session, falling back to main SFTP session: {}",
                    e
                );
                state.sftp.get_or_create_session(&server_id).await?
            }
        };

        for remote_path in &paths {
            let raw_name = std::path::Path::new(remote_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file");
            let name = sanitize_remote_entry_name(raw_name)?;
            let local_dest = staging_dir.join(name);

            let is_dir = match transfer_session.metadata(remote_path).await {
                Ok(meta) => meta.is_dir(),
                Err(e) => {
                    tracing::warn!("Failed to stat remote path {}: {}", remote_path, e);
                    false
                }
            };

            if is_dir {
                copy_dir_recursive_sftp(&transfer_session, remote_path, &local_dest, 0).await?;
            } else {
                copy_file_sftp_to_local(&transfer_session, remote_path, &local_dest).await?;
            }

            staged_paths.push(local_dest);
        }

        set_system_clipboard_file_list_for_app(&app, &staged_paths).await?;

        Ok(staged_paths
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect())
    }
}

#[tauri::command]
pub async fn remote_copy_items(
    server_id: String,
    source_paths: Vec<String>,
    target_dir: String,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<()> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    if source_paths.is_empty() {
        return Ok(());
    }

    let script = build_remote_copy_script(&source_paths, &target_dir);
    let output = state.connection.exec_command(&server_id, &script).await?;
    if output.contains("__REMORA_COPY_ERR__") {
        return Err(AppError::Sftp(format!(
            "Failed to copy remote items to {}: {}",
            target_dir,
            output.replace("__REMORA_COPY_ERR__", "").trim()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_rgba_to_png_base64() {
        use base64::Engine;

        let rgba = vec![
            255, 0, 0, 255,
            0, 255, 0, 255,
            0, 0, 255, 255,
            255, 255, 255, 255,
        ];
        let res = encode_rgba_to_png_base64(2, 2, &rgba).expect("encode failed");
        assert!(!res.is_empty());

        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&res)
            .expect("decode failed");
        assert_eq!(&decoded[0..8], b"\x89PNG\r\n\x1a\n");

        // Zero-dimension / oversized image must be rejected
        assert!(encode_rgba_to_png_base64(0, 0, &[]).is_err());
        assert!(encode_rgba_to_png_base64(8192, 8192, &rgba).is_err());
    }

    #[test]
    fn test_strip_windows_verbatim_prefix() {
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\C:\Users\demo\a.txt"), r"C:\Users\demo\a.txt");
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\UNC\server\share\a.txt"), r"\\server\share\a.txt");
        assert_eq!(strip_windows_verbatim_prefix(r"D:\work\test"), r"D:\work\test");
    }

    #[test]
    fn test_prepare_clipboard_staging_batch_prunes_old_batches() {
        let root = std::env::temp_dir().join(format!("remora_stage_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("batch_0000000000000001_aaaaaa")).unwrap();
        std::fs::create_dir_all(root.join("batch_0000000000000002_bbbbbb")).unwrap();
        std::fs::create_dir_all(root.join("batch_0000000000000003_cccccc")).unwrap();

        let new_batch = prepare_clipboard_staging_batch(&root).expect("batch creation failed");
        assert!(new_batch.exists());
        assert!(!root.join("batch_0000000000000001_aaaaaa").exists());
        assert!(root.join("batch_0000000000000002_bbbbbb").exists());
        assert!(root.join("batch_0000000000000003_cccccc").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_build_remote_copy_script_escapes_and_handles_collisions() {
        let script = build_remote_copy_script(
            &["/home/user/it's file.txt".to_string()],
            "/home/user",
        );
        assert!(script.contains("DST_DIR='/home/user';"));
        assert!(script.contains("SRC='/home/user/it'\\''s file.txt';"));
        assert!(script.contains("_copy"));
        assert!(script.contains("__REMORA_COPY_ERR__"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn test_build_linux_clipboard_payloads() {
        let temp_dir = std::env::temp_dir();
        let test_file = temp_dir.join("remora test clip.txt");
        std::fs::write(&test_file, "hello clipboard").unwrap();

        let (uris, gnome_copied, plain_text) =
            build_linux_clipboard_payloads(std::slice::from_ref(&test_file))
                .expect("payload build failed");

        assert_eq!(uris.len(), 1);
        assert!(uris[0].starts_with("file:///"));
        assert!(uris[0].contains("remora%20test%20clip.txt"));
        assert!(gnome_copied.starts_with("copy\nfile:///"));
        assert!(plain_text.ends_with("remora test clip.txt"));

        let _ = std::fs::remove_file(&test_file);
    }
}
