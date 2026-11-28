# 当前会话状态 (SESSION_STATE.md)

本文档用于跨 Session 恢复工程上下文与进度。每次会话结束前必须更新此文件。

---

## 1. 当前目标与任务
- **当前 Goal**: 全面代码审计问题的安全加固、并发性能优化与跨平台剪贴板修复
- **当前 Task**:
  - TASK-083: 跨平台系统剪贴板文件复制修复与复制成功反馈优化 (Cross-Platform OS Clipboard File Copy Fix & Toast Feedback) [DONE]
  - TASK-082: 全面审计落地安全加固、并发性能治理与前端分片及缺陷修复 (Full Audit Remediation: Security Hardening, Backend Concurrency/Performance, & Frontend Bundle Splitting/Bug Fixes) [DONE]
- **当前状态**: DONE (TASK-082 与 TASK-083 全部验收标准满足，Rust 测试、TypeScript 检查与 Vite 生产构建通过)

---

## 2. 本次会话完成内容

1. **P0 安全加固**:
   - SSH 主机指纹验证（`HostKeyPolicy`, `verify_host_key`, `HostKeyModal`, `connectServerWithTofu`），支持 Strict/TOFU 首次信任落库以及公钥突变告警拦截。
   - `.credentials.dat` 回退存储改造为 AES-256-GCM 加密（`.keystore.key` 使用 UNIX `0o600` 权限，支持旧明文文件自动迁移重加密，OS Keyring 成功时不保留磁盘回退副本）；SQLite `ssh_keys` 秘钥字段与 AI API Key 均迁入 `KeyringService`。
   - 新增 `src-tauri/src/core/shell.rs` 与 `src/utils/shell.ts`，全面替代双引号拼接黑名单，覆盖终端启动命令、tmux、`remote_copy_items`、搜索脚本文本、Git 操作与 `gh_switch_account`；补充 `validate_git_ref`、`git grep -e` 与 `sanitize_remote_entry_name`；移除 `lib.rs` 硬编码个人 GitHub 用户名。
   - `MarkdownViewer.tsx` 集成 `DOMPurify`、`sanitizeHref` 与 Mermaid `securityLevel: "strict"`；`src-tauri/tauri.conf.json` 配置严格 CSP；`vite.config.ts` 与 `.github/workflows/release.yml` 停止向生产构建注入 `AI_API_KEY`/`OPEN_ROUTER_API_KEY`；`tauriBridge.ts` 将浏览器 Mock Polyfill 限定于 `import.meta.env.DEV`。

2. **P1 后端并发与 I/O 治理**:
   - `ConnectionManager` 实现 `open_channel` 持克隆 `Arc<Handle<_>>` 无锁超时等待、`connect_locks` 串行建连、`reconnecting` 并发去重及 `AppError::Security` 快速中止。
   - `SftpService` 支持目录符号链接 `metadata` 跟随判定、20MB 读取上限、UTF-8 lossy 降级（`lossy_encoding`）、非符号链接安全递归删除与 `sftp_canonicalize`。
   - `TransferManager` 增加 `upload_file_stream` 100ms 进度节流、200 条历史裁剪与 `transfer_clear_completed`；修复 `git_get_status` `-c core.quotepath=false` 与 `git_push`/`git_sync` 条件 `-u origin HEAD`；为数据库/密钥存储加 poisoned 锁恢复和启动存储警告查询（`get_startup_warning`）。

3. **P1/P2 前端分包与 UI 修复**:
   - `EditorArea.tsx` 使用 `React.lazy` + `<Suspense>` 懒加载各重型查看器；`editorStore.ts`、`editorCache.ts`、`MarkdownViewer.tsx` 改为 `(serverId, path)` 键隔离与 30 条 LRU 上限；`CodeEditor.tsx` 展示 `lossyEncoding` 只读警告。
   - `PdfViewer.tsx` 移除外链 `unpkg.com` `cMapUrl` 并修正卸载清理；`ParquetViewer.tsx` 修复 `handleLoadMore` 过期闭包与 25MB `Load All` 保护；`DataTableViewer.tsx` 与 `GitPanel.tsx` 改用 `copyTextToClipboard`。
   - 修复 `terminalStore.ts` 多窗口误关全部后端终端、`fileTreeStore.ts` 根目录 `/` 折叠与多选删除真实 `isDir`、 `SearchPanel.tsx` UTF-16 偏移高亮兜底、`OpenFolderModal.tsx` 与 `ProjectExplorer.tsx` `~` 远端真实解析、`FileTreeNode.tsx` + `gitStore.ts` O(1) Git 状态 lookup、`ProjectExplorer.tsx` 超过 180 行自动启用窗口虚拟列表，并在 `App.tsx` 动态读取应用版本及挂载 `HostKeyModal` 与存储警告横幅。

