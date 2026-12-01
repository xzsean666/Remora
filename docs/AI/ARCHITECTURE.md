# Remora 架构设计与技术规范 (ARCHITECTURE.md)

本文档定义 Remora 的系统架构、模块职责、数据流、关键通道设计及架构优化演进策略。

---

## 1. 总体架构图

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                              Remora Frontend (Webview)                       │
│                                                                              │
│   ┌───────────────┐  ┌───────────────────┐  ┌────────────────────────────┐   │
│   │ Activity Bar  │  │ Project Explorer  │  │       Editor Area          │   │
│   │               │  │  - File Tree View │  │   - CodeMirror 6           │   │
│   │ - Explorer    │  │  - Lazy Loading   │  │   - Multi-Tab Manager      │   │
│   │ - Servers     │  │  - Context Menu   │  │   - Dirty Buffer Store     │   │
│   │ - Transfers   │  │  - Drag & Drop    │  │   - Conflict Detection     │   │
│   │ - Settings    │  └───────────────────┘  └────────────────────────────┘   │
│   └───────────────┘  ┌───────────────────────────────────────────────────┐   │
│                      │              Terminal Panel (Bottom)              │   │
│                      │   - xterm.js Multi-Tabs                           │   │
│                      │   - WebGL / Canvas / IME Addons                   │   │
│                      │   - FitAddon (Resize Observer)                    │   │
│                      └───────────────────────────────────────────────────┘   │
│   ────────────────────────────────────────────────────────────────────────   │
│   Zustand Stores: connectionStore, projectStore, fileStore, editorStore,     │
│                   terminalStore, transferStore, uiStore                      │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Tauri 2 IPC Commands & Streaming Channels
┌──────────────────────────────────────▼───────────────────────────────────────┐
│                           Rust Core (Tauri 2 Backend)                        │
│                                                                              │
│  ┌───────────────────────┐ ┌───────────────────────┐ ┌─────────────────────┐ │
│  │   ConnectionManager   │ │    TerminalManager    │ │   TransferManager   │ │
│  │  - russh Client Loop  │ │  - PTY Multiplexing   │ │  - Chunked Worker   │ │
│  │  - Keepalive Pings    │ │  - Tauri Channel Tx   │ │  - Resume Support   │ │
│  │  - Exponential Retry  │ │  - Window Resize (SIG)│ │  - Progress Events  │ │
│  └──────────┬────────────┘ └───────────┬───────────┘ └──────────┬──────────┘ │
│             │                          │                        │            │
│  ┌──────────▼────────────┐ ┌───────────▼───────────┐ ┌──────────▼──────────┐ │
│  │      SftpService      │ │     StorageService    │ │    SecurityService  │ │
│  │  - Metadata / Readdir │ │  - SQLite (rusqlite)  │ │  - OS Keyring       │ │
│  │  - Read / Write File  │ │  - Servers & Projects │ │  - SSH Agent / Sock │ │
│  │  - Rm / Mv / Mkdir    │ │  - Layout Preferences │ │  - ~/.ssh/config    │ │
│  └───────────────────────┘ └───────────────────────┘ └─────────────────────┘ │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ SSH2 Protocol (TCP)
┌──────────────────────────────────────▼───────────────────────────────────────┐
│                              Remote Linux Server                             │
│       - SSHD                                                                 │
│       - SFTP Subsystem                                                       │
│       - PTY / Shell Sessions (/bin/bash, /bin/zsh, etc.)                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 核心架构设计与优化点 (Architecture Optimizations)

在基础 MVP 设计的基础上，为保证轻量化、高吞吐、弱网鲁棒性与开发体验，引入以下 7 项深度优化：

