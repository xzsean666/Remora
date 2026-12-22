import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSearchRegex, applyTextReplacement } from "../searchStore";
import { useEditorStore } from "../editorStore";
import { DEFAULT_USER_SETTINGS, useSettingsStore } from "../settingsStore";
import { isWindowForeground, useWindowActivityStore } from "../windowActivityStore";
import {
  getOverviewPollIntervalMs,
  OVERVIEW_FOREGROUND_POLL_MS,
  OVERVIEW_MODAL_POLL_MS,
  OVERVIEW_UNFOCUSED_POLL_MS,
  useServerOverviewStore,
} from "../serverOverviewStore";
import {
  getSavedMergeTargetBranch,
  getSavedPrTargetBase,
  saveMergeTargetBranch,
  savePrTargetBase,
  useGitStore,
} from "../gitStore";
import { useLayoutStore } from "../layoutStore";
import { useTerminalStore } from "../terminalStore";
import { getVisibleTreePaths } from "../../components/Sidebar/ProjectExplorer/ProjectExplorer";

const { customInvokeOverride } = vi.hoisted(() => ({
  customInvokeOverride: {
    fn: null as ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null,
  },
}));

vi.mock("../../utils/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/tauriBridge")>();
  return {
    ...actual,
    safeInvoke: async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      if (customInvokeOverride.fn) {
        return (await customInvokeOverride.fn(cmd, args)) as T;
      }
      return actual.safeInvoke<T>(cmd, args);
    },
    gitSyncMergeBranch: async (serverId: string, repoPath: string, targetBranch: string) => {
      if (customInvokeOverride.fn) {
        return (await customInvokeOverride.fn("git_sync_merge_branch", {
          serverId,
          repoPath,
          targetBranch,
        })) as ReturnType<typeof actual.gitSyncMergeBranch> extends Promise<infer R> ? R : never;
      }
      return actual.gitSyncMergeBranch(serverId, repoPath, targetBranch);
    },
  };
});

vi.mock("../../utils/clipboard", () => ({
  showClipboardToast: vi.fn(),
}));

describe("searchStore helpers", () => {
  it("builds literal, case-sensitive, whole-word, and regex matchers", () => {
    const r1 = buildSearchRegex("foo.bar", {
      isCaseSensitive: false,
      isWholeWord: false,
      isRegex: false,
    });
    expect("fooXbar foo.bar FOO.BAR".match(r1)).toEqual(["foo.bar", "FOO.BAR"]);

    const r2 = buildSearchRegex("cat", {
      isCaseSensitive: true,
      isWholeWord: true,
      isRegex: false,
    });
    expect("cat scatter Cat cat".match(r2)).toEqual(["cat", "cat"]);
  });

  it("treats literal replacement $ literally while allowing regex capture groups", () => {
    const litRegex = buildSearchRegex("PRICE", {
      isCaseSensitive: true,
      isWholeWord: false,
      isRegex: false,
    });
    const litRes = applyTextReplacement("cost=PRICE; max=PRICE", litRegex, "$100", false);
    expect(litRes).toEqual({ next: "cost=$100; max=$100", count: 2 });

    const rxRegex = buildSearchRegex("user_(\\w+)", {
      isCaseSensitive: true,
      isWholeWord: false,
      isRegex: true,
    });
    const rxRes = applyTextReplacement("hello user_alice and user_bob", rxRegex, "member:$1", true);
    expect(rxRes).toEqual({ next: "hello member:alice and member:bob", count: 2 });
  });
});

