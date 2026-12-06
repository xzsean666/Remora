import React, { useEffect, useState, useMemo, useRef } from "react";
import {
  FilePlus,
  FolderPlus,
  RefreshCw,
  FoldHorizontal,
  FolderTree,
  FolderOpen,
  Server,
  Sparkles,
  ChevronRight,
  FolderX,
  Wifi,
  Loader2,
  Trash2,
  Folder,
  AlertCircle,
  Filter,
  Search,
  X,
} from "lucide-react";
import { useFileTreeStore } from "../../../stores/fileTreeStore";
import { useConnectionStore } from "../../../stores/connectionStore";
import { useLayoutStore } from "../../../stores/layoutStore";
import { useGitStore } from "../../../stores/gitStore";
import { useTerminalStore } from "../../../stores/terminalStore";
import { FileTreeNode } from "./FileTreeNode";
import {
  copyTextToClipboard,
  readClipboardImage,
  readNativeClipboardImage,
  blobToBase64,
  getImageExtension,
  showClipboardToast,
} from "../../../utils/clipboard";
import { NewItemInput } from "./NewItemInput";
import { ContextMenu } from "../ContextMenu";
import { OpenFolderModal } from "./OpenFolderModal";
import { OutlineSection } from "./OutlineSection";
import {
  safeInvoke as invoke,
  isRunningInTauri,
  formatErrorMessage,
  sftpCanonicalize,
} from "../../../utils/tauriBridge";
import { connectServerWithTofu } from "../../../utils/sshConnect";
import { shellQuotePath } from "../../../utils/shell";
import { getFileIcon } from "../../../utils/fileIcons";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useTransferStore } from "../../../stores/transferStore";
import { FileConflictModal, FileConflictItem } from "./FileConflictModal";
import { DeleteConfirmModal } from "./DeleteConfirmModal";

