import React, { useEffect, useMemo, useRef, useState } from "react";
import { FileCode, Loader2, Search, X } from "lucide-react";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { useEditorStore } from "../../stores/editorStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { listWorkspaceFiles } from "../../utils/tauriBridge";
import { getFileIcon } from "../../utils/fileIcons";

interface QuickOpenModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function fuzzyScore(candidate: string, query: string): number {
  if (!query) return 1;
  const lowerCand = candidate.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const exactIdx = lowerCand.indexOf(lowerQuery);
  if (exactIdx >= 0) {
    // Prefer basename / earlier matches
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

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({ isOpen, onClose }) => {
  const { rootPath, currentServerId, tree } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const { openFile, tabs } = useEditorStore();
  const { isMobile, setMobileTab } = useLayoutStore();

  const effectiveServerId = activeServerId || currentServerId;

  const [query, setQuery] = useState("");
  const [remoteFiles, setRemoteFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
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
  }, [isOpen, effectiveServerId, rootPath]);

  // Merge remote index with loaded tree entries & open tabs so quick open works immediately even before remote list finishes
  const allFiles = useMemo(() => {
    const set = new Set<string>();
    const prefix = rootPath ? rootPath.replace(/\/+$/, "") + "/" : "";

    for (const f of remoteFiles) {
      if (f) set.add(f);
    }

    Object.values(tree).forEach((entries) => {
      for (const entry of entries) {
        if (!entry.is_dir) {
          const rel = prefix && entry.path.startsWith(prefix)
            ? entry.path.slice(prefix.length)
            : entry.path;
          set.add(rel);
        }
      }
    });

    for (const t of tabs) {
      if (!effectiveServerId || t.serverId === effectiveServerId) {
        const rel = prefix && t.path.startsWith(prefix)
          ? t.path.slice(prefix.length)
          : t.path;
        set.add(rel);
      }
    }

    return Array.from(set);
  }, [remoteFiles, tree, tabs, rootPath, effectiveServerId]);

  const filteredFiles = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return allFiles.slice(0, 60);
    }
    return allFiles
      .map((path) => ({ path, score: fuzzyScore(path, trimmed) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
      .map((item) => item.path);
  }, [allFiles, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [filteredFiles.length, query]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const el = container.children[selectedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!isOpen) return null;

  const handleOpenSelected = (relOrAbs: string) => {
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

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filteredFiles.length > 0 ? Math.min(prev + 1, filteredFiles.length - 1) : 0
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filteredFiles[selectedIndex];
      if (target) {
        handleOpenSelected(target);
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
          <Search className="w-5 h-5 text-vscode-activityBarActive flex-shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              rootPath
                ? "输入文件名或路径快速跳转 (Quick Open · Ctrl+P)..."
                : "请先打开远程工作区文件夹..."
            }
            className="flex-1 bg-transparent text-sm font-mono text-vscode-textBright placeholder-vscode-textMuted outline-hidden"
          />
          {loading && <Loader2 className="w-4 h-4 animate-spin text-vscode-activityBarActive flex-shrink-0" />}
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
          {!rootPath ? (
            <div className="py-10 text-center text-vscode-textMuted font-sans text-sm">
              当前未打开工作区项目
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
                  onClick={() => handleOpenSelected(relPath)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-vscode-selected text-white shadow-xs"
                      : "text-vscode-text hover:bg-vscode-hover"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {getFileIcon(fileName, false, false) || <FileCode className="w-4 h-4" />}
                    <span className="font-medium text-vscode-textBright truncate flex-shrink-0">
                      {highlightQueryMatch(fileName, query)}
                    </span>
                    {dir && (
                      <span
                        className={`text-xs truncate ${
                          isActive ? "text-white/80" : "text-vscode-textMuted"
                        }`}
                      >
                        {highlightQueryMatch(dir, query)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-1.5 bg-[#1b1b1c] border-t border-vscode-border/70 flex items-center justify-between text-[11px] text-vscode-textMuted">
          <span>{allFiles.length > 0 ? `已索引 ${allFiles.length} 个文件` : "工作区快搜"}</span>
          <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
};