describe("settingsStore", () => {
  beforeEach(async () => {
    localStorage.clear();
    await useSettingsStore.getState().resetSettings();
  });

  it("clamps invalid bounds and persists updates to localStorage", async () => {
    await useSettingsStore.getState().updateSettings({
      editorFontSize: 99,
      terminalFontSize: 2,
      editorTabSize: 4,
      terminalScrollback: 100000,
      editorWordWrap: true,
      terminalCursorStyle: "underline",
      terminalCursorBlink: false,
    });

    const st = useSettingsStore.getState();
    expect(st.editorFontSize).toBe(22);
    expect(st.terminalFontSize).toBe(10);
    expect(st.editorTabSize).toBe(4);
    expect(st.terminalScrollback).toBe(50000);
    expect(st.editorWordWrap).toBe(true);
    expect(st.terminalCursorStyle).toBe("underline");
    expect(st.terminalCursorBlink).toBe(false);

    const stored = JSON.parse(localStorage.getItem("remora_user_settings_v1") || "{}");
    expect(stored.editorFontSize).toBe(22);
    expect(stored.terminalCursorBlink).toBe(false);

    await st.resetSettings();
    expect(useSettingsStore.getState().editorFontSize).toBe(DEFAULT_USER_SETTINGS.editorFontSize);
    expect(useSettingsStore.getState().terminalCursorBlink).toBe(true);
  });
});

