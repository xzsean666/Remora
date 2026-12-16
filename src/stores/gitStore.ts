import { create } from "zustand";
import {
  safeInvoke,
  formatErrorMessage,
  GhAuthStatus,
  getGhAuthStatus,
  switchGhAccount as apiSwitchGhAccount,
  gitCommit,
  gitPush,
  gitPull,
  gitSync,
  gitFetch,
  gitSyncMergeBranch,
  GitSyncMergeResult,
  gitShowCommit,
  gitGetSummaryDiff,
  gitStage,
  gitUnstage,
  gitDiscard,
  GitPrPreviewResult,
  GitPrActionResult,
  gitGetPrPreview,
  ghCreateOrUpdatePr,
  ghClosePr,
  GitOpenPrSummary,
  GitOpenPrListResult,
  GitPrDetailResult,
  GitPrInlineCommentInput,
  GitPrResolveThreadResult,
  GitPrReplyThreadResult,
  PrReviewEvent,
  GitPrReviewSubmitResult,
  PrMergeMethod,
  GitPrMergeResult,
  ghListOpenPrs,
  ghGetPrDetail,
  ghSubmitPrReview,
  ghResolvePrReviewThread,
  ghReplyPrReviewThread,
  ghMergePr,
  GitWorkflowsOverviewResult,
  GitWorkflowRunInfo,
  GitTriggerWorkflowResult,
  ghGetWorkflowsOverview,
  ghTriggerWorkflow,
  ghListWorkflowRuns,
} from "../utils/tauriBridge";
import { useFileTreeStore } from "./fileTreeStore";
import { useConnectionStore } from "./connectionStore";
import { useEditorStore } from "./editorStore";
import {
  generateCommitMessage,
  getSavedCommitLang,
  saveCommitLang,
} from "../services/aiCommitService";

export interface GitFileChange {
  path: string;
  status: "M" | "A" | "D" | "U" | "R" | string;
  staged: boolean;
  unstaged?: boolean;
  raw_status: string;
}

export interface GitCommitInfo {
  hash: string;
  short_hash: string;
  subject: string;
  author: string;
  date_relative: string;
}

export interface GitStatusResult {
  is_repo: boolean;
  current_branch: string | null;
  branches: string[];
  remote_branches?: string[];
  changes: GitFileChange[];
  ignored: string[];
  upstream: string | null;
  ahead: number;
  behind: number;
  outgoing_commits: GitCommitInfo[];
  incoming_commits: GitCommitInfo[];
  recent_commits: GitCommitInfo[];
  error?: string | null;
}

export type GitOperationType = "commit" | "push" | "pull" | "sync" | "fetch" | "ai" | null;

interface GitState {
  isRepo: boolean;
  activeRepoKey: string | null;
  currentBranch: string | null;
  branches: string[];
  remoteBranches: string[];
  changes: GitFileChange[];
  ignored: string[];
  changeMap: Record<string, GitFileChange>;
  dirtyDirMap: Record<string, GitFileChange>;
  ignoredMap: Record<string, true>;
  upstream: string | null;
  ahead: number;
  behind: number;
  outgoingCommits: GitCommitInfo[];
  incomingCommits: GitCommitInfo[];
  recentCommits: GitCommitInfo[];
  isFetching: boolean;
  loading: boolean;
  error: string | null;
  selectedDiffFile: string | null;
  diffContent: string | null;
  diffLoading: boolean;

  // Selected Commit inspection
  selectedCommit: GitCommitInfo | null;
  commitDetail: string | null;
  commitDetailLoading: boolean;

  // GitHub Auth status & accounts
  ghAuth: GhAuthStatus | null;
  ghLoading: boolean;

  // Commit & AI generation
  commitMessage: string;
  commitLang: "en" | "zh";
  isOperating: boolean;
  operatingAction: GitOperationType;
  aiGenerating: boolean;

  // Pull Request workflow
  prPreview: GitPrPreviewResult | null;
  prPreviewLoading: boolean;
  prPreviewError: string | null;
  prSubmitting: boolean;
  prClosing: boolean;

  // Open PRs Review & Merge workflow
  openPrs: GitOpenPrSummary[];
  openPrsLoading: boolean;
  openPrsError: string | null;
  openPrsMeta: {
    isGithubRepo: boolean;
    ghInstalled: boolean;
    ghActiveAccount: string | null;
  } | null;
  selectedOpenPrNumber: number | null;
  prDetail: GitPrDetailResult | null;
  prDetailLoading: boolean;
  prDetailError: string | null;
  prReviewSubmitting: boolean;
  prMerging: boolean;

  // GitHub Actions workflows
  workflowsOverview: GitWorkflowsOverviewResult | null;
  workflowsLoading: boolean;
  workflowsError: string | null;
  workflowTriggering: boolean;
  runsRefreshing: boolean;

  // Sync & Merge specified branch
  isSyncMerging: boolean;
  lastSyncMergeResult: GitSyncMergeResult | null;
  syncMergeError: string | null;

  setCommitMessage: (msg: string) => void;
  setCommitLang: (lang: "en" | "zh") => void;
  resetStatus: () => void;

