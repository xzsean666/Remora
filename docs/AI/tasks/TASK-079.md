# TASK-079: 左侧文件浏览多选 (Shift/Ctrl+Click) 与右键复制到本地系统剪贴板 (File Explorer Multi-Selection & Copy to Local OS Clipboard)

## 1. 任务背景与目标

用户在左侧文件浏览（Project Explorer）中提出两项核心操作体验需求：
1. **文件树多选支持**: 支持通过 Shift + 鼠标左键实现连续区间多选，并兼顾 Ctrl/Cmd + 鼠标左键进行离散点选切换，同时保持选中状态的直观视觉高亮与操作聚合；
2. **复制到本地系统剪贴板并在本地粘贴**: 在右键菜单中增加“复制 (Copy)”功能（快捷键 `Ctrl+C`），将远端选中的文件或文件夹下载并注入到宿主机本地操作系统剪贴板（Windows `CF_HDROP` / macOS `NSPasteboard` / Linux `text/uri-list`），使得用户可以在本地资源管理器（Windows Explorer、macOS Finder、Linux 文件管理器或桌面）直接按 `Ctrl+V` 粘贴；同时在 Remora 内部亦支持远程文件夹间的直接粘贴。

---

## 2. 当前行为分析

1. **单选限制**: `src/stores/fileTreeStore.ts` 仅维护单个 `selectedPath: string | null`，点击文件节点即覆盖单个选中项，无法按住 Shift 划选区间或按住 Ctrl 点选多个文件。
2. **右键菜单缺少复制文件功能**: `src/components/Sidebar/ContextMenu.tsx` 仅提供了“复制路径 (Copy Path)”、“复制相对路径 (Copy Relative Path)”和“粘贴 (Paste)”，没有提供“复制 (Copy)”文件选项。
3. **剪贴板单向限制**: 之前 TASK-065 支持从本地系统剪贴板粘贴图片和本地文件到远端服务器，但缺少将远端文件复制到宿主机操作系统原生剪贴板以便本地粘贴的反向通道。

---

## 3. 详细设计与实现方案

### 3.1 状态层设计 (`src/stores/fileTreeStore.ts`)
- 新增 `selectedPaths: string[]`（当前选中的全部路径数组）；
- 新增 `lastSelectedPath: string | null`（Shift 区间选择的基准锚点）；
- 新增 `clipboard: { serverId: string; items: Array<{ path: string; name: string; isDir: boolean }>; op: "copy" } | null`（记录当前复制的远端文件对象）；
- 新增 `selectItem(path, { shiftKey, ctrlKey, metaKey, visiblePaths })`:
  - 若 `shiftKey` 且存在有效 `lastSelectedPath` 与 `visiblePaths`，计算当前可视扁平列表中两者索引，选取 `[minIdx, maxIdx]` 的全部节点；保留初始锚点 `lastSelectedPath`；
  - 若 `ctrlKey` 或 `metaKey`，切换当前节点的选中状态（已选则剔除，未选则追加）；更新锚点；
  - 否则普通单选，重置 `selectedPaths = [path]` 并更新锚点；
- 保持 `selectedPath` 与 `selectedPaths[0] || null` 实时兼容同步。

### 3.2 扁平可视树路径收集 (`ProjectExplorer.tsx`)
- 导出 `getVisibleTreePaths(rootPath, tree, expandedPaths, filterQuery)` 算法：
  - 按前序遍历遍历当前已展开的可视节点树，过滤掉不符合搜索筛选的项目，生成有序的扁平可视路径数组；
  - 为 Shift 范围选取提供准确的可视顺序。

### 3.3 交互层改造 (`FileTreeNode.tsx`, `ContextMenu.tsx`, `ProjectExplorer.tsx`)
- `FileTreeNode`:
  - `isSelected = selectedPaths.includes(entry.path)`，多选项统一使用 `bg-vscode-selected text-white` 呈现清晰高亮；
  - 点击时传递 `visiblePaths`、`e.shiftKey`、`e.ctrlKey`、`e.metaKey` 至 `selectItem`；
  - 右键时若右击项已在多选中，则保留全部多选，打开上下文菜单；若不在多选中，则单选该项并打开菜单；
  - 快捷键支持：在文件树内按 `Ctrl+C` / `Cmd+C` 触发复制所选项；
- `ContextMenu`:
  - 增加 `onCopy` 回调和 `selectedCount` 数量；
  - 渲染 `Copy (复制)`（单选）或 `Copy (复制 N 项)`（多选），附带 `Ctrl+C` 快捷键标签；
  - 多选时自动升级“下载”、“删除”、“复制路径”为多项聚合文案。

### 3.4 后端复制到本地剪贴板命令 (`src-tauri/src/lib.rs`)
- 新增 `copy_remote_files_to_clipboard(server_id, paths)`:
  - 确保 SSH 连接正常；
  - 获取本地专属暂存目录 `~/Downloads/Remora/.clipboard_staging`；
  - 使用传输专用会话对选中的远端文件/文件夹进行极速分块流式下载（采用 128KB 分块及自适应微节流，保障终端不断线）；
  - 在非 Android 环境下，调用 `arboard::Clipboard::new()?.set().file_list(&staged_paths)` 将本地路径注入操作系统原生剪贴板；
  - 跨端兼容：在 Android 环境下提供安全桩函数以规避 arboard 条件编译限制；
- 新增 `remote_copy_items(server_id, source_paths, target_dir)`:
  - 远端服务器内同服直接执行 `cp -r` 极速完成远端文件复制。

---

## 4. 验收标准

1. **Shift 区间多选**: 点击任意文件后，按住 Shift 点击下方或上方的另一文件，两者之间的所有可见节点全部被准确选中并高亮显示；
2. **Ctrl/Cmd 点选**: 按住 Ctrl/Cmd 点击任意文件，可独立添加或反选该文件，不影响其他已选文件；
3. **右键复制菜单**: 选中一个或多个文件后右击，出现“Copy (复制)”或“Copy (复制 N 项)”菜单项；在文件浏览器区域按 `Ctrl+C` 亦可触发；
4. **注入本地系统剪贴板**: 点击复制后弹出 Toast 反馈，文件被流式下载至本地暂存区，并成功调用原生剪贴板 API；
5. **本地粘贴 (Ctrl+V)**: 在宿主机操作系统原生文件管理器（Windows 资源管理器、macOS 访达、Linux 文件管理器）或桌面按 `Ctrl+V`，能够成功粘贴复制的文件；
6. **远端粘贴与兼容性**: 在 Remora 内部右击目录选择“Paste (粘贴)”亦可将复制的文件粘贴至目标目录；
7. **构建与测试**: 前端 TypeScript 编译无错误，后端全部单元测试和 Android 条件编译通过。
