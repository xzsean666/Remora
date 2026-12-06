import { create } from "zustand";
import {
  searchInFiles,
  safeInvoke,
  type SearchResult,
  formatErrorMessage,
} from "../utils/tauriBridge";

interface ReadFileResult {
  content: string;
  mtime: number;
}

interface WriteFileResult {
  success: boolean;
  new_mtime: number;
}
import { convertLineEnding, detectLineEnding } from "../utils/lineEnding";
import { clearEditorCache, getTabKey } from "../utils/editorCache";
import { extractSymbolsFromText } from "../utils/outline";
import { showClipboardToast } from "../utils/clipboard";
import { useEditorStore } from "./editorStore";

export interface SearchRegexOptions {
  isCaseSensitive: boolean;
  isWholeWord: boolean;
  isRegex: boolean;
}

/**
 * Builds a global multiline RegExp matching the backend search parameters.
 */
export function buildSearchRegex(
  query: string,
  opts: SearchRegexOptions
): RegExp {
  const escaped = opts.isRegex
    ? query
    : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = opts.isWholeWord ? `\\b(?:${escaped})\\b` : escaped;
  const flags = opts.isCaseSensitive ? "gm" : "gim";
  return new RegExp(pattern, flags);
}

/**
 * Applies search replacement on text, counting matches without expanding `$` tokens in literal mode.
 */
export function applyTextReplacement(
  source: string,
  regex: RegExp,
  replacement: string,
  isRegex: boolean
): { next: string; count: number } {
  const countRegex = new RegExp(regex.source, regex.flags);
  const matches = source.match(countRegex);
  const count = matches ? matches.length : 0;
  if (count === 0) {
    return { next: source, count: 0 };
  }
  const replaceRegex = new RegExp(regex.source, regex.flags);
  const next = isRegex
    ? source.replace(replaceRegex, replacement)
    : source.replace(replaceRegex, () => replacement);
  return { next, count };
}

interface SearchState {
  query: string;
  replaceQuery: string;
  showReplace: boolean;
  isCaseSensitive: boolean;
  isWholeWord: boolean;
  isRegex: boolean;
  includePattern: string;
  excludePattern: string;
  showDetails: boolean;

  searching: boolean;
  replacing: boolean;
  results: SearchResult | null;
  error: string | null;
  collapsedFiles: Record<string, boolean>;

  setQuery: (query: string) => void;
  setReplaceQuery: (replaceQuery: string) => void;
  toggleShowReplace: () => void;
  toggleCaseSensitive: () => void;
  toggleWholeWord: () => void;
  toggleRegex: () => void;
  setIncludePattern: (pat: string) => void;
  setExcludePattern: (pat: string) => void;
  setShowDetails: (show: boolean) => void;
  toggleShowDetails: () => void;

  toggleFileCollapse: (filePath: string) => void;
  collapseAll: () => void;
  expandAll: () => void;
  clearSearch: () => void;

  executeSearch: (serverId: string, rootPath: string) => Promise<void>;
  replaceInFiles: (
    serverId: string,
    rootPath: string,
    filePaths?: string[]
  ) => Promise<{ replacedMatches: number; replacedFiles: number }>;
}

