import React, { useEffect, useMemo, useState } from "react";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  FileCode,
  GitBranch,
  GitCommit,
  GitMerge,
  GitPullRequest,
  Languages,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User,
  XCircle,
} from "lucide-react";
import { useGitStore } from "../../../stores/gitStore";
import {
  detectDeterministicPrRisks,
  generatePrReview,
  GeneratedPrReview,
  splitUnifiedDiffByFile,
} from "../../../services/aiPrService";
import {
  formatErrorMessage,
  GitOpenPrSummary,
  GitPrMergeResult,
  PrMergeMethod,
  PrReviewEvent,
} from "../../../utils/tauriBridge";

interface PrReviewTabProps {
  serverId: string | null;
  repoPath: string | null;
  displayedGhAccount: string | null;
  onOpenAiConfig: () => void;
  onOpenExternalUrl: (url: string) => void;
}

type PrFilterMode = "all" | "to_review" | "mine";

const reviewMarkdown = new Marked({ breaks: true, gfm: true });
const MERGE_METHOD_STORAGE_KEY = "remora_pr_merge_method_v1";

function getSavedMergeMethod(): PrMergeMethod {
  if (typeof localStorage !== "undefined") {
    try {
      const val = localStorage.getItem(MERGE_METHOD_STORAGE_KEY);
      if (val === "merge" || val === "squash" || val === "rebase") {
        return val;
      }
    } catch {}
  }
  return "squash";
}

function saveMergeMethod(method: PrMergeMethod): void {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(MERGE_METHOD_STORAGE_KEY, method);
    } catch {}
  }
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

function renderCiBadge(ciStatus: string) {
  if (ciStatus === "success") {
    return (
      <span
        className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-emerald-950/60 border border-emerald-700/50 text-emerald-300 text-[10px]"
        title="CI 检查全部通过"
      >
        <CheckCircle2 className="w-2.5 h-2.5" />
        <span>CI</span>
      </span>
    );
  }
  if (ciStatus === "failure") {
    return (
      <span
        className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-red-950/60 border border-red-700/60 text-red-300 text-[10px]"
        title="CI 检查存在失败项"
      >
        <XCircle className="w-2.5 h-2.5" />
        <span>CI 失败</span>
      </span>
    );
  }
  if (ciStatus === "pending") {
    return (
      <span
        className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-amber-950/60 border border-amber-700/50 text-amber-300 text-[10px]"
        title="CI 检查进行中"
      >
        <Clock className="w-2.5 h-2.5" />
        <span>CI 进行中</span>
      </span>
    );
  }
  return null;
}

function renderViewerBadge(pr: GitOpenPrSummary, isMine: boolean) {
  if (isMine) {
    return (
      <span className="px-1.5 py-0.2 rounded bg-[#252528] border border-vscode-border/70 text-vscode-textMuted text-[10px]">
        我的 PR
      </span>
    );
  }
  if (pr.viewer_review_state === "APPROVED") {
    return (
      <span className="px-1.5 py-0.2 rounded bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 text-[10px] inline-flex items-center gap-0.5">
        <Check className="w-2.5 h-2.5" />
        <span>已 Approve</span>
      </span>
    );
  }
  if (pr.viewer_review_state === "CHANGES_REQUESTED") {
    return (
      <span className="px-1.5 py-0.2 rounded bg-amber-950/70 border border-amber-700/60 text-amber-300 text-[10px]">
        已请求修改
      </span>
    );
  }
  if (pr.is_review_requested) {
    return (
      <span className="px-1.5 py-0.2 rounded bg-sky-950/70 border border-sky-700/60 text-sky-300 text-[10px]">
        待我 Review
      </span>
    );
  }
  return null;
}