### 优化 1: SSH 通道隔离与多路复用 (Channel Isolation)
- **挑战**: 单个 SSH 会话内，如果大文件上传/下载与普通目录读取、文件保存共享同一个 SFTP 会话通道，会导致 Head-of-Line Blocking（队头阻塞），导致编辑保存卡顿。
- **架构方案**:
  - `ConnectionManager` 维护每个远程主机的单一底层 TCP/SSH 连接句柄（Session）。
  - **通道分离**:
    - **SFTP 交互通道**: 专用于 Project Explorer 目录查询、文件快速读取、Ctrl+S 保存。
    - **SFTP 传输独立通道**: `TransferManager` 执行后台大文件传输时开启独立 SFTP Subsystem 通道，互不干扰。
    - **终端通道**: 每个 Terminal 标签页独立开立一个 `Channel<Msg>` 并请求独立的 PTY。

### 优化 2: 基于 Tauri 2 专用通道的高性能 PTY 流传输
- **挑战**: 终端高频输出（如 `cat large.log`、`htop`、编译输出）若通过传统的 Tauri `invoke` 轮询或全局事件广播，会产生严重的 JSON 序列化性能开销与 Webview 主线程卡顿。
- **架构方案**:
  - **下行流 (Rust -> Webview)**: 采用 Tauri 2 专用的 `tauri::ipc::Channel<Vec<u8>>`，二进制字节直推前端 xterm.js，免除 JSON 编解码。
  - **上行流 (Webview -> Rust)**: 前端键盘敲击和粘贴数据通过 `invoke("terminal_write", { sessionId, data })` 写入 Tokio 的无锁 `mpsc::Sender<Vec<u8>>`。
  - **窗口尺寸自适应**: 监听前端 Panel Resize，使用 `FitAddon` 算出 `(cols, rows)`，调用 `channel.window_change(cols, rows, 0, 0)` 实时通知远程操作系统更新 PTY `SIGWINCH`。

### 优化 3: 弱网鲁棒性与防丢码策略 (Network Resilience & Buffer Safety)
- **挑战**: 远程开发最致命的问题是网络闪断导致已写代码被重置或无法保存，以及终端全部异常退出。
- **架构方案**:
  - **本地 Buffer 绝对安全**: 编辑器已修改的内容完全保存在前端 Zustand 状态机中。任何网络中断都不会清空或覆盖本地内容。
  - **离线与保存队列**: 断网时若用户按 `Ctrl + S`，提示 "网络连接已断开，已暂存本地，重连后可一键重试保存"，禁止强制清空 dirty 标记。
  - **保存冲突检测**: 每次保存前比对远程文件的 `mtime`（修改时间）。若发现自打开后远程文件已被第三方修改，弹出冲突对比提示，禁止无条件静默覆盖。
  - **终端断线处理**: 网络断开时，xterm 界面覆盖轻量状态条（`[SSH 连接已断开，正在尝试重连...]`）。重连成功后，自动为用户重新开启 Shell 并自动进入当前 Project Root。

### 优化 4: 远程文件树虚拟化与智能过滤 (Explorer Optimization)
- **挑战**: 远程大型项目（包含 `node_modules`、`.git`、`target`、`vendor`）包含数十万文件，一次性全量加载会直接压垮 SFTP 与 DOM。
- **架构方案**:
  - **纯懒加载 (Strict Lazy Loading)**: 仅在用户展开文件夹节点时，按需调用 SFTP `readdir`。
  - **内置智能忽略规则**: 默认将 `.git/objects`、`node_modules`、`target/debug` 等庞大依赖目录设为延迟统计，不展开不预读。
  - **前端 DOM 虚拟列表 (Virtualization)**: 文件树在大规模展开时采用虚拟化滚动渲染，保证无论展开多少文件，DOM 节点数恒定在 ~50 个以内。

