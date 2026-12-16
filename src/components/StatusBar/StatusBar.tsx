import React, { useEffect, useRef, useState } from "react";
import { Terminal, Wifi, WifiOff, Folder, RefreshCw, AlertCircle, Code2, GitBranch, Cpu, HardDrive, Database, Activity, Search, Network } from "lucide-react";
import { useLayoutStore } from "../../stores/layoutStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useServerOverviewStore } from "../../stores/serverOverviewStore";
import { useForwardStore } from "../../stores/forwardStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { isWindowForeground, useWindowActivityStore } from "../../stores/windowActivityStore";
import { formatBytes, formatSpeedCompact, formatUptime, pingSshServer } from "../../utils/tauriBridge";
import { getTabKey } from "../../utils/editorCache";
import { languages } from "@codemirror/language-data";
import { LanguageDescription } from "@codemirror/language";

interface StatusBarProps {
  activePath?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({ activePath }) => {
  const { isTerminalOpen, toggleTerminal, setActiveSidebarTab } = useLayoutStore();
  const {
    connectedServerName,
    connectedServerId,
    status,
    reconnectAttempt,
    reconnect,
    getConnectedServerIds,
  } = useConnectionStore();
  const { overview, setIsModalOpen } = useServerOverviewStore();
  const { tabs, activeTabPath, activeTabKey, toggleLineEnding } = useEditorStore();
  const { isRepo, currentBranch, changes } = useGitStore();
  const forwards = useForwardStore((s) => s.forwards);
  const { editorTabSize, editorWordWrap } = useSettingsStore();
  const activeForwardsCount = forwards.filter((f) => f.active).length;

  const isWindowFocused = useWindowActivityStore((s) => s.isWindowFocused);
  const isWindowMinimized = useWindowActivityStore((s) => s.isWindowMinimized);
  const isPageVisible = useWindowActivityStore((s) => s.isPageVisible);
  const isForeground = isWindowForeground({ isWindowMinimized, isPageVisible });

  const [rttMs, setRttMs] = useState<number | null>(null);
  const lastPingAtRef = useRef<number>(0);

  useEffect(() => {
    if (status !== "connected" || !connectedServerId) {
      lastPingAtRef.current = 0;
      setRttMs(null);
      return;
    }
    if (!isForeground) {
      return;
    }

    let cancelled = false;
    const measure = () => {
      lastPingAtRef.current = Date.now();
      pingSshServer(connectedServerId)
        .then((ms) => {
          if (!cancelled) setRttMs(ms);
        })
        .catch(() => {});
    };

    const intervalMs = isWindowFocused ? 15000 : 30000;
    if (!lastPingAtRef.current || Date.now() - lastPingAtRef.current >= intervalMs) {
      measure();
    }
    const timer = setInterval(measure, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [status, connectedServerId, isForeground, isWindowFocused]);

  const activeTab = activeTabKey
    ? tabs.find((t) => getTabKey(t.serverId, t.path) === activeTabKey)
    : tabs.find((t) => t.path === activeTabPath);
  const langDesc = activeTab ? LanguageDescription.matchFilename(languages, activeTab.path) : null;
  const languageName = langDesc ? langDesc.name : (activeTab ? "Plain Text" : null);

  const connectedIds = getConnectedServerIds();

  const getBgClass = () => {
    switch (status) {
      case "connected":
        return "bg-vscode-statusBar";
      case "reconnecting":
      case "connecting":
        return "bg-amber-700";
      case "failed":
        return "bg-red-700";
      default:
        return "bg-vscode-statusBarOffline";
    }
  };

  return (
    <footer
      className={`h-6 text-white text-xs px-2.5 flex items-center justify-between select-none z-30 transition-colors flex-shrink-0 border-t border-black/25 shadow-xs ${getBgClass()}`}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden mr-2">
        {/* Remote Host Badge */}
        <div className="flex items-center gap-1.5 font-medium min-w-0 flex-shrink truncate">
          {status === "connected" && (
            <>
              <span className="w-2 h-2 rounded-full bg-emerald-300 flex-shrink-0" />
              <Wifi className="w-3.5 h-3.5 text-emerald-200 flex-shrink-0" />
              <button
                onClick={() => setActiveSidebarTab("servers")}
                className="truncate min-w-0 hover:underline cursor-pointer flex items-center gap-1"
                title={`Active Server: ${connectedServerName || "SSH Connected"}\nClick to view servers`}
              >
                <span className="opacity-80 text-[10px] uppercase font-mono tracking-wider">Active:</span>
                <span className="font-semibold">{connectedServerName || "SSH Connected"}</span>
              </button>

              {connectedIds.length > 1 && (
                <button
                  onClick={() => setActiveSidebarTab("servers")}
                  className="px-1.5 py-0.2 rounded-full bg-white/20 hover:bg-white/30 text-[10px] font-mono transition-colors ml-1 cursor-pointer flex-shrink-0"
                  title={`${connectedIds.length} servers connected. Click to switch.`}
                >
                  {connectedIds.length} connected
                </button>
              )}

              {rttMs !== null && (
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono ml-0.5 flex-shrink-0 ${
                    rttMs < 80
                      ? "bg-emerald-500/25 text-emerald-100"
                      : rttMs < 200
                      ? "bg-amber-500/25 text-amber-100"
                      : "bg-rose-500/30 text-rose-100"
                  }`}
                  title={`SSH 往返延迟: ${rttMs} ms`}
                >
                  {rttMs}ms
                </span>
              )}
            </>
          )}

          {status === "reconnecting" && (
            <div className="flex items-center gap-1.5 min-w-0">
              <RefreshCw className="w-3.5 h-3.5 text-amber-200 animate-spin flex-shrink-0" />
              <span className="truncate min-w-0">
                Reconnecting {connectedServerName ? `to ${connectedServerName}` : ""} ({reconnectAttempt}/5)...
              </span>
              <button
                onClick={() => reconnect(connectedServerId || undefined)}
                className="underline hover:text-white text-[11px] ml-1 flex-shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {status === "connecting" && (
            <div className="flex items-center gap-1.5 min-w-0">
              <RefreshCw className="w-3.5 h-3.5 text-amber-200 animate-spin flex-shrink-0" />
              <span className="truncate min-w-0">Connecting to SSH...</span>
            </div>
          )}

          {status === "failed" && (
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 text-red-200 flex-shrink-0" />
              <span className="truncate min-w-0">Connection Lost</span>
              <button
                onClick={() => reconnect(connectedServerId || undefined)}
                className="underline hover:text-white text-[11px] ml-1 flex-shrink-0"
              >
                Reconnect
              </button>
            </div>
          )}

          {status === "disconnected" && (
            <button
              onClick={() => setActiveSidebarTab("servers")}
              className="flex items-center gap-1.5 min-w-0 hover:underline cursor-pointer"
            >
              <WifiOff className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <span className="truncate min-w-0">No Server</span>
            </button>
          )}
        </div>

        {/* Remote Workspace Path */}
        {activePath && (
          <button
            onClick={() => setActiveSidebarTab("explorer")}
            className="flex items-center gap-1 text-slate-200 hover:text-white hover:underline truncate min-w-0 max-w-[240px] flex-shrink cursor-pointer"
            title={`Workspace: ${activePath}\nClick to open Project Explorer`}
          >
            <Folder className="w-3.5 h-3.5 opacity-80 flex-shrink-0" />
            <span className="truncate min-w-0 font-mono text-[11px]">{activePath}</span>
          </button>
        )}

        {/* Quick Open Files Trigger */}
        {activePath && (
          <button
            onClick={() => window.dispatchEvent(new CustomEvent("remora:open-quick-open"))}
            className="flex items-center gap-1 bg-black/20 hover:bg-white/15 px-2 py-0.5 rounded cursor-pointer transition-colors text-slate-100 hover:text-white flex-shrink-0"
            title="快速搜索工作区文件 (Ctrl+P)"
          >
            <Search className="w-3 h-3 text-sky-200 flex-shrink-0" />
            <span className="text-[11px]">快搜</span>
            <kbd className="text-[9px] px-1 rounded bg-white/15 font-mono">Ctrl+P</kbd>
          </button>
        )}

        {/* Git Branch Indicator */}
        {isRepo && currentBranch && (
          <button
            onClick={() => setActiveSidebarTab("git")}
            className="flex items-center gap-1 hover:bg-white/10 px-1.5 py-0.5 rounded cursor-pointer transition-colors text-slate-100 hover:text-white flex-shrink-0"
            title={`Git Branch: ${currentBranch}${changes.length > 0 ? ` (${changes.length} changes)` : ""}\nClick to view Source Control`}
          >
            <GitBranch className="w-3.5 h-3.5 text-emerald-300 flex-shrink-0" />
            <span className="font-mono text-[11px] font-medium">{currentBranch}</span>
            {changes.length > 0 && (
              <span className="text-[10px] px-1 py-0.2 rounded-full bg-black/25 text-amber-300 font-mono font-bold">
                {changes.length}*
              </span>
            )}
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 flex-shrink-0">
        {/* Server Load Overview Item (CPU, MEM, DISK, NET) */}
        {status === "connected" && overview && (
          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-2.5 px-2 py-0.5 rounded hover:bg-white/10 cursor-pointer transition-colors text-slate-100 hover:text-white font-mono text-[11px] flex-shrink-0"
            title={`服务器负载概览 (点击查看全景大图)\n---------------------------\nCPU: ${overview.cpu_usage.toFixed(1)}% (${overview.cpu_cores} 核心, 负载: ${overview.load_avg.map((v) => v.toFixed(2)).join(", ")})\n内存: ${formatBytes(overview.mem_used)} / ${formatBytes(overview.mem_total)} (${overview.mem_usage.toFixed(1)}%)\n磁盘: ${formatBytes(overview.disk_used)} / ${formatBytes(overview.disk_total)} (${overview.disk_usage.toFixed(1)}%)\n网络: ↓${formatSpeedCompact(overview.net_rx_speed)}/s ↑${formatSpeedCompact(overview.net_tx_speed)}/s\n运行时间: ${formatUptime(overview.uptime_seconds)}\n---------------------------\n智能自适应采集（弹窗 5 秒 / 常驻 15 秒 / 后台暂停）· 免持久化存盘`}
          >
            {/* CPU */}
            <div className="flex items-center gap-1">
              <Cpu className="w-3.5 h-3.5 text-sky-300 flex-shrink-0" />
              <span className={overview.cpu_usage >= 85 ? "text-rose-300 font-bold" : ""}>
                CPU {overview.cpu_usage.toFixed(0)}%
              </span>
            </div>

            {/* Memory */}
            <div className="flex items-center gap-1">
              <HardDrive className="w-3.5 h-3.5 text-indigo-300 flex-shrink-0" />
              <span className={overview.mem_usage >= 85 ? "text-rose-300 font-bold" : ""}>
                MEM {overview.mem_usage.toFixed(0)}%
              </span>
            </div>

            {/* Disk */}
            <div className="flex items-center gap-1">
              <Database className="w-3.5 h-3.5 text-amber-300 flex-shrink-0" />
              <span className={overview.disk_usage >= 85 ? "text-rose-300 font-bold" : ""}>
                DISK {overview.disk_usage.toFixed(0)}%
              </span>
            </div>

            {/* Network */}
            <div className="flex items-center gap-1">
              <Activity className="w-3.5 h-3.5 text-emerald-300 flex-shrink-0" />
              <span className="text-emerald-200">
                ↓{formatSpeedCompact(overview.net_rx_speed)} ↑{formatSpeedCompact(overview.net_tx_speed)}
              </span>
            </div>
          </button>
        )}

        {/* Port Forwarding Indicator */}
        {status === "connected" && (
          <button
            onClick={() => setActiveSidebarTab("ports")}
            className="flex items-center gap-1 hover:bg-white/10 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
            title="SSH 端口转发 / 隧道管理"
          >
            <Network className={`w-3.5 h-3.5 ${activeForwardsCount > 0 ? "text-emerald-300" : "opacity-80"}`} />
            <span className="font-mono text-[11px]">
              {activeForwardsCount > 0 ? `${activeForwardsCount} Ports` : "Ports"}
            </span>
          </button>
        )}

        {/* Terminal toggle */}
        <button
          onClick={toggleTerminal}
          className="flex items-center gap-1 hover:bg-white/10 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
          title="Toggle Terminal"
        >
          <Terminal className="w-3.5 h-3.5 flex-shrink-0" />
          <span>{isTerminalOpen ? "Hide Terminal" : "Terminal"}</span>
        </button>

        {/* Active File Cursor, Spaces, Line Ending & Language */}
        {activeTab?.cursor && (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("remora:open-goto-line"))}
            title="跳转到指定行 (Ctrl+G)"
            className="hidden md:inline-flex items-center px-1.5 py-0.5 rounded hover:bg-white/10 font-mono text-[11px] cursor-pointer"
          >
            Ln {activeTab.cursor.line}, Col {activeTab.cursor.ch}
            {activeTab.cursor.selectionLen ? ` (${activeTab.cursor.selectionLen} selected)` : ""}
          </button>
        )}

        {languageName && (
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors text-vscode-textBright font-mono text-[11px] cursor-default"
            title={`Syntax: ${languageName}`}
          >
            <Code2 className="w-3 h-3 opacity-70" />
            <span>{languageName}</span>
          </div>
        )}

        {activeTab &&
          (!activeTab.fileType ||
            activeTab.fileType === "text" ||
            activeTab.fileType === "markdown" ||
            activeTab.fileType === "csv") && (
            <>
              <span className="hidden lg:inline font-mono text-[11px]">
                Spaces: {editorTabSize}
              </span>
              {editorWordWrap && (
                <span className="hidden lg:inline font-mono text-[10px] px-1 rounded bg-white/15">
                  Wrap
                </span>
              )}
              <span className="hidden sm:inline">UTF-8</span>
              <button
                type="button"
                onClick={() => toggleLineEnding(activeTab.path, activeTab.serverId)}
                title="点击切换行尾序列 (LF / CRLF)"
                className="hidden sm:inline px-1 py-0.2 rounded hover:bg-white/15 cursor-pointer font-mono"
              >
                {activeTab.lineEnding || "LF"}
              </button>
            </>
          )}
      </div>
    </footer>
  );
};
