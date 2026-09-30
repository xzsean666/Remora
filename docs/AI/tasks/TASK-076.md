# TASK-076: 修复文件浏览下载菜单溢出、传输断开终端缺陷与新项目打开终端及工作区布局优化

## 1. 任务背景与目标

在日常使用 Remora 进行远程工作区管理与高频开发时，用户反馈了三个核心交互与底层稳定性体验缺陷：
1. **文件浏览右键菜单溢出屏幕**: 桌面端在浏览文件时，当右键点击位于窗口底部的目录或文件，由于弹出菜单写死了固定高度（260px），实际包含多个操作项（如打包下载、普通下载、重命名、复制路径、删除等）的总高度超出视口，导致最底部的“打包下载 / 下载...”和“删除”菜单项溢出屏幕外部，无法被光标点击；
2. **文件传输导致所有终端断开**: 每次进行文件上传、普通下载或文件夹打包下载时，已连接的所有终端（包括普通 Bash 与 TMUX）均会被意外断开，严重中断交互会话与后台正在运行的任务；
3. **打开新项目时终端残留与默认布局优化**: 打开或切换新项目目录时，前序项目的终端未彻底释放后端 PTY 进程（产生残留僵尸进程）；用户期望每次打开新项目时，彻底关闭已有全部终端并释放残留，界面默认仅展示文件浏览器与当前项目的唯一专属终端（终端默认打开在项目根路径），而代码编辑区域默认折叠收起，直到用户在文件树中明确点击某文件时才按需读取并打开编辑器。

---

## 2. 根因分析与实现方案

### 2.1 缺陷 1：右键菜单高度测量与视口边界溢出
- **根因**: `src/components/Sidebar/ContextMenu.tsx` 中将菜单尺寸写死为 `const menuHeight = 260`。在 TASK-070 和前期功能扩展后，菜单项包含 10 项功能与分割线，实际总高通常达到 340px ~ 380px。当用户在屏幕底部（如 Y 轴大于 700px）右键时，计算出的 `adjustedY` 让菜单顶部偏低，导致底部约 80px ~ 120px（正是下载与删除项）延伸至视口外部；
- **方案**:
  - 在 `ContextMenu.tsx` 中引入 `useLayoutEffect` 与真实 DOM `getBoundingClientRect()` 测量菜单的实际渲染尺寸；
  - 根据实测高度和宽度计算 `adjustedX` 与 `adjustedY`，确保菜单底部距离屏幕下边缘始终至少保留 8px 安全边距，向上自适应浮动展开；
  - 在容器层配置 `max-h-[calc(100vh-16px)] overflow-y-auto scrollbar-thin` 滚动兜底，极端小分辨率或窄窗口下永不溢出。

### 2.2 缺陷 2：文件传输触发全部终端断开
- **根因分析**:
  1. `src-tauri/src/connection/manager.rs` 中的 `open_channel` 通道协商超时仅设置了 3 秒（`Duration::from_secs(3)`），且在超时分支中直接执行了 `*guard = None; self.set_state(server_id, Disconnected).await;`。当发生文件上传或下载时，高带宽网络吞吐会导致通道协商排队，极易超过 3 秒；一旦超时，SSH 主句柄被直接 drop 置空，导致整个底层 TCP/SSH 连接被主动销毁，运行中的全部终端通道当即死亡；
  2. `src-tauri/src/transfer/manager.rs` 直接复用了 UI 文件树和编辑器的 `SftpService::sessions` 单例会话。持续高频的 64KB 分块传输占满了该 SFTP 通道，导致文件树自动刷新或编辑操作偶发读写冲突与通道抖动；
  3. `src-tauri/src/lib.rs` 中，包括 `sftp_read_dir`、`sftp_read_file`、`sftp_write_file` 等所有 SFTP 命令，在初始尝试失败时无条件调用了 `do_connect_server`。而 `do_connect_server` 会主动调用旧连接的 `h.disconnect(ByApplication, "", "")`，从而杀死了原本完全正常的所有终端。
