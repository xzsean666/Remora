import { create } from "zustand";
import {
  safeInvoke as invoke,
  isRunningInTauri,
  formatErrorMessage,
  isImageFilePath,
  isMarkdownFilePath,
  isPdfFilePath,
  isCsvFilePath,
  isParquetFilePath,
  type ReadBinaryFileResponse,
} from "../utils/tauriBridge";
import { clearEditorCache, getTabKey } from "../utils/editorCache";
import { showClipboardToast } from "../utils/clipboard";
import { convertLineEnding, detectLineEnding, trimTrailingWhitespace, type LineEnding } from "../utils/lineEnding";
import { extractSymbolsFromText, type SymbolOutlineItem } from "../utils/outline";
import { useLayoutStore } from "./layoutStore";
import { useSettingsStore } from "./settingsStore";

export interface EditorTab {
  serverId: string;
  path: string;
  name: string;
  content: string;
  savedContent: string;
  mtime: number;
  isDirty: boolean;
  isPreview: boolean;
  cursor?: { line: number; ch: number; selectionLen?: number };
  targetPosition?: { line: number; ch?: number };
  fileType?: "text" | "image" | "markdown" | "pdf" | "csv" | "parquet" | "diff";
  imageDataUrl?: string;
  binaryBase64?: string;
  binaryBytes?: Uint8Array;
  mimeType?: string;
  fileSize?: number;
  svgSource?: string;
  viewMode?: "preview" | "source" | "split" | "grid";
  lossyEncoding?: boolean;
  lineEnding?: LineEnding;
  symbols?: SymbolOutlineItem[];
  diffData?: {
    original: string;
    modified: string;
    originalLabel?: string;
    modifiedLabel?: string;
  };
}

export interface ConflictInfo {
  serverId: string;
  path: string;
  expectedMtime: number;
  message: string;
  remoteContent?: string;
  localContent?: string;
}

export interface PendingClosePrompt {
  dirtyTabs: EditorTab[];
  title: string;
  description: string;
  onProceed?: () => void;
  resolve: (proceed: boolean) => void;
}

const savingTabKeys = new Set<string>();
const reloadingTabKeys = new Set<string>();

interface ReadFileResponse {
  content: string;
  mtime: number;
  size: number;
  lossy_encoding?: boolean;
}

interface WriteFileResponse {
  success: boolean;
  new_mtime: number;
}

type FetchedTabPayload = Omit<
  EditorTab,
  "serverId" | "path" | "name" | "isDirty" | "isPreview" | "cursor" | "targetPosition" | "diffData"
>;