4. **TASK-083 跨平台文件剪贴板与复制成功提示优化**:
   - Linux (`cfg(target_os = "linux")`): `src-tauri/Cargo.toml` 声明复用 `gtk`/`gdk`/`glib` (`0.18`)，在 `src-tauri/src/lib.rs` 中通过 `app.run_on_main_thread` 调用 `gtk::Clipboard::set_with_data` 与 `store()` 持久提供 `x-special/gnome-copied-files`、`text/uri-list`、`application/x-kde-cutselection` 与 `UTF8_STRING`，兼容 Ubuntu GNOME Wayland 与 X11；
   - Windows (`cfg(target_os = "windows")`): 复用 `clipboard-win` + `windows-sys`，在单次打开剪贴板锁内先调用 `clipboard_win::raw::empty()` (`EmptyClipboard`) 再写入清理 `\\?\` 前缀后的 UTF-16 `DROPFILES` (`CF_HDROP`)；macOS 透传 `arboard` 错误；Android 明确报错不假成功；
   - 暂存目录升级为 `clipboard_staging/batch_<ts>_<id>`（保留最近 3 批）；`remote_copy_items` 同目录粘贴自动生成 `_copy` 副本；
   - 前端 `clipboard.ts` / `App.tsx` 支持 `success`/`info`/`warning`/`error` 多态 Toast 提示，复制完成展示绿色对勾提示；`fileTreeStore.ts` 记录 `stagedPaths` 并在 `ProjectExplorer.tsx` 检测外部新复制的截图/文件时自动让位。

---

## 3. 修改与创建的文件
- **新建文件**:
  - `src-tauri/src/core/shell.rs`
  - `src/utils/shell.ts`
  - `src/utils/sshConnect.ts`
  - `src/stores/hostKeyStore.ts`
  - `src/components/Sidebar/ServerManager/HostKeyModal.tsx`
  - `docs/AI/tasks/TASK-082.md`
  - `docs/AI/tasks/TASK-083.md`
- **主要修改文件**:
  - Rust: `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/src/{lib.rs,core/mod.rs,core/types.rs,security/keyring.rs,storage/db.rs,storage/tests.rs,connection/mod.rs,connection/client_handler.rs,connection/manager.rs,connection/tests.rs,sftp/service.rs,transfer/manager.rs,transfer/tests.rs,terminal/session.rs,terminal/tests.rs,search/mod.rs}`, `src-tauri/tests/e2e_integration.rs`
  - Frontend & Build: `package.json`, `pnpm-lock.yaml`, `vite.config.ts`, `.github/workflows/release.yml`, `src/App.tsx`, `src/services/aiCommitService.ts`, `src/utils/{clipboard.ts,tauriBridge.ts,editorCache.ts}`, `src/stores/{editorStore.ts,fileTreeStore.ts,gitStore.ts,terminalStore.ts,transferStore.ts}`, `src/components/Editor/{CodeEditor.tsx,DataTableViewer.tsx,EditorArea.tsx,EditorTabBar.tsx,ImageViewer.tsx,MarkdownViewer.tsx,ParquetViewer.tsx,PdfViewer.tsx}`, `src/components/Sidebar/{Git/AiConfigModal.tsx,Git/GitPanel.tsx,ProjectExplorer/FileTreeNode.tsx,ProjectExplorer/OpenFolderModal.tsx,ProjectExplorer/ProjectExplorer.tsx,Search/SearchPanel.tsx,ServerManager/KeyManagerModal.tsx,ServerManager/ServerManager.tsx}`
  - Docs: `docs/AI/TASK_INDEX.md`, `docs/AI/SESSION_STATE.md`

---

## 4. 已运行的验证命令及结果
- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（56 项单元测试 + 1 项集成测试全通，0 失败）。
- `pnpm tsc --noEmit`: 通过（退出码 0，0 类型错误）。
- `pnpm build`: 通过（Vite 生产构建成功并按查看器拆包）。
- `dist/` 密钥泄露检查脚本：通过（`checked_env_keys=['AI_API_KEY'] leaked=False`）。
