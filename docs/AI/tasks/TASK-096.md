# TASK-096: TMUX 会话管理器支持一键清除全部会话

## 1. 任务背景与目标

此前在 `TmuxManagerModal` 的「服务器活跃会话」列表中，仅支持逐个点击删除按钮终止单个 TMUX 会话。当服务器上存在较多历史/临时会话时，逐一清理操作繁琐。

本次任务落地完整闭环：
1. **后端一键清除命令 (`src-tauri/src/commands/terminal.rs`, `src-tauri/src/lib.rs`)**：新增 `build_tmux_kill_all_cmd()`（返回幂等命令 `tmux kill-server 2>/dev/null || true`）及 Tauri 命令 `tmux_kill_all_sessions`，确保与 `tmux_list_sessions` / `tmux_new_session` 操作同一默认 tmux server，安全兼容任意特殊字符会话名，并在 `lib.rs` 完成注册。
2. **前端 Bridge 与 Store 同步清理 (`src/utils/tauriBridge.ts`, `src/stores/terminalStore.ts`)**：新增 `killAllTmuxSessions(serverId)` 封装；新增 `closeAllTmuxTerminals(serverId)` 方法，仅清理目标服务器下的 TMUX 终端标签页（保留普通终端与其他服务器终端），同步关闭对应后端 PTY，并正确维护 `activeSessionId` 与 `splitSessionId`。
3. **UI 按钮与防误触确认 (`src/components/Terminal/TmuxManagerModal.tsx`)**：在「服务器活跃会话 (N)」标题栏右侧新增 `全部清除` 按钮（仅在已安装 TMUX 且存在会话时展示）；点击后展示内联二次确认（`确认清除全部 N 个?` + 取消），与单会话删除确认互斥，执行期间禁用冲突操作并自动刷新列表。
4. **单元测试补充**：补充 Rust `tmux_kill_all_cmd_is_idempotent` 单测与前端 `terminalStore.closeAllTmuxTerminals` 单测。

---

## 2. 修改与创建文件

- **创建文件**:
  - `docs/AI/tasks/TASK-096.md`
- **修改文件**:
  - `src-tauri/src/commands/terminal.rs`
  - `src-tauri/src/lib.rs`
  - `src/utils/tauriBridge.ts`
  - `src/stores/terminalStore.ts`
  - `src/components/Terminal/TmuxManagerModal.tsx`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（92 个单元测试 + 1 个 E2E 集成测试全部通过）。
- `pnpm test`: 通过（5 个测试文件，49 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`vite build` 生产构建成功，退出码 0）。
