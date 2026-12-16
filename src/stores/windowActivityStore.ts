import { create } from "zustand";

export interface WindowActivitySnapshot {
  isWindowFocused: boolean;
  isWindowMinimized: boolean;
  isPageVisible: boolean;
}

interface WindowActivityState extends WindowActivitySnapshot {
  setWindowFocused: (focused: boolean) => void;
  setWindowMinimized: (minimized: boolean) => void;
  setPageVisible: (visible: boolean) => void;
  resetWindowActivity: () => void;
}

function getInitialPageVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

function getInitialWindowFocused(): boolean {
  if (typeof document === "undefined") return true;
  try {
    return document.hasFocus();
  } catch {
    return true;
  }
}

export function isWindowForeground(
  state: Pick<WindowActivitySnapshot, "isWindowMinimized" | "isPageVisible">
): boolean {
  return !state.isWindowMinimized && state.isPageVisible;
}

function syncWindowBackgroundAttr(
  state: Pick<WindowActivitySnapshot, "isWindowMinimized" | "isPageVisible">
) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  if (isWindowForeground(state)) {
    root.removeAttribute("data-window-background");
  } else {
    root.setAttribute("data-window-background", "true");
  }
}

export const useWindowActivityStore = create<WindowActivityState>((set, get) => ({
  isWindowFocused: getInitialWindowFocused(),
  isWindowMinimized: false,
  isPageVisible: getInitialPageVisible(),

  setWindowFocused: (focused: boolean) => {
    if (get().isWindowFocused === focused) return;
    set({ isWindowFocused: focused });
  },

  setWindowMinimized: (minimized: boolean) => {
    const prev = get();
    if (prev.isWindowMinimized === minimized) return;
    const next = { isWindowMinimized: minimized, isPageVisible: prev.isPageVisible };
    syncWindowBackgroundAttr(next);
    set({ isWindowMinimized: minimized });
  },

  setPageVisible: (visible: boolean) => {
    const prev = get();
    if (prev.isPageVisible === visible) return;
    const next = { isWindowMinimized: prev.isWindowMinimized, isPageVisible: visible };
    syncWindowBackgroundAttr(next);
    set({ isPageVisible: visible });
  },

  resetWindowActivity: () => {
    const next = {
      isWindowFocused: true,
      isWindowMinimized: false,
      isPageVisible: true,
    };
    syncWindowBackgroundAttr(next);
    set(next);
  },
}));
