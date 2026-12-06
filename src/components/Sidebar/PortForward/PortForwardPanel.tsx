import React, { useEffect, useState } from "react";
import {
  Network,
  Play,
  Square,
  Trash2,
  Plus,
  RefreshCw,
  ExternalLink,
  Radio,
  ArrowRight,
  Loader2,
} from "lucide-react";
import { useForwardStore, type PortForwardRule } from "../../../stores/forwardStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { showClipboardToast } from "../../../utils/clipboard";
import { formatErrorMessage } from "../../../utils/tauriBridge";

export const PortForwardPanel: React.FC = () => {
  const { activeServerId, serverStates, serverMetas } = useConnectionStore();
  const {
    forwards,
    listeningPorts,
    loading,
    probing,
    fetchForwards,
    saveAndStartForward,
    startForward,
    stopForward,
    deleteForward,
    probeListeningPorts,
  } = useForwardStore();

  const [label, setLabel] = useState("");
  const [localPort, setLocalPort] = useState("8080");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("8080");
  const [autoStart, setAutoStart] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isConnected = Boolean(activeServerId && serverStates[activeServerId] === "connected");
  const activeMeta = activeServerId ? serverMetas[activeServerId] : null;

  useEffect(() => {
    fetchForwards(activeServerId || undefined);
  }, [activeServerId, fetchForwards]);

  const handleAddAndStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeServerId) {
      showClipboardToast("请先连接并激活一台 SSH 服务器", 2500, "warning");
      return;
    }
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (!lp || lp < 1 || lp > 65535 || !rp || rp < 1 || rp > 65535) {
      showClipboardToast("端口号必须在 1 ~ 65535 之间", 2500, "warning");
      return;
    }
    const rule: PortForwardRule = {
      id: `fwd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      server_id: activeServerId,
      label: label.trim() || null,
      local_port: lp,
      remote_host: remoteHost.trim() || "127.0.0.1",
      remote_port: rp,
      auto_start: autoStart,
      created_at: Date.now(),
    };

    setSubmitting(true);
    try {
      await saveAndStartForward(rule, isConnected);
      setLabel("");
      showClipboardToast(
        isConnected
          ? `已开启转发: 127.0.0.1:${lp} → ${rule.remote_host}:${rp}`
          : `已保存转发规则: ${lp} → ${rp}`,
        2500,
        "success"
      );
    } catch (err) {
      showClipboardToast(`开启转发失败: ${formatErrorMessage(err)}`, 4000, "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickForward = async (port: number, process?: string | null) => {
    if (!activeServerId) return;
    const rule: PortForwardRule = {
      id: `fwd-${Date.now()}-${port}`,
      server_id: activeServerId,
      label: process || `Service :${port}`,
      local_port: port,
      remote_host: "127.0.0.1",
      remote_port: port,
      auto_start: false,
      created_at: Date.now(),
    };
    try {
      await saveAndStartForward(rule, true);
      showClipboardToast(`已转发 127.0.0.1:${port} → 远端:${port}`, 2500, "success");
    } catch (err) {
      showClipboardToast(`端口 ${port} 转发失败: ${formatErrorMessage(err)}`, 3500, "error");
    }
  };

  const handleProbe = async () => {
    if (!activeServerId || !isConnected) {
      showClipboardToast("请先连接 SSH 服务器", 2500, "warning");
      return;
    }
    try {
      await probeListeningPorts(activeServerId);
    } catch (err) {
      showClipboardToast(`探测端口失败: ${formatErrorMessage(err)}`, 3500, "error");
    }
  };

  const openLocalUrl = async (port: number) => {
    const url = `http://127.0.0.1:${port}`;
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="flex flex-col h-full select-none text-xs overflow-hidden">
      {/* Header */}
      <div className="h-7 px-3 bg-vscode-sidebar/90 border-b border-vscode-border/40 flex items-center justify-between font-bold text-[11px] text-vscode-textBright uppercase flex-shrink-0">
        <span className="truncate flex items-center gap-1.5">
          <Network className="w-3.5 h-3.5 text-sky-400" />
          <span>Port Forwarding</span>
        </span>
        <button
          type="button"
          onClick={() => fetchForwards(activeServerId || undefined)}
          title="刷新端口转发状态"
          className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 flex flex-col gap-3">
        {!activeServerId ? (
          <div className="p-4 text-center text-vscode-textMuted border border-vscode-border/50 rounded-lg bg-vscode-bg/40">
            请先在 SSH Servers 面板连接并激活一台服务器。
          </div>
        ) : (
          <>
            <div className="px-2.5 py-1.5 rounded bg-vscode-bg/70 border border-vscode-border/60 flex items-center justify-between text-[11px]">
              <span className="text-vscode-textMuted truncate">
                目标主机:{" "}
                <strong className="text-vscode-textBright font-mono">
                  {activeMeta?.name || activeServerId}
                </strong>
              </span>
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                  isConnected
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-amber-500/20 text-amber-300"
                }`}
              >
                {isConnected ? "Online" : "Offline"}
              </span>
            </div>

            {/* Add Rule Form */}
            <form
              onSubmit={handleAddAndStart}
              className="p-2.5 rounded-lg border border-vscode-border/70 bg-vscode-bg/50 flex flex-col gap-2"
            >
              <div className="text-[11px] font-semibold text-vscode-textBright flex items-center gap-1">
                <Plus className="w-3.5 h-3.5 text-vscode-activityBarActive" />
                <span>新建本地转发 (Local → Remote)</span>
              </div>

              <input
                type="text"
                placeholder="标签备注 (可选，如 Jupyter / Vite / DB)"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full bg-vscode-sidebar border border-vscode-border rounded px-2 py-1 text-xs outline-none focus:border-vscode-activityBarActive"
              />

              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                <div>
                  <label className="text-[10px] text-vscode-textMuted block mb-0.5">
                    本地端口
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={localPort}
                    onChange={(e) => setLocalPort(e.target.value)}
                    className="w-full bg-vscode-sidebar border border-vscode-border rounded px-2 py-1 text-xs font-mono outline-none focus:border-vscode-activityBarActive"
                  />
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-vscode-textMuted mt-4" />
                <div>
                  <label className="text-[10px] text-vscode-textMuted block mb-0.5">
                    远端端口
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={remotePort}
                    onChange={(e) => setRemotePort(e.target.value)}
                    className="w-full bg-vscode-sidebar border border-vscode-border rounded px-2 py-1 text-xs font-mono outline-none focus:border-vscode-activityBarActive"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={remoteHost}
                  onChange={(e) => setRemoteHost(e.target.value)}
                  placeholder="127.0.0.1"
                  title="远端目标地址"
                  className="flex-1 bg-vscode-sidebar border border-vscode-border rounded px-2 py-1 text-[11px] font-mono outline-none focus:border-vscode-activityBarActive"
                />
                <label className="flex items-center gap-1 text-[11px] text-vscode-textMuted cursor-pointer flex-shrink-0">
                  <input
                    type="checkbox"
                    checked={autoStart}
                    onChange={(e) => setAutoStart(e.target.checked)}
                    className="accent-vscode-activityBarActive"
                  />
                  <span>连上即启</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-1.5 rounded bg-vscode-activityBarActive hover:brightness-110 text-white font-medium text-xs transition-all cursor-pointer disabled:opacity-50"
              >
                {submitting ? "正在启动..." : isConnected ? "保存并启动转发" : "保存规则"}
              </button>
            </form>

            {/* Saved Forward Rules */}
            <div className="flex flex-col gap-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-vscode-textMuted">
                已配置隧道 ({forwards.length})
              </div>
              {forwards.length === 0 ? (
                <div className="py-3 text-center text-[11px] text-vscode-textMuted/70 border border-dashed border-vscode-border/50 rounded">
                  暂无端口转发规则
                </div>
              ) : (
                forwards.map((fw) => (
                  <div
                    key={fw.rule.id}
                    className={`p-2 rounded-md border flex flex-col gap-1.5 ${
                      fw.active
                        ? "bg-emerald-950/20 border-emerald-500/40"
                        : "bg-vscode-bg/40 border-vscode-border/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full flex-shrink-0 ${
                            fw.active ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                          }`}
                        />
                        <span className="font-medium text-vscode-textBright truncate">
                          {fw.rule.label || `Port ${fw.rule.local_port}`}
                        </span>
                        {fw.active && fw.active_connections > 0 && (
                          <span className="px-1 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-mono">
                            {fw.active_connections} conn
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 flex-shrink-0">
                        {fw.active && (
                          <button
                            type="button"
                            onClick={() => openLocalUrl(fw.rule.local_port)}
                            title={`在浏览器打开 http://127.0.0.1:${fw.rule.local_port}`}
                            className="p-1 rounded hover:bg-vscode-hover text-sky-400 hover:text-sky-200 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {fw.active ? (
                          <button
                            type="button"
                            onClick={() => stopForward(fw.rule.id, fw.rule.server_id)}
                            title="停止转发"
                            className="p-1 rounded hover:bg-amber-500/20 text-amber-300 cursor-pointer"
                          >
                            <Square className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!isConnected}
                            onClick={async () => {
                              try {
                                await startForward(fw.rule.id, fw.rule.server_id);
                              } catch (err) {
                                showClipboardToast(
                                  `启动失败: ${formatErrorMessage(err)}`,
                                  3500,
                                  "error"
                                );
                              }
                            }}
                            title={isConnected ? "启动转发" : "服务器未连接"}
                            className="p-1 rounded hover:bg-emerald-500/20 text-emerald-400 disabled:opacity-40 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => deleteForward(fw.rule.id, fw.rule.server_id)}
                          title="删除规则"
                          className="p-1 rounded hover:bg-rose-500/20 text-vscode-textMuted hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="font-mono text-[11px] text-vscode-textMuted flex items-center gap-1.5">
                      <span className="text-sky-300">127.0.0.1:{fw.rule.local_port}</span>
                      <ArrowRight className="w-3 h-3 opacity-60" />
                      <span>
                        {fw.rule.remote_host}:{fw.rule.remote_port}
                      </span>
                    </div>

                    {fw.error && (
                      <div className="text-[10px] text-rose-300 bg-rose-950/40 px-1.5 py-0.5 rounded break-all">
                        {fw.error}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Remote Listening Ports Discovery */}
            <div className="flex flex-col gap-1.5 pt-2 border-t border-vscode-border/50">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-vscode-textMuted flex items-center gap-1">
                  <Radio className="w-3 h-3 text-sky-400" />
                  <span>远端监听端口探测</span>
                </span>
                <button
                  type="button"
                  disabled={!isConnected || probing}
                  onClick={handleProbe}
                  className="px-2 py-0.5 rounded bg-vscode-bg hover:bg-vscode-hover border border-vscode-border text-[10px] text-sky-300 flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                >
                  {probing ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>扫描服务</span>
                </button>
              </div>

              {listeningPorts.length > 0 && (
                <div className="space-y-1">
                  {listeningPorts.map((lp) => {
                    const already = forwards.some(
                      (f) => f.rule.remote_port === lp.port && f.active
                    );
                    return (
                      <div
                        key={`${lp.bind_address}:${lp.port}`}
                        className="px-2 py-1 rounded bg-vscode-bg/50 border border-vscode-border/50 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0 truncate font-mono">
                          <span className="text-vscode-textBright font-semibold">:{lp.port}</span>
                          {lp.process && (
                            <span className="text-vscode-textMuted ml-1.5">({lp.process})</span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={already}
                          onClick={() => handleQuickForward(lp.port, lp.process)}
                          className="px-2 py-0.5 rounded bg-sky-600/30 hover:bg-sky-500/50 text-sky-200 text-[10px] disabled:opacity-40 cursor-pointer flex-shrink-0"
                        >
                          {already ? "已转发" : "一键转发"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