export const PrReviewTab: React.FC<PrReviewTabProps> = ({
  serverId,
  repoPath,
  displayedGhAccount,
  onOpenAiConfig,
  onOpenExternalUrl,
}) => {
  const {
    commitLang,
    setCommitLang,
    openPrs,
    openPrsLoading,
    openPrsError,
    openPrsMeta,
    selectedOpenPrNumber,
    prDetail,
    prDetailLoading,
    prDetailError,
    prReviewSubmitting,
    prMerging,
    fetchPrDetail,
    submitPrReview,
    mergePr,
  } = useGitStore();

  const [filterMode, setFilterMode] = useState<PrFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Detail UI toggles
  const [showBody, setShowBody] = useState(true);
  const [showCommits, setShowCommits] = useState(false);
  const [showReviews, setShowReviews] = useState(false);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});

  // AI review + comment editor state
  const [reviewerNote, setReviewerNote] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiReview, setAiReview] = useState<GeneratedPrReview | null>(null);
  const [overrideBlock, setOverrideBlock] = useState(false);
  const [reviewBody, setReviewBody] = useState("");
  const [commentMode, setCommentMode] = useState<"edit" | "preview">("edit");
  const [localError, setLocalError] = useState<string | null>(null);

  // Post-review & merge state
  const [confirmDraftApprove, setConfirmDraftApprove] = useState(false);
  const [approvedPrNumber, setApprovedPrNumber] = useState<number | null>(null);
  const [lastReviewFeedback, setLastReviewFeedback] = useState<{
    prNumber: number;
    event: PrReviewEvent;
  } | null>(null);
  const [mergeMethod, setMergeMethod] = useState<PrMergeMethod>(getSavedMergeMethod);
  const [deleteBranchOnMerge, setDeleteBranchOnMerge] = useState(false);
  const [mergeResult, setMergeResult] = useState<GitPrMergeResult | null>(null);

  const activeAccount = (
    displayedGhAccount ||
    openPrsMeta?.ghActiveAccount ||
    prDetail?.gh_active_account ||
    ""
  ).trim();

  // Auto-select first Open PR if none selected yet
  useEffect(() => {
    if (!serverId || !repoPath || openPrs.length === 0) return;
    if (selectedOpenPrNumber !== null) return;
    const firstNonSelf =
      openPrs.find(
        (p) =>
          !activeAccount ||
          p.author_login.toLowerCase() !== activeAccount.toLowerCase()
      ) || openPrs[0];
    if (firstNonSelf) {
      fetchPrDetail(serverId, repoPath, firstNonSelf.number);
    }
  }, [openPrs, selectedOpenPrNumber, serverId, repoPath, activeAccount, fetchPrDetail]);

  // Reset per-PR review/AI state when switching selected PR
  useEffect(() => {
    setAiReview(null);
    setOverrideBlock(false);
    setReviewBody("");
    setReviewerNote("");
    setCommentMode("edit");
    setLocalError(null);
    setConfirmDraftApprove(false);
    setApprovedPrNumber(null);
    setLastReviewFeedback(null);
    setMergeResult(null);
  }, [selectedOpenPrNumber]);

  // Expand first 2 diff files by default when PR detail loads
  useEffect(() => {
    if (!prDetail) {
      setExpandedFiles({});
      return;
    }
    const next: Record<string, boolean> = {};
    const sections = splitUnifiedDiffByFile(prDetail.diff_patch);
    sections.slice(0, 2).forEach((s) => {
      next[s.path] = true;
    });
    setExpandedFiles(next);
  }, [prDetail]);

  const filteredPrs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return openPrs.filter((pr) => {
      const isMine =
        Boolean(activeAccount) &&
        pr.author_login.toLowerCase() === activeAccount.toLowerCase();
      if (filterMode === "mine" && !isMine) return false;
      if (filterMode === "to_review") {
        if (isMine) return false;
        if (pr.viewer_review_state === "APPROVED") return false;
      }
      if (!q) return true;
      return (
        `#${pr.number}`.includes(q) ||
        String(pr.number).includes(q) ||
        pr.title.toLowerCase().includes(q) ||
        pr.author_login.toLowerCase().includes(q) ||
        pr.head_ref.toLowerCase().includes(q) ||
        pr.base_ref.toLowerCase().includes(q)
      );
    });
  }, [openPrs, filterMode, searchQuery, activeAccount]);

  const diffSections = useMemo(
    () => (prDetail ? splitUnifiedDiffByFile(prDetail.diff_patch) : []),
    [prDetail]
  );

  const diffMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const sec of diffSections) {
      map.set(sec.path, sec.patch);
    }
    return map;
  }, [diffSections]);

  const deterministicRisks = useMemo(
    () => (prDetail ? detectDeterministicPrRisks(prDetail) : { blockers: [], warnings: [] }),
    [prDetail]
  );

  const sanitizedPrBodyHtml = useMemo(() => {
    if (!prDetail?.body?.trim()) return "";
    const raw = reviewMarkdown.parse(prDetail.body) as string;
    return DOMPurify.sanitize(raw);
  }, [prDetail?.body]);

  const sanitizedCommentPreviewHtml = useMemo(() => {
    if (commentMode !== "preview") return "";
    const raw = reviewMarkdown.parse(reviewBody || "*暂无评审意见*") as string;
    return DOMPurify.sanitize(raw);
  }, [reviewBody, commentMode]);

  const handleSelectPr = (prNumber: number) => {
    if (!serverId || !repoPath) return;
    setMobileShowDetail(true);
    fetchPrDetail(serverId, repoPath, prNumber);
  };

  const handleAiGenerateReview = async () => {
    if (!prDetail || aiGenerating) return;
    setAiGenerating(true);
    setLocalError(null);
    setOverrideBlock(false);
    setConfirmDraftApprove(false);
    try {
      const res = await generatePrReview(prDetail, {
        language: commitLang,
        reviewerNote,
      });
      setAiReview(res);
      setReviewBody(res.message);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "AI 生成 PR 评审失败");
    } finally {
      setAiGenerating(false);
    }
  };

  const activeDetail =
    prDetail && prDetail.summary.number === selectedOpenPrNumber ? prDetail : null;

  const isSelfPr = Boolean(
    activeDetail &&
      activeAccount &&
      activeDetail.summary.author_login.toLowerCase() === activeAccount.toLowerCase()
  );

  const aiBlocked = aiReview?.verdict === "BLOCK";
  const deterministicBlocked = deterministicRisks.blockers.length > 0;
  const hasBlockingIssues = aiBlocked || deterministicBlocked;
  const approveLockedByRisk = hasBlockingIssues && !overrideBlock;

  const isAlreadyApprovedByViewer = Boolean(
    activeDetail &&
      (approvedPrNumber === activeDetail.summary.number ||
        activeDetail.summary.viewer_review_state === "APPROVED")
  );

  const canSubmitReview = Boolean(
    serverId &&
      repoPath &&
      activeDetail &&
      !prDetailLoading &&
      !prReviewSubmitting &&
      !prMerging
  );

  const handleSubmitReview = async (event: PrReviewEvent) => {
    if (!canSubmitReview || !serverId || !repoPath || !activeDetail) return;
    if (event === "approve") {
      if (isSelfPr || approveLockedByRisk) return;
      if (activeDetail.summary.is_draft && !confirmDraftApprove) {
        setConfirmDraftApprove(true);
        return;
      }
    }
    if ((event === "comment" || event === "request_changes") && !reviewBody.trim()) {
      setLocalError(
        event === "request_changes"
          ? "请求修改 (Request Changes) 时请填写具体修改意见"
          : "仅评论 (Comment) 时请填写评论内容"
      );
      return;
    }

    setLocalError(null);
    setConfirmDraftApprove(false);
    try {
      await submitPrReview({
        serverId,
        repoPath,
        prNumber: activeDetail.summary.number,
        event,
        body: reviewBody.trim(),
      });
      setLastReviewFeedback({
        prNumber: activeDetail.summary.number,
        event,
      });
      if (event === "approve") {
        setApprovedPrNumber(activeDetail.summary.number);
      }
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "提交 PR Review 失败");
    }
  };

  const handleMergePr = async () => {
    if (!serverId || !repoPath || !activeDetail || prMerging || prReviewSubmitting) return;
    setLocalError(null);
    try {
      const res = await mergePr({
        serverId,
        repoPath,
        prNumber: activeDetail.summary.number,
        method: mergeMethod,
        deleteBranch: deleteBranchOnMerge,
      });
      setMergeResult(res);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "合并 PR 失败");
    }
  };

  const handleToggleAllDiffs = (expand: boolean) => {
    if (!activeDetail) return;
    const next: Record<string, boolean> = {};
    const paths =
      activeDetail.files.length > 0
        ? activeDetail.files.map((f) => f.path)
        : diffSections.map((s) => s.path);
    for (const p of paths) {
      next[p] = expand;
    }
    setExpandedFiles(next);
  };

  const combinedError = localError || openPrsError || prDetailError;

  const ghUnavailable =
    openPrsMeta &&
    (!openPrsMeta.ghInstalled || !openPrsMeta.ghActiveAccount || !openPrsMeta.isGithubRepo);

  if (openPrsLoading && openPrs.length === 0) {
    return (
      <div className="flex-1 py-14 flex flex-col items-center justify-center gap-2 text-vscode-textMuted">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
        <span>正在获取仓库 Open Pull Requests...</span>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
      {/* Left Pane: Open PR List */}
      <div
        className={`w-full md:w-72 lg:w-80 border-b md:border-b-0 md:border-r border-vscode-border/70 bg-[#1a1a1c] flex-col min-h-0 flex-shrink-0 ${
          mobileShowDetail ? "hidden md:flex" : "flex flex-1 md:flex-none"
        }`}
      >
        {/* Filter & Search Bar */}
        <div className="p-2.5 border-b border-vscode-border/60 space-y-2 flex-shrink-0">
          <div className="flex items-center gap-1">
            {(
              [
                { id: "all", label: `全部 (${openPrs.length})` },
                { id: "to_review", label: "待我 Review" },
                { id: "mine", label: "我的 PR" },
              ] as { id: PrFilterMode; label: string }[]
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilterMode(pill.id)}
                className={`px-2 py-1 rounded text-[10.5px] font-medium transition-colors cursor-pointer ${
                  filterMode === pill.id
                    ? "bg-emerald-950/80 border border-emerald-600/70 text-emerald-200"
                    : "bg-[#252527] hover:bg-[#2e2e31] border border-transparent text-vscode-textMuted hover:text-white"
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-vscode-textMuted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索 #编号、标题、作者、分支..."
              className="w-full bg-[#141414] border border-vscode-border/70 focus:border-emerald-500 rounded pl-8 pr-2.5 py-1.5 text-[11px] text-white placeholder-vscode-textMuted/60 outline-hidden"
            />
          </div>
        </div>

        {/* PR Cards */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5 min-h-0">
          {ghUnavailable ? (
            <div className="p-3 rounded-lg bg-amber-950/35 border border-amber-700/50 text-amber-200 text-[11px] leading-relaxed flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
              <span>
                {!openPrsMeta?.ghInstalled
                  ? "远端服务器未安装 GitHub CLI (gh)，无法拉取 Open PR 列表。"
                  : !openPrsMeta?.ghActiveAccount
                  ? "远端 gh 尚未登录 GitHub 账号，请在终端执行 gh auth login 后刷新。"
                  : "当前仓库不是可识别的 GitHub 仓库。"}
              </span>
            </div>
          ) : filteredPrs.length === 0 ? (
            <div className="py-10 px-3 text-center text-[11px] text-vscode-textMuted space-y-1">
              <GitPullRequest className="w-6 h-6 mx-auto opacity-40" />
              <div>
                {openPrs.length === 0 ? "当前仓库没有开启中的 PR" : "没有符合筛选条件的 PR"}
              </div>
            </div>
          ) : (
            filteredPrs.map((pr) => {
              const isSelected = pr.number === selectedOpenPrNumber;
              const isMine =
                Boolean(activeAccount) &&
                pr.author_login.toLowerCase() === activeAccount.toLowerCase();
              return (
                <button
                  key={pr.number}
                  type="button"
                  onClick={() => handleSelectPr(pr.number)}
                  className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                    isSelected
                      ? "bg-emerald-950/35 border-emerald-500/70"
                      : "bg-[#202022] hover:bg-[#262629] border-vscode-border/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="text-[11.5px] font-semibold text-white leading-snug line-clamp-2">
                      <span className="font-mono text-emerald-400 mr-1">#{pr.number}</span>
                      {pr.title}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {pr.is_draft && (
                      <span className="px-1.5 py-0.2 rounded bg-[#2d2d30] text-gray-300 text-[10px]">
                        Draft
                      </span>
                    )}
                    {renderViewerBadge(pr, isMine)}
                    {renderCiBadge(pr.ci_status)}
                    {pr.mergeable === "CONFLICTING" && (
                      <span className="px-1.5 py-0.2 rounded bg-red-950/60 border border-red-700/50 text-red-300 text-[10px]">
                        冲突
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[10px] text-vscode-textMuted">
                    <span className="truncate flex items-center gap-1">
                      <User className="w-2.5 h-2.5 flex-shrink-0" />
                      <span className="truncate">{pr.author_login || "unknown"}</span>
                    </span>
                    <span className="font-mono flex-shrink-0">
                      <span className="text-emerald-400">+{pr.additions}</span>{" "}
                      <span className="text-rose-400">-{pr.deletions}</span>
                      {pr.updated_at ? ` · ${formatRelativeTime(pr.updated_at)}` : ""}
                    </span>
                  </div>

                  <div className="text-[10px] font-mono text-sky-300/80 truncate">
                    {pr.head_ref} → {pr.base_ref}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: PR Review Detail, Diff, AI Gate & Actions */}
      <div
        className={`flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-[#1e1e1e] ${
          mobileShowDetail ? "flex" : "hidden md:flex"
        }`}
      >
        {/* Mobile Back Bar */}
        <div className="md:hidden px-3 py-2 border-b border-vscode-border/60 bg-[#232325] flex items-center justify-between flex-shrink-0">
          <button
            type="button"
            onClick={() => setMobileShowDetail(false)}
            className="text-[11px] text-sky-300 flex items-center gap-1 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回 Open PR 列表</span>
          </button>
          {activeDetail && (
            <span className="font-mono text-[11px] text-emerald-300">
              #{activeDetail.summary.number}
            </span>
          )}
        </div>

        {prDetailLoading && !activeDetail ? (
          <div className="flex-1 py-14 flex flex-col items-center justify-center gap-2 text-vscode-textMuted">
            <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
            <span>正在加载 PR 详情与代码 Diff...</span>
          </div>
        ) : !activeDetail ? (
          <div className="flex-1 py-14 flex flex-col items-center justify-center gap-2 text-vscode-textMuted px-4 text-center">
            <GitPullRequest className="w-7 h-7 opacity-35" />
            <span>从左侧选择一个 Open PR 查看 Diff、运行 AI 风险审查并 Approve / Merge</span>
          </div>
        ) : (
          <>
            {/* Scrollable Review Workspace */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0">
              {/* Error Banner */}
              {combinedError && (
                <div className="p-2.5 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                  <span className="text-[11px] break-words leading-relaxed select-text">
                    {combinedError}
                  </span>
                </div>
              )}

              {/* Post-Approve & Merge Card */}
              {(mergeResult?.pr_number === activeDetail.summary.number ||
                lastReviewFeedback?.prNumber === activeDetail.summary.number ||
                isAlreadyApprovedByViewer) && (
                <div
                  className={`p-3 rounded-lg border space-y-2.5 ${
                    mergeResult?.pr_number === activeDetail.summary.number
                      ? "bg-purple-950/35 border-purple-700/60 text-purple-100"
                      : "bg-emerald-950/35 border-emerald-700/60 text-emerald-100"
                  }`}
                >
                  {mergeResult?.pr_number === activeDetail.summary.number ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <GitMerge className="w-4 h-4 text-purple-300 flex-shrink-0" />
                        <div>
                          <div className="text-xs font-semibold">
                            已合并 PR #{mergeResult.pr_number} ({mergeResult.method})
                          </div>
                          {mergeResult.pr?.url && (
                            <div className="text-[10.5px] font-mono text-purple-300/80">
                              {mergeResult.pr.url}
                            </div>
                          )}
                        </div>
                      </div>
                      {mergeResult.pr?.url && (
                        <button
                          type="button"
                          onClick={() => onOpenExternalUrl(mergeResult.pr!.url)}
                          className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>查看 PR</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                        <div className="text-xs font-semibold">
                          {lastReviewFeedback?.prNumber === activeDetail.summary.number
                            ? lastReviewFeedback.event === "approve"
                              ? `已完成 Approve PR #${activeDetail.summary.number}`
                              : lastReviewFeedback.event === "request_changes"
                              ? `已提交 Request Changes (PR #${activeDetail.summary.number})`
                              : `已发表评审评论 (PR #${activeDetail.summary.number})`
                            : `你已 Approve PR #${activeDetail.summary.number}`}
                        </div>
                      </div>

                      {isAlreadyApprovedByViewer && (
                        <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                          <select
                            value={mergeMethod}
                            onChange={(e) => {
                              const next = e.target.value as PrMergeMethod;
                              setMergeMethod(next);
                              saveMergeMethod(next);
                            }}
                            disabled={prMerging}
                            className="bg-[#141414] border border-emerald-700/60 rounded px-2 py-1 text-[11px] text-emerald-100 outline-hidden cursor-pointer"
                            title="选择合并策略"
                          >
                            <option value="squash">Squash & Merge</option>
                            <option value="merge">Create Merge Commit</option>
                            <option value="rebase">Rebase & Merge</option>
                          </select>

                          <label className="flex items-center gap-1 text-[10.5px] text-emerald-200/90 cursor-pointer px-1">
                            <input
                              type="checkbox"
                              checked={deleteBranchOnMerge}
                              onChange={(e) => setDeleteBranchOnMerge(e.target.checked)}
                              disabled={prMerging}
                              className="accent-emerald-500 cursor-pointer"
                            />
                            <span>删源分支</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleMergePr}
                            disabled={
                              prMerging ||
                              prReviewSubmitting ||
                              activeDetail.summary.is_draft ||
                              activeDetail.summary.mergeable === "CONFLICTING"
                            }
                            title={
                              activeDetail.summary.is_draft
                                ? "Draft PR 无法直接合并"
                                : activeDetail.summary.mergeable === "CONFLICTING"
                                ? "存在合并冲突，无法直接合并"
                                : `使用 ${mergeMethod} 合并 PR #${activeDetail.summary.number}`
                            }
                            className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
                          >
                            {prMerging ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <GitMerge className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {prMerging
                                ? "合并中..."
                                : `Merge PR #${activeDetail.summary.number}`}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* PR Overview Header */}
              <div className="p-3 rounded-lg bg-[#232325] border border-vscode-border/70 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white leading-snug select-text">
                      <span className="font-mono text-emerald-400 mr-1.5">
                        #{activeDetail.summary.number}
                      </span>
                      {activeDetail.summary.title}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-vscode-textMuted">
                      <span className="inline-flex items-center gap-1 text-vscode-textBright">
                        <User className="w-3 h-3 text-sky-400" />
                        {activeDetail.summary.author_login}
                      </span>
                      <span className="font-mono text-sky-300 inline-flex items-center gap-1">
                        <GitBranch className="w-3 h-3" />
                        {activeDetail.summary.head_ref} → {activeDetail.summary.base_ref}
                      </span>
                      <span className="font-mono">
                        <span className="text-emerald-400">+{activeDetail.summary.additions}</span>{" "}
                        <span className="text-rose-400">-{activeDetail.summary.deletions}</span>{" "}
                        ({activeDetail.summary.changed_files} files)
                      </span>
                    </div>
                  </div>

                  {activeDetail.summary.url && (
                    <button
                      type="button"
                      onClick={() => onOpenExternalUrl(activeDetail.summary.url)}
                      className="px-2 py-1 rounded bg-[#2d2d30] hover:bg-[#38383c] border border-vscode-border/70 text-[11px] text-vscode-textBright flex items-center gap-1 flex-shrink-0 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>GitHub</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {activeDetail.summary.is_draft && (
                    <span className="px-1.5 py-0.5 rounded bg-[#2e2e32] border border-vscode-border text-gray-300 text-[10px]">
                      Draft PR
                    </span>
                  )}
                  {isSelfPr && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-950/50 border border-amber-700/50 text-amber-200 text-[10px]">
                      你自己发起的 PR（GitHub 不允许自批 Approve，仅可 Comment）
                    </span>
                  )}
                  {renderCiBadge(activeDetail.summary.ci_status)}
                  {activeDetail.summary.mergeable === "CONFLICTING" && (
                    <span className="px-1.5 py-0.5 rounded bg-red-950/60 border border-red-700/60 text-red-200 text-[10px]">
                      存在合并冲突
                    </span>
                  )}
                </div>
              </div>

              {/* Deterministic Pre-Check Warnings / Blockers */}
              {deterministicRisks.blockers.length > 0 && (
                <div className="p-2.5 rounded-lg bg-red-950/45 border border-red-700/70 text-red-100 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-red-300">
                    <ShieldAlert className="w-4 h-4 flex-shrink-0" />
                    <span>规则安全门禁拦截（高危问题）</span>
                  </div>
                  <ul className="list-disc pl-5 text-[11px] space-y-0.5">
                    {deterministicRisks.blockers.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}

              {deterministicRisks.warnings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-700/50 text-amber-200 space-y-1">
                  {deterministicRisks.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5 text-[11px]">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Collapsible PR Description */}
              {activeDetail.body.trim() && (
                <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                  <div
                    onClick={() => setShowBody((v) => !v)}
                    className="px-3 py-2 bg-[#222224] hover:bg-[#272729] flex items-center justify-between cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[11px] text-vscode-textBright">
                      {showBody ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                      )}
                      <span>PR 描述</span>
                    </div>
                  </div>
                  {showBody && (
                    <div
                      className="p-3 max-h-52 overflow-y-auto text-xs text-vscode-textBright leading-relaxed select-text prose prose-invert prose-sm max-w-none [&_h2]:text-sm [&_h2]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_code]:bg-[#252526] [&_code]:px-1 [&_code]:rounded"
                      dangerouslySetInnerHTML={{ __html: sanitizedPrBodyHtml }}
                    />
                  )}
                </div>
              )}

              {/* Commits & Existing Reviews Compact Toggles */}
              {(activeDetail.commits.length > 0 || activeDetail.reviews.length > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeDetail.commits.length > 0 && (
                    <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                      <div
                        onClick={() => setShowCommits((v) => !v)}
                        className="px-3 py-1.5 bg-[#222224] hover:bg-[#272729] flex items-center justify-between cursor-pointer select-none text-[11px]"
                      >
                        <span className="flex items-center gap-1.5 font-semibold text-vscode-textBright">
                          {showCommits ? (
                            <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                          )}
                          <GitCommit className="w-3.5 h-3.5 text-sky-400" />
                          <span>Commits ({activeDetail.commits.length})</span>
                        </span>
                      </div>
                      {showCommits && (
                        <div className="p-2 max-h-36 overflow-y-auto space-y-1 text-[10.5px]">
                          {activeDetail.commits.map((c) => (
                            <div key={c.oid} className="flex items-center gap-1.5 truncate">
                              <span className="font-mono px-1 rounded bg-[#141414] text-sky-300 flex-shrink-0">
                                {c.short_oid}
                              </span>
                              <span className="truncate text-vscode-textBright" title={c.message_headline}>
                                {c.message_headline}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeDetail.reviews.length > 0 && (
                    <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                      <div
                        onClick={() => setShowReviews((v) => !v)}
                        className="px-3 py-1.5 bg-[#222224] hover:bg-[#272729] flex items-center justify-between cursor-pointer select-none text-[11px]"
                      >
                        <span className="flex items-center gap-1.5 font-semibold text-vscode-textBright">
                          {showReviews ? (
                            <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                          )}
                          <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                          <span>已有评审 ({activeDetail.reviews.length})</span>
                        </span>
                      </div>
                      {showReviews && (
                        <div className="p-2 max-h-36 overflow-y-auto space-y-1.5 text-[10.5px]">
                          {activeDetail.reviews.map((r, idx) => (
                            <div key={idx} className="p-1.5 rounded bg-[#141414] border border-vscode-border/50">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold text-white">{r.author_login}</span>
                                <span
                                  className={`font-mono text-[9.5px] px-1 rounded ${
                                    r.state === "APPROVED"
                                      ? "bg-emerald-950 text-emerald-300"
                                      : r.state === "CHANGES_REQUESTED"
                                      ? "bg-amber-950 text-amber-300"
                                      : "bg-[#252527] text-vscode-textMuted"
                                  }`}
                                >
                                  {r.state}
                                </span>
                              </div>
                              {r.body && (
                                <div className="mt-1 text-vscode-textMuted line-clamp-2">{r.body}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Changed Files & Inline Colorized Diff */}
              <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                <div className="px-3 py-2 bg-[#222224] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-vscode-textBright">
                    <FileCode className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      代码变更审查 ({activeDetail.files.length || diffSections.length} 个文件)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => handleToggleAllDiffs(true)}
                      className="text-sky-400 hover:underline cursor-pointer"
                    >
                      展开全部
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleAllDiffs(false)}
                      className="text-vscode-textMuted hover:text-white cursor-pointer"
                    >
                      折叠全部
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-vscode-border/40">
                  {(activeDetail.files.length > 0
                    ? activeDetail.files
                    : diffSections.map((s) => ({
                        path: s.path,
                        additions: 0,
                        deletions: 0,
                        status: "",
                      }))
                  ).map((file) => {
                    const isOpen = Boolean(expandedFiles[file.path]);
                    const patch = diffMap.get(file.path) || "";
                    return (
                      <div key={file.path}>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedFiles((prev) => ({
                              ...prev,
                              [file.path]: !prev[file.path],
                            }))
                          }
                          className="w-full px-3 py-1.5 bg-[#1b1b1d] hover:bg-[#242427] flex items-center justify-between gap-2 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 min-w-0 font-mono text-[11px] text-vscode-textBright">
                            {isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted flex-shrink-0" />
                            )}
                            <span className="truncate" title={file.path}>
                              {file.path}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 font-mono text-[10px] flex-shrink-0">
                            {file.additions > 0 && (
                              <span className="text-emerald-400">+{file.additions}</span>
                            )}
                            {file.deletions > 0 && (
                              <span className="text-rose-400">-{file.deletions}</span>
                            )}
                          </div>
                        </button>

                        {isOpen && (
                          <div className="bg-[#141414] max-h-64 overflow-auto font-mono text-[10.5px] leading-relaxed select-text border-t border-vscode-border/30">
                            {!patch ? (
                              <div className="px-3 py-2 text-vscode-textMuted italic">
                                （该文件无文本 Diff 内容或因体积上限被截断）
                              </div>
                            ) : (
                              patch.split("\n").map((line, idx) => {
                                let cls = "text-vscode-textMuted/90 px-3";
                                if (line.startsWith("+") && !line.startsWith("+++ ")) {
                                  cls = "bg-emerald-950/40 text-emerald-200 px-3";
                                } else if (line.startsWith("-") && !line.startsWith("--- ")) {
                                  cls = "bg-rose-950/40 text-rose-200 px-3";
                                } else if (line.startsWith("@@")) {
                                  cls = "bg-sky-950/35 text-sky-300 px-3";
                                } else if (
                                  line.startsWith("diff --git") ||
                                  line.startsWith("index ") ||
                                  line.startsWith("--- ") ||
                                  line.startsWith("+++ ")
                                ) {
                                  cls = "text-vscode-textMuted/60 px-3";
                                }
                                return (
                                  <div key={idx} className={`whitespace-pre ${cls}`}>
                                    {line || " "}
                                  </div>
                                );
                              })
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* AI Review & Approve Message Section */}
              <div className="border border-vscode-border/70 rounded-lg p-3 bg-[#1a1a1c] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-purple-300" />
                    <span className="text-[11px] font-semibold text-vscode-textBright">
                      AI 风险门禁与 Approve 评语
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {/* Edit / Preview Toggle */}
                    <div className="flex items-center bg-[#141414] p-0.5 rounded border border-vscode-border/70 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setCommentMode("edit")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          commentMode === "edit"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Pencil className="w-2.5 h-2.5" />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCommentMode("preview")}
                        className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                          commentMode === "preview"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        <Eye className="w-2.5 h-2.5" />
                        <span>预览</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCommitLang(commitLang === "en" ? "zh" : "en")}
                      className="px-1.5 py-1 rounded bg-[#2a2a2a] hover:bg-[#383838] text-[10px] font-mono text-vscode-textBright flex items-center gap-1 cursor-pointer"
                      title="切换 AI 生成语言 (EN / ZH)"
                    >
                      <Languages className="w-3 h-3 text-sky-400" />
                      <span>{commitLang.toUpperCase()}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleAiGenerateReview}
                      disabled={aiGenerating || prDetailLoading || prReviewSubmitting}
                      className="px-2.5 py-1 rounded bg-purple-900/65 hover:bg-purple-800/80 border border-purple-600/60 hover:border-purple-400 text-[11px] font-medium text-purple-100 flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Sparkles
                        className={`w-3.5 h-3.5 text-purple-300 ${
                          aiGenerating ? "animate-spin text-amber-300" : ""
                        }`}
                      />
                      <span>
                        {aiGenerating ? "AI 审查中..." : "AI 审查 & 生成评语"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={onOpenAiConfig}
                      className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
                      title="配置 AI 模型与 API Key"
                    >
                      <Settings className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Optional focus note */}
                <input
                  type="text"
                  value={reviewerNote}
                  onChange={(e) => setReviewerNote(e.target.value)}
                  placeholder="可选：给 AI 的补充关注点（例如：重点检查并发安全、空值处理或提醒补单测）..."
                  className="w-full bg-[#141414] border border-vscode-border/60 focus:border-purple-500 rounded px-2.5 py-1.5 text-[11px] text-vscode-textBright placeholder-vscode-textMuted/60 outline-hidden"
                />

                {/* AI Verdict & Private Summary Card */}
                {aiReview && (
                  <div
                    className={`p-2.5 rounded-lg border space-y-1.5 text-[11px] ${
                      aiReview.verdict === "BLOCK"
                        ? "bg-red-950/45 border-red-700/70 text-red-100"
                        : aiReview.verdict === "WARN"
                        ? "bg-amber-950/35 border-amber-700/60 text-amber-100"
                        : "bg-emerald-950/35 border-emerald-700/60 text-emerald-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold">
                        {aiReview.verdict === "BLOCK" ? (
                          <ShieldAlert className="w-4 h-4 text-red-400" />
                        ) : aiReview.verdict === "WARN" ? (
                          <AlertTriangle className="w-4 h-4 text-amber-400" />
                        ) : (
                          <ShieldCheck className="w-4 h-4 text-emerald-400" />
                        )}
                        <span>
                          {aiReview.verdict === "BLOCK"
                            ? "AI 拦截：检测到严重/致命问题 (BLOCK)"
                            : aiReview.verdict === "WARN"
                            ? "AI 提示：发现轻微注意点 (WARN)"
                            : "AI 审查通过：未发现明显阻断性问题 (PASS)"}
                        </span>
                      </div>
                      <span className="text-[10px] opacity-75">仅本地展示，不会发往 GitHub</span>
                    </div>

                    {aiReview.summary && (
                      <div className="whitespace-pre-line opacity-90 leading-relaxed">
                        {aiReview.summary}
                      </div>
                    )}

                    {aiReview.findings.length > 0 && (
                      <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                        {aiReview.findings.map((f, idx) => (
                          <li key={idx}>{f}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Fatal Error Block Guard + Human Override */}
                {hasBlockingIssues && !isSelfPr && (
                  <div className="p-2.5 rounded-lg bg-red-950/30 border border-red-800/60 text-[11px] text-red-200 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-medium">
                      <Lock className="w-3.5 h-3.5 text-red-400 flex-shrink-0" />
                      <span>
                        {approveLockedByRisk
                          ? "由于存在严重/致命风险，已默认禁止 Approve，建议先提交 Request Changes。"
                          : "已由人工复核解锁，请谨慎确认后再提交 Approve。"}
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-red-100 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={overrideBlock}
                        onChange={(e) => setOverrideBlock(e.target.checked)}
                        className="accent-red-500 cursor-pointer"
                      />
                      <span>我已人工核查 Diff 确认无误（如为模型误判），强制解锁 Approve</span>
                    </label>
                  </div>
                )}

                {/* Editable Review Message */}
                {commentMode === "edit" ? (
                  <textarea
                    value={reviewBody}
                    onChange={(e) => setReviewBody(e.target.value)}
                    rows={4}
                    placeholder={
                      commitLang === "zh"
                        ? "输入 Review / Approve 评语（支持 Markdown，也可点击上方「AI 审查 & 生成评语」；Approve 时留空也可直接通过）..."
                        : "Write your review or approve message (Markdown supported, or click AI Review above)..."
                    }
                    className="w-full bg-[#141414] border border-vscode-border/80 focus:border-emerald-500 rounded p-2.5 text-xs font-mono text-vscode-textBright placeholder-vscode-textMuted/60 outline-hidden resize-y min-h-[92px] max-h-56 leading-relaxed select-text"
                  />
                ) : (
                  <div
                    className="w-full min-h-[92px] max-h-56 overflow-y-auto bg-[#141414] border border-vscode-border/80 rounded p-2.5 text-xs text-vscode-textBright leading-relaxed select-text prose prose-invert prose-sm max-w-none"
                    dangerouslySetInnerHTML={{ __html: sanitizedCommentPreviewHtml }}
                  />
                )}
              </div>
            </div>

            {/* Draft Approve Confirmation Bar */}
            {confirmDraftApprove && (
              <div className="px-4 py-2 bg-amber-950/45 border-t border-amber-700/60 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
                <div className="flex items-center gap-1.5 text-[11px] text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0" />
                  <span>
                    PR #{activeDetail.summary.number} 目前仍为 Draft 草稿状态，确认仍要 Approve 吗？
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDraftApprove(false)}
                    className="px-2.5 py-1 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-[11px] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSubmitReview("approve")}
                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    确认 Approve
                  </button>
                </div>
              </div>
            )}

            {/* Review Action Footer */}
            <div className="px-4 py-2.5 bg-[#252526] border-t border-vscode-border flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
              <div className="text-[11px] text-vscode-textMuted truncate">
                {isSelfPr
                  ? "当前账号为 PR 作者，仅可发表 Comment"
                  : approveLockedByRisk
                  ? "Approve 已锁定（发现严重/致命风险）"
                  : `将以 ${activeAccount || "当前 gh 账号"} 身份提交评审`}
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => handleSubmitReview("comment")}
                  disabled={!canSubmitReview || !reviewBody.trim()}
                  title="仅发表评论，不改变 Approve 状态"
                  className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                  <span>仅评论</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmitReview("request_changes")}
                  disabled={!canSubmitReview || isSelfPr || !reviewBody.trim()}
                  title={
                    isSelfPr
                      ? "不能对自己的 PR 执行 Request Changes"
                      : "退回并请求作者修改（需填写评语）"
                  }
                  className={`px-3 py-1.5 rounded border text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    hasBlockingIssues && !isSelfPr
                      ? "bg-amber-600 hover:bg-amber-500 border-amber-500 text-white font-semibold"
                      : "bg-amber-950/50 hover:bg-amber-900/70 border-amber-700/60 text-amber-200"
                  }`}
                >
                  {prReviewSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  <span>请求修改</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmitReview("approve")}
                  disabled={!canSubmitReview || isSelfPr || approveLockedByRisk}
                  title={
                    isSelfPr
                      ? "GitHub 不允许 Approve 自己的 PR"
                      : approveLockedByRisk
                      ? "检测到严重/致命问题，已阻止 Approve（如需放行请先勾选人工确认）"
                      : `Approve PR #${activeDetail.summary.number}`
                  }
                  className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
                >
                  {prReviewSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : approveLockedByRisk ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {prReviewSubmitting
                      ? "提交中..."
                      : `Approve #${activeDetail.summary.number}`}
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
