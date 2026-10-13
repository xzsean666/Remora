import { create } from "zustand";
import { safeInvoke as invoke, formatErrorMessage, setAppWindowTitle } from "../utils/tauriBridge";
import { useConnectionStore } from "./connectionStore";
import { useTerminalStore } from "./terminalStore";
import { useEditorStore } from "./editorStore";
import { useLayoutStore } from "./layoutStore";

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mtime: number;
}

export interface RecentProject {
  id: string;
  server_id: string;
  server_name: string;
  project_name: string;
  remote_path: string;
  last_opened_at: number;
}

interface FileTreeState {
  currentServerId: string | null;
  rootPath: string | null;
  serverRoots: Record<string, string>;
  recentProjects: RecentProject[];
  tree: Record<string, FileEntry[]>;
  expandedPaths: string[];
  selectedPath: string | null;
  loadingPaths: string[];
  dirErrors: Record<string, string>;
  dragOverPath: string | null;
  deleteTarget: { path: string; name: string; isDir: boolean } | null;

  setRoot: (serverId: string, rootPath: string, serverName?: string) => Promise<void>;
  switchServer: (serverId: string | null) => Promise<void>;
  closeWorkspace: () => void;
  loadRecentProjects: () => Promise<void>;
  removeRecentProject: (id: string) => Promise<void>;
  loadDirectory: (dirPath: string, silent?: boolean) => Promise<void>;
  toggleExpand: (dirPath: string) => Promise<void>;
  collapseAll: () => void;
  setSelectedPath: (path: string | null) => void;
  setDragOverPath: (path: string | null) => void;
  requestDelete: (path: string, name: string, isDir: boolean) => void;
  cancelDelete: () => void;
  confirmDelete: (permanent: boolean) => Promise<void>;
  checkFileExists: (serverId: string, remotePath: string) => Promise<boolean>;
  moveItem: (oldPath: string, targetDir: string, newName?: string, overwrite?: boolean) => Promise<void>;
  createFile: (parentPath: string, name: string) => Promise<void>;
  createDir: (parentPath: string, name: string) => Promise<void>;
  writeBinaryFile: (parentPath: string, fileName: string, dataBase64: string) => Promise<string>;
  getNextAvailableImageName: (parentPath: string, baseName?: string, extension?: string) => string;
  renameItem: (oldPath: string, newName: string) => Promise<void>;
  deleteItem: (path: string, isDir: boolean, permanent?: boolean) => Promise<void>;
  refreshPath: (path: string, silent?: boolean) => Promise<void>;
  restoreLastWorkspace: () => Promise<void>;
}

function areEntriesEqual(prev: FileEntry[] | undefined, next: FileEntry[]): boolean {
  if (!prev) return false;
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (
      a.name !== b.name ||
      a.path !== b.path ||
      a.is_dir !== b.is_dir ||
      a.is_symlink !== b.is_symlink ||
      a.size !== b.size ||
      a.mtime !== b.mtime
    ) {
      return false;
    }
  }
  return true;
}