  fetchStatus: (serverId?: string, repoPath?: string) => Promise<void>;
  fetchRemote: (serverId?: string, repoPath?: string) => Promise<void>;
  fetchGhAuth: (serverId?: string) => Promise<void>;
  switchGhAccount: (serverId: string, username: string) => Promise<void>;
  switchBranch: (
    serverId: string,
    repoPath: string,
    branch: string,
    createNew?: boolean,
    isRemote?: boolean
  ) => Promise<void>;
  fetchDiff: (serverId: string, repoPath: string, filePath: string) => Promise<void>;
  clearDiff: () => void;
  fetchCommitDetail: (serverId: string, repoPath: string, commit: GitCommitInfo) => Promise<void>;
  clearCommitDetail: () => void;

  // Git operations
  stageChanges: (serverId: string, repoPath: string, filePath?: string) => Promise<void>;
  unstageChanges: (serverId: string, repoPath: string, filePath?: string) => Promise<void>;
  discardChange: (serverId: string, repoPath: string, filePath: string, isUntracked?: boolean) => Promise<void>;
  commitChanges: (serverId: string, repoPath: string, stageAll?: boolean) => Promise<void>;
  pushChanges: (serverId: string, repoPath: string) => Promise<void>;
  pullChanges: (serverId: string, repoPath: string) => Promise<void>;
  syncChanges: (serverId: string, repoPath: string) => Promise<void>;
  generateAiCommit: (serverId: string, repoPath: string) => Promise<void>;

  // PR actions
  fetchPrPreview: (
    serverId: string,
    repoPath: string,
    baseBranch?: string,
    doFetch?: boolean,
    strictBase?: boolean
  ) => Promise<GitPrPreviewResult | null>;
  submitPr: (params: {
    serverId: string;
    repoPath: string;
    baseBranch: string;
    title: string;
    body: string;
    draft?: boolean;
    autoPush?: boolean;
    existingPrNumber?: number | null;
  }) => Promise<GitPrActionResult>;
  closePr: (params: {
    serverId: string;
    repoPath: string;
    prNumber: number;
    baseBranch?: string;
  }) => Promise<GitPrActionResult>;
  clearPrPreview: () => void;

  // Open PRs Review & Merge actions
  fetchOpenPrs: (
    serverId: string,
    repoPath: string,
    limit?: number
  ) => Promise<GitOpenPrListResult | null>;
  fetchPrDetail: (
    serverId: string,
    repoPath: string,
    prNumber: number
  ) => Promise<GitPrDetailResult | null>;
  submitPrReview: (params: {
    serverId: string;
    repoPath: string;
    prNumber: number;
    event: PrReviewEvent;
    body: string;
    comments?: GitPrInlineCommentInput[];
  }) => Promise<GitPrReviewSubmitResult>;
  resolvePrReviewThread: (params: {
    serverId: string;
    repoPath: string;
    threadId: string;
    resolved: boolean;
  }) => Promise<GitPrResolveThreadResult>;
  replyPrReviewThread: (params: {
    serverId: string;
    repoPath: string;
    threadId: string;
    body: string;
  }) => Promise<GitPrReplyThreadResult>;
  mergePr: (params: {
    serverId: string;
    repoPath: string;
    prNumber: number;
    method?: PrMergeMethod;
    deleteBranch?: boolean;
  }) => Promise<GitPrMergeResult>;
  clearOpenPrReviewState: () => void;

  // GitHub Actions
  fetchWorkflowsOverview: (
    serverId: string,
    repoPath: string,
    targetRef?: string,
    doFetch?: boolean
  ) => Promise<GitWorkflowsOverviewResult | null>;
  triggerWorkflow: (params: {
    serverId: string;
    repoPath: string;
    workflowId: number;
    workflowPath: string;
    refBranch: string;
    inputsJson: string;
    autoPush?: boolean;
  }) => Promise<GitTriggerWorkflowResult>;
  refreshWorkflowRuns: (
    serverId: string,
    repoPath: string,
    workflowId?: number | null,
    workflowPath?: string | null,
    refBranch?: string | null
  ) => Promise<GitWorkflowRunInfo[]>;
  clearWorkflowsOverview: () => void;

  // Sync & Merge actions
  syncMergeBranch: (
    serverId: string,
    repoPath: string,
    targetBranch: string
  ) => Promise<GitSyncMergeResult>;
  clearSyncMergeResult: () => void;
}

function areGitChangesEqual(a: GitFileChange[], b: GitFileChange[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].path !== b[i].path ||
      a[i].status !== b[i].status ||
      a[i].staged !== b[i].staged ||
      a[i].unstaged !== b[i].unstaged ||
      a[i].raw_status !== b[i].raw_status
    ) {
      return false;
    }
  }
  return true;
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const PR_TARGET_BASE_STORAGE_KEY = "remora_pr_target_base_v1";
const MERGE_TARGET_BRANCH_STORAGE_KEY = "remora_merge_target_branch_v1";
const MAX_BRANCH_MEMORY_HISTORY = 100;

interface BranchMemoryEntry {
  base: string;
  updatedAt: number;
}

function buildBranchMemoryKey(serverId: string, repoPath: string, currentBranch: string): string {
  return `${serverId}::${repoPath}::${currentBranch}`;
}

function getSavedBranchMemory(
  storageKey: string,
  serverId: string,
  repoPath: string,
  currentBranch: string
): string | null {
  if (!serverId || !repoPath || !currentBranch || typeof localStorage === "undefined") {
    return null;
  }
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, BranchMemoryEntry | string>;
    const entry = parsed[buildBranchMemoryKey(serverId, repoPath, currentBranch)];
    const target = typeof entry === "string" ? entry : entry?.base;
    if (!target || target === currentBranch) return null;
    return target;
  } catch {
    return null;
  }
}

