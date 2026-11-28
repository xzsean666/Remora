import { EditorState } from "@codemirror/state";

export interface EditorCacheEntry {
  state: EditorState;
  scrollTop: number;
  scrollLeft: number;
}

const MAX_EDITOR_CACHE_ENTRIES = 30;

// Bounded LRU cache keyed by `${serverId}::${path}` across tab switches/unmounts
const editorCache = new Map<string, EditorCacheEntry>();

export function getTabKey(serverId: string, path: string): string {
  return `${serverId}::${path}`;
}

export function getEditorCache(tabKey: string): EditorCacheEntry | undefined {
  const hit = editorCache.get(tabKey);
  if (hit) {
    // Refresh LRU order
    editorCache.delete(tabKey);
    editorCache.set(tabKey, hit);
  }
  return hit;
}

export function setEditorCache(tabKey: string, entry: EditorCacheEntry): void {
  if (editorCache.has(tabKey)) {
    editorCache.delete(tabKey);
  } else if (editorCache.size >= MAX_EDITOR_CACHE_ENTRIES) {
    const oldestKey = editorCache.keys().next().value;
    if (oldestKey !== undefined) {
      editorCache.delete(oldestKey);
    }
  }
  editorCache.set(tabKey, entry);
}

export function clearEditorCache(tabKey?: string): void {
  if (tabKey) {
    editorCache.delete(tabKey);
  } else {
    editorCache.clear();
  }
}
