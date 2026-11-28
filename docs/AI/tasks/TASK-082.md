# TASK-082: 全面审计落地安全加固、并发性能治理与前端分片及缺陷修复 (Full Audit Remediation: Security Hardening, Backend Concurrency/Performance, & Frontend Bundle Splitting/Bug Fixes)

## Objective
针对全仓安全、并发性能与功能边界审计发现的 P0/P1/P2 问题，在不做过度设计的前提下完成系统性安全加固、后端并发与 SFTP/传输稳定性优化、前端按需分包与多窗口/多服务器状态隔离及核心 UI 缺陷修复。

## Scope
1. **P0 安全加固 (Security)**:
   - SSH 主机指纹验证（`HostKeyPolicy` / `HostKeyModal`），支持首次连接 TOFU 确认与公钥变更告警拦截；
   - `.credentials.dat` 回退存储升级为 AES-256-GCM + `.keystore.key`（POSIX `0o600` 权限，支持旧明文自动迁移，桌面系统 OS Keyring 成功时自动移除回退副本）；
   - 将 SQLite `ssh_keys`（私钥与密码短语）及 AI Commit API Key 迁入 `KeyringService` 安全存储并脱敏返回值；
   - 统一使用 `shell_quote` / `shell_quote_path` 单引号转义、`validate_git_ref` 参数校验、`git grep -e` 防护及 `sanitize_remote_entry_name` 防路径穿越；
   - `MarkdownViewer` 引入 `DOMPurify` + `sanitizeHref` + Mermaid `securityLevel: "strict"`；`tauri.conf.json` 配置严格 CSP；`vite.config.ts` 与 `.github/workflows/release.yml` 停止向生产包注入 `AI_API_KEY` / `OPEN_ROUTER_API_KEY`；移除 `lib.rs` 硬编码个人 GitHub 用户名兜底；将 `tauriBridge.ts` Web 模拟层限定于 `import.meta.env.DEV`。
2. **P1 后端并发与性能/正确性 (Backend Concurrency & Performance)**:
   - `ConnectionManager::open_channel` 改用 `Arc<Handle<ClientHandler>>` 无锁跨越 15s 超时窗口；按服务器序列化 `connect_with_policy` 并在替换成功前保留健康连接；`reconnect` 去重并在 `AppError::Security` 时立即中止重连；
   - `SftpService::do_read_dir` 跟随目录符号链接识别类型；`do_read_file` 增加 20MB 读取上限与 `lossy_encoding` 非 UTF-8 安全降级；`remove_remote_dir_recursive` 不跟随符号链接目录且向上传播删除错误；新增 `sftp_canonicalize`；
   - `TransferManager::upload_file_stream` 增加 100ms 进度节流、上限 200 条历史清理（`prune_finished_if_needed`）及 `transfer_clear_completed` 命令；
   - `git_get_status` 启用 `-c core.quotepath=false`；`git_push` / `git_sync` 条件补充 `-u origin HEAD`；数据库 `Mutex` 与 Keyring `RwLock` 恢复 poisoned 状态并暴露 `get_startup_warning`。
3. **P1/P2 前端分包、状态隔离与缺陷修复 (Frontend Splitting & Fixes)**:
   - `EditorArea` 使用 `React.lazy` + `<Suspense>` 懒加载 `MarkdownViewer`、`PdfViewer`、`CsvViewer`、`ParquetViewer`、`DataTableViewer`、`ImageViewer`、`CodeEditor`；
   - `editorStore` 与 `editorCache`、`MarkdownViewer` 滚动缓存改为 `${serverId}::${path}` 隔离并设为有界 LRU（30 条）；
   - 修复 `PdfViewer` 卸载与取消清理逻辑（`loadingTask.destroy()` + `cleanup()`）并移除外部 `unpkg.com` `cMapUrl`；修复 `ParquetViewer` `handleLoadMore` 过期闭包与 `Load All` 25MB 保护；`DataTableViewer` 与 `GitPanel` 统一使用 `copyTextToClipboard`；
   - `terminalStore` 改为逐窗清理自身 `backendSessionId` 并在 `resetForProject` 中 `await`；`fileTreeStore` 修复根目录 `/` 折叠及多选删除真实 `isDir` 解析；`SearchPanel` 增加 UTF-16 偏移高亮兜底；`OpenFolderModal` / `ProjectExplorer` 通过 `sftpCanonicalize` 解析 `~`；`FileTreeNode` 与 `gitStore` 实现 O(1)/深度受限 Git 状态查询；`ProjectExplorer` 超过 180 行可见节点自动启用窗口虚拟列表；`App.tsx` 动态获取版本号并挂载 `HostKeyModal` 与启动存储告警条。

## Status
DONE

## Verification Results
- `cargo test --manifest-path src-tauri/Cargo.toml`: 53 项单元测试 + 1 项集成测试（`tests/e2e_integration.rs`）全部通过，0 失败。
- `pnpm tsc --noEmit`: 静态类型检查通过，0 错误（退出码 0）。
- `pnpm build`: Vite 生产构建成功，重型编辑器查看器均已拆分为独立按需 chunk。
- 生产产物秘密扫描：使用脚本检查 `dist/` 所有产物未包含 `.env` 中的 `AI_API_KEY`（`leaked=False`）。
