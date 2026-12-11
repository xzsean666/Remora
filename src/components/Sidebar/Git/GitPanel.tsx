import React, { Suspense, lazy, useEffect, useState, useRef } from "react";
import {
  GitBranch,
  GitMerge,
  GitPullRequest,
  RefreshCw,
  FileCode,
  Eye,
  X,
  AlertCircle,
  FolderGit2,
  ChevronDown,
  ChevronRight,
  Terminal,
  Github,
  Check,
  Sparkles,
  Settings,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  GitCommit,
  Languages,
  Cloud,
  History,
  Copy,
  Clock,
  User,
  RotateCw,
  Plus,
  Minus,
  Undo2,
  Loader2,
  Columns2,
  Rows3,
  ExternalLink,
  Zap,
} from "lucide-react";
import { useGitStore, GitFileChange, GitCommitInfo } from "../../../stores/gitStore";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { useEditorStore } from "../../../stores/editorStore";
import { useLayoutStore } from "../../../stores/layoutStore";
import { BranchSwitchModal } from "./BranchSwitchModal";
import { AiConfigModal } from "./AiConfigModal";
import { CreatePrModal } from "./CreatePrModal";
import { ActionsModal } from "./ActionsModal";
import { SyncMergeModal } from "./SyncMergeModal";
import { copyTextToClipboard } from "../../../utils/clipboard";
import { getGitFileHead, safeInvoke } from "../../../utils/tauriBridge";

const DiffViewer = lazy(() =>
  import("../../Editor/DiffViewer").then((m) => ({ default: m.DiffViewer }))
);