async function fetchTabPayload(serverId: string, path: string): Promise<FetchedTabPayload> {
  const isImg = isImageFilePath(path);
  const isMd = isMarkdownFilePath(path);
  const isPdf = isPdfFilePath(path);
  const isParquet = isParquetFilePath(path);
  const isCsv = isCsvFilePath(path);

  if (isImg) {
    const res = await invoke<ReadBinaryFileResponse>("sftp_read_binary_file", {
      serverId,
      path,
    });
    const dataUrl = `data:${res.mime_type};base64,${res.data_base64}`;
    let svgSource: string | undefined;
    if (res.mime_type.includes("svg") || path.toLowerCase().endsWith(".svg")) {
      try {
        const binString = atob(res.data_base64);
        const bytes = Uint8Array.from(binString, (m) => m.charCodeAt(0));
        svgSource = new TextDecoder().decode(bytes);
      } catch {
        svgSource = undefined;
      }
    }

    return {
      content: svgSource || "",
      savedContent: svgSource || "",
      mtime: res.mtime,
      fileType: "image",
      imageDataUrl: dataUrl,
      mimeType: res.mime_type,
      fileSize: res.size,
      svgSource,
      viewMode: "preview",
    };
  }

  if (isPdf) {
    if (isRunningInTauri()) {
      const [rawBuf, meta] = await Promise.all([
        invoke<ArrayBuffer>("sftp_read_binary_raw", { serverId, path }),
        invoke<{ mtime: number; size: number }>("sftp_stat", { serverId, path }),
      ]);
      return {
        content: "",
        savedContent: "",
        mtime: meta.mtime,
        fileType: "pdf",
        binaryBytes: new Uint8Array(rawBuf),
        mimeType: "application/pdf",
        fileSize: meta.size,
        viewMode: "preview",
      };
    }
    const res = await invoke<ReadBinaryFileResponse>("sftp_read_binary_file", {
      serverId,
      path,
    });
    return {
      content: "",
      savedContent: "",
      mtime: res.mtime,
      fileType: "pdf",
      binaryBase64: res.data_base64,
      mimeType: "application/pdf",
      fileSize: res.size,
      viewMode: "preview",
    };
  }

  if (isParquet) {
    if (isRunningInTauri()) {
      const [rawBuf, meta] = await Promise.all([
        invoke<ArrayBuffer>("sftp_read_binary_raw", { serverId, path }),
        invoke<{ mtime: number; size: number }>("sftp_stat", { serverId, path }),
      ]);
      return {
        content: "",
        savedContent: "",
        mtime: meta.mtime,
        fileType: "parquet",
        binaryBytes: new Uint8Array(rawBuf),
        mimeType: "application/vnd.apache.parquet",
        fileSize: meta.size,
        viewMode: "grid",
      };
    }
    const res = await invoke<ReadBinaryFileResponse>("sftp_read_binary_file", {
      serverId,
      path,
    });
    return {
      content: "",
      savedContent: "",
      mtime: res.mtime,
      fileType: "parquet",
      binaryBase64: res.data_base64,
      mimeType: "application/vnd.apache.parquet",
      fileSize: res.size,
      viewMode: "grid",
    };
  }

  const res = await invoke<ReadFileResponse>("sftp_read_file", {
    serverId,
    path,
  });

  if (isCsv) {
    return {
      content: res.content,
      savedContent: res.content,
      mtime: res.mtime,
      fileType: "csv",
      fileSize: res.size,
      lossyEncoding: res.lossy_encoding,
      lineEnding: detectLineEnding(res.content),
      viewMode: "grid",
    };
  }

  if (isMd) {
    return {
      content: res.content,
      savedContent: res.content,
      mtime: res.mtime,
      fileType: "markdown",
      fileSize: res.size,
      lossyEncoding: res.lossy_encoding,
      lineEnding: detectLineEnding(res.content),
      symbols: extractSymbolsFromText(res.content, path),
      viewMode: "preview",
    };
  }

  return {
    content: res.content,
    savedContent: res.content,
    mtime: res.mtime,
    fileType: "text",
    fileSize: res.size,
    lossyEncoding: res.lossy_encoding,
    lineEnding: detectLineEnding(res.content),
    symbols: extractSymbolsFromText(res.content, path),
  };
}

function isSameTab(
  tab: EditorTab,
  keyOrPath: string,
  serverId?: string,
  fallbackActiveKey?: string | null
): boolean {
  if (serverId !== undefined) {
    return tab.serverId === serverId && tab.path === keyOrPath;
  }
  const tabKey = getTabKey(tab.serverId, tab.path);
  if (tabKey === keyOrPath) return true;
  if (fallbackActiveKey && tabKey === fallbackActiveKey && tab.path === keyOrPath) {
    return true;
  }
  return !keyOrPath.includes("::") && tab.path === keyOrPath;
}

function findTabIndex(
  tabs: EditorTab[],
  keyOrPath: string,
  serverId?: string,
  fallbackActiveKey?: string | null
): number {
  if (serverId !== undefined) {
    return tabs.findIndex((t) => t.serverId === serverId && t.path === keyOrPath);
  }
  const exactKeyIdx = tabs.findIndex((t) => getTabKey(t.serverId, t.path) === keyOrPath);
  if (exactKeyIdx >= 0) return exactKeyIdx;
  if (fallbackActiveKey) {
    const activeMatch = tabs.findIndex(
      (t) => getTabKey(t.serverId, t.path) === fallbackActiveKey && t.path === keyOrPath
    );
    if (activeMatch >= 0) return activeMatch;
  }
  return tabs.findIndex((t) => t.path === keyOrPath);
}

interface EditorState {
  tabs: EditorTab[];
  activeTabPath: string | null;
  activeTabServerId: string | null;
  activeTabKey: string | null;
  splitTabKey: string | null;
  loading: boolean;
  conflictInfo: ConflictInfo | null;
  pendingClosePrompt: PendingClosePrompt | null;

