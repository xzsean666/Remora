# 当前会话状态 (SESSION_STATE.md)

本文档用于跨 Session 恢复工程上下文与进度。每次会话结束前必须更新此文件。

---

## 1. 当前目标与任务
- **当前 Goal**: 在服务器 TMUX 会话管理器中提供一键清除全部会话能力
- **当前 Task**: **TASK-096 — TMUX 会话管理器支持一键清除全部会话** [DONE]
- **当前状态**: DONE（`cargo test`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过）

---

## 2. 本次会话完成内容

1. **后端一键清除 TMUX 会话命令 (`src-tauri/src/commands/terminal.rs`, `src-tauri/src/lib.rs`)**:
   - 新增 `build_tmux_kill_all_cmd()`（返回幂等命令 `tmux kill-server 2>/dev/null || true`）及 `tmux_kill_all_sessions` Tauri 命令并在 `lib.rs` 注册。
   - 补充 Rust 单元测试 `tmux_kill_all_cmd_is_idempotent`。
2. **前端桥接与终端状态清理 (`src/utils/tauriBridge.ts`, `src/stores/terminalStore.ts`)**:
   - 在 `tauriBridge.ts` 新增 `killAllTmuxSessions(serverId)` 封装。
   - 在 `terminalStore.ts` 新增 `closeAllTmuxTerminals(serverId)`，仅关闭目标服务器的 TMUX 终端标签页与对应后端 PTY（保留普通终端和其他服务器终端），并更新 `activeSessionId` 与 `splitSessionId`。
3. **TMUX 管理器 UI 与二次确认 (`src/components/Terminal/TmuxManagerModal.tsx`)**:
   - 在「服务器活跃会话 (N)」标题栏右侧新增 `全部清除` 按钮（仅在已安装 TMUX 且 `sessions.length > 0` 时展示）。
   - 点击后切换为内联二次确认（`确认清除全部 N 个?` + 取消），与单会话删除确认互斥；执行期间禁用冲突操作并在完成后刷新会话列表。
4. **前端单元测试 (`src/stores/__tests__/stores.test.ts`)**:
   - 新增 `terminalStore.closeAllTmuxTerminals` 测试用例，验证跨服务器隔离、普通终端保留、`terminal_close` 调用以及 `activeSessionId` / `splitSessionId` 清理。

---

## 3. 修改与创建的文件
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

## 4. 已运行的验证命令及结果
- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（92 个单元测试 + 1 个 E2E 集成测试全部通过）。
- `pnpm test`: 通过（5 个测试文件，49 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`vite build` 生产构建成功，退出码 0）。