export const useFileTreeStore = create<FileTreeState>((set, get) => ({
  currentServerId: null,
  rootPath: null,
  serverRoots: {},
  recentProjects: [],
  tree: {},
  expandedPaths: [],
  selectedPath: null,
  loadingPaths: [],
  dirErrors: {},
  dragOverPath: null,
  deleteTarget: null,

  restoreLastWorkspace: async () => {
    try {
      const lastServer = localStorage.getItem("remora_last_workspace_server");
      const lastPath = localStorage.getItem("remora_last_workspace_path");
      const lastName = localStorage.getItem("remora_last_workspace_name");
      if (lastServer && lastPath && !get().rootPath) {
        console.info("[Remora] Auto-restoring last active workspace:", lastServer, lastPath);
        await get().setRoot(lastServer, lastPath, lastName || undefined);
      }
    } catch (e) {
      console.warn("Failed to restore last workspace:", e);
    }
  },

  loadRecentProjects: async () => {
    try {
      const res = await invoke<RecentProject[]>("get_recent_projects", { limit: 50 });
      set({ recentProjects: res || [] });
    } catch (e) {
      console.warn("Failed to load recent projects:", e);
    }
  },

  removeRecentProject: async (id: string) => {
    try {
      await invoke("remove_recent_project", { id });
      set((state) => ({
        recentProjects: state.recentProjects.filter((p) => p.id !== id),
      }));
    } catch (e) {
      console.error("Failed to remove recent project:", e);
    }
  },

  setRoot: async (serverId: string, rootPath: string, serverName?: string) => {
    // Normalize path (remove trailing slash unless root '/')
    const cleanPath = rootPath.length > 1 && rootPath.endsWith("/") ? rootPath.slice(0, -1) : rootPath;
    const projectName = cleanPath.split("/").filter(Boolean).pop() || cleanPath;

    set((state) => ({
      currentServerId: serverId,
      rootPath: cleanPath,
      serverRoots: { ...state.serverRoots, [serverId]: cleanPath },
      tree: {},
      expandedPaths: [cleanPath],
      selectedPath: null,
      loadingPaths: [cleanPath],
      dirErrors: {},
    }));

    setAppWindowTitle(`${projectName} - Remora`);

    // Reset layout & editor tabs for the new project:
    // Only open file explorer and terminal by default; close old file tabs and hide editor until a file is clicked.
    useEditorStore.getState().closeAllTabs();
    const layout = useLayoutStore.getState();
    layout.setEditorOpen(false);
    layout.setTerminalOpen(true);
    layout.setSidebarOpen(true);
    layout.setActiveSidebarTab("explorer");
    if (layout.isMobile) {
      layout.setMobileTab("terminal");
    }

    // Reset terminals: terminate all previous terminals (prevent orphaned sessions) and open 1 default terminal for this project
    const remoteProxy = useConnectionStore.getState().connectedServerProxy || undefined;
    await useTerminalStore.getState().resetForProject(serverId, cleanPath, serverName, remoteProxy);

    try {
      localStorage.setItem("remora_last_workspace_server", serverId);
      localStorage.setItem("remora_last_workspace_path", cleanPath);
      if (serverName) {
        localStorage.setItem("remora_last_workspace_name", serverName);
      }
    } catch {}

    // Record into SQLite recent_projects
    try {
      await invoke("add_recent_project", {
        project: {
          id: `${serverId}:${cleanPath}`,
          server_id: serverId,
          server_name: serverName || serverId,
          project_name: projectName,
          remote_path: cleanPath,
          last_opened_at: Date.now(),
        },
      });
      await get().loadRecentProjects();
    } catch (e) {
      console.warn("Failed to record recent project:", e);
    }

    await get().loadDirectory(cleanPath);
  },

  switchServer: async (serverId: string | null) => {
    if (!serverId) {
      setAppWindowTitle("Remora");
      set({
        currentServerId: null,
        rootPath: null,
        tree: {},
        expandedPaths: [],
        selectedPath: null,
        loadingPaths: [],
        dirErrors: {},
      });
      return;
    }

    useConnectionStore.getState().setActiveServerId(serverId);
    const { serverRoots } = get();
    const existingRoot = serverRoots[serverId];

    if (existingRoot) {
      const projectName = existingRoot.split("/").filter(Boolean).pop() || existingRoot;
      setAppWindowTitle(`${projectName} - Remora`);
      set({
        currentServerId: serverId,
        rootPath: existingRoot,
        tree: {},
        expandedPaths: [existingRoot],
        selectedPath: null,
        loadingPaths: [existingRoot],
        dirErrors: {},
      });
      await get().loadDirectory(existingRoot);
    } else {
      setAppWindowTitle("Remora");
      set({
        currentServerId: serverId,
        rootPath: null,
        tree: {},
        expandedPaths: [],
        selectedPath: null,
        loadingPaths: [],
        dirErrors: {},
      });
    }
  },

  closeWorkspace: () => {
    const { currentServerId, serverRoots } = get();
    const updatedRoots = { ...serverRoots };
    if (currentServerId) {
      delete updatedRoots[currentServerId];
    }
    try {
      localStorage.removeItem("remora_last_workspace_server");
      localStorage.removeItem("remora_last_workspace_path");
      localStorage.removeItem("remora_last_workspace_name");
    } catch {}
    setAppWindowTitle("Remora");
    set({
      rootPath: null,
      serverRoots: updatedRoots,
      tree: {},
      expandedPaths: [],
      selectedPath: null,
      loadingPaths: [],
      dirErrors: {},
    });
  },

  loadDirectory: async (dirPath: string, silent = false) => {
    let serverId = get().currentServerId;
    if (!serverId) {
      serverId = useConnectionStore.getState().activeServerId;
      if (serverId) {
        set({ currentServerId: serverId });
      }
    }
    if (!serverId) return;

    if (!silent) {
      set((state) => {
        const nextErrors = { ...state.dirErrors };
        delete nextErrors[dirPath];
        return {
          loadingPaths: Array.from(new Set([...state.loadingPaths, dirPath])),
          dirErrors: nextErrors,
        };
      });
    }

    try {
      const entries = await invoke<FileEntry[]>("sftp_read_dir", {
        serverId,
        path: dirPath,
      });

      set((state) => {
        const nextErrors = { ...state.dirErrors };
        delete nextErrors[dirPath];

        const prevEntries = state.tree[dirPath];
        const isUnchanged = areEntriesEqual(prevEntries, entries);
        const wasInLoading = state.loadingPaths.includes(dirPath);
        const nextLoading = wasInLoading
          ? state.loadingPaths.filter((p) => p !== dirPath)
          : state.loadingPaths;

        // If data is identical and loading / error state didn't change, avoid creating new object references
        if (isUnchanged && !wasInLoading && !state.dirErrors[dirPath]) {
          return state;
        }

        return {
          tree: isUnchanged ? state.tree : { ...state.tree, [dirPath]: entries },
          loadingPaths: nextLoading,
          dirErrors: nextErrors,
        };
      });
    } catch (err) {
      console.error(`Failed to read directory ${dirPath}:`, err);
      const errMsg = formatErrorMessage(err).replace(/^Error:\s*/, "");
      set((state) => ({
        loadingPaths: state.loadingPaths.filter((p) => p !== dirPath),
        dirErrors: { ...state.dirErrors, [dirPath]: errMsg },
      }));
    }
  },

  toggleExpand: async (dirPath: string) => {
    const { expandedPaths } = get();
    const isExpanded = expandedPaths.includes(dirPath);

    if (isExpanded) {
      set({
        expandedPaths: expandedPaths.filter((p) => p !== dirPath && !p.startsWith(`${dirPath}/`)),
      });
    } else {
      set({ expandedPaths: [...expandedPaths, dirPath] });
      // Always fetch latest entries from server upon expanding to guarantee remote new files appear
      await get().loadDirectory(dirPath);
    }
  },

  collapseAll: () => {
    const { rootPath } = get();
    set({ expandedPaths: rootPath ? [rootPath] : [] });
  },

  setSelectedPath: (path: string | null) => {
    set({ selectedPath: path });
  },

  setDragOverPath: (path: string | null) => {
    set({ dragOverPath: path });
  },

  checkFileExists: async (serverId: string, remotePath: string): Promise<boolean> => {
    try {
      await invoke("sftp_stat", { serverId, path: remotePath });
      return true;
    } catch {
      const parts = remotePath.split("/");
      const filename = parts.pop();
      const parent = parts.join("/") || "/";
      const entries = get().tree[parent];
      if (entries && filename) {
        return entries.some((e) => e.name === filename);
      }
      return false;
    }
  },

  moveItem: async (oldPath: string, targetDir: string, newName?: string, overwrite?: boolean) => {
    const { currentServerId, rootPath } = get();
    if (!currentServerId) return;

    const parts = oldPath.split("/");
    const oldName = parts.pop() || "";
    const sourceParent = parts.join("/") || rootPath || "/";
    const cleanTargetDir = targetDir.replace(/\/+$/, "");
    const finalName = newName || oldName;
    const destPath = `${cleanTargetDir}/${finalName}`;

    if (oldPath === destPath) return;

    if (overwrite) {
      try {
        await invoke("sftp_remove", {
          serverId: currentServerId,
          path: destPath,
          isDir: false,
        });
      } catch (e) {
        console.warn("Failed to remove existing file before overwrite:", e);
      }
    }

    await invoke("sftp_rename", {
      serverId: currentServerId,
      oldPath,
      newPath: destPath,
    });

    await get().loadDirectory(sourceParent);
    if (sourceParent !== cleanTargetDir) {
      await get().loadDirectory(cleanTargetDir);
    }
  },

  createFile: async (parentPath: string, name: string) => {
    const { currentServerId } = get();
    if (!currentServerId) return;

    const cleanParent = parentPath.replace(/\/+$/, "");
    const fullPath = `${cleanParent}/${name}`;

    await invoke("sftp_create_file", {
      serverId: currentServerId,
      path: fullPath,
    });

    await get().loadDirectory(parentPath);
    set((state) => ({
      expandedPaths: Array.from(new Set([...state.expandedPaths, parentPath])),
      selectedPath: fullPath,
    }));
  },

  createDir: async (parentPath: string, name: string) => {
    const { currentServerId } = get();
    if (!currentServerId) return;

    const cleanParent = parentPath.replace(/\/+$/, "");
    const fullPath = `${cleanParent}/${name}`;

    await invoke("sftp_create_dir", {
      serverId: currentServerId,
      path: fullPath,
    });

    await get().loadDirectory(parentPath);
    set((state) => ({
      expandedPaths: Array.from(new Set([...state.expandedPaths, parentPath])),
      selectedPath: fullPath,
    }));
  },

  getNextAvailableImageName: (parentPath: string, baseName = "image", extension = ".png"): string => {
    const cleanExt = extension.startsWith(".") ? extension : `.${extension}`;
    const cleanBase = baseName.replace(/\.[^/.]+$/, "");
    const entries = get().tree[parentPath] || [];
    const existingNames = new Set(entries.map((e) => e.name.toLowerCase()));

    const initialCandidate = `${cleanBase}${cleanExt}`;
    if (!existingNames.has(initialCandidate.toLowerCase())) {
      return initialCandidate;
    }

    let index = 1;
    while (true) {
      const candidate = `${cleanBase}-${index}${cleanExt}`;
      if (!existingNames.has(candidate.toLowerCase())) {
        return candidate;
      }
      index++;
    }
  },

  writeBinaryFile: async (parentPath: string, fileName: string, dataBase64: string): Promise<string> => {
    const { currentServerId } = get();
    if (!currentServerId) throw new Error("No connected server / 未连接远程服务器");

    const cleanParent = parentPath.replace(/\/+$/, "");
    const fullPath = `${cleanParent}/${fileName}`;

    await invoke("sftp_write_binary_file", {
      serverId: currentServerId,
      path: fullPath,
      dataBase64,
    });

    await get().loadDirectory(parentPath);
    set((state) => ({
      expandedPaths: Array.from(new Set([...state.expandedPaths, parentPath])),
      selectedPath: fullPath,
    }));

    return fullPath;
  },

  renameItem: async (oldPath: string, newName: string) => {
    const { currentServerId, rootPath } = get();
    if (!currentServerId) return;

    const parts = oldPath.split("/");
    parts.pop();
    const parentPath = parts.join("/") || rootPath || "/";
    const newPath = `${parentPath.replace(/\/+$/, "")}/${newName}`;

    await invoke("sftp_rename", {
      serverId: currentServerId,
      oldPath,
      newPath,
    });

    await get().loadDirectory(parentPath);
  },

  requestDelete: (path: string, name: string, isDir: boolean) => {
    set({ deleteTarget: { path, name, isDir } });
  },

  cancelDelete: () => {
    set({ deleteTarget: null });
  },

  confirmDelete: async (permanent: boolean) => {
    const { deleteTarget, deleteItem } = get();
    if (!deleteTarget) return;
    const { path, isDir } = deleteTarget;
    set({ deleteTarget: null });
    await deleteItem(path, isDir, permanent);
  },

  deleteItem: async (path: string, isDir: boolean, permanent = false) => {
    const { currentServerId, rootPath, selectedPath } = get();
    if (!currentServerId) return;

    const parts = path.split("/");
    parts.pop();
    const parentPath = parts.join("/") || rootPath || "/";

    if (permanent) {
      await invoke("sftp_remove", {
        serverId: currentServerId,
        path,
        isDir,
      });
    } else {
      await invoke("sftp_trash", {
        serverId: currentServerId,
        path,
      });
    }

    if (selectedPath === path) {
      set({ selectedPath: null });
    }

    await get().loadDirectory(parentPath);
  },

  refreshPath: async (path: string, silent = false) => {
    let serverId = get().currentServerId;
    if (!serverId) {
      serverId = useConnectionStore.getState().activeServerId;
      if (serverId) {
        set({ currentServerId: serverId });
      }
    }
    if (!serverId) return;

    // Normalize path (strip trailing slash unless root '/')
    const cleanPath = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

    // 1. Refresh target directory first
    await get().loadDirectory(cleanPath, silent);

    // 2. Also refresh all currently expanded subdirectories under this path
    const { expandedPaths } = get();
    const prefix = cleanPath === "/" ? "/" : `${cleanPath}/`;
    const subPaths = expandedPaths.filter(
      (expPath) => expPath !== cleanPath && (cleanPath === "/" || expPath.startsWith(prefix))
    );

    // Sequentially await refreshing expanded subdirectories to avoid SFTP mutex thrashing
    for (const subPath of subPaths) {
      try {
        await get().loadDirectory(subPath, silent);
      } catch (err) {
        console.warn(`Failed to refresh expanded subdirectory ${subPath}:`, err);
      }
    }
  },
}));