export const GitPanel: React.FC = () => {
  const {
    isRepo,
    currentBranch,
    branches,
    remoteBranches,
    changes,
    loading,
    error,
    selectedDiffFile,
    diffContent,
    diffLoading,
    ghAuth,
    ghLoading,
    commitMessage,
    commitLang,
    isOperating,
    operatingAction,
    aiGenerating,
    upstream,
    ahead,
    behind,
    outgoingCommits,
    incomingCommits,
    recentCommits,
    isFetching,
    lastSyncMergeResult,
    clearSyncMergeResult,
    selectedCommit,
    commitDetail,
    commitDetailLoading,
    setCommitMessage,
    setCommitLang,
    fetchStatus,
    fetchRemote,
    fetchGhAuth,
    switchGhAccount,
    fetchDiff,
    clearDiff,
    fetchCommitDetail,
    clearCommitDetail,
    stageChanges,
    unstageChanges,
    discardChange,
    commitChanges,
    pushChanges,
    pullChanges,
    syncChanges,
    generateAiCommit,
  } = useGitStore();

  const { currentServerId, rootPath } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const { openFile, openDiffTab } = useEditorStore();
  const { isMobile, setMobileTab, setTerminalOpen } = useLayoutStore();

  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [isSyncMergeModalOpen, setIsSyncMergeModalOpen] = useState(false);
  const [isPrModalOpen, setIsPrModalOpen] = useState(false);
  const [isActionsModalOpen, setIsActionsModalOpen] = useState(false);
  const [isAiModalOpen, setIsAiModalOpen] = useState(false);
  const [isGhMenuOpen, setIsGhMenuOpen] = useState(false);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);

  // Accordion open/close states
  const [isStagedOpen, setIsStagedOpen] = useState(true);
  const [isChangesOpen, setIsChangesOpen] = useState(true);
  const [isOutgoingOpen, setIsOutgoingOpen] = useState(true);
  const [isIncomingOpen, setIsIncomingOpen] = useState(true);
  const [isRecentOpen, setIsRecentOpen] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [sideDiffData, setSideDiffData] = useState<{ original: string; modified: string } | null>(null);
  const [diffViewStyle, setDiffViewStyle] = useState<"split" | "unified">("split");

  const ghMenuRef = useRef<HTMLDivElement>(null);
  const effectiveServerId = currentServerId || activeServerId;
  const isEffectiveServerConn = useConnectionStore((s) =>
    Boolean(effectiveServerId && s.serverStates[effectiveServerId] === "connected")
  );

  const stagedChanges = changes.filter((c) => c.staged);
  const unstagedChanges = changes.filter(
    (c) => c.unstaged ?? !c.staged
  );

  // Auto-expand outgoing when ahead > 0 or incoming when behind > 0
  useEffect(() => {
    if (ahead > 0) setIsOutgoingOpen(true);
  }, [ahead]);

  useEffect(() => {
    if (behind > 0) setIsIncomingOpen(true);
  }, [behind]);

  // Auto-fetch status on server, rootPath, or connection readiness change (fetchStatus already updates ghAuth)
  useEffect(() => {
    if (!effectiveServerId || !rootPath || !isEffectiveServerConn) {
      return;
    }
    fetchStatus(effectiveServerId, rootPath);
  }, [effectiveServerId, rootPath, isEffectiveServerConn, fetchStatus]);

  // Click outside to close gh dropdown menu
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ghMenuRef.current && !ghMenuRef.current.contains(e.target as Node)) {
        setIsGhMenuOpen(false);
      }
    };
    if (isGhMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isGhMenuOpen]);

  // Auto-dismiss success message
  useEffect(() => {
    if (actionSuccessMsg) {
      const timer = setTimeout(() => setActionSuccessMsg(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [actionSuccessMsg]);

  const handleRefresh = () => {
    if (effectiveServerId && rootPath) {
      fetchStatus(effectiveServerId, rootPath);
    }
  };

  const handleFetch = async () => {
    if (!effectiveServerId || !rootPath) return;
    try {
      await fetchRemote(effectiveServerId, rootPath);
      setActionSuccessMsg("已获取远端最新分支与提交状态");
    } catch {}
  };

  const handleOpenCommit = (commit: GitCommitInfo) => {
    if (!effectiveServerId || !rootPath) return;
    fetchCommitDetail(effectiveServerId, rootPath, commit);
  };

  const handleOpenFile = (change: GitFileChange) => {
    if (!rootPath || !effectiveServerId) return;
    const fullPath = rootPath.endsWith("/")
      ? `${rootPath}${change.path}`
      : `${rootPath}/${change.path}`;
    openFile(effectiveServerId, fullPath);
    if (isMobile) {
      setMobileTab("editor");
    }
  };

  const handleViewDiff = async (e: React.MouseEvent, change: GitFileChange) => {
    e.stopPropagation();
    if (!effectiveServerId || !rootPath) return;
    setSideDiffData(null);
    fetchDiff(effectiveServerId, rootPath, change.path);

    const fullPath = rootPath.endsWith("/")
      ? `${rootPath}${change.path}`
      : `${rootPath}/${change.path}`;

    try {
      const [headText, workRes] = await Promise.all([
        change.status === "U" || change.status === "A"
          ? Promise.resolve("")
          : getGitFileHead(effectiveServerId, rootPath, change.path).catch(() => ""),
        change.status === "D"
          ? Promise.resolve({ content: "" })
          : safeInvoke<{ content: string }>("sftp_read_file", {
              serverId: effectiveServerId,
              path: fullPath,
            }).catch(() => ({ content: "" })),
      ]);
      setSideDiffData({
        original: headText || "",
        modified: workRes.content || "",
      });
    } catch {
      setSideDiffData(null);
    }
  };

  const handleCommit = async () => {
    if (!effectiveServerId || !rootPath || !commitMessage.trim()) return;
    try {
      const stageAll = stagedChanges.length === 0;
      await commitChanges(effectiveServerId, rootPath, stageAll);
      setActionSuccessMsg("Commit 提交成功");
    } catch {
      // Error is set in gitStore
    }
  };

  const handleStage = async (e: React.MouseEvent, filePath?: string) => {
    e.stopPropagation();
    if (!effectiveServerId || !rootPath) return;
    try {
      await stageChanges(effectiveServerId, rootPath, filePath);
    } catch {}
  };

  const handleUnstage = async (e: React.MouseEvent, filePath?: string) => {
    e.stopPropagation();
    if (!effectiveServerId || !rootPath) return;
    try {
      await unstageChanges(effectiveServerId, rootPath, filePath);
    } catch {}
  };

  const handleDiscard = async (e: React.MouseEvent, change: GitFileChange) => {
    e.stopPropagation();
    if (!effectiveServerId || !rootPath) return;
    setConfirmDiscardPath(null);
    try {
      await discardChange(
        effectiveServerId,
        rootPath,
        change.path,
        change.status === "U" || change.raw_status === "??"
      );
      setActionSuccessMsg(`已撤销更改: ${change.path}`);
    } catch {}
  };

  const handlePush = async () => {
    if (!effectiveServerId || !rootPath) return;
    try {
      await pushChanges(effectiveServerId, rootPath);
      setActionSuccessMsg("Push 推送成功");
    } catch {}
  };

  const handlePull = async () => {
    if (!effectiveServerId || !rootPath) return;
    try {
      await pullChanges(effectiveServerId, rootPath);
      setActionSuccessMsg("Pull 拉取成功");
    } catch {}
  };

  const handleSync = async () => {
    if (!effectiveServerId || !rootPath) return;
    try {
      await syncChanges(effectiveServerId, rootPath);
      setActionSuccessMsg("Sync 同步成功");
    } catch {}
  };

  const handleGenerateAiCommit = async () => {
    if (!effectiveServerId || !rootPath) return;
    await generateAiCommit(effectiveServerId, rootPath);
  };

  const handleSwitchAccount = async (account: string) => {
    if (!effectiveServerId || account === ghAuth?.active_account) {
      setIsGhMenuOpen(false);
      return;
    }
    try {
      await switchGhAccount(effectiveServerId, account);
      setIsGhMenuOpen(false);
      setActionSuccessMsg(`已切换至 GitHub 账号: ${account}`);
    } catch {}
  };

  const toggleLanguage = () => {
    setCommitLang(commitLang === "en" ? "zh" : "en");
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "M":
        return <span className="text-amber-400 font-bold text-[10px] w-3.5 text-center flex-shrink-0" title="Modified">M</span>;
      case "A":
        return <span className="text-emerald-400 font-bold text-[10px] w-3.5 text-center flex-shrink-0" title="Added">A</span>;
      case "D":
        return <span className="text-red-400 font-bold text-[10px] w-3.5 text-center flex-shrink-0" title="Deleted">D</span>;
      case "U":
        return <span className="text-emerald-300 font-bold text-[10px] w-3.5 text-center flex-shrink-0" title="Untracked">U</span>;
      case "R":
        return <span className="text-sky-400 font-bold text-[10px] w-3.5 text-center flex-shrink-0" title="Renamed">R</span>;
      default:
        return <span className="text-gray-400 font-bold text-[10px] w-3.5 text-center flex-shrink-0">{status}</span>;
    }
  };

  return (
    <div className="w-full h-full flex flex-col bg-vscode-sidebar text-vscode-text select-none overflow-hidden">
      {/* Header */}
      <div className="h-9 px-3 border-b border-vscode-border/80 flex items-center justify-between flex-shrink-0 bg-vscode-sidebar">
        <div className="flex items-center gap-1.5 font-semibold text-vscode-textBright uppercase tracking-wider text-[11px]">
          <FolderGit2 className="w-3.5 h-3.5 text-vscode-activityBarActive" />
          <span>Source Control</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleFetch}
            disabled={loading || isOperating || isFetching}
            className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-sky-300 transition-colors cursor-pointer disabled:opacity-50"
            title="获取远程更新并探测最新提交 (git fetch)"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin text-sky-400" : ""}`} />
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading || isOperating || isFetching}
            className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer disabled:opacity-50"
            title="刷新 Git 与 GitHub 状态"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || ghLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {!rootPath ? (
          <div className="p-4 text-center text-xs text-vscode-textMuted">
            <p>请先在工作区打开一个远程目录</p>
          </div>
        ) : !isRepo ? (
          loading ? (
            <div className="p-6 text-center space-y-2.5 text-vscode-textMuted">
              <Loader2 className="w-6 h-6 animate-spin text-vscode-activityBarActive mx-auto" />
              <p className="text-xs">正在检测 Git 仓库状态...</p>
            </div>
          ) : error ? (
            <div className="p-5 text-center space-y-3">
              <AlertCircle className="w-7 h-7 text-amber-400/80 mx-auto" />
              <p className="text-xs font-medium text-vscode-textBright">
                Git 状态检测失败
              </p>
              <p className="text-[11px] text-rose-300/90 font-mono break-all bg-rose-500/10 border border-rose-500/20 rounded p-2 text-left">
                {error}
              </p>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={!isEffectiveServerConn}
                className="px-3 py-1.5 rounded bg-vscode-activityBarActive hover:brightness-110 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重新检测</span>
              </button>
            </div>
          ) : (
            <div className="p-6 text-center space-y-3">
              <FolderGit2 className="w-8 h-8 text-vscode-textMuted/40 mx-auto" />
              <p className="text-xs text-vscode-textMuted">
                当前目录不是 Git 仓库
              </p>
              <p className="text-[11px] text-vscode-textMuted/70">
                在终端中运行 <code className="bg-[#1e1e1e] px-1 py-0.5 rounded text-gray-300">git init</code> 即可初始化。
              </p>
              <button
                type="button"
                onClick={() => {
                  setTerminalOpen(true);
                  if (isMobile) setMobileTab("terminal");
                }}
                className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3e3e3e] text-vscode-textBright text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-amber-400" />
                <span>打开终端</span>
              </button>
            </div>
          )
        ) : (
          <div className="flex flex-col h-full">
            {/* Branch & GitHub Account Toolbar */}
            <div className="p-2 border-b border-vscode-border/50 bg-[#202021] flex-shrink-0 space-y-1.5">
              {/* Branch Selector & Workflow Actions */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsBranchModalOpen(true)}
                  className="flex-1 min-w-[100px] px-2 py-1 rounded bg-vscode-bg hover:bg-vscode-hover border border-vscode-border/70 hover:border-vscode-activityBarActive/80 flex items-center justify-between text-xs font-mono text-vscode-textBright transition-colors cursor-pointer group shadow-2xs"
                  title={`点击查看本地 (${branches.length}) 与远程 (${remoteBranches.length}) 分支并切换`}
                >
                  <div className="flex items-center gap-1.5 truncate">
                    <GitBranch className="w-3.5 h-3.5 text-vscode-activityBarActive flex-shrink-0" />
                    <span className="font-semibold truncate">{currentBranch || "HEAD detached"}</span>
                  </div>
                  <div className="flex items-center gap-1 text-[10px] text-vscode-textMuted group-hover:text-white flex-shrink-0">
                    <span>
                      {remoteBranches.length > 0
                        ? `${branches.length}/${remoteBranches.length}`
                        : branches.length}
                    </span>
                    <ChevronDown className="w-3 h-3" />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setIsSyncMergeModalOpen(true)}
                  disabled={!currentBranch || currentBranch === "HEAD"}
                  className="px-2 py-1 rounded bg-sky-950/50 hover:bg-sky-900/70 border border-sky-700/60 hover:border-sky-500 text-xs font-medium text-sky-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0 shadow-2xs"
                  title="拉取当前分支最新代码、fetch origin 并合并指定分支（遇冲突自动回滚并提示冲突位置）"
                >
                  <GitMerge className="w-3.5 h-3.5 text-sky-400" />
                  <span>Merge</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsPrModalOpen(true)}
                  disabled={!currentBranch || currentBranch === "HEAD"}
                  className="px-2 py-1 rounded bg-emerald-950/50 hover:bg-emerald-900/70 border border-emerald-700/60 hover:border-emerald-500 text-xs font-medium text-emerald-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0 shadow-2xs"
                  title="发起 Pull Request、AI 生成 PR 描述并检测已合入提交"
                >
                  <GitPullRequest className="w-3.5 h-3.5 text-emerald-400" />
                  <span>PR</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsActionsModalOpen(true)}
                  className="px-2 py-1 rounded bg-amber-950/50 hover:bg-amber-900/70 border border-amber-700/60 hover:border-amber-500 text-xs font-medium text-amber-200 flex items-center gap-1 transition-colors cursor-pointer flex-shrink-0 shadow-2xs"
                  title="查看并手动触发 GitHub Actions (workflow_dispatch)"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-400" />
                  <span>Actions</span>
                </button>
              </div>

              {/* Remote Upstream & Sync Status Card */}
              <div className="px-2 py-1.5 rounded bg-[#19191a] border border-vscode-border/60 text-[11px] space-y-1 shadow-2xs">
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 truncate text-vscode-textMuted text-[10px]">
                    <Cloud className="w-3 h-3 text-sky-400 flex-shrink-0" />
                    <span className="truncate">
                      {upstream ? `追踪: ${upstream}` : "未关联远程分支"}
                    </span>
                  </div>

                  {ahead === 0 && behind === 0 && upstream ? (
                    <span className="text-emerald-400 text-[10px] font-medium flex items-center gap-1 flex-shrink-0">
                      <Check className="w-3 h-3" />
                      <span>最新</span>
                    </span>
                  ) : (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {behind > 0 && (
                        <span
                          className="px-1.5 py-0.5 rounded-full bg-emerald-950 border border-emerald-700/60 text-emerald-300 text-[10px] font-mono font-bold flex items-center gap-0.5"
                          title={`${behind} 个远端新提交待拉取`}
                        >
                          <ArrowDown className="w-2.5 h-2.5" />
                          {behind}
                        </span>
                      )}
                      {ahead > 0 && (
                        <span
                          className="px-1.5 py-0.5 rounded-full bg-sky-950 border border-sky-700/60 text-sky-300 text-[10px] font-mono font-bold flex items-center gap-0.5"
                          title={`${ahead} 个本地提交待推送`}
                        >
                          <ArrowUp className="w-2.5 h-2.5" />
                          {ahead}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Status description & fetch trigger */}
                <div className="text-[10px] text-vscode-textMuted/90 flex items-center justify-between pt-0.5 border-t border-vscode-border/30">
                  {ahead > 0 && behind > 0 ? (
                    <span className="text-amber-300 font-medium truncate mr-1">
                      需同步: {behind}↓ {ahead}↑
                    </span>
                  ) : ahead > 0 ? (
                    <span className="text-sky-300 font-medium truncate mr-1">
                      {ahead} 个本地提交待推送
                    </span>
                  ) : behind > 0 ? (
                    <span className="text-emerald-300 font-medium truncate mr-1">
                      {behind} 个远端提交待拉取
                    </span>
                  ) : upstream ? (
                    <span className="text-vscode-textMuted/80 truncate mr-1">与远程完全同步</span>
                  ) : (
                    <span className="text-amber-400/80 truncate mr-1">推送将自动设置 upstream</span>
                  )}

                  <button
                    type="button"
                    onClick={handleFetch}
                    disabled={loading || isOperating || isFetching}
                    className="text-[10px] text-sky-400 hover:text-sky-300 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50 flex-shrink-0"
                    title="执行 git fetch 探测远程分支是否有新提交"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${isFetching ? "animate-spin" : ""}`} />
                    <span>{isFetching ? "获取中" : "检查远端"}</span>
                  </button>
                </div>
              </div>

              {/* GitHub CLI Account Switcher */}
              <div className="relative" ref={ghMenuRef}>
                <button
                  type="button"
                  onClick={() => setIsGhMenuOpen(!isGhMenuOpen)}
                  className="w-full px-2 py-1 rounded bg-vscode-bg/80 hover:bg-vscode-hover border border-vscode-border/60 hover:border-purple-500/70 flex items-center justify-between text-xs transition-colors cursor-pointer group"
                  title="点击查看并切换当前 GitHub CLI 活跃账号"
                >
                  <div className="flex items-center gap-1.5 truncate">
                    <Github className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />
                    <span className="text-[11px] text-vscode-textMuted">gh auth:</span>
                    <span className="font-mono font-medium truncate text-vscode-textBright">
                      {ghLoading ? "检测中..." : ghAuth?.active_account || (ghAuth?.is_installed ? "未登录账号" : "未安装 gh")}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 text-[10px] text-vscode-textMuted group-hover:text-white flex-shrink-0">
                    {ghAuth?.accounts && ghAuth.accounts.length > 0 && (
                      <span className="bg-[#2a2a2a] px-1 rounded text-[10px]">
                        {ghAuth.accounts.length}
                      </span>
                    )}
                    <ChevronDown className="w-3 h-3" />
                  </div>
                </button>

                {/* GitHub Accounts Dropdown Menu */}
                {isGhMenuOpen && (
                  <div className="absolute top-full left-0 right-0 mt-1 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-xl overflow-hidden py-1 text-xs animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-2.5 py-1 text-[10px] uppercase font-semibold text-vscode-textMuted border-b border-vscode-border/50 flex items-center justify-between">
                      <span>GitHub 账号 (gh auth)</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (effectiveServerId) fetchGhAuth(effectiveServerId);
                        }}
                        className="hover:text-white transition-colors"
                        title="刷新账号列表"
                      >
                        <RefreshCw className={`w-2.5 h-2.5 ${ghLoading ? "animate-spin" : ""}`} />
                      </button>
                    </div>

                    {(!ghAuth?.accounts || ghAuth.accounts.length === 0) ? (
                      <div className="px-3 py-2 text-[11px] text-vscode-textMuted text-center">
                        {ghAuth?.is_installed
                          ? "暂未发现登录的 GitHub 账号，可在终端运行 gh auth login"
                          : "远端未安装 GitHub CLI (gh)"}
                      </div>
                    ) : (
                      ghAuth.accounts.map((acc) => {
                        const isActive = acc === ghAuth.active_account;
                        return (
                          <div
                            key={acc}
                            onClick={() => handleSwitchAccount(acc)}
                            className={`px-2.5 py-1.5 flex items-center justify-between font-mono cursor-pointer transition-colors ${
                              isActive
                                ? "bg-purple-950/40 text-purple-200 font-semibold"
                                : "hover:bg-vscode-hover text-vscode-textBright"
                            }`}
                          >
                            <div className="flex items-center gap-1.5 truncate">
                              <Github className="w-3 h-3 text-purple-400 flex-shrink-0" />
                              <span className="truncate">{acc}</span>
                            </div>
                            {isActive && <Check className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Push, Pull, Sync Action Buttons */}
              <div className="flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={handlePull}
                  disabled={loading || isOperating || isFetching}
                  className={`flex-1 py-1 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                    behind > 0
                      ? "bg-emerald-950/40 hover:bg-emerald-900/50 border-emerald-600/70 text-emerald-200"
                      : "bg-[#2a2a2b] hover:bg-[#353536] border-vscode-border/60 hover:border-vscode-border text-vscode-textBright"
                  }`}
                  title={behind > 0 ? `有 ${behind} 个远端提交待拉取 (git pull)` : "拉取远端更新 (git pull)"}
                >
                  <ArrowDown className={`w-3 h-3 text-emerald-400 ${operatingAction === "pull" ? "animate-bounce" : ""}`} />
                  <span>Pull{behind > 0 ? ` (${behind})` : ""}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePush}
                  disabled={loading || isOperating || isFetching}
                  className={`flex-1 py-1 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                    ahead > 0
                      ? "bg-sky-950/40 hover:bg-sky-900/50 border-sky-600/70 text-sky-200"
                      : "bg-[#2a2a2b] hover:bg-[#353536] border-vscode-border/60 hover:border-vscode-border text-vscode-textBright"
                  }`}
                  title={ahead > 0 ? `有 ${ahead} 个本地提交待推送 (git push)` : "推送本地提交 (git push)"}
                >
                  <ArrowUp className={`w-3 h-3 text-sky-400 ${operatingAction === "push" ? "animate-bounce" : ""}`} />
                  <span>Push{ahead > 0 ? ` (${ahead})` : ""}</span>
                </button>

                <button
                  type="button"
                  onClick={handleSync}
                  disabled={loading || isOperating || isFetching}
                  className={`flex-1 py-1 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                    ahead > 0 || behind > 0
                      ? "bg-amber-950/40 hover:bg-amber-900/50 border-amber-600/70 text-amber-200"
                      : "bg-[#2a2a2b] hover:bg-[#353536] border-vscode-border/60 hover:border-vscode-border text-vscode-textBright"
                  }`}
                  title="同步 (先 pull 再 push)"
                >
                  <ArrowUpDown className={`w-3 h-3 text-amber-400 ${operatingAction === "sync" ? "animate-spin" : ""}`} />
                  <span>
                    {ahead > 0 || behind > 0
                      ? `Sync (${behind}↓ ${ahead}↑)`
                      : "Sync"}
                  </span>
                </button>
              </div>
            </div>


            {/* Success Message Banner */}
            {actionSuccessMsg && (
              <div className="p-2 m-2 rounded bg-emerald-950/50 border border-emerald-800/60 text-emerald-300 text-[11px] flex items-center gap-1.5 animate-in fade-in duration-150">
                <Check className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">{actionSuccessMsg}</span>
              </div>
            )}

            {/* Rolled-Back Merge Conflict Banner */}
            {lastSyncMergeResult &&
              (lastSyncMergeResult.status === "conflict_rolled_back" ||
                lastSyncMergeResult.status === "pull_conflict_rolled_back") && (
                <div className="p-2 mx-2 mt-2 rounded bg-amber-950/45 border border-amber-700/70 text-amber-200 text-[11px] space-y-1.5">
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="flex items-start gap-1.5 min-w-0">
                      <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-amber-400 mt-0.5" />
                      <span className="leading-snug break-words">
                        合并已回滚：检测到 {lastSyncMergeResult.conflict_files.length} 个文件冲突
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={clearSyncMergeResult}
                      className="text-amber-400 hover:text-white flex-shrink-0 cursor-pointer"
                      title="关闭提示"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  {lastSyncMergeResult.conflict_files.length > 0 && (
                    <div className="pl-5 space-y-0.5 font-mono text-[10px] text-amber-100/90 max-h-20 overflow-y-auto">
                      {lastSyncMergeResult.conflict_files.slice(0, 5).map((cf) => (
                        <div key={cf.path} className="truncate">
                          [{cf.code}] {cf.path}
                        </div>
                      ))}
                      {lastSyncMergeResult.conflict_files.length > 5 && (
                        <div className="text-amber-300/80">
                          ...等共 {lastSyncMergeResult.conflict_files.length} 个冲突文件
                        </div>
                      )}
                    </div>
                  )}
                  <div className="pl-5">
                    <button
                      type="button"
                      onClick={() => setIsSyncMergeModalOpen(true)}
                      className="text-[10px] text-sky-300 hover:text-sky-200 underline cursor-pointer"
                    >
                      查看详细冲突位置与行号
                    </button>
                  </div>
                </div>
              )}

            {/* Error Banner */}
            {error && (
              <div
                className="p-2 m-2 rounded bg-red-950/40 border border-red-800/60 text-red-300 text-[11px] flex items-start justify-between gap-1.5"
                title={error}
              >
                <div className="flex items-start gap-1.5 min-w-0">
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-red-400 mt-0.5" />
                  <span className="break-words line-clamp-3 leading-relaxed select-text">
                    {error}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => useGitStore.setState({ error: null })}
                  className="text-red-400 hover:text-white flex-shrink-0 mt-0.5 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            {/* Commit Message & AI Section */}
            <div className="p-2.5 border-b border-vscode-border/50 bg-[#1c1c1d] flex-shrink-0 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-vscode-textBright uppercase tracking-wider text-[10px]">
                  Commit
                </span>

                <div className="flex items-center gap-1">
                  {/* Language Switcher */}
                  <button
                    type="button"
                    onClick={toggleLanguage}
                    className="px-1.5 py-0.5 rounded bg-[#2a2a2a] hover:bg-[#383838] text-[10px] font-mono text-vscode-textBright flex items-center gap-1 transition-colors cursor-pointer"
                    title={`当前语言: ${commitLang === "en" ? "英文 (English)" : "中文"}，点击切换`}
                  >
                    <Languages className="w-2.5 h-2.5 text-sky-400" />
                    <span>{commitLang.toUpperCase()}</span>
                  </button>

                  {/* AI Generate Button */}
                  <button
                    type="button"
                    onClick={handleGenerateAiCommit}
                    disabled={aiGenerating || isOperating || changes.length === 0}
                    className="px-2 py-0.5 rounded bg-purple-900/60 hover:bg-purple-800/80 border border-purple-600/50 hover:border-purple-400 text-[10px] font-medium text-purple-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
                    title="点击根据当前 Diff 自动生成 Conventional Commit Message"
                  >
                    <Sparkles className={`w-3 h-3 text-purple-300 ${aiGenerating ? "animate-spin text-amber-300" : ""}`} />
                    <span>{aiGenerating ? "生成中..." : "AI 生成"}</span>
                  </button>

                  {/* AI Config Gear */}
                  <button
                    type="button"
                    onClick={() => setIsAiModalOpen(true)}
                    className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
                    title="配置 AI API Key / Base URL / 模型"
                  >
                    <Settings className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {/* Commit Message Textarea */}
              <div className="relative">
                <textarea
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      handleCommit();
                    }
                  }}
                  rows={Math.min(10, Math.max(3, commitMessage ? commitMessage.split("\n").length : 3))}
                  placeholder={
                    commitLang === "zh"
                      ? "输入提交描述 (Ctrl+Enter 快速提交)..."
                      : "Commit message (Ctrl+Enter to commit)..."
                  }
                  className="w-full bg-[#141414] border border-vscode-border/80 focus:border-vscode-activityBarActive rounded p-2 text-xs font-mono text-vscode-textBright placeholder-vscode-textMuted/60 outline-hidden resize-y max-h-60 overflow-y-auto leading-relaxed"
                />
              </div>

              {/* Commit Primary Action */}
              <button
                type="button"
                onClick={handleCommit}
                disabled={!commitMessage.trim() || isOperating || loading || changes.length === 0}
                className="w-full py-1.5 rounded bg-vscode-activityBarActive hover:bg-vscode-activityBarActive/90 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
              >
                <GitCommit className={`w-3.5 h-3.5 ${operatingAction === "commit" ? "animate-spin" : ""}`} />
                <span>
                  {operatingAction === "commit"
                    ? "提交中..."
                    : stagedChanges.length > 0
                      ? `Commit Staged (${stagedChanges.length})`
                      : `Commit All (${changes.length})`}
                </span>
              </button>
            </div>

            {/* Scrollable Sections Area */}
            <div className="flex-1 overflow-y-auto divide-y divide-vscode-border/30 min-h-0">
              {/* 0. STAGED CHANGES SECTION */}
              {stagedChanges.length > 0 && (
                <div className="flex flex-col">
                  <div
                    onClick={() => setIsStagedOpen(!isStagedOpen)}
                    className="px-2.5 py-1.5 bg-vscode-sidebar/95 hover:bg-[#252526] flex items-center justify-between text-[11px] font-semibold text-emerald-300 select-none cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1">
                      {isStagedOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                      <span className="tracking-wide">STAGED CHANGES</span>
                      <span className="text-[10px] text-emerald-400/80 font-mono font-normal">
                        ({stagedChanges.length})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleUnstage(e)}
                      disabled={isOperating}
                      title="取消暂存全部 (Unstage All)"
                      className="p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {isStagedOpen && (
                    <div className="p-1 space-y-0.5">
                      {stagedChanges.map((change) => {
                        const parts = change.path.split("/");
                        const fileName = parts.pop() || change.path;
                        const dirPath = parts.join("/");
                        return (
                          <div
                            key={`staged:${change.path}`}
                            onClick={() => handleOpenFile(change)}
                            className="group w-full px-2 py-1 rounded hover:bg-vscode-hover text-xs flex items-center justify-between transition-colors cursor-pointer font-mono"
                            title={`${change.path} (Staged · ${change.status})\n点击在编辑器打开`}
                          >
                            <div className="flex items-center gap-2 truncate min-w-0 mr-2">
                              <FileCode className="w-3.5 h-3.5 text-emerald-400/80 flex-shrink-0" />
                              <span className="truncate text-vscode-textBright font-medium">
                                {fileName}
                              </span>
                              {dirPath && (
                                <span className="truncate text-[10px] text-vscode-textMuted/70">
                                  {dirPath}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                type="button"
                                onClick={(e) => handleViewDiff(e, change)}
                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white transition-all cursor-pointer"
                                title="查看代码 Diff"
                              >
                                <Eye className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => handleUnstage(e, change.path)}
                                disabled={isOperating}
                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white transition-all cursor-pointer disabled:opacity-40"
                                title="取消暂存 (Unstage)"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              {getStatusBadge(change.status)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 1. CHANGES SECTION */}
              <div className="flex flex-col">
                <div
                  onClick={() => setIsChangesOpen(!isChangesOpen)}
                  className="px-2.5 py-1.5 bg-vscode-sidebar/95 hover:bg-[#252526] flex items-center justify-between text-[11px] font-semibold text-vscode-textBright select-none cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-1">
                    {isChangesOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                    )}
                    <span className="tracking-wide">CHANGES</span>
                    <span className="text-[10px] text-vscode-textMuted font-mono font-normal">
                      ({unstagedChanges.length})
                    </span>
                  </div>
                  {unstagedChanges.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => handleStage(e)}
                      disabled={isOperating}
                      title="暂存全部更改 (Stage All)"
                      className="p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {isChangesOpen && (
                  <div className="p-1 space-y-0.5">
                    {unstagedChanges.length === 0 ? (
                      <div className="py-3 text-center text-xs text-vscode-textMuted/60">
                        <p className="text-[11px]">
                          {stagedChanges.length > 0
                            ? "全部修改已暂存，可直接提交"
                            : "Working tree clean (工作区无修改)"}
                        </p>
                      </div>
                    ) : (
                      unstagedChanges.map((change) => {
                        const parts = change.path.split("/");
                        const fileName = parts.pop() || change.path;
                        const dirPath = parts.join("/");
                        const isConfirming = confirmDiscardPath === change.path;

                        return (
                          <div
                            key={`unstaged:${change.path}`}
                            onClick={() => handleOpenFile(change)}
                            className="group w-full px-2 py-1 rounded hover:bg-vscode-hover text-xs flex items-center justify-between transition-colors cursor-pointer font-mono"
                            title={`${change.path} (${change.status})\n点击在编辑器打开`}
                          >
                            <div className="flex items-center gap-2 truncate min-w-0 mr-2">
                              <FileCode className="w-3.5 h-3.5 text-vscode-textMuted group-hover:text-vscode-textBright flex-shrink-0" />
                              <span className="truncate text-vscode-textBright font-medium">
                                {fileName}
                              </span>
                              {dirPath && (
                                <span className="truncate text-[10px] text-vscode-textMuted/70">
                                  {dirPath}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 flex-shrink-0">
                              {isConfirming ? (
                                <div
                                  className="flex items-center gap-1 bg-rose-950/60 border border-rose-500/40 rounded px-1 py-0.2"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => handleDiscard(e, change)}
                                    className="text-[10px] text-rose-300 hover:text-white font-semibold cursor-pointer"
                                    title="确认撤销此文件修改"
                                  >
                                    丢弃?
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDiscardPath(null);
                                    }}
                                    className="text-[10px] text-vscode-textMuted hover:text-white cursor-pointer"
                                  >
                                    <X className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={(e) => handleViewDiff(e, change)}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white transition-all cursor-pointer"
                                    title="查看代码 Diff"
                                  >
                                    <Eye className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDiscardPath(change.path);
                                    }}
                                    disabled={isOperating}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-rose-900/40 text-vscode-textMuted hover:text-rose-300 transition-all cursor-pointer disabled:opacity-40"
                                    title="撤销更改 (Discard Changes)"
                                  >
                                    <Undo2 className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => handleStage(e, change.path)}
                                    disabled={isOperating}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-emerald-300 transition-all cursor-pointer disabled:opacity-40"
                                    title="暂存 (Stage Changes)"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </>
                              )}
                              {getStatusBadge(change.status)}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* 2. COMMITS TO PUSH (OUTGOING COMMITS) */}
              {(ahead > 0 || outgoingCommits.length > 0) && (
                <div className="flex flex-col bg-[#141820]/30">
                  <div
                    onClick={() => setIsOutgoingOpen(!isOutgoingOpen)}
                    className="px-2.5 py-1.5 bg-[#171c26]/70 hover:bg-[#1a202c]/90 flex items-center justify-between text-[11px] font-semibold text-sky-200 select-none cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1.5">
                      {isOutgoingOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-sky-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-sky-400" />
                      )}
                      <ArrowUp className="w-3 h-3 text-sky-400" />
                      <span className="tracking-wide">COMMITS TO PUSH</span>
                      <span className="px-1.5 py-0.2 rounded-full bg-sky-950 text-sky-300 font-mono text-[10px] border border-sky-700/50">
                        {outgoingCommits.length || ahead}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePush();
                      }}
                      disabled={isOperating}
                      className="px-2 py-0.5 rounded bg-sky-600/30 hover:bg-sky-500/50 text-sky-200 hover:text-white text-[10px] font-medium transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      title="立即推送这些提交 (git push)"
                    >
                      <ArrowUp className="w-2.5 h-2.5" />
                      <span>Push</span>
                    </button>
                  </div>

                  {isOutgoingOpen && (
                    <div className="p-1 space-y-1">
                      {outgoingCommits.length === 0 ? (
                        <div className="py-2.5 text-center text-[11px] text-sky-300/70">
                          本地有 {ahead} 个提交尚未推送
                        </div>
                      ) : (
                        outgoingCommits.map((c) => (
                          <div
                            key={c.hash}
                            onClick={() => handleOpenCommit(c)}
                            className="group w-full px-2 py-1.5 rounded hover:bg-sky-950/30 border border-transparent hover:border-sky-900/40 text-xs flex flex-col gap-0.5 transition-colors cursor-pointer"
                            title={`${c.hash}\n${c.subject}\n点击查看提交 Diff`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 truncate min-w-0">
                                <GitCommit className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                                <span className="px-1 rounded bg-[#1e2430] border border-sky-800/40 text-[10px] font-mono text-sky-300 font-semibold flex-shrink-0">
                                  {c.short_hash}
                                </span>
                                <span className="truncate text-vscode-textBright text-[11px] font-medium group-hover:text-sky-100">
                                  {c.subject}
                                </span>
                              </div>
                              <Eye className="w-3 h-3 text-vscode-textMuted group-hover:text-sky-300 opacity-0 group-hover:opacity-100 flex-shrink-0 transition-opacity" />
                            </div>
                            <div className="flex items-center gap-2 pl-5 text-[10px] text-vscode-textMuted">
                              {c.author && (
                                <span className="truncate flex items-center gap-0.5">
                                  <User className="w-2.5 h-2.5" />
                                  {c.author}
                                </span>
                              )}
                              {c.date_relative && (
                                <span className="truncate flex items-center gap-0.5">
                                  <Clock className="w-2.5 h-2.5" />
                                  {c.date_relative}
                                </span>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 3. COMMITS TO PULL (INCOMING COMMITS) */}
              {(behind > 0 || incomingCommits.length > 0) && (
                <div className="flex flex-col bg-[#142018]/30">
                  <div
                    onClick={() => setIsIncomingOpen(!isIncomingOpen)}
                    className="px-2.5 py-1.5 bg-[#17261d]/70 hover:bg-[#1a2e23]/90 flex items-center justify-between text-[11px] font-semibold text-emerald-200 select-none cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1.5">
                      {isIncomingOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                      <ArrowDown className="w-3 h-3 text-emerald-400" />
                      <span className="tracking-wide">COMMITS TO PULL</span>
                      <span className="px-1.5 py-0.2 rounded-full bg-emerald-950 text-emerald-300 font-mono text-[10px] border border-emerald-700/50">
                        {incomingCommits.length || behind}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePull();
                      }}
                      disabled={isOperating}
                      className="px-2 py-0.5 rounded bg-emerald-600/30 hover:bg-emerald-500/50 text-emerald-200 hover:text-white text-[10px] font-medium transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      title="立即拉取这些提交 (git pull)"
                    >
                      <ArrowDown className="w-2.5 h-2.5" />
                      <span>Pull</span>
                    </button>
                  </div>

                  {isIncomingOpen && (
                    <div className="p-1 space-y-1">
                      {incomingCommits.length === 0 ? (
                        <div className="py-2.5 text-center text-[11px] text-emerald-300/70">
                          远端有 {behind} 个提交等待拉取
                        </div>
                      ) : (
                        incomingCommits.map((c) => (
                          <div
                            key={c.hash}
                            onClick={() => handleOpenCommit(c)}
                            className="group w-full px-2 py-1.5 rounded hover:bg-emerald-950/30 border border-transparent hover:border-emerald-900/40 text-xs flex flex-col gap-0.5 transition-colors cursor-pointer"
                            title={`${c.hash}\n${c.subject}\n点击查看提交详情`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 truncate min-w-0">
                                <GitCommit className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                                <span className="px-1 rounded bg-[#1b261e] border border-emerald-800/40 text-[10px] font-mono text-emerald-300 font-semibold flex-shrink-0">
                                  {c.short_hash}
                                </span>
                                <span className="truncate text-vscode-textBright text-[11px] font-medium group-hover:text-emerald-100">
                                  {c.subject}
                                </span>
                              </div>
                              <Eye className="w-3 h-3 text-vscode-textMuted group-hover:text-emerald-300 opacity-0 group-hover:opacity-100 flex-shrink-0 transition-opacity" />
                            </div>
                            <div className="flex items-center gap-2 pl-5 text-[10px] text-vscode-textMuted">
                              {c.author && (
                                <span className="truncate flex items-center gap-0.5">
                                  <User className="w-2.5 h-2.5" />
                                  {c.author}
                                </span>
                              )}
                              {c.date_relative && (
                                <span className="truncate flex items-center gap-0.5">
                                  <Clock className="w-2.5 h-2.5" />
                                  {c.date_relative}
                                </span>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 4. RECENT COMMITS SECTION */}
              {recentCommits.length > 0 && (
                <div className="flex flex-col">
                  <div
                    onClick={() => setIsRecentOpen(!isRecentOpen)}
                    className="px-2.5 py-1.5 bg-vscode-sidebar hover:bg-[#252526] flex items-center justify-between text-[11px] font-semibold text-vscode-textMuted select-none cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1.5">
                      {isRecentOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                      )}
                      <History className="w-3 h-3 text-vscode-textMuted" />
                      <span className="tracking-wide">RECENT COMMITS</span>
                      <span className="text-[10px] font-mono font-normal">
                        ({recentCommits.length})
                      </span>
                    </div>
                  </div>

                  {isRecentOpen && (
                    <div className="p-1 space-y-1">
                      {recentCommits.map((c) => (
                        <div
                          key={c.hash}
                          onClick={() => handleOpenCommit(c)}
                          className="group w-full px-2 py-1 rounded hover:bg-vscode-hover text-xs flex flex-col gap-0.5 transition-colors cursor-pointer"
                          title={`${c.hash}\n${c.subject}\n点击查看提交 Diff`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 truncate min-w-0">
                              <GitCommit className="w-3.5 h-3.5 text-vscode-textMuted group-hover:text-vscode-activityBarActive flex-shrink-0" />
                              <span className="px-1 rounded bg-[#1e1e1e] border border-vscode-border/70 text-[10px] font-mono text-vscode-textMuted group-hover:text-white flex-shrink-0">
                                {c.short_hash}
                              </span>
                              <span className="truncate text-vscode-textBright text-[11px]">
                                {c.subject}
                              </span>
                            </div>
                            <Eye className="w-3 h-3 text-vscode-textMuted opacity-0 group-hover:opacity-100 flex-shrink-0 transition-opacity" />
                          </div>
                          <div className="flex items-center gap-2 pl-5 text-[10px] text-vscode-textMuted/70">
                            {c.author && <span>{c.author}</span>}
                            {c.date_relative && <span>• {c.date_relative}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Diff Viewer Modal */}
      {selectedDiffFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-xs select-none"
          onClick={() => {
            setSideDiffData(null);
            clearDiff();
          }}
        >
          <div
            className="w-full max-w-5xl bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh] animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-4 py-2.5 bg-[#252526] border-b border-vscode-border flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 truncate min-w-0">
                <FileCode className="w-4 h-4 text-vscode-activityBarActive flex-shrink-0" />
                <span className="text-xs font-mono font-semibold text-white truncate">
                  Diff: {selectedDiffFile}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {sideDiffData && effectiveServerId && (
                  <>
                    <div className="flex items-center bg-[#181818] p-0.5 rounded border border-vscode-border/70 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setDiffViewStyle("split")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          diffViewStyle === "split"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Columns2 className="w-3 h-3" />
                        <span>双栏</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiffViewStyle("unified")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          diffViewStyle === "unified"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Rows3 className="w-3 h-3" />
                        <span>行内</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const fullPath = rootPath?.endsWith("/")
                          ? `${rootPath}${selectedDiffFile}`
                          : `${rootPath}/${selectedDiffFile}`;
                        openDiffTab({
                          serverId: effectiveServerId,
                          path: fullPath,
                          name: `${selectedDiffFile.split("/").pop() || selectedDiffFile} (Diff)`,
                          original: sideDiffData.original,
                          modified: sideDiffData.modified,
                          originalLabel: "HEAD",
                          modifiedLabel: "Working Tree",
                        });
                        if (isMobile) setMobileTab("editor");
                        setSideDiffData(null);
                        clearDiff();
                      }}
                      className="px-2 py-1 rounded bg-vscode-bg hover:bg-vscode-selected border border-vscode-border text-[11px] text-vscode-textBright flex items-center gap-1 cursor-pointer"
                      title="在主编辑器标签页中打开对比"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>在编辑器打开</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSideDiffData(null);
                    clearDiff();
                  }}
                  className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Diff Body */}
            <div className="flex-1 min-h-[300px] overflow-hidden flex flex-col bg-[#181818] select-text">
              {diffLoading && !sideDiffData ? (
                <div className="p-8 text-center text-vscode-textMuted flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-vscode-activityBarActive" />
                  <span>Loading diff...</span>
                </div>
              ) : sideDiffData ? (
                <Suspense
                  fallback={
                    <div className="p-8 text-center text-vscode-textMuted">Loading diff viewer...</div>
                  }
                >
                  <DiffViewer
                    original={sideDiffData.original}
                    modified={sideDiffData.modified}
                    filePath={selectedDiffFile}
                    mode={diffViewStyle}
                    originalLabel="HEAD"
                    modifiedLabel="Working Tree"
                    className="flex-1 min-h-0"
                  />
                </Suspense>
              ) : !diffContent || diffContent.trim() === "" ? (
                <div className="p-8 text-center text-vscode-textMuted">
                  无差异或为新建未跟踪文件 (Untracked)
                </div>
              ) : (
                <div className="p-3 overflow-auto flex-1 font-mono text-xs leading-relaxed">
                  <pre className="whitespace-pre overflow-x-auto text-[11px]">
                    {diffContent.split("\n").map((line, idx) => {
                      const isAdd = line.startsWith("+") && !line.startsWith("+++");
                      const isDel = line.startsWith("-") && !line.startsWith("---");
                      const isHeader = line.startsWith("@@");

                      return (
                        <div
                          key={idx}
                          className={`${
                            isAdd
                              ? "bg-emerald-950/50 text-emerald-300"
                              : isDel
                              ? "bg-red-950/50 text-red-300"
                              : isHeader
                              ? "text-sky-400 font-bold bg-sky-950/20"
                              : "text-gray-300"
                          }`}
                        >
                          {line || " "}
                        </div>
                      );
                    })}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Commit Detail Modal */}
      {selectedCommit && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/75 backdrop-blur-xs select-none"
          onClick={clearCommitDetail}
        >
          <div
            className="w-full max-w-3xl bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-4 py-2.5 bg-[#252526] border-b border-vscode-border flex items-center justify-between">
              <div className="flex items-center gap-2 truncate min-w-0 mr-2">
                <GitCommit className="w-4 h-4 text-vscode-activityBarActive flex-shrink-0" />
                <span className="text-xs font-mono font-semibold text-white truncate">
                  Commit: {selectedCommit.short_hash}
                </span>
                <span className="text-xs text-vscode-textMuted truncate hidden sm:inline">
                  — {selectedCommit.subject}
                </span>
              </div>
              <button
                type="button"
                onClick={clearCommitDetail}
                className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer flex-shrink-0"
                title="关闭 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Commit Metadata Bar */}
            <div className="px-4 py-2 bg-[#202021] border-b border-vscode-border/60 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 font-mono">
              <div className="flex items-center gap-2 truncate">
                <span className="text-vscode-textMuted text-[11px]">Hash:</span>
                <span className="text-vscode-textBright text-[11px] truncate select-text">
                  {selectedCommit.hash}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    copyTextToClipboard(selectedCommit.hash, { showToast: false }).then((ok) => {
                      if (ok) {
                        setCopiedHash(true);
                        setTimeout(() => setCopiedHash(false), 2000);
                      }
                    });
                  }}
                  className="p-0.5 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
                  title="复制完整哈希"
                >
                  {copiedHash ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>

              <div className="flex items-center gap-3 text-[11px] text-vscode-textMuted">
                {selectedCommit.author && (
                  <span className="flex items-center gap-1">
                    <User className="w-3 h-3" />
                    {selectedCommit.author}
                  </span>
                )}
                {selectedCommit.date_relative && (
                  <span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {selectedCommit.date_relative}
                  </span>
                )}
              </div>
            </div>

            {/* Commit Message Box */}
            <div className="px-4 py-2 bg-[#181818] border-b border-vscode-border/40 text-xs font-mono text-vscode-textBright select-text">
              <div className="font-semibold text-white">{selectedCommit.subject}</div>
            </div>

            {/* Commit Diff Body */}
            <div className="p-3 overflow-auto flex-1 font-mono text-xs leading-relaxed bg-[#181818] select-text">
              {commitDetailLoading ? (
                <div className="p-8 text-center text-vscode-textMuted flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-vscode-activityBarActive" />
                  <span>Loading commit diff...</span>
                </div>
              ) : !commitDetail || commitDetail.trim() === "" ? (
                <div className="p-8 text-center text-vscode-textMuted">
                  无文件改动差异
                </div>
              ) : (
                <pre className="whitespace-pre overflow-x-auto text-[11px]">
                  {commitDetail.split("\n").map((line, idx) => {
                    const isAdd = line.startsWith("+") && !line.startsWith("+++");
                    const isDel = line.startsWith("-") && !line.startsWith("---");
                    const isHeader = line.startsWith("@@");
                    const isMeta = line.startsWith("commit ") || line.startsWith("Author:") || line.startsWith("Date:");

                    return (
                      <div
                        key={idx}
                        className={`${
                          isAdd
                            ? "bg-emerald-950/50 text-emerald-300"
                            : isDel
                            ? "bg-red-950/50 text-red-300"
                            : isHeader
                            ? "text-sky-400 font-bold bg-sky-950/20"
                            : isMeta
                            ? "text-purple-300"
                            : "text-gray-300"
                        }`}
                      >
                        {line || " "}
                      </div>
                    );
                  })}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Branch Switch Modal */}
      <BranchSwitchModal
        isOpen={isBranchModalOpen}
        onClose={() => setIsBranchModalOpen(false)}
      />

      {/* Sync & Merge Branch Modal */}
      <SyncMergeModal
        isOpen={isSyncMergeModalOpen}
        onClose={() => setIsSyncMergeModalOpen(false)}
      />

      {/* Create Pull Request Modal */}
      <CreatePrModal
        isOpen={isPrModalOpen}
        onClose={() => setIsPrModalOpen(false)}
        onOpenAiConfig={() => setIsAiModalOpen(true)}
      />

      {/* GitHub Actions Dispatch Modal */}
      <ActionsModal
        isOpen={isActionsModalOpen}
        onClose={() => setIsActionsModalOpen(false)}
      />

      {/* AI Config Modal */}
      <AiConfigModal
        isOpen={isAiModalOpen}
        onClose={() => setIsAiModalOpen(false)}
      />
    </div>
  );
};
