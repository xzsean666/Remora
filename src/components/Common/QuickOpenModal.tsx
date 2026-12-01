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
      className="fixed inset-0 z-50 flex items-start justify-center pt-12 px-3 bg-black/50 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-[#252526] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[min(70vh,calc(100dvh-4rem))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-2.5 border-b border-vscode-border flex items-center gap-2 bg-[#1f1f1f]">
          <Search className="w-4 h-4 text-vscode-activityBarActive flex-shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              rootPath
                ? "搜索并打开远程工作区文件 (Quick Open · Ctrl+P)..."
                : "请先打开远程工作区文件夹..."
            }
            className="flex-1 bg-transparent text-xs font-mono text-vscode-textBright placeholder-vscode-textMuted outline-hidden"
          />
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-vscode-textMuted flex-shrink-0" />}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors"
            title="关闭 (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div ref={listRef} className="overflow-y-auto flex-1 p-1.5 space-y-0.5 font-mono text-xs">
          {!rootPath ? (
            <div className="py-8 text-center text-vscode-textMuted font-sans">
              当前未打开工作区项目
            </div>
          ) : filteredFiles.length === 0 ? (
            <div className="py-8 text-center text-vscode-textMuted font-sans">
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
                  className={`w-full px-2.5 py-1.5 rounded flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-vscode-selected text-white"
                      : "text-vscode-text hover:bg-vscode-hover"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {getFileIcon(fileName, false, false) || <FileCode className="w-3.5 h-3.5" />}
                    <span className="font-medium text-vscode-textBright truncate flex-shrink-0">
                      {fileName}
                    </span>
                    {dir && (
                      <span
                        className={`text-[10px] truncate ${
                          isActive ? "text-white/75" : "text-vscode-textMuted"
                        }`}
                      >
                        {dir}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
