# TASK-083: 跨平台系统剪贴板文件复制修复与复制成功反馈优化 (Cross-Platform OS Clipboard File Copy Fix & Toast Feedback)

## 1. 任务背景与目标

针对在 Ubuntu（及 Windows/macOS）上从 Project Explorer 复制远端文件后“只能粘贴到远程目录、无法粘贴到宿主机本地文件管理器/桌面”以及缺乏清晰多态复制提示的问题，在不引入复杂虚拟文件流协议的前提下，完善并修复基于“SFTP 本地暂存 + 原生系统剪贴板写入”的跨平台实现。

---

## 2. 根因分析

1. **错误被静默吞掉**：`set_system_clipboard_file_list` 捕获 `arboard` 初始化或写入失败后直接返回 `Ok(())`，导致前端误报成功 Toast。
2. **Linux (Ubuntu X11 / Wayland) 适配缺陷**：原实现创建局部 `arboard::Clipboard` 后立即销毁，X11 下窗口销毁导致剪贴板内容丢失；且仅写 `text/uri-list`，未同时提供 GNOME Files / Nautilus / Nemo / Thunar 使用的 `x-special/gnome-copied-files`，也未适配原生 Wayland。
3. **Windows `arboard 3.6.1` 缺陷**：`Set::file_list` 打开剪贴板写入 `CF_HDROP` 前未调用 `EmptyClipboard()`，导致无法清空旧内容并正常接管所有权。
4. **协同与边界问题**：
   - 固定清空 `.clipboard_staging` 容易踩踏并发粘贴且使用隐藏目录；
   - 复制远端文件后 `fileTreeStore.clipboard` 长期驻留，会抢占后续用户在本地电脑新复制的图片或文件粘贴；
   - 同目录粘贴远端文件时 `cp -r` 直接冲突报错；
   - 全局剪贴板 Toast 无论成功/进行中/错误都使用同一种绿色样式，缺乏明确成功与失败反馈。

---

## 3. 核心改造内容

1. **Rust 后端跨平台原生剪贴板实现 (`src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`)**
   - **Linux (`cfg(target_os = "linux")`)**：复用已有 `gtk` / `gdk` / `glib`（0.18）通过 `app.run_on_main_thread` 调用 `gtk::Clipboard::set_with_data` 与 `clipboard.store()`，同时提供 `x-special/gnome-copied-files`（`copy\nfile:///...`）、`text/uri-list`、`application/x-kde-cutselection` 与 `UTF8_STRING`，由 GTK 主循环持久持有选区，兼容 Ubuntu GNOME Wayland 与 X11。
   - **Windows (`cfg(target_os = "windows")`)**：复用 `Cargo.lock` 已有 `clipboard-win` 与 `windows-sys`，在单次打开剪贴板锁内先调用 `clipboard_win::raw::empty()` (`EmptyClipboard`)，再清理 `\\?\` 前缀并写入 UTF-16 `DROPFILES` (`CF_HDROP`)。
   - **macOS / Android**：macOS 保留 `arboard` `file_list` 并透传错误；Android 返回明确不支持本地粘贴提示（不影响远程内部复制）。
   - **暂存与远端同目录粘贴**：改用 `clipboard_staging/batch_<ts>_<id>` 并保留最近 3 批；`build_remote_copy_script` 在目标重名时自动生成 `_copy` / `_copy2` 副本并校验执行失败。

2. **前端反馈与双向粘贴协同 (`src/utils/clipboard.ts`, `src/App.tsx`, `src/stores/fileTreeStore.ts`, `src/components/Sidebar/ProjectExplorer/ProjectExplorer.tsx`)**
   - 为 `showClipboardToast` / `subscribeClipboardToast` 增加 `variant`（`success` / `info` / `warning` / `error`）支持并在 `App.tsx` 呈现对应图标与配色，提供直观的“准备中 -> 已复制成功 ✓ / 失败告警”提示。
   - `TreeClipboard` 记录 `stagedPaths`；粘贴前优先检查本地截图或与 `stagedPaths` 不同的外部复制文件，自动让位给用户最新复制到系统的内容。

---

## 4. 验收标准

- [x] Linux 剪贴板写入通过 GTK 主循环持久提供 `x-special/gnome-copied-files` 与 `text/uri-list`；
- [x] Windows `CF_HDROP` 写入前原子执行 `EmptyClipboard()` 并规范化路径；
- [x] 系统剪贴板写入失败真实透传给前端并以警告/错误 Toast 提示，不再假成功；
- [x] 复制准备中、复制成功（绿色对勾提示）、粘贴失败均有清晰视觉区分；
- [x] `cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm tsc --noEmit`、`pnpm build` 全部通过。
