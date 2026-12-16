import { useEffect, useState, useRef } from "react";
import { AlertTriangle, CheckCircle2, FileCode, Loader2, TerminalSquare, XCircle } from "lucide-react";
import { ActivityBar } from "./components/ActivityBar/ActivityBar";
import { SidebarContainer } from "./components/Sidebar/SidebarContainer";
import { Splitter } from "./components/Layout/Splitter";
import { StatusBar } from "./components/StatusBar/StatusBar";
import { ProjectExplorer } from "./components/Sidebar/ProjectExplorer/ProjectExplorer";
import { ServerManager } from "./components/Sidebar/ServerManager/ServerManager";
import { EditorArea } from "./components/Editor/EditorArea";
import { TerminalPanel } from "./components/Terminal/TerminalPanel";
import { TransferPanel } from "./components/Sidebar/TransferManager/TransferPanel";
import { QuickInputPanel } from "./components/Sidebar/QuickInput/QuickInputPanel";
import { MobileTabBar } from "./components/Layout/MobileTabBar";
import { MobileOverviewBar } from "./components/Layout/MobileOverviewBar";
import { ServerOverviewModal } from "./components/StatusBar/ServerOverviewModal";
import { HostKeyModal } from "./components/Sidebar/ServerManager/HostKeyModal";
import { ConflictModal } from "./components/Editor/ConflictModal";
import { UnsavedChangesModal } from "./components/Editor/UnsavedChangesModal";
import { GitPanel } from "./components/Sidebar/Git/GitPanel";
import { SearchPanel } from "./components/Sidebar/Search/SearchPanel";
import { PortForwardPanel } from "./components/Sidebar/PortForward/PortForwardPanel";
import { QuickOpenModal } from "./components/Common/QuickOpenModal";
import { useLayoutStore } from "./stores/layoutStore";
import { useEditorStore } from "./stores/editorStore";
import { useFileTreeStore } from "./stores/fileTreeStore";
import { useConnectionStore } from "./stores/connectionStore";
import { useTerminalStore } from "./stores/terminalStore";
import { useServerOverviewStore } from "./stores/serverOverviewStore";
import { useHostKeyStore } from "./stores/hostKeyStore";
import { useGitStore } from "./stores/gitStore";
import { useTransferStore } from "./stores/transferStore";
import { useSettingsStore, type TerminalCursorStyle } from "./stores/settingsStore";
import { useForwardStore } from "./stores/forwardStore";
import { useWindowActivityStore } from "./stores/windowActivityStore";
import {
  createNewWindow,
  checkUpdate,
  installUpdate,
  formatErrorMessage,
  isAuxiliaryWindowAsync,
  isRunningInTauri,
  safeInvoke,
  setAppWindowTitle,
  type UpdateInfo,
} from "./utils/tauriBridge";
import { getVersion } from "@tauri-apps/api/app";
import { initMobileKeyboardAutoScroll } from "./utils/mobileKeyboard";
import { showClipboardToast, subscribeClipboardToast, type ClipboardToastVariant } from "./utils/clipboard";

