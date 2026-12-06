import React, { useEffect, useMemo, useRef, useState } from "react";
import { Command, FileCode, Hash, Loader2, Search, Terminal, X } from "lucide-react";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { useEditorStore } from "../../stores/editorStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { useTerminalStore } from "../../stores/terminalStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { createNewWindow, listWorkspaceFiles } from "../../utils/tauriBridge";
import { getFileIcon } from "../../utils/fileIcons";
import { getTabKey } from "../../utils/editorCache";
import { extractSymbolsFromText, type SymbolOutlineItem } from "../../utils/outline";

interface QuickOpenModalProps {
  isOpen: boolean;
  initialPrefix?: "" | ">" | "@";
  onClose: () => void;
}

interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  category: string;
  run: () => void;
}

function fuzzyScore(candidate: string, query: string): number {
  if (!query) return 1;
  const lowerCand = candidate.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const exactIdx = lowerCand.indexOf(lowerQuery);
  if (exactIdx >= 0) {
    const fileName = lowerCand.split("/").pop() || lowerCand;
    const inBasename = fileName.includes(lowerQuery) ? 1000 : 0;
    return 2000 + inBasename - exactIdx - candidate.length * 0.01;
  }

  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let i = 0; i < lowerCand.length && qi < lowerQuery.length; i++) {
    if (lowerCand[i] === lowerQuery[qi]) {
      qi++;
      consecutive++;
      score += 10 + consecutive * 5;
    } else {
      consecutive = 0;
    }
  }
  return qi === lowerQuery.length ? score - candidate.length * 0.01 : -1;
}

function highlightQueryMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="text-amber-300 font-bold underline decoration-amber-400/70">
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
  isOpen,
  initialPrefix = "",
  onClose,
}) => {
  const { rootPath, currentServerId, tree } = useFileTreeStore();
  const { activeServerId, connectedServerName, connectedServerProxy } = useConnectionStore();
  const { openFile, tabs, activeTabKey, saveActiveFile, closeAllTabs } = useEditorStore();
  const { isMobile, setMobileTab } = useLayoutStore();

  const effectiveServerId = activeServerId || currentServerId;

  const [query, setQuery] = useState<string>(initialPrefix);
  const [remoteFiles, setRemoteFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const mode: "command" | "symbol" | "file" = query.startsWith(">")
    ? "command"
    : query.startsWith("@")
    ? "symbol"
    : "file";
  const effectiveQuery =
    mode === "command" || mode === "symbol" ? query.slice(1).trim() : query.trim();

  useEffect(() => {
    if (!isOpen) return;
    setQuery(initialPrefix);
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 10);

    if (!effectiveServerId || !rootPath) {
      setRemoteFiles([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    listWorkspaceFiles(effectiveServerId, rootPath, 5000)
      .then((files) => {
        if (!cancelled) {
          setRemoteFiles(files);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, initialPrefix, effectiveServerId, rootPath]);

  const allFiles = useMemo(() => {
    const set = new Set<string>();
    const prefix = rootPath ? rootPath.replace(/\/+$/, "") + "/" : "";

    for (const f of remoteFiles) {
      if (f) set.add(f);
    }

    Object.values(tree).forEach((entries) => {
      for (const entry of entries) {
        if (!entry.is_dir) {
          const rel =
            prefix && entry.path.startsWith(prefix)
              ? entry.path.slice(prefix.length)
              : entry.path;
          set.add(rel);
        }
      }
    });

    for (const t of tabs) {
      if (!effectiveServerId || t.serverId === effectiveServerId) {
        const rel =
          prefix && t.path.startsWith(prefix)
            ? t.path.slice(prefix.length)
            : t.path;
        set.add(rel);
      }
    }

    return Array.from(set);
  }, [remoteFiles, tree, tabs, rootPath, effectiveServerId]);

  const filteredFiles = useMemo(() => {
    if (mode !== "file") return [];
    if (!effectiveQuery) {
      return allFiles.slice(0, 60);
    }
    return allFiles
      .map((path) => ({ path, score: fuzzyScore(path, effectiveQuery) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
      .map((item) => item.path);
  }, [allFiles, effectiveQuery, mode]);

  const commands: PaletteCommand[] = useMemo(() => {
    const layout = useLayoutStore.getState();
    const settings = useSettingsStore.getState();
    return [
      {
        id: "cmd:sidebar",
        label: "View: Toggle Sidebar (折叠/展开侧边栏)",
        shortcut: "Ctrl+B",
        category: "View",
        run: () => layout.toggleSidebar(),
      },
      {
        id: "cmd:terminal",
        label: "View: Toggle Terminal Panel (显示/隐藏终端)",
        shortcut: "Ctrl+`",
        category: "View",
        run: () => layout.toggleTerminal(),
      },
      {
        id: "cmd:editor",
        label: "View: Toggle Editor Area (显示/隐藏编辑器)",
        shortcut: "Ctrl+Alt+E",
        category: "View",
        run: () => layout.toggleEditor(),
      },
      {
        id: "cmd:explorer",
        label: "Sidebar: Show Project Explorer (资源管理器)",
        shortcut: "Ctrl+Shift+E",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("explorer"),
      },
      {
        id: "cmd:search",
        label: "Sidebar: Search Across Files (全局搜索/替换)",
        shortcut: "Ctrl+Shift+F",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("search"),
      },
      {
        id: "cmd:git",
        label: "Sidebar: Source Control / Git (源代码管理)",
        shortcut: "Ctrl+Shift+G",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("git"),
      },
      {
        id: "cmd:servers",
        label: "Sidebar: SSH Servers (服务器管理)",
        shortcut: "Ctrl+Shift+S",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("servers"),
      },
      {
        id: "cmd:ports",
        label: "Sidebar: Port Forwarding / SSH 端口转发",
        category: "SSH",
        run: () => layout.setActiveSidebarTab("ports"),
      },
      {
        id: "cmd:transfers",
        label: "Sidebar: File Transfers (文件传输列表)",
        shortcut: "Ctrl+Shift+T",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("transfers"),
      },
      {
        id: "cmd:snippets",
        label: "Sidebar: Quick Inputs / 快捷命令",
        shortcut: "Ctrl+Shift+K",
        category: "Sidebar",
        run: () => layout.setActiveSidebarTab("snippets"),
      },
      {
        id: "cmd:settings",
        label: "Preferences: Open Settings (打开设置)",
        category: "Preferences",
        run: () => layout.setActiveSidebarTab("settings"),
      },
      {
        id: "cmd:new-terminal",
        label: "Terminal: New Remote Terminal (新建终端)",
        category: "Terminal",
        run: () => {
          if (!effectiveServerId) return;
          layout.setTerminalOpen(true);
          const termStore = useTerminalStore.getState();
          const usedSlots = new Set(termStore.sessions.map((s) => s.slotNumber).filter(Boolean));
          let slot = 1;
          while (usedSlots.has(slot)) slot++;
          const srvLabel = connectedServerName ? `[${connectedServerName}] ` : "";
          termStore.addSession({
            id: `term-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            title: `${srvLabel}${slot}: bash`,
            serverId: effectiveServerId,
            serverName: connectedServerName || undefined,
            initialDir: rootPath || undefined,
            remoteProxy: connectedServerProxy || undefined,
            status: "connecting",
            slotNumber: slot,
          });
        },
      },
      {
        id: "cmd:word-wrap",
        label: "Editor: Toggle Word Wrap (切换自动折行)",
        shortcut: "Alt+Z",
        category: "Editor",
        run: () =>
          settings.updateSettings({
            editorWordWrap: !useSettingsStore.getState().editorWordWrap,
          }),
      },
      {
        id: "cmd:goto-line",
        label: "Editor: Go to Line... (跳转到行)",
        shortcut: "Ctrl+G",
        category: "Editor",
        run: () => window.dispatchEvent(new CustomEvent("remora:open-goto-line")),
      },
      {
        id: "cmd:save-file",
        label: "File: Save Active File (保存当前文件)",
        shortcut: "Ctrl+S",
        category: "File",
        run: () => {
          saveActiveFile();
        },
      },
      {
        id: "cmd:close-all-tabs",
        label: "Editor: Close All Tabs (关闭全部标签)",
        category: "Editor",
        run: () => closeAllTabs(),
      },
      {
        id: "cmd:new-window",
        label: "Window: New Remora Window (新建窗口)",
        shortcut: "Ctrl+Shift+N",
        category: "Window",
        run: () => {
          createNewWindow();
        },
      },
      {
        id: "cmd:reset-layout",
        label: "View: Reset Layout Defaults (重置默认布局)",
        category: "View",
        run: () => layout.resetLayout(),
      },
    ];
  }, [effectiveServerId, connectedServerName, connectedServerProxy, rootPath, saveActiveFile, closeAllTabs]);

  const filteredCommands = useMemo(() => {
    if (mode !== "command") return [];
    if (!effectiveQuery) return commands;
    return commands
      .map((c) => ({ cmd: c, score: fuzzyScore(c.label, effectiveQuery) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.cmd);
  }, [commands, effectiveQuery, mode]);

  const activeTab = useMemo(
    () => tabs.find((t) => getTabKey(t.serverId, t.path) === activeTabKey) || null,
    [tabs, activeTabKey]
  );

  const activeSymbols: SymbolOutlineItem[] = useMemo(() => {
    if (mode !== "symbol" || !activeTab) return [];
    const base =
      activeTab.symbols && activeTab.symbols.length > 0
        ? activeTab.symbols
        : extractSymbolsFromText(activeTab.content || "", activeTab.path);
    if (!effectiveQuery) return base;
    return base
      .map((sym) => ({ sym, score: fuzzyScore(sym.name, effectiveQuery) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.sym);
  }, [mode, activeTab, effectiveQuery]);

  const activeCount =
    mode === "command"
      ? filteredCommands.length
      : mode === "symbol"
      ? activeSymbols.length
      : filteredFiles.length;

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeCount, query]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const el = container.children[selectedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!isOpen) return null;

  const handleOpenSelectedFile = (relOrAbs: string) => {
    if (!effectiveServerId) return;
    const absPath = relOrAbs.startsWith("/")
      ? relOrAbs
      : rootPath
      ? `${rootPath.replace(/\/+$/, "")}/${relOrAbs}`
      : relOrAbs;
    openFile(effectiveServerId, absPath, false);
    if (isMobile) {
      setMobileTab("editor");
    }
    onClose();
  };

  const handleSelectSymbol = (sym: SymbolOutlineItem) => {
    if (!activeTab) return;
    openFile(activeTab.serverId, activeTab.path, false, {
      line: sym.line,
      ch: sym.col,
    });
    if (isMobile) {
      setMobileTab("editor");
    }
    onClose();
  };

  const handleSelectCommand = (cmd: PaletteCommand) => {
    onClose();
    setTimeout(() => cmd.run(), 0);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) =>
        activeCount > 0 ? Math.min(prev + 1, activeCount - 1) : 0
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (mode === "command") {
        const target = filteredCommands[selectedIndex];
        if (target) handleSelectCommand(target);
      } else if (mode === "symbol") {
        const target = activeSymbols[selectedIndex];
        if (target) handleSelectSymbol(target);
      } else {
        const target = filteredFiles[selectedIndex];
        if (target) handleOpenSelectedFile(target);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-14 px-3 bg-black/60 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#252526] border border-vscode-activityBarActive/60 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[min(75vh,calc(100dvh-5rem))] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-vscode-border flex items-center gap-2.5 bg-[#1b1b1c]">
          {mode === "command" ? (
            <Command className="w-5 h-5 text-amber-400 flex-shrink-0" />
          ) : mode === "symbol" ? (
            <Hash className="w-5 h-5 text-emerald-400 flex-shrink-0" />
          ) : (
            <Search className="w-5 h-5 text-vscode-activityBarActive flex-shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              mode === "command"
                ? "输入命令名称执行 (Command Palette · Ctrl+Shift+P)..."
                : mode === "symbol"
                ? "输入函数/类/标题跳转 (Go to Symbol · Ctrl+Shift+O)..."
                : rootPath
                ? "搜文件 · 输入 '>' 运行命令 · 输入 '@' 跳转符号..."
                : "输入 '>' 运行命令，或先打开远程工作区..."
            }
            className="flex-1 bg-transparent text-sm font-mono text-vscode-textBright placeholder-vscode-textMuted outline-hidden"
          />
          {loading && mode === "file" && (
            <Loader2 className="w-4 h-4 animate-spin text-vscode-activityBarActive flex-shrink-0" />
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="overflow-y-auto flex-1 p-2 space-y-0.5 font-mono text-[13px]">
          {mode === "command" ? (
            filteredCommands.length === 0 ? (
              <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
                未找到匹配的命令
              </div>
            ) : (
              filteredCommands.map((cmd, idx) => {
                const isActive = idx === selectedIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => handleSelectCommand(cmd)}
                    className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                      isActive
                        ? "bg-vscode-selected text-white shadow-xs"
                        : "text-vscode-text hover:bg-vscode-hover"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Terminal className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                      <span className="font-sans text-xs font-medium text-vscode-textBright truncate">
                        {highlightQueryMatch(cmd.label, effectiveQuery)}
                      </span>
                    </div>
                    {cmd.shortcut && (
                      <kbd className="px-1.5 py-0.5 rounded bg-vscode-bg/80 border border-vscode-border text-[10px] font-mono text-vscode-textMuted flex-shrink-0">
                        {cmd.shortcut}
                      </kbd>
                    )}
                  </button>
                );
              })
            )
          ) : mode === "symbol" ? (
            !activeTab ? (
              <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
                请先打开一个代码或 Markdown 文件
              </div>
            ) : activeSymbols.length === 0 ? (
              <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
                当前文件中未检测到匹配符号
              </div>
            ) : (
              activeSymbols.map((sym, idx) => {
                const isActive = idx === selectedIndex;
                return (
                  <button
                    key={`${sym.line}:${sym.name}:${idx}`}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => handleSelectSymbol(sym)}
                    className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                      isActive
                        ? "bg-vscode-selected text-white shadow-xs"
                        : "text-vscode-text hover:bg-vscode-hover"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 text-[10px] uppercase flex-shrink-0">
                        {sym.kind}
                      </span>
                      <span className="font-medium text-vscode-textBright truncate">
                        {highlightQueryMatch(sym.name, effectiveQuery)}
                      </span>
                    </div>
                    <span className="text-[11px] text-vscode-textMuted flex-shrink-0">
                      Ln {sym.line}
                    </span>
                  </button>
                );
              })
            )
          ) : !rootPath ? (
            <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
              当前未打开工作区项目（可输入 <code className="bg-black/30 px-1 rounded">&gt;</code> 执行命令）
            </div>
          ) : filteredFiles.length === 0 ? (
            <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
              {loading ? "正在索引工作区文件..." : "未找到匹配的文件"}
            </div>
          ) : (
            filteredFiles.map((relPath, idx) => {
              const parts = relPath.split("/");
              const fileName = parts.pop() || relPath;
              const dir = parts.join("/");
              const isActive = idx === selectedIndex;

              return (
                <button
                  key={relPath}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleOpenSelectedFile(relPath)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-vscode-selected text-white shadow-xs"
                      : "text-vscode-text hover:bg-vscode-hover"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {getFileIcon(fileName, false, false) || <FileCode className="w-4 h-4" />}
                    <span className="font-medium text-vscode-textBright truncate flex-shrink-0">
                      {highlightQueryMatch(fileName, effectiveQuery)}
                    </span>
                    {dir && (
                      <span
                        className={`text-xs truncate ${
                          isActive ? "text-white/80" : "text-vscode-textMuted"
                        }`}
                      >
                        {highlightQueryMatch(dir, effectiveQuery)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-1.5 bg-[#1b1b1c] border-t border-vscode-border/70 flex items-center justify-between text-[11px] text-vscode-textMuted">
          <span>
            {mode === "command"
              ? `命令面板 (${filteredCommands.length})`
              : mode === "symbol"
              ? `符号跳转 (${activeSymbols.length})`
              : allFiles.length > 0
              ? `已索引 ${allFiles.length} 个文件 · 输入 '>' 命令 / '@' 符号`
              : "工作区快搜"}
          </span>
          <span>↑↓ 选择 · Enter 确认 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
};
