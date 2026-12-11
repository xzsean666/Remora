import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode,
  FileWarning,
  GitBranch,
  GitMerge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import {
  getSavedMergeTargetBranch,
  useGitStore,
} from "../../../stores/gitStore";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { useEditorStore } from "../../../stores/editorStore";
import { useLayoutStore } from "../../../stores/layoutStore";
import { copyTextToClipboard } from "../../../utils/clipboard";
import {
  formatErrorMessage,
  GitMergeConflictFile,
  GitSyncMergeResult,
} from "../../../utils/tauriBridge";

interface SyncMergeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const CONFLICT_CODE_LABELS: Record<string, string> = {
  UU: "双方同时修改",
  AA: "双方同时新增",
  DD: "双方同时删除",
  AU: "本地新增 / 对端修改",
  UA: "本地修改 / 对端新增",
  DU: "本地删除 / 对端修改",
  UD: "本地修改 / 对端删除",
};

function parseConflictDetailsByFile(details: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!details.trim()) return map;
  const lines = details.split("\n");
  let currentFile: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentFile) {
      map[currentFile] = buffer.join("\n").trim();
    }
    buffer = [];
  };

  for (const line of lines) {
    const match = line.match(/^@@@ FILE: (.+?) @@@$/);
    if (match) {
      flush();
      currentFile = match[1].trim();
    } else if (currentFile) {
      buffer.push(line);
    }
  }
  flush();
  return map;
}

function pickDefaultTargetBranch(
  currentBranch: string | null,
  branches: string[],
  remoteBranches: string[],
  serverId: string | null,
  repoPath: string | null
): string {
  if (serverId && repoPath && currentBranch && currentBranch !== "HEAD") {
    const remembered = getSavedMergeTargetBranch(serverId, repoPath, currentBranch);
    if (remembered && remembered !== currentBranch) {
      return remembered;
    }
  }

  const cleanRemote = remoteBranches.filter(
    (rb) => rb && !rb.includes(" -> ") && rb !== `origin/${currentBranch || ""}`
  );
  const preferredRemoteOrder = [
    "origin/main",
    "origin/master",
    "origin/develop",
    "origin/dev",
  ];
  for (const cand of preferredRemoteOrder) {
    if (cleanRemote.includes(cand)) {
      return cand;
    }
  }
  if (cleanRemote.length > 0) {
    return cleanRemote[0];
  }

  const cleanLocal = branches.filter((b) => b && b !== currentBranch);
  const preferredLocalOrder = ["main", "master", "develop", "dev"];
  for (const cand of preferredLocalOrder) {
    if (cleanLocal.includes(cand)) {
      return cand;
    }
  }
  return cleanLocal[0] || "";
}