describe("editorStore multi-server isolation & diff/lineEnding", () => {
  beforeEach(() => {
    useEditorStore.getState().forceCloseAllTabs();
  });

  it("opens diff tabs, tracks cursor, converts line endings, and manages splitTabKey", async () => {
    const store = useEditorStore.getState();
    store.openDiffTab({
      serverId: "srv-1",
      path: "src/app.ts",
      name: "app.ts",
      original: "const a = 1;\n",
      modified: "const a = 2;\n",
      originalLabel: "HEAD",
      modifiedLabel: "Working Tree",
    });

    const afterDiff = useEditorStore.getState();
    expect(afterDiff.tabs).toHaveLength(1);
    expect(afterDiff.tabs[0].fileType).toBe("diff");
    expect(afterDiff.activeTabKey).toBe("srv-1::diff://src/app.ts");

    // Seed two regular tabs with identical path on different servers
    useEditorStore.setState((s) => ({
      tabs: [
        ...s.tabs,
        {
          serverId: "srv-1",
          path: "/etc/hosts",
          name: "hosts",
          content: "127.0.0.1 localhost\n",
          savedContent: "127.0.0.1 localhost\n",
          mtime: 100,
          isDirty: false,
          isPreview: false,
          fileType: "text",
          lineEnding: "LF",
        },
        {
          serverId: "srv-2",
          path: "/etc/hosts",
          name: "hosts",
          content: "127.0.0.1 remote2\n",
          savedContent: "127.0.0.1 remote2\n",
          mtime: 200,
          isDirty: false,
          isPreview: false,
          fileType: "text",
          lineEnding: "LF",
        },
      ],
      activeTabKey: "srv-1::/etc/hosts",
      activeTabPath: "/etc/hosts",
      activeTabServerId: "srv-1",
    }));

    useEditorStore.getState().toggleLineEnding("srv-2::/etc/hosts");
    const tabsAfterToggle = useEditorStore.getState().tabs;
    const srv1Hosts = tabsAfterToggle.find((t) => t.serverId === "srv-1" && t.path === "/etc/hosts");
    const srv2Hosts = tabsAfterToggle.find((t) => t.serverId === "srv-2" && t.path === "/etc/hosts");
    expect(srv1Hosts?.lineEnding).toBe("LF");
    expect(srv2Hosts?.lineEnding).toBe("CRLF");
    expect(srv2Hosts?.isDirty).toBe(true);

    useEditorStore.getState().setSplitTabKey("srv-2::/etc/hosts");
    expect(useEditorStore.getState().splitTabKey).toBe("srv-2::/etc/hosts");

    useEditorStore.getState().closeTab("srv-2::/etc/hosts");
    expect(useEditorStore.getState().pendingClosePrompt).not.toBeNull();
    await useEditorStore.getState().resolveClosePrompt("discard");
    expect(useEditorStore.getState().splitTabKey).toBeNull();
    expect(useEditorStore.getState().tabs.some((t) => t.serverId === "srv-1" && t.path === "/etc/hosts")).toBe(true);
    expect(useEditorStore.getState().tabs.some((t) => t.serverId === "srv-2" && t.path === "/etc/hosts")).toBe(false);
  });

  it("refreshes clean open tabs when remote file changes and opens conflict modal for dirty tabs", async () => {
    customInvokeOverride.fn = null;
    useEditorStore.setState({
      tabs: [
        {
          serverId: "srv-1",
          path: "/app/main.ts",
          name: "main.ts",
          content: "const v = 1;\n",
          savedContent: "const v = 1;\n",
          mtime: 1000,
          fileSize: 13,
          isDirty: false,
          isPreview: true,
          fileType: "text",
          lineEnding: "LF",
        },
      ],
      activeTabKey: "srv-1::/app/main.ts",
      activeTabPath: "/app/main.ts",
      activeTabServerId: "srv-1",
      conflictInfo: null,
    });

    // 1. Clean tab with unchanged mtime & size skips remote read on non-forced check
    let readCalled = 0;
    customInvokeOverride.fn = async (cmd) => {
      if (cmd === "sftp_stat") {
        return { name: "main.ts", path: "/app/main.ts", is_dir: false, is_symlink: false, size: 13, mtime: 1000 };
      }
      if (cmd === "sftp_read_file") {
        readCalled += 1;
        return { content: "const v = 1;\n", mtime: 1000, size: 13 };
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };
    await useEditorStore.getState().reloadTab("/app/main.ts", "srv-1", { force: false, silent: true });
    expect(readCalled).toBe(0);

    // 2. Forced double-click refresh updates content & mtime when remote changed (even within same second)
    customInvokeOverride.fn = async (cmd) => {
      if (cmd === "sftp_read_file") {
        readCalled += 1;
        return { content: "const v = 2;\n", mtime: 1005, size: 13 };
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };
    const refreshed = await useEditorStore.getState().reloadTab("/app/main.ts", "srv-1", { force: true });
    expect(refreshed).toBe(true);
    expect(readCalled).toBe(1);
    const updatedTab = useEditorStore.getState().tabs[0];
    expect(updatedTab.content).toBe("const v = 2;\n");
    expect(updatedTab.savedContent).toBe("const v = 2;\n");
    expect(updatedTab.mtime).toBe(1005);
    expect(updatedTab.isDirty).toBe(false);

    // 3. Dirty tab forced refresh detects external remote update and opens ConflictModal instead of overwriting
    useEditorStore.getState().updateContent("/app/main.ts", "const v = 999;\n", "srv-1");
    customInvokeOverride.fn = async (cmd) => {
      if (cmd === "sftp_read_file") {
        return { content: "const v = 3;\n", mtime: 1010, size: 13 };
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };
    const dirtyRes = await useEditorStore.getState().reloadTab("/app/main.ts", "srv-1", { force: true });
    expect(dirtyRes).toBe(false);
    expect(useEditorStore.getState().tabs[0].content).toBe("const v = 999;\n");
    expect(useEditorStore.getState().conflictInfo).toMatchObject({
      serverId: "srv-1",
      path: "/app/main.ts",
      remoteContent: "const v = 3;\n",
      localContent: "const v = 999;\n",
    });

    customInvokeOverride.fn = null;
  });
});

describe("ProjectExplorer getVisibleTreePaths", () => {
  const tree = {
    "/app": [
      { name: "src", path: "/app/src", is_dir: true },
      { name: "README.md", path: "/app/README.md", is_dir: false },
    ],
    "/app/src": [
      { name: "index.ts", path: "/app/src/index.ts", is_dir: false },
      { name: "utils.ts", path: "/app/src/utils.ts", is_dir: false },
    ],
  };

  it("shows collapsed root entries and reveals children when expanded", () => {
    expect(getVisibleTreePaths("/app", tree, [])).toEqual(["/app/src", "/app/README.md"]);
    expect(getVisibleTreePaths("/app", tree, ["/app/src"])).toEqual([
      "/app/src",
      "/app/src/index.ts",
      "/app/src/utils.ts",
      "/app/README.md",
    ]);
  });

  it("auto-expands matching directories when filterQuery matches nested file", () => {
    expect(getVisibleTreePaths("/app", tree, [], "utils")).toEqual([
      "/app/src",
      "/app/src/utils.ts",
    ]);
  });
});

describe("gitStore PR target base persistence", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists and retrieves target base branch per server, repo, and source branch", () => {
    expect(getSavedPrTargetBase("srv-1", "/repo", "feat/login")).toBeNull();

    savePrTargetBase("srv-1", "/repo", "feat/login", "develop");
    savePrTargetBase("srv-1", "/repo", "feat/pay", "release/v2");

    expect(getSavedPrTargetBase("srv-1", "/repo", "feat/login")).toBe("develop");
    expect(getSavedPrTargetBase("srv-1", "/repo", "feat/pay")).toBe("release/v2");
    expect(getSavedPrTargetBase("srv-2", "/repo", "feat/login")).toBeNull();

    // Ignoring self-targeting branch
    savePrTargetBase("srv-1", "/repo", "feat/login", "feat/login");
    expect(getSavedPrTargetBase("srv-1", "/repo", "feat/login")).toBe("develop");
  });
});

