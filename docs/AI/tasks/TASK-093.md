# TASK-093: 桌面端低功耗与 Linux WebKitGTK 待机/多窗口 CPU 占用深度优化

## 1. 任务背景与目标

在 Linux 桌面端（Tauri 2 + WebKitGTK）同时开启多个 Remora 窗口并连接远程服务器时，所有窗口共享同一个 GTK UI 主进程，且 Linux X11/GNOME 下窗口最小化不会自动暂停 WebKitGTK 的 CSS 动画、终端光标闪烁和 `document.visibilityState` 轮询。这会导致：
- 静态连接指示灯的无限 `animate-pulse` / `animate-ping` 持续以 60fps 向 GTK 主线程提交合成帧；
- 非激活窗口和后台终端 Tab 仍然持续触发 DOM 光标闪烁重绘；
- `serverOverviewStore` 的 5 秒概览轮询与 `StatusBar` 的 15 秒 RTT 测速在最小化后仍继续触发前后端交互。

本任务目标是在**完全不影响正常使用体验、终端 I/O 与后台通道**的前提下，全面治理待机与多窗口叠加 CPU 占用。

---

## 2. 核心实现

1. **窗口前台与聚焦感知 (`src/stores/windowActivityStore.ts`, `src/App.tsx`, `src/index.css`)**:
   - 新增 `useWindowActivityStore` 统一维护 `isWindowFocused`、`isWindowMinimized` 与 `isPageVisible`，并通过 `isWindowForeground` 判定窗口是否实际处于可见非最小化状态。
   - 在 `App.tsx` 接入 Tauri `getCurrentWebviewWindow()` 的 `onFocusChanged`、`onResized`（校验 `isMinimized()`）以及浏览器 `focus` / `blur` / `visibilitychange` 事件，最小化恢复或重新聚焦时触发 `handleResume()`。
   - 窗口最小化或不可见时自动在 `:root` 设置 `data-window-background="true"`，配合 `src/index.css` 规则全局暂停 CSS 动画（`animation-play-state: paused !important`）。
2. **清除主界面常驻无限 CSS 动画 (`StatusBar.tsx`, `PortForwardPanel.tsx`, `MobileOverviewBar.tsx`, `ServerOverviewModal.tsx`)**:
   - 将已连接/活跃状态的绿色指示点从无限 `animate-pulse` / `animate-ping` 调整为与 `TerminalTabBar`、`ProjectExplorer` 一致的静态指示点，保留 `connecting` / `reconnecting` / `loading` 过渡态动画。
3. **自适应服务概览与 RTT 轮询 (`src/stores/serverOverviewStore.ts`, `src/components/StatusBar/StatusBar.tsx`)**:
   - 新增 `getOverviewPollIntervalMs`：概览弹窗打开时保持 **5s** 实时刷新；仅状态栏常驻时前台聚焦为 **15s**、未聚焦但可见为 **30s**；最小化或隐藏时**完全暂停**，并在恢复可见/打开弹窗且数据过期时立即静默补刷。
   - `StatusBar` 的 `pingSshServer` 同样在前台聚焦保持 **15s**、未聚焦降为 **30s**、最小化/隐藏时暂停，恢复前台后按节流阈值即时补测。
4. **终端按需光标闪烁与设置开关 (`src/components/Terminal/XtermView.tsx`, `src/stores/settingsStore.ts`, `src/App.tsx`)**:
   - 在 `settingsStore` 新增 `terminalCursorBlink`（默认 `true`）并在侧边栏设置面板提供「终端光标闪烁 (Terminal Cursor Blink)」开关。
   - `XtermView` 仅在 `terminalCursorBlink && isWindowFocused && isWindowForeground && isActive && (!isMobile || mobileTab === "terminal")` 时启用 `term.options.cursorBlink`，失焦、最小化或后台 Tab 自动停止闪烁重绘，不触发 `fitAddon.fit()` 重排也不影响终端输出接收。

---

## 3. 修改与创建文件

- **创建文件**:
  - `src/stores/windowActivityStore.ts`
  - `docs/AI/tasks/TASK-093.md`
- **修改文件**:
  - `src/index.css`
  - `src/App.tsx`
  - `src/stores/settingsStore.ts`
  - `src/stores/serverOverviewStore.ts`
  - `src/components/StatusBar/StatusBar.tsx`
  - `src/components/StatusBar/ServerOverviewModal.tsx`
  - `src/components/Layout/MobileOverviewBar.tsx`
  - `src/components/Sidebar/PortForward/PortForwardPanel.tsx`
  - `src/components/Terminal/XtermView.tsx`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 4. 验证结果

- `pnpm test`: 通过（5 个测试文件，45 个测试用例全部通过，含 `settingsStore`、`windowActivityStore` 与 `serverOverviewStore` 自适应轮询及最小化暂停/恢复单元测试）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`tsc && vite build` 生产构建成功，退出码 0）。
