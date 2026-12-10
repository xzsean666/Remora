import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  GitBranch,
  Github,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  UploadCloud,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { useGitStore } from "../../../stores/gitStore";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import {
  formatErrorMessage,
  GitTriggerWorkflowResult,
  GitWorkflowRunInfo,
  GitWorkflowSummary,
} from "../../../utils/tauriBridge";
import {
  buildWorkflowDispatchPayload,
  createInitialInputValues,
  ParsedWorkflowDispatch,
  parseWorkflowDispatch,
} from "../../../utils/workflowParser";

interface ActionsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

async function openExternalUrl(url: string) {
  if (!url) return;
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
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

function renderRunStatusBadge(run: GitWorkflowRunInfo) {
  const status = run.status.toLowerCase();
  const conclusion = (run.conclusion || "").toLowerCase();

  if (status !== "completed") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/60 text-amber-300 text-[10px]">
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        <span>{status === "in_progress" ? "运行中" : status === "queued" ? "排队中" : status}</span>
      </span>
    );
  }

  if (conclusion === "success") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/60 text-emerald-300 text-[10px]">
        <CheckCircle2 className="w-2.5 h-2.5" />
        <span>成功</span>
      </span>
    );
  }

  if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "startup_failure") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-950/60 border border-red-700/60 text-red-300 text-[10px]">
        <XCircle className="w-2.5 h-2.5" />
        <span>{conclusion === "failure" ? "失败" : conclusion}</span>
      </span>
    );
  }

  if (conclusion === "cancelled" || conclusion === "skipped") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2a2a2a] border border-vscode-border text-vscode-textMuted text-[10px]">
        <Ban className="w-2.5 h-2.5" />
        <span>{conclusion === "cancelled" ? "已取消" : "已跳过"}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2a2a2a] border border-vscode-border text-vscode-textMuted text-[10px]">
      <Clock className="w-2.5 h-2.5" />
      <span>{conclusion || status}</span>
    </span>
  );
}

interface WorkflowWithParsed {
  workflow: GitWorkflowSummary;
  parsed: ParsedWorkflowDispatch;
}