### 优化 5: 零明文安全凭据体系 (Secure Credentials & OpenSSH Integration)
- **挑战**: SQLite 数据库若以明文存储 SSH 密码或私钥口令，存在严重安全风险。
- **架构方案**:
  - **系统级安全存储**: 密码及私钥 Passphrase 仅存储于操作系统安全凭据管理器（Linux SecretService / macOS Keychain / Windows Credential Manager），通过 Rust `keyring` crate 操作。
  - **SSH Agent 优先**: 原生支持通过环境变量 `SSH_AUTH_SOCK` 接入本地 `ssh-agent` 或 1Password / GPG 代理，完全免密安全登录。
  - **OpenSSH 互操作**: 解析用户已有的 `~/.ssh/config`，自动发现已知 Host、User、IdentityFile、Port 和 ProxyJump，极大降低配置成本。

### 优化 6: 稳健的分块文件传输器 (Resumable Transfer Manager)
- **挑战**: 上传大文件（如压缩包、数据集）若单次崩溃需从头再来，且缺乏进度反馈。
- **架构方案**:
  - 传输分块流式处理（默认 64KB/128KB chunk）。
  - 支持追踪已传输字节数 (`bytes_transferred / total_bytes`) 并向前端发送高频节流的进度事件。
  - 支持暂停、取消和重试。

### 优化 7: 原生拖拽上传管线 (Native Drag & Drop Pipeline)
- **架构方案**:
  - 监听 Tauri 2 Webview 的 `on_drag_drop_event`，获取拖入的操作系统绝对路径数组。
  - 前端计算鼠标悬停在 Explorer 树中的具体文件夹节点，得到目标 `remote_target_dir`。
  - 后端 Rust 任务以异步非阻塞形式递归创建远程文件夹并上传文件，同时显示在 Transfer 面板。