  openFile: (
    serverId: string,
    path: string,
    isPreview?: boolean,
    targetPosition?: { line: number; ch?: number }
  ) => Promise<void>;
  openDiffTab: (params: {
    serverId: string;
    path: string;
    name?: string;
    original: string;
    modified: string;
    originalLabel?: string;
    modifiedLabel?: string;
  }) => void;
  setSplitTabKey: (key: string | null) => void;
  setCursorPos: (pathOrKey: string, cursor: { line: number; ch: number; selectionLen?: number }, serverId?: string) => void;
  setTabSymbols: (pathOrKey: string, symbols: SymbolOutlineItem[], serverId?: string) => void;
  toggleLineEnding: (pathOrKey: string, serverId?: string) => void;
  closeTab: (pathOrKey: string, serverId?: string) => void;
  closeOtherTabs: (pathOrKey: string, serverId?: string) => void;
  closeAllTabs: () => void;
  forceCloseAllTabs: () => void;
  confirmDiscardOrSaveAll: (title?: string, description?: string) => Promise<boolean>;
  resolveClosePrompt: (action: "save" | "discard" | "cancel") => Promise<void>;
  setActiveTab: (pathOrKey: string, serverId?: string) => void;
  reloadTab: (
    pathOrKey: string,
    serverId?: string,
    options?: { force?: boolean; silent?: boolean }
  ) => Promise<boolean>;
  refreshAllCleanTabs: (serverId?: string) => Promise<void>;
  pinTab: (pathOrKey: string, serverId?: string) => void;
  updateContent: (pathOrKey: string, content: string, serverId?: string) => void;
  toggleSvgViewMode: (pathOrKey: string, serverId?: string) => void;
  setMarkdownViewMode: (
    pathOrKey: string,
    mode: "preview" | "source" | "split",
    serverId?: string
  ) => void;
  toggleMarkdownViewMode: (pathOrKey: string, serverId?: string) => void;
  setCsvViewMode: (pathOrKey: string, mode: "grid" | "source", serverId?: string) => void;
  toggleCsvViewMode: (pathOrKey: string, serverId?: string) => void;
  saveActiveFile: () => Promise<boolean>;
  saveFile: (pathOrKey: string, forceOverwrite?: boolean, serverId?: string) => Promise<boolean>;
  resolveConflict: (action: "overwrite" | "reload" | "cancel") => Promise<void>;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  tabs: [],
  activeTabPath: null,
  activeTabServerId: null,
  activeTabKey: null,
  splitTabKey: null,
  loading: false,
  conflictInfo: null,
  pendingClosePrompt: null,

  openFile: async (
    serverId: string,
    path: string,
    isPreview = false,
    targetPosition?: { line: number; ch?: number }
  ) => {
    useLayoutStore.getState().setEditorOpen(true);

    const { tabs } = get();
    const existingIndex = tabs.findIndex(
      (t) => t.serverId === serverId && t.path === path
    );
    const tabKey = getTabKey(serverId, path);

    if (existingIndex >= 0) {
      const updatedTabs = [...tabs];
      const existingTab = { ...updatedTabs[existingIndex] };
      if (!isPreview && existingTab.isPreview) {
        existingTab.isPreview = false;
      }
      if (targetPosition) {
        existingTab.targetPosition = targetPosition;
        if (existingTab.fileType === "markdown") {
          existingTab.viewMode = "source";
        }
      }
      updatedTabs[existingIndex] = existingTab;
      set({
        tabs: updatedTabs,
        activeTabPath: path,
        activeTabServerId: serverId,
        activeTabKey: tabKey,
      });
      if (existingTab.fileType !== "diff" && !existingTab.isDirty) {
        void get().reloadTab(path, serverId, { force: false, silent: true });
      }
      return;
    }

    set({ loading: true });
    try {
      const fileName = path.split("/").filter(Boolean).pop() || path;
      const payload = await fetchTabPayload(serverId, path);
      const effectiveViewMode =
        targetPosition && (payload.fileType === "markdown" || payload.fileType === "csv")
          ? "source"
          : payload.viewMode;

      const newTab: EditorTab = {
        serverId,
        path,
        name: fileName,
        ...payload,
        viewMode: effectiveViewMode,
        isDirty: false,
        isPreview,
        targetPosition,
      };

      const currentTabs = get().tabs;
      let newTabs: EditorTab[];

      if (isPreview) {
        const previewIdx = currentTabs.findIndex((t) => t.isPreview && !t.isDirty);
        if (previewIdx >= 0) {
          const replaced = currentTabs[previewIdx];
          clearEditorCache(getTabKey(replaced.serverId, replaced.path));
          newTabs = [...currentTabs];
          newTabs[previewIdx] = newTab;
        } else {
          newTabs = [...currentTabs, newTab];
        }
      } else {
        newTabs = [...currentTabs, newTab];
      }

      set({
        tabs: newTabs,
        activeTabPath: path,
        activeTabServerId: serverId,
        activeTabKey: tabKey,
        loading: false,
      });
    } catch (err) {
      console.error("Failed to read file via SFTP:", err);
      showClipboardToast(`无法打开文件: ${formatErrorMessage(err)}`, 3500, "error");
      set({ loading: false });
    }
  },