function saveBranchMemory(
  storageKey: string,
  serverId: string,
  repoPath: string,
  currentBranch: string,
  targetBranch: string
): void {
  const cleanTarget = targetBranch.trim();
  if (
    !serverId ||
    !repoPath ||
    !currentBranch ||
    !cleanTarget ||
    cleanTarget === currentBranch ||
    typeof localStorage === "undefined"
  ) {
    return;
  }
  try {
    const raw = localStorage.getItem(storageKey);
    const map: Record<string, BranchMemoryEntry> = raw ? JSON.parse(raw) : {};
    const key = buildBranchMemoryKey(serverId, repoPath, currentBranch);
    map[key] = { base: cleanTarget, updatedAt: Date.now() };

    const entries = Object.entries(map);
    if (entries.length > MAX_BRANCH_MEMORY_HISTORY) {
      entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      const trimmed: Record<string, BranchMemoryEntry> = {};
      for (const [k, v] of entries.slice(0, MAX_BRANCH_MEMORY_HISTORY)) {
        trimmed[k] = v;
      }
      localStorage.setItem(storageKey, JSON.stringify(trimmed));
    } else {
      localStorage.setItem(storageKey, JSON.stringify(map));
    }
  } catch {}
}

export function getSavedPrTargetBase(
  serverId: string,
  repoPath: string,
  currentBranch: string
): string | null {
  return getSavedBranchMemory(PR_TARGET_BASE_STORAGE_KEY, serverId, repoPath, currentBranch);
}

export function savePrTargetBase(
  serverId: string,
  repoPath: string,
  currentBranch: string,
  baseBranch: string
): void {
  saveBranchMemory(PR_TARGET_BASE_STORAGE_KEY, serverId, repoPath, currentBranch, baseBranch);
}

export function getSavedMergeTargetBranch(
  serverId: string,
  repoPath: string,
  currentBranch: string
): string | null {
  return getSavedBranchMemory(MERGE_TARGET_BRANCH_STORAGE_KEY, serverId, repoPath, currentBranch);
}

export function saveMergeTargetBranch(
  serverId: string,
  repoPath: string,
  currentBranch: string,
  targetBranch: string
): void {
  saveBranchMemory(MERGE_TARGET_BRANCH_STORAGE_KEY, serverId, repoPath, currentBranch, targetBranch);
}

let fetchStatusSeq = 0;
let prPreviewSeq = 0;
let openPrsSeq = 0;
let prDetailSeq = 0;
let actionsOverviewSeq = 0;

function isRepoStillActive(
  activeRepoKey: string | null,
  serverId: string,
  repoPath: string
): boolean {
  const expectedRepoKey = `${serverId}::${repoPath}`;
  const ft = useFileTreeStore.getState();
  return activeRepoKey
    ? activeRepoKey === expectedRepoKey
    : !ft.rootPath || (ft.currentServerId === serverId && ft.rootPath === repoPath);
}

function buildGitLookupMaps(changes: GitFileChange[], ignored: string[]) {
  const changeMap: Record<string, GitFileChange> = {};
  const dirtyDirMap: Record<string, GitFileChange> = {};
  const ignoredMap: Record<string, true> = {};

  for (const ign of ignored) {
    const clean = ign.replace(/^\/+/, "").replace(/\/+$/, "");
    if (clean) ignoredMap[clean] = true;
  }

  for (const ch of changes) {
    const clean = ch.path.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!clean) continue;
    changeMap[clean] = ch;
    const parts = clean.split("/");
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      if (!dirtyDirMap[acc]) {
        dirtyDirMap[acc] = ch;
      }
    }
  }

  return { changeMap, dirtyDirMap, ignoredMap };
}

