import React, { useEffect, useMemo, useRef, useState } from "react";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  ExternalLink,
  FileText,
  GitBranch,
  GitCommit,
  GitMerge,
  GitPullRequest,
  Languages,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { PrReviewTab } from "./PrReviewTab";
import {
  getSavedPrTargetBase,
  savePrTargetBase,
  useGitStore,
} from "../../../stores/gitStore";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { generatePrContent } from "../../../services/aiPrService";
import { copyTextToClipboard } from "../../../utils/clipboard";
import { formatErrorMessage, GitPrActionResult } from "../../../utils/tauriBridge";

interface CreatePrModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAiConfig: () => void;
}

const prMarkdown = new Marked({ breaks: true, gfm: true });

async function openExternalUrl(url: string) {
  if (!url) return;
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export const CreatePrModal: React.FC<CreatePrModalProps> = ({
  isOpen,
  onClose,
  onOpenAiConfig,
}) => {
  const {
    currentBranch,
    commitLang,
    setCommitLang,
    ghAuth,
    ghLoading,
    fetchGhAuth,
    switchGhAccount,
    prPreview,
    prPreviewLoading,
    prPreviewError,
    prSubmitting,
    prClosing,
    openPrs,
    openPrsLoading,
    openPrsMeta,
    selectedOpenPrNumber,
    prDetailLoading,
    prReviewSubmitting,
    prMerging,
    fetchPrPreview,
    submitPr,
    closePr,
    clearPrPreview,
    fetchOpenPrs,
    fetchPrDetail,
    clearOpenPrReviewState,
  } = useGitStore();

  const { currentServerId, rootPath } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const effectiveServerId = currentServerId || activeServerId;

  const [activeTab, setActiveTab] = useState<"create" | "review">("create");
  const [selectedBase, setSelectedBase] = useState<string>("");
  const [rememberedBase, setRememberedBase] = useState<string | null>(null);
  const [baseDropdownOpen, setBaseDropdownOpen] = useState(false);
  const [ghDropdownOpen, setGhDropdownOpen] = useState(false);
  const [baseSearch, setBaseSearch] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [autoPush, setAutoPush] = useState(true);
  const [previewMode, setPreviewMode] = useState<"edit" | "preview">("edit");
  const [showCommits, setShowCommits] = useState(true);
  const [showDiffStat, setShowDiffStat] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<GitPrActionResult | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [confirmClosePr, setConfirmClosePr] = useState(false);

  const baseDropdownRef = useRef<HTMLDivElement>(null);
  const ghDropdownRef = useRef<HTMLDivElement>(null);
  const userEditedFormRef = useRef(false);

  // Load initial PR preview and Open PRs list whenever modal opens (unified default tab: "create")
  useEffect(() => {
    if (!isOpen || !effectiveServerId || !rootPath) return;
    setActiveTab("create");
    userEditedFormRef.current = false;
    setLocalError(null);
    setActionResult(null);
    setConfirmClosePr(false);
    setPreviewMode("edit");
    setBaseDropdownOpen(false);
    setGhDropdownOpen(false);
    setBaseSearch("");

    const savedBranch = useGitStore.getState().currentBranch || "";
    const savedBase =
      savedBranch && savedBranch !== "HEAD"
        ? getSavedPrTargetBase(effectiveServerId, rootPath, savedBranch)
        : null;
    setRememberedBase(savedBase);

    if (!useGitStore.getState().ghAuth) {
      fetchGhAuth(effectiveServerId).catch(() => {});
    }

    // Load Open PRs list in background so badge & Review tab are ready immediately
    fetchOpenPrs(effectiveServerId, rootPath).catch(() => {});

    if (savedBranch && savedBranch !== "HEAD") {
      fetchPrPreview(effectiveServerId, rootPath, savedBase || undefined, true, false).then(
        (preview) => {
          if (!preview || preview.error) return;
          setSelectedBase(preview.target_base_branch);
          if (savedBase && preview.target_base_branch !== savedBase) {
            setRememberedBase(null);
          }
          if (!userEditedFormRef.current) {
            if (preview.open_pr) {
              setTitle(preview.open_pr.title || "");
              setBody(preview.open_pr.body || "");
              setIsDraft(Boolean(preview.open_pr.is_draft));
            } else {
              setTitle("");
              setBody(preview.pr_template || "");
              setIsDraft(false);
            }
          }
        }
      );
    }

    return () => {
      clearPrPreview();
      clearOpenPrReviewState();
    };
  }, [
    isOpen,
    effectiveServerId,
    rootPath,
    fetchPrPreview,
    fetchOpenPrs,
    fetchGhAuth,
    clearPrPreview,
    clearOpenPrReviewState,
  ]);

  // Close dropdowns on outside click
  useEffect(() => {
    if (!baseDropdownOpen && !ghDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        baseDropdownOpen &&
        baseDropdownRef.current &&
        !baseDropdownRef.current.contains(e.target as Node)
      ) {
        setBaseDropdownOpen(false);
      }
      if (
        ghDropdownOpen &&
        ghDropdownRef.current &&
        !ghDropdownRef.current.contains(e.target as Node)
      ) {
        setGhDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [baseDropdownOpen, ghDropdownOpen]);

  const sanitizedPreviewHtml = useMemo(() => {
    if (previewMode !== "preview") return "";
    const raw = prMarkdown.parse(body || "*暂无描述内容*") as string;
    return DOMPurify.sanitize(raw);
  }, [body, previewMode]);

  if (!isOpen) return null;

  const activeBranch = prPreview?.current_branch || currentBranch || "";
  const availableBases = (prPreview?.available_base_branches || []).filter(
    (b) => b !== activeBranch
  );
  const filteredBases = availableBases.filter((b) =>
    b.toLowerCase().includes(baseSearch.trim().toLowerCase())
  );

  const commits = prPreview?.commits || [];
  const pendingCommits = commits.filter((c) => c.cherry_status === "pending");
  const mergedCommits = commits.filter((c) => c.cherry_status !== "pending");
  const openPr = prPreview?.open_pr || null;
  const otherOpenPrs = prPreview?.other_open_prs || [];
  const mergedPrs = prPreview?.merged_prs || [];
  const diffStatLines = (prPreview?.diff_stat || "")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const diffSummaryLine =
    diffStatLines.length > 0 ? diffStatLines[diffStatLines.length - 1].trim() : "";
  const diffFileLines =
    diffStatLines.length > 1 ? diffStatLines.slice(0, -1) : diffStatLines;
  const ghAccounts = ghAuth?.accounts || [];
  const displayedGhAccount =
    ghAuth?.active_account ||
    prPreview?.gh_active_account ||
    openPrsMeta?.ghActiveAccount ||
    null;

  const handleSelectBase = async (nextBase: string) => {
    setBaseDropdownOpen(false);
    setBaseSearch("");
    if (!effectiveServerId || !rootPath || nextBase === selectedBase) return;
    setSelectedBase(nextBase);
    if (activeBranch) {
      savePrTargetBase(effectiveServerId, rootPath, activeBranch, nextBase);
      setRememberedBase(nextBase);
    }
    setLocalError(null);
    setActionResult(null);
    setConfirmClosePr(false);
    const preview = await fetchPrPreview(effectiveServerId, rootPath, nextBase, false, true);
    if (preview && !preview.error && !userEditedFormRef.current) {
      if (preview.open_pr) {
        setTitle(preview.open_pr.title || "");
        setBody(preview.open_pr.body || "");
        setIsDraft(Boolean(preview.open_pr.is_draft));
      } else {
        setTitle("");
        setBody(preview.pr_template || "");
        setIsDraft(false);
      }
    }
  };

  const handleRefreshPreview = async () => {
    if (!effectiveServerId || !rootPath || prPreviewLoading || prSubmitting || prClosing) return;
    setLocalError(null);
    setConfirmClosePr(false);
    const preview = await fetchPrPreview(
      effectiveServerId,
      rootPath,
      selectedBase || undefined,
      true,
      true
    );
    if (preview && !preview.error && !userEditedFormRef.current && preview.open_pr) {
      setTitle(preview.open_pr.title || "");
      setBody(preview.open_pr.body || "");
    }
  };

  const handleRefreshReview = async () => {
    if (!effectiveServerId || !rootPath || openPrsLoading || prDetailLoading || prReviewSubmitting || prMerging) {
      return;
    }
    setLocalError(null);
    await fetchOpenPrs(effectiveServerId, rootPath);
    if (selectedOpenPrNumber) {
      await fetchPrDetail(effectiveServerId, rootPath, selectedOpenPrNumber);
    }
  };

  const handleSwitchGhAccount = async (username: string) => {
    setGhDropdownOpen(false);
    if (
      !effectiveServerId ||
      !rootPath ||
      ghLoading ||
      prSubmitting ||
      prClosing ||
      prReviewSubmitting ||
      prMerging
    ) {
      return;
    }
    setLocalError(null);
    setConfirmClosePr(false);
    try {
      await switchGhAccount(effectiveServerId, username);
      await fetchOpenPrs(effectiveServerId, rootPath);
      if (selectedOpenPrNumber) {
        await fetchPrDetail(effectiveServerId, rootPath, selectedOpenPrNumber);
      }
      if (currentBranch && currentBranch !== "HEAD") {
        await fetchPrPreview(
          effectiveServerId,
          rootPath,
          selectedBase || undefined,
          false,
          true
        );
      }
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "切换 GitHub 账号失败");
    }
  };

  const handleAiGenerate = async () => {
    if (!prPreview || prPreview.error || aiGenerating) return;
    setAiGenerating(true);
    setLocalError(null);
    try {
      const generated = await generatePrContent(prPreview, {
        language: commitLang,
      });
      userEditedFormRef.current = true;
      setTitle(generated.title);
      setBody(generated.body);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "AI 生成 PR 内容失败");
    } finally {
      setAiGenerating(false);
    }
  };

  const handleSubmit = async () => {
    if (
      !effectiveServerId ||
      !rootPath ||
      !prPreview ||
      prPreview.error ||
      prSubmitting ||
      prClosing ||
      prPreviewLoading
    ) {
      return;
    }
    if (!title.trim()) {
      setLocalError("请输入 PR 标题，或点击「AI 生成 PR 内容」自动填充");
      return;
    }
    const base = selectedBase || prPreview.target_base_branch;
    if (!base) {
      setLocalError("请选择目标分支");
      return;
    }

    if (activeBranch) {
      savePrTargetBase(effectiveServerId, rootPath, activeBranch, base);
      setRememberedBase(base);
    }

    setLocalError(null);
    setConfirmClosePr(false);
    try {
      const result = await submitPr({
        serverId: effectiveServerId,
        repoPath: rootPath,
        baseBranch: base,
        title: title.trim(),
        body,
        draft: openPr ? undefined : isDraft,
        autoPush: needsPush ? autoPush : false,
        existingPrNumber: openPr?.number ?? null,
      });
      setActionResult(result);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "提交 PR 失败");
    }
  };

  const handleClosePr = async () => {
    if (
      !effectiveServerId ||
      !rootPath ||
      !prPreview ||
      prPreview.error ||
      !openPr ||
      prSubmitting ||
      prClosing ||
      prPreviewLoading
    ) {
      return;
    }

    setLocalError(null);
    try {
      const result = await closePr({
        serverId: effectiveServerId,
        repoPath: rootPath,
        prNumber: openPr.number,
        baseBranch: selectedBase || prPreview.target_base_branch,
      });
      setConfirmClosePr(false);
      setActionResult(result);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "关闭 PR 失败");
    }
  };

  const needsPush = Boolean(
    prPreview && (!prPreview.has_remote_head_branch || prPreview.unpushed_count > 0)
  );

  const canCreateOrUpdate = Boolean(
    prPreview &&
      !prPreview.error &&
      prPreview.gh_installed &&
      prPreview.gh_active_account &&
      prPreview.is_github_repo &&
      selectedBase &&
      selectedBase !== activeBranch &&
      (Boolean(openPr) || prPreview.has_net_diff)
  );

  const canCloseOpenPr = Boolean(
    openPr &&
      prPreview &&
      !prPreview.error &&
      prPreview.gh_installed &&
      prPreview.gh_active_account &&
      prPreview.is_github_repo
  );

  const isDetachedHead = !currentBranch || currentBranch === "HEAD";
  const combinedError = localError || prPreviewError;
  const isReviewTab = activeTab === "review";
  const isBusyOnTab = isReviewTab
    ? openPrsLoading || prDetailLoading || prReviewSubmitting || prMerging
    : prPreviewLoading || prSubmitting || prClosing;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-10 px-2 sm:px-4 bg-black/70 backdrop-blur-xs select-none overflow-y-auto"
      onClick={onClose}
    >
      <div
        className={`w-full ${
          isReviewTab
            ? "max-w-5xl h-[calc(100dvh-2rem)] sm:h-[88vh]"
            : "max-w-2xl max-h-[calc(100dvh-2rem)] sm:max-h-[88vh]"
        } bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150 my-auto text-vscode-text text-xs transition-[max-width] duration-150`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Unified Tabs & Shared GH Account Switcher */}
        <div className="px-4 py-2.5 bg-[#252526] border-b border-vscode-border flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <GitPullRequest className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              <h3 className="text-sm font-semibold text-white truncate">
                {isReviewTab
                  ? "Pull Requests 评审"
                  : openPr
                  ? `Pull Request #${openPr.number}`
                  : "Pull Requests"}
              </h3>
            </div>

            {/* Two-Tab Switcher */}
            <div className="flex items-center bg-[#141414] p-0.5 rounded-lg border border-vscode-border/70 text-[11px]">
              <button
                type="button"
                onClick={() => setActiveTab("create")}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  activeTab === "create"
                    ? "bg-emerald-950/80 border border-emerald-600/60 text-emerald-200"
                    : "border border-transparent text-vscode-textMuted hover:text-white"
                }`}
              >
                发起 / 当前 PR
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("review")}
                className={`px-2.5 py-1 rounded-md font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === "review"
                    ? "bg-emerald-950/80 border border-emerald-600/60 text-emerald-200"
                    : "border border-transparent text-vscode-textMuted hover:text-white"
                }`}
              >
                <span>Open PRs</span>
                <span className="px-1.5 py-0.2 rounded-full bg-[#262629] text-[10px] font-mono text-emerald-300">
                  {openPrs.length}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {displayedGhAccount && (
              <div className="relative" ref={ghDropdownRef}>
                {ghAccounts.length > 1 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setGhDropdownOpen((v) => !v)}
                      disabled={ghLoading || isBusyOnTab}
                      className="text-[10px] font-mono text-purple-300 bg-purple-950/40 hover:bg-purple-900/50 border border-purple-700/40 px-2 py-1 rounded flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      title="点击切换当前 GitHub CLI (gh) 登录账号"
                    >
                      <span>gh: {displayedGhAccount}</span>
                      <ChevronDown className="w-2.5 h-2.5" />
                    </button>
                    {ghDropdownOpen && (
                      <div className="absolute right-0 top-full mt-1 w-44 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-2xl p-1 space-y-0.5">
                        {ghAccounts.map((acc) => {
                          const isCur = acc === displayedGhAccount;
                          return (
                            <button
                              key={acc}
                              type="button"
                              onClick={() => handleSwitchGhAccount(acc)}
                              className={`w-full px-2 py-1 rounded text-left font-mono text-[11px] flex items-center justify-between cursor-pointer ${
                                isCur
                                  ? "bg-purple-950/70 text-purple-200 font-semibold"
                                  : "hover:bg-vscode-hover text-vscode-textBright"
                              }`}
                            >
                              <span className="truncate">{acc}</span>
                              {isCur && <Check className="w-3 h-3 text-purple-300" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <span className="text-[10px] font-mono text-purple-300 bg-purple-950/40 border border-purple-700/40 px-2 py-1 rounded">
                    gh: {displayedGhAccount}
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={isReviewTab ? handleRefreshReview : handleRefreshPreview}
              disabled={isBusyOnTab || (!isReviewTab && isDetachedHead)}
              className="px-2 py-1 rounded hover:bg-vscode-hover text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              title={
                isReviewTab
                  ? "刷新 Open PR 列表与当前 PR 详情"
                  : "执行 git fetch 并重新检测目标分支与已合入提交"
              }
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isBusyOnTab ? "animate-spin" : ""}`}
              />
              <span>{isBusyOnTab ? "刷新中" : "刷新"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isReviewTab ? (
          <PrReviewTab
            serverId={effectiveServerId}
            repoPath={rootPath}
            displayedGhAccount={displayedGhAccount}
            onOpenAiConfig={onOpenAiConfig}
            onOpenExternalUrl={openExternalUrl}
          />
        ) : isDetachedHead ? (
          <div className="flex-1 p-8 flex flex-col items-center justify-center text-center gap-3 text-vscode-textMuted">
            <AlertTriangle className="w-8 h-8 text-amber-400 opacity-80" />
            <div className="text-xs text-vscode-textBright font-medium">
              当前处于 detached HEAD 状态，无法基于当前状态发起新的 PR
            </div>
            <div className="text-[11px] max-w-md">
              请先切换到具体分支后再发起 PR；你也可以直接切换到上方的「Open PRs」Tab 评审并 Approve / Merge 现有 PR。
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("review")}
              className="mt-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
            >
              前往 Open PRs ({openPrs.length})
            </button>
          </div>
        ) : (
          <>
        {/* Branch Mapping Bar */}
        <div className="px-4 py-2.5 bg-[#202021] border-b border-vscode-border/70 flex flex-wrap items-center gap-2 flex-shrink-0">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#141414] border border-vscode-border/70 font-mono text-[11px] text-sky-300 max-w-full">
            <GitBranch className="w-3 h-3 flex-shrink-0 text-sky-400" />
            <span className="truncate max-w-[180px]" title={activeBranch}>
              {activeBranch || "..."}
            </span>
          </div>

          <ArrowRight className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />

          {/* Base Branch Dropdown */}
          <div className="relative" ref={baseDropdownRef}>
            <button
              type="button"
              onClick={() => setBaseDropdownOpen((v) => !v)}
              disabled={prPreviewLoading || prSubmitting || prClosing || availableBases.length === 0}
              className="px-2.5 py-1 rounded bg-[#141414] hover:bg-[#1a1a1c] border border-vscode-border/80 hover:border-emerald-500/70 font-mono text-[11px] text-emerald-300 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="选择目标 Base 分支"
            >
              <GitMerge className="w-3 h-3 text-emerald-400 flex-shrink-0" />
              <span className="truncate max-w-[180px]">
                {selectedBase || prPreview?.target_base_branch || "选择目标分支"}
              </span>
              {selectedBase &&
                prPreview?.default_base_branch === selectedBase && (
                  <span className="px-1 py-0.2 rounded bg-emerald-950 text-emerald-300 border border-emerald-700/60 text-[9px] font-sans">
                    默认
                  </span>
                )}
              {selectedBase &&
                rememberedBase === selectedBase &&
                prPreview?.default_base_branch !== selectedBase && (
                  <span
                    className="px-1 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-700/60 text-[9px] font-sans"
                    title="已自动记住当前分支上次选择的 PR 目标分支"
                  >
                    已记忆
                  </span>
                )}
              <ChevronDown className="w-3 h-3 text-vscode-textMuted" />
            </button>

            {baseDropdownOpen && (
              <div className="absolute left-0 top-full mt-1 w-64 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-2xl overflow-hidden flex flex-col">
                <div className="p-1.5 border-b border-vscode-border/60 relative">
                  <Search className="w-3 h-3 text-vscode-textMuted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={baseSearch}
                    onChange={(e) => setBaseSearch(e.target.value)}
                    placeholder="搜索目标分支..."
                    autoFocus
                    className="w-full bg-[#141414] border border-vscode-border/70 rounded pl-7 pr-2 py-1 text-[11px] text-white outline-hidden"
                  />
                </div>
                <div className="max-h-48 overflow-y-auto p-1 space-y-0.5">
                  {filteredBases.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-vscode-textMuted">
                      无匹配目标分支
                    </div>
                  ) : (
                    filteredBases.map((b) => {
                      const isSelected = b === selectedBase;
                      const isDef = b === prPreview?.default_base_branch;
                      return (
                        <button
                          key={b}
                          type="button"
                          onClick={() => handleSelectBase(b)}
                          className={`w-full px-2 py-1.5 rounded text-left font-mono text-[11px] flex items-center justify-between gap-1 cursor-pointer transition-colors ${
                            isSelected
                              ? "bg-emerald-950/60 text-emerald-200 font-semibold"
                              : "hover:bg-vscode-hover text-vscode-textBright"
                          }`}
                        >
                          <span className="truncate">{b}</span>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {isDef && (
                              <span className="text-[9px] font-sans px-1 rounded bg-[#1b2e22] text-emerald-300 border border-emerald-700/40">
                                默认
                              </span>
                            )}
                            {rememberedBase === b && !isDef && (
                              <span className="text-[9px] font-sans px-1 rounded bg-sky-950 text-sky-300 border border-sky-700/40">
                                上次
                              </span>
                            )}
                            {isSelected && (
                              <Check className="w-3 h-3 text-emerald-400" />
                            )}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="ml-auto text-[10px] text-vscode-textMuted font-mono hidden sm:block">
            {activeBranch} → {selectedBase || prPreview?.target_base_branch || "..."}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
          {prPreviewLoading && !prPreview ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-vscode-textMuted">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
              <span>正在分析分支差异、Git Cherry 补丁与 GitHub PR 状态...</span>
            </div>
          ) : (
            <>
              {/* Success Card */}
              {actionResult && (
                <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-700/60 text-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-xs">
                        {actionResult.action === "closed"
                          ? `已关闭 PR #${actionResult.pr.number}`
                          : actionResult.action === "updated"
                          ? `已更新 PR #${actionResult.pr.number}`
                          : `已创建 PR #${actionResult.pr.number}`}
                        {actionResult.pushed ? "（已自动推送分支）" : ""}
                      </div>
                      {actionResult.pr.url && (
                        <div className="text-[11px] font-mono text-emerald-300/80 truncate">
                          {actionResult.pr.url}
                        </div>
                      )}
                    </div>
                  </div>
                  {actionResult.pr.url && (
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          copyTextToClipboard(actionResult.pr.url, {
                            showToast: false,
                          }).then((ok) => {
                            if (ok) {
                              setCopiedUrl(true);
                              setTimeout(() => setCopiedUrl(false), 2000);
                            }
                          });
                        }}
                        className="px-2 py-1 rounded bg-[#1d2e24] hover:bg-[#243a2d] border border-emerald-700/50 text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        {copiedUrl ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedUrl ? "已复制" : "复制链接"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openExternalUrl(actionResult.pr.url)}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>打开 PR</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Error Banner */}
              {combinedError && (
                <div className="p-2.5 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                  <span className="text-[11px] break-words leading-relaxed select-text">
                    {combinedError}
                  </span>
                </div>
              )}

              {/* Environment / Pre-flight Warnings */}
              {prPreview && !prPreview.error && (
                <div className="space-y-1.5">
                  {(!prPreview.gh_installed ||
                    !prPreview.gh_active_account ||
                    !prPreview.is_github_repo) && (
                    <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-700/50 text-amber-200 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                      <div className="leading-relaxed">
                        {!prPreview.gh_installed
                          ? "远端服务器未安装 GitHub CLI (gh)，目前仅展示本地 Git 分支差异与 git cherry 合入检测；如需直接提交 PR 请在远端安装并登录 gh。"
                          : !prPreview.gh_active_account
                          ? "远端 gh 尚未登录 GitHub 账号，请在终端执行 gh auth login 后点击「刷新检测」。"
                          : "当前仓库 origin 不是 GitHub 仓库，暂不支持直接调用 gh 创建 PR（本地 Git 差异与 AI 总结仍可使用）。"}
                      </div>
                    </div>
                  )}

                  {prPreview.fetch_warning && (
                    <div className="px-2.5 py-1.5 rounded bg-amber-950/25 border border-amber-800/40 text-amber-300/90 text-[11px] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="truncate" title={prPreview.fetch_warning}>
                        git fetch 提醒（当前基于本地缓存分支对比）：{prPreview.fetch_warning}
                      </span>
                    </div>
                  )}

                  {prPreview.has_uncommitted_changes && (
                    <div className="px-2.5 py-1.5 rounded bg-[#252528] border border-vscode-border/60 text-vscode-textMuted text-[11px] flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                      <span>
                        工作区有未提交修改，未提交的改动不会进入本次 PR。
                      </span>
                    </div>
                  )}

                  {/* Existing Open PR Notice */}
                  {openPr && (
                    <div className="p-2.5 rounded-lg bg-sky-950/35 border border-sky-700/50 text-sky-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <GitPullRequest className="w-4 h-4 text-sky-400 flex-shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold flex items-center gap-1.5">
                            <span>
                              当前分支已有开启中的 PR #{openPr.number}
                            </span>
                            {openPr.is_draft && (
                              <span className="px-1.5 py-0.2 rounded bg-[#2a2a2e] text-gray-300 text-[10px]">
                                Draft
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-sky-300/80 truncate">
                            目标分支: {openPr.base_ref} — 修改下方表单可直接更新此 PR
                          </div>
                        </div>
                      </div>
                      {openPr.url && (
                        <button
                          type="button"
                          onClick={() => openExternalUrl(openPr.url)}
                          className="px-2 py-1 rounded bg-sky-700/40 hover:bg-sky-600/60 border border-sky-600/50 text-[11px] text-sky-100 flex items-center gap-1 cursor-pointer flex-shrink-0"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>查看</span>
                        </button>
                      )}
                    </div>
                  )}

                  {activeBranch &&
                    (activeBranch === selectedBase ||
                      activeBranch === prPreview.target_base_branch) && (
                      <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-700/50 text-amber-200 flex items-start gap-2 text-[11px]">
                        <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                        <div className="leading-relaxed">
                          当前分支（<code className="font-mono text-amber-100">{activeBranch}</code>）与目标分支相同，无法向自身发起 PR。请先新建/切换到功能分支，或在上方选择其他目标分支。
                        </div>
                      </div>
                    )}

                  {/* Other Open PRs targeting a different base branch */}
                  {!openPr && otherOpenPrs.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-[#23262e] border border-sky-800/40 text-sky-200/90 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <GitPullRequest className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                        <span className="truncate">
                          当前分支已有指向其他分支的开启中 PR：
                          {otherOpenPrs
                            .map((p) => `#${p.number} (${p.base_ref})`)
                            .join("、")}
                        </span>
                      </div>
                      {otherOpenPrs[0]?.url && (
                        <button
                          type="button"
                          onClick={() => openExternalUrl(otherOpenPrs[0].url)}
                          className="px-2 py-0.5 rounded bg-sky-900/40 hover:bg-sky-800/60 border border-sky-700/50 text-[10px] flex items-center gap-1 cursor-pointer flex-shrink-0"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>查看 #{otherOpenPrs[0].number}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* No Net Diff Notice */}
                  {!prPreview.has_net_diff && pendingCommits.length === 0 && (
                    <div className="p-2.5 rounded-lg bg-emerald-950/30 border border-emerald-800/50 text-emerald-200 flex items-start gap-2 text-[11px]">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div>
                          当前分支相对{" "}
                          <code className="font-mono text-emerald-300">
                            {prPreview.target_base_branch}
                          </code>{" "}
                          没有新的未合入代码差异。
                        </div>
                        {mergedPrs.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-emerald-300/80">
                              关联已合并 PR：
                            </span>
                            {mergedPrs.slice(0, 3).map((m) => (
                              <button
                                key={m.number}
                                type="button"
                                onClick={() => openExternalUrl(m.url)}
                                className="px-1.5 py-0.5 rounded bg-emerald-900/50 hover:bg-emerald-800/60 border border-emerald-700/50 font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <span>
                                  #{m.number} ({m.base_ref})
                                </span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Commits & Already-Merged Detection Section */}
              {prPreview && !prPreview.error && (
                <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                  <div
                    onClick={() => setShowCommits((v) => !v)}
                    className="px-3 py-2 bg-[#222224] hover:bg-[#272729] flex items-center justify-between cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      {showCommits ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                      )}
                      <span className="font-semibold text-vscode-textBright text-[11px]">
                        提交与合入检测
                      </span>
                      <span className="px-1.5 py-0.2 rounded-full bg-sky-950 border border-sky-700/50 text-sky-300 text-[10px] font-mono">
                        待 PR: {pendingCommits.length}
                      </span>
                      {mergedCommits.length > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full bg-emerald-950 border border-emerald-700/50 text-emerald-300 text-[10px] font-mono">
                          已合入: {mergedCommits.length}
                        </span>
                      )}
                      {mergedCommits.length === 0 && mergedPrs.length > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full bg-emerald-950 border border-emerald-700/50 text-emerald-300 text-[10px] font-mono">
                          历史 PR 已合并: {mergedPrs.length}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-vscode-textMuted font-mono hidden sm:inline">
                      git cherry + gh PR
                    </span>
                  </div>

                  {showCommits && (
                    <div className="p-2 max-h-44 overflow-y-auto space-y-1">
                      {commits.length === 0 ? (
                        <div className="py-2.5 text-center text-[11px] text-vscode-textMuted">
                          当前分支暂无领先于 {prPreview.target_base_branch} 的提交记录
                        </div>
                      ) : (
                        commits.map((c) => {
                          const isMerged = c.cherry_status !== "pending";
                          return (
                            <div
                              key={c.hash}
                              className={`px-2 py-1.5 rounded border flex items-center justify-between gap-2 text-[11px] ${
                                isMerged
                                  ? "bg-emerald-950/15 border-emerald-900/40 text-vscode-textMuted"
                                  : "bg-[#1e1e20] border-vscode-border/40 text-vscode-textBright"
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <GitCommit
                                  className={`w-3.5 h-3.5 flex-shrink-0 ${
                                    isMerged ? "text-emerald-400" : "text-sky-400"
                                  }`}
                                />
                                <span className="px-1 rounded bg-[#141414] border border-vscode-border/60 font-mono text-[10px] flex-shrink-0">
                                  {c.short_hash}
                                </span>
                                <span
                                  className={`truncate ${
                                    isMerged ? "line-through opacity-80" : "font-medium"
                                  }`}
                                  title={c.subject}
                                >
                                  {c.subject}
                                </span>
                              </div>

                              <div className="flex items-center gap-1 flex-shrink-0">
                                {c.cherry_status === "pr_merged" ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      c.merged_pr_url && openExternalUrl(c.merged_pr_url)
                                    }
                                    className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-700/60 text-emerald-300 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer hover:bg-emerald-900/60"
                                    title="该提交已包含在已合并的 Squash/Merge PR 中"
                                  >
                                    <Check className="w-2.5 h-2.5" />
                                    <span>已合入 PR #{c.merged_pr_number}</span>
                                  </button>
                                ) : c.cherry_status === "patch_merged" ? (
                                  <span
                                    className="px-1.5 py-0.5 rounded bg-teal-950 border border-teal-700/60 text-teal-300 text-[10px] inline-flex items-center gap-1"
                                    title="通过 git cherry 检测到等价代码补丁已合入目标分支 (Rebase / Cherry-pick)"
                                  >
                                    <Check className="w-2.5 h-2.5" />
                                    <span>补丁已合入</span>
                                  </span>
                                ) : (
                                  <>
                                    {!c.is_pushed && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/50 text-amber-300 text-[10px]">
                                        未推送
                                      </span>
                                    )}
                                    <span className="px-1.5 py-0.5 rounded bg-sky-950/70 border border-sky-700/50 text-sky-300 text-[10px]">
                                      待 PR
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Diff Stat / Changed Files Summary */}
              {prPreview && !prPreview.error && diffFileLines.length > 0 && (
                <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                  <div
                    onClick={() => setShowDiffStat((v) => !v)}
                    className="px-3 py-2 bg-[#222224] hover:bg-[#272729] flex items-center justify-between gap-2 cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {showDiffStat ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />
                      )}
                      <FileText className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                      <span className="font-semibold text-vscode-textBright text-[11px]">
                        变更文件概览
                      </span>
                    </div>
                    <span className="text-[10px] text-vscode-textMuted font-mono truncate">
                      {diffSummaryLine}
                    </span>
                  </div>
                  {showDiffStat && (
                    <div className="p-2.5 max-h-40 overflow-y-auto bg-[#141414] font-mono text-[10.5px] leading-relaxed space-y-0.5 select-text">
                      {diffFileLines.map((line, idx) => (
                        <div key={idx} className="text-vscode-textBright whitespace-pre overflow-x-auto">
                          {line}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* PR Title & Body Form */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-vscode-textBright">
                      PR 标题与描述
                    </span>
                    {prPreview?.pr_template && (
                      <span className="px-1.5 py-0.5 rounded bg-[#252528] border border-vscode-border/60 text-[10px] text-emerald-300">
                        已识别 PR 模板
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {/* Edit / Preview Toggle */}
                    <div className="flex items-center bg-[#141414] p-0.5 rounded border border-vscode-border/70 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setPreviewMode("edit")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          previewMode === "edit"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Pencil className="w-2.5 h-2.5" />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewMode("preview")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          previewMode === "preview"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Eye className="w-2.5 h-2.5" />
                        <span>预览</span>
                      </button>
                    </div>

                    {/* Language Toggle */}
                    <button
                      type="button"
                      onClick={() =>
                        setCommitLang(commitLang === "en" ? "zh" : "en")
                      }
                      className="px-1.5 py-1 rounded bg-[#2a2a2a] hover:bg-[#383838] text-[10px] font-mono text-vscode-textBright flex items-center gap-1 transition-colors cursor-pointer"
                      title={`AI 生成语言: ${commitLang === "en" ? "英文" : "中文"}，点击切换`}
                    >
                      <Languages className="w-3 h-3 text-sky-400" />
                      <span>{commitLang.toUpperCase()}</span>
                    </button>

                    {/* AI Generate PR Button */}
                    <button
                      type="button"
                      onClick={handleAiGenerate}
                      disabled={
                        aiGenerating ||
                        prPreviewLoading ||
                        prSubmitting ||
                        prClosing ||
                        !prPreview ||
                        Boolean(prPreview.error)
                      }
                      className="px-2.5 py-1 rounded bg-purple-900/60 hover:bg-purple-800/80 border border-purple-600/60 hover:border-purple-400 text-[11px] font-medium text-purple-100 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      title="根据分支 Diff、未合入提交与模板自动生成 PR 标题和描述"
                    >
                      <Sparkles
                        className={`w-3.5 h-3.5 text-purple-300 ${
                          aiGenerating ? "animate-spin text-amber-300" : ""
                        }`}
                      />
                      <span>
                        {aiGenerating ? "AI 生成中..." : "AI 生成 PR 内容"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={onOpenAiConfig}
                      className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
                      title="配置 AI API Key / Base URL / 模型"
                    >
                      <Settings className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Title Input */}
                <input
                  type="text"
                  value={title}
                  onChange={(e) => {
                    userEditedFormRef.current = true;
                    setTitle(e.target.value);
                  }}
                  placeholder={
                    commitLang === "zh"
                      ? "输入 PR 标题 (例如: feat(scope): 简明描述本次改动)..."
                      : "PR title (e.g. feat(scope): concise summary of changes)..."
                  }
                  className="w-full bg-[#141414] border border-vscode-border/80 focus:border-emerald-500 rounded px-3 py-2 text-xs font-medium text-white placeholder-vscode-textMuted/60 outline-hidden"
                />

                {/* Body Editor or Markdown Preview */}
                {previewMode === "edit" ? (
                  <textarea
                    value={body}
                    onChange={(e) => {
                      userEditedFormRef.current = true;
                      setBody(e.target.value);
                    }}
                    rows={8}
                    placeholder={
                      commitLang === "zh"
                        ? "输入 PR 描述（支持 Markdown，也可点击右上角「AI 生成 PR 内容」）..."
                        : "Describe your changes in Markdown, or click AI Generate..."
                    }
                    className="w-full bg-[#141414] border border-vscode-border/80 focus:border-emerald-500 rounded p-3 text-xs font-mono text-vscode-textBright placeholder-vscode-textMuted/60 outline-hidden resize-y min-h-[160px] max-h-80 leading-relaxed select-text"
                  />
                ) : (
                  <div
                    className="w-full min-h-[160px] max-h-80 overflow-y-auto bg-[#141414] border border-vscode-border/80 rounded p-3 text-xs text-vscode-textBright leading-relaxed select-text prose prose-invert prose-sm max-w-none [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h3]:text-xs [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_code]:bg-[#252526] [&_code]:px-1 [&_code]:rounded"
                    dangerouslySetInnerHTML={{ __html: sanitizedPreviewHtml }}
                  />
                )}

                {/* Options */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4">
                    {!openPr && (
                      <label className="flex items-center gap-1.5 text-[11px] text-vscode-textBright cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isDraft}
                          onChange={(e) => setIsDraft(e.target.checked)}
                          className="accent-emerald-500 rounded cursor-pointer"
                        />
                        <span>创建为草稿 (Draft PR)</span>
                      </label>
                    )}

                    {needsPush && (
                      <label className="flex items-center gap-1.5 text-[11px] text-sky-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoPush}
                          onChange={(e) => setAutoPush(e.target.checked)}
                          className="accent-sky-500 rounded cursor-pointer"
                        />
                        <UploadCloud className="w-3.5 h-3.5" />
                        <span>
                          自动推送本地提交 (
                          {prPreview?.unpushed_count || pendingCommits.length}
                          ) 到 origin
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Close PR Confirmation Bar */}
        {confirmClosePr && openPr && (
          <div className="px-4 py-2.5 bg-red-950/45 border-t border-red-800/60 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
            <div className="flex items-center gap-2 text-[11px] text-red-200">
              <AlertTriangle className="w-4 h-4 text-red-400 flex-shrink-0" />
              <span>
                确认关闭{" "}
                <span className="font-mono font-semibold text-red-100">
                  PR #{openPr.number}
                </span>
                ？（仅关闭该 PR，不会删除本地或远程分支）
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                type="button"
                onClick={() => setConfirmClosePr(false)}
                disabled={prClosing}
                className="px-2.5 py-1 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-[11px] transition-colors cursor-pointer disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleClosePr}
                disabled={prClosing || prSubmitting || prPreviewLoading}
                className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              >
                {prClosing ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <X className="w-3 h-3" />
                )}
                <span>
                  {prClosing ? "关闭中..." : `确认关闭 PR #${openPr.number}`}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="px-4 py-3 bg-[#252526] border-t border-vscode-border flex items-center justify-between gap-2 flex-shrink-0">
          <span className="text-[11px] text-vscode-textMuted truncate">
            {prPreview?.diff_stat
              ? prPreview.diff_stat.split("\n").pop()?.trim()
              : ""}
          </span>

          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-xs font-medium transition-colors cursor-pointer"
            >
              取消
            </button>

            {canCloseOpenPr && openPr && (
              <button
                type="button"
                onClick={() => setConfirmClosePr(true)}
                disabled={prClosing || prSubmitting || prPreviewLoading || confirmClosePr}
                className="px-3 py-1.5 rounded bg-red-950/60 hover:bg-red-900/80 border border-red-700/60 text-red-200 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title={`关闭当前开启中的 PR #${openPr.number}`}
              >
                {prClosing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <X className="w-3.5 h-3.5" />
                )}
                <span>
                  {prClosing ? "关闭 PR 中..." : `关闭 PR #${openPr.number}`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                !canCreateOrUpdate ||
                prSubmitting ||
                prClosing ||
                prPreviewLoading ||
                !title.trim()
              }
              className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
            >
              {prSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitPullRequest className="w-3.5 h-3.5" />
              )}
              <span>
                {prSubmitting
                  ? "提交中..."
                  : openPr
                  ? `更新 PR #${openPr.number}`
                  : needsPush && autoPush
                  ? isDraft
                    ? "Push 并创建 Draft PR"
                    : "Push 并创建 PR"
                  : isDraft
                  ? "创建 Draft PR"
                  : "创建 PR"}
              </span>
            </button>
          </div>
        </div>
          </>
        )}
      </div>
    </div>
  );
};
