import React, { useMemo, useRef, useEffect, useState } from "react";
import {
  Search,
  RotateCw,
  X,
  ChevronRight,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  MoreHorizontal,
  Loader2,
  AlertCircle,
  FolderOpen,
  Replace,
  Check,
} from "lucide-react";
import { useSearchStore } from "../../../stores/searchStore";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { useEditorStore } from "../../../stores/editorStore";
import { useLayoutStore } from "../../../stores/layoutStore";
import { getFileIcon } from "../../../utils/fileIcons";

export const SearchPanel: React.FC = () => {
  const {
    query,
    replaceQuery,
    showReplace,
    isCaseSensitive,
    isWholeWord,
    isRegex,
    includePattern,
    excludePattern,
    showDetails,
    searching,
    replacing,
    results,
    error,
    collapsedFiles,
    setQuery,
    setReplaceQuery,
    toggleShowReplace,
    toggleCaseSensitive,
    toggleWholeWord,
    toggleRegex,
    setIncludePattern,
    setExcludePattern,
    toggleShowDetails,
    toggleFileCollapse,
    collapseAll,
    expandAll,
    clearSearch,
    executeSearch,
    replaceInFiles,
  } = useSearchStore();

  const { currentServerId, rootPath } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const { openFile } = useEditorStore();
  const { isMobile, setMobileTab } = useLayoutStore();

  const [confirmReplaceAll, setConfirmReplaceAll] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const effectiveServerId = activeServerId || currentServerId;

  // Auto-focus the input on mount or when activated
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSearch = () => {
    if (effectiveServerId && rootPath) {
      executeSearch(effectiveServerId, rootPath);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSearch();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === "c") {
        e.preventDefault();
        toggleCaseSensitive();
        if (query.trim()) setTimeout(handleSearch, 0);
      } else if (k === "w") {
        e.preventDefault();
        toggleWholeWord();
        if (query.trim()) setTimeout(handleSearch, 0);
      } else if (k === "r") {
        e.preventDefault();
        toggleRegex();
        if (query.trim()) setTimeout(handleSearch, 0);
      }
    }
  };

  const handleItemClick = (filePath: string, line: number, col: number) => {
    if (!effectiveServerId) return;
    openFile(effectiveServerId, filePath, false, { line, ch: col });
    if (isMobile) {
      setMobileTab("editor");
    }
  };

  const highlightRegex = useMemo(() => {
    if (!query) return null;
    try {
      const flags = isCaseSensitive ? "g" : "gi";
      let pattern = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (isWholeWord) {
        pattern = `\\b${pattern}\\b`;
      }
      return new RegExp(pattern, flags);
    } catch {
      return null;
    }
  }, [query, isCaseSensitive, isRegex, isWholeWord]);

  const renderHighlightedLine = (
    content: string,
    matchStart?: number,
    matchEnd?: number
  ) => {
    if (!query) return content;
    if (highlightRegex) {
      try {
        highlightRegex.lastIndex = 0;
        const parts: React.ReactNode[] = [];
        let lastIndex = 0;
        let match: RegExpExecArray | null;

        while ((match = highlightRegex.exec(content)) !== null) {
          if (match.index > lastIndex) {
            parts.push(content.substring(lastIndex, match.index));
          }
          parts.push(
            <span
              key={match.index}
              className="bg-amber-500/30 text-amber-200 font-semibold px-1 rounded-xs border border-amber-400/60"
            >
              {match[0]}
            </span>
          );
          lastIndex = highlightRegex.lastIndex;
          if (match[0].length === 0) {
            highlightRegex.lastIndex++;
          }
        }
        if (lastIndex < content.length) {
          parts.push(content.substring(lastIndex));
        }
        if (parts.length > 0) {
          return parts;
        }
      } catch {
        // Fall through to UTF-16 byte/char offsets calculated by the backend
      }
    }

    if (
      typeof matchStart === "number" &&
      typeof matchEnd === "number" &&
      matchStart >= 0 &&
      matchEnd > matchStart &&
      matchEnd <= content.length
    ) {
      return (
        <>
          {content.slice(0, matchStart)}
          <span className="bg-amber-500/30 text-amber-200 font-semibold px-1 rounded-xs border border-amber-400/60">
            {content.slice(matchStart, matchEnd)}
          </span>
          {content.slice(matchEnd)}
        </>
      );
    }

    return content;
  };

  if (!effectiveServerId || !rootPath) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-4 text-center select-none text-vscode-textMuted">
        <FolderOpen className="w-10 h-10 mb-3 opacity-30" />
        <span className="text-xs font-medium text-vscode-textBright mb-1">
          No Workspace Open
        </span>
        <p className="text-[11px] leading-relaxed">
          Open a remote project folder in Project Explorer to search across files.
        </p>
      </div>
    );
  }

  const allCollapsed = results && results.files.length > 0 && results.files.every((f) => collapsedFiles[f.path]);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-vscode-sidebar text-vscode-text select-none text-xs">
      {/* Top Controls Header */}
      <div className="p-2.5 border-b border-vscode-border/60 flex flex-col gap-2 bg-[#202021]">
        {/* Prominent Search Input Box + Replace Toggle + Primary Search Button */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setConfirmReplaceAll(false);
              toggleShowReplace();
            }}
            title={showReplace ? "收起替换栏" : "展开跨文件替换"}
            className="p-1 rounded text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10 transition-colors flex-shrink-0 cursor-pointer"
          >
            {showReplace ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>

          <div className="flex-1 min-w-0 flex items-center bg-[#141414] border border-vscode-border/90 rounded-lg px-2.5 py-1.5 focus-within:border-vscode-activityBarActive focus-within:ring-2 focus-within:ring-vscode-activityBarActive/30 transition-all shadow-inner">
            <Search className="w-4 h-4 text-vscode-activityBarActive mr-2 flex-shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setConfirmReplaceAll(false);
                setQuery(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              placeholder="输入关键词全项目搜索 (Enter)..."
              className="flex-1 min-w-0 bg-transparent text-[13px] text-vscode-textBright placeholder-vscode-textMuted/70 outline-hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setConfirmReplaceAll(false);
                  clearSearch();
                }}
                title="清空搜索"
                className="p-1 text-vscode-textMuted hover:text-white rounded hover:bg-white/10 flex-shrink-0 cursor-pointer transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setConfirmReplaceAll(false);
              handleSearch();
            }}
            disabled={searching || replacing || !query.trim()}
            title="执行跨文件搜索 (Enter)"
            className="px-3 py-1.5 rounded-lg bg-vscode-activityBarActive hover:brightness-110 text-white text-xs font-medium flex items-center gap-1 flex-shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-xs"
          >
            {searching ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            <span>搜索</span>
          </button>
        </div>

        {/* Cross-File Replace Bar */}
        {showReplace && (
          <div className="flex items-center gap-1.5 pl-6">
            <div className="flex-1 min-w-0 flex items-center bg-[#141414] border border-vscode-border/90 rounded-lg px-2.5 py-1 focus-within:border-vscode-activityBarActive transition-all">
              <Replace className="w-3.5 h-3.5 text-amber-400 mr-2 flex-shrink-0" />
              <input
                type="text"
                value={replaceQuery}
                onChange={(e) => {
                  setConfirmReplaceAll(false);
                  setReplaceQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && results && results.total_matches > 0) {
                    e.preventDefault();
                    setConfirmReplaceAll(true);
                  }
                }}
                placeholder="替换为... (支持空串删除)"
                className="flex-1 min-w-0 bg-transparent text-[12px] text-vscode-textBright placeholder-vscode-textMuted/70 outline-hidden"
              />
              {replaceQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReplaceAll(false);
                    setReplaceQuery("");
                  }}
                  title="清空替换词"
                  className="p-0.5 text-vscode-textMuted hover:text-white rounded hover:bg-white/10 flex-shrink-0 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {!confirmReplaceAll ? (
              <button
                type="button"
                onClick={() => setConfirmReplaceAll(true)}
                disabled={
                  replacing ||
                  searching ||
                  !query.trim() ||
                  !results ||
                  results.total_matches === 0
                }
                title="替换所有匹配结果"
                className="px-2.5 py-1 rounded-lg bg-amber-600/80 hover:bg-amber-600 text-white text-[11px] font-medium flex items-center gap-1 flex-shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {replacing ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Replace className="w-3 h-3" />
                )}
                <span>全部替换</span>
              </button>
            ) : (
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    setConfirmReplaceAll(false);
                    if (effectiveServerId && rootPath) {
                      await replaceInFiles(effectiveServerId, rootPath);
                    }
                  }}
                  disabled={replacing}
                  className="px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  title={`确认替换 ${results?.total_files ?? 0} 个文件中的匹配`}
                >
                  <Check className="w-3 h-3" />
                  <span>确认({results?.total_files ?? 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplaceAll(false)}
                  className="px-1.5 py-1 rounded bg-vscode-bg border border-vscode-border text-vscode-textMuted hover:text-white text-[11px] cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        )}

        {/* Dedicated Search Option Flags & Path Filters Row */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 text-xs font-mono">
            <button
              type="button"
              onClick={() => {
                toggleCaseSensitive();
                if (query.trim()) setTimeout(handleSearch, 0);
              }}
              title="区分大小写 (Alt+C)"
              className={`px-2 py-0.5 rounded border cursor-pointer transition-colors ${
                isCaseSensitive
                  ? "bg-vscode-activityBarActive border-vscode-activityBarActive text-white font-bold shadow-2xs"
                  : "bg-vscode-bg/70 border-vscode-border/70 text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10"
              }`}
            >
              Aa
            </button>

            <button
              type="button"
              onClick={() => {
                toggleWholeWord();
                if (query.trim()) setTimeout(handleSearch, 0);
              }}
              title="全字匹配 (Alt+W)"
              className={`px-2 py-0.5 rounded border cursor-pointer transition-colors ${
                isWholeWord
                  ? "bg-vscode-activityBarActive border-vscode-activityBarActive text-white font-bold shadow-2xs"
                  : "bg-vscode-bg/70 border-vscode-border/70 text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10"
              }`}
            >
              \b
            </button>

            <button
              type="button"
              onClick={() => {
                toggleRegex();
                if (query.trim()) setTimeout(handleSearch, 0);
              }}
              title="使用正则表达式 (Alt+R)"
              className={`px-2 py-0.5 rounded border cursor-pointer transition-colors ${
                isRegex
                  ? "bg-vscode-activityBarActive border-vscode-activityBarActive text-white font-bold shadow-2xs"
                  : "bg-vscode-bg/70 border-vscode-border/70 text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10"
              }`}
            >
              .*
            </button>
          </div>

          <button
            type="button"
            onClick={toggleShowDetails}
            title="展开/收起包含与排除路径筛选"
            className={`px-2 py-0.5 rounded border text-[11px] flex items-center gap-1 cursor-pointer transition-colors ${
              showDetails || includePattern.trim() || excludePattern.trim()
                ? "border-vscode-activityBarActive/70 text-sky-300 bg-vscode-activityBarActive/15"
                : "border-vscode-border/70 bg-vscode-bg/70 text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10"
            }`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
            <span>路径筛选</span>
            {(includePattern.trim() || excludePattern.trim()) && (
              <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
            )}
          </button>
        </div>

        {/* Collapsible Details: files to include & exclude */}
        {showDetails && (
          <div className="flex flex-col gap-2 pt-1 text-xs animate-fadeIn">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] text-vscode-textMuted uppercase tracking-wider font-semibold">
                包含文件 (files to include)
              </span>
              <input
                type="text"
                value={includePattern}
                onChange={(e) => setIncludePattern(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="例如: *.md, *.ts, src/**"
                className="w-full bg-[#141414] border border-vscode-border rounded-md px-2.5 py-1.5 text-xs text-vscode-textBright placeholder-vscode-textMuted/50 outline-hidden focus:border-vscode-activityBarActive"
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[10px] text-vscode-textMuted uppercase tracking-wider font-semibold">
                排除文件 (files to exclude)
              </span>
              <input
                type="text"
                value={excludePattern}
                onChange={(e) => setExcludePattern(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="例如: dist, build, *.min.js"
                className="w-full bg-[#141414] border border-vscode-border rounded-md px-2.5 py-1.5 text-xs text-vscode-textBright placeholder-vscode-textMuted/50 outline-hidden focus:border-vscode-activityBarActive"
              />
            </div>
          </div>
        )}

        {/* Action and Summary Bar */}
        <div className="flex items-center justify-between text-[11px] text-vscode-textMuted pt-0.5">
          <div className="truncate min-w-0 pr-1">
            {searching ? (
              <span className="flex items-center gap-1.5 text-sky-300 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在远程搜索...
              </span>
            ) : results ? (
              <span className="truncate text-vscode-textBright/90">
                共 <strong className="text-sky-300">{results.total_matches}</strong> 处匹配 ·{" "}
                <strong>{results.total_files}</strong> 个文件
                <span className="text-vscode-textMuted/70 ml-1">
                  ({results.duration_ms}ms · {results.engine_used})
                </span>
              </span>
            ) : (
              <span className="truncate">工作区: {rootPath.split("/").pop() || rootPath}</span>
            )}
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            {results && results.files.length > 0 && (
              <button
                onClick={allCollapsed ? expandAll : collapseAll}
                title={allCollapsed ? "全部展开" : "全部折叠"}
                className="p-1 rounded hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
              >
                {allCollapsed ? (
                  <ChevronsUpDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                )}
              </button>
            )}

            <button
              onClick={handleSearch}
              disabled={searching}
              title="重新执行搜索 (Enter)"
              className="p-1 rounded hover:bg-white/10 hover:text-white transition-colors disabled:opacity-40 cursor-pointer"
            >
              <RotateCw className={`w-3.5 h-3.5 ${searching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Results / Feedback Area */}
      <div className="flex-1 min-h-0 overflow-y-auto p-1 font-mono text-[12px]">
        {error && (
          <div className="p-3 m-2 bg-red-950/40 border border-red-800/60 rounded flex items-start gap-2 text-red-300 text-xs">
            <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 flex-shrink-0" />
            <div className="flex flex-col gap-1 min-w-0">
              <span className="font-semibold">Search Failed</span>
              <span className="text-[11px] text-red-300/80 break-words">{error}</span>
            </div>
          </div>
        )}

        {results && results.total_matches === 0 && !searching && (
          <div className="p-6 text-center text-vscode-textMuted font-sans text-xs">
            No results found for <span className="text-vscode-textBright font-semibold">"{query}"</span>
          </div>
        )}

        {results && results.truncated && (
          <div className="px-3 py-1.5 mb-1 bg-amber-950/40 border border-amber-800/40 rounded text-amber-300/90 text-[11px] font-sans">
            Results capped at first 1,000 matches. Use specific filters to narrow search.
          </div>
        )}

        {results &&
          results.files.map((file) => {
            const isCollapsed = !!collapsedFiles[file.path];
            const fileName = file.relative_path.split("/").pop() || file.relative_path;
            const dirPath = file.relative_path.includes("/")
              ? file.relative_path.substring(0, file.relative_path.lastIndexOf("/"))
              : "";

            return (
              <div key={file.path} className="mb-0.5">
                {/* File Header Row */}
                <div
                  onClick={() => toggleFileCollapse(file.path)}
                  className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-white/5 cursor-pointer text-vscode-textBright group"
                >
                  <span className="text-vscode-textMuted flex-shrink-0">
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </span>

                  <span className="flex-shrink-0">
                    {getFileIcon(fileName, false, false)}
                  </span>

                  <span className="font-medium text-vscode-textBright truncate text-xs">
                    {fileName}
                  </span>

                  {dirPath && (
                    <span className="text-vscode-textMuted/60 text-[10px] truncate ml-0.5">
                      {dirPath}
                    </span>
                  )}

                  {showReplace && (
                    <button
                      type="button"
                      disabled={replacing}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (effectiveServerId && rootPath) {
                          replaceInFiles(effectiveServerId, rootPath, [file.path]);
                        }
                      }}
                      title="仅替换此文件中的匹配"
                      className="opacity-0 group-hover:opacity-100 ml-1 p-0.5 rounded hover:bg-amber-600/30 text-amber-400 transition-opacity flex-shrink-0 cursor-pointer"
                    >
                      <Replace className="w-3 h-3" />
                    </button>
                  )}

                  <span className="ml-auto bg-vscode-selected text-white text-[10px] font-semibold px-1.5 py-0.2 rounded-full flex-shrink-0">
                    {file.matches.length}
                  </span>
                </div>

                {/* File Line Matches */}
                {!isCollapsed && (
                  <div className="flex flex-col ml-5 border-l border-vscode-border/30 pl-1 my-0.5">
                    {file.matches.map((match, idx) => (
                      <div
                        key={`${match.line_number}-${match.column_number}-${idx}`}
                        onClick={() => handleItemClick(file.path, match.line_number, match.column_number)}
                        className="flex items-baseline gap-2 px-1.5 py-0.5 rounded hover:bg-vscode-selected/30 cursor-pointer text-vscode-text group"
                        title={`Line ${match.line_number}, Col ${match.column_number}`}
                      >
                        <span className="text-vscode-textMuted/70 text-[11px] select-none min-w-[28px] text-right font-mono flex-shrink-0">
                          {match.line_number}
                        </span>

                        <div className="truncate text-xs font-mono whitespace-pre min-w-0 text-vscode-text/90 group-hover:text-vscode-textBright">
                          {renderHighlightedLine(
                            match.line_content,
                            match.match_start,
                            match.match_end
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
};