export const useGitStore = create<GitState>((set, get) => ({
  isRepo: false,
  activeRepoKey: null,
  currentBranch: null,
  branches: [],
  remoteBranches: [],
  changes: [],
  ignored: [],
  changeMap: {},
  dirtyDirMap: {},
  ignoredMap: {},
  upstream: null,
  ahead: 0,
  behind: 0,
  outgoingCommits: [],
  incomingCommits: [],
  recentCommits: [],
  isFetching: false,
  loading: false,
  error: null,
  selectedDiffFile: null,
  diffContent: null,
  diffLoading: false,

  selectedCommit: null,
  commitDetail: null,
  commitDetailLoading: false,

  ghAuth: null,
  ghLoading: false,

  commitMessage: "",
  commitLang: getSavedCommitLang(),
  isOperating: false,
  operatingAction: null,
  aiGenerating: false,

  prPreview: null,
  prPreviewLoading: false,
  prPreviewError: null,
  prSubmitting: false,
  prClosing: false,

  openPrs: [],
  openPrsLoading: false,
  openPrsError: null,
  openPrsMeta: null,
  selectedOpenPrNumber: null,
  prDetail: null,
  prDetailLoading: false,
  prDetailError: null,
  prReviewSubmitting: false,
  prMerging: false,

  workflowsOverview: null,
  workflowsLoading: false,
  workflowsError: null,
  workflowTriggering: false,
  runsRefreshing: false,

  isSyncMerging: false,
  lastSyncMergeResult: null,
  syncMergeError: null,

  setCommitMessage: (msg: string) => set({ commitMessage: msg }),

  setCommitLang: (lang: "en" | "zh") => {
    saveCommitLang(lang);
    set({ commitLang: lang });
  },

  resetStatus: () => {
    fetchStatusSeq += 1;
    prPreviewSeq += 1;
    openPrsSeq += 1;
    prDetailSeq += 1;
    actionsOverviewSeq += 1;
    set({
      isRepo: false,
      activeRepoKey: null,
      currentBranch: null,
      branches: [],
      remoteBranches: [],
      changes: [],
      ignored: [],
      changeMap: {},
      dirtyDirMap: {},
      ignoredMap: {},
      upstream: null,
      ahead: 0,
      behind: 0,
      outgoingCommits: [],
      incomingCommits: [],
      recentCommits: [],
      loading: false,
      error: null,
      prPreview: null,
      prPreviewLoading: false,
      prPreviewError: null,
      prSubmitting: false,
      prClosing: false,
      openPrs: [],
      openPrsLoading: false,
      openPrsError: null,
      openPrsMeta: null,
      selectedOpenPrNumber: null,
      prDetail: null,
      prDetailLoading: false,
      prDetailError: null,
      prReviewSubmitting: false,
      prMerging: false,
      workflowsOverview: null,
      workflowsLoading: false,
      workflowsError: null,
      workflowTriggering: false,
      runsRefreshing: false,
      isSyncMerging: false,
      lastSyncMergeResult: null,
      syncMergeError: null,
    });
  },

  fetchStatus: async (overrideServerId?: string, overridePath?: string) => {
    const serverId =
      overrideServerId ||
      useFileTreeStore.getState().currentServerId ||
      useConnectionStore.getState().activeServerId;
    const repoPath = overridePath || useFileTreeStore.getState().rootPath;

    if (!serverId || !repoPath) {
      get().resetStatus();
      return;
    }

    const seq = ++fetchStatusSeq;
    const repoKey = `${serverId}::${repoPath}`;
    const isSameRepo = get().activeRepoKey === repoKey;

    if (!isSameRepo) {
      prPreviewSeq += 1;
      openPrsSeq += 1;
      prDetailSeq += 1;
      set({
        isRepo: false,
        activeRepoKey: repoKey,
        currentBranch: null,
        branches: [],
        remoteBranches: [],
        changes: [],
        ignored: [],
        changeMap: {},
        dirtyDirMap: {},
        ignoredMap: {},
        upstream: null,
        ahead: 0,
        behind: 0,
        outgoingCommits: [],
        incomingCommits: [],
        recentCommits: [],
        loading: true,
        error: null,
        prPreview: null,
        prPreviewError: null,
        openPrs: [],
        openPrsError: null,
        openPrsMeta: null,
        selectedOpenPrNumber: null,
        prDetail: null,
        prDetailError: null,
        lastSyncMergeResult: null,
        syncMergeError: null,
      });
    } else {
      set({ loading: true, error: null });
    }

    const invokeStatus = async () =>
      await safeInvoke<GitStatusResult>("git_get_status", {
        serverId,
        repoPath,
      });

    try {
      let res = await invokeStatus();
      if (seq !== fetchStatusSeq) return;

      // Retry once on transient transport/channel errors when the server is connected
      if (
        res.error &&
        !res.error.toLowerCase().includes("dubious ownership") &&
        useConnectionStore.getState().isServerConnected(serverId)
      ) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (seq !== fetchStatusSeq) return;
        res = await invokeStatus();
        if (seq !== fetchStatusSeq) return;
      }

      if (res.error) {
        const prev = get();
        if (isSameRepo && prev.isRepo) {
          set({
            error: res.error,
            loading: false,
          });
        } else {
          set({
            isRepo: false,
            activeRepoKey: repoKey,
            currentBranch: null,
            branches: [],
            remoteBranches: [],
            changes: [],
            ignored: [],
            changeMap: {},
            dirtyDirMap: {},
            ignoredMap: {},
            upstream: null,
            ahead: 0,
            behind: 0,
            outgoingCommits: [],
            incomingCommits: [],
            recentCommits: [],
            error: res.error,
            loading: false,
          });
        }
        return;
      }

      const prev = get();
      const ignoredList = res.ignored || [];
      const changesList = res.changes || [];
      const sameChangesAndIgnored =
        isSameRepo &&
        prev.isRepo === res.is_repo &&
        areGitChangesEqual(prev.changes, changesList) &&
        areStringArraysEqual(prev.ignored, ignoredList);

      const maps = sameChangesAndIgnored
        ? {
            changeMap: prev.changeMap,
            dirtyDirMap: prev.dirtyDirMap,
            ignoredMap: prev.ignoredMap,
          }
        : buildGitLookupMaps(changesList, ignoredList);

      set({
        isRepo: res.is_repo,
        activeRepoKey: repoKey,
        currentBranch: res.current_branch,
        branches: res.branches,
        remoteBranches: res.remote_branches || [],
        changes: sameChangesAndIgnored ? prev.changes : changesList,
        ignored: sameChangesAndIgnored ? prev.ignored : ignoredList,
        ...maps,
        upstream: res.upstream || null,
        ahead: res.ahead || 0,
        behind: res.behind || 0,
        outgoingCommits: res.outgoing_commits || [],
        incomingCommits: res.incoming_commits || [],
        recentCommits: res.recent_commits || [],
        error: null,
        loading: false,
      });

      // Also trigger background fetch for gh auth status
      get().fetchGhAuth(serverId);
    } catch (err: any) {
      if (seq !== fetchStatusSeq) return;
      const errMsg = formatErrorMessage(err);
      const prev = get();
      if (isSameRepo && prev.isRepo) {
        set({
          error: errMsg,
          loading: false,
        });
      } else {
        set({
          isRepo: false,
          activeRepoKey: repoKey,
          ignored: [],
          changeMap: {},
          dirtyDirMap: {},
          ignoredMap: {},
          error: errMsg,
          loading: false,
        });
      }
    }
  },

  fetchRemote: async (overrideServerId?: string, overridePath?: string) => {
    const serverId =
      overrideServerId ||
      useConnectionStore.getState().activeServerId ||
      useFileTreeStore.getState().currentServerId;
    const repoPath = overridePath || useFileTreeStore.getState().rootPath;

    if (!serverId || !repoPath) return;

    set({ isFetching: true });
    try {
      await gitFetch(serverId, repoPath);
    } catch (err: any) {
      console.warn("git fetch warning/error:", err);
    } finally {
      set({ isFetching: false });
      await get().fetchStatus(serverId, repoPath);
    }
  },

  fetchGhAuth: async (overrideServerId?: string) => {
    const serverId =
      overrideServerId ||
      useConnectionStore.getState().activeServerId ||
      useFileTreeStore.getState().currentServerId;

    if (!serverId) return;

    set({ ghLoading: true });
    try {
      const status = await getGhAuthStatus(serverId);
      set({ ghAuth: status, ghLoading: false });
    } catch (err: any) {
      set({
        ghAuth: {
          is_installed: false,
          active_account: null,
          accounts: [],
          error: formatErrorMessage(err),
        },
        ghLoading: false,
      });
    }
  },

  switchGhAccount: async (serverId: string, username: string) => {
    set({ ghLoading: true, error: null });
    try {
      const status = await apiSwitchGhAccount(serverId, username);
      set({ ghAuth: status, ghLoading: false });
    } catch (err: any) {
      set({
        error: `切换 GitHub 账号失败: ${formatErrorMessage(err)}`,
        ghLoading: false,
      });
      throw err;
    }
  },

  switchBranch: async (
    serverId: string,
    repoPath: string,
    branch: string,
    createNew: boolean = false,
    isRemote: boolean = false
  ) => {
    set({ loading: true, error: null });
    try {
      await safeInvoke("git_checkout", {
        serverId,
        repoPath,
        branch,
        createNew,
        isRemote,
      });
      await get().fetchStatus(serverId, repoPath);
      void useEditorStore.getState().refreshAllCleanTabs(serverId);
    } catch (err: any) {
      set({
        error: formatErrorMessage(err) || "切换分支失败",
        loading: false,
      });
      throw err;
    }
  },

  fetchDiff: async (serverId: string, repoPath: string, filePath: string) => {
    set({ selectedDiffFile: filePath, diffLoading: true });
    try {
      const diff = await safeInvoke<string>("git_get_diff", {
        serverId,
        repoPath,
        filePath,
      });
      set({ diffContent: diff, diffLoading: false });
    } catch (err: any) {
      set({
        diffContent: `获取 Diff 失败: ${formatErrorMessage(err)}`,
        diffLoading: false,
      });
    }
  },

  clearDiff: () => {
    set({ selectedDiffFile: null, diffContent: null, diffLoading: false });
  },

  fetchCommitDetail: async (serverId: string, repoPath: string, commit: GitCommitInfo) => {
    set({ selectedCommit: commit, commitDetailLoading: true, commitDetail: null });
    try {
      const detail = await gitShowCommit(serverId, repoPath, commit.hash);
      set({ commitDetail: detail, commitDetailLoading: false });
    } catch (err: any) {
      set({
        commitDetail: `获取提交详情失败: ${formatErrorMessage(err)}`,
        commitDetailLoading: false,
      });
    }
  },

  clearCommitDetail: () => {
    set({ selectedCommit: null, commitDetail: null, commitDetailLoading: false });
  },

  stageChanges: async (serverId: string, repoPath: string, filePath?: string) => {
    set({ isOperating: true, error: null });
    try {
      await gitStage(serverId, repoPath, filePath);
      set({ isOperating: false });
      await get().fetchStatus(serverId, repoPath);
    } catch (err: any) {
      set({
        error: `暂存失败: ${formatErrorMessage(err)}`,
        isOperating: false,
      });
      throw err;
    }
  },

  unstageChanges: async (serverId: string, repoPath: string, filePath?: string) => {
    set({ isOperating: true, error: null });
    try {
      await gitUnstage(serverId, repoPath, filePath);
      set({ isOperating: false });
      await get().fetchStatus(serverId, repoPath);
    } catch (err: any) {
      set({
        error: `取消暂存失败: ${formatErrorMessage(err)}`,
        isOperating: false,
      });
      throw err;
    }
  },

  discardChange: async (
    serverId: string,
    repoPath: string,
    filePath: string,
    isUntracked?: boolean
  ) => {
    set({ isOperating: true, error: null });
    try {
      await gitDiscard(serverId, repoPath, filePath, isUntracked);
      set({ isOperating: false });
      await get().fetchStatus(serverId, repoPath);
      void useEditorStore.getState().refreshAllCleanTabs(serverId);
    } catch (err: any) {
      set({
        error: `撤销更改失败: ${formatErrorMessage(err)}`,
        isOperating: false,
      });
      throw err;
    }
  },

  commitChanges: async (serverId: string, repoPath: string, stageAll: boolean = true) => {
    const msg = get().commitMessage.trim();
    if (!msg) {
      set({ error: "请输入 Commit 提交描述信息" });
      return;
    }

    set({ isOperating: true, operatingAction: "commit", error: null });
    try {
      await gitCommit(serverId, repoPath, msg, stageAll);
      set({ commitMessage: "", isOperating: false, operatingAction: null });
      await get().fetchStatus(serverId, repoPath);
    } catch (err: any) {
      set({
        error: `Commit 提交失败: ${formatErrorMessage(err)}`,
        isOperating: false,
        operatingAction: null,
      });
      throw err;
    }
  },

  pushChanges: async (serverId: string, repoPath: string) => {
    set({ isOperating: true, operatingAction: "push", error: null });
    try {
      await gitPush(serverId, repoPath);
      set({ isOperating: false, operatingAction: null });
      await get().fetchStatus(serverId, repoPath);
    } catch (err: any) {
      set({
        error: `Push 推送失败: ${formatErrorMessage(err)}`,
        isOperating: false,
        operatingAction: null,
      });
      throw err;
    }
  },

  pullChanges: async (serverId: string, repoPath: string) => {
    set({ isOperating: true, operatingAction: "pull", error: null });
    try {
      await gitPull(serverId, repoPath);
      set({ isOperating: false, operatingAction: null });
      await get().fetchStatus(serverId, repoPath);
      void useEditorStore.getState().refreshAllCleanTabs(serverId);
    } catch (err: any) {
      set({
        error: `Pull 拉取失败: ${formatErrorMessage(err)}`,
        isOperating: false,
        operatingAction: null,
      });
      throw err;
    }
  },

  syncChanges: async (serverId: string, repoPath: string) => {
    set({ isOperating: true, operatingAction: "sync", error: null });
    try {
      await gitSync(serverId, repoPath);
      set({ isOperating: false, operatingAction: null });
      await get().fetchStatus(serverId, repoPath);
      void useEditorStore.getState().refreshAllCleanTabs(serverId);
    } catch (err: any) {
      set({
        error: `Sync 同步失败: ${formatErrorMessage(err)}`,
        isOperating: false,
        operatingAction: null,
      });
      throw err;
    }
  },

  generateAiCommit: async (serverId: string, repoPath: string) => {
    const { commitLang } = get();
    set({ aiGenerating: true, error: null });
    try {
      const summaryDiff = await gitGetSummaryDiff(serverId, repoPath);
      const generated = await generateCommitMessage(summaryDiff, {
        language: commitLang,
      });
      set({ commitMessage: generated, aiGenerating: false });
    } catch (err: any) {
      set({
        error: `AI Commit 生成失败: ${formatErrorMessage(err)}`,
        aiGenerating: false,
      });
    }
  },

  fetchPrPreview: async (
    serverId: string,
    repoPath: string,
    baseBranch?: string,
    doFetch: boolean = true,
    strictBase: boolean = true
  ) => {
    const seq = ++prPreviewSeq;
    const expectedRepoKey = `${serverId}::${repoPath}`;
    set({ prPreviewLoading: true, prPreviewError: null });
    try {
      const preview = await gitGetPrPreview(serverId, repoPath, baseBranch, doFetch, strictBase);
      const curRepoKey = get().activeRepoKey;
      const ft = useFileTreeStore.getState();
      const repoStillMatches = curRepoKey
        ? curRepoKey === expectedRepoKey
        : !ft.rootPath || (ft.currentServerId === serverId && ft.rootPath === repoPath);
      if (seq !== prPreviewSeq || !repoStillMatches) {
        return null;
      }
      if (preview.error) {
        set({
          prPreview: preview,
          prPreviewLoading: false,
          prPreviewError: preview.error,
        });
        return preview;
      }
      set({
        prPreview: preview,
        prPreviewLoading: false,
        prPreviewError: null,
      });
      return preview;
    } catch (err: any) {
      const curRepoKey = get().activeRepoKey;
      const ft = useFileTreeStore.getState();
      const repoStillMatches = curRepoKey
        ? curRepoKey === expectedRepoKey
        : !ft.rootPath || (ft.currentServerId === serverId && ft.rootPath === repoPath);
      if (seq !== prPreviewSeq || !repoStillMatches) {
        return null;
      }
      set({
        prPreviewLoading: false,
        prPreviewError: formatErrorMessage(err) || "加载 PR 预览失败",
      });
      return null;
    }
  },

  submitPr: async (params) => {
    set({ prSubmitting: true, prPreviewError: null });
    try {
      const result = await ghCreateOrUpdatePr(params);
      await get().fetchStatus(params.serverId, params.repoPath);
      await get().fetchPrPreview(
        params.serverId,
        params.repoPath,
        params.baseBranch,
        false
      );
      return result;
    } catch (err: any) {
      set({
        prPreviewError: formatErrorMessage(err) || "创建/更新 PR 失败",
      });
      throw err;
    } finally {
      set({ prSubmitting: false });
    }
  },

  closePr: async (params) => {
    set({ prClosing: true, prPreviewError: null });
    try {
      const result = await ghClosePr({
        serverId: params.serverId,
        repoPath: params.repoPath,
        prNumber: params.prNumber,
      });
      await get().fetchStatus(params.serverId, params.repoPath);
      await get().fetchPrPreview(
        params.serverId,
        params.repoPath,
        params.baseBranch,
        false
      );
      return result;
    } catch (err: any) {
      set({
        prPreviewError: formatErrorMessage(err) || "关闭 PR 失败",
      });
      throw err;
    } finally {
      set({ prClosing: false });
    }
  },

  clearPrPreview: () => {
    prPreviewSeq += 1;
    set({
      prPreview: null,
      prPreviewLoading: false,
      prPreviewError: null,
      prSubmitting: false,
      prClosing: false,
    });
  },

  fetchOpenPrs: async (serverId: string, repoPath: string, limit: number = 50) => {
    const seq = ++openPrsSeq;
    set({ openPrsLoading: true, openPrsError: null });
    try {
      const res = await ghListOpenPrs(serverId, repoPath, limit);
      if (seq !== openPrsSeq || !isRepoStillActive(get().activeRepoKey, serverId, repoPath)) {
        return null;
      }
      set({
        openPrs: res.prs || [],
        openPrsMeta: {
          isGithubRepo: res.is_github_repo,
          ghInstalled: res.gh_installed,
          ghActiveAccount: res.gh_active_account ?? null,
        },
        openPrsLoading: false,
        openPrsError: res.error || null,
      });
      return res;
    } catch (err: any) {
      if (seq !== openPrsSeq || !isRepoStillActive(get().activeRepoKey, serverId, repoPath)) {
        return null;
      }
      set({
        openPrsLoading: false,
        openPrsError: formatErrorMessage(err) || "加载 Open PR 列表失败",
      });
      return null;
    }
  },

  fetchPrDetail: async (serverId: string, repoPath: string, prNumber: number) => {
    const seq = ++prDetailSeq;
    set({
      selectedOpenPrNumber: prNumber,
      prDetailLoading: true,
      prDetailError: null,
    });
    try {
      const detail = await ghGetPrDetail(serverId, repoPath, prNumber);
      if (seq !== prDetailSeq || !isRepoStillActive(get().activeRepoKey, serverId, repoPath)) {
        return null;
      }
      if (detail.error) {
        set({
          prDetail: detail,
          prDetailLoading: false,
          prDetailError: detail.error,
        });
        return detail;
      }
      set({
        prDetail: detail,
        prDetailLoading: false,
        prDetailError: null,
      });
      return detail;
    } catch (err: any) {
      if (seq !== prDetailSeq || !isRepoStillActive(get().activeRepoKey, serverId, repoPath)) {
        return null;
      }
      set({
        prDetailLoading: false,
        prDetailError: formatErrorMessage(err) || `加载 PR #${prNumber} 详情失败`,
      });
      return null;
    }
  },

  submitPrReview: async (params) => {
    set({ prReviewSubmitting: true, prDetailError: null });
    try {
      const result = await ghSubmitPrReview(params);
      await Promise.all([
        get().fetchOpenPrs(params.serverId, params.repoPath),
        get().fetchPrDetail(params.serverId, params.repoPath, params.prNumber),
      ]);
      return result;
    } catch (err: any) {
      set({
        prDetailError: formatErrorMessage(err) || "提交 PR Review 失败",
      });
      throw err;
    } finally {
      set({ prReviewSubmitting: false });
    }
  },

  resolvePrReviewThread: async (params) => {
    const res = await ghResolvePrReviewThread(params);
    set((state) => {
      if (!state.prDetail) return state;
      return {
        prDetail: {
          ...state.prDetail,
          review_threads: state.prDetail.review_threads.map((t) =>
            t.id === res.thread_id ? { ...t, is_resolved: res.is_resolved } : t
          ),
        },
      };
    });
    return res;
  },

  replyPrReviewThread: async (params) => {
    const res = await ghReplyPrReviewThread(params);
    set((state) => {
      if (!state.prDetail) return state;
      return {
        prDetail: {
          ...state.prDetail,
          review_threads: state.prDetail.review_threads.map((t) =>
            t.id === res.thread_id
              ? { ...t, comments: [...t.comments, res.comment] }
              : t
          ),
        },
      };
    });
    return res;
  },

  mergePr: async (params) => {
    set({ prMerging: true, prDetailError: null });
    try {
      const result = await ghMergePr(params);
      await Promise.all([
        get().fetchStatus(params.serverId, params.repoPath),
        get().fetchOpenPrs(params.serverId, params.repoPath),
      ]);
      return result;
    } catch (err: any) {
      set({
        prDetailError: formatErrorMessage(err) || "合并 PR 失败",
      });
      throw err;
    } finally {
      set({ prMerging: false });
    }
  },

  clearOpenPrReviewState: () => {
    openPrsSeq += 1;
    prDetailSeq += 1;
    set({
      openPrs: [],
      openPrsLoading: false,
      openPrsError: null,
      openPrsMeta: null,
      selectedOpenPrNumber: null,
      prDetail: null,
      prDetailLoading: false,
      prDetailError: null,
      prReviewSubmitting: false,
      prMerging: false,
    });
  },

  fetchWorkflowsOverview: async (
    serverId: string,
    repoPath: string,
    targetRef?: string,
    doFetch: boolean = false
  ) => {
    const seq = ++actionsOverviewSeq;
    const expectedRepoKey = `${serverId}::${repoPath}`;
    set({ workflowsLoading: true, workflowsError: null });
    try {
      const overview = await ghGetWorkflowsOverview(
        serverId,
        repoPath,
        targetRef,
        doFetch
      );
      const curRepoKey = get().activeRepoKey;
      const ft = useFileTreeStore.getState();
      const repoStillMatches = curRepoKey
        ? curRepoKey === expectedRepoKey
        : !ft.rootPath ||
          (ft.currentServerId === serverId && ft.rootPath === repoPath);
      if (seq !== actionsOverviewSeq || !repoStillMatches) {
        return null;
      }
      if (overview.error) {
        set({
          workflowsOverview: overview,
          workflowsLoading: false,
          workflowsError: overview.error,
        });
        return overview;
      }
      set({
        workflowsOverview: overview,
        workflowsLoading: false,
        workflowsError: null,
      });
      return overview;
    } catch (err: any) {
      const curRepoKey = get().activeRepoKey;
      const ft = useFileTreeStore.getState();
      const repoStillMatches = curRepoKey
        ? curRepoKey === expectedRepoKey
        : !ft.rootPath ||
          (ft.currentServerId === serverId && ft.rootPath === repoPath);
      if (seq !== actionsOverviewSeq || !repoStillMatches) {
        return null;
      }
      set({
        workflowsLoading: false,
        workflowsError: formatErrorMessage(err) || "加载 GitHub Actions 失败",
      });
      return null;
    }
  },

  triggerWorkflow: async (params) => {
    set({ workflowTriggering: true, workflowsError: null });
    try {
      const result = await ghTriggerWorkflow(params);
      set((state) => {
        if (!state.workflowsOverview) {
          return { workflowTriggering: false };
        }
        const mergedRuns = mergeWorkflowRuns(
          result.recent_runs,
          state.workflowsOverview.recent_runs
        );
        return {
          workflowTriggering: false,
          workflowsOverview: {
            ...state.workflowsOverview,
            unpushed_count: result.pushed
              ? 0
              : state.workflowsOverview.unpushed_count,
            has_remote_ref: result.pushed
              ? true
              : state.workflowsOverview.has_remote_ref,
            recent_runs: mergedRuns,
          },
        };
      });
      if (result.pushed) {
        void get().fetchStatus(params.serverId, params.repoPath);
      }
      return result;
    } catch (err: any) {
      set({
        workflowTriggering: false,
        workflowsError: formatErrorMessage(err) || "触发工作流失败",
      });
      throw err;
    }
  },

  refreshWorkflowRuns: async (
    serverId: string,
    repoPath: string,
    workflowId?: number | null,
    workflowPath?: string | null,
    refBranch?: string | null
  ) => {
    set({ runsRefreshing: true });
    try {
      const runs = await ghListWorkflowRuns(
        serverId,
        repoPath,
        workflowId,
        workflowPath,
        refBranch
      );
      set((state) => {
        if (!state.workflowsOverview) {
          return { runsRefreshing: false };
        }
        const merged = workflowId || workflowPath
          ? mergeWorkflowRuns(runs, state.workflowsOverview.recent_runs)
          : runs;
        return {
          runsRefreshing: false,
          workflowsOverview: {
            ...state.workflowsOverview,
            recent_runs: merged,
          },
        };
      });
      return runs;
    } catch (err) {
      set({ runsRefreshing: false });
      throw err;
    }
  },

  clearWorkflowsOverview: () => {
    actionsOverviewSeq += 1;
    set({
      workflowsOverview: null,
      workflowsLoading: false,
      workflowsError: null,
      workflowTriggering: false,
      runsRefreshing: false,
    });
  },

  syncMergeBranch: async (serverId: string, repoPath: string, targetBranch: string) => {
    const cleanTarget = targetBranch.trim();
    if (!cleanTarget) {
      throw new Error("请先选择要合并的目标分支");
    }
    set({ isSyncMerging: true, syncMergeError: null });
    try {
      const result = await gitSyncMergeBranch(serverId, repoPath, cleanTarget);
      const curBranch = result.current_branch || get().currentBranch;
      if (curBranch && curBranch !== "HEAD") {
        saveMergeTargetBranch(serverId, repoPath, curBranch, cleanTarget);
      }
      set({ lastSyncMergeResult: result });
      await get().fetchStatus(serverId, repoPath);
      if (result.success) {
        void useEditorStore.getState().refreshAllCleanTabs(serverId);
      }
      return result;
    } catch (err: any) {
      const msg = formatErrorMessage(err) || "同步合并失败";
      set({ syncMergeError: msg });
      throw err;
    } finally {
      set({ isSyncMerging: false });
    }
  },

  clearSyncMergeResult: () => {
    set({ lastSyncMergeResult: null, syncMergeError: null });
  },
}));

function mergeWorkflowRuns(
  incoming: GitWorkflowRunInfo[],
  existing: GitWorkflowRunInfo[]
): GitWorkflowRunInfo[] {
  const map = new Map<number, GitWorkflowRunInfo>();
  for (const r of existing) {
    map.set(r.database_id, r);
  }
  for (const r of incoming) {
    map.set(r.database_id, r);
  }
  return Array.from(map.values())
    .sort((a, b) => {
      const ta = Date.parse(a.created_at) || 0;
      const tb = Date.parse(b.created_at) || 0;
      if (tb !== ta) return tb - ta;
      return b.database_id - a.database_id;
    })
    .slice(0, 20);
}
