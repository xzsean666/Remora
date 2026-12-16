import { create } from "zustand";
import { safeInvoke } from "../utils/tauriBridge";

export type TerminalCursorStyle = "bar" | "block" | "underline";

export interface UserSettings {
  editorFontSize: number;
  editorTabSize: number;
  editorWordWrap: boolean;
  editorShowWhitespace: boolean;
  editorTrimTrailingOnSave: boolean;
  terminalFontSize: number;
  terminalScrollback: number;
  terminalCursorStyle: TerminalCursorStyle;
  terminalCursorBlink: boolean;
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  editorFontSize: 13,
  editorTabSize: 2,
  editorWordWrap: false,
  editorShowWhitespace: false,
  editorTrimTrailingOnSave: false,
  terminalFontSize: 13,
  terminalScrollback: 5000,
  terminalCursorStyle: "bar",
  terminalCursorBlink: true,
};

const STORAGE_KEY = "remora_user_settings_v1";

function loadLocalSettings(): Partial<UserSettings> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function clampSettings(input: Partial<UserSettings>): UserSettings {
  return {
    editorFontSize: Math.min(22, Math.max(10, Number(input.editorFontSize ?? DEFAULT_USER_SETTINGS.editorFontSize))),
    editorTabSize: input.editorTabSize === 4 ? 4 : 2,
    editorWordWrap: Boolean(input.editorWordWrap ?? DEFAULT_USER_SETTINGS.editorWordWrap),
    editorShowWhitespace: Boolean(input.editorShowWhitespace ?? DEFAULT_USER_SETTINGS.editorShowWhitespace),
    editorTrimTrailingOnSave: Boolean(input.editorTrimTrailingOnSave ?? DEFAULT_USER_SETTINGS.editorTrimTrailingOnSave),
    terminalFontSize: Math.min(22, Math.max(10, Number(input.terminalFontSize ?? DEFAULT_USER_SETTINGS.terminalFontSize))),
    terminalScrollback: Math.min(50000, Math.max(1000, Number(input.terminalScrollback ?? DEFAULT_USER_SETTINGS.terminalScrollback))),
    terminalCursorStyle:
      input.terminalCursorStyle === "block" || input.terminalCursorStyle === "underline"
        ? input.terminalCursorStyle
        : "bar",
    terminalCursorBlink: Boolean(
      input.terminalCursorBlink ?? DEFAULT_USER_SETTINGS.terminalCursorBlink
    ),
  };
}

interface SettingsState extends UserSettings {
  loaded: boolean;
  initSettings: () => Promise<void>;
  updateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  resetSettings: () => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...clampSettings(loadLocalSettings()),
  loaded: false,

  initSettings: async () => {
    try {
      const raw = await safeInvoke<string | null>("get_preference", {
        key: STORAGE_KEY,
      });
      if (raw) {
        const parsed = clampSettings(JSON.parse(raw));
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        } catch {}
        set({ ...parsed, loaded: true });
        return;
      }
    } catch {
      // Fallback to localStorage values
    }
    set({ loaded: true });
  },

  updateSettings: async (patch) => {
    const state = get();
    const merged = clampSettings({
      editorFontSize: state.editorFontSize,
      editorTabSize: state.editorTabSize,
      editorWordWrap: state.editorWordWrap,
      editorShowWhitespace: state.editorShowWhitespace,
      editorTrimTrailingOnSave: state.editorTrimTrailingOnSave,
      terminalFontSize: state.terminalFontSize,
      terminalScrollback: state.terminalScrollback,
      terminalCursorStyle: state.terminalCursorStyle,
      terminalCursorBlink: state.terminalCursorBlink,
      ...patch,
    });
    set(merged);
    const json = JSON.stringify(merged);
    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch {}
    try {
      await safeInvoke("set_preference", { key: STORAGE_KEY, value: json });
    } catch {
      // ignore in browser preview
    }
  },

  resetSettings: async () => {
    await get().updateSettings(DEFAULT_USER_SETTINGS);
  },
}));
