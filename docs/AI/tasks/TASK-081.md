# TASK-081: 修复 Release 构建脚本文件描述符与 inotify 耗尽导致的 Too many open files 崩溃 (Fix Too Many Open Files Crash in Release Build Script via File Descriptor & inotify Auto-Boost)

## Objective
修复用户在 Linux 宿主机上执行 `./build.sh --deb` 等桌面打包流程时，因操作系统文件描述符软限制（`ulimit -Sn = 1024`）及内核 `fs.inotify.max_user_instances` 耗尽导致 `tauri-cli` 内部 `notify` 文件监听器抛出 `Too many open files` (Os error 24 / code 134) panic 崩溃的问题。

## Scope
- 修改 `build.sh`：
  - 在脚本初始化阶段增加智能文件描述符上限（`nofile`）探测与自适应提升逻辑；
  - 自动将当前 shell 及其派生子进程的软限制从 1024 提高至安全阈值（65535，不超过系统硬限制 `ulimit -Hn`）；
  - 自动检测并提升 Linux `fs.inotify.max_user_instances`（提升至 1024，支持 root 自动修复与非 root 友好引导）；
  - 输出明确友好的日志引导。
- 系统级持久化：
  - 配置 `/etc/sysctl.d/99-remora-inotify.conf`（`fs.inotify.max_user_instances = 1024`，`fs.inotify.max_user_watches = 524288`）。
- 验证构建：
  - 执行 `./build.sh --deb --no-bump` 验证实际 DEB 包打包全流程通过并输出至 `release/desktop/`。
- 文档更新：
  - 更新 `docs/AI/TASK_INDEX.md`
  - 更新 `docs/AI/SESSION_STATE.md`

## Allowed Files
- `build.sh`
- `docs/AI/tasks/TASK-081.md`
- `docs/AI/TASK_INDEX.md`
- `docs/AI/SESSION_STATE.md`

## Dependencies
- 前置依赖: TASK-015, TASK-048, TASK-066

## Acceptance Criteria
1. `build.sh` 自动检测当前文件句柄限制与 inotify 上限，低于安全值时自动提升。
2. `./build.sh --deb` 成功打包生成 `.deb` 安装包，彻底杜绝 `Too many open files` panic 与 134 异常退出。
3. `release/desktop/` 目录下正确归档 `.deb` 产物与 SHA256 校验和文件。

## Status
DONE

## Verification Results
- 执行 `./build.sh --deb --no-bump`:
  - 自动检测并输出 `[INFO] 自动提升系统文件描述符上限: 1024 -> 65535`。
  - `pnpm build`（`tsc && vite build`）成功编译 4,824 个模块。
  - Cargo 编译完成 480+ 个 Rust crate，生成 release 二进制文件。
  - Tauri Bundler 成功生成 `Remora_0.1.36_amd64.deb`。
  - 产物成功归档至 `release/desktop/`：
    - `Remora_0.1.36_amd64.deb` (14MB)
    - `SHA256SUMS.txt` (`75a6dbf13ddf9863a31f05c504a8c832568bd20cf33f83f7828ec5fad18e553c`)
  - 脚本退出码 0，未出现任何 panic。
