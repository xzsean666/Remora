import React, { useEffect, useMemo, useRef, useState } from "react";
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
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  X,
  XCircle,
} from "lucide-react";
import { useGitStore } from "../../../stores/gitStore";
import {
  countReviewDiscussionItems,
  detectDeterministicPrRisks,
  generatePrReview,
  GeneratedPrReview,
  parseUnifiedDiffLines,
  PrReviewProgress,
  splitReviewDiffIntoBatches,
  splitUnifiedDiffByFile,
} from "../../../services/aiPrService";
import {
  formatErrorMessage,
  GitOpenPrSummary,
  GitPrInlineCommentInput,
  GitPrMergeResult,
  GitPrReviewItem,
  GitPrReviewThread,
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

const MARKDOWN_PROSE_CLASSES =
  "select-text text-xs text-vscode-textBright leading-relaxed [&_h1]:text-sm [&_h1]:font-bold [&_h1]:text-white [&_h1]:mt-2 [&_h1]:mb-1 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:text-white [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-xs [&_h3]:font-semibold [&_h3]:text-emerald-200 [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1 [&_li]:my-0.5 [&_code]:bg-[#252526] [&_code]:px-1 [&_code]:py-0.2 [&_code]:rounded [&_code]:text-[11px] [&_code]:text-amber-200 [&_pre]:bg-[#0e0e10] [&_pre]:p-2 [&_pre]:rounded [&_pre]:overflow-x-auto [&_pre]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-vscode-border [&_blockquote]:pl-2.5 [&_blockquote]:text-vscode-textMuted [&_strong]:text-white [&_a]:text-sky-400 [&_a]:underline";

interface PendingInlineComment extends GitPrInlineCommentInput {
  id: string;
  side: "LEFT" | "RIGHT";
}

function renderSafeMarkdownHtml(md: string): string {
  const raw = reviewMarkdown.parse(md || "") as string;
  return DOMPurify.sanitize(raw);
}

interface ReviewThreadCardProps {
  thread: GitPrReviewThread;
  resolving: boolean;
  replying: boolean;
  replyDraft: string;
  onReplyDraftChange: (val: string) => void;
  onToggleResolve: (thread: GitPrReviewThread) => void;
  onSendReply: (thread: GitPrReviewThread, alsoResolve: boolean) => void;
  onOpenExternalUrl: (url: string) => void;
}

const ReviewThreadCard: React.FC<ReviewThreadCardProps> = ({
  thread,
  resolving,
  replying,
  replyDraft,
  onReplyDraftChange,
  onToggleResolve,
  onSendReply,
  onOpenExternalUrl,
}) => {
  const lineLabel = thread.line ?? thread.original_line;
  const sideTag = thread.diff_side === "LEFT" ? "旧行" : "新行";
  const busy = resolving || replying;

  return (
    <div
      className={`my-1.5 mx-2 rounded-lg border text-[11px] font-sans overflow-hidden ${
        thread.is_resolved
          ? "bg-[#161b18] border-emerald-800/50"
          : "bg-[#1e1a16] border-amber-700/60"
      }`}
    >
      {/* Thread Header */}
      <div
        className={`px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b ${
          thread.is_resolved
            ? "bg-emerald-950/30 border-emerald-800/40"
            : "bg-amber-950/35 border-amber-800/40"
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {thread.is_resolved ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-700/60 text-emerald-300 text-[10px] font-medium">
              <CheckCircle2 className="w-2.5 h-2.5" />
              <span>已解决 (Resolved)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/80 border border-amber-600/70 text-amber-200 text-[10px] font-medium">
              <AlertCircle className="w-2.5 h-2.5" />
              <span>待解决 (Unresolved)</span>
            </span>
          )}
          <span className="font-mono text-[10.5px] text-sky-300 truncate">
            {thread.path}
            {lineLabel ? `:${lineLabel}` : ""}
          </span>
          <span className="text-[10px] text-vscode-textMuted">({sideTag})</span>
          {thread.is_outdated && (
            <span className="px-1 py-0.2 rounded bg-[#2a2a2e] text-vscode-textMuted text-[9.5px]">
              Outdated
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onToggleResolve(thread)}
          disabled={busy}
          className={`px-2 py-0.5 rounded text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            thread.is_resolved
              ? "bg-[#262629] hover:bg-[#323236] border border-vscode-border/70 text-vscode-textBright"
              : "bg-emerald-700 hover:bg-emerald-600 text-white"
          }`}
          title={thread.is_resolved ? "重新打开此讨论" : "标记为已解决 (Resolve conversation)"}
        >
          {resolving ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : thread.is_resolved ? (
            <RotateCcw className="w-3 h-3" />
          ) : (
            <Check className="w-3 h-3" />
          )}
          <span>{thread.is_resolved ? "Reopen" : "Resolve"}</span>
        </button>
      </div>

      {/* Thread Comments */}
      <div className="divide-y divide-vscode-border/30">
        {thread.comments.map((cm) => (
          <div key={cm.id} className="px-2.5 py-2 space-y-1">
            <div className="flex items-center justify-between gap-2 text-[10.5px] text-vscode-textMuted">
              <span className="font-semibold text-white inline-flex items-center gap-1">
                <User className="w-2.5 h-2.5 text-sky-400" />
                {cm.author_login}
              </span>
              <div className="flex items-center gap-2">
                {cm.created_at && <span>{formatRelativeTime(cm.created_at)}</span>}
                {cm.url && (
                  <button
                    type="button"
                    onClick={() => onOpenExternalUrl(cm.url)}
                    className="text-sky-400 hover:text-sky-300 cursor-pointer"
                    title="在 GitHub 中查看此评论"
                  >
                    <ExternalLink className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            </div>
            <div
              className={MARKDOWN_PROSE_CLASSES}
              dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHtml(cm.body) }}
            />
          </div>
        ))}
      </div>

      {/* Reply Input */}
      <div className="px-2.5 py-2 bg-[#141416] border-t border-vscode-border/40 flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5">
        <input
          type="text"
          value={replyDraft}
          onChange={(e) => onReplyDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && replyDraft.trim() && !busy) {
              e.preventDefault();
              onSendReply(thread, false);
            }
          }}
          disabled={busy}
          placeholder="回复此讨论（支持 Markdown）..."
          className="flex-1 bg-[#1b1b1e] border border-vscode-border/70 focus:border-sky-500 rounded px-2 py-1 text-[11px] text-white placeholder-vscode-textMuted/60 outline-hidden"
        />
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            type="button"
            onClick={() => onSendReply(thread, false)}
            disabled={busy || !replyDraft.trim()}
            className="px-2 py-1 rounded bg-[#2a2a2e] hover:bg-[#35353a] border border-vscode-border/70 text-[10.5px] text-vscode-textBright inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {replying ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
            <span>回复</span>
          </button>
          {!thread.is_resolved && (
            <button
              type="button"
              onClick={() => onSendReply(thread, true)}
              disabled={busy || !replyDraft.trim()}
              className="px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-600 text-[10.5px] text-white font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              title="发送回复并同时将此讨论标记为已解决"
            >
              <Check className="w-3 h-3" />
              <span>回复并 Resolve</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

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

export interface PrApprovalSummary {
  approvedBy: string[];
  changesRequestedBy: string[];
  hasOtherApproval: boolean;
}

/**
 * Summarizes each non-author reviewer's latest strong review state
 * (`APPROVED` / `CHANGES_REQUESTED` / `DISMISSED`), ignoring follow-up comments.
 */
export function summarizePrApprovals(
  reviews: GitPrReviewItem[],
  authorLogin: string,
  reviewDecision: string
): PrApprovalSummary {
  const normalizedAuthor = (authorLogin || "").trim().toLowerCase();
  const ordered = (reviews || [])
    .map((r, idx) => ({ r, idx, ts: Date.parse(r.submitted_at || "") }))
    .sort((a, b) => {
      const aValid = !Number.isNaN(a.ts);
      const bValid = !Number.isNaN(b.ts);
      if (aValid && bValid && a.ts !== b.ts) return a.ts - b.ts;
      return a.idx - b.idx;
    });

  const latestStrongByLogin = new Map<string, { login: string; state: string }>();
  for (const { r } of ordered) {
    const login = (r.author_login || "").trim();
    if (!login) continue;
    const key = login.toLowerCase();
    if (normalizedAuthor && key === normalizedAuthor) continue;
    const state = (r.state || "").trim().toUpperCase();
    if (state === "APPROVED" || state === "CHANGES_REQUESTED" || state === "DISMISSED") {
      latestStrongByLogin.set(key, { login, state });
    }
  }

  const approvedBy: string[] = [];
  const changesRequestedBy: string[] = [];
  for (const entry of latestStrongByLogin.values()) {
    if (entry.state === "APPROVED") {
      approvedBy.push(entry.login);
    } else if (entry.state === "CHANGES_REQUESTED") {
      changesRequestedBy.push(entry.login);
    }
  }

  const decisionUpper = (reviewDecision || "").trim().toUpperCase();
  const hasOtherApproval = decisionUpper === "APPROVED" || approvedBy.length > 0;

  return {
    approvedBy,
    changesRequestedBy,
    hasOtherApproval,
  };
}

function renderViewerBadge(pr: GitOpenPrSummary, isMine: boolean) {
  if (isMine) {
    return (
      <>
        <span className="px-1.5 py-0.2 rounded bg-[#252528] border border-vscode-border/70 text-vscode-textMuted text-[10px]">
          我的 PR
        </span>
        {pr.review_decision === "APPROVED" && (
          <span className="px-1.5 py-0.2 rounded bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 text-[10px] inline-flex items-center gap-0.5">
            <Check className="w-2.5 h-2.5" />
            <span>已获 Approve</span>
          </span>
        )}
      </>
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
    resolvePrReviewThread,
    replyPrReviewThread,
    mergePr,
  } = useGitStore();

  const [filterMode, setFilterMode] = useState<PrFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Detail UI toggles
  const [showBody, setShowBody] = useState(true);
  const [showCommits, setShowCommits] = useState(false);
  const [showReviews, setShowReviews] = useState(false);
  const [showComments, setShowComments] = useState(true);
  const [showThreadsPanel, setShowThreadsPanel] = useState(true);
  const [threadFilter, setThreadFilter] = useState<"unresolved" | "all">("unresolved");
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const fileSectionRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Inline comment & review thread interaction state
  const [pendingInlineComments, setPendingInlineComments] = useState<PendingInlineComment[]>([]);
  const [activeComposer, setActiveComposer] = useState<{
    path: string;
    line: number;
    side: "LEFT" | "RIGHT";
  } | null>(null);
  const [composerBody, setComposerBody] = useState("");
  const [inlineSending, setInlineSending] = useState(false);
  const [threadReplyDrafts, setThreadReplyDrafts] = useState<Record<string, string>>({});
  const [resolvingThreadIds, setResolvingThreadIds] = useState<Record<string, boolean>>({});
  const [replyingThreadIds, setReplyingThreadIds] = useState<Record<string, boolean>>({});

  // AI review + comment editor state
  const [reviewerNote, setReviewerNote] = useState("");
  const [deepAudit, setDeepAudit] = useState(false);
  const [includeDiscussions, setIncludeDiscussions] = useState(true);
  const [auditProgress, setAuditProgress] = useState<PrReviewProgress | null>(null);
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
    setAuditProgress(null);
    setOverrideBlock(false);
    setReviewBody("");
    setReviewerNote("");
    setCommentMode("edit");
    setLocalError(null);
    setConfirmDraftApprove(false);
    setApprovedPrNumber(null);
    setLastReviewFeedback(null);
    setMergeResult(null);
    setPendingInlineComments([]);
    setActiveComposer(null);
    setComposerBody("");
    setThreadReplyDrafts({});
    setResolvingThreadIds({});
    setReplyingThreadIds({});
  }, [selectedOpenPrNumber]);

  // Expand first 2 diff files plus any file with unresolved review threads when PR detail loads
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
    for (const thread of prDetail.review_threads || []) {
      if (!thread.is_resolved && thread.path) {
        next[thread.path] = true;
      }
    }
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
    setAuditProgress(null);
    setLocalError(null);
    setOverrideBlock(false);
    setConfirmDraftApprove(false);
    try {
      const res = await generatePrReview(prDetail, {
        language: commitLang,
        reviewerNote,
        deepAudit,
        includeDiscussions,
        onProgress: (p) => setAuditProgress(p),
      });
      setAiReview(res);
      setReviewBody(res.message);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "AI 生成 PR 评审失败");
    } finally {
      setAiGenerating(false);
      setAuditProgress(null);
    }
  };

  const activeDetail =
    prDetail && prDetail.summary.number === selectedOpenPrNumber ? prDetail : null;

  const reviewThreads = useMemo(
    () => activeDetail?.review_threads ?? [],
    [activeDetail]
  );
  const unresolvedThreadsCount = useMemo(
    () => reviewThreads.filter((t) => !t.is_resolved).length,
    [reviewThreads]
  );

  const deepAuditBatchSummary = useMemo(
    () => (activeDetail ? splitReviewDiffIntoBatches(activeDetail) : null),
    [activeDetail]
  );

  const discussionCounts = useMemo(
    () => (activeDetail ? countReviewDiscussionItems(activeDetail) : null),
    [activeDetail]
  );

  const prComments = useMemo(
    () => activeDetail?.comments ?? [],
    [activeDetail]
  );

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

  const approvalSummary = useMemo(
    () =>
      activeDetail
        ? summarizePrApprovals(
            activeDetail.reviews || [],
            activeDetail.summary.author_login,
            activeDetail.summary.review_decision
          )
        : { approvedBy: [], changesRequestedBy: [], hasOtherApproval: false },
    [activeDetail]
  );

  const isSelfPrApprovedByOthers = isSelfPr && approvalSummary.hasOtherApproval;
  const canShowMergeControls = isAlreadyApprovedByViewer || isSelfPrApprovedByOthers;

  const canSubmitReview = Boolean(
    serverId &&
      repoPath &&
      activeDetail &&
      !prDetailLoading &&
      !prReviewSubmitting &&
      !prMerging &&
      !inlineSending
  );

  const handleAddPendingInlineComment = () => {
    if (!activeComposer || !composerBody.trim()) return;
    setPendingInlineComments((prev) => [
      ...prev,
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        path: activeComposer.path,
        line: activeComposer.line,
        side: activeComposer.side,
        body: composerBody.trim(),
      },
    ]);
    setActiveComposer(null);
    setComposerBody("");
  };

  const handleSubmitImmediateInlineComment = async () => {
    if (!activeComposer || !composerBody.trim() || !serverId || !repoPath || !activeDetail) return;
    setInlineSending(true);
    setLocalError(null);
    try {
      await submitPrReview({
        serverId,
        repoPath,
        prNumber: activeDetail.summary.number,
        event: "comment",
        body: "",
        comments: [
          {
            path: activeComposer.path,
            line: activeComposer.line,
            side: activeComposer.side,
            body: composerBody.trim(),
          },
        ],
      });
      setActiveComposer(null);
      setComposerBody("");
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "发表行内评论失败");
    } finally {
      setInlineSending(false);
    }
  };

  const handleToggleResolveThread = async (thread: GitPrReviewThread) => {
    if (!serverId || !repoPath || resolvingThreadIds[thread.id]) return;
    setResolvingThreadIds((prev) => ({ ...prev, [thread.id]: true }));
    setLocalError(null);
    try {
      await resolvePrReviewThread({
        serverId,
        repoPath,
        threadId: thread.id,
        resolved: !thread.is_resolved,
      });
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "更新讨论 Resolve 状态失败");
    } finally {
      setResolvingThreadIds((prev) => ({ ...prev, [thread.id]: false }));
    }
  };

  const handleSendThreadReply = async (thread: GitPrReviewThread, alsoResolve: boolean) => {
    if (!serverId || !repoPath || replyingThreadIds[thread.id]) return;
    const draft = (threadReplyDrafts[thread.id] || "").trim();
    if (!draft) return;
    setReplyingThreadIds((prev) => ({ ...prev, [thread.id]: true }));
    setLocalError(null);
    try {
      await replyPrReviewThread({
        serverId,
        repoPath,
        threadId: thread.id,
        body: draft,
      });
      setThreadReplyDrafts((prev) => ({ ...prev, [thread.id]: "" }));
      if (alsoResolve && !thread.is_resolved) {
        await resolvePrReviewThread({
          serverId,
          repoPath,
          threadId: thread.id,
          resolved: true,
        });
      }
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "回复讨论失败");
    } finally {
      setReplyingThreadIds((prev) => ({ ...prev, [thread.id]: false }));
    }
  };

  const handleJumpToThread = (thread: GitPrReviewThread) => {
    setExpandedFiles((prev) => ({ ...prev, [thread.path]: true }));
    setTimeout(() => {
      fileSectionRefs.current[thread.path]?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }, 60);
  };

  const handleSubmitReview = async (event: PrReviewEvent) => {
    if (!canSubmitReview || !serverId || !repoPath || !activeDetail) return;
    if (event === "approve") {
      if (isSelfPr || approveLockedByRisk || isAlreadyApprovedByViewer) return;
      if (activeDetail.summary.is_draft && !confirmDraftApprove) {
        setConfirmDraftApprove(true);
        return;
      }
    }
    const hasInline = pendingInlineComments.length > 0;
    if ((event === "comment" || event === "request_changes") && !reviewBody.trim() && !hasInline) {
      setLocalError(
        event === "request_changes"
          ? "请求修改 (Request Changes) 时请填写具体修改意见或添加行内批注"
          : "仅评论 (Comment) 时请填写评论内容或添加行内批注"
      );
      return;
    }

    setLocalError(null);
    setConfirmDraftApprove(false);
    try {
      const commentsPayload: GitPrInlineCommentInput[] = pendingInlineComments.map(
        ({ path, line, side, body }) => ({ path, line, side, body })
      );
      await submitPrReview({
        serverId,
        repoPath,
        prNumber: activeDetail.summary.number,
        event,
        body: reviewBody.trim(),
        comments: commentsPayload,
      });
      setLastReviewFeedback({
        prNumber: activeDetail.summary.number,
        event,
      });
      if (commentsPayload.length > 0) {
        setPendingInlineComments([]);
      }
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

  const renderMergeControls = (compact: boolean = false) => {
    if (!activeDetail) return null;
    const isMerged = mergeResult?.pr_number === activeDetail.summary.number;
    if (isMerged) {
      return (
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="px-2 py-1 rounded bg-purple-950/70 border border-purple-700/60 text-purple-200 text-[11px] font-medium inline-flex items-center gap-1">
            <GitMerge className="w-3.5 h-3.5 text-purple-300" />
            <span>已合并 #{mergeResult.pr_number}</span>
          </span>
          {mergeResult.pr?.url && (
            <button
              type="button"
              onClick={() => onOpenExternalUrl(mergeResult.pr!.url)}
              className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>查看 PR</span>
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
        {unresolvedThreadsCount > 0 && (
          <span
            className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/60 text-amber-200 text-[10px]"
            title="仍有未 Resolve 的行内讨论"
          >
            {unresolvedThreadsCount} 未解决
          </span>
        )}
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
          className={`${
            compact ? "px-3 py-1.5 text-xs" : "px-3 py-1 text-[11px]"
          } rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs`}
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
    );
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
                canShowMergeControls) && (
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
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                        <div className="text-xs font-semibold">
                          {lastReviewFeedback?.prNumber === activeDetail.summary.number
                            ? lastReviewFeedback.event === "approve"
                              ? `已完成 Approve PR #${activeDetail.summary.number}`
                              : lastReviewFeedback.event === "request_changes"
                              ? `已提交 Request Changes (PR #${activeDetail.summary.number})`
                              : `已发表评审评论 (PR #${activeDetail.summary.number})`
                            : isAlreadyApprovedByViewer
                            ? `你已 Approve PR #${activeDetail.summary.number}`
                            : `PR #${activeDetail.summary.number} 已获 ${
                                approvalSummary.approvedBy.length > 0
                                  ? approvalSummary.approvedBy.join("、")
                                  : "评审"
                              } Approve`}
                        </div>
                        {isSelfPrApprovedByOthers &&
                          approvalSummary.changesRequestedBy.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/60 text-amber-200 text-[10px]">
                              {approvalSummary.changesRequestedBy.join("、")} 仍请求修改
                            </span>
                          )}
                        {isSelfPrApprovedByOthers &&
                          activeDetail.summary.review_decision === "REVIEW_REQUIRED" && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/60 text-amber-200 text-[10px]">
                              仓库可能仍需更多 Approve
                            </span>
                          )}
                      </div>

                      {canShowMergeControls && renderMergeControls(false)}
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
                      className={`p-3 max-h-52 overflow-y-auto ${MARKDOWN_PROSE_CLASSES}`}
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
                        <div className="p-2 max-h-48 overflow-y-auto space-y-1.5 text-[10.5px]">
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
                                <div className="mt-1 text-vscode-textMuted whitespace-pre-wrap break-words select-text">
                                  {r.body}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* PR Conversation Comments */}
              {prComments.length > 0 && (
                <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                  <div
                    onClick={() => setShowComments((v) => !v)}
                    className="px-3 py-2 bg-[#222224] hover:bg-[#272729] flex items-center justify-between gap-2 cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-vscode-textBright">
                      {showComments ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                      )}
                      <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                      <span>PR 讨论评论 ({prComments.length})</span>
                    </div>
                    <span className="text-[10px] text-vscode-textMuted">
                      AI 复核时将自动读取并核验对方解释
                    </span>
                  </div>
                  {showComments && (
                    <div className="p-2 max-h-64 overflow-y-auto space-y-2">
                      {prComments.map((cm, idx) => (
                        <div
                          key={cm.id || `${cm.author_login}_${cm.created_at}_${idx}`}
                          className="p-2.5 rounded bg-[#141414] border border-vscode-border/60 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-vscode-textMuted">
                            <span className="font-semibold text-white inline-flex items-center gap-1">
                              <User className="w-2.5 h-2.5 text-sky-400" />
                              {cm.author_login}
                            </span>
                            <div className="flex items-center gap-2">
                              {cm.created_at && <span>{formatRelativeTime(cm.created_at)}</span>}
                              {cm.url && (
                                <button
                                  type="button"
                                  onClick={() => onOpenExternalUrl(cm.url)}
                                  className="text-sky-400 hover:text-sky-300 cursor-pointer"
                                  title="在 GitHub 中查看此评论"
                                >
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          <div
                            className={MARKDOWN_PROSE_CLASSES}
                            dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHtml(cm.body) }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Review Threads Summary & Resolve Panel */}
              {reviewThreads.length > 0 && (
                <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                  <div className="px-3 py-2 bg-[#222224] flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowThreadsPanel((v) => !v)}
                      className="flex items-center gap-1.5 text-[11px] font-semibold text-vscode-textBright cursor-pointer"
                    >
                      {showThreadsPanel ? (
                        <ChevronDown className="w-3.5 h-3.5 text-vscode-textMuted" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted" />
                      )}
                      <MessageSquare className="w-3.5 h-3.5 text-amber-400" />
                      <span>
                        行内审查讨论 (
                        {unresolvedThreadsCount > 0
                          ? `${unresolvedThreadsCount} 未解决 / 共 ${reviewThreads.length}`
                          : `全部 ${reviewThreads.length} 条已解决`}
                        )
                      </span>
                    </button>

                    <div className="flex items-center gap-1 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setThreadFilter("unresolved")}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          threadFilter === "unresolved"
                            ? "bg-amber-950/80 border border-amber-700/70 text-amber-200 font-medium"
                            : "bg-[#2a2a2d] text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        未解决 ({unresolvedThreadsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setThreadFilter("all")}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          threadFilter === "all"
                            ? "bg-vscode-activityBarActive text-white font-medium"
                            : "bg-[#2a2a2d] text-vscode-textMuted hover:text-white"
                        }`}
                      >
                        全部 ({reviewThreads.length})
                      </button>
                    </div>
                  </div>

                  {showThreadsPanel && (
                    <div className="p-2 max-h-60 overflow-y-auto space-y-1.5">
                      {reviewThreads
                        .filter((t) => threadFilter === "all" || !t.is_resolved)
                        .map((t) => {
                          const firstComment = t.comments[0];
                          const lineNum = t.line ?? t.original_line;
                          return (
                            <div
                              key={t.id}
                              className={`p-2 rounded border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                                t.is_resolved
                                  ? "bg-[#141916] border-emerald-900/50 text-vscode-textMuted"
                                  : "bg-[#1c1814] border-amber-800/50 text-vscode-textBright"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleJumpToThread(t)}
                                className="min-w-0 flex-1 text-left cursor-pointer space-y-0.5"
                                title="点击定位到对应文件"
                              >
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    className={`px-1.5 py-0.2 rounded text-[9.5px] font-medium ${
                                      t.is_resolved
                                        ? "bg-emerald-950/70 text-emerald-300"
                                        : "bg-amber-950/80 text-amber-200"
                                    }`}
                                  >
                                    {t.is_resolved ? "已解决" : "未解决"}
                                  </span>
                                  <span className="font-mono text-[10.5px] text-sky-300 truncate">
                                    {t.path}
                                    {lineNum ? `:${lineNum}` : ""}
                                  </span>
                                  {t.comments.length > 1 && (
                                    <span className="text-[10px] text-vscode-textMuted">
                                      ({t.comments.length} 条回复)
                                    </span>
                                  )}
                                </div>
                                {firstComment && (
                                  <div className="text-[10.5px] text-vscode-textMuted truncate">
                                    <span className="text-white/80 font-medium mr-1">
                                      {firstComment.author_login}:
                                    </span>
                                    {firstComment.body.replace(/\s+/g, " ")}
                                  </div>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleToggleResolveThread(t)}
                                disabled={Boolean(resolvingThreadIds[t.id])}
                                className={`px-2 py-1 rounded text-[10.5px] font-medium inline-flex items-center gap-1 flex-shrink-0 cursor-pointer disabled:opacity-45 ${
                                  t.is_resolved
                                    ? "bg-[#262629] hover:bg-[#323236] border border-vscode-border/70 text-vscode-textBright"
                                    : "bg-emerald-700 hover:bg-emerald-600 text-white"
                                }`}
                              >
                                {resolvingThreadIds[t.id] ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : t.is_resolved ? (
                                  <RotateCcw className="w-3 h-3" />
                                ) : (
                                  <Check className="w-3 h-3" />
                                )}
                                <span>{t.is_resolved ? "Reopen" : "Resolve"}</span>
                              </button>
                            </div>
                          );
                        })}
                      {threadFilter === "unresolved" && unresolvedThreadsCount === 0 && (
                        <div className="py-3 text-center text-[11px] text-emerald-300/80">
                          当前没有未解决的行内讨论，点击「全部」可查看历史已解决讨论。
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Changed Files & Interactive Inline Diff + Threads */}
              <div className="border border-vscode-border/70 rounded-lg overflow-hidden bg-[#181819]">
                <div className="px-3 py-2 bg-[#222224] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-vscode-textBright">
                    <FileCode className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      代码变更审查 ({activeDetail.files.length || diffSections.length} 个文件)
                    </span>
                    <span className="text-[10px] font-normal text-vscode-textMuted hidden sm:inline">
                      （悬停代码行点击 + 可在具体位置发表或暂存行内评论）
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
                    const parsedLines = isOpen && patch ? parseUnifiedDiffLines(patch) : [];
                    const fileThreads = reviewThreads.filter((t) => t.path === file.path);
                    const fileUnresolvedCount = fileThreads.filter((t) => !t.is_resolved).length;
                    const filePending = pendingInlineComments.filter((c) => c.path === file.path);

                    // Track which threads matched a visible diff line so unmatched/outdated ones still show
                    const matchedThreadIds = new Set<string>();
                    const threadsByLineIdx = new Map<number, GitPrReviewThread[]>();
                    const pendingByLineIdx = new Map<number, PendingInlineComment[]>();
                    let composerLineIdx: number | null = null;

                    if (isOpen && parsedLines.length > 0) {
                      parsedLines.forEach((dl, idx) => {
                        if (dl.targetLine === null || dl.side === null) return;
                        if (
                          activeComposer &&
                          activeComposer.path === file.path &&
                          activeComposer.line === dl.targetLine &&
                          activeComposer.side === dl.side &&
                          composerLineIdx === null
                        ) {
                          composerLineIdx = idx;
                        }
                        const matchingPending = filePending.filter((p) =>
                          p.side === "LEFT"
                            ? dl.oldNum === p.line
                            : dl.newNum === p.line && dl.side === "RIGHT"
                        );
                        if (matchingPending.length > 0) {
                          pendingByLineIdx.set(idx, matchingPending);
                        }
                        const matchingThreads = fileThreads.filter((t) => {
                          if (matchedThreadIds.has(t.id)) return false;
                          const target = t.line ?? t.original_line;
                          if (!target) return false;
                          if (t.diff_side === "LEFT") {
                            return dl.oldNum === target;
                          }
                          return dl.newNum === target && dl.side === "RIGHT";
                        });
                        if (matchingThreads.length > 0) {
                          matchingThreads.forEach((t) => matchedThreadIds.add(t.id));
                          threadsByLineIdx.set(idx, matchingThreads);
                        }
                      });
                    }

                    const unmatchedFileThreads = fileThreads.filter(
                      (t) => !matchedThreadIds.has(t.id)
                    );

                    return (
                      <div
                        key={file.path}
                        ref={(el) => {
                          fileSectionRefs.current[file.path] = el;
                        }}
                      >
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
                            {fileUnresolvedCount > 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-amber-950/80 border border-amber-700/60 text-amber-200 font-sans text-[9.5px] flex-shrink-0">
                                {fileUnresolvedCount} 未解决
                              </span>
                            )}
                            {fileThreads.length > 0 && fileUnresolvedCount === 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-950/70 border border-emerald-800/50 text-emerald-300 font-sans text-[9.5px] flex-shrink-0">
                                {fileThreads.length} 已解决
                              </span>
                            )}
                            {filePending.length > 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-sky-950/80 border border-sky-700/60 text-sky-300 font-sans text-[9.5px] flex-shrink-0">
                                {filePending.length} 待提交批注
                              </span>
                            )}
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
                          <div className="bg-[#141414] max-h-96 overflow-auto font-mono text-[10.5px] leading-relaxed select-text border-t border-vscode-border/30">
                            {!patch ? (
                              <div className="px-3 py-2 text-vscode-textMuted italic font-sans">
                                （该文件无文本 Diff 内容或因体积上限被截断）
                              </div>
                            ) : (
                              parsedLines.map((dl, idx) => {
                                let rowCls = "text-vscode-textMuted/90";
                                if (dl.kind === "add") {
                                  rowCls = "bg-emerald-950/40 text-emerald-200";
                                } else if (dl.kind === "del") {
                                  rowCls = "bg-rose-950/40 text-rose-200";
                                } else if (dl.kind === "hunk") {
                                  rowCls = "bg-sky-950/35 text-sky-300";
                                } else if (dl.kind === "header") {
                                  rowCls = "text-vscode-textMuted/60";
                                }
                                const canCommentLine =
                                  dl.targetLine !== null && dl.side !== null;
                                const lineThreads = threadsByLineIdx.get(idx) || [];
                                const linePending = pendingByLineIdx.get(idx) || [];
                                const showComposerHere = composerLineIdx === idx;

                                return (
                                  <React.Fragment key={idx}>
                                    <div className={`group flex items-stretch ${rowCls}`}>
                                      {/* Line numbers & hover + button */}
                                      <div className="w-[74px] flex-shrink-0 select-none flex items-center justify-end gap-1 px-1.5 border-r border-vscode-border/25 text-[9.5px] text-vscode-textMuted/60 bg-[#111113]/60">
                                        {canCommentLine && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (dl.targetLine && dl.side) {
                                                setActiveComposer({
                                                  path: file.path,
                                                  line: dl.targetLine,
                                                  side: dl.side,
                                                });
                                                setComposerBody("");
                                              }
                                            }}
                                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 w-4 h-4 rounded bg-sky-600 hover:bg-sky-500 text-white flex items-center justify-center cursor-pointer transition-opacity mr-auto"
                                            title={`在第 ${dl.targetLine} 行添加行内评论`}
                                          >
                                            <MessageSquarePlus className="w-2.5 h-2.5" />
                                          </button>
                                        )}
                                        <span className="w-6 text-right">
                                          {dl.oldNum ?? ""}
                                        </span>
                                        <span className="w-6 text-right">
                                          {dl.newNum ?? ""}
                                        </span>
                                      </div>

                                      <div className="flex-1 whitespace-pre px-2.5 py-0.2">
                                        {dl.rawLine || " "}
                                      </div>
                                    </div>

                                    {/* Existing GitHub Review Threads at this line */}
                                    {lineThreads.map((t) => (
                                      <ReviewThreadCard
                                        key={t.id}
                                        thread={t}
                                        resolving={Boolean(resolvingThreadIds[t.id])}
                                        replying={Boolean(replyingThreadIds[t.id])}
                                        replyDraft={threadReplyDrafts[t.id] || ""}
                                        onReplyDraftChange={(val) =>
                                          setThreadReplyDrafts((prev) => ({
                                            ...prev,
                                            [t.id]: val,
                                          }))
                                        }
                                        onToggleResolve={handleToggleResolveThread}
                                        onSendReply={handleSendThreadReply}
                                        onOpenExternalUrl={onOpenExternalUrl}
                                      />
                                    ))}

                                    {/* Pending inline comments queued for next review submission */}
                                    {linePending.map((pc) => (
                                      <div
                                        key={pc.id}
                                        className="my-1 mx-2 p-2 rounded-lg bg-sky-950/35 border border-sky-700/60 text-[11px] font-sans space-y-1"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="text-sky-300 font-medium text-[10.5px]">
                                            待提交行内批注 · {pc.path}:{pc.line} (
                                            {pc.side === "LEFT" ? "旧行" : "新行"})
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setPendingInlineComments((prev) =>
                                                prev.filter((item) => item.id !== pc.id)
                                              )
                                            }
                                            className="text-vscode-textMuted hover:text-rose-300 cursor-pointer"
                                            title="移除该待提交批注"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        </div>
                                        <div className="text-vscode-textBright whitespace-pre-wrap">
                                          {pc.body}
                                        </div>
                                      </div>
                                    ))}

                                    {/* Inline Comment Composer */}
                                    {showComposerHere && activeComposer && (
                                      <div className="my-1.5 mx-2 p-2.5 rounded-lg bg-[#1c1d22] border border-sky-600/70 font-sans space-y-2">
                                        <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                          <span className="text-sky-300 font-semibold">
                                            在 {activeComposer.path}:{activeComposer.line} (
                                            {activeComposer.side === "LEFT" ? "旧行" : "新行"}) 添加行内评论
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setActiveComposer(null);
                                              setComposerBody("");
                                            }}
                                            className="text-vscode-textMuted hover:text-white cursor-pointer"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                        <textarea
                                          value={composerBody}
                                          onChange={(e) => setComposerBody(e.target.value)}
                                          rows={3}
                                          autoFocus
                                          placeholder="输入具体位置的问题说明或修改建议（支持 Markdown）..."
                                          className="w-full bg-[#121215] border border-vscode-border/80 focus:border-sky-500 rounded p-2 text-[11px] text-white placeholder-vscode-textMuted/60 outline-hidden resize-y"
                                        />
                                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                                          <button
                                            type="button"
                                            onClick={handleAddPendingInlineComment}
                                            disabled={!composerBody.trim() || inlineSending}
                                            className="px-2.5 py-1 rounded bg-[#2b2b30] hover:bg-[#37373e] border border-vscode-border/70 text-[10.5px] text-vscode-textBright cursor-pointer disabled:opacity-40"
                                            title="加入待提交批注列表，随下方「仅评论 / 请求修改 / Approve」一并提交"
                                          >
                                            加入待提交批注
                                          </button>
                                          <button
                                            type="button"
                                            onClick={handleSubmitImmediateInlineComment}
                                            disabled={
                                              !composerBody.trim() ||
                                              inlineSending ||
                                              prReviewSubmitting
                                            }
                                            className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-[10.5px] text-white font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                                            title="立即作为单条行内评论发往 GitHub（可被 Reply / Resolve）"
                                          >
                                            {inlineSending ? (
                                              <Loader2 className="w-3 h-3 animate-spin" />
                                            ) : (
                                              <Send className="w-3 h-3" />
                                            )}
                                            <span>立即行内评论</span>
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </React.Fragment>
                                );
                              })
                            )}

                            {/* Unmatched / Outdated threads for this file */}
                            {unmatchedFileThreads.length > 0 && (
                              <div className="border-t border-vscode-border/40 py-1.5 bg-[#121214]">
                                <div className="px-3 py-1 text-[10px] font-sans text-vscode-textMuted">
                                  该文件的其他 / 过期行内讨论 ({unmatchedFileThreads.length})
                                </div>
                                {unmatchedFileThreads.map((t) => (
                                  <ReviewThreadCard
                                    key={t.id}
                                    thread={t}
                                    resolving={Boolean(resolvingThreadIds[t.id])}
                                    replying={Boolean(replyingThreadIds[t.id])}
                                    replyDraft={threadReplyDrafts[t.id] || ""}
                                    onReplyDraftChange={(val) =>
                                      setThreadReplyDrafts((prev) => ({
                                        ...prev,
                                        [t.id]: val,
                                      }))
                                    }
                                    onToggleResolve={handleToggleResolveThread}
                                    onSendReply={handleSendThreadReply}
                                    onOpenExternalUrl={onOpenExternalUrl}
                                  />
                                ))}
                              </div>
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

                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Include Prior Reviews / Threads / Comments Context Toggle */}
                    {discussionCounts && discussionCounts.total > 0 && (
                      <label
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] cursor-pointer select-none ${
                          includeDiscussions
                            ? "bg-sky-950/60 border-sky-600/70 text-sky-200"
                            : "bg-[#141414] border-vscode-border/70 text-vscode-textMuted hover:text-white"
                        }`}
                        title={`将把已有 ${discussionCounts.reviews} 条评审、${discussionCounts.threads} 个行内讨论（${discussionCounts.threadComments} 条回复）与 ${discussionCounts.comments} 条 PR 评论传给 AI，结合 Diff 核验对方解释并判断是否继续 BLOCK 或改为 Approve`}
                      >
                        <input
                          type="checkbox"
                          checked={includeDiscussions}
                          onChange={(e) => setIncludeDiscussions(e.target.checked)}
                          disabled={aiGenerating}
                          className="accent-sky-500 cursor-pointer"
                        />
                        <span>参考评论复核</span>
                        <span className="text-[9.5px] text-sky-300/90">
                          ({discussionCounts.total})
                        </span>
                      </label>
                    )}

                    {/* Deep / Chunked Multi-Pass Audit Toggle */}
                    <label
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] cursor-pointer select-none ${
                        deepAudit
                          ? "bg-purple-950/60 border-purple-500/70 text-purple-200"
                          : "bg-[#141414] border-vscode-border/70 text-vscode-textMuted hover:text-white"
                      }`}
                      title="当文件或改动较多时，自动拆分文件分批多次 AI 审查再汇总，避免上下文过长或模型注意力下降"
                    >
                      <input
                        type="checkbox"
                        checked={deepAudit}
                        onChange={(e) => setDeepAudit(e.target.checked)}
                        disabled={aiGenerating}
                        className="accent-purple-500 cursor-pointer"
                      />
                      <span>加强审计</span>
                      {deepAuditBatchSummary && deepAuditBatchSummary.batches.length > 1 && (
                        <span className="text-[9.5px] text-purple-300/90">
                          ({deepAuditBatchSummary.batches.length}批)
                        </span>
                      )}
                    </label>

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
                        {aiGenerating
                          ? auditProgress?.stage === "synthesizing"
                            ? "正在汇总审计结果..."
                            : auditProgress?.stage === "batch"
                            ? `加强审计 (${auditProgress.current}/${auditProgress.total} 批)...`
                            : "AI 审查中..."
                          : "AI 审查 & 生成评语"}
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

                {/* Pending Inline Comments Summary */}
                {pendingInlineComments.length > 0 && (
                  <div className="p-2 rounded-lg bg-sky-950/30 border border-sky-700/50 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2 text-sky-200 font-medium">
                      <span>
                        已暂存 {pendingInlineComments.length} 条行内批注（将随本次 Review 提交）
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingInlineComments([])}
                        className="text-[10px] text-vscode-textMuted hover:text-rose-300 cursor-pointer"
                      >
                        清空批注
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {pendingInlineComments.map((pc) => (
                        <span
                          key={pc.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#14161a] border border-sky-800/60 text-[10.5px] text-sky-100 max-w-full"
                          title={pc.body}
                        >
                          <span className="font-mono text-sky-300 flex-shrink-0">
                            {pc.path}:{pc.line}
                          </span>
                          <span className="truncate max-w-[160px] text-vscode-textMuted">
                            {pc.body}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingInlineComments((prev) =>
                                prev.filter((item) => item.id !== pc.id)
                              )
                            }
                            className="text-vscode-textMuted hover:text-rose-300 cursor-pointer flex-shrink-0"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Editable Review Message */}
                {commentMode === "edit" ? (
                  <textarea
                    value={reviewBody}
                    onChange={(e) => setReviewBody(e.target.value)}
                    rows={6}
                    placeholder={
                      commitLang === "zh"
                        ? "输入结构化 Review / Approve 评语（支持 Markdown 标题与分条列表，也可点击上方「AI 审查 & 生成评语」；Approve 时留空也可直接通过）..."
                        : "Write your structured review message (Markdown headings & bullet lists supported, or click AI Review above)..."
                    }
                    className="w-full bg-[#141414] border border-vscode-border/80 focus:border-emerald-500 rounded p-2.5 text-xs font-mono text-vscode-textBright placeholder-vscode-textMuted/60 outline-hidden resize-y min-h-[130px] max-h-80 leading-relaxed select-text"
                  />
                ) : (
                  <div
                    className={`w-full min-h-[130px] max-h-80 overflow-y-auto bg-[#141414] border border-vscode-border/80 rounded p-3 ${MARKDOWN_PROSE_CLASSES}`}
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
                  ? isSelfPrApprovedByOthers
                    ? `PR #${activeDetail.summary.number} 已获 ${
                        approvalSummary.approvedBy.length > 0
                          ? approvalSummary.approvedBy.join("、")
                          : "评审"
                      } Approve，可直接合并`
                    : "当前账号为 PR 作者，仅可发表 Comment"
                  : isAlreadyApprovedByViewer
                  ? `你已 Approve PR #${activeDetail.summary.number}`
                  : approveLockedByRisk
                  ? "Approve 已锁定（发现严重/致命风险）"
                  : `将以 ${activeAccount || "当前 gh 账号"} 身份提交评审`}
              </div>

              <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => handleSubmitReview("comment")}
                  disabled={
                    !canSubmitReview ||
                    (!reviewBody.trim() && pendingInlineComments.length === 0)
                  }
                  title="仅发表评论，不改变 Approve 状态"
                  className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    仅评论
                    {pendingInlineComments.length > 0
                      ? ` (+${pendingInlineComments.length})`
                      : ""}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmitReview("request_changes")}
                  disabled={
                    !canSubmitReview ||
                    isSelfPr ||
                    (!reviewBody.trim() && pendingInlineComments.length === 0)
                  }
                  title={
                    isSelfPr
                      ? "不能对自己的 PR 执行 Request Changes"
                      : "退回并请求作者修改（需填写评语或行内批注）"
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
                  <span>
                    请求修改
                    {pendingInlineComments.length > 0
                      ? ` (+${pendingInlineComments.length})`
                      : ""}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmitReview("approve")}
                  disabled={
                    !canSubmitReview ||
                    isSelfPr ||
                    approveLockedByRisk ||
                    isAlreadyApprovedByViewer
                  }
                  title={
                    isAlreadyApprovedByViewer
                      ? `你已 Approve 过 PR #${activeDetail.summary.number}`
                      : isSelfPr
                      ? "GitHub 不允许 Approve 自己的 PR"
                      : approveLockedByRisk
                      ? "检测到严重/致命问题，已阻止 Approve（如需放行请先勾选人工确认）"
                      : `Approve PR #${activeDetail.summary.number}`
                  }
                  className={`px-4 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 shadow-2xs ${
                    isAlreadyApprovedByViewer
                      ? "bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 cursor-not-allowed opacity-75"
                      : "bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  }`}
                >
                  {prReviewSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isAlreadyApprovedByViewer ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : approveLockedByRisk ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {prReviewSubmitting
                      ? "提交中..."
                      : isAlreadyApprovedByViewer
                      ? `已 Approve`
                      : `Approve #${activeDetail.summary.number}`}
                  </span>
                </button>

                {/* Bottom Merge Controls when viewer approved, author's PR is approved by others, or merged */}
                {(canShowMergeControls ||
                  mergeResult?.pr_number === activeDetail.summary.number) && (
                  <div className="pl-2 ml-0.5 border-l border-vscode-border/70">
                    {renderMergeControls(true)}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