  openDiffTab: ({ serverId, path, name, original, modified, originalLabel, modifiedLabel }) => {
    useLayoutStore.getState().setEditorOpen(true);
    const diffPath = `diff://${path}`;
    const tabKey = getTabKey(serverId, diffPath);
    const fileName = name || `${path.split("/").filter(Boolean).pop() || path} (Diff)`;
    const { tabs } = get();
    const existingIdx = tabs.findIndex((t) => t.serverId === serverId && t.path === diffPath);

    const diffTab: EditorTab = {
      serverId,
      path: diffPath,
      name: fileName,
      content: modified,
      savedContent: modified,
      mtime: Date.now(),
      isDirty: false,
      isPreview: false,
      fileType: "diff",
      viewMode: "split",
      diffData: { original, modified, originalLabel, modifiedLabel },
    };

    const nextTabs = [...tabs];
    if (existingIdx >= 0) {
      nextTabs[existingIdx] = diffTab;
    } else {
      nextTabs.push(diffTab);
    }

    set({
      tabs: nextTabs,
      activeTabPath: diffPath,
      activeTabServerId: serverId,
      activeTabKey: tabKey,
    });
  },

  setSplitTabKey: (key) => set({ splitTabKey: key }),

  setCursorPos: (pathOrKey, cursor, serverId) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        isSameTab(t, pathOrKey, serverId, state.activeTabKey) ? { ...t, cursor } : t
      ),
    }));
  },

  setTabSymbols: (pathOrKey, symbols, serverId) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        isSameTab(t, pathOrKey, serverId, state.activeTabKey) ? { ...t, symbols } : t
      ),
    }));
  },

  toggleLineEnding: (pathOrKey, serverId) => {
    set((state) => ({
      tabs: state.tabs.map((t) => {
        if (!isSameTab(t, pathOrKey, serverId, state.activeTabKey)) return t;
        const nextEnding: LineEnding = t.lineEnding === "CRLF" ? "LF" : "CRLF";
        return {
          ...t,
          lineEnding: nextEnding,
          isDirty: true,
          isPreview: false,
        };
      }),
    }));
  },

  toggleSvgViewMode: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    const newMode = tab.viewMode === "source" ? "preview" : "source";
    const updatedTabs = [...tabs];
    updatedTabs[idx] = { ...tab, viewMode: newMode };
    set({ tabs: updatedTabs });
  },

  setMarkdownViewMode: (
    pathOrKey: string,
    mode: "preview" | "source" | "split",
    serverId?: string
  ) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    const updatedTabs = [...tabs];
    updatedTabs[idx] = { ...tab, viewMode: mode };
    set({ tabs: updatedTabs });
  },

  toggleMarkdownViewMode: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    const newMode = tab.viewMode === "preview" ? "source" : "preview";
    const updatedTabs = [...tabs];
    updatedTabs[idx] = { ...tab, viewMode: newMode };
    set({ tabs: updatedTabs });
  },

  setCsvViewMode: (pathOrKey: string, mode: "grid" | "source", serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    const updatedTabs = [...tabs];
    updatedTabs[idx] = { ...tab, viewMode: mode };
    set({ tabs: updatedTabs });
  },

  toggleCsvViewMode: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    const newMode = tab.viewMode === "grid" ? "source" : "grid";
    const updatedTabs = [...tabs];
    updatedTabs[idx] = { ...tab, viewMode: newMode };
    set({ tabs: updatedTabs });
  },

  closeTab: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const tabIndex = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (tabIndex === -1) return;

    const target = tabs[tabIndex];
    const targetKey = getTabKey(target.serverId, target.path);

    const executeClose = () => {
      const curr = get();
      const idx = curr.tabs.findIndex((t) => getTabKey(t.serverId, t.path) === targetKey);
      if (idx === -1) return;
      clearEditorCache(targetKey);
      const newTabs = curr.tabs.filter((_, i) => i !== idx);
      let nextActiveTab: EditorTab | null = null;

      if (curr.activeTabKey === targetKey) {
        if (newTabs.length > 0) {
          nextActiveTab = idx >= newTabs.length ? newTabs[newTabs.length - 1] : newTabs[idx];
        }
      } else {
        nextActiveTab = newTabs.find((t) => getTabKey(t.serverId, t.path) === curr.activeTabKey) || null;
      }

      set({
        tabs: newTabs,
        activeTabPath: nextActiveTab ? nextActiveTab.path : null,
        activeTabServerId: nextActiveTab ? nextActiveTab.serverId : null,
        activeTabKey: nextActiveTab ? getTabKey(nextActiveTab.serverId, nextActiveTab.path) : null,
        splitTabKey: curr.splitTabKey === targetKey ? null : curr.splitTabKey,
      });
    };

    if (target.isDirty) {
      get().pendingClosePrompt?.resolve(false);
      set({
        pendingClosePrompt: {
          dirtyTabs: [target],
          title: "保存未保存的更改？",
          description: `关闭「${target.name}」前，是否将当前修改保存到远程服务器？`,
          onProceed: executeClose,
          resolve: () => {},
        },
      });
      return;
    }

    executeClose();
  },

  closeOtherTabs: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const keepIdx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (keepIdx === -1) return;
    const keepTab = tabs[keepIdx];
    const keepKey = getTabKey(keepTab.serverId, keepTab.path);
    const others = tabs.filter((_, idx) => idx !== keepIdx);
    const dirtyOthers = others.filter((t) => t.isDirty);

    const executeCloseOthers = () => {
      const curr = get();
      const kept = curr.tabs.find((t) => getTabKey(t.serverId, t.path) === keepKey);
      curr.tabs.forEach((t) => {
        if (getTabKey(t.serverId, t.path) !== keepKey) {
          clearEditorCache(getTabKey(t.serverId, t.path));
        }
      });
      if (!kept) return;
      set({
        tabs: [kept],
        activeTabPath: kept.path,
        activeTabServerId: kept.serverId,
        activeTabKey: keepKey,
        splitTabKey: curr.splitTabKey === keepKey ? keepKey : null,
      });
    };

    if (dirtyOthers.length > 0) {
      get().pendingClosePrompt?.resolve(false);
      set({
        pendingClosePrompt: {
          dirtyTabs: dirtyOthers,
          title: `保存 ${dirtyOthers.length} 个未保存的文件？`,
          description: `关闭其他标签页前，是否先保存这些尚未保存的文件？`,
          onProceed: executeCloseOthers,
          resolve: () => {},
        },
      });
      return;
    }

    executeCloseOthers();
  },

  forceCloseAllTabs: () => {
    clearEditorCache();
    set({
      tabs: [],
      activeTabPath: null,
      activeTabServerId: null,
      activeTabKey: null,
      splitTabKey: null,
    });
  },

  closeAllTabs: () => {
    const { tabs } = get();
    const dirtyTabs = tabs.filter((t) => t.isDirty);
    if (dirtyTabs.length > 0) {
      get().pendingClosePrompt?.resolve(false);
      set({
        pendingClosePrompt: {
          dirtyTabs,
          title: `保存 ${dirtyTabs.length} 个未保存的文件？`,
          description: "关闭全部标签页前，是否先保存这些尚未保存的更改？",
          onProceed: () => get().forceCloseAllTabs(),
          resolve: () => {},
        },
      });
      return;
    }
    get().forceCloseAllTabs();
  },

  confirmDiscardOrSaveAll: (title?: string, description?: string) => {
    const dirtyTabs = get().tabs.filter((t) => t.isDirty);
    if (dirtyTabs.length === 0) {
      return Promise.resolve(true);
    }
    get().pendingClosePrompt?.resolve(false);
    return new Promise<boolean>((resolve) => {
      set({
        pendingClosePrompt: {
          dirtyTabs,
          title: title || `有 ${dirtyTabs.length} 个未保存的文件`,
          description:
            description || "继续操作将关闭当前打开的编辑器标签，是否先保存更改？",
          resolve,
        },
      });
    });
  },

  resolveClosePrompt: async (action: "save" | "discard" | "cancel") => {
    const prompt = get().pendingClosePrompt;
    if (!prompt) return;

    if (action === "cancel") {
      set({ pendingClosePrompt: null });
      prompt.resolve(false);
      return;
    }

    if (action === "discard") {
      set({ pendingClosePrompt: null });
      prompt.onProceed?.();
      prompt.resolve(true);
      return;
    }

    // action === "save"
    for (const tab of prompt.dirtyTabs) {
      const ok = await get().saveFile(tab.path, false, tab.serverId);
      if (!ok) {
        set({ pendingClosePrompt: null });
        prompt.resolve(false);
        return;
      }
    }

    set({ pendingClosePrompt: null });
    prompt.onProceed?.();
    prompt.resolve(true);
  },

  setActiveTab: (pathOrKey: string, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return;
    const tab = tabs[idx];
    set({
      activeTabPath: tab.path,
      activeTabServerId: tab.serverId,
      activeTabKey: getTabKey(tab.serverId, tab.path),
    });
    if (tab.fileType !== "diff" && !tab.isDirty) {
      void get().reloadTab(tab.path, tab.serverId, { force: false, silent: true });
    }
  },

  reloadTab: async (
    pathOrKey: string,
    serverId?: string,
    options: { force?: boolean; silent?: boolean } = {}
  ) => {
    const { force = false, silent = false } = options;
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return false;
    const target = tabs[idx];
    if (target.fileType === "diff") return false;

    const tabKey = getTabKey(target.serverId, target.path);
    if (reloadingTabKeys.has(tabKey) || savingTabKeys.has(tabKey)) return false;

    reloadingTabKeys.add(tabKey);
    const shouldShowSpinner = force && !silent;
    if (shouldShowSpinner) {
      set({ loading: true });
    }

    try {
      // Dirty tabs must never be silently overwritten. On explicit/forced refresh, inspect remote
      // and open the ConflictModal if the remote file actually changed.
      if (target.isDirty) {
        if (!force) return false;
        const canCompareText =
          target.fileType === "text" ||
          target.fileType === "markdown" ||
          target.fileType === "csv" ||
          (target.fileType === "image" && target.viewMode === "source");
        if (canCompareText) {
          const remoteRes = await invoke<ReadFileResponse>("sftp_read_file", {
            serverId: target.serverId,
            path: target.path,
          });
          if (remoteRes.content !== target.savedContent || remoteRes.mtime > target.mtime) {
            set({
              conflictInfo: {
                serverId: target.serverId,
                path: target.path,
                expectedMtime: target.mtime,
                message: "远程文件已被外部修改，请选择保留本地编辑、从远程重载或覆盖远程。",
                remoteContent: remoteRes.content,
                localContent: target.content,
              },
            });
          } else if (!silent) {
            showClipboardToast(`有未保存修改，远程文件未变更: ${target.name}`, 2000, "warning");
          }
        } else {
          const stat = await invoke<{ mtime: number; size: number }>("sftp_stat", {
            serverId: target.serverId,
            path: target.path,
          });
          if (!silent) {
            const changed = stat.mtime !== target.mtime || stat.size !== target.fileSize;
            showClipboardToast(
              changed
                ? `有未保存修改且远程文件已更新: ${target.name}`
                : `有未保存修改，远程文件未变更: ${target.name}`,
              2200,
              "warning"
            );
          }
        }
        return false;
      }

      if (!force) {
        const stat = await invoke<{ mtime: number; size: number }>("sftp_stat", {
          serverId: target.serverId,
          path: target.path,
        });
        const latestBeforeFetch = get().tabs.find(
          (t) => getTabKey(t.serverId, t.path) === tabKey
        );
        if (!latestBeforeFetch || latestBeforeFetch.isDirty) return false;
        const sameMtime = stat.mtime === latestBeforeFetch.mtime;
        const sameSize =
          latestBeforeFetch.fileSize === undefined || stat.size === latestBeforeFetch.fileSize;
        if (sameMtime && sameSize) {
          return true;
        }
      }

      const payload = await fetchTabPayload(target.serverId, target.path);
      const latest = get().tabs.find((t) => getTabKey(t.serverId, t.path) === tabKey);
      if (!latest) return false;

      if (latest.isDirty) {
        if (
          force &&
          (payload.content !== latest.savedContent || payload.mtime > latest.mtime)
        ) {
          set({
            conflictInfo: {
              serverId: latest.serverId,
              path: latest.path,
              expectedMtime: latest.mtime,
              message: "远程文件已被外部修改，请选择覆盖或从远程重载。",
              remoteContent: payload.content,
              localContent: latest.content,
            },
          });
        }
        return false;
      }

      const changed =
        payload.mtime !== latest.mtime ||
        payload.content !== latest.content ||
        payload.fileSize !== latest.fileSize ||
        payload.imageDataUrl !== latest.imageDataUrl ||
        payload.binaryBase64 !== latest.binaryBase64;

      if (changed) {
        clearEditorCache(tabKey);
      }

      set((state) => ({
        tabs: state.tabs.map((t) =>
          getTabKey(t.serverId, t.path) === tabKey
            ? {
                ...t,
                ...payload,
                viewMode: t.viewMode ?? payload.viewMode,
                isDirty: false,
              }
            : t
        ),
      }));

      if (force && !silent) {
        showClipboardToast(
          changed ? `已更新远程文件: ${latest.name}` : `已是最新内容: ${latest.name}`,
          1600,
          "success"
        );
      }
      return true;
    } catch (err) {
      if (force && !silent) {
        showClipboardToast(`刷新失败: ${formatErrorMessage(err)}`, 3000, "error");
      }
      return false;
    } finally {
      reloadingTabKeys.delete(tabKey);
      if (shouldShowSpinner) {
        set({ loading: false });
      }
    }
  },

  refreshAllCleanTabs: async (serverId?: string) => {
    const cleanTabs = get().tabs.filter(
      (t) =>
        t.fileType !== "diff" &&
        !t.isDirty &&
        (!serverId || t.serverId === serverId)
    );
    if (cleanTabs.length === 0) return;
    await Promise.allSettled(
      cleanTabs.map((t) =>
        get().reloadTab(t.path, t.serverId, { force: false, silent: true })
      )
    );
  },

  pinTab: (pathOrKey: string, serverId?: string) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        isSameTab(t, pathOrKey, serverId, state.activeTabKey)
          ? { ...t, isPreview: false }
          : t
      ),
    }));
  },

  updateContent: (pathOrKey: string, content: string, serverId?: string) => {
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (isSameTab(tab, pathOrKey, serverId, state.activeTabKey)) {
          const isDirty = content !== tab.savedContent;
          return {
            ...tab,
            content,
            isDirty,
            isPreview: isDirty ? false : tab.isPreview,
          };
        }
        return tab;
      }),
    }));
  },

  saveActiveFile: async () => {
    const { activeTabPath, activeTabServerId, saveFile } = get();
    if (!activeTabPath) return false;
    return saveFile(activeTabPath, false, activeTabServerId || undefined);
  },

  saveFile: async (pathOrKey: string, forceOverwrite = false, serverId?: string) => {
    const { tabs, activeTabKey } = get();
    const idx = findTabIndex(tabs, pathOrKey, serverId, activeTabKey);
    if (idx === -1) return false;
    const tab = tabs[idx];
    const tabKey = getTabKey(tab.serverId, tab.path);

    if (!tab.isDirty && !forceOverwrite) return true;
    if (savingTabKeys.has(tabKey)) return false;

    savingTabKeys.add(tabKey);
    try {
      const trimTrailing = useSettingsStore.getState().editorTrimTrailingOnSave;
      const preparedContent =
        trimTrailing && tab.fileType !== "image"
          ? trimTrailingWhitespace(tab.content)
          : tab.content;
      const serializedContent = convertLineEnding(
        preparedContent,
        tab.lineEnding || "LF"
      );

      const res = await invoke<WriteFileResponse>("sftp_write_file", {
        serverId: tab.serverId,
        path: tab.path,
        content: serializedContent,
        expectedMtime: forceOverwrite ? null : tab.mtime,
      });

      if (res.success) {
        set((state) => ({
          tabs: state.tabs.map((t) => {
            if (t.serverId !== tab.serverId || t.path !== tab.path) return t;
            let updatedImageDataUrl = t.imageDataUrl;
            if (t.fileType === "image" && t.mimeType?.includes("svg")) {
              try {
                const bytes = new TextEncoder().encode(preparedContent);
                let binStr = "";
                for (let i = 0; i < bytes.length; i++) {
                  binStr += String.fromCharCode(bytes[i]);
                }
                updatedImageDataUrl = `data:image/svg+xml;base64,${btoa(binStr)}`;
              } catch {}
            }
            return {
              ...t,
              content: preparedContent,
              savedContent: preparedContent,
              imageDataUrl: updatedImageDataUrl,
              svgSource: preparedContent,
              mtime: res.new_mtime,
              isDirty: false,
            };
          }),
          conflictInfo: null,
        }));
        showClipboardToast(`已保存: ${tab.name}`, 1500, "success");
        return true;
      }
      showClipboardToast(`保存失败: ${tab.name}`, 3500, "error");
      return false;
    } catch (err: unknown) {
      const errorMessage = formatErrorMessage(err);
      if (errorMessage.includes("Conflict detected")) {
        let remoteContent: string | undefined;
        try {
          const remoteRes = await invoke<ReadFileResponse>("sftp_read_file", {
            serverId: tab.serverId,
            path: tab.path,
          });
          remoteContent = remoteRes.content;
        } catch {
          remoteContent = undefined;
        }
        set({
          conflictInfo: {
            serverId: tab.serverId,
            path: tab.path,
            expectedMtime: tab.mtime,
            message: errorMessage,
            remoteContent,
            localContent: tab.content,
          },
        });
        showClipboardToast(`保存冲突 (${tab.name}): 远程文件已变更`, 3200, "warning");
      } else {
        console.error("Failed to save file via SFTP:", errorMessage);
        showClipboardToast(`保存失败 (${tab.name}): ${errorMessage}`, 4000, "error");
      }
      return false;
    } finally {
      savingTabKeys.delete(tabKey);
    }
  },

  resolveConflict: async (action: "overwrite" | "reload" | "cancel") => {
    const { conflictInfo, saveFile, tabs } = get();
    if (!conflictInfo) return;

    if (action === "overwrite") {
      await saveFile(conflictInfo.path, true, conflictInfo.serverId);
    } else if (action === "reload") {
      try {
        const res = await invoke<ReadFileResponse>("sftp_read_file", {
          serverId: conflictInfo.serverId,
          path: conflictInfo.path,
        });
        clearEditorCache(getTabKey(conflictInfo.serverId, conflictInfo.path));
        set({
          tabs: tabs.map((t) =>
            t.serverId === conflictInfo.serverId && t.path === conflictInfo.path
              ? {
                  ...t,
                  content: res.content,
                  savedContent: res.content,
                  mtime: res.mtime,
                  fileSize: res.size,
                  lossyEncoding: res.lossy_encoding,
                  lineEnding: detectLineEnding(res.content),
                  symbols:
                    t.fileType === "markdown" || t.fileType === "text"
                      ? extractSymbolsFromText(res.content, conflictInfo.path)
                      : t.symbols,
                  isDirty: false,
                }
              : t
          ),
          conflictInfo: null,
        });
      } catch (err) {
        console.error("Failed to reload file after conflict:", err);
      }
    } else {
      set({ conflictInfo: null });
    }
  },
}));
