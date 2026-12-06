# TASK-085: 全面工程审计加固与成熟 Remote IDE 核心能力全量升级

## 1. 任务背景与目标

对 Remora 全仓代码与用户体验完成深度审计后，集中解决影响多通道稳定性、高吞吐 IPC、SSH 生态兼容性的底层短板，并补齐作为成熟 Remote IDE 所需的端到端高性价比生产力能力：
- **底层与传输可靠性升级**: SFTP 会话开启单飞锁 (`session_locks`)、PDF/Parquet 原生二进制响应流 (`tauri::ipc::Response`) 消除 Base64 膨胀、写入目录防护、`TransferManager` `.remora.part` 原子下载 + `transfer_retry` 断点/失败重试、全链路 `ensure_server_connected` 自动重连。
- **SSH 核心能力扩展**: `~/.ssh/config` 解析与一键批量导入、`ProxyJump` (`-J` / 跳板机隧道 `russh::client::connect_stream`)、SSH 端口转发（本地 `-L` / 远端端口探测 `probe_remote_listening_ports` / 随连接自动拉起）、`ssh_ping` RTT 延迟测速、PTY 启动命令前导空格防历史污染。
- **IDE 编辑器、搜索与导航增强**: `@codemirror/merge` 并排与统一 Git/冲突 Diff 视图、模块级 CodeMirror `Compartment` 防状态泄漏配置、Breadcrumb 路径导航、`OutlineSection` 文件符号大纲与 `@` 符号跳转、`>` 命令面板、`LF/CRLF` 检测转换与保存修剪行尾空格、编辑器与终端个性化设置 (`settingsStore`)、多光标/跳行/折行快捷键、跨文件搜索与替换 (`searchStore` + `SearchPanel`)。
- **终端体验增强**: `@xterm/addon-search` 终端内历史搜索（`Ctrl+Shift+F` 在终端聚焦时唤醒）、原生水平分屏终端 (`splitSessionId`) 且不卸载重构底层 PTY 会话。
- **前端工程化测试补全**: 引入 `vitest` + `jsdom` 测试矩阵与 `pnpm test` 脚本。

---

## 2. 核心实现

1. **SSH 高级网络与配置生态 (`src-tauri/src/ssh_config/mod.rs`, `forward/mod.rs`, `commands/forward.rs`, `connection/manager.rs`, `commands/ssh.rs`, `storage/db.rs`)**:
   - 新增 OpenSSH `~/.ssh/config` 解析器，支持 `Host *` 默认项继承与 `ProxyJump` 字段解析；前端在 `ServerManager` 新增 `SshConfigImportModal.tsx` 预览并一键批量导入。
   - 在 `ConnectionManager` 实现 `JumpServerSpec` 与 `parse_jump_host_spec`，通过跳板机 `direct-tcpip` 隧道串接 `russh::client::connect_stream` 建立目标 SSH 会话；前端 `sshParser.ts` 同步支持 `-J` 与 `-o ProxyJump=` 解析。
   - 新增 `PortForwardManager` 与 `port_forwards` 表，支持本地转发 (`direct-tcpip` + `copy_bidirectional`)、远端监听端口扫描、`auto_start` 随服务器连接自动开启及断开自动回收，配合前端 `PortForwardPanel.tsx` 与 `StatusBar.tsx` Ports/RTT 状态徽标。

2. **SFTP、传输队列与命令重连加固 (`sftp/service.rs`, `transfer/manager.rs`, `commands/git.rs`, `commands/system.rs`, `commands/terminal.rs`, `terminal/session.rs`)**:
   - 为 `SftpService` 与 `TransferManager` 补充按 `server_id` 隔离的单飞会话互斥锁，防止并发冷启动重复建立 SFTP 通道。
   - 新增 `sftp_read_binary_raw` 使用 `tauri::ipc::Response` 直接传输原始字节，`PdfViewer.tsx` 与 `ParquetViewer.tsx` 直连二进制流；`do_write_file` 增加目标为目录的保护拦截。
   - 下载逻辑写入 `<local_path>.remora.part` 临时文件并在完成后原子重命名，失败/取消清理残留；新增 `transfer_retry` 与传输面板重试按钮；Git/Search/ListFiles/TMUX 命令统一通过 `ensure_server_connected` 自动续连；PTY 启动命令注入前导空格避免写入远端 `.bash_history`。

3. **IDE 编辑器、Git Diff、大纲、跨文件替换与设置 (`CodeEditor.tsx`, `DiffViewer.tsx`, `Breadcrumbs.tsx`, `OutlineSection.tsx`, `QuickOpenModal.tsx`, `SearchPanel.tsx`, `settingsStore.ts`, `editorStore.ts`, `App.tsx`)**:
   - 基于 `@codemirror/merge` 实现 `DiffViewer.tsx`，接入 `GitPanel.tsx`（结合新增 `git_get_file_head` 命令与 `openDiffTab`）与 `ConflictModal.tsx`。
   - 将 CodeMirror `Compartment` 提取为模块级常量以适配 `editorCache.ts` 缓存状态复用；内置 `Ctrl+G` 跳行、`Ctrl+D` 多光标、`Alt+Z` 折行与矩形选区；支持编辑器分屏 (`splitTabKey`)、`Breadcrumbs` 导航、`OutlineSection` 文档大纲、以及状态栏点击切换 `LF/CRLF`。
   - 升级 `QuickOpenModal.tsx` 支持文件、`>` 命令面板 (`Ctrl+Shift+P`) 与 `@` 当前文件符号导航 (`Ctrl+Shift+O`)，在 `App.tsx` 使用不可变对象状态避免快捷键监听闭包陈旧问题。
   - 升级 `searchStore.ts` 与 `SearchPanel.tsx` 实现安全跨文件替换（保留原文件 `LF/CRLF`、按 `expected_mtime` 防冲突写入、对已修改未保存标签改写内存缓冲并同步打开标签与编辑器缓存）。
   - 新增 `settingsStore.ts` 并在 Settings 面板开放编辑器字号/Tab 宽度/折行/空白字符/保存去尾空格与终端字号/Cursor/Scrollback 配置。

4. **终端搜索、分屏与自动化测试 (`XtermView.tsx`, `TerminalPanel.tsx`, `terminalStore.ts`, `vitest.config.ts`)**:
   - `XtermView` 集成 `@xterm/addon-search` 浮层查找栏，并在 `TerminalPanel` 采用扁平 DOM + CSS 定位实现水平双栏分屏，切换分屏不重建 SSH PTY。
   - 配置 `vitest.config.ts` 与 `pnpm test`，编写核心工具链及 Zustand Store 单元测试。

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: **通过**（68 项单元测试 + 1 项 E2E 集成测试全绿通过，0 失败，0 跳过）。
- `pnpm test`: **通过**（`vitest run` 共 2 个测试文件、16 项测试用例全部通过）。
- `pnpm exec tsc --noEmit`: **通过**（退出码 0，0 类型错误）。
- `pnpm build`: **通过**（`tsc && vite build` 生产打包成功，`dist/` 无任何真实环境变量密钥泄露）。