export const useSearchStore = create<SearchState>((set, get) => ({
  query: "",
  replaceQuery: "",
  showReplace: false,
  isCaseSensitive: false,
  isWholeWord: false,
  isRegex: false,
  includePattern: "",
  excludePattern: "",
  showDetails: false,

  searching: false,
  replacing: false,
  results: null,
  error: null,
  collapsedFiles: {},

  setQuery: (query: string) => set({ query }),
  setReplaceQuery: (replaceQuery: string) => set({ replaceQuery }),
  toggleShowReplace: () => set((s) => ({ showReplace: !s.showReplace })),
  toggleCaseSensitive: () => set((s) => ({ isCaseSensitive: !s.isCaseSensitive })),
  toggleWholeWord: () => set((s) => ({ isWholeWord: !s.isWholeWord })),
  toggleRegex: () => set((s) => ({ isRegex: !s.isRegex })),
  setIncludePattern: (includePattern: string) => set({ includePattern }),
  setExcludePattern: (excludePattern: string) => set({ excludePattern }),
  setShowDetails: (showDetails: boolean) => set({ showDetails }),
  toggleShowDetails: () => set((s) => ({ showDetails: !s.showDetails })),

  toggleFileCollapse: (filePath: string) => {
    set((s) => ({
      collapsedFiles: {
        ...s.collapsedFiles,
        [filePath]: !s.collapsedFiles[filePath],
      },
    }));
  },

  collapseAll: () => {
    const { results } = get();
    if (!results) return;
    const collapsed: Record<string, boolean> = {};
    for (const file of results.files) {
      collapsed[file.path] = true;
    }
    set({ collapsedFiles: collapsed });
  },

  expandAll: () => {
    set({ collapsedFiles: {} });
  },

  clearSearch: () => {
    set({
      query: "",
      results: null,
      error: null,
      collapsedFiles: {},
      searching: false,
    });
  },

  executeSearch: async (serverId: string, rootPath: string) => {
    const { query, isCaseSensitive, isWholeWord, isRegex, includePattern, excludePattern } = get();
    const trimmed = query.trim();
    if (!trimmed) {
      set({ results: null, error: null, searching: false });
      return;
    }

    set({ searching: true, error: null });
    try {
      const res = await searchInFiles({
        serverId,
        rootPath,
        query: trimmed,
        caseSensitive: isCaseSensitive,
        wholeWord: isWholeWord,
        isRegex,
        includePattern: includePattern.trim() || undefined,
        excludePattern: excludePattern.trim() || undefined,
        maxResults: 1000,
      });
      set({
        results: res,
        searching: false,
        collapsedFiles: {},
      });
    } catch (err: any) {
      set({
        error: formatErrorMessage(err),
        searching: false,
      });
    }
  },

  replaceInFiles: async (serverId: string, rootPath: string, filePaths?: string[]) => {
    const { query, replaceQuery, isCaseSensitive, isWholeWord, isRegex, results } = get();
    const trimmed = query.trim();
    if (!trimmed || !results || results.files.length === 0) {
      return { replacedMatches: 0, replacedFiles: 0 };
    }

    let regex: RegExp;
    try {
      regex = buildSearchRegex(trimmed, { isCaseSensitive, isWholeWord, isRegex });
    } catch (err: any) {
      const msg = `无效的正则表达式: ${formatErrorMessage(err)}`;
      set({ error: msg });
      showClipboardToast(msg, 3000, "error");
      return { replacedMatches: 0, replacedFiles: 0 };
    }

    const targets = filePaths && filePaths.length > 0
      ? results.files.filter((f) => filePaths.includes(f.path))
      : results.files;
    if (targets.length === 0) {
      return { replacedMatches: 0, replacedFiles: 0 };
    }

    set({ replacing: true, error: null });
    let replacedMatches = 0;
    let replacedFiles = 0;
    const failedFiles: string[] = [];

    for (const file of targets) {
      try {
        const editorState = useEditorStore.getState();
        const openTab = editorState.tabs.find(
          (t) => t.serverId === serverId && t.path === file.path
        );

        // If tab has unsaved edits, replace within editor buffer instead of overwriting disk directly.
        if (openTab && openTab.isDirty) {
          const { next, count } = applyTextReplacement(
            openTab.content,
            regex,
            replaceQuery,
            isRegex
          );
          if (count > 0) {
            editorState.updateContent(file.path, next, serverId);
            if (editorState.activeTabKey !== getTabKey(serverId, file.path)) {
              clearEditorCache(getTabKey(serverId, file.path));
            }
            replacedMatches += count;
            replacedFiles++;
          }
          continue;
        }

        const readRes = await safeInvoke<ReadFileResult>("sftp_read_file", {
          serverId,
          path: file.path,
        });
        const detectedEnding = detectLineEnding(readRes.content);
        const normalized = convertLineEnding(readRes.content, "LF");
        const { next, count } = applyTextReplacement(
          normalized,
          regex,
          replaceQuery,
          isRegex
        );
        if (count === 0) continue;

        const serialized = convertLineEnding(next, detectedEnding);
        const writeRes = await safeInvoke<WriteFileResult>("sftp_write_file", {
          serverId,
          path: file.path,
          content: serialized,
          expectedMtime: readRes.mtime,
        });

        if (writeRes.success) {
          replacedMatches += count;
          replacedFiles++;

          if (openTab) {
            const tabKey = getTabKey(serverId, file.path);
            if (useEditorStore.getState().activeTabKey !== tabKey) {
              clearEditorCache(tabKey);
            }
            useEditorStore.setState((st) => ({
              tabs: st.tabs.map((t) =>
                t.serverId === serverId && t.path === file.path
                  ? {
                      ...t,
                      content: next,
                      savedContent: next,
                      mtime: writeRes.new_mtime,
                      isDirty: false,
                      lineEnding: detectedEnding,
                      symbols: extractSymbolsFromText(next, file.path),
                    }
                  : t
              ),
            }));
          }
        }
      } catch (err: any) {
        failedFiles.push(`${file.relative_path}: ${formatErrorMessage(err)}`);
      }
    }

    set({ replacing: false });
    if (failedFiles.length > 0) {
      const msg = `部分文件替换失败 (${failedFiles.length}): ${failedFiles[0]}`;
      set({ error: msg });
      showClipboardToast(msg, 4000, "error");
    } else if (replacedFiles > 0) {
      showClipboardToast(
        `已替换 ${replacedFiles} 个文件中的 ${replacedMatches} 处匹配`,
        2500,
        "success"
      );
    } else {
      showClipboardToast("未匹配到可替换内容", 2000, "info");
    }

    await get().executeSearch(serverId, rootPath);
    return { replacedMatches, replacedFiles };
  },
}));
