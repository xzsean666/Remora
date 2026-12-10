import { create } from "zustand";
import { safeInvoke as invoke } from "../utils/tauriBridge";

export type SidebarTab = "explorer" | "search" | "servers" | "git" | "snippets" | "transfers" | "ports" | "settings";
export type MobileTab = "workspace" | "editor" | "terminal";

interface LayoutPreferences {
  sidebar_width?: number;
  terminal_height?: number;
  sidebar_visible?: boolean;
  terminal_visible?: boolean;
  editor_visible?: boolean;
  active_sidebar_tab?: string;
}

interface LayoutState {
  sidebarWidth: number;
  terminalHeight: number;
  isSidebarOpen: boolean;
  isTerminalOpen: boolean;
  isEditorOpen: boolean;
  activeSidebarTab: SidebarTab;

  // Mobile responsive layout
  isMobile: boolean;
  mobileTab: MobileTab;
  setIsMobile: (isMobile: boolean) => void;
  setMobileTab: (tab: MobileTab) => void;

  setSidebarWidth: (width: number) => void;
  setTerminalHeight: (height: number) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  setTerminalOpen: (open: boolean) => void;
  toggleEditor: () => void;
  setEditorOpen: (open: boolean) => void;
  setActiveSidebarTab: (tab: SidebarTab) => void;
  toggleSidebarTab: (tab: SidebarTab) => void;
  resetLayout: () => void;
  initFromPreferences: (options?: { isAuxiliary?: boolean }) => Promise<void>;
  persistPreferences: () => Promise<void>;
}

let saveTimeout: ReturnType<typeof setTimeout> | null = null;

export const useLayoutStore = create<LayoutState>((set, get) => ({
  sidebarWidth: 260,
  terminalHeight: 240,
  isSidebarOpen: true,
  isTerminalOpen: true,
  isEditorOpen: true,
  activeSidebarTab: "explorer",

  isMobile: typeof window !== "undefined" ? window.innerWidth < 768 : false,
  mobileTab: "workspace",
  setIsMobile: (isMobile: boolean) => set({ isMobile }),
  setMobileTab: (tab: MobileTab) => set({ mobileTab: tab }),

  setSidebarWidth: (width: number) => {
    const maxWidth = typeof window !== "undefined" ? Math.max(260, Math.min(600, window.innerWidth - 300)) : 600;
    const clamped = Math.max(160, Math.min(maxWidth, width));
    set({ sidebarWidth: clamped });
    get().persistPreferences();
  },

  setTerminalHeight: (height: number) => {
    const maxHeight = typeof window !== "undefined" ? Math.max(160, Math.min(600, window.innerHeight - 160)) : 600;
    const clamped = Math.max(100, Math.min(maxHeight, height));
    set({ terminalHeight: clamped });
    get().persistPreferences();
  },

  resetLayout: () => {
    set({
      sidebarWidth: 260,
      terminalHeight: 240,
      isSidebarOpen: true,
      isTerminalOpen: true,
      isEditorOpen: true,
    });
    get().persistPreferences();
  },

  toggleSidebar: () => {
    set((state) => ({ isSidebarOpen: !state.isSidebarOpen }));
    get().persistPreferences();
  },

  setSidebarOpen: (open: boolean) => {
    set({ isSidebarOpen: open });
    get().persistPreferences();
  },

  toggleTerminal: () => {
    set((state) => ({ isTerminalOpen: !state.isTerminalOpen }));
    get().persistPreferences();
  },

  setTerminalOpen: (open: boolean) => {
    set({ isTerminalOpen: open });
    get().persistPreferences();
  },

  toggleEditor: () => {
    set((state) => ({ isEditorOpen: !state.isEditorOpen }));
    get().persistPreferences();
  },

  setEditorOpen: (open: boolean) => {
    set({ isEditorOpen: open });
    get().persistPreferences();
  },

  setActiveSidebarTab: (tab: SidebarTab) => {
    // Programmatic tab navigation always ensures sidebar is open
    set({ activeSidebarTab: tab, isSidebarOpen: true });
    get().persistPreferences();
  },

  toggleSidebarTab: (tab: SidebarTab) => {
    // ActivityBar icon click toggles sidebar if clicking the already open active tab
    const { activeSidebarTab, isSidebarOpen } = get();
    if (activeSidebarTab === tab && isSidebarOpen) {
      set({ isSidebarOpen: false });
    } else {
      set({ activeSidebarTab: tab, isSidebarOpen: true });
    }
    get().persistPreferences();
  },

  initFromPreferences: async (options?: { isAuxiliary?: boolean }) => {
    const isAux = Boolean(options?.isAuxiliary);
    try {
      const prefs = await invoke<LayoutPreferences>("get_layout_preferences");
      if (prefs) {
        set({
          sidebarWidth: prefs.sidebar_width ?? 260,
          terminalHeight: prefs.terminal_height ?? 240,
          isSidebarOpen: isAux ? true : (prefs.sidebar_visible ?? true),
          isTerminalOpen: isAux ? false : (prefs.terminal_visible ?? true),
          isEditorOpen: prefs.editor_visible ?? true,
          activeSidebarTab: isAux
            ? "explorer"
            : ((prefs.active_sidebar_tab as SidebarTab) ?? "explorer"),
        });
        return;
      }
    } catch {
      // Running outside Tauri (browser preview or mock)
    }
    if (isAux) {
      // New windows always start on Explorer with collapsed terminal without clobbering saved main-window prefs
      set({
        isSidebarOpen: true,
        isTerminalOpen: false,
        activeSidebarTab: "explorer",
      });
    }
  },

  persistPreferences: async () => {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(async () => {
      const state = get();
      const payload: LayoutPreferences = {
        sidebar_width: state.sidebarWidth,
        terminal_height: state.terminalHeight,
        sidebar_visible: state.isSidebarOpen,
        terminal_visible: state.isTerminalOpen,
        editor_visible: state.isEditorOpen,
        active_sidebar_tab: state.activeSidebarTab,
      };
      try {
        await invoke("set_layout_preferences", { prefs: payload });
      } catch {
        // Ignore error in non-tauri test environments
      }
    }, 300);
  },
}));
