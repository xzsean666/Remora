# TASK-077: 移除未激活 SSH 服务器及项目展示、多连接下仅呈现激活服务器与专属项目 (Filter Out Inactive SSH Servers & Projects in Project Explorer and Open Folder Modal)

## 1. 任务背景与目标

在具有多个 SSH 服务器配置或并发连接时，用户希望在主工作区（Project Explorer 待选项目界面）以及“选择远程项目”弹窗（OpenFolderModal）中，严格移除所有未激活的 SSH 服务器及其项目，仅展示当前处于激活状态（Active）的服务器及其专属项目。

服务器的激活与切换统一收敛在左侧侧边栏【SSH SERVERS】（ServerManager）中进行，其他项目选择与浏览场景遵循单一活动上下文原则，避免多服务器混杂展示导致的认知负荷与误操作。

---

## 2. 改造方案

1. **`src/components/Sidebar/ProjectExplorer/ProjectExplorer.tsx`**:
   - 彻底移除 `!rootPath` 时遍历渲染 `serversList` 所有服务器及其他非激活服务器项目的逻辑；
   - 若当前无已激活服务器（`!activeServerId || !activeMeta`），展示规范的未激活空状态引导卡片，一键导航至 `SSH SERVERS` 面板；
   - 若已有激活服务器，仅渲染该激活服务器的状态、默认/主目录快速入口、主动作按钮（打开远程项目）及属于该服务器的最近项目列表；
   - `handleOpenModalForServer` 仅传入当前激活服务器 ID，无激活时引导至 `SSH SERVERS`。

2. **`src/components/Sidebar/ProjectExplorer/OpenFolderModal.tsx`**:
   - 移除顶部面向所有已配置服务器的多服务器网格选择器，改为仅展示当前激活服务器（Active Server）卡片与状态；
   - 若无激活服务器，阻断目录浏览并提示前往 `SSH SERVERS` 激活；
   - Tab 2“最近项目看板”严格过滤 `recentProjects`，仅渲染属于当前已激活服务器的最近项目，彻底隔离其他服务器的项目历史。

3. **`src/components/Sidebar/ServerManager/ServerManager.tsx` & `src/stores/fileTreeStore.ts`**:
   - 在 `ServerManager` 点击“Set Active (激活)”或“Open Project”时，确保可靠调用 `setActiveServerId(srv.id)`；
   - 在 `fileTreeStore.switchServer` 中同步设置 `setActiveServerId`，确保激活服务器状态全局强一致。

---

## 3. 验收标准

1. 配置多个 SSH 服务器时，进入 Project Explorer（无打开工作区状态）仅能看到已激活的服务器与其专属项目，未激活的服务器被完全移除；
2. 打开“选择远程项目”弹窗（OpenFolderModal）时，顶部不再显示未激活服务器，最近项目看板也仅展示该激活服务器的项目；
3. 未激活任何服务器时，两个界面均清晰提示并在点击后直接跳转至 `SSH SERVERS` 面板；
4. 在 `SSH SERVERS` 切换激活后，Project Explorer 与 OpenFolderModal 同步切换为新激活服务器；
5. `cargo test --manifest-path src-tauri/Cargo.toml` 100% 通过；
6. `pnpm run build` 静态类型检查与生产打包 0 错误。