export const SyncMergeModal: React.FC<SyncMergeModalProps> = ({
  isOpen,
  onClose,
}) => {
  const {
    currentBranch,
    branches,
    remoteBranches,
    changes,
    upstream,
    isSyncMerging,
    lastSyncMergeResult,
    syncMergeError,
    syncMergeBranch,
    clearSyncMergeResult,
    fetchRemote,
    isFetching,
  } = useGitStore();

  const { currentServerId, rootPath } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const { openFile } = useEditorStore();
  const { isMobile, setMobileTab } = useLayoutStore();

  const effectiveServerId = currentServerId || activeServerId;

  const [selectedTarget, setSelectedTarget] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [result, setResult] = useState<GitSyncMergeResult | null>(null);
  const [copiedDetails, setCopiedDetails] = useState(false);
  const [showRawLog, setShowRawLog] = useState(false);

  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLocalError(null);
    setDropdownOpen(false);
    setSearchTerm("");
    setCopiedDetails(false);
    setShowRawLog(false);

    if (lastSyncMergeResult) {
      setResult(lastSyncMergeResult);
      setSelectedTarget(
        lastSyncMergeResult.target_branch ||
          pickDefaultTargetBranch(
            currentBranch,
            branches,
            remoteBranches,
            effectiveServerId,
            rootPath
          )
      );
    } else {
      setResult(null);
      setSelectedTarget(
        pickDefaultTargetBranch(
          currentBranch,
          branches,
          remoteBranches,
          effectiveServerId,
          rootPath
        )
      );
    }
  }, [isOpen]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [dropdownOpen]);

  const cleanRemoteOptions = useMemo(() => {
    return remoteBranches.filter((rb) => rb && !rb.includes(" -> "));
  }, [remoteBranches]);

  const cleanLocalOptions = useMemo(() => {
    return branches.filter((b) => b && b !== currentBranch);
  }, [branches, currentBranch]);

  const query = searchTerm.trim().toLowerCase();
  const filteredRemotes = useMemo(
    () => cleanRemoteOptions.filter((b) => b.toLowerCase().includes(query)),
    [cleanRemoteOptions, query]
  );
  const filteredLocals = useMemo(
    () => cleanLocalOptions.filter((b) => b.toLowerCase().includes(query)),
    [cleanLocalOptions, query]
  );

  const customBranchOption = useMemo(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed) return null;
    if (
      cleanRemoteOptions.includes(trimmed) ||
      cleanLocalOptions.includes(trimmed)
    ) {
      return null;
    }
    return trimmed;
  }, [searchTerm, cleanRemoteOptions, cleanLocalOptions]);

  const detailsByFile = useMemo(
    () => parseConflictDetailsByFile(result?.conflict_details || ""),
    [result?.conflict_details]
  );

  const rememberedTarget = useMemo(() => {
    if (!effectiveServerId || !rootPath || !currentBranch || currentBranch === "HEAD") {
      return null;
    }
    return getSavedMergeTargetBranch(effectiveServerId, rootPath, currentBranch);
  }, [effectiveServerId, rootPath, currentBranch, isOpen]);

  if (!isOpen) return null;

  const activeBranch = currentBranch || "";
  const isDetached = !activeBranch || activeBranch === "HEAD";
  const selectedIsLocalWithRemote =
    Boolean(selectedTarget) &&
    !selectedTarget.startsWith("origin/") &&
    cleanRemoteOptions.includes(`origin/${selectedTarget}`);

  const handleRefreshBranches = async () => {
    if (!effectiveServerId || !rootPath || isFetching || isSyncMerging) return;
    setLocalError(null);
    try {
      await fetchRemote(effectiveServerId, rootPath);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "刷新远程分支失败");
    }
  };

  const handleExecuteSyncMerge = async () => {
    if (!effectiveServerId || !rootPath || isSyncMerging) return;
    const target = selectedTarget.trim();
    if (!target) {
      setLocalError("请先选择需要合入的目标分支");
      return;
    }
    if (isDetached) {
      setLocalError("当前处于 detached HEAD 状态，无法执行拉取与合并");
      return;
    }

    setLocalError(null);
    setShowRawLog(false);
    setCopiedDetails(false);
    try {
      const res = await syncMergeBranch(effectiveServerId, rootPath, target);
      setResult(res);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "同步合并操作失败");
    }
  };

  const handleOpenConflictFile = (file: GitMergeConflictFile) => {
    if (!effectiveServerId || !rootPath) return;
    const cleanRel = file.path.replace(/^\/+/, "");
    const fullPath = rootPath.endsWith("/")
      ? `${rootPath}${cleanRel}`
      : `${rootPath}/${cleanRel}`;
    openFile(effectiveServerId, fullPath);
    if (isMobile) {
      setMobileTab("editor");
    }
    onClose();
  };

  const handleCopyConflictReport = async () => {
    if (!result) return;
    const lines = [
      `状态: ${result.message}`,
      `当前分支: ${result.current_branch}`,
      `目标分支: ${result.resolved_target_ref || result.target_branch}`,
      `自动回滚: ${result.rolled_back ? "是" : "否"}`,
      "",
      "冲突文件列表:",
      ...result.conflict_files.map(
        (f) => `- [${f.code}] ${f.path} (${CONFLICT_CODE_LABELS[f.code] || "合并冲突"})`
      ),
    ];
    if (result.conflict_details) {
      lines.push("", "冲突位置详情:", result.conflict_details);
    }
    const ok = await copyTextToClipboard(lines.join("\n"));
    if (ok) {
      setCopiedDetails(true);
      setTimeout(() => setCopiedDetails(false), 2000);
    }
  };

  const isConflictResult =
    result?.status === "conflict_rolled_back" ||
    result?.status === "pull_conflict_rolled_back";
  const combinedError = localError || syncMergeError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-12 px-2 sm:px-4 bg-black/70 backdrop-blur-xs select-none overflow-y-auto"
      onClick={() => {
        if (!isSyncMerging) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[88vh] animate-in fade-in zoom-in-95 duration-150 my-auto text-vscode-text text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#252526] border-b border-vscode-border flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitMerge className="w-4 h-4 text-sky-400 flex-shrink-0" />
            <h3 className="text-sm font-semibold text-white truncate">
              同步并合并指定分支 (Pull + Fetch + Merge)
            </h3>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={handleRefreshBranches}
              disabled={isFetching || isSyncMerging}
              className="px-2 py-1 rounded hover:bg-vscode-hover text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              title="执行 git fetch 刷新远程分支列表"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`}
              />
              <span>{isFetching ? "刷新中" : "刷新分支"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={isSyncMerging}
              className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer disabled:opacity-40"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Branch Merge Mapping Bar */}
        <div className="px-4 py-2.5 bg-[#202021] border-b border-vscode-border/70 flex flex-wrap items-center gap-2 flex-shrink-0">
          {/* Target branch selector (Source to merge FROM) */}
          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setDropdownOpen((v) => !v)}
              disabled={isSyncMerging}
              className="px-2.5 py-1 rounded bg-[#141414] hover:bg-[#1a1a1c] border border-vscode-border/80 hover:border-sky-500/70 font-mono text-[11px] text-emerald-300 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="选择要合入到当前分支的目标分支（推荐选择 origin/* 获取远端最新代码）"
            >
              <GitBranch className="w-3 h-3 text-emerald-400 flex-shrink-0" />
              <span className="truncate max-w-[200px]">
                {selectedTarget || "选择要合并的分支"}
              </span>
              {selectedTarget && rememberedTarget === selectedTarget && (
                <span className="px-1 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-700/60 text-[9px] font-sans">
                  上次
                </span>
              )}
              <ChevronDown className="w-3 h-3 text-vscode-textMuted" />
            </button>

            {dropdownOpen && (
              <div className="absolute left-0 top-full mt-1 w-72 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-2xl overflow-hidden flex flex-col">
                <div className="p-1.5 border-b border-vscode-border/60 relative">
                  <Search className="w-3 h-3 text-vscode-textMuted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="搜索或输入分支名 (如 origin/main)..."
                    autoFocus
                    className="w-full bg-[#141414] border border-vscode-border/70 rounded pl-7 pr-2 py-1 text-[11px] text-white outline-hidden"
                  />
                </div>
                <div className="max-h-56 overflow-y-auto p-1 space-y-2">
                  {filteredRemotes.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="px-2 py-0.5 text-[10px] font-semibold text-sky-400 uppercase tracking-wider">
                        远程分支 (fetch origin 后最新)
                      </div>
                      {filteredRemotes.map((b) => {
                        const isSelected = b === selectedTarget;
                        return (
                          <button
                            key={`remote:${b}`}
                            type="button"
                            onClick={() => {
                              setSelectedTarget(b);
                              setDropdownOpen(false);
                            }}
                            className={`w-full px-2 py-1.5 rounded text-left font-mono text-[11px] flex items-center justify-between gap-1 cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-emerald-950/60 text-emerald-200 font-semibold"
                                : "hover:bg-vscode-hover text-vscode-textBright"
                            }`}
                          >
                            <span className="truncate">{b}</span>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              {b === `origin/${activeBranch}` && (
                                <span className="text-[9px] font-sans px-1 rounded bg-[#2a2a2a] text-vscode-textMuted">
                                  同分支远端
                                </span>
                              )}
                              {isSelected && (
                                <Check className="w-3 h-3 text-emerald-400" />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {filteredLocals.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="px-2 py-0.5 text-[10px] font-semibold text-vscode-textMuted uppercase tracking-wider">
                        本地分支 (Local)
                      </div>
                      {filteredLocals.map((b) => {
                        const isSelected = b === selectedTarget;
                        return (
                          <button
                            key={`local:${b}`}
                            type="button"
                            onClick={() => {
                              setSelectedTarget(b);
                              setDropdownOpen(false);
                            }}
                            className={`w-full px-2 py-1.5 rounded text-left font-mono text-[11px] flex items-center justify-between gap-1 cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-sky-950/60 text-sky-200 font-semibold"
                                : "hover:bg-vscode-hover text-vscode-textBright"
                            }`}
                          >
                            <span className="truncate">{b}</span>
                            {isSelected && (
                              <Check className="w-3 h-3 text-sky-400" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {customBranchOption && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTarget(customBranchOption);
                        setDropdownOpen(false);
                      }}
                      className="w-full px-2 py-1.5 rounded text-left font-mono text-[11px] bg-sky-950/30 hover:bg-sky-900/50 text-sky-300 flex items-center justify-between gap-1 cursor-pointer border border-sky-700/40"
                    >
                      <span className="truncate">
                        使用输入分支: {customBranchOption}
                      </span>
                      <ArrowRight className="w-3 h-3 flex-shrink-0" />
                    </button>
                  )}

                  {filteredRemotes.length === 0 &&
                    filteredLocals.length === 0 &&
                    !customBranchOption && (
                      <div className="py-3 text-center text-[11px] text-vscode-textMuted">
                        无匹配分支，可直接输入分支名称
                      </div>
                    )}
                </div>
              </div>
            )}
          </div>

          <ArrowRight className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />

          {/* Current branch badge (Target receiving the merge) */}
          <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#141414] border border-vscode-border/70 font-mono text-[11px] text-sky-300 max-w-full">
            <GitBranch className="w-3 h-3 flex-shrink-0 text-sky-400" />
            <span className="truncate max-w-[180px]" title={activeBranch}>
              {activeBranch || "HEAD"}
            </span>
            <span className="text-[9px] font-sans text-vscode-textMuted">
              (当前分支)
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto flex-1 space-y-3 min-h-0">
          {/* Pipeline Steps Summary */}
          <div className="rounded-lg bg-[#161617] border border-vscode-border/70 p-3 space-y-2">
            <div className="text-[11px] font-semibold text-vscode-textBright flex items-center justify-between">
              <span>执行流程与冲突保护策略</span>
              <span className="text-[10px] font-normal text-amber-300/90 flex items-center gap-1">
                <RotateCcw className="w-3 h-3" />
                <span>遇冲突自动回滚</span>
              </span>
            </div>
            <ol className="space-y-1.5 text-[11px] text-vscode-textMuted">
              <li className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-sky-950/70 border border-sky-700/60 text-sky-300 text-[10px] font-mono flex items-center justify-center flex-shrink-0 mt-0.5">
                  1
                </span>
                <span>
                  <strong className="text-vscode-textBright">拉取当前分支最新代码</strong>
                  {upstream ? ` (git pull ${upstream})` : " (若存在远端同名分支则自动同步)"}
                  ，防止他人同时更新了当前分支。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-sky-950/70 border border-sky-700/60 text-sky-300 text-[10px] font-mono flex items-center justify-center flex-shrink-0 mt-0.5">
                  2
                </span>
                <span>
                  执行 <code className="font-mono text-sky-300">git fetch origin --prune</code>，获取远端所有分支的最新提交记录。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-sky-950/70 border border-sky-700/60 text-sky-300 text-[10px] font-mono flex items-center justify-center flex-shrink-0 mt-0.5">
                  3
                </span>
                <span>
                  将指定分支{" "}
                  <code className="font-mono text-emerald-300">
                    {selectedTarget || "<target>"}
                  </code>{" "}
                  合入 <code className="font-mono text-sky-300">{activeBranch || "当前分支"}</code>；若任一步发生冲突，先记录冲突文件与行号位置，再自动回滚保持工作区干净。
                </span>
              </li>
            </ol>
          </div>

          {selectedIsLocalWithRemote && (
            <div className="p-2.5 rounded-lg bg-amber-950/30 border border-amber-700/50 text-amber-200 text-[11px] flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                <span>
                  当前选择了本地分支 <code className="font-mono">{selectedTarget}</code>。如需确保合入远端最新提交，建议改选{" "}
                  <code className="font-mono text-emerald-300">origin/{selectedTarget}</code>。
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTarget(`origin/${selectedTarget}`)}
                disabled={isSyncMerging}
                className="px-2 py-0.5 rounded bg-amber-800/50 hover:bg-amber-700/60 text-amber-100 text-[10px] flex-shrink-0 cursor-pointer"
              >
                改用 origin/{selectedTarget}
              </button>
            </div>
          )}

          {changes.length > 0 && !result && (
            <div className="p-2.5 rounded-lg bg-[#252526] border border-vscode-border/70 text-vscode-textMuted text-[11px] flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
              <span>
                检测到当前工作区有 {changes.length} 个未提交变更；若与远端变更文件重叠，Git 将安全中止合并并保留你的本地改动。
              </span>
            </div>
          )}

          {/* Error Banner */}
          {combinedError && (
            <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/70 text-red-200 text-[11px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words select-text">
                {combinedError}
              </div>
            </div>
          )}

          {/* Execution Loading State */}
          {isSyncMerging && (
            <div className="p-4 rounded-lg bg-[#161617] border border-sky-700/50 flex items-center gap-3 text-sky-200">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400 flex-shrink-0" />
              <div className="space-y-0.5">
                <div className="font-medium">
                  正在执行 Pull → Fetch Origin → Merge ({selectedTarget})...
                </div>
                <div className="text-[11px] text-vscode-textMuted">
                  若检测到冲突会自动采集冲突位置并回滚，请稍候。
                </div>
              </div>
            </div>
          )}

          {/* Execution Result */}
          {result && !isSyncMerging && (
            <div className="space-y-3">
              {/* Status Card */}
              <div
                className={`p-3 rounded-lg border space-y-2 ${
                  result.success
                    ? "bg-emerald-950/30 border-emerald-700/60 text-emerald-200"
                    : isConflictResult
                      ? "bg-amber-950/35 border-amber-700/70 text-amber-100"
                      : "bg-red-950/35 border-red-700/70 text-red-200"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    {result.success ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                    ) : isConflictResult ? (
                      <RotateCcw className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold text-xs leading-snug select-text">
                        {result.message}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            result.pulled
                              ? "bg-emerald-950/60 border-emerald-700/50 text-emerald-300"
                              : "bg-[#242425] border-vscode-border text-vscode-textMuted"
                          }`}
                        >
                          {result.pulled
                            ? "1. Pull ✓"
                            : result.pull_skipped_reason
                              ? "1. Pull 已跳过"
                              : "1. Pull ✗"}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            result.fetched
                              ? "bg-emerald-950/60 border-emerald-700/50 text-emerald-300"
                              : "bg-[#242425] border-vscode-border text-vscode-textMuted"
                          }`}
                        >
                          {result.fetched ? "2. Fetch origin ✓" : "2. Fetch origin ✗"}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            result.success
                              ? "bg-emerald-950/60 border-emerald-700/50 text-emerald-300"
                              : isConflictResult
                                ? "bg-amber-950/60 border-amber-700/60 text-amber-300"
                                : "bg-[#242425] border-vscode-border text-vscode-textMuted"
                          }`}
                        >
                          {result.success
                            ? `3. Merge (${result.resolved_target_ref || result.target_branch}) ✓`
                            : result.rolled_back
                              ? "3. 冲突已自动回滚"
                              : "3. 未完成合并"}
                        </span>
                      </div>
                      {result.pull_skipped_reason && (
                        <div className="text-[10px] text-vscode-textMuted">
                          注：{result.pull_skipped_reason}
                        </div>
                      )}
                    </div>
                  </div>

                  {isConflictResult && (
                    <button
                      type="button"
                      onClick={handleCopyConflictReport}
                      className="px-2 py-1 rounded bg-[#2a2a2b] hover:bg-[#353536] border border-vscode-border text-[10px] text-vscode-textBright flex items-center gap-1 flex-shrink-0 cursor-pointer"
                      title="复制完整冲突文件与行号报告"
                    >
                      {copiedDetails ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>复制报告</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Conflict Files & Exact Line Locations */}
              {isConflictResult && (
                <div className="rounded-lg bg-[#161617] border border-amber-700/50 overflow-hidden">
                  <div className="px-3 py-2 bg-[#221d15] border-b border-amber-800/40 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-amber-300 font-semibold text-[11px]">
                      <FileWarning className="w-3.5 h-3.5 text-amber-400" />
                      <span>
                        冲突位置提示 ({result.conflict_files.length} 个文件)
                      </span>
                    </div>
                    <span className="text-[10px] text-amber-200/80">
                      工作区已回滚干净，点击文件名可打开定位处理
                    </span>
                  </div>

                  {result.conflict_files.length === 0 ? (
                    <div className="p-3 text-[11px] text-vscode-textMuted">
                      未解析到具体冲突文件路径，请展开下方执行日志查看详情。
                    </div>
                  ) : (
                    <div className="divide-y divide-vscode-border/40">
                      {result.conflict_files.map((cf) => {
                        const snippet = detailsByFile[cf.path];
                        const codeLabel =
                          CONFLICT_CODE_LABELS[cf.code] || "合并冲突";
                        return (
                          <div key={cf.path} className="p-2.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => handleOpenConflictFile(cf)}
                                className="flex items-center gap-1.5 min-w-0 text-left font-mono text-[11px] text-sky-300 hover:text-sky-200 hover:underline cursor-pointer"
                                title="点击在编辑器中打开该文件"
                              >
                                <FileCode className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                                <span className="truncate">{cf.path}</span>
                              </button>
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <span className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/50 text-amber-300 text-[10px]">
                                  {cf.code} · {codeLabel}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleOpenConflictFile(cf)}
                                  className="px-1.5 py-0.5 rounded bg-[#252526] hover:bg-[#323234] border border-vscode-border text-[10px] text-vscode-textBright cursor-pointer"
                                >
                                  打开文件
                                </button>
                              </div>
                            </div>

                            {snippet && (
                              <pre className="p-2 rounded bg-[#101011] border border-vscode-border/60 font-mono text-[10px] text-vscode-text leading-relaxed overflow-x-auto max-h-48 overflow-y-auto select-text whitespace-pre">
                                {snippet}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {result.conflict_details &&
                    Object.keys(detailsByFile).length === 0 && (
                      <pre className="p-2.5 m-2 rounded bg-[#101011] border border-vscode-border/60 font-mono text-[10px] text-vscode-text leading-relaxed overflow-x-auto max-h-52 overflow-y-auto select-text whitespace-pre">
                        {result.conflict_details}
                      </pre>
                    )}
                </div>
              )}

              {/* Collapsible Raw Git Output */}
              {result.output && (
                <div className="rounded-lg bg-[#161617] border border-vscode-border/60 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRawLog((v) => !v)}
                    className="w-full px-3 py-1.5 bg-[#1d1d1e] hover:bg-[#242426] flex items-center justify-between text-[11px] text-vscode-textMuted hover:text-white cursor-pointer"
                  >
                    <span>Git 执行输出日志</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${
                        showRawLog ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {showRawLog && (
                    <pre className="p-2.5 font-mono text-[10px] text-vscode-textMuted leading-relaxed overflow-x-auto max-h-48 overflow-y-auto select-text whitespace-pre-wrap">
                      {result.output}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#252526] border-t border-vscode-border flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-2">
            {result && !isSyncMerging && (
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  clearSyncMergeResult();
                }}
                className="px-2.5 py-1.5 rounded bg-[#2d2d2e] hover:bg-[#3a3a3c] text-vscode-textMuted hover:text-white text-[11px] transition-colors cursor-pointer"
              >
                清除结果
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSyncMerging}
              className="px-3 py-1.5 rounded bg-[#2d2d2e] hover:bg-[#3a3a3c] text-vscode-textBright text-xs transition-colors cursor-pointer disabled:opacity-40"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleExecuteSyncMerge}
              disabled={isSyncMerging || isDetached || !selectedTarget.trim()}
              className="px-3.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
            >
              {isSyncMerging ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ArrowDown className="w-3.5 h-3.5" />
              )}
              <span>
                {isSyncMerging
                  ? "同步合并中..."
                  : selectedTarget
                    ? `拉取并合入 ${selectedTarget}`
                    : "拉取并合入"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
