# TASK-087: 多实例 SSH 连接池防互踢修复、全量审计加固及 PR 工作流与目标分支持久化优化

## 1. 任务背景与目标

1. **根治多开窗口/实例导致旧实例连接关闭的缺陷**：
   - 在 `ConnectionManager` 中为每个 `server_id` 引入轻量级 SSH 连接池（主句柄 + 溢出句柄），当单个 SSH 连接达到服务端 `MaxSessions`（`ChannelOpenFailure`）时自动开辟新溢出连接，严禁销毁现有健康句柄或执行 `force_reconnect` 踢掉已有终端与 SFTP。
   - 仅在传输真正断开/超时时精准移除失效句柄；调整 `terminal_open`、`exec_git_command_with_reconnect` 与 `sftp.rs`/`SftpService` 的重试与会话清理逻辑，避免文件协议错误或单次通道满载连带断开其他窗口连接。
2. **PR 工作流审计修复与目标分支持久化**：
   - 支持持久化记住当前分支往目标分支提 PR 的选择（`serverId::repoPath::currentBranch -> targetBaseBranch`），下次在同分支打开 PR 弹窗自动沿用上次目标分支，并在远端分支已删除时优雅回退默认分支。
   - 修复 `parse_pr_preview_output` 静态 `===...===` 分隔符在 Diff 包含同形文本时被劫持的缺陷；修复 `open_pr` 跨 Base 分支错匹配；优化 `gh_create_or_update_pr` 通过 PR URL 精确查询结果与 UTF-8 截断安全。
   - 优化 `CreatePrModal` 人机体验：新增可折叠变更文件统计（`diff_stat`）预览、默认分支/同分支明确引导、弹窗内直接切换 `gh` 账号及记忆目标分支徽标；顺带将 `ai_http_client` 超时放宽至 60s。

---

## 2. 计划修改范围

- **文档**: `docs/AI/TASK_INDEX.md`, `docs/AI/SESSION_STATE.md`, `docs/AI/tasks/TASK-087.md`
- **Rust 后端**:
  - `src-tauri/src/connection/client_handler.rs`, `src-tauri/src/connection/manager.rs`, `src-tauri/src/connection/tests.rs`
  - `src-tauri/src/commands/terminal.rs`, `src-tauri/src/commands/git.rs`, `src-tauri/src/commands/ssh.rs`
  - `src-tauri/src/commands/sftp.rs`, `src-tauri/src/sftp/service.rs`
  - `src-tauri/src/commands/git_pr.rs`, `src-tauri/src/lib.rs`
- **前端**:
  - `src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`, `src/stores/__tests__/stores.test.ts`
  - `src/components/Sidebar/Git/CreatePrModal.tsx`

---

## 3. 验收标准

1. 多开窗口/实例在同一服务器打开多个终端和工作区超出单个 SSH `MaxSessions` 时，自动通过溢出 SSH 连接承载新通道，旧实例的连接、终端与 SFTP 不被关闭。
2. SFTP 普通文件错误（如文件不存在、权限不足）不再误关闭其他窗口共享的 `SftpSession`。
3. `CreatePrModal` 可持久化记住当前分支选择的目标 Base 分支，下次打开自动恢复；若记忆分支已被删除则优雅回退默认分支。
4. `git_get_pr_preview` 不再受 Diff 内容中的 `===...===` 文本干扰，`open_pr` 仅匹配当前选中目标分支，弹窗展示变更文件清单并支持切换 `gh` 账号。
5. `cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过。