export const ActionsModal: React.FC<ActionsModalProps> = ({ isOpen, onClose }) => {
  const {
    currentBranch,
    ghAuth,
    ghLoading,
    switchGhAccount,
    workflowsOverview,
    workflowsLoading,
    workflowsError,
    workflowTriggering,
    runsRefreshing,
    fetchWorkflowsOverview,
    triggerWorkflow,
    refreshWorkflowRuns,
    clearWorkflowsOverview,
  } = useGitStore();

  const { currentServerId, rootPath } = useFileTreeStore();
  const { activeServerId } = useConnectionStore();
  const effectiveServerId = currentServerId || activeServerId;

  const [selectedRef, setSelectedRef] = useState("");
  const [selectedWorkflowKey, setSelectedWorkflowKey] = useState("");
  const [inputValues, setInputValues] = useState<Record<string, string | boolean>>({});
  const [autoPush, setAutoPush] = useState(false);
  const [refDropdownOpen, setRefDropdownOpen] = useState(false);
  const [refSearch, setRefSearch] = useState("");
  const [ghDropdownOpen, setGhDropdownOpen] = useState(false);
  const [runsScope, setRunsScope] = useState<"selected" | "all">("selected");
  const [localError, setLocalError] = useState<string | null>(null);
  const [triggerResult, setTriggerResult] = useState<GitTriggerWorkflowResult | null>(null);

  const refDropdownRef = useRef<HTMLDivElement>(null);
  const ghDropdownRef = useRef<HTMLDivElement>(null);

  // Load workflows overview when modal opens
  useEffect(() => {
    if (!isOpen || !effectiveServerId || !rootPath) return;
    setLocalError(null);
    setTriggerResult(null);
    setRefDropdownOpen(false);
    setGhDropdownOpen(false);
    setRefSearch("");
    setAutoPush(false);

    const initialRef =
      currentBranch && currentBranch !== "HEAD" ? currentBranch : undefined;
    setSelectedRef(initialRef || "");

    fetchWorkflowsOverview(effectiveServerId, rootPath, initialRef, false).then(
      (res) => {
        if (res && !res.error && res.target_ref) {
          setSelectedRef(res.target_ref);
        }
      }
    );

    return () => {
      clearWorkflowsOverview();
    };
  }, [isOpen, effectiveServerId, rootPath]);

  // Close dropdowns on outside click / Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (refDropdownRef.current && !refDropdownRef.current.contains(e.target as Node)) {
        setRefDropdownOpen(false);
      }
      if (ghDropdownRef.current && !ghDropdownRef.current.contains(e.target as Node)) {
        setGhDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (refDropdownOpen) {
          setRefDropdownOpen(false);
        } else if (ghDropdownOpen) {
          setGhDropdownOpen(false);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, refDropdownOpen, ghDropdownOpen, onClose]);

  const parsedWorkflows = useMemo<WorkflowWithParsed[]>(() => {
    const raw = workflowsOverview?.workflows || [];
    const list = raw.map((wf) => ({
      workflow: wf,
      parsed: parseWorkflowDispatch(wf.yaml_content || ""),
    }));
    // Show manual-dispatchable workflows first, then others
    return list.sort((a, b) => {
      const aScore = a.parsed.supportsManualDispatch ? 0 : 1;
      const bScore = b.parsed.supportsManualDispatch ? 0 : 1;
      if (aScore !== bScore) return aScore - bScore;
      return a.workflow.name.localeCompare(b.workflow.name);
    });
  }, [workflowsOverview]);

  // Auto-select first dispatchable workflow (or first workflow) when overview changes
  useEffect(() => {
    if (parsedWorkflows.length === 0) {
      setSelectedWorkflowKey("");
      return;
    }
    const stillExists = parsedWorkflows.some(
      (item) => item.workflow.path === selectedWorkflowKey
    );
    if (!stillExists) {
      const firstManual = parsedWorkflows.find(
        (item) => item.parsed.supportsManualDispatch
      );
      setSelectedWorkflowKey(
        (firstManual || parsedWorkflows[0]).workflow.path
      );
    }
  }, [parsedWorkflows, selectedWorkflowKey]);

  const activeItem = useMemo(() => {
    return (
      parsedWorkflows.find((item) => item.workflow.path === selectedWorkflowKey) ||
      null
    );
  }, [parsedWorkflows, selectedWorkflowKey]);

  // Reset form input defaults whenever active workflow or its YAML changes
  const activeInputsSignature = useMemo(() => {
    if (!activeItem) return "";
    return `${activeItem.workflow.path}::${selectedRef}::${JSON.stringify(
      activeItem.parsed.inputs
    )}`;
  }, [activeItem, selectedRef]);

  useEffect(() => {
    if (!activeItem) {
      setInputValues({});
      return;
    }
    setInputValues(createInitialInputValues(activeItem.parsed.inputs));
    setLocalError(null);
  }, [activeInputsSignature]);

  const activeBranch =
    workflowsOverview?.current_branch || currentBranch || "";
  const effectiveRef =
    selectedRef || workflowsOverview?.target_ref || activeBranch;
  const availableRefs = workflowsOverview?.available_refs || [];
  const filteredRefs = availableRefs.filter((r) =>
    r.toLowerCase().includes(refSearch.trim().toLowerCase())
  );

  const displayedRuns = useMemo(() => {
    const runs = workflowsOverview?.recent_runs || [];
    if (runsScope === "all" || !activeItem) return runs;
    return runs.filter((r) => {
      if (activeItem.workflow.id > 0 && r.workflow_database_id > 0) {
        return r.workflow_database_id === activeItem.workflow.id;
      }
      return (
        r.workflow_name === activeItem.workflow.name ||
        r.workflow_name === activeItem.parsed.yamlName
      );
    });
  }, [workflowsOverview, runsScope, activeItem]);

  if (!isOpen) return null;

  const ghAccounts = ghAuth?.accounts || [];
  const displayedGhAccount =
    ghAuth?.active_account || workflowsOverview?.gh_active_account || null;

  const isOnSelectedBranch =
    Boolean(activeBranch) &&
    activeBranch !== "HEAD" &&
    effectiveRef === activeBranch;
  const needsPushOnSelectedBranch = Boolean(
    isOnSelectedBranch &&
      workflowsOverview &&
      (!workflowsOverview.has_remote_ref || workflowsOverview.unpushed_count > 0)
  );

  const canTrigger = Boolean(
    workflowsOverview &&
      !workflowsOverview.error &&
      workflowsOverview.is_github_repo &&
      workflowsOverview.gh_installed &&
      displayedGhAccount &&
      effectiveRef &&
      activeItem &&
      activeItem.parsed.supportsManualDispatch &&
      activeItem.workflow.yaml_source !== "missing" &&
      activeItem.workflow.state !== "local_only" &&
      !workflowsLoading &&
      !workflowTriggering
  );

  const handleSelectRef = async (nextRef: string) => {
    setRefDropdownOpen(false);
    setRefSearch("");
    if (!effectiveServerId || !rootPath || nextRef === effectiveRef) return;
    setSelectedRef(nextRef);
    setTriggerResult(null);
    setLocalError(null);
    setAutoPush(false);
    await fetchWorkflowsOverview(effectiveServerId, rootPath, nextRef, false);
  };

  const handleRefreshAll = async () => {
    if (!effectiveServerId || !rootPath || workflowsLoading) return;
    setLocalError(null);
    await fetchWorkflowsOverview(
      effectiveServerId,
      rootPath,
      effectiveRef || undefined,
      true
    );
  };

  const handleSwitchGhAccount = async (username: string) => {
    setGhDropdownOpen(false);
    if (!effectiveServerId || !rootPath || ghLoading) return;
    setLocalError(null);
    try {
      await switchGhAccount(effectiveServerId, username);
      await fetchWorkflowsOverview(
        effectiveServerId,
        rootPath,
        effectiveRef || undefined,
        false
      );
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "切换 GitHub 账号失败");
    }
  };

  const handleRefreshRuns = async () => {
    if (!effectiveServerId || !rootPath || runsRefreshing) return;
    setLocalError(null);
    try {
      await refreshWorkflowRuns(
        effectiveServerId,
        rootPath,
        runsScope === "selected" && activeItem && activeItem.workflow.id > 0
          ? activeItem.workflow.id
          : null,
        runsScope === "selected" && activeItem
          ? activeItem.workflow.path
          : null,
        null
      );
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "刷新运行记录失败");
    }
  };

  const handleTrigger = async () => {
    if (!effectiveServerId || !rootPath || !activeItem || !effectiveRef) return;
    setLocalError(null);
    setTriggerResult(null);

    const payloadBuild = buildWorkflowDispatchPayload(
      activeItem.parsed.inputs,
      inputValues
    );
    if (!payloadBuild.ok) {
      setLocalError(payloadBuild.error);
      return;
    }

    try {
      const res = await triggerWorkflow({
        serverId: effectiveServerId,
        repoPath: rootPath,
        workflowId: activeItem.workflow.id,
        workflowPath: activeItem.workflow.path,
        refBranch: effectiveRef,
        inputsJson: JSON.stringify(payloadBuild.payload),
        autoPush: needsPushOnSelectedBranch ? autoPush : false,
      });
      setTriggerResult(res);

      // Follow-up refresh after a short delay so newly queued run shows up reliably
      setTimeout(() => {
        void refreshWorkflowRuns(
          effectiveServerId,
          rootPath,
          activeItem.workflow.id > 0 ? activeItem.workflow.id : null,
          activeItem.workflow.path,
          effectiveRef
        ).catch(() => {});
      }, 3000);
    } catch (err: any) {
      setLocalError(formatErrorMessage(err) || "触发 Workflow 失败");
    }
  };

  const combinedError = localError || workflowsError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-10 px-2 sm:px-4 bg-black/70 backdrop-blur-xs select-none overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[88vh] animate-in fade-in zoom-in-95 duration-150 my-auto text-vscode-text text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#252526] border-b border-vscode-border flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Zap className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <h3 className="text-sm font-semibold text-white truncate">
              GitHub Actions
            </h3>
            <span className="hidden sm:inline text-[11px] text-vscode-textMuted truncate">
              手动触发工作流 (workflow_dispatch)
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={workflowsLoading || workflowTriggering}
              className="px-2 py-1 rounded hover:bg-vscode-hover text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              title="执行 git fetch 并重新读取工作流定义与运行状态"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${workflowsLoading ? "animate-spin" : ""}`}
              />
              <span>{workflowsLoading ? "加载中" : "刷新"}</span>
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

        {/* Top Bar: Branch (--ref) & GitHub Account */}
        <div className="px-4 py-2.5 bg-[#202021] border-b border-vscode-border/70 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-vscode-textMuted">目标分支 (--ref):</span>
            <div className="relative" ref={refDropdownRef}>
              <button
                type="button"
                onClick={() => setRefDropdownOpen((v) => !v)}
                disabled={workflowsLoading || availableRefs.length === 0}
                className="px-2.5 py-1 rounded bg-[#141414] hover:bg-[#1a1a1c] border border-vscode-border/80 hover:border-amber-500/70 font-mono text-[11px] text-sky-300 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                title="选择要运行工作流的分支 (会自动读取该分支上的 workflow YAML 参数)"
              >
                <GitBranch className="w-3 h-3 text-sky-400 flex-shrink-0" />
                <span className="truncate max-w-[200px]">
                  {effectiveRef || "选择分支"}
                </span>
                {effectiveRef && effectiveRef === activeBranch && (
                  <span className="px-1 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-700/60 text-[9px] font-sans">
                    当前分支
                  </span>
                )}
                <ChevronDown className="w-3 h-3 text-vscode-textMuted" />
              </button>

              {refDropdownOpen && (
                <div className="absolute left-0 top-full mt-1 w-64 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-2xl overflow-hidden flex flex-col">
                  <div className="p-1.5 border-b border-vscode-border/60 relative">
                    <Search className="w-3 h-3 text-vscode-textMuted absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={refSearch}
                      onChange={(e) => setRefSearch(e.target.value)}
                      placeholder="搜索分支..."
                      autoFocus
                      className="w-full bg-[#141414] border border-vscode-border/70 rounded pl-7 pr-2 py-1 text-[11px] text-white outline-hidden"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto p-1 space-y-0.5">
                    {filteredRefs.length === 0 ? (
                      <div className="py-3 text-center text-[11px] text-vscode-textMuted">
                        无匹配分支
                      </div>
                    ) : (
                      filteredRefs.map((b) => {
                        const isSelected = b === effectiveRef;
                        const isCur = b === activeBranch;
                        return (
                          <button
                            key={b}
                            type="button"
                            onClick={() => handleSelectRef(b)}
                            className={`w-full px-2 py-1.5 rounded text-left font-mono text-[11px] flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-amber-950/50 text-amber-200 font-semibold"
                                : "hover:bg-vscode-hover text-vscode-textBright"
                            }`}
                          >
                            <span className="truncate">{b}</span>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              {isCur && (
                                <span className="px-1 rounded bg-sky-950/80 text-sky-300 text-[9px] font-sans">
                                  当前
                                </span>
                              )}
                              {isSelected && (
                                <Check className="w-3 h-3 text-amber-400" />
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
          </div>

          {/* GitHub Account Switcher */}
          <div className="relative" ref={ghDropdownRef}>
            <button
              type="button"
              onClick={() => setGhDropdownOpen((v) => !v)}
              disabled={ghLoading || workflowTriggering}
              className="px-2.5 py-1 rounded bg-[#141414] hover:bg-[#1a1a1c] border border-vscode-border/70 hover:border-purple-500/70 text-[11px] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="查看或切换当前远端服务器上的 GitHub CLI (gh) 活跃账号"
            >
              <Github className="w-3 h-3 text-purple-400 flex-shrink-0" />
              <span className="font-mono text-vscode-textBright truncate max-w-[130px]">
                {ghLoading
                  ? "切换中..."
                  : displayedGhAccount || "未登录 gh"}
              </span>
              {ghAccounts.length > 0 && (
                <ChevronDown className="w-3 h-3 text-vscode-textMuted" />
              )}
            </button>

            {ghDropdownOpen && (
              <div className="absolute right-0 top-full mt-1 w-56 z-30 bg-[#252526] border border-vscode-border rounded-lg shadow-2xl overflow-hidden py-1">
                <div className="px-2.5 py-1 text-[10px] uppercase font-semibold text-vscode-textMuted border-b border-vscode-border/50">
                  切换 GitHub 账号 (gh auth)
                </div>
                {ghAccounts.length === 0 ? (
                  <div className="px-3 py-2 text-[11px] text-vscode-textMuted text-center">
                    未检测到已登录的 gh 账号
                  </div>
                ) : (
                  ghAccounts.map((acc) => {
                    const isActive = acc === displayedGhAccount;
                    return (
                      <button
                        key={acc}
                        type="button"
                        onClick={() => handleSwitchGhAccount(acc)}
                        className={`w-full px-2.5 py-1.5 flex items-center justify-between font-mono text-[11px] cursor-pointer transition-colors ${
                          isActive
                            ? "bg-purple-950/40 text-purple-200 font-semibold"
                            : "hover:bg-vscode-hover text-vscode-textBright"
                        }`}
                      >
                        <span className="truncate">{acc}</span>
                        {isActive && (
                          <Check className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto min-h-0 flex flex-col">
          {/* Prerequisite / Error / Warning Banners */}
          {(combinedError ||
            workflowsOverview?.fetch_warning ||
            (workflowsOverview &&
              (!workflowsOverview.is_github_repo ||
                !workflowsOverview.gh_installed ||
                !workflowsOverview.gh_active_account))) && (
            <div className="px-4 pt-3 space-y-2 flex-shrink-0">
              {combinedError && (
                <div className="p-2.5 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                  <div className="text-[11px] whitespace-pre-wrap break-words flex-1 select-text">
                    {combinedError}
                  </div>
                </div>
              )}

              {workflowsOverview?.fetch_warning && (
                <div className="p-2 rounded-lg bg-amber-950/30 border border-amber-800/50 text-amber-200 flex items-start gap-2 text-[11px]">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                  <span className="break-words">
                    git fetch 警告：{workflowsOverview.fetch_warning}
                  </span>
                </div>
              )}

              {workflowsOverview && !workflowsOverview.error && (
                <>
                  {!workflowsOverview.gh_installed ? (
                    <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-700/60 text-amber-200 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span>
                        远端服务器未安装 GitHub CLI (<code>gh</code>)，无法触发 GitHub Actions。
                      </span>
                    </div>
                  ) : !displayedGhAccount ? (
                    <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-700/60 text-amber-200 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span>
                        远端 GitHub CLI 未登录账号，请在右上角切换账号或在终端运行{" "}
                        <code>gh auth login</code>。
                      </span>
                    </div>
                  ) : !workflowsOverview.is_github_repo ? (
                    <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-700/60 text-amber-200 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span>
                        当前仓库似乎不是 GitHub 仓库（{workflowsOverview.remote_url || "未配置 origin"}）。
                      </span>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          )}

          {workflowsLoading && !workflowsOverview ? (
            <div className="p-10 text-center space-y-2.5 text-vscode-textMuted">
              <Loader2 className="w-6 h-6 animate-spin text-amber-400 mx-auto" />
              <p className="text-xs">正在读取仓库 Workflows 与运行历史...</p>
            </div>
          ) : parsedWorkflows.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-vscode-textMuted">
              <Zap className="w-7 h-7 text-vscode-textMuted/40 mx-auto" />
              <p className="text-xs text-vscode-textBright">
                未发现任何 GitHub Actions 工作流
              </p>
              <p className="text-[11px]">
                请确认仓库存在 <code>.github/workflows/*.yml</code> 且当前 <code>gh</code> 账号有访问权限。
              </p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-vscode-border/60 mt-2 border-t border-vscode-border/60">
              {/* Left Column: Workflow List */}
              <div className="md:col-span-5 overflow-y-auto p-3 space-y-1.5 bg-[#1b1b1c]">
                <div className="px-1 pb-1 text-[10px] uppercase tracking-wider font-semibold text-vscode-textMuted flex items-center justify-between">
                  <span>Workflows ({parsedWorkflows.length})</span>
                  <span>
                    可手动:{" "}
                    {parsedWorkflows.filter((w) => w.parsed.supportsManualDispatch).length}
                  </span>
                </div>

                {parsedWorkflows.map(({ workflow, parsed }) => {
                  const isSelected = workflow.path === activeItem?.workflow.path;
                  const isManual = parsed.supportsManualDispatch;
                  const isMissingOnRef = workflow.yaml_source === "missing";
                  const isLocalOnly = workflow.state === "local_only";

                  return (
                    <button
                      key={workflow.path}
                      type="button"
                      onClick={() => {
                        setSelectedWorkflowKey(workflow.path);
                        setTriggerResult(null);
                        setLocalError(null);
                      }}
                      className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1 ${
                        isSelected
                          ? "bg-amber-950/35 border-amber-500/70 text-white"
                          : "bg-[#222224] hover:bg-[#2a2a2d] border-vscode-border/50 text-vscode-textBright"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium text-xs leading-snug break-words">
                          {workflow.name}
                        </span>
                        {isManual ? (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 text-[9px] flex-shrink-0">
                            手动触发
                          </span>
                        ) : isMissingOnRef ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/50 text-amber-300 text-[9px] flex-shrink-0">
                            分支无此文件
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded bg-[#2c2c2e] border border-vscode-border text-vscode-textMuted text-[9px] flex-shrink-0">
                            仅自动触发
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[10px] text-vscode-textMuted font-mono">
                        <span className="truncate">{workflow.path}</span>
                        {isLocalOnly && (
                          <span className="text-amber-300 font-sans flex-shrink-0">
                            未注册到默认分支
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Column: Dynamic Dispatch Form + Recent Runs */}
              <div className="md:col-span-7 overflow-y-auto p-4 space-y-4 bg-[#1e1e1e]">
                {activeItem && (
                  <>
                    {/* Selected Workflow Header */}
                    <div className="flex items-start justify-between gap-2 pb-2 border-b border-vscode-border/50">
                      <div className="min-w-0">
                        <h4 className="text-xs font-semibold text-white truncate">
                          {activeItem.workflow.name}
                        </h4>
                        <p className="text-[11px] text-vscode-textMuted font-mono truncate">
                          {activeItem.workflow.path}
                        </p>
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#252526] border border-vscode-border/70 text-[10px] text-vscode-textMuted flex-shrink-0">
                        {activeItem.workflow.yaml_source === "working_tree"
                          ? "读取自当前工作区"
                          : activeItem.workflow.yaml_source === "local_ref"
                          ? "读取自本地分支"
                          : activeItem.workflow.yaml_source === "remote_ref"
                          ? "读取自 origin 分支"
                          : "分支无此文件"}
                      </span>
                    </div>

                    {/* Local Dirty / Unpushed Hint */}
                    {isOnSelectedBranch &&
                      workflowsOverview &&
                      (workflowsOverview.has_uncommitted_changes ||
                        needsPushOnSelectedBranch) && (
                        <div className="p-2.5 rounded-lg bg-sky-950/30 border border-sky-800/50 space-y-2 text-[11px]">
                          <div className="flex items-start gap-2 text-sky-200">
                            <AlertTriangle className="w-3.5 h-3.5 text-sky-400 flex-shrink-0 mt-0.5" />
                            <span>
                              GitHub Actions 将在远端分支{" "}
                              <code className="text-white">origin/{effectiveRef}</code>{" "}
                              上运行。
                              {workflowsOverview.has_uncommitted_changes &&
                                " 当前工作区有未提交修改；"}
                              {!workflowsOverview.has_remote_ref
                                ? " 该分支尚未推送到远端。"
                                : workflowsOverview.unpushed_count > 0
                                ? ` 本地还有 ${workflowsOverview.unpushed_count} 个提交未推送。`
                                : ""}
                            </span>
                          </div>
                          {needsPushOnSelectedBranch && (
                            <label className="flex items-center gap-1.5 text-sky-300 cursor-pointer pl-5">
                              <input
                                type="checkbox"
                                checked={autoPush}
                                onChange={(e) => setAutoPush(e.target.checked)}
                                className="accent-sky-500 rounded cursor-pointer"
                              />
                              <UploadCloud className="w-3.5 h-3.5" />
                              <span>
                                触发前先自动 Push 当前分支到 origin
                              </span>
                            </label>
                          )}
                        </div>
                      )}

                    {/* Success Result Banner */}
                    {triggerResult && (
                      <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-700/60 text-emerald-200 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-semibold text-xs">
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                            <span>已触发 Workflow Run</span>
                          </div>
                          {triggerResult.latest_run?.url && (
                            <button
                              type="button"
                              onClick={() =>
                                openExternalUrl(triggerResult.latest_run!.url)
                              }
                              className="px-2 py-0.5 rounded bg-emerald-700/70 hover:bg-emerald-600 text-white text-[11px] flex items-center gap-1 cursor-pointer"
                            >
                              <span>在 GitHub 查看</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-emerald-100/90 break-words">
                          分支 <code className="font-mono">{triggerResult.ref_branch}</code>
                          {triggerResult.pushed ? "（已自动 Push）" : ""} —{" "}
                          {triggerResult.message}
                        </div>
                      </div>
                    )}

                    {/* Dispatch Form or Unavailable Notice */}
                    {activeItem.workflow.yaml_source === "missing" ? (
                      <div className="p-3 rounded-lg bg-[#252526] border border-vscode-border/70 text-[11px] text-vscode-textMuted">
                        目标分支 <code className="text-white">{effectiveRef}</code>{" "}
                        中不存在 <code>{activeItem.workflow.path}</code>，请切换到包含该工作流文件的分支。
                      </div>
                    ) : activeItem.parsed.parseError ? (
                      <div className="p-3 rounded-lg bg-red-950/30 border border-red-800/50 text-[11px] text-red-200">
                        解析 YAML 失败：{activeItem.parsed.parseError}
                      </div>
                    ) : activeItem.workflow.state === "local_only" ? (
                      <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-700/50 text-[11px] text-amber-200">
                        此工作流文件尚未被 GitHub 注册到仓库默认分支中，GitHub API 要求
                        <code>workflow_dispatch</code> 工作流必须先存在于默认分支后才能远程手动触发。
                      </div>
                    ) : !activeItem.parsed.supportsManualDispatch ? (
                      <div className="p-3 rounded-lg bg-[#252526] border border-vscode-border/70 text-[11px] text-vscode-textMuted">
                        该工作流未声明 <code>on.workflow_dispatch</code>，仅支持自动事件触发。
                      </div>
                    ) : activeItem.parsed.inputs.length === 0 ? (
                      <div className="p-3 rounded-lg bg-[#252526] border border-vscode-border/70 text-[11px] text-vscode-textBright">
                        该工作流无需输入额外参数，点击下方按钮即可向{" "}
                        <code className="text-sky-300">{effectiveRef}</code> 分支触发运行。
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="text-[11px] font-semibold text-vscode-textBright">
                          触发参数 (Inputs)
                        </div>
                        {activeItem.parsed.inputs.map((inp) => {
                          const curVal = inputValues[inp.key];
                          const isChangedFromDefault =
                            inp.type === "boolean"
                              ? Boolean(curVal) !== Boolean(inp.defaultValue)
                              : String(curVal ?? "") !== String(inp.defaultValue ?? "");

                          return (
                            <div
                              key={inp.key}
                              className="p-2.5 rounded-lg bg-[#232325] border border-vscode-border/60 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono font-semibold text-xs text-white truncate">
                                    {inp.key}
                                  </span>
                                  {inp.required && (
                                    <span className="text-rose-400 font-bold" title="必填">
                                      *
                                    </span>
                                  )}
                                  <span className="px-1 py-0.2 rounded bg-[#181819] border border-vscode-border/60 text-[9px] font-mono text-vscode-textMuted">
                                    {inp.type}
                                  </span>
                                </div>

                                {isChangedFromDefault && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setInputValues((prev) => ({
                                        ...prev,
                                        [inp.key]:
                                          inp.type === "boolean"
                                            ? Boolean(inp.defaultValue)
                                            : String(inp.defaultValue ?? ""),
                                      }))
                                    }
                                    className="text-[10px] text-vscode-textMuted hover:text-white flex items-center gap-0.5 cursor-pointer"
                                    title="恢复默认值"
                                  >
                                    <RotateCcw className="w-2.5 h-2.5" />
                                    <span>重置</span>
                                  </button>
                                )}
                              </div>

                              {inp.description && (
                                <p className="text-[11px] text-vscode-textMuted leading-relaxed">
                                  {inp.description}
                                </p>
                              )}

                              {inp.type === "choice" ? (
                                <select
                                  value={String(curVal ?? "")}
                                  onChange={(e) =>
                                    setInputValues((prev) => ({
                                      ...prev,
                                      [inp.key]: e.target.value,
                                    }))
                                  }
                                  className="w-full bg-[#141414] border border-vscode-border/80 focus:border-amber-500 rounded px-2.5 py-1.5 text-xs font-mono text-white outline-hidden cursor-pointer"
                                >
                                  {(!inp.hasDefault || !inp.options.includes(String(inp.defaultValue))) && (
                                    <option value="">-- 请选择 --</option>
                                  )}
                                  {inp.options.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                              ) : inp.type === "boolean" ? (
                                <label className="inline-flex items-center gap-2 text-xs text-vscode-textBright cursor-pointer pt-0.5">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(curVal)}
                                    onChange={(e) =>
                                      setInputValues((prev) => ({
                                        ...prev,
                                        [inp.key]: e.target.checked,
                                      }))
                                    }
                                    className="accent-amber-500 rounded cursor-pointer"
                                  />
                                  <span className="font-mono text-[11px]">
                                    {Boolean(curVal) ? "true" : "false"}
                                  </span>
                                </label>
                              ) : (
                                <input
                                  type={inp.type === "number" ? "number" : "text"}
                                  value={String(curVal ?? "")}
                                  onChange={(e) =>
                                    setInputValues((prev) => ({
                                      ...prev,
                                      [inp.key]: e.target.value,
                                    }))
                                  }
                                  placeholder={
                                    inp.hasDefault && String(inp.defaultValue) !== ""
                                      ? `默认: ${String(inp.defaultValue)}`
                                      : inp.required
                                      ? "必填参数..."
                                      : "可选参数（留空使用默认逻辑）..."
                                  }
                                  className="w-full bg-[#141414] border border-vscode-border/80 focus:border-amber-500 rounded px-2.5 py-1.5 text-xs font-mono text-white placeholder-vscode-textMuted/50 outline-hidden select-text"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Recent Workflow Runs */}
                    <div className="pt-2 border-t border-vscode-border/50 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold text-vscode-textBright">
                            最近运行记录
                          </span>
                          <div className="flex rounded bg-[#141414] border border-vscode-border/60 p-0.5 text-[10px]">
                            <button
                              type="button"
                              onClick={() => setRunsScope("selected")}
                              className={`px-1.5 py-0.5 rounded cursor-pointer transition-colors ${
                                runsScope === "selected"
                                  ? "bg-[#2c2c2e] text-white"
                                  : "text-vscode-textMuted hover:text-white"
                              }`}
                            >
                              当前
                            </button>
                            <button
                              type="button"
                              onClick={() => setRunsScope("all")}
                              className={`px-1.5 py-0.5 rounded cursor-pointer transition-colors ${
                                runsScope === "all"
                                  ? "bg-[#2c2c2e] text-white"
                                  : "text-vscode-textMuted hover:text-white"
                              }`}
                            >
                              全部
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleRefreshRuns}
                          disabled={runsRefreshing}
                          className="text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${runsRefreshing ? "animate-spin" : ""}`}
                          />
                          <span>刷新状态</span>
                        </button>
                      </div>

                      {displayedRuns.length === 0 ? (
                        <div className="py-4 text-center text-[11px] text-vscode-textMuted bg-[#181819] rounded-lg border border-vscode-border/40">
                          暂无最近运行记录
                        </div>
                      ) : (
                        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
                          {displayedRuns.map((run) => (
                            <div
                              key={run.database_id}
                              className="px-2.5 py-2 rounded-lg bg-[#181819] border border-vscode-border/50 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {renderRunStatusBadge(run)}
                                  <span className="text-[11px] text-vscode-textBright font-medium truncate max-w-[240px]">
                                    {run.display_title || run.workflow_name}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 text-[10px] text-vscode-textMuted font-mono">
                                  <span className="text-sky-300/90 truncate max-w-[120px]">
                                    {run.head_branch}
                                  </span>
                                  <span>·</span>
                                  <span>{run.event}</span>
                                  <span>·</span>
                                  <span className="font-sans">
                                    {formatRelativeTime(run.created_at)}
                                  </span>
                                </div>
                              </div>

                              {run.url && (
                                <button
                                  type="button"
                                  onClick={() => openExternalUrl(run.url)}
                                  className="p-1.5 rounded hover:bg-[#2a2a2d] text-vscode-textMuted hover:text-white flex-shrink-0 cursor-pointer transition-colors"
                                  title="在浏览器打开 GitHub Actions 运行详情"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#252526] border-t border-vscode-border flex items-center justify-between gap-2 flex-shrink-0">
          <span className="text-[11px] text-vscode-textMuted font-mono truncate">
            {activeItem
              ? `${activeItem.workflow.path} @ ${effectiveRef || "-"}`
              : ""}
          </span>

          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3f3f42] text-vscode-textBright text-xs font-medium transition-colors cursor-pointer"
            >
              关闭
            </button>

            <button
              type="button"
              onClick={handleTrigger}
              disabled={!canTrigger}
              className="px-4 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
            >
              {workflowTriggering ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>
                {workflowTriggering
                  ? "触发中..."
                  : needsPushOnSelectedBranch && autoPush
                  ? "Push 并触发 Run"
                  : "触发 Run"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