### 优化 8: 远程服务器代理配置与终端环境变量自动注入 (Remote Proxy Injection)
- **挑战**: 许多开发服务器本地（127.0.0.1）部署了 VPN/代理（例如 1080/7890 端口），用户在远程打开终端拉取代码、下载依赖包或请求外部 API 时需要走远程本机的代理；同时 Docker 容器间通讯、内部私有服务及本地局域网通讯绝不能走代理，否则会导致容器网络断连或本地访问失败。
- **架构方案**:
  - **服务器粒度持久化**: 在 `ServerConfig` 中增加 `remote_proxy` 与 `remote_no_proxy`，由 SQLite 持久化并平滑向下兼容迁移。
  - **自动补全与协议支持**: 支持用户输入 `127.0.0.1:1080`（自动补全 `http://`）或完整 URL 如 `http://127.0.0.1:7890`、`socks5://127.0.0.1:1080`。
  - **丰富默认 No Proxy 白名单**: 默认内置并预填包含 Docker 全段私网 (`172.16.0.0/12`)、企业局域网 (`10.0.0.0/8`, `192.168.0.0/16`)、IPv4/IPv6 本地回环 (`localhost,127.0.0.1,::1`) 及内部域名 (`*.local,.internal`) 的完整名单，并支持用户按需自定义。
  - **安全注入与环境规范**: 在交互式 PTY Shell 启动成功后，自动注入大小写全套标准环境变量：`http_proxy`、`https_proxy`、`all_proxy`、`HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 以及 `no_proxy`、`NO_PROXY`。
  - **友好即时反馈**: 结合 `cd` 初始工作区与 `clear` 清屏后，通过 POSIX 兼容的 `printf` 打印青色高亮提示（`[Remora] Remote proxy active: <proxy>`），终端标签栏展示 Globe 图标与 Tooltip。

### 优化 9: 多 SSH 服务器并发连接与活动工作区激活机制 (Multi-Server Concurrency & Active Workspace)
- **挑战**: 用户在日常开发中常需同时连接生产环境、测试环境与跳板机，或在不同服务器间协同作业。原先的单连接单态模型会导致新连接冲掉旧连接，且缺乏灵活打开和切换任意远程目录（Project）的能力。
- **架构方案**:
  - **后端多会话隔离**: `ConnectionManager` 采用 `RwLock<HashMap<String, Arc<RwLock<ConnectionSession>>>>` 维护独立的 TCP/SSH 会话，并通过 `get_all_connection_states` 全量状态查询对齐状态。
  - **前端状态机解耦**: `connectionStore` 维护 `serverStates: Record<string, ConnectionStatus>`，支持各服务器独立连接与断开。
  - **活动工作区调度 (Active Server & Workspace Mapping)**:
    - 引入 `activeServerId` 与 `serverRoots: Record<string, string>` 记录每台服务器最后打开的项目路径。
    - 切换活动服务器时，Project Explorer 自动恢复对应服务器的项目目录，状态栏与终端即刻联动。
  - **交互式打开文件夹与历史持久化**:
    - 提供通用的 `OpenFolderModal` 弹窗，支持自定义路径、快捷路径填充（`~`、默认工作区、根路径）。
    - 自动将每次打开的工作区同步记录至 SQLite 的 `recent_projects` 表，支持 1-Click 快速进入。

### 优化 10: 大数据与多模态文档流式窗口渲染引擎 (Streaming Windowed Document & Data Viewer)
- **挑战**: 在远程开发中排查 PDF 文档、大型 CSV/TSV 以及数十万行的 Apache Parquet 列式二进制文件时，传统全量反序列化会导致 Webview 内存剧烈膨胀、UI 线程长时间卡死。
- **架构方案**:
  - **PDF 内存流式渲染**: 经由 SFTP 二进制流内存直传 `pdfjs-dist`，结合 `window.devicePixelRatio` 动态适应高 DPI 屏，支持缩放、适宽、旋转与直接下载，完全无需落盘。
  - **CSV / TSV 双模无缝切换**: 基于 `papaparse` 自动识别分隔符与字段类型，在统一暗色数据网格（支持搜索、排序、分页与 CSV 导出）和 CodeMirror 6 源码编辑间一键平滑切换（支持 `Ctrl+E` / `Cmd+E`），修改后按 `Ctrl+S` 安全回写远程服务器。
  - **Parquet 极速采样与全文件按需深度检索**:
    - 基于 `hyparquet` 分片范围读取（`rowStart: 0, rowEnd: 1000`），首屏 1,000 行毫秒级秒开；
    - 针对全量检索，采用后台 5,000 行分块滑动窗口异步流式扫描整份 Parquet 文件的所有 Row Groups，适时出让主线程事件循环驱动进度指示，兼顾高响应度与海量数据穿透。

### 优化 11: 远端目录自适应 .gitignore 过滤打包下载机制 (Remote Folder Archive Download with .gitignore Rule Exclusion)
- **挑战**: 用户在 Project Explorer 中下载大型代码仓库或模块文件夹时，若按目录递归 SFTP 下载，不仅树形遍历耗时长、网络连接开销巨大，而且会把动辄几百兆的临时构建物与缓存（如 `node_modules/`、`target/`、日志文件）一并下载，导致本地磁盘与带宽严重浪费。
- **架构方案**:
  - **远端自适应智能打包引擎 (`TransferManager.start_download_folder`)**:
    - 命令路径通过 Base64 双向编解码安全传递，彻底阻断任何引号与特殊字符注入风险；
    - 优先依托 Git 引擎（`git ls-files -z --cached --others --exclude-standard`），100% 遵从多级 `.gitignore` 与全局排除规则，天然规避 `.git/` 仓库自身与临时构建物，完整保留已追踪修改与新增的未忽略文件；
    - 配合 `tar ... --transform "s,^,$SAFE_FOLDER_NAME/,"` 规范打包，确保解压后具备清晰的顶级目录包裹；
    - 针对非 Git 目录，自动适配 GNU tar `--exclude-vcs-ignores` 解析 `.gitignore` 并辅以常见构建黑名单兜底；
  - **流式 SFTP 传输与本地重名防覆盖**:
    - 归档生成于 `/tmp/remora_archive_<uuid>.tar.gz`，经由流式分块通道传输至本地默认下载目录 `~/Downloads/Remora`；
    - 引入 `get_safe_local_download_path` 自动按 `<folder>-1.tar.gz` 进行同名递增避让，避免覆盖本地已有文件；
  - **全周期自愈与零残留清理**:
    - 传输任务无论是正常完成、用户中途手动取消还是异常退出，系统均自动向远端异步派发 `rm -f` 命令彻底清理 `/tmp` 下的临时归档，杜绝远端磁盘垃圾沉淀；
  - **交互与传输中心深度融入**:
    - `ContextMenu.tsx` 中为目录展示带 `Archive` 图标的 `Download Folder (打包下载)` 菜单项，`FileTreeNode.tsx` 与根工作区均支持一键触发；
    - 任务无缝接入侧边栏 `TransferPanel`，实时展现传输速率、百分比进度条与任务状态。

---

## 3. 技术栈选型

| 模块 | 选型 | 版本/规范 | 决策理由 |
| :--- | :--- | :--- | :--- |
| **跨平台桌面容器** | Tauri | 2.x | 极轻量资源占用，启动毫秒级，Rust 原生安全性与性能 |
| **前端框架** | React + TypeScript | 19.x / 5.x | 生态成熟，强类型，组件化开发标准 |
| **状态管理** | Zustand | 5.x | 极简、无冗余样板代码、无上下文包裹、轻量高性能 |
| **代码编辑器** | CodeMirror 6 | 6.x | 极度模块化、轻量级、针对长文件优化、移动与 IME 友好 |
| **PDF 渲染引擎** | Mozilla PDF.js (pdfjs-dist) | 6.x | 跨平台像素级一致 Canvas 渲染，支持缩放、旋转与翻页 |
| **数据表格与解析** | PapaParse + hyparquet | 5.x / 1.x | 纯 JS 极轻量解析，零 Wasm 依赖，支持 CSV/TSV 与 Apache Parquet 列式结构 |
| **集成终端** | xterm.js | 5.x | 工业级终端模拟器，完美支持 ANSI、Unicode 及 IME 扩展 |
| **样式与布局** | TailwindCSS | 3.x / 4.x | 高度自由的 Flex/Grid 布局，易实现 VS Code 风格拖拽面板 |
| **后端异步运行时**| Tokio | 1.x | Rust 工业级高并发异步运行时 |
| **SSH 协议栈** | russh + russh-sftp | 0.40+ | 纯 Rust 异步 SSH2 协议实现，与 Tokio 深度融合 |
| **本地存储** | SQLite (rusqlite) | 3.x | 零配置单文件数据库，用于项目历史、服务器配置及 UI 布局 |
| **凭证安全** | keyring-rs | 3.x | 调用 OS 级钥匙串保护敏感密码及密钥口令 |

---

## 4. 模块结构与文件布局

```text
Remora/
├── AGENTS.md                   # AI 协作规则
├── docs/                       # 项目文档体系
│   ├── AI_AGENT_PROMPT.md
│   └── AI/
│       ├── GOAL.md
│       ├── ARCHITECTURE.md
│       ├── DECISIONS.md
│       ├── TASK_INDEX.md
│       ├── SESSION_STATE.md
│       └── tasks/
│           ├── TASK-001.md
│           └── ...
├── src-tauri/                  # Rust 后端
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs             # Tauri 应用入口
│       ├── lib.rs              # 核心装配、AppState 与 IPC Handler 注册
│       ├── commands/           # 按领域拆分的 Tauri IPC 命令层
│       │   ├── ai.rs           # Keyring AI Key 与 SSRF 防护 HTTP 代理
│       │   ├── clipboard.rs    # 跨平台系统剪贴板与远程文件粘贴
│       │   ├── git.rs          # 单趟 Git 状态、Stage/Unstage/Discard 与 gh 切换
│       │   ├── sftp.rs         # SFTP 目录/文本/二进制读写与回收站命令
│       │   ├── ssh.rs          # SSH 连接/重连与 TOFU 主机指纹验证
│       │   ├── storage.rs      # SQLite 服务器、历史与快捷命令 CRUD
│       │   ├── system.rs       # 窗口、更新、服务器概览、全局搜索与 Quick Open
│       │   ├── terminal.rs     # 终端 PTY 生命周期与 TMUX 管理
│       │   └── transfer.rs     # 上传/下载/文件夹打包与默认下载目录
│       ├── core/               # 核心类型、错误定义与安全 Shell 工具
│       │   ├── error.rs
│       │   ├── shell.rs
│       │   └── types.rs
│       ├── connection/         # SSH 会话、TOFU 主机校验与通道管理
│       │   ├── client_handler.rs
│       │   ├── manager.rs
│       │   ├── state.rs
│       │   └── tests.rs
│       ├── terminal/           # PTY 会话与 Tauri Channel 绑定
│       │   ├── manager.rs
│       │   ├── session.rs
│       │   └── tests.rs
│       ├── sftp/               # 远程文件系统操作
│       │   ├── file_entry.rs
│       │   ├── service.rs
│       │   └── tests.rs
│       ├── transfer/           # 上传下载、文件夹打包与剪贴板传输管理
│       │   ├── manager.rs
│       │   ├── model.rs
│       │   └── tests.rs
│       ├── search/             # 远端跨文件搜索 (rg / git grep / grep)
│       │   └── mod.rs
│       ├── overview/           # 远程服务器负载实时探测
│       │   └── service.rs
│       ├── storage/            # 本地 SQLite 数据层
│       │   ├── db.rs
│       │   └── tests.rs
│       └── security/           # OS Keyring 与 AES-256-GCM 凭据加密存储
│           └── keyring.rs
├── index.html
├── package.json
├── vite.config.ts
└── src/                        # React 前端
    ├── main.tsx
    ├── App.tsx
    ├── services/
    │   └── aiCommitService.ts  # AI Commit 生成与服务商适配
    ├── stores/                 # Zustand 全局状态
    │   ├── connectionStore.ts
    │   ├── editorStore.ts
    │   ├── fileTreeStore.ts
    │   ├── gitStore.ts
    │   ├── hostKeyStore.ts
    │   ├── layoutStore.ts
    │   ├── quickSnippetStore.ts
    │   ├── searchStore.ts
    │   ├── serverOverviewStore.ts
    │   ├── sshKeyStore.ts
    │   ├── terminalStore.ts
    │   └── transferStore.ts
    ├── components/
    │   ├── ActivityBar/
    │   ├── Common/             # ErrorBoundary、QuickOpenModal (Ctrl+P) 等通用组件
    │   ├── Sidebar/            # ProjectExplorer, Search, Git, ServerManager, QuickInput, TransferManager
    │   ├── Editor/             # 多模态文档与代码编辑区
    │   │   ├── CodeEditor.tsx      # CodeMirror 6 代码编辑
    │   │   ├── MarkdownViewer.tsx  # Markdown 富文本/Mermaid/分屏阅读器
    │   │   ├── ImageViewer.tsx     # 远程图片预览与缩放平移
    │   │   ├── PdfViewer.tsx       # PDF.js 高清 Canvas 渲染引擎
    │   │   ├── CsvViewer.tsx       # CSV/TSV 表格与源码双模视图
    │   │   ├── ParquetViewer.tsx   # Apache Parquet 列式数据与 Schema 预览
    │   │   └── DataTableViewer.tsx # 通用暗色虚拟数据表格 (排序/搜索/分页/导出)
    │   ├── Terminal/           # xterm.js 容器、TMUX 管理与快捷键栏
    │   ├── StatusBar/          # 底部状态栏与 ServerOverviewModal
    │   └── Layout/             # Splitter 分割容器与移动端导航栏
    └── utils/
        ├── clipboard.ts
        ├── editorCache.ts
        ├── fileIcons.tsx
        ├── mobileKeyboard.ts
        ├── shell.ts
        ├── sshConnect.ts
        ├── sshParser.ts
        └── tauriBridge.ts      # Tauri IPC 包装与浏览器预览 Mock 层
```
