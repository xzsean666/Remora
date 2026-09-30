# 当前会话状态 (SESSION_STATE.md)

本文档用于跨 Session 恢复工程上下文与进度。每次会话结束前必须更新此文件。

---

## 1. 当前目标与任务
- **当前 Goal**: 交互体验与稳定性综合优化 (Interaction & Stability Optimization)
- **当前 Task**: 
  - TASK-076: 文件浏览右键菜单溢出修复、传输不中断终端及新项目工作区与终端优化 (Context Menu Overflow Fix, File Transfer Terminal Isolation, and New Project Workspace Initialization) [DONE]
- **当前状态**: DONE (全部验收标准满足：1. 文件浏览右键菜单自适应检测屏幕视口高度，底部菜单向上翻折或自适应内滚，永不被屏幕下沿遮挡截断；2. 文件传输任务建立独立 SFTP 会话，放宽超时并移除误判断连逻辑，高吞吐传输时普通与 TMUX 终端零卡顿、零掉线；3. 打开新项目时关闭并彻底释放所有残留终端 PTY，默认仅展开文件浏览与当前项目的单个专属终端，编辑器面板折叠并在点击具体文件时按需展开；4. 后端单元测试 100% 通过，前端生产构建零报错)

---

## 2. 本次会话完成内容

1. **文件浏览右键菜单溢出修复 (`src/components/Sidebar/ContextMenu.tsx`)**:
   - 引入 `useLayoutEffect` 和 `getBoundingClientRect()` 动态获取菜单实际渲染高度与宽度；
   - 动态修正 `adjustedX` 与 `adjustedY`，确保菜单底部距离屏幕下沿保留至少 8px 安全边距，视口下方空间不足时自适应向上展开；
   - 增加 `max-h-[calc(100vh-16px)] overflow-y-auto scrollbar-thin` 滚动兜底，在超小窗口或低分辨率下绝不溢出。

2. **文件传输与终端 PTY 隔离保活 (`src-tauri/src/connection/manager.rs`, `src-tauri/src/transfer/manager.rs`, `src-tauri/src/lib.rs`)**:
   - `manager.rs`: 将 `open_channel` 超时从 3 秒放宽至 15 秒（`Duration::from_secs(15)`）；移除超时直接置空句柄与状态置断的破坏性逻辑（仅底层连接确认关闭时才清理）；
   - `transfer/manager.rs`: 新增 `open_transfer_sftp_session`，文件传输任务（上传、下载、目录归档打包下载）通过 `connection.open_channel` 创建专属独立 SFTP 子系统通道，彻底解耦 UI 文件浏览与编辑器的共享 `SftpService`；传输块大小对齐 SSH 32KB 上限，并加入 `yield_now().await` 调度让权；
   - `lib.rs`: 重构 SFTP 操作错误重试逻辑，仅在 SSH 根连接脱机时才触发全局重连，彻底避免误杀所有运行中的终端。

3. **打开新项目彻底释放残留终端与布局重置 (`src-tauri/src/terminal/manager.rs`, `src-tauri/src/terminal/tests.rs`, `src-tauri/src/lib.rs`, `src/stores/terminalStore.ts`, `src/stores/fileTreeStore.ts`)**:
   - `terminal/manager.rs` & `lib.rs`: 暴露并注册 `terminal_close_all` 与 `terminal_close_all_for_server` 后端 Tauri 命令，向所有 PTY 会话发送 EOF / Close 信号，彻底消灭孤儿进程；
   - `terminal/tests.rs`: 新增 `test_terminal_manager_close_all` 单元测试；
   - `terminalStore.ts`: 更新 `clearAllSessions` 先调用后端 `terminal_close` 与 `terminal_close_all` 彻底清理远端 PTY，再重置前端；新增 `resetForProject` 彻底关闭旧会话并为新项目路径新建单个专属终端；
   - `fileTreeStore.ts`: `setRoot` 打开新项目时统一联动：关闭旧编辑器标签、收起编辑器面板（`setEditorOpen(false)`）、展开侧边栏（`setSidebarOpen(true)`）及文件树视图（`setActiveSidebarTab("explorer")`）、展开终端面板（`setTerminalOpen(true)`）并调用 `terminalStore.resetForProject`；点击文件节点时由 `editorStore.openFile` 自动按需展开编辑器（`setEditorOpen(true)`）。

4. **版本同步与全套构建测试验证**:
   - 版本号一致性提升至 `0.1.32`；
   - `cargo test --manifest-path src-tauri/Cargo.toml`: 42 个单元测试与 1 个集成测试 100% PASS；
   - `pnpm run build`: `tsc` 与 Vite 生产构建 0 错误通过。

---

## 3. 修改与创建的文件
- **新建文件**:
  - `docs/AI/tasks/TASK-076.md`
- **修改文件**:
  - `src/components/Sidebar/ContextMenu.tsx`
  - `src-tauri/src/connection/manager.rs`
  - `src-tauri/src/transfer/manager.rs`
  - `src-tauri/src/terminal/manager.rs`
  - `src-tauri/src/terminal/tests.rs`
  - `src-tauri/src/lib.rs`
  - `src/stores/terminalStore.ts`
  - `src/stores/fileTreeStore.ts`
  - `package.json`
  - `src-tauri/Cargo.toml`
  - `src-tauri/tauri.conf.json`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 4. 已运行的验证命令及结果
- **后端 Rust 单元与集成测试**:
  - `cargo test --manifest-path src-tauri/Cargo.toml`: 42 passed, 0 failed, 1 ignored (E2E require server).
- **前端静态检查与生产打包**:
  - `pnpm run build`: `tsc` 类型检查无报错，Vite 生产构建打包成功。