- **方案**:
  - `ConnectionManager::open_channel`: 将通道超时放宽至合理的 15 秒；且在超时或非致命错误时，**绝不主动销毁主句柄或将状态标记为 Disconnected**（仅在 `handle.is_closed()` 确已关闭时才处理），保留已运行的全部终端与会话；
  - `TransferManager`: 增加 `open_transfer_sftp_session` 辅助函数。当需要执行上传、下载或文件夹打包传输时，通过 `connection.open_channel` 单独开辟专用的 SFTP subsystem 通道，与 UI 浏览/编辑通道完全隔离，避免通道争抢与状态污染；
  - 传输分块微调为 32KB（与 SSH 协议最大通道分包一致），且在传输读写循环中显式调用 `tokio::task::yield_now().await`，让出调度权，保证终端 PTY 的即时响应；
  - `src-tauri/src/lib.rs`: 将所有 SFTP 指令失败时的无条件重连升级为条件检查：仅当 `state.connection.get_state(&server_id).await != ConnectionState::Connected` 时才触发 `do_connect_server`，否则仅释放陈旧的 SFTP session 句柄并在既有连接上重新打开 SFTP 子系统，100% 保全活跃终端。

### 2.3 缺陷 3：打开新项目时的终端残留清理与“文件浏览+终端”默认工作区布局
- **实现方案**:
  - **彻底清理后端残留**: 在 `src-tauri/src/terminal/manager.rs` 中增加 `close_all(&self)` 接口，在 `src-tauri/src/lib.rs` 中注册 `terminal_close_all` Tauri 统一指令。前端无论是单终端关闭、全部终端清除，均通过 RPC 通知后端调用 `session.close()` 发送 EOF 与 ChannelClose，彻底释放远端 PTY 进程与服务端 shell；
  - **终端与项目状态重置**: 在 `src/stores/terminalStore.ts` 中实现 `resetForProject(serverId, projectPath, serverName, remoteProxy)`。在切换或打开项目时，先遍历释放已有的全部终端，接着生成唯一一个以当前项目路径 `cleanPath` 为工作目录的初始终端；
  - **工作区布局与按需读文件**:
    - 在 `src/stores/fileTreeStore.ts` 的 `setRoot` 工作区入口处，联动调用 `useEditorStore.getState().closeAllTabs()` 清空旧文件 Tab，并将布局状态设为 `layout.setEditorOpen(false)`、`layout.setTerminalOpen(true)`、`layout.setSidebarOpen(true)`、`layout.setActiveSidebarTab("explorer")`；
    - 此时主界面左侧为文件树，中间主区域 100% 满屏展示当前项目的终端，无多余未读文件的空白编辑区；
    - 用户在文件浏览器中点击具体文件时，`editorStore.openFile` 自动调用 `layout.setEditorOpen(true)`，编辑区瞬时平滑恢复展开并加载展示文件内容。

---

## 3. 涉及修改的文件清单

- `src/components/Sidebar/ContextMenu.tsx`: 动态实测高度与坐标边界纠偏，增加 max-height 视口滚动；
- `src-tauri/src/connection/manager.rs`: `open_channel` 15s 超时与句柄安全保护；
- `src-tauri/src/transfer/manager.rs`: 传输任务采用独立 SFTP 通道，32KB 对齐与 `yield_now` 终端保活调度；
- `src-tauri/src/terminal/manager.rs`: 新增 `close_all` 终端清理方法；
- `src-tauri/src/lib.rs`: 暴露 `terminal_close_all` 与 `terminal_close_all_for_server` 指令，SFTP 重试仅在连接断开时重连 SSH；
- `src-tauri/src/terminal/tests.rs`: 补充 `close_all` 测试；
- `src/stores/terminalStore.ts`: 完善 `clearAllSessions` 与新增 `resetForProject` 清理后端残余会话；
- `src/stores/fileTreeStore.ts`: `setRoot` 时联动清空旧 Tab、收起编辑器、启动单项目新终端；
- `docs/AI/TASK_INDEX.md`: 注册 TASK-076；
- `docs/AI/SESSION_STATE.md`: 更新会话状态与验证总结。

---

## 4. 验证结果

1. **Rust 后端单元与集成测试**:
   - `cargo test --manifest-path src-tauri/Cargo.toml --lib`: 42 项测试全部通过（42 passed; 0 failed）。
   - `cargo test --manifest-path src-tauri/Cargo.toml`: 包括 E2E 集成测试在内 43 项测试 100% 通过。
2. **前端静态检查与打包构建**:
   - `pnpm run build`: TypeScript 静态类型检查与 Vite 生产打包零错误通过。