export default function App() {
  const {
    sidebarWidth,
    setSidebarWidth,
    terminalHeight,
    setTerminalHeight,
    isSidebarOpen,
    isTerminalOpen,
    setTerminalOpen,
    isEditorOpen,
    toggleEditor,
    setEditorOpen,
    activeSidebarTab,
    toggleSidebarTab,
    initFromPreferences,
    resetLayout,
    isMobile,
    setIsMobile,
    mobileTab,
    setMobileTab,
  } = useLayoutStore();

  const { currentServerId, rootPath, loadRecentProjects } = useFileTreeStore();
  const { openFile } = useEditorStore();
  const { initListener } = useConnectionStore();
  const { initTerminalListener } = useTerminalStore();

  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [manualCheckMsg, setManualCheckMsg] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>(
    import.meta.env.VITE_APP_VERSION || "0.1.39"
  );
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  const [quickOpenState, setQuickOpenState] = useState<{
    open: boolean;
    prefix: "" | ">" | "@";
  }>({ open: false, prefix: "" });

  const settings = useSettingsStore();

  // Global Clipboard Toast
  const [clipboardToast, setClipboardToast] = useState<{
    message: string;
    variant: ClipboardToastVariant;
  } | null>(null);
  const clipboardToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return subscribeClipboardToast((msg, duration = 1800, variant = "success") => {
      if (clipboardToastTimerRef.current) clearTimeout(clipboardToastTimerRef.current);
      setClipboardToast({ message: msg, variant });
      clipboardToastTimerRef.current = setTimeout(() => {
        setClipboardToast(null);
        clipboardToastTimerRef.current = null;
      }, duration);
    });
  }, []);

  useEffect(() => {
    loadRecentProjects();

    if (isRunningInTauri()) {
      getVersion()
        .then((ver) => {
          if (ver) setAppVersion(ver);
        })
        .catch(() => {});
      safeInvoke<string | null>("get_startup_warning")
        .then((warning) => {
          if (warning) setStartupWarning(warning);
        })
        .catch(() => {});
    }

    const setupWindowAndWorkspace = async () => {
      const isAuxiliary = await isAuxiliaryWindowAsync();
      await initFromPreferences({ isAuxiliary });
      await useSettingsStore.getState().initSettings();
      if (!isAuxiliary) {
        await useFileTreeStore.getState().restoreLastWorkspace();
      } else {
        console.info("[Remora] Auxiliary / New window detected: initializing clean empty workspace with Explorer sidebar (VS Code style).");
        setAppWindowTitle("Remora");
      }
    };
    setupWindowAndWorkspace();

    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
    };
    handleResize();
    window.addEventListener("resize", handleResize);

    let unlistenConn: (() => void) | null = null;
    let unlistenTerm: (() => void) | null = null;
    let unlistenTransfer: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;
    let unlistenWinResize: (() => void) | null = null;
    let isMounted = true;

    initListener().then((u) => {
      unlistenConn = u;
    });
    initTerminalListener().then((u) => {
      unlistenTerm = u;
    });
    useTransferStore.getState().fetchTransfers();
    useTransferStore.getState().listenProgress().then((u) => {
      unlistenTransfer = u;
    });

    if (isRunningInTauri()) {
      import("@tauri-apps/api/webviewWindow")
        .then(({ getCurrentWebviewWindow }) => {
          const win = getCurrentWebviewWindow();
          let allowDestroy = false;
          let closeConfirmInFlight = false;
          win.onCloseRequested(async (event) => {
            if (allowDestroy) return;
            const dirtyCount = useEditorStore.getState().tabs.filter((t) => t.isDirty).length;
            if (dirtyCount === 0) return;
            event.preventDefault();
            if (closeConfirmInFlight) return;
            closeConfirmInFlight = true;
            try {
              const ok = await useEditorStore
                .getState()
                .confirmDiscardOrSaveAll(
                  "退出前保存未保存的文件？",
                  `当前有 ${dirtyCount} 个文件尚未保存到远程服务器，退出将会丢失更改。`
                );
              if (ok) {
                allowDestroy = true;
                try {
                  await win.destroy();
                } catch (err) {
                  console.error("[Remora] win.destroy failed, falling back to win.close:", err);
                  await win.close().catch(() => {});
                }
              }
            } finally {
              closeConfirmInFlight = false;
            }
          }).then((unlisten) => {
            if (!isMounted) {
              unlisten();
              return;
            }
            unlistenClose = unlisten;
          }).catch(() => {});

          win.isMinimized()
            .then((minimized) => {
              if (isMounted) {
                useWindowActivityStore.getState().setWindowMinimized(minimized);
              }
            })
            .catch(() => {});

          win.onFocusChanged(({ payload: focused }) => {
            const act = useWindowActivityStore.getState();
            act.setWindowFocused(focused);
            if (focused) {
              win.isMinimized()
                .then((minimized) => act.setWindowMinimized(minimized))
                .catch(() => {});
              void handleResume();
            }
          }).then((unlisten) => {
            if (!isMounted) {
              unlisten();
              return;
            }
            unlistenFocus = unlisten;
          }).catch(() => {});

          win.onResized(() => {
            win.isMinimized()
              .then((minimized) => {
                const act = useWindowActivityStore.getState();
                const wasMinimized = act.isWindowMinimized;
                act.setWindowMinimized(minimized);
                if (wasMinimized && !minimized) {
                  void handleResume();
                }
              })
              .catch(() => {});
          }).then((unlisten) => {
            if (!isMounted) {
              unlisten();
              return;
            }
            unlistenWinResize = unlisten;
          }).catch(() => {});
        })
        .catch(() => {});
    }

    // Global keyboard shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inTerminal = Boolean(
        target?.closest(".xterm") || target?.closest("[data-terminal-container]")
      );
      const isMod = e.ctrlKey || e.metaKey;

      if (isMod && e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "n") {
          e.preventDefault();
          createNewWindow();
        } else if (k === "p") {
          e.preventDefault();
          setQuickOpenState((prev) =>
            prev.open && prev.prefix === ">"
              ? { open: false, prefix: ">" }
              : { open: true, prefix: ">" }
          );
        } else if (k === "o") {
          e.preventDefault();
          setQuickOpenState((prev) =>
            prev.open && prev.prefix === "@"
              ? { open: false, prefix: "@" }
              : { open: true, prefix: "@" }
          );
        } else if (k === "k") {
          e.preventDefault();
          toggleSidebarTab("snippets");
        } else if (k === "f") {
          e.preventDefault();
          if (inTerminal) {
            window.dispatchEvent(new CustomEvent("remora:open-terminal-search"));
          } else {
            toggleSidebarTab("search");
          }
        } else if (k === "e") {
          e.preventDefault();
          toggleSidebarTab("explorer");
        } else if (k === "g") {
          e.preventDefault();
          toggleSidebarTab("git");
        } else if (k === "s") {
          e.preventDefault();
          toggleSidebarTab("servers");
        } else if (k === "t") {
          e.preventDefault();
          toggleSidebarTab("transfers");
        }
      } else if (isMod && e.altKey && !e.shiftKey) {
        if (e.key.toLowerCase() === "e") {
          e.preventDefault();
          toggleEditor();
        }
      } else if (isMod && !e.altKey && !e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === "p") {
          e.preventDefault();
          setQuickOpenState((prev) =>
            prev.open && prev.prefix === ""
              ? { open: false, prefix: "" }
              : { open: true, prefix: "" }
          );
        } else if (e.key === "`" || e.code === "Backquote") {
          e.preventDefault();
          useLayoutStore.getState().toggleTerminal();
        } else if (k === "b" && !inTerminal) {
          e.preventDefault();
          useLayoutStore.getState().toggleSidebar();
        } else if (k === "w" && !inTerminal) {
          const { activeTabKey, closeTab } = useEditorStore.getState();
          const { isEditorOpen: editorVisible } = useLayoutStore.getState();
          if (editorVisible && activeTabKey) {
            e.preventDefault();
            closeTab(activeTabKey);
          }
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    const handleOpenQuickOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<{ prefix?: "" | ">" | "@" }>).detail;
      setQuickOpenState({ open: true, prefix: detail?.prefix ?? "" });
    };
    window.addEventListener("remora:open-quick-open", handleOpenQuickOpen);

    // Auto-sync connection and auto-heal disconnected active terminal and workspace upon app focus / foreground resume
    let lastResumeTime = 0;
    let lastFileTreeResumeTime = 0;
    const handleResume = async () => {
      const now = Date.now();
      if (now - lastResumeTime < 1500) return;
      lastResumeTime = now;

      await useConnectionStore.getState().syncConnectionStates();

      const hasHostKeyChallenge = Boolean(useHostKeyStore.getState().challenge);

      // 1. Auto-heal workspace server connection and refresh directory
      const { currentServerId, rootPath, refreshPath } = useFileTreeStore.getState();
      const connStore = useConnectionStore.getState();
      if (currentServerId && rootPath) {
        const srvStatus = connStore.serverStates[currentServerId] || "disconnected";
        const srvError = connStore.serverDetails[currentServerId]?.error || "";
        const isSecurityBlocked = hasHostKeyChallenge || srvError.includes("HOST_KEY_");
        const shouldAutoReconnect =
          !isSecurityBlocked && (srvStatus === "disconnected" || srvStatus === "failed");

        if (shouldAutoReconnect) {
          console.info("[Remora] Foreground resume: auto-recovering workspace server", currentServerId);
          try {
            await connStore.reconnect(currentServerId);
          } catch (e) {
            console.warn("[Remora] Failed to reconnect workspace server on resume:", e);
          }
        }
        // Only refresh directory tree if connected and connection was recovered or at least 30s has passed.
        // Always pass silent: true to prevent UI Loader2 flickering when switching windows to copy/paste!
        if (
          useConnectionStore.getState().isServerConnected(currentServerId) &&
          (shouldAutoReconnect || now - lastFileTreeResumeTime > 30000)
        ) {
          lastFileTreeResumeTime = now;
          refreshPath(rootPath, true).catch(() => {});
          useGitStore.getState().fetchStatus(currentServerId, rootPath).catch(() => {});
        }
      }

      // 2. Auto-heal disconnected active terminal (avoid racing active connect/reconnecting or host key modal)
      const { sessions, activeSessionId, reconnectSession } = useTerminalStore.getState();
      const active = sessions.find((s) => s.id === activeSessionId);
      if (active && active.status === "disconnected" && !hasHostKeyChallenge) {
        const latestConn = useConnectionStore.getState();
        const activeSrvStatus = latestConn.serverStates[active.serverId] || "disconnected";
        const activeSrvErr = latestConn.serverDetails[active.serverId]?.error || "";
        if (
          activeSrvStatus !== "connecting" &&
          activeSrvStatus !== "reconnecting" &&
          !activeSrvErr.includes("HOST_KEY_")
        ) {
          console.info("[Remora] Foreground resume: auto-recovering disconnected terminal", active.id);
          reconnectSession(active.id);
        }
      }

      // 3. Refresh active clean editor tab if its server is connected
      const connState = useConnectionStore.getState();
      const editorState = useEditorStore.getState();
      const activeEditorTab = editorState.tabs.find(
        (t) => `${t.serverId}::${t.path}` === editorState.activeTabKey
      );
      if (
        activeEditorTab &&
        activeEditorTab.fileType !== "diff" &&
        !activeEditorTab.isDirty &&
        connState.isServerConnected(activeEditorTab.serverId)
      ) {
        void editorState.reloadTab(activeEditorTab.path, activeEditorTab.serverId, {
          force: false,
          silent: true,
        });
      }

      // 4. Refresh server overview if connected
      if (connState.activeServerId && connState.status === "connected") {
        useServerOverviewStore.getState().fetchOverview(connState.activeServerId, true);
      }
    };

    const handleWindowFocus = () => {
      useWindowActivityStore.getState().setWindowFocused(true);
      void handleResume();
    };

    const handleWindowBlur = () => {
      useWindowActivityStore.getState().setWindowFocused(false);
    };

    const handleVisibilityChange = () => {
      const visible = document.visibilityState !== "hidden";
      useWindowActivityStore.getState().setPageVisible(visible);
      if (visible) {
        void handleResume();
      }
    };

    useWindowActivityStore
      .getState()
      .setPageVisible(typeof document === "undefined" ? true : document.visibilityState !== "hidden");

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("blur", handleWindowBlur);

    // Initialize mobile soft keyboard auto-scroll avoidance engine
    const cleanupKeyboard = initMobileKeyboardAutoScroll();

    // Auto-check for updates 3s after startup
    const timer = setTimeout(() => {
      checkUpdate()
        .then((info) => {
          if (info && info.available) {
            setUpdateInfo(info);
          }
        })
        .catch(() => {});
    }, 3000);

    return () => {
      isMounted = false;
      cleanupKeyboard();
      if (unlistenConn) unlistenConn();
      if (unlistenTerm) unlistenTerm();
      if (unlistenTransfer) unlistenTransfer();
      if (unlistenClose) unlistenClose();
      if (unlistenFocus) unlistenFocus();
      if (unlistenWinResize) unlistenWinResize();
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("remora:open-quick-open", handleOpenQuickOpen);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("blur", handleWindowBlur);
      clearTimeout(timer);
    };
  }, [initFromPreferences, initListener, initTerminalListener, loadRecentProjects, setIsMobile, toggleSidebarTab]);

  const { status: connStatus, activeServerId } = useConnectionStore();

  // Manage server overview 5s polling & port forwards based on active connection status
  useEffect(() => {
    if (connStatus === "connected" && activeServerId) {
      useServerOverviewStore.getState().startPolling(activeServerId);
      useForwardStore.getState().fetchForwards(activeServerId);
    } else {
      useServerOverviewStore.getState().stopPolling();
    }
  }, [connStatus, activeServerId]);

  const renderSidebarContent = () => (
    <SidebarContainer>
      {activeSidebarTab === "explorer" && (
        <ProjectExplorer
          onOpenFile={(path, isPreview) => {
            if (currentServerId) {
              setEditorOpen(true);
              openFile(currentServerId, path, isPreview);
              if (isMobile) {
                setMobileTab("editor");
              }
            }
          }}
        />
      )}
      {activeSidebarTab === "search" && <SearchPanel />}
      {activeSidebarTab === "git" && <GitPanel />}
      {activeSidebarTab === "ports" && <PortForwardPanel />}
      {activeSidebarTab === "servers" && <ServerManager />}
      {activeSidebarTab === "snippets" && <QuickInputPanel />}
      {activeSidebarTab === "transfers" && <TransferPanel />}
      {activeSidebarTab === "settings" && (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-3 text-xs text-vscode-text">
          <div className="p-3 bg-vscode-bg/60 border border-vscode-border rounded-lg flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-vscode-textBright text-xs">编辑器与终端 (Editor & Terminal)</span>
              <button
                onClick={() => settings.resetSettings()}
                className="text-[11px] text-vscode-textMuted hover:text-vscode-textBright transition-colors"
              >
                恢复默认
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <label className="flex flex-col gap-1">
                <span className="text-vscode-textMuted">编辑器字号 ({settings.editorFontSize}px)</span>
                <input
                  type="range"
                  min={10}
                  max={22}
                  value={settings.editorFontSize}
                  onChange={(e) => settings.updateSettings({ editorFontSize: Number(e.target.value) })}
                  className="accent-vscode-accent"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-vscode-textMuted">Tab 缩进宽度</span>
                <select
                  value={settings.editorTabSize}
                  onChange={(e) => settings.updateSettings({ editorTabSize: Number(e.target.value) === 4 ? 4 : 2 })}
                  className="px-2 py-1 bg-vscode-input border border-vscode-border rounded text-vscode-textBright text-[11px]"
                >
                  <option value={2}>2 Spaces</option>
                  <option value={4}>4 Spaces</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-vscode-textMuted">终端字号 ({settings.terminalFontSize}px)</span>
                <input
                  type="range"
                  min={10}
                  max={22}
                  value={settings.terminalFontSize}
                  onChange={(e) => settings.updateSettings({ terminalFontSize: Number(e.target.value) })}
                  className="accent-vscode-accent"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-vscode-textMuted">终端光标样式</span>
                <select
                  value={settings.terminalCursorStyle}
                  onChange={(e) => settings.updateSettings({ terminalCursorStyle: e.target.value as TerminalCursorStyle })}
                  className="px-2 py-1 bg-vscode-input border border-vscode-border rounded text-vscode-textBright text-[11px]"
                >
                  <option value="bar">竖线 (Bar)</option>
                  <option value="block">方块 (Block)</option>
                  <option value="underline">下划线 (Underline)</option>
                </select>
              </label>
            </div>
            <label className="flex items-center justify-between text-[11px]">
              <span className="text-vscode-textMuted">终端回滚行数 (Scrollback)</span>
              <input
                type="number"
                min={1000}
                max={50000}
                step={1000}
                value={settings.terminalScrollback}
                onChange={(e) => settings.updateSettings({ terminalScrollback: Number(e.target.value) })}
                className="w-24 px-2 py-0.5 bg-vscode-input border border-vscode-border rounded text-vscode-textBright text-right font-mono"
              />
            </label>
            <div className="flex flex-col gap-1.5 pt-1 border-t border-vscode-border/40 text-[11px]">
              <label className="flex items-center justify-between cursor-pointer">
                <span>自动折行 (Word Wrap)</span>
                <input
                  type="checkbox"
                  checked={settings.editorWordWrap}
                  onChange={(e) => settings.updateSettings({ editorWordWrap: e.target.checked })}
                  className="accent-vscode-accent"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>显示空白字符 (Show Whitespace)</span>
                <input
                  type="checkbox"
                  checked={settings.editorShowWhitespace}
                  onChange={(e) => settings.updateSettings({ editorShowWhitespace: e.target.checked })}
                  className="accent-vscode-accent"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>保存时修剪行尾空格 (Trim Trailing Whitespace)</span>
                <input
                  type="checkbox"
                  checked={settings.editorTrimTrailingOnSave}
                  onChange={(e) => settings.updateSettings({ editorTrimTrailingOnSave: e.target.checked })}
                  className="accent-vscode-accent"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>终端光标闪烁 (Terminal Cursor Blink)</span>
                <input
                  type="checkbox"
                  checked={settings.terminalCursorBlink}
                  onChange={(e) => settings.updateSettings({ terminalCursorBlink: e.target.checked })}
                  className="accent-vscode-accent"
                />
              </label>
            </div>
          </div>

          <div className="p-3 bg-vscode-bg/60 border border-vscode-border rounded-lg flex flex-col gap-2">
            <span className="font-semibold text-vscode-textBright text-xs">Layout & Panels</span>
            <p className="text-[11px] text-vscode-textMuted leading-relaxed">
              Reset sidebar width and terminal panel height to default dimensions.
            </p>
            <button
              onClick={resetLayout}
              className="mt-1 px-3 py-1.5 bg-vscode-selected text-white rounded hover:brightness-110 transition-all text-xs w-fit"
            >
              Reset Layout Defaults
            </button>
          </div>

          <div className="p-3 bg-vscode-bg/60 border border-vscode-border rounded-lg flex flex-col gap-2">
            <span className="font-semibold text-vscode-textBright text-xs">Software Updates</span>
            <p className="text-[11px] text-vscode-textMuted leading-relaxed">
              Check GitHub Releases for latest Remora updates.
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  setManualCheckMsg("Checking for updates...");
                  try {
                    const info = await checkUpdate();
                    if (info && info.available) {
                      setUpdateInfo(info);
                      setManualCheckMsg(`Update found: v${info.latest_version}`);
                    } else {
                      setManualCheckMsg(`Remora is up to date (v${appVersion})`);
                    }
                  } catch (err: any) {
                    setManualCheckMsg("Failed to check updates: " + formatErrorMessage(err));
                  }
                }}
                className="px-3 py-1.5 bg-vscode-hover text-vscode-textBright rounded border border-vscode-border hover:bg-vscode-selected hover:text-white transition-all text-xs w-fit"
              >
                Check for Updates
              </button>
              {manualCheckMsg && (
                <span className="text-[11px] text-vscode-textMuted">{manualCheckMsg}</span>
              )}
            </div>
          </div>

          <div className="p-3 bg-vscode-bg/60 border border-vscode-border rounded-lg flex flex-col gap-1.5 text-[11px] text-vscode-textMuted">
            <span className="font-semibold text-vscode-textBright text-xs mb-0.5">快捷键速查 (Shortcuts)</span>
            {[
              ["Ctrl+P", "快速搜索并打开文件"],
              ["Ctrl+Shift+P", "打开命令面板 (Command Palette)"],
              ["Ctrl+Shift+O", "跳转到当前文件符号 (Outline)"],
              ["Ctrl+G", "编辑器跳转到指定行号"],
              ["Ctrl+D", "选中下一个相同词 (多光标)"],
              ["Alt+Z", "切换编辑器自动折行"],
              ["Ctrl+F / Ctrl+Shift+F", "编辑器/终端内搜索 & 全局搜索"],
              ["Ctrl+S", "保存当前远程文件"],
              ["Ctrl+W", "关闭当前编辑器标签"],
              ["Ctrl+B", "折叠 / 展开侧边栏"],
              ["Ctrl+`", "显示 / 隐藏底部终端"],
              ["Ctrl+Alt+E", "显示 / 隐藏编辑器区域"],
              ["Ctrl+E", "切换 Markdown / CSV 视图"],
              ["Ctrl+Shift+E / G", "资源管理器 / Git"],
              ["Ctrl+Shift+S / K / T", "服务器 / 快捷命令 / 传输列表"],
              ["Ctrl+Shift+N", "新建 Remora 窗口"],
              ["F2 / Delete", "文件树重命名 / 移至回收站"],
            ].map(([key, desc]) => (
              <div key={key} className="flex items-center justify-between gap-2 py-0.5">
                <span className="truncate">{desc}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-vscode-sidebar border border-vscode-border font-mono text-[10px] text-vscode-textBright flex-shrink-0">
                  {key}
                </kbd>
              </div>
            ))}
          </div>

          <div className="p-3 bg-vscode-bg/60 border border-vscode-border rounded-lg flex flex-col gap-1.5 text-[11px] text-vscode-textMuted">
            <span className="font-semibold text-vscode-textBright text-xs">About Remora</span>
            <p>Version: {appVersion}</p>
            <p>Stack: Tauri 2 + Rust + React + CM6 + xterm.js</p>
          </div>
        </div>
      )}
    </SidebarContainer>
  );

  return (
    <div className="flex flex-col h-full max-h-[100dvh] w-screen overflow-hidden bg-vscode-bg text-vscode-text select-none">
      {/* Storage / Security Startup Warning Banner */}
      {startupWarning && (
        <div className="bg-amber-950/90 px-4 py-1.5 flex items-center justify-between gap-2 text-xs border-b border-amber-500/40 text-amber-200 z-50 flex-shrink-0">
          <span className="truncate">{startupWarning}</span>
          <button
            type="button"
            onClick={() => setStartupWarning(null)}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-100 text-[11px] flex-shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Update Available Notification Banner */}
      {updateInfo && (
        <div className="bg-vscode-selected px-4 py-1.5 flex items-center justify-between text-xs border-b border-vscode-border z-50 flex-shrink-0 animate-fadeIn">
          <div className="flex items-center gap-2 text-white">
            <span className="font-semibold">🚀 New Update Available:</span>
            <span>Version {updateInfo.latest_version} is available.</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={isUpdating}
              onClick={async () => {
                setIsUpdating(true);
                try {
                  await installUpdate();
                } catch (e: any) {
                  showClipboardToast("更新失败: " + formatErrorMessage(e), 4000, "error");
                  setIsUpdating(false);
                }
              }}
              className="px-2.5 py-0.5 bg-white text-vscode-selected font-medium rounded hover:bg-gray-100 transition-all text-xs disabled:opacity-50"
            >
              {isUpdating ? "Updating..." : "Upgrade & Restart"}
            </button>
            <button
              onClick={() => setUpdateInfo(null)}
              className="text-white/80 hover:text-white px-1.5 font-bold"
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {isMobile ? (
        <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden bg-vscode-bg relative">
          {/* Mobile Tab 1: Workspace (ActivityBar + Selected Sidebar View) */}
          <div
            className={`flex-1 flex flex-row min-h-0 overflow-hidden ${
              mobileTab === "workspace" ? "" : "hidden"
            }`}
          >
            <ActivityBar />
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              {renderSidebarContent()}
            </div>
          </div>

          {/* Mobile Tab 2: Editor */}
          <div
            className={`flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col ${
              mobileTab === "editor" ? "" : "hidden"
            }`}
          >
            <EditorArea />
          </div>

          {/* Mobile Tab 3: Terminal */}
          <div
            className={`flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col ${
              mobileTab === "terminal" ? "" : "hidden"
            }`}
          >
            <TerminalPanel />
          </div>
        </div>
      ) : (
        /* Desktop Multi-Panel Splitter Layout */
        <div className="flex-1 flex flex-row overflow-hidden min-h-0">
          {/* 1. Activity Bar */}
          <ActivityBar />

          {/* 2. Sidebar (Collapsible & Draggable) */}
          {isSidebarOpen && (
            <>
              {renderSidebarContent()}
              {/* Horizontal Splitter between Sidebar and Editor */}
              <Splitter
                direction="horizontal"
                onDrag={(delta) => setSidebarWidth(sidebarWidth + delta)}
              />
            </>
          )}

          {/* 3. Main Center + Bottom Panel Area */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-vscode-bg">
            {/* Editor Area */}
            {isEditorOpen && <EditorArea />}

            {/* Bottom Panel (Terminal / Output) */}
            {isTerminalOpen && (
              <>
                {/* Vertical Splitter between Editor and Bottom Panel */}
                {isEditorOpen && (
                  <Splitter
                    direction="vertical"
                    onDrag={(delta) => setTerminalHeight(terminalHeight - delta)}
                  />
                )}

                <div
                  style={isEditorOpen ? { height: `${terminalHeight}px` } : undefined}
                  className={`${
                    isEditorOpen ? "border-t border-vscode-border flex-shrink-0" : "flex-1 min-h-0"
                  } flex flex-col overflow-hidden`}
                >
                  <TerminalPanel />
                </div>
              </>
            )}

            {/* If both Editor and Terminal are closed */}
            {!isEditorOpen && !isTerminalOpen && (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
                <div className="max-w-sm p-6 rounded-xl border border-vscode-border/60 bg-vscode-sidebar/40 backdrop-blur-sm flex flex-col items-center gap-3 shadow-xl animate-in fade-in zoom-in-95 duration-150">
                  <span className="text-xs text-vscode-textMuted">所有工作区主面板已收起</span>
                  <div className="flex items-center gap-2 mt-1">
                    <button
                      onClick={() => setEditorOpen(true)}
                      className="px-3 py-1.5 rounded bg-vscode-activityBarActive text-white text-xs hover:brightness-110 transition-all font-medium flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <FileCode className="w-3.5 h-3.5" />
                      <span>打开文件展示</span>
                    </button>
                    <button
                      onClick={() => setTerminalOpen(true)}
                      className="px-3 py-1.5 rounded bg-vscode-hover text-vscode-textBright border border-vscode-border text-xs hover:bg-vscode-selected hover:text-white transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <TerminalSquare className="w-3.5 h-3.5" />
                      <span>打开终端面板</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mobile Overview Micro Bar */}
      {isMobile && <MobileOverviewBar />}

      {/* Mobile Navigation Tab Bar */}
      {isMobile && <MobileTabBar />}

      {/* Bottom Status Bar (Desktop only to prevent duplicate bars on mobile) */}
      {!isMobile && <StatusBar activePath={rootPath || undefined} />}

      {/* Server Overview Details Modal / Bottom Sheet */}
      <ServerOverviewModal />

      {/* SSH Host Key Verification Modal (TOFU) */}
      <HostKeyModal />

      {/* Editor Conflict & Unsaved Changes Modals (mounted globally so they work even if editor is collapsed) */}
      <ConflictModal />
      <UnsavedChangesModal />

      {/* Workspace File Quick Open / Command / Symbol Modal (Ctrl+P / Ctrl+Shift+P / Ctrl+Shift+O) */}
      <QuickOpenModal
        isOpen={quickOpenState.open}
        initialPrefix={quickOpenState.prefix}
        onClose={() => setQuickOpenState((prev) => ({ ...prev, open: false }))}
      />

      {/* Global Copy Feedback Toast */}
      {clipboardToast && (
        <div
          className={`fixed top-3 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs shadow-2xl backdrop-blur-md select-none animate-in fade-in zoom-in-95 duration-100 max-w-[85vw] pointer-events-none border ${
            clipboardToast.variant === "error"
              ? "bg-rose-950/95 border-rose-500/60 text-rose-200"
              : clipboardToast.variant === "warning"
              ? "bg-amber-950/95 border-amber-500/60 text-amber-200"
              : clipboardToast.variant === "info"
              ? "bg-sky-950/95 border-sky-500/60 text-sky-200"
              : "bg-emerald-950/95 border-emerald-500/60 text-emerald-200"
          }`}
        >
          {clipboardToast.variant === "error" ? (
            <XCircle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />
          ) : clipboardToast.variant === "warning" ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
          ) : clipboardToast.variant === "info" ? (
            <Loader2 className="w-3.5 h-3.5 text-sky-400 flex-shrink-0 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
          )}
          <span className="font-mono text-[11px] font-medium truncate">
            {clipboardToast.message}
          </span>
        </div>
      )}
    </div>
  );
}