function formatTimeAgo(timestamp: number): string {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

function hasMatchingChild(
  dirPath: string,
  query: string,
  tree: Record<string, any[]>
): boolean {
  const children = tree[dirPath] || [];
  for (const child of children) {
    if (child.name.toLowerCase().includes(query)) return true;
    if (child.is_dir && hasMatchingChild(child.path, query, tree)) return true;
  }
  return false;
}

export function getVisibleTreePaths(
  rootPath: string,
  tree: Record<string, any[]>,
  expandedPaths: string[],
  filterQuery = ""
): string[] {
  const result: string[] = [];
  const cleanQuery = filterQuery.trim().toLowerCase();

  function walk(dirPath: string) {
    const entries = tree[dirPath] || [];
    for (const entry of entries) {
      const nameMatches = !cleanQuery || entry.name.toLowerCase().includes(cleanQuery);
      const childMatches =
        entry.is_dir && cleanQuery
          ? hasMatchingChild(entry.path, cleanQuery, tree)
          : false;
      if (cleanQuery && !nameMatches && !childMatches) {
        continue;
      }
      result.push(entry.path);
      const isExpanded = cleanQuery
        ? childMatches || expandedPaths.includes(entry.path)
        : expandedPaths.includes(entry.path);
      if (entry.is_dir && isExpanded) {
        walk(entry.path);
      }
    }
  }

  walk(rootPath);
  return result;
}

interface ProjectExplorerProps {
  onOpenFile?: (path: string, isPreview?: boolean) => void;
}

type VirtualTreeRow =
  | { kind: "node"; entry: any; level: number; key: string }
  | { kind: "creating"; dirPath: string; createType: "file" | "dir"; level: number; key: string }
  | { kind: "error"; dirPath: string; error: string; level: number; key: string }
  | { kind: "empty"; dirPath: string; level: number; key: string };

const VIRTUALIZE_THRESHOLD = 180;
const TREE_ROW_HEIGHT = 24;
const TREE_OVERSCAN = 12;

export const ProjectExplorer: React.FC<ProjectExplorerProps> = ({ onOpenFile }) => {
  const {
    rootPath,
    currentServerId,
    tree,
    expandedPaths,
    collapseAll,
    createFile,
    createDir,
    refreshPath,
    setRoot,
    closeWorkspace,
    recentProjects,
    loadRecentProjects,
    removeRecentProject,
    loadingPaths,
    dirErrors,
    dragOverPath,
    setDragOverPath,
    checkFileExists,
    moveItem,
    deleteTarget,
    confirmDelete,
    cancelDelete,
  } = useFileTreeStore();

  const { uploadFile, downloadFolder } = useTransferStore();

  const {
    serverStates,
    activeServerId,
    loadServers,
    setActiveServerId,
    setServerState,
    getActiveServerMeta,
    isServerConnected,
  } = useConnectionStore();

  const { setActiveSidebarTab } = useLayoutStore();

  const targetServerId = currentServerId || activeServerId;
  const isTargetServerConn = Boolean(
    targetServerId && serverStates[targetServerId] === "connected"
  );
  const targetServerStatus = targetServerId
    ? serverStates[targetServerId] || "disconnected"
    : "disconnected";

  const [creatingType, setCreatingType] = useState<"file" | "dir" | null>(null);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [showOpenModal, setShowOpenModal] = useState(false);
  const [modalTargetServerId, setModalTargetServerId] = useState<string | null>(null);
  const [connectingServerId, setConnectingServerId] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<FileConflictItem[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [creatingInDir, setCreatingInDir] = useState<{ dirPath: string; type: "file" | "dir" } | null>(null);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const [treeScrollTop, setTreeScrollTop] = useState(0);
  const [treeViewportHeight, setTreeViewportHeight] = useState(600);

  useEffect(() => {
    const el = treeScrollRef.current;
    if (!el) return;
    if (el.clientHeight > 0) setTreeViewportHeight(el.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setTreeViewportHeight(entry.contentRect.height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rootPath]);

  const visiblePaths = useMemo(() => {
    if (!rootPath) return [];
    return getVisibleTreePaths(rootPath, tree, expandedPaths, filterQuery);
  }, [rootPath, tree, expandedPaths, filterQuery]);

  const flatTreeRows = useMemo<VirtualTreeRow[]>(() => {
    if (!rootPath) return [];
    const rows: VirtualTreeRow[] = [];
    const cleanQuery = filterQuery.trim().toLowerCase();
    const loadingSet = new Set(loadingPaths);
    const expandedSet = new Set(expandedPaths);

    function walk(dirPath: string, level: number) {
      const entries = tree[dirPath] || [];
      for (const entry of entries) {
        const nameMatches = !cleanQuery || entry.name.toLowerCase().includes(cleanQuery);
        const childMatches =
          entry.is_dir && cleanQuery ? hasMatchingChild(entry.path, cleanQuery, tree) : false;
        if (cleanQuery && !nameMatches && !childMatches) {
          continue;
        }
        rows.push({ kind: "node", entry, level, key: `node:${entry.path}` });
        const isExpanded = cleanQuery
          ? childMatches || expandedSet.has(entry.path)
          : expandedSet.has(entry.path);
        if (entry.is_dir && isExpanded) {
          if (creatingInDir?.dirPath === entry.path) {
            rows.push({
              kind: "creating",
              dirPath: entry.path,
              createType: creatingInDir.type,
              level: level + 1,
              key: `creating:${entry.path}`,
            });
          }
          walk(entry.path, level + 1);
          const children = tree[entry.path];
          const err = dirErrors[entry.path];
          const isLoadingDir = loadingSet.has(entry.path);
          if (err && !isLoadingDir) {
            rows.push({
              kind: "error",
              dirPath: entry.path,
              error: err,
              level: level + 1,
              key: `error:${entry.path}`,
            });
          } else if (
            children &&
            children.length === 0 &&
            !isLoadingDir &&
            creatingInDir?.dirPath !== entry.path &&
            !err
          ) {
            rows.push({
              kind: "empty",
              dirPath: entry.path,
              level: level + 1,
              key: `empty:${entry.path}`,
            });
          }
        }
      }
    }

    walk(rootPath, 0);
    return rows;
  }, [rootPath, tree, expandedPaths, filterQuery, loadingPaths, dirErrors, creatingInDir]);

  const isVirtualized = flatTreeRows.length > VIRTUALIZE_THRESHOLD;

  // Sync Git and .gitignore status whenever workspace, target server, or SSH connection readiness changes
  useEffect(() => {
    if (!rootPath || !targetServerId) {
      useGitStore.getState().resetStatus();
      return;
    }
    if (!isTargetServerConn) {
      return;
    }
    useGitStore.getState().fetchStatus(targetServerId, rootPath);
  }, [rootPath, targetServerId, isTargetServerConn]);

  const handleRefresh = async () => {
    if (isRefreshing || !rootPath) return;
    setIsRefreshing(true);
    try {
      await refreshPath(rootPath, true);
      if (targetServerId && isTargetServerConn) {
        await useGitStore.getState().fetchStatus(targetServerId, rootPath);
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const lastProcessedDropRef = React.useRef<{ key: string; time: number }>({ key: "", time: 0 });
  const isPastingRef = React.useRef(false);
  const lastPasteTimeRef = React.useRef(0);

  const shouldProcessDrop = (key: string) => {
    const now = Date.now();
    if (lastProcessedDropRef.current.key === key && now - lastProcessedDropRef.current.time < 1000) {
      return false;
    }
    lastProcessedDropRef.current = { key, time: now };
    return true;
  };

  const handleDroppedPaths = async (paths: string[], targetDir: string) => {
    const targetServer = currentServerId || activeServerId;
    if (!targetServer || !paths || paths.length === 0) return;

    const key = `${targetDir}:${paths.join(";")}`;
    if (!shouldProcessDrop(key)) return;

    const cleanTargetDir = targetDir.replace(/\/+$/, "");
    const newConflicts: FileConflictItem[] = [];

    for (const localPath of paths) {
      const filename = localPath.split(/[/\\]/).filter(Boolean).pop() || "file";
      const destPath = `${cleanTargetDir}/${filename}`;
      const exists = await checkFileExists(targetServer, destPath);

      if (exists) {
        newConflicts.push({
          id: `upload-${Date.now()}-${Math.random()}`,
          filename,
          sourcePath: localPath,
          targetDir: cleanTargetDir,
          isInternalMove: false,
        });
      } else {
        try {
          await uploadFile(targetServer, localPath, destPath);
        } catch (err) {
          console.error(`Failed to upload ${localPath}:`, err);
          showClipboardToast(`上传失败 (${filename}): ${formatErrorMessage(err)}`, 3500, "error");
        }
      }
    }

    await refreshPath(cleanTargetDir);

    if (newConflicts.length > 0) {
      setConflicts((prev) => [...prev, ...newConflicts]);
    }
  };

  const handlePasteToDirectory = async (targetDir: string, clipboardEvent?: ClipboardEvent) => {
    const targetServer = currentServerId || activeServerId;
    if (!targetServer) {
      showClipboardToast("请先连接 SSH 服务器", 2200, "warning");
      return;
    }
    const cleanTargetDir = targetDir.replace(/\/+$/, "");
    if (!cleanTargetDir) return;

    const now = Date.now();
    if (isPastingRef.current || now - lastPasteTimeRef.current < 400) {
      if (clipboardEvent) {
        clipboardEvent.preventDefault();
      }
      return;
    }

    isPastingRef.current = true;
    try {
      let handled = false;
      const storeState = useFileTreeStore.getState();
      let activeClipboard = storeState.clipboard;

      // 0a. Check native OS image clipboard first so new screenshots override stale internal remote copies
      let prefetchedNativeImg: { base64Data: string; mimeType: string } | null = null;
      try {
        prefetchedNativeImg = await readNativeClipboardImage();
        if (prefetchedNativeImg && prefetchedNativeImg.base64Data && activeClipboard) {
          storeState.setClipboard(null);
          activeClipboard = null;
        }
      } catch (nativeErr) {
        console.warn("readNativeClipboardImage error:", nativeErr);
      }

      // 0b. If triggered by ClipboardEvent containing new OS image/files that differ from our staged paths, yield to OS paste
      if (activeClipboard && clipboardEvent?.clipboardData) {
        const data = clipboardEvent.clipboardData;
        const hasImageItem = Array.from(data.items || []).some((it) =>
          it.type.startsWith("image/")
        );
        if (hasImageItem) {
          storeState.setClipboard(null);
          activeClipboard = null;
        } else if (data.files && data.files.length > 0) {
          const stagedSet = new Set(activeClipboard.stagedPaths || []);
          const itemNames = new Set(activeClipboard.items.map((i) => i.name));
          const incomingDiffers = Array.from(data.files).some((f) => {
            const p = (f as any).path as string | undefined;
            if (p && stagedSet.size > 0) {
              return !stagedSet.has(p);
            }
            return !itemNames.has(f.name);
          });
          if (incomingDiffers) {
            storeState.setClipboard(null);
            activeClipboard = null;
          }
        }
      }

      // 0. Priority 0: Check internal remote copied items on same server
      if (!handled && activeClipboard && activeClipboard.items.length > 0 && activeClipboard.serverId === targetServer) {
        if (clipboardEvent) {
          clipboardEvent.preventDefault();
        }
        const sourcePaths = activeClipboard.items.map((i) => i.path);
        try {
          await invoke("remote_copy_items", {
            serverId: targetServer,
            sourcePaths,
            targetDir: cleanTargetDir,
          });
          await refreshPath(cleanTargetDir);
          showClipboardToast(
            `已粘贴 ${sourcePaths.length} 个项目到 ${cleanTargetDir.split("/").filter(Boolean).pop() || cleanTargetDir}`,
            2200,
            "success"
          );
          handled = true;
        } catch (err) {
          console.error("remote_copy_items failed:", err);
          showClipboardToast(`远程粘贴失败: ${formatErrorMessage(err)}`, 3200, "error");
        }
      }

      // 1. Priority 1: Native OS clipboard image
      if (!handled && prefetchedNativeImg && prefetchedNativeImg.base64Data) {
        if (clipboardEvent) {
          clipboardEvent.preventDefault();
        }
        const ext = getImageExtension(prefetchedNativeImg.mimeType || "image/png");
        const finalName = useFileTreeStore
          .getState()
          .getNextAvailableImageName(cleanTargetDir, "image", ext);
        await useFileTreeStore
          .getState()
          .writeBinaryFile(cleanTargetDir, finalName, prefetchedNativeImg.base64Data);
        showClipboardToast(`已粘贴图片: ${finalName}`, 2200, "success");
        handled = true;
      }

      // 2. If not handled yet and triggered by a ClipboardEvent, examine clipboardData
      if (!handled && clipboardEvent?.clipboardData) {
        const data = clipboardEvent.clipboardData;

        // 2a. Check for image items in clipboardData.items
        if (data.items && data.items.length > 0) {
          for (let i = 0; i < data.items.length; i++) {
            const item = data.items[i];
            if (item.type.startsWith("image/")) {
              const blob = item.getAsFile();
              if (blob) {
                clipboardEvent.preventDefault();
                try {
                  const ext = getImageExtension(blob.type || item.type || "image/png");
                  const finalName = useFileTreeStore
                    .getState()
                    .getNextAvailableImageName(cleanTargetDir, "image", ext);
                  const base64Data = await blobToBase64(blob);
                  await useFileTreeStore.getState().writeBinaryFile(cleanTargetDir, finalName, base64Data);
                  showClipboardToast(`已粘贴图片: ${finalName}`);
                  handled = true;
                  break;
                } catch (err) {
                  console.error("Failed to paste image from clipboard items:", err);
                  showClipboardToast(`粘贴失败: ${formatErrorMessage(err)}`, 3000, "error");
                }
              }
            }
          }
        }

        // 2b. If not handled yet, check for copied local files in clipboardData.files
        if (!handled && data.files && data.files.length > 0) {
          const localPaths: string[] = [];
          const memoryFiles: File[] = [];

          for (let i = 0; i < data.files.length; i++) {
            const f = data.files[i];
            const localPath = (f as any).path;
            if (localPath) {
              localPaths.push(localPath);
            } else {
              memoryFiles.push(f);
            }
          }

          if (localPaths.length > 0) {
            clipboardEvent.preventDefault();
            await handleDroppedPaths(localPaths, cleanTargetDir);
            handled = true;
          } else if (memoryFiles.length > 0) {
            clipboardEvent.preventDefault();
            for (const mf of memoryFiles) {
              try {
                const base64Data = await blobToBase64(mf);
                const isImg = mf.type.startsWith("image/");
                let finalName = mf.name;
                if (!finalName || finalName === "image.png") {
                  const ext = isImg ? getImageExtension(mf.type) : ".bin";
                  finalName = useFileTreeStore.getState().getNextAvailableImageName(cleanTargetDir, "image", ext);
                }
                await useFileTreeStore.getState().writeBinaryFile(cleanTargetDir, finalName, base64Data);
                showClipboardToast(`已粘贴文件: ${finalName}`);
                handled = true;
              } catch (err) {
                console.error("Failed to paste memory file:", err);
              }
            }
          }
        }

        // 2c. If still not handled, check text for Data URL (data:image/...) or file URI
        if (!handled) {
          const text = data.getData("text/plain")?.trim();
          if (text) {
            if (text.startsWith("data:image/")) {
              clipboardEvent.preventDefault();
              const match = text.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
              if (match) {
                const mime = match[1];
                const b64 = match[2];
                const ext = getImageExtension(mime);
                const finalName = useFileTreeStore.getState().getNextAvailableImageName(cleanTargetDir, "image", ext);
                await useFileTreeStore.getState().writeBinaryFile(cleanTargetDir, finalName, b64);
                showClipboardToast(`已粘贴图片: ${finalName}`);
                handled = true;
              }
            } else if (text.startsWith("file://")) {
              clipboardEvent.preventDefault();
              const localPath = decodeURIComponent(text.replace(/^file:\/\//, ""));
              await handleDroppedPaths([localPath], cleanTargetDir);
              handled = true;
            }
          }
        }
      }

      // 3. Fallback: navigator.clipboard API
      if (!handled) {
        try {
          const clipImage = await readClipboardImage();
          if (clipImage) {
            const ext = getImageExtension(clipImage.mimeType || "image/png");
            const finalName = useFileTreeStore
              .getState()
              .getNextAvailableImageName(cleanTargetDir, "image", ext);
            const base64Data = await blobToBase64(clipImage.blob);
            await useFileTreeStore.getState().writeBinaryFile(cleanTargetDir, finalName, base64Data);
            showClipboardToast(`已粘贴图片: ${finalName}`);
            handled = true;
          }
        } catch (err) {
          console.warn("readClipboardImage failed:", err);
        }
      }

      if (!handled && !clipboardEvent) {
        showClipboardToast("剪贴板中未找到图片或文件", 2000, "warning");
      }
    } finally {
      isPastingRef.current = false;
      lastPasteTimeRef.current = Date.now();
    }
  };

  const handleInternalMove = async (
    entry: { path: string; name: string; is_dir: boolean },
    targetDir: string
  ) => {
    const targetServer = currentServerId || activeServerId;
    if (!targetServer) return;

    const cleanTargetDir = targetDir.replace(/\/+$/, "");
    const parts = entry.path.split("/");
    parts.pop();
    const sourceParent = parts.join("/") || rootPath || "/";

    if (sourceParent === cleanTargetDir) return;

    if (
      entry.is_dir &&
      (cleanTargetDir === entry.path || cleanTargetDir.startsWith(`${entry.path}/`))
    ) {
      showClipboardToast("不能将文件夹移动到其自身或子文件夹中", 2800, "warning");
      return;
    }

    const destPath = `${cleanTargetDir}/${entry.name}`;
    const exists = await checkFileExists(targetServer, destPath);

    if (exists) {
      setConflicts((prev) => [
        ...prev,
        {
          id: `move-${Date.now()}-${Math.random()}`,
          filename: entry.name,
          sourcePath: entry.path,
          targetDir: cleanTargetDir,
          isInternalMove: true,
        },
      ]);
    } else {
      try {
        await moveItem(entry.path, cleanTargetDir);
      } catch (err) {
        showClipboardToast(`移动失败: ${formatErrorMessage(err)}`, 3500, "error");
      }
    }
  };

  // Conflict actions
  const currentConflict = conflicts[0] || null;

  const handleConflictReplace = async () => {
    const targetServer = currentServerId || activeServerId;
    if (!currentConflict || !targetServer) return;
    const item = currentConflict;
    setConflicts((prev) => prev.slice(1));

    try {
      if (item.isInternalMove) {
        await moveItem(item.sourcePath, item.targetDir, item.filename, true);
      } else {
        const destPath = `${item.targetDir.replace(/\/+$/, "")}/${item.filename}`;
        await uploadFile(targetServer, item.sourcePath, destPath);
        await refreshPath(item.targetDir);
      }
    } catch (err) {
      console.error("Replace failed:", err);
    }
  };

  const handleConflictRename = async (newName: string) => {
    const targetServer = currentServerId || activeServerId;
    if (!currentConflict || !targetServer) return;
    const item = currentConflict;
    setConflicts((prev) => prev.slice(1));

    try {
      if (item.isInternalMove) {
        await moveItem(item.sourcePath, item.targetDir, newName, false);
      } else {
        const destPath = `${item.targetDir.replace(/\/+$/, "")}/${newName}`;
        await uploadFile(targetServer, item.sourcePath, destPath);
        await refreshPath(item.targetDir);
      }
    } catch (err) {
      console.error("Rename failed:", err);
    }
  };

  const handleConflictCancel = () => {
    setConflicts((prev) => prev.slice(1));
  };

  const handleConflictReplaceAll = async () => {
    const targetServer = currentServerId || activeServerId;
    if (!targetServer) return;
    const all = [...conflicts];
    setConflicts([]);

    for (const item of all) {
      try {
        if (item.isInternalMove) {
          await moveItem(item.sourcePath, item.targetDir, item.filename, true);
        } else {
          const destPath = `${item.targetDir.replace(/\/+$/, "")}/${item.filename}`;
          await uploadFile(targetServer, item.sourcePath, destPath);
        }
      } catch (err) {
        console.error("Replace all failed on item:", item.filename, err);
      }
    }
    const targetDirs = Array.from(new Set(all.map((i) => i.targetDir)));
    for (const d of targetDirs) {
      await refreshPath(d);
    }
  };

  // Native Tauri drag & drop listener
  useEffect(() => {
    if (!isRunningInTauri() || !rootPath) return;

    let unlisten: (() => void) | null = null;
    let isCancelled = false;

    try {
      const webview = getCurrentWebview();
      webview
        .onDragDropEvent((event) => {
          if (isCancelled) return;
          const payload = event.payload;

          if (payload.type === "enter" || payload.type === "over") {
            const pos = payload.position;
            const scale = window.devicePixelRatio || 1;
            const clientX = pos.x / scale;
            const clientY = pos.y / scale;

            let el = document.elementFromPoint(clientX, clientY);
            if (!el) el = document.elementFromPoint(pos.x, pos.y);

            const folderEl = el?.closest("[data-folder-path]");
            const fileEl = el?.closest("[data-file-path]");
            const containerEl = el?.closest("[data-explorer-container]");

            if (folderEl) {
              const path = folderEl.getAttribute("data-folder-path");
              setDragOverPath(path);
            } else if (fileEl) {
              const parent = fileEl.getAttribute("data-parent-path");
              setDragOverPath(parent);
            } else if (containerEl) {
              setDragOverPath(rootPath);
            } else {
              setDragOverPath(null);
            }
          } else if (payload.type === "leave") {
            setDragOverPath(null);
          } else if (payload.type === "drop") {
            const pos = payload.position;
            const scale = window.devicePixelRatio || 1;
            const clientX = pos.x / scale;
            const clientY = pos.y / scale;

            let el = document.elementFromPoint(clientX, clientY);
            if (!el) el = document.elementFromPoint(pos.x, pos.y);

            const folderEl = el?.closest("[data-folder-path]");
            const fileEl = el?.closest("[data-file-path]");
            const containerEl = el?.closest("[data-explorer-container]");

            let targetDir: string | null = null;
            if (folderEl) {
              targetDir = folderEl.getAttribute("data-folder-path");
            } else if (fileEl) {
              targetDir = fileEl.getAttribute("data-parent-path");
            } else if (containerEl) {
              targetDir = rootPath;
            }

            setDragOverPath(null);

            if (targetDir && payload.paths && payload.paths.length > 0) {
              handleDroppedPaths(payload.paths, targetDir);
            }
          }
        })
        .then((fn) => {
          if (isCancelled) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch((err) => {
          console.warn("Failed to listen to onDragDropEvent:", err);
        });
    } catch (e) {
      console.warn("Error setting up onDragDropEvent:", e);
    }

    return () => {
      isCancelled = true;
      if (unlisten) unlisten();
      setDragOverPath(null);
    };
  }, [rootPath, currentServerId, activeServerId]);

  // Global Copy & Paste Keyboard shortcut listener (Ctrl+C / Ctrl+V / Cmd+C / Cmd+V)
  useEffect(() => {
    const isExplorerShortcutsEligible = () => {
      const { activeSidebarTab, isSidebarOpen } = useLayoutStore.getState();
      if (!isSidebarOpen || activeSidebarTab !== "explorer") {
        return false;
      }
      if (document.querySelector(".fixed.inset-0")) {
        return false;
      }
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          (activeEl as HTMLElement).isContentEditable ||
          activeEl.closest(".cm-editor") ||
          activeEl.closest(".xterm") ||
          activeEl.closest("[data-terminal-container]"))
      ) {
        return false;
      }
      return true;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (!isExplorerShortcutsEligible()) return;
        const { selectedPaths, setRenamingPath } = useFileTreeStore.getState();
        if (selectedPaths.length === 1) {
          e.preventDefault();
          setRenamingPath(selectedPaths[0]);
        }
        return;
      }

      if (e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!isExplorerShortcutsEligible()) return;
        const { selectedPaths, tree, rootPath: rPath, requestDelete } = useFileTreeStore.getState();
        if (selectedPaths.length > 0) {
          e.preventDefault();
          const firstPath = selectedPaths[0];
          const parts = firstPath.split("/");
          const name = parts.pop() || firstPath;
          const parent = parts.join("/") || rPath || "/";
          const entry = tree[parent]?.find((item) => item.path === firstPath);
          requestDelete(firstPath, name, entry ? entry.is_dir : false, true);
        }
        return;
      }

      // Handle Ctrl+C / Cmd+C for file copying
      if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
        if (!isExplorerShortcutsEligible()) {
          return;
        }

        const selection = window.getSelection();
        if (selection && selection.toString().length > 0) {
          return;
        }

        const { selectedPaths, copySelectedItemsToClipboard, currentServerId } = useFileTreeStore.getState();
        const targetServer = currentServerId || activeServerId;
        if (targetServer && selectedPaths.length > 0) {
          e.preventDefault();
          copySelectedItemsToClipboard(targetServer);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V")) {
        if (!isExplorerShortcutsEligible()) {
          return;
        }

        e.preventDefault();

        if (!rootPath) return;

        const { selectedPath, tree } = useFileTreeStore.getState();
        let targetDir = rootPath;
        if (selectedPath) {
          if (tree[selectedPath]) {
            targetDir = selectedPath;
          } else {
            const parent = selectedPath.substring(0, selectedPath.lastIndexOf("/")) || rootPath;
            targetDir = parent;
          }
        }

        handlePasteToDirectory(targetDir);
      }
    };

    const handleWindowPaste = (e: ClipboardEvent) => {
      if (!isExplorerShortcutsEligible()) {
        return;
      }

      if (!rootPath) return;

      const { selectedPath, tree } = useFileTreeStore.getState();
      let targetDir = rootPath;
      if (selectedPath) {
        if (tree[selectedPath]) {
          targetDir = selectedPath;
        } else {
          const parent = selectedPath.substring(0, selectedPath.lastIndexOf("/")) || rootPath;
          targetDir = parent;
        }
      }

      handlePasteToDirectory(targetDir, e);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("paste", handleWindowPaste);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("paste", handleWindowPaste);
    };
  }, [rootPath, currentServerId, activeServerId]);

  useEffect(() => {
    loadServers();
    loadRecentProjects();
  }, [loadServers, loadRecentProjects]);

  const activeMeta = getActiveServerMeta();

  const handleConnectServer = async (srvId: string) => {
    setConnectingServerId(srvId);
    setServerState(srvId, "connecting");
    try {
      await connectServerWithTofu(srvId);
      setServerState(srvId, "connected");
      setActiveServerId(srvId);
    } catch (err) {
      setServerState(srvId, "failed", { error: formatErrorMessage(err) });
      showClipboardToast(`连接失败: ${formatErrorMessage(err)}`, 4000, "error");
    } finally {
      setConnectingServerId(null);
    }
  };

  const handleOpenProject = async (
    serverId: string,
    remotePath: string,
    serverName?: string
  ) => {
    const isConn = isServerConnected(serverId);
    if (!isConn) {
      setConnectingServerId(serverId);
      setServerState(serverId, "connecting");
      try {
        await connectServerWithTofu(serverId);
        setServerState(serverId, "connected");
      } catch (err) {
        setServerState(serverId, "failed", { error: formatErrorMessage(err) });
        showClipboardToast(
          `连接 ${serverName || serverId} 失败: ${formatErrorMessage(err)}`,
          4000,
          "error"
        );
        setConnectingServerId(null);
        return;
      }
      setConnectingServerId(null);
    }

    let resolvedPath = remotePath;
    if (resolvedPath === "~" || resolvedPath.startsWith("~/")) {
      try {
        resolvedPath = await sftpCanonicalize(serverId, resolvedPath);
      } catch {
        const meta = useConnectionStore.getState().serverMetas[serverId];
        const fallbackHome =
          meta?.username === "root" ? "/root" : `/home/${meta?.username || "ubuntu"}`;
        resolvedPath =
          resolvedPath === "~"
            ? fallbackHome
            : resolvedPath.replace(/^~\/?/, `${fallbackHome}/`);
      }
    }

    setActiveServerId(serverId);
    setActiveSidebarTab("explorer");
    await setRoot(serverId, resolvedPath, serverName);
  };

  const handleOpenModalForServer = (srvId?: string) => {
    const target = srvId || activeServerId;
    if (!target) {
      setActiveSidebarTab("servers");
      return;
    }
    setModalTargetServerId(target);
    setShowOpenModal(true);
  };

  // Recent projects filtered strictly for active server
  const activeServerProjects = useMemo(() => {
    if (!activeServerId) return [];
    return recentProjects.filter((p) => p.server_id === activeServerId);
  }, [recentProjects, activeServerId]);

  // ==========================================
  // CASE 1: No Folder / Project Opened Yet
  // Render Categorized View by SSH Server
  // ==========================================
  if (!rootPath) {
    const isActiveConn = activeServerId ? isServerConnected(activeServerId) : false;
    const activeStatus = activeServerId ? serverStates[activeServerId] || "disconnected" : "disconnected";
    const isConnectingActive = activeStatus === "connecting" || connectingServerId === activeServerId;

    return (
      <div className="flex flex-col h-full overflow-y-auto select-none text-xs">
        {/* Section Header */}
        <div className="h-7 px-3 bg-vscode-sidebar/90 border-b border-vscode-border/40 flex items-center justify-between font-bold text-[11px] text-vscode-textBright uppercase flex-shrink-0">
          <div className="flex items-center gap-1.5 truncate">
            <FolderTree className="w-3.5 h-3.5 text-vscode-activityBarActive flex-shrink-0" />
            <span className="truncate">Remote Projects / 远程项目</span>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {activeServerId && (
              <button
                onClick={() => handleOpenModalForServer()}
                title="Open Remote Folder / 打开项目"
                className="p-1 hover:text-white hover:bg-vscode-hover rounded flex items-center gap-1 text-[11px] text-vscode-activityBarActive font-medium transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              disabled={isRefreshing}
              onClick={async () => {
                setIsRefreshing(true);
                try {
                  await Promise.all([loadServers(), loadRecentProjects()]);
                } finally {
                  setIsRefreshing(false);
                }
              }}
              title="Refresh Servers & Projects / 刷新服务器与最近项目"
              className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors text-vscode-textMuted disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin text-vscode-activityBarActive" : ""}`} />
            </button>
          </div>
        </div>

        {!activeServerId || !activeMeta ? (
          /* Empty State: No Active Server Selected */
          <div className="p-4 flex flex-col items-center justify-center text-center gap-3 flex-1 my-auto">
            <div className="p-3 rounded-2xl bg-vscode-bg border border-vscode-border text-vscode-textMuted">
              <Server className="w-8 h-8 opacity-60" />
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-vscode-textBright text-xs">
                未激活 SSH 服务器 / No Active Server
              </p>
              <p className="text-[11px] text-vscode-textMuted max-w-xs leading-relaxed">
                当前未激活任何 SSH 服务器。请前往“SSH SERVERS”选择并激活目标服务器以查看和打开远程项目。
              </p>
            </div>
            <button
              onClick={() => setActiveSidebarTab("servers")}
              className="mt-2 px-3.5 py-1.5 bg-vscode-activityBarActive text-white rounded-lg text-xs font-medium hover:brightness-110 transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Server className="w-3.5 h-3.5" />
              <span>前往 SSH SERVERS 激活</span>
            </button>
          </div>
        ) : (
          /* Active Server View: ONLY Show Active Server & Its Projects */
          <div className="p-3 flex flex-col gap-3 flex-1">
            {/* Active Server Card */}
            <div className="p-3 rounded-xl bg-vscode-selected/10 border border-vscode-activityBarActive/40 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div
                    className={`p-1 rounded-md flex-shrink-0 ${
                      isActiveConn
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-vscode-border/40 text-vscode-textMuted"
                    }`}
                  >
                    <Server className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-vscode-textBright truncate text-xs" title={activeMeta.name}>
                        {activeMeta.name}
                      </span>
                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-vscode-activityBarActive text-white font-medium flex-shrink-0">
                        Active
                      </span>
                      {isActiveConn && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-medium flex-shrink-0">
                          Online
                        </span>
                      )}
                      {!isActiveConn && !isConnectingActive && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-vscode-border text-vscode-textMuted font-mono flex-shrink-0">
                          Offline
                        </span>
                      )}
                      {isConnectingActive && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono flex-shrink-0 flex items-center gap-1">
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          Connecting
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-vscode-textMuted truncate">
                      {activeMeta.username}@{activeMeta.host}:{activeMeta.port}
                    </div>
                  </div>
                </div>

                {!isActiveConn && (
                  <button
                    onClick={() => handleConnectServer(activeServerId)}
                    disabled={isConnectingActive}
                    className="px-2 py-1 rounded bg-vscode-hover hover:bg-vscode-selected text-vscode-text hover:text-white text-[10px] font-medium transition-colors flex items-center gap-1 flex-shrink-0 cursor-pointer"
                    title="Connect to active SSH server"
                  >
                    {isConnectingActive ? (
                      <Loader2 className="w-3 h-3 animate-spin text-vscode-activityBarActive" />
                    ) : (
                      <Wifi className="w-3 h-3 text-emerald-400" />
                    )}
                    <span>Connect</span>
                  </button>
                )}
              </div>

              {/* Quick Shortcuts */}
              <div className="grid grid-cols-2 gap-1.5">
                {activeMeta.defaultWorkspace && (
                  <button
                    onClick={() =>
                      handleOpenProject(
                        activeServerId,
                        activeMeta.defaultWorkspace!,
                        activeMeta.name
                      )
                    }
                    className="p-1.5 rounded-lg bg-vscode-bg/70 border border-vscode-border hover:border-vscode-activityBarActive text-left flex items-center gap-1.5 group transition-colors truncate cursor-pointer"
                    title={`Default: ${activeMeta.defaultWorkspace}`}
                  >
                    <Sparkles className="w-3 h-3 text-amber-400 flex-shrink-0" />
                    <span className="truncate text-[10px] text-vscode-textBright">
                      Default Workspace
                    </span>
                  </button>
                )}

                <button
                  onClick={() => {
                    handleOpenProject(activeServerId, "~", activeMeta.name);
                  }}
                  className="p-1.5 rounded-lg bg-vscode-bg/70 border border-vscode-border hover:border-vscode-activityBarActive text-left flex items-center gap-1.5 group transition-colors truncate cursor-pointer"
                  title="User Home Directory (~)"
                >
                  <Folder className="w-3 h-3 text-sky-400 flex-shrink-0" />
                  <span className="truncate text-[10px] text-vscode-textBright">
                    Home (~)
                  </span>
                </button>
              </div>
            </div>

            {/* Primary Action Button */}
            <button
              onClick={() => handleOpenModalForServer(activeServerId)}
              className="w-full py-2.5 px-3 bg-vscode-activityBarActive text-white rounded-xl font-medium hover:brightness-110 transition-all flex items-center justify-center gap-2 shadow-xs text-xs group cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 group-hover:scale-105 transition-transform" />
              <span>Open Remote Folder / 打开远程项目</span>
            </button>

            {/* Recent Projects for Active Server */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-vscode-textMuted px-0.5">
                <span>Recent Projects / 最近项目</span>
                <span className="text-[10px] text-vscode-textMuted/60">
                  {activeServerProjects.length} {activeServerProjects.length === 1 ? "project" : "projects"}
                </span>
              </div>

              {activeServerProjects.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {activeServerProjects.map((p) => (
                    <div
                      key={p.id}
                      onClick={() =>
                        handleOpenProject(activeServerId, p.remote_path, activeMeta.name)
                      }
                      className="p-2 rounded-lg bg-vscode-bg/50 border border-vscode-border/50 hover:border-vscode-activityBarActive hover:bg-vscode-selected/10 cursor-pointer flex items-center justify-between group transition-all"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <Folder className="w-3.5 h-3.5 text-vscode-activityBarActive flex-shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-vscode-textBright truncate text-xs">
                            {p.project_name}
                          </div>
                          <div
                            className="text-[10px] font-mono text-vscode-textMuted truncate"
                            title={p.remote_path}
                          >
                            {p.remote_path}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {p.last_opened_at && (
                          <span className="text-[9px] text-vscode-textMuted/70 font-mono hidden sm:inline">
                            {formatTimeAgo(p.last_opened_at)}
                          </span>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            removeRecentProject(p.id);
                          }}
                          title="Remove project from history"
                          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-rose-400 hover:bg-vscode-border text-vscode-textMuted transition-all cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                        <ChevronRight className="w-3.5 h-3.5 text-vscode-textMuted group-hover:text-vscode-activityBarActive transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="px-3 py-3 rounded-lg bg-vscode-bg/30 border border-dashed border-vscode-border/60 text-[11px] text-vscode-textMuted flex items-center justify-between">
                  <span>当前激活服务器暂无最近项目记录</span>
                  <button
                    onClick={() => handleOpenModalForServer(activeServerId)}
                    className="text-vscode-activityBarActive hover:underline font-medium flex items-center gap-1 text-[11px] cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    打开目录
                  </button>
                </div>
              )}
            </div>

            {/* Bottom Switch Note */}
            <div className="mt-auto pt-2 border-t border-vscode-border/40 text-[10px] text-vscode-textMuted/70 flex items-center justify-between px-0.5">
              <span>如需切换或激活其他服务器：</span>
              <button
                onClick={() => setActiveSidebarTab("servers")}
                className="text-vscode-activityBarActive hover:underline font-medium flex items-center gap-1 cursor-pointer"
              >
                <span>前往 SSH SERVERS</span>
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        <OpenFolderModal
          isOpen={showOpenModal}
          onClose={() => setShowOpenModal(false)}
          targetServerId={modalTargetServerId || activeServerId}
        />
      </div>
    );
  }

  // Case 3: Folder IS opened
  const rootEntries = tree[rootPath] || [];
  const rootName = rootPath.split("/").filter(Boolean).pop() || rootPath;

  const handleRootContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenuPos({ x: e.clientX, y: e.clientY });
  };

  const handleContainerDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    if (dragOverPath !== rootPath) {
      setDragOverPath(rootPath);
    }
  };

  const handleContainerDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (dragOverPath === rootPath) {
      setDragOverPath(null);
    }
  };

  const handleContainerDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);
    if (!rootPath) return;

    const remoraRaw = e.dataTransfer.getData("application/remora-entry");
    if (remoraRaw) {
      try {
        const item = JSON.parse(remoraRaw);
        handleInternalMove(item, rootPath);
      } catch {}
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const filePaths: string[] = [];
      for (let i = 0; i < e.dataTransfer.files.length; i++) {
        const f = e.dataTransfer.files[i] as any;
        if (f.path) filePaths.push(f.path);
      }
      if (filePaths.length > 0) {
        handleDroppedPaths(filePaths, rootPath);
      }
    }
  };

  const handleInternalDrop = (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);

    const remoraRaw = e.dataTransfer.getData("application/remora-entry");
    if (remoraRaw) {
      try {
        const item = JSON.parse(remoraRaw);
        handleInternalMove(item, targetDir);
      } catch {}
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const filePaths: string[] = [];
      for (let i = 0; i < e.dataTransfer.files.length; i++) {
        const f = e.dataTransfer.files[i] as any;
        if (f.path) filePaths.push(f.path);
      }
      if (filePaths.length > 0) {
        handleDroppedPaths(filePaths, targetDir);
      }
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden select-none">
      {/* Explorer Section Title & Actions Header */}
      <div className="h-7 px-2.5 bg-vscode-sidebar/90 border-b border-vscode-border/40 flex items-center justify-between text-[11px] font-bold text-vscode-textBright group flex-shrink-0">
        <div
          onContextMenu={handleRootContextMenu}
          className="flex items-center gap-1.5 truncate min-w-0 flex-1 cursor-pointer hover:underline mr-1"
          title={`Server: ${activeMeta?.name || activeServerId}\nPath: ${rootPath}\nStatus: ${targetServerStatus}`}
        >
          <span className="text-[10px] text-vscode-activityBarActive font-mono px-1 py-0.2 rounded bg-vscode-activityBarActive/10 border border-vscode-activityBarActive/20 flex-shrink-0">
            {activeMeta?.name || "SSH"}
          </span>
          <span className="truncate uppercase font-bold text-vscode-textBright">{rootName}</span>
          {targetServerId && (
            <span
              className={`w-2 h-2 rounded-full flex-shrink-0 ${
                isTargetServerConn
                  ? "bg-emerald-400"
                  : targetServerStatus === "connecting"
                  ? "bg-amber-400 animate-ping"
                  : "bg-rose-400"
              }`}
              title={`Server status: ${targetServerStatus}`}
            />
          )}
        </div>

        {/* Action icons */}
        <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100 transition-opacity flex-shrink-0">
          <button
            title="Open Another Remote Folder / 切换或打开新项目"
            onClick={() => {
              setModalTargetServerId(activeServerId);
              setShowOpenModal(true);
            }}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors text-vscode-activityBarActive"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
          <button
            title="New File in Root"
            onClick={() => setCreatingType("file")}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors"
          >
            <FilePlus className="w-3.5 h-3.5" />
          </button>
          <button
            title="New Folder in Root"
            onClick={() => setCreatingType("dir")}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          <button
            title="Refresh Explorer / 刷新文件目录"
            disabled={isRefreshing}
            onClick={handleRefresh}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin text-vscode-activityBarActive" : ""}`} />
          </button>
          <button
            title="快速搜索并打开文件 (Ctrl+P)"
            onClick={() => window.dispatchEvent(new CustomEvent("remora:open-quick-open"))}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors text-sky-400 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          <button
            title={isFilterOpen ? "Close Filter / 关闭筛选" : "Filter Files / 快速筛选过滤文件"}
            onClick={() => {
              setIsFilterOpen((prev) => !prev);
              if (isFilterOpen) setFilterQuery("");
            }}
            className={`p-1 rounded transition-colors ${
              isFilterOpen || filterQuery
                ? "text-vscode-activityBarActive bg-vscode-activityBarActive/15"
                : "hover:text-white hover:bg-vscode-hover"
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
          </button>
          <button
            title="Collapse All Folders"
            onClick={collapseAll}
            className="p-1 hover:text-white hover:bg-vscode-hover rounded transition-colors"
          >
            <FoldHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            title="Close Workspace Folder"
            onClick={closeWorkspace}
            className="p-1 hover:text-rose-400 hover:bg-vscode-hover rounded transition-colors"
          >
            <FolderX className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Explorer Quick Filter Bar */}
      {isFilterOpen && (
        <div className="px-2 py-1.5 bg-[#202021] border-b border-vscode-border/60 flex items-center gap-1.5 flex-shrink-0">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-[#141414] border border-vscode-border focus-within:border-vscode-activityBarActive focus-within:ring-1 focus-within:ring-vscode-activityBarActive/40 rounded-md px-2 py-1 transition-all">
            <Search className="w-3.5 h-3.5 text-vscode-activityBarActive flex-shrink-0" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="过滤文件树名称..."
              className="flex-1 min-w-0 bg-transparent text-xs text-vscode-textBright placeholder:text-vscode-textMuted/60 focus:outline-none"
              autoFocus
            />
            {filterQuery && (
              <button
                onClick={() => setFilterQuery("")}
                className="text-vscode-textMuted hover:text-white p-0.5 rounded transition-colors cursor-pointer"
                title="清空筛选"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tree Content */}
      <div
        ref={treeScrollRef}
        onScroll={(e) => {
          if (isVirtualized) {
            setTreeScrollTop(e.currentTarget.scrollTop);
          }
        }}
        data-explorer-container="true"
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            useFileTreeStore.getState().clearSelection();
          }
        }}
        onContextMenu={handleRootContextMenu}
        onDragOver={handleContainerDragOver}
        onDragLeave={handleContainerDragLeave}
        onDrop={handleContainerDrop}
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-1 transition-all ${
          dragOverPath === rootPath
            ? "bg-vscode-selected/10 ring-2 ring-inset ring-vscode-activityBarActive/40"
            : ""
        }`}
      >
        {/* Offline Warning Banner with One-Click Reconnect */}
        {targetServerId && !isTargetServerConn && (
          <div className="mx-2 my-1.5 p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <AlertCircle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />
              <span className="truncate text-[11px]">
                {targetServerStatus === "connecting"
                  ? "Reconnecting to SSH server..."
                  : "SSH disconnected (已断开)"}
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                await handleConnectServer(targetServerId);
                if (rootPath) {
                  await refreshPath(rootPath);
                }
              }}
              disabled={targetServerStatus === "connecting"}
              className="px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 text-white font-medium text-[10px] flex items-center gap-1 flex-shrink-0 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-2.5 h-2.5 ${targetServerStatus === "connecting" ? "animate-spin" : ""}`} />
              <span>{targetServerStatus === "connecting" ? "Connecting..." : "Reconnect"}</span>
            </button>
          </div>
        )}

        {/* Creating new item in root */}
        {creatingType && (
          <div className="h-6 flex items-center px-3 min-w-0">
            <div className="flex-1 min-w-0">
              <NewItemInput
                onConfirm={async (name) => {
                  const type = creatingType;
                  setCreatingType(null);
                  try {
                    if (type === "file") {
                      await createFile(rootPath, name);
                    } else {
                      await createDir(rootPath, name);
                    }
                  } catch (err) {
                    showClipboardToast(
                      `${type === "file" ? "新建文件" : "新建文件夹"}失败: ${formatErrorMessage(err)}`,
                      3500,
                      "error"
                    );
                  }
                }}
                onCancel={() => setCreatingType(null)}
              />
            </div>
          </div>
        )}

        {/* Loading Spinner only on initial load when directory entries are not yet in memory */}
        {!tree[rootPath] && loadingPaths.includes(rootPath) && (
          <div className="flex flex-col items-center justify-center p-8 text-vscode-textMuted gap-2.5">
            <Loader2 className="w-5 h-5 animate-spin text-vscode-activityBarActive" />
            <span className="text-xs">Loading {rootPath}...</span>
          </div>
        )}

        {/* Directory Load Error Card (only when initial load failed and no cached entries exist) */}
        {dirErrors[rootPath] && !tree[rootPath] && !loadingPaths.includes(rootPath) && (
          <div className="m-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-xs text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
              <span>Failed to open directory</span>
            </div>
            <p className="text-[11px] leading-relaxed text-rose-300 font-mono break-all">
              {dirErrors[rootPath]}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <button
                onClick={() => refreshPath(rootPath)}
                className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 rounded text-[11px] flex items-center gap-1 transition-colors"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
              <button
                onClick={() => {
                  setModalTargetServerId(activeServerId);
                  setShowOpenModal(true);
                }}
                className="px-2.5 py-1 bg-vscode-hover hover:bg-vscode-selected text-white rounded text-[11px] flex items-center gap-1 transition-colors"
              >
                <FolderOpen className="w-3 h-3" />
                Change Folder
              </button>
              <button
                onClick={closeWorkspace}
                className="px-2.5 py-1 text-vscode-textMuted hover:text-white text-[11px] transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        )}

        {/* Tree Entries: Stay smoothly mounted whenever tree[rootPath] exists, preventing jarring flashes during refreshes */}
        {Boolean(tree[rootPath]) && (
          <>
            {dirErrors[rootPath] && (
              <div className="mx-2 my-1 px-2 py-1 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] flex items-center justify-between gap-1">
                <span className="truncate">Refresh failed: {dirErrors[rootPath]}</span>
                <button
                  onClick={() => refreshPath(rootPath, true)}
                  className="px-1.5 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/40 text-white text-[10px] cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
            {isVirtualized
              ? (() => {
                  const totalRows = flatTreeRows.length;
                  const startIdx = Math.max(
                    0,
                    Math.floor(treeScrollTop / TREE_ROW_HEIGHT) - TREE_OVERSCAN
                  );
                  const visibleCount =
                    Math.ceil(treeViewportHeight / TREE_ROW_HEIGHT) + TREE_OVERSCAN * 2;
                  const endIdx = Math.min(totalRows, startIdx + visibleCount);
                  const topPad = startIdx * TREE_ROW_HEIGHT;
                  const bottomPad = Math.max(0, (totalRows - endIdx) * TREE_ROW_HEIGHT);

                  return (
                    <>
                      {topPad > 0 && <div style={{ height: topPad }} aria-hidden="true" />}
                      {flatTreeRows.slice(startIdx, endIdx).map((row) => {
                        if (row.kind === "node") {
                          return (
                            <FileTreeNode
                              key={row.key}
                              entry={row.entry}
                              level={row.level}
                              onOpenFile={onOpenFile}
                              onInternalDrop={handleInternalDrop}
                              onPaste={(targetDir) => handlePasteToDirectory(targetDir)}
                              filterQuery={filterQuery}
                              visiblePaths={visiblePaths}
                              disableRecursion={true}
                              onRequestCreate={(dirPath, type) =>
                                setCreatingInDir({ dirPath, type })
                              }
                            />
                          );
                        }
                        if (row.kind === "creating") {
                          return (
                            <div
                              key={row.key}
                              style={{ paddingLeft: `${row.level * 14 + 6}px` }}
                              className="h-6 flex items-center pr-2 min-w-0 overflow-hidden"
                            >
                              <span className="w-4 mr-0.5 flex-shrink-0" />
                              <span className="mr-1.5 flex items-center flex-shrink-0">
                                {getFileIcon("new", row.createType === "dir", false)}
                              </span>
                              <div className="flex-1 min-w-0">
                                <NewItemInput
                                  onConfirm={async (name) => {
                                    const targetType = row.createType;
                                    const dirPath = row.dirPath;
                                    setCreatingInDir(null);
                                    try {
                                      if (targetType === "file") {
                                        await createFile(dirPath, name);
                                      } else {
                                        await createDir(dirPath, name);
                                      }
                                    } catch (err) {
                                      showClipboardToast(
                                        `${targetType === "file" ? "新建文件" : "新建文件夹"}失败: ${formatErrorMessage(err)}`,
                                        3500,
                                        "error"
                                      );
                                    }
                                  }}
                                  onCancel={() => setCreatingInDir(null)}
                                />
                              </div>
                            </div>
                          );
                        }
                        if (row.kind === "error") {
                          return (
                            <div
                              key={row.key}
                              style={{ paddingLeft: `${row.level * 14 + 8}px` }}
                              className="h-6 pr-2 flex items-center justify-between gap-1 text-[11px] text-rose-400 bg-rose-500/10 rounded"
                            >
                              <div className="flex items-center gap-1 min-w-0 flex-1 truncate" title={row.error}>
                                <AlertCircle className="w-3 h-3 flex-shrink-0 text-rose-400" />
                                <span className="truncate">{row.error}</span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  refreshPath(row.dirPath);
                                }}
                                className="px-1.5 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px] flex items-center gap-1 flex-shrink-0 transition-colors cursor-pointer"
                              >
                                <RefreshCw className="w-2.5 h-2.5" />
                                <span>Retry</span>
                              </button>
                            </div>
                          );
                        }
                        return (
                          <div
                            key={row.key}
                            style={{ paddingLeft: `${row.level * 14 + 10}px` }}
                            className="h-6 flex items-center text-[11px] text-vscode-textMuted/60 italic"
                          >
                            Empty folder
                          </div>
                        );
                      })}
                      {bottomPad > 0 && <div style={{ height: bottomPad }} aria-hidden="true" />}
                    </>
                  );
                })()
              : rootEntries.map((entry) => (
                  <FileTreeNode
                    key={entry.path}
                    entry={entry}
                    level={0}
                    onOpenFile={onOpenFile}
                    onInternalDrop={handleInternalDrop}
                    onPaste={(targetDir) => handlePasteToDirectory(targetDir)}
                    filterQuery={filterQuery}
                    visiblePaths={visiblePaths}
                  />
                ))}

            {rootEntries.length === 0 && !creatingType && (
              <div className="p-6 text-center text-xs text-vscode-textMuted flex flex-col items-center gap-2">
                <Folder className="w-8 h-8 text-vscode-textMuted/40" />
                <span className="font-medium text-vscode-textBright">Directory is empty</span>
                <span className="text-[11px] text-vscode-textMuted max-w-[200px] leading-relaxed">
                  No files found in <code className="font-mono text-vscode-textBright">{rootPath}</code>.
                </span>
                <div className="flex items-center gap-2 mt-2">
                  <button
                    onClick={() => setCreatingType("file")}
                    className="px-2.5 py-1 bg-vscode-selected text-white rounded text-[11px] flex items-center gap-1"
                  >
                    <FilePlus className="w-3 h-3" />
                    New File
                  </button>
                  <button
                    onClick={closeWorkspace}
                    className="px-2.5 py-1 bg-vscode-bg border border-vscode-border hover:text-white rounded text-[11px]"
                  >
                    Back to Projects
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <OutlineSection />

      {/* Root Context Menu */}
      {contextMenuPos && (
        <ContextMenu
          x={contextMenuPos.x}
          y={contextMenuPos.y}
          isDir={true}
          onClose={() => setContextMenuPos(null)}
          onNewFile={() => setCreatingType("file")}
          onNewFolder={() => setCreatingType("dir")}
          onPaste={() => handlePasteToDirectory(rootPath)}
          onRefresh={handleRefresh}
          onCopyPath={() => copyTextToClipboard(rootPath || "", { toastLabel: `已复制工作区路径: ${rootPath}` })}
          onCopyRelativePath={() => copyTextToClipboard(".", { toastLabel: "已复制相对路径: ." })}
          onOpenInTerminal={() => {
            const { activeSessionId, sendDataToActiveTerminal, addSession, sessions } = useTerminalStore.getState();
            useLayoutStore.getState().setTerminalOpen(true);
            if (useLayoutStore.getState().isMobile) {
              useLayoutStore.getState().setMobileTab("terminal");
            }
            if (activeSessionId) {
              sendDataToActiveTerminal(`cd ${shellQuotePath(rootPath || "~")}\r`);
            } else if (currentServerId || activeServerId) {
              const targetSrv = currentServerId || activeServerId!;
              const usedSlots = new Set(sessions.map((s) => s.slotNumber).filter(Boolean));
              let slotNumber = 1;
              while (usedSlots.has(slotNumber)) slotNumber++;

              addSession({
                id: `term-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                title: `${slotNumber}: bash`,
                serverId: targetSrv,
                initialDir: rootPath,
                status: "connecting",
                slotNumber,
              });
            }
          }}
          onDownload={
            rootPath && (currentServerId || activeServerId)
              ? () => {
                  const targetSrv = currentServerId || activeServerId!;
                  downloadFolder(targetSrv, rootPath);
                  const folderName = rootPath.split("/").filter(Boolean).pop() || "workspace";
                  showClipboardToast(`已开始打包下载工作区: ${folderName}`);
                }
              : undefined
          }
        />
      )}

      <OpenFolderModal
        isOpen={showOpenModal}
        onClose={() => setShowOpenModal(false)}
        targetServerId={modalTargetServerId || activeServerId}
      />

      {/* File Conflict Resolution Modal */}
      {currentConflict && (
        <FileConflictModal
          conflict={currentConflict}
          currentIndex={1}
          totalConflicts={conflicts.length}
          existingNames={tree[currentConflict.targetDir]?.map((e) => e.name) || []}
          onReplace={handleConflictReplace}
          onRename={handleConflictRename}
          onCancel={handleConflictCancel}
          onReplaceAll={conflicts.length > 1 ? handleConflictReplaceAll : undefined}
        />
      )}

      {/* Delete Confirmation Modal with Trash / Permanent Options */}
      {deleteTarget && (
        <DeleteConfirmModal
          target={deleteTarget}
          onConfirm={(permanent) => confirmDelete(permanent)}
          onCancel={cancelDelete}
        />
      )}
    </div>
  );
};