describe("layoutStore new window initialization", () => {
  beforeEach(() => {
    customInvokeOverride.fn = null;
    useLayoutStore.setState({
      sidebarWidth: 260,
      terminalHeight: 240,
      isSidebarOpen: true,
      isTerminalOpen: true,
      isEditorOpen: true,
      activeSidebarTab: "explorer",
    });
  });

  it("forces explorer sidebar and collapsed terminal for auxiliary windows even when git is saved", async () => {
    customInvokeOverride.fn = async (cmd) => {
      if (cmd === "get_layout_preferences") {
        return {
          sidebar_width: 320,
          terminal_height: 280,
          sidebar_visible: false,
          terminal_visible: true,
          editor_visible: true,
          active_sidebar_tab: "git",
        };
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };

    await useLayoutStore.getState().initFromPreferences({ isAuxiliary: true });
    const auxState = useLayoutStore.getState();
    expect(auxState.activeSidebarTab).toBe("explorer");
    expect(auxState.isSidebarOpen).toBe(true);
    expect(auxState.isTerminalOpen).toBe(false);
    expect(auxState.sidebarWidth).toBe(320);

    await useLayoutStore.getState().initFromPreferences({ isAuxiliary: false });
    const mainState = useLayoutStore.getState();
    expect(mainState.activeSidebarTab).toBe("git");
    expect(mainState.isSidebarOpen).toBe(false);
    expect(mainState.isTerminalOpen).toBe(true);

    customInvokeOverride.fn = null;
  });
});

describe("gitStore PR submit/close lifecycle locks", () => {
  it("keeps prSubmitting true until status and preview refreshes complete, and tracks prClosing for closePr", async () => {
    const originalFetchStatus = useGitStore.getState().fetchStatus;
    const originalFetchPrPreview = useGitStore.getState().fetchPrPreview;

    let resolveStatus!: () => void;
    let resolvePreview!: () => void;
    const statusGate = new Promise<void>((r) => {
      resolveStatus = r;
    });
    const previewGate = new Promise<void>((r) => {
      resolvePreview = r;
    });

    useGitStore.setState({
      fetchStatus: async () => {
        await statusGate;
      },
      fetchPrPreview: async () => {
        await previewGate;
        return null;
      },
      prSubmitting: false,
      prClosing: false,
    });

    const submitPromise = useGitStore.getState().submitPr({
      serverId: "srv-1",
      repoPath: "/repo",
      baseBranch: "main",
      title: "feat: test",
      body: "body",
    });

    // Wait a tick for mock ghCreateOrUpdatePr to finish and enter fetchStatus
    await new Promise((r) => setTimeout(r, 10));
    expect(useGitStore.getState().prSubmitting).toBe(true);

    resolveStatus();
    await new Promise((r) => setTimeout(r, 10));
    // Must STILL be true while fetchPrPreview is running
    expect(useGitStore.getState().prSubmitting).toBe(true);

    resolvePreview();
    const submitRes = await submitPromise;
    expect(submitRes.action).toBe("created");
    expect(useGitStore.getState().prSubmitting).toBe(false);

    // Test closePr lock lifecycle as well
    let resolveCloseStatus!: () => void;
    const closeStatusGate = new Promise<void>((r) => {
      resolveCloseStatus = r;
    });
    useGitStore.setState({
      fetchStatus: async () => {
        await closeStatusGate;
      },
      fetchPrPreview: async () => null,
    });

    const closePromise = useGitStore.getState().closePr({
      serverId: "srv-1",
      repoPath: "/repo",
      prNumber: 8,
      baseBranch: "main",
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(useGitStore.getState().prClosing).toBe(true);

    resolveCloseStatus();
    const closeRes = await closePromise;
    expect(closeRes.action).toBe("closed");
    expect(closeRes.pr.number).toBe(8);
    expect(useGitStore.getState().prClosing).toBe(false);

    useGitStore.setState({
      fetchStatus: originalFetchStatus,
      fetchPrPreview: originalFetchPrPreview,
    });
  });

  it("syncMergeBranch persists target branch, refreshes status, and surfaces rolled-back conflicts", async () => {
    localStorage.clear();
    const originalFetchStatus = useGitStore.getState().fetchStatus;
    let statusRefreshed = false;

    useGitStore.setState({
      currentBranch: "feat/demo",
      fetchStatus: async () => {
        statusRefreshed = true;
      },
      lastSyncMergeResult: null,
      isSyncMerging: false,
      syncMergeError: null,
    });

    // 1) Successful merge
    const merged = await useGitStore
      .getState()
      .syncMergeBranch("srv-1", "/repo", "origin/main");
    expect(merged.success).toBe(true);
    expect(statusRefreshed).toBe(true);
    expect(useGitStore.getState().isSyncMerging).toBe(false);
    expect(getSavedMergeTargetBranch("srv-1", "/repo", "feat/demo")).toBe("origin/main");

    // 2) Conflict rolled back result
    statusRefreshed = false;
    customInvokeOverride.fn = async (cmd) => {
      if (cmd === "git_sync_merge_branch") {
        return {
          success: false,
          status: "conflict_rolled_back",
          current_branch: "feat/demo",
          target_branch: "origin/develop",
          resolved_target_ref: "origin/develop",
          pulled: true,
          pull_skipped_reason: null,
          fetched: true,
          rolled_back: true,
          conflict_files: [{ path: "src/App.tsx", code: "UU" }],
          conflict_details: "@@@ FILE: src/App.tsx @@@\n12:<<<<<<< HEAD",
          message: "合并 origin/develop 时检测到冲突，已自动回滚",
          output: "CONFLICT (content): Merge conflict in src/App.tsx",
        };
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };

    saveMergeTargetBranch("srv-1", "/repo", "feat/demo", "origin/develop");
    const conflictRes = await useGitStore
      .getState()
      .syncMergeBranch("srv-1", "/repo", "origin/develop");
    expect(conflictRes.success).toBe(false);
    expect(conflictRes.rolled_back).toBe(true);
    expect(conflictRes.conflict_files).toEqual([{ path: "src/App.tsx", code: "UU" }]);
    expect(statusRefreshed).toBe(true);
    expect(useGitStore.getState().lastSyncMergeResult?.status).toBe("conflict_rolled_back");

    useGitStore.getState().clearSyncMergeResult();
    expect(useGitStore.getState().lastSyncMergeResult).toBeNull();

    customInvokeOverride.fn = null;
    useGitStore.setState({ fetchStatus: originalFetchStatus });
  });

  it("fetchOpenPrs, fetchPrDetail, submitPrReview, and mergePr manage loading locks and refresh state", async () => {
    const originalFetchStatus = useGitStore.getState().fetchStatus;
    let statusRefreshed = false;

    useGitStore.setState({
      activeRepoKey: "srv-1::/repo",
      fetchStatus: async () => {
        statusRefreshed = true;
      },
      openPrs: [],
      selectedOpenPrNumber: null,
      prDetail: null,
      prReviewSubmitting: false,
      prMerging: false,
    });

    const listRes = await useGitStore.getState().fetchOpenPrs("srv-1", "/repo");
    expect(listRes?.prs.length).toBeGreaterThan(0);
    expect(useGitStore.getState().openPrs.length).toBeGreaterThan(0);

    const targetPrNum = listRes!.prs[0].number;
    const detail = await useGitStore.getState().fetchPrDetail("srv-1", "/repo", targetPrNum);
    expect(detail?.summary.number).toBe(targetPrNum);
    expect(useGitStore.getState().selectedOpenPrNumber).toBe(targetPrNum);
    expect(detail?.review_threads.length).toBeGreaterThan(0);

    const firstThreadId = detail!.review_threads[0].id;
    const replyRes = await useGitStore.getState().replyPrReviewThread({
      serverId: "srv-1",
      repoPath: "/repo",
      threadId: firstThreadId,
      body: "已补充空值守卫",
    });
    expect(replyRes.comment.body).toBe("已补充空值守卫");
    expect(
      useGitStore.getState().prDetail?.review_threads[0].comments.some(
        (c) => c.body === "已补充空值守卫"
      )
    ).toBe(true);

    const resolveRes = await useGitStore.getState().resolvePrReviewThread({
      serverId: "srv-1",
      repoPath: "/repo",
      threadId: firstThreadId,
      resolved: true,
    });
    expect(resolveRes.is_resolved).toBe(true);
    expect(useGitStore.getState().prDetail?.review_threads[0].is_resolved).toBe(true);

    const reviewRes = await useGitStore.getState().submitPrReview({
      serverId: "srv-1",
      repoPath: "/repo",
      prNumber: targetPrNum,
      event: "approve",
      body: "LGTM!",
    });
    expect(reviewRes.event).toBe("approve");
    expect(useGitStore.getState().prReviewSubmitting).toBe(false);

    const mergeRes = await useGitStore.getState().mergePr({
      serverId: "srv-1",
      repoPath: "/repo",
      prNumber: targetPrNum,
      method: "squash",
      deleteBranch: true,
    });
    expect(mergeRes.method).toBe("squash");
    expect(mergeRes.pr?.state).toBe("MERGED");
    expect(statusRefreshed).toBe(true);
    expect(useGitStore.getState().prMerging).toBe(false);

    useGitStore.getState().clearOpenPrReviewState();
    expect(useGitStore.getState().openPrs).toEqual([]);
    expect(useGitStore.getState().prDetail).toBeNull();

    useGitStore.setState({ fetchStatus: originalFetchStatus });
  });
});

describe("windowActivityStore & adaptive serverOverviewStore polling", () => {
  beforeEach(() => {
    useWindowActivityStore.getState().resetWindowActivity();
    useServerOverviewStore.getState().reset();
  });

  it("tracks foreground state and toggles data-window-background attribute", () => {
    const act = useWindowActivityStore.getState();
    expect(isWindowForeground(act)).toBe(true);
    expect(document.documentElement.getAttribute("data-window-background")).toBeNull();

    act.setWindowMinimized(true);
    expect(isWindowForeground(useWindowActivityStore.getState())).toBe(false);
    expect(document.documentElement.getAttribute("data-window-background")).toBe("true");

    act.setWindowMinimized(false);
    expect(isWindowForeground(useWindowActivityStore.getState())).toBe(true);
    expect(document.documentElement.getAttribute("data-window-background")).toBeNull();

    act.setPageVisible(false);
    expect(isWindowForeground(useWindowActivityStore.getState())).toBe(false);
    expect(document.documentElement.getAttribute("data-window-background")).toBe("true");
  });

  it("computes adaptive polling intervals based on modal, focus, and minimized state", () => {
    expect(
      getOverviewPollIntervalMs(true, {
        isWindowFocused: true,
        isWindowMinimized: false,
        isPageVisible: true,
      })
    ).toBe(OVERVIEW_MODAL_POLL_MS);

    expect(
      getOverviewPollIntervalMs(false, {
        isWindowFocused: true,
        isWindowMinimized: false,
        isPageVisible: true,
      })
    ).toBe(OVERVIEW_FOREGROUND_POLL_MS);

    expect(
      getOverviewPollIntervalMs(false, {
        isWindowFocused: false,
        isWindowMinimized: false,
        isPageVisible: true,
      })
    ).toBe(OVERVIEW_UNFOCUSED_POLL_MS);

    expect(
      getOverviewPollIntervalMs(true, {
        isWindowFocused: true,
        isWindowMinimized: true,
        isPageVisible: true,
      })
    ).toBeNull();
  });

  it("pauses overview polling when minimized and resumes with refresh on restore", async () => {
    vi.useFakeTimers();
    const originalFetch = useServerOverviewStore.getState().fetchOverview;
    const fetchSpy = vi.fn(async () => {
      useServerOverviewStore.setState({ lastUpdated: Date.now() });
    });
    useServerOverviewStore.setState({ fetchOverview: fetchSpy });

    try {
      useServerOverviewStore.getState().startPolling("srv-1");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Minimize: advancing time must not trigger background polling
      useWindowActivityStore.getState().setWindowMinimized(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Restore after > 5s stale window triggers immediate refresh + resumes 15s polling
      useWindowActivityStore.getState().setWindowMinimized(false);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(OVERVIEW_FOREGROUND_POLL_MS);
      expect(fetchSpy).toHaveBeenCalledTimes(3);

      // Opening modal switches to 5s polling
      useServerOverviewStore.getState().setIsModalOpen(true);
      await vi.advanceTimersByTimeAsync(OVERVIEW_MODAL_POLL_MS);
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    } finally {
      useServerOverviewStore.getState().stopPolling();
      useServerOverviewStore.setState({ fetchOverview: originalFetch });
      vi.useRealTimers();
    }
  });
});

describe("terminalStore closeAllTmuxTerminals", () => {
  beforeEach(() => {
    customInvokeOverride.fn = null;
    useTerminalStore.setState({
      sessions: [],
      activeSessionId: null,
      splitSessionId: null,
    });
  });

  it("closes only tmux terminals for the target server and clears active/split references", async () => {
    const closedBackendIds: string[] = [];
    customInvokeOverride.fn = async (cmd, args) => {
      if (cmd === "terminal_close") {
        closedBackendIds.push(String(args?.sessionId));
        return undefined;
      }
      throw new Error(`Unexpected cmd: ${cmd}`);
    };

    useTerminalStore.setState({
      sessions: [
        {
          id: "t-srv1-normal",
          title: "Terminal 1",
          serverId: "srv-1",
          status: "connected",
          backendSessionId: "b-normal-1",
        },
        {
          id: "t-srv1-tmux-a",
          title: "dev (tmux) [srv-1]",
          serverId: "srv-1",
          status: "connected",
          backendSessionId: "b-tmux-a",
          tmuxSessionName: "dev",
        },
        {
          id: "t-srv1-tmux-b",
          title: "build (tmux) [srv-1]",
          serverId: "srv-1",
          status: "disconnected",
          backendSessionId: "b-tmux-b",
        },
        {
          id: "t-srv2-tmux",
          title: "train (tmux) [srv-2]",
          serverId: "srv-2",
          status: "connected",
          backendSessionId: "b-tmux-2",
          tmuxSessionName: "train",
        },
      ],
      activeSessionId: "t-srv1-tmux-a",
      splitSessionId: "t-srv1-tmux-b",
    });

    useTerminalStore.getState().closeAllTmuxTerminals("srv-1");
    await Promise.resolve();

    const state = useTerminalStore.getState();
    expect(state.sessions.map((s) => s.id)).toEqual(["t-srv1-normal", "t-srv2-tmux"]);
    expect(state.activeSessionId).toBe("t-srv2-tmux");
    expect(state.splitSessionId).toBeNull();
    expect(closedBackendIds.sort()).toEqual(["b-tmux-a", "b-tmux-b"]);

    customInvokeOverride.fn = null;
  });
});
