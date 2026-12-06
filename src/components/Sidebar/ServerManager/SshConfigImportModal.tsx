import React, { useEffect, useState } from "react";
import { FileCode2, Check, Loader2, X, Server } from "lucide-react";
import {
  listLocalSshConfigHosts,
  safeInvoke,
  formatErrorMessage,
  type SshConfigHost,
} from "../../../utils/tauriBridge";
import { showClipboardToast } from "../../../utils/clipboard";
import type { ServerConfig } from "./ServerManager";

interface SshConfigImportModalProps {
  isOpen: boolean;
  existingServers: ServerConfig[];
  onClose: () => void;
  onImported: () => Promise<void>;
}

export const SshConfigImportModal: React.FC<SshConfigImportModalProps> = ({
  isOpen,
  existingServers,
  onClose,
  onImported,
}) => {
  const [hosts, setHosts] = useState<SshConfigHost[]>([]);
  const [selectedAliases, setSelectedAliases] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    listLocalSshConfigHosts()
      .then((res) => {
        setHosts(res || []);
        const preselect = new Set<string>();
        for (const h of res || []) {
          const exists = existingServers.some(
            (s) => s.host === h.host_name && s.port === h.port && s.username === h.user
          );
          if (!exists) preselect.add(h.alias);
        }
        setSelectedAliases(preselect);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [isOpen, existingServers]);

  if (!isOpen) return null;

  const toggleAlias = (alias: string) => {
    setSelectedAliases((prev) => {
      const next = new Set(prev);
      if (next.has(alias)) next.delete(alias);
      else next.add(alias);
      return next;
    });
  };

  const handleImport = async () => {
    const targets = hosts.filter((h) => selectedAliases.has(h.alias));
    if (targets.length === 0) return;

    setImporting(true);
    try {
      const now = Date.now();
      for (let i = 0; i < targets.length; i++) {
        const h = targets[i];
        const srv: ServerConfig = {
          id: `srv-${now}-${i}`,
          name: h.alias,
          host: h.host_name,
          port: h.port || 22,
          username: h.user || "root",
          auth_type: h.identity_file ? "private_key" : "agent",
          key_path: h.identity_file || undefined,
          jump_host: h.proxy_jump || undefined,
          created_at: now,
          updated_at: now,
        };
        await safeInvoke("save_server", { server: srv, secret: null });
      }
      await onImported();
      showClipboardToast(`已从 ~/.ssh/config 导入 ${targets.length} 台服务器`, 2500, "success");
      onClose();
    } catch (err) {
      showClipboardToast(`导入失败: ${formatErrorMessage(err)}`, 3500, "error");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-vscode-sidebar border border-vscode-border rounded-xl shadow-2xl flex flex-col max-h-[82vh] overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-vscode-border/60 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm text-vscode-textBright">
            <FileCode2 className="w-4 h-4 text-sky-400" />
            <span>从 ~/.ssh/config 导入主机</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-vscode-textMuted">
              <Loader2 className="w-4 h-4 animate-spin text-vscode-activityBarActive" />
              <span>正在读取 ~/.ssh/config ...</span>
            </div>
          ) : hosts.length === 0 ? (
            <div className="py-10 text-center text-vscode-textMuted space-y-1">
              <Server className="w-8 h-8 mx-auto opacity-30" />
              <p>未在本地 ~/.ssh/config 中发现可导入的主机配置</p>
            </div>
          ) : (
            hosts.map((h) => {
              const checked = selectedAliases.has(h.alias);
              const alreadySaved = existingServers.some(
                (s) => s.host === h.host_name && s.port === h.port && s.username === h.user
              );
              return (
                <div
                  key={h.alias}
                  onClick={() => toggleAlias(h.alias)}
                  className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    checked
                      ? "bg-vscode-selected/25 border-vscode-activityBarActive/60"
                      : "bg-vscode-bg/50 border-vscode-border/60 hover:bg-vscode-hover"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-vscode-textBright">{h.alias}</span>
                      {alreadySaved && (
                        <span className="text-[10px] px-1.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          已存在
                        </span>
                      )}
                      {h.proxy_jump && (
                        <span className="text-[10px] px-1.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 font-mono">
                          Jump: {h.proxy_jump}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-vscode-textMuted font-mono truncate mt-0.5">
                      {h.user}@{h.host_name}:{h.port}
                      {h.identity_file ? ` · Key: ${h.identity_file}` : " · SSH Agent"}
                    </div>
                  </div>
                  <div
                    className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${
                      checked
                        ? "bg-vscode-activityBarActive border-vscode-activityBarActive text-white"
                        : "border-vscode-border"
                    }`}
                  >
                    {checked && <Check className="w-3 h-3" />}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-3 border-t border-vscode-border/60 flex items-center justify-between">
          <span className="text-[11px] text-vscode-textMuted">
            已选择 {selectedAliases.size} 台主机
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded hover:bg-vscode-hover text-vscode-text cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={selectedAliases.size === 0 || importing}
              onClick={handleImport}
              className="px-3.5 py-1.5 rounded bg-vscode-activityBarActive text-white font-medium hover:brightness-110 disabled:opacity-40 cursor-pointer"
            >
              {importing ? "导入中..." : `导入 (${selectedAliases.size})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
