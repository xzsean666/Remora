# TASK-078: SSH 服务器最近项目折叠支持与文件下载终端防断线传输稳定性治理

## 1. 任务背景与目标

在日常使用 Remora 进行多服务器运维与远程开发时，用户反馈了两个核心体验与稳定性缺陷：
1. **SSH SERVERS 最近项目无法折叠**: 在侧边栏“SSH SERVERS”列表中，每个服务器卡片底部均固定展示属于该服务器的最近项目列表。随着服务器和项目历史增多，卡片垂直高度膨胀，导致需要大量滚动才能浏览其他服务器。用户希望每个服务器卡片下的最近项目能够自由折叠与展开；
2. **每次下载文件时终端都被意外断开**: 当终端（普通 Bash 或 TMUX）处于正常连接和交互状态时，用户一旦在远程文件树中执行单文件下载或文件夹打包下载，已连接的终端会立刻断开连接并变为 `Disconnected` 状态，严重中断了后台任务和终端会话。

---

## 2. 根因分析与实现方案

### 2.1 缺陷 1：SSH 服务器卡片最近项目折叠交互
- **现状分析**: `src/components/Sidebar/ServerManager/ServerManager.tsx` 中直接遍历渲染 `srvProjects`，缺少折叠/展开的状态管理与指示箭头；
- **优化方案**:
  - 在 `ServerManager` 中引入 `collapsedServerProjects: Record<string, boolean>` 状态；
  - 初始化时从 `localStorage.getItem("remora_collapsed_server_projects")` 恢复，并在状态变更时自动落盘，持久化记忆用户的折叠展开偏好；
  - 改造标题栏为交互式按钮，左侧带有平滑切换的 `ChevronDown`（展开）或 `ChevronRight`（折叠）图标、项目数量徽标 `(${srvProjects.length})`，点击整行可快速切换折叠状态；
  - 右侧保留 `+ Open Project` 按钮，通过 `e.stopPropagation()` 阻止事件冒泡，保证折叠交互与添加项目互不干扰；
  - 折叠时隐藏下方的项目卡片列表与空状态，大幅精简卡片高度。

### 2.2 缺陷 2：文件下载导致终端连接中断的根治
- **根因分析**:
  1. **通道频繁秒开秒关震荡**: 在 `start_download` 中，原代码先调用 `open_transfer_sftp_session` 建立一个专用的 SSH SFTP subsystem channel，仅用于获取文件大小（`metadata`），随后该 session 立即离开作用域并被 drop，触发 `ChannelCloseOnDrop` 向远端 SSH 守护进程发送 `SSH_MSG_CHANNEL_CLOSE`；紧接着在同一毫秒内，异步任务 `execute_download` 又再次调用 `open_transfer_sftp_session` 申请建立新的 subsystem channel。在同一个 SSH TCP 连接上高频进行通道的创建、析构与再次创建，极易引发服务器端 sshd 状态机错乱或通道拒绝；
  2. **缺少专用的传输会话池 (Transfer Session Pool)**: 每次传输都重新走一遍通道打开与 SFTP 子系统握手，若通道握手失败则直接 fallback 到 UI 的 `SftpService::sessions` 单例，导致传输数据流与文件树刷新争抢同一个通道，偶发读取错误触发失效重连，连带杀死既有终端；
  3. **密集下载循环缺乏时间片呼吸**: 在 `execute_download` 和 `execute_download_folder` 循环中，仅使用 `tokio::task::yield_now()`，在高速大分块（32KB）网络传输时无法让出足够的调度时间片，导致 SSH 连接的 TCP 发送窗口被完全打满，终端 PTY 的输入输出和心跳包排队积压甚至超时；
  4. **终端后台 Reader 循环缺少容错**: 在 `src-tauri/src/terminal/session.rs` 中，`if on_data.send(data.to_vec()).is_err() { break; }` 在遇到 Webview 瞬时繁忙时直接退出整个终端 reader loop 并 emit `terminal-session-closed`，将偶发 IPC 抖动误判为远程断连。
- **治理方案**:
  1. **持久化传输会话池 (Transfer Session Pool)**: 在 `TransferManager` 中引入 `transfer_sessions: Arc<RwLock<HashMap<String, Arc<Mutex<russh_sftp::client::SftpSession>>>>>`，同一个服务器在传输期间复用专用的 SFTP 传输通道，彻底解耦 UI 浏览与传输，杜绝反复秒开秒关通道的震荡；
  2. **单次下载会话平滑接力**: `start_download` 获取传输 session 并获取文件元数据后，直接将该 session 引用无缝移交至 `execute_download`，不再重复二次握手；
  3. **传输循环呼吸调度**: 在传输读写循环中引入自适应微节流（每传输 128KB 释放 1ms 时间片），既保证文件传输的高速吞吐，又确保 SSH 底层 TCP 缓冲区留有充裕余量处理终端 PTY 数据流；
  4. **终端 Reader 健壮性增强**: 在 `terminal/session.rs` 中增加 IPC 发送重试与错误日志记录，杜绝因单次事件调度抖动误杀终端；
  5. **ClientHandler 状态与断开诊断**: 实现 `disconnected` 回调，规范化日志与连接状态流转。

---

## 3. 涉及修改的文件清单

- `src/components/Sidebar/ServerManager/ServerManager.tsx`: 新增服务器最近项目折叠/展开与持久化状态；
- `src-tauri/src/transfer/manager.rs`: 实现传输会话池、单下载会话接力与自适应呼吸调度；
- `src-tauri/src/transfer/tests.rs`: 新增传输会话池与生命周期单元测试；
- `src-tauri/src/terminal/session.rs`: 增强终端后台 reader 任务容错；
- `src-tauri/src/connection/client_handler.rs`: 完善 `disconnected` 事件监听；
- `docs/AI/TASK_INDEX.md`: 注册 TASK-078；
- `docs/AI/SESSION_STATE.md`: 更新会话状态与验证结果。

---

## 4. 验收与测试结果

- **前端构建测试**: 运行 `pnpm run build`，4824 modules transformed，TypeScript 类型检查无任何报错，打包输出成功（33.98s）；
- **后端单元与集成测试**: 运行 `cargo test --manifest-path src-tauri/Cargo.toml`，43 个单元测试 + 1 个 E2E 集成测试全部通过（43 passed; 0 failed）。
- **状态流转**: `DONE`。
