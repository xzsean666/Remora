import { create } from "zustand";
import { getServerOverview, type ServerOverview, formatErrorMessage } from "../utils/tauriBridge";
import {
  isWindowForeground,
  useWindowActivityStore,
  type WindowActivitySnapshot,
} from "./windowActivityStore";

export const OVERVIEW_MODAL_POLL_MS = 5000;
export const OVERVIEW_FOREGROUND_POLL_MS = 15000;
export const OVERVIEW_UNFOCUSED_POLL_MS = 30000;

export function getOverviewPollIntervalMs(
  isModalOpen: boolean,
  activity: WindowActivitySnapshot
): number | null {
  if (!isWindowForeground(activity)) {
    return null;
  }
  if (isModalOpen) {
    return OVERVIEW_MODAL_POLL_MS;
  }
  return activity.isWindowFocused
    ? OVERVIEW_FOREGROUND_POLL_MS
    : OVERVIEW_UNFOCUSED_POLL_MS;
}

interface ServerOverviewState {
  overview: ServerOverview | null;
  isLoading: boolean;
  error: string | null;
  lastUpdated: number | null;
  currentServerId: string | null;

  // Modal & Mobile bar state
  isModalOpen: boolean;
  isMobileMicroBarVisible: boolean;

  setIsModalOpen: (open: boolean) => void;
  toggleModal: () => void;
  setMobileMicroBarVisible: (visible: boolean) => void;

  fetchOverview: (serverId: string, silent?: boolean) => Promise<void>;
  startPolling: (serverId: string) => void;
  stopPolling: () => void;
  reset: () => void;
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let activePollingServerId: string | null = null;
let pollGeneration = 0;
let activitySubscribed = false;

function clearScheduledPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

export const useServerOverviewStore = create<ServerOverviewState>((set, get) => {
  const scheduleNextPoll = () => {
    clearScheduledPoll();
    if (!activePollingServerId) return;

    const intervalMs = getOverviewPollIntervalMs(
      get().isModalOpen,
      useWindowActivityStore.getState()
    );
    if (intervalMs === null) {
      return;
    }

    const scheduledServerId = activePollingServerId;
    const scheduledGen = pollGeneration;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (pollGeneration !== scheduledGen || activePollingServerId !== scheduledServerId) {
        return;
      }
      await get().fetchOverview(scheduledServerId, true);
      if (pollGeneration === scheduledGen && activePollingServerId === scheduledServerId) {
        scheduleNextPoll();
      }
    }, intervalMs);
  };

  if (!activitySubscribed) {
    activitySubscribed = true;
    useWindowActivityStore.subscribe((state, prevState) => {
      const wasForeground = isWindowForeground(prevState);
      const nowForeground = isWindowForeground(state);
      const activityChanged =
        wasForeground !== nowForeground ||
        prevState.isWindowFocused !== state.isWindowFocused;

      if (!activityChanged || !activePollingServerId) {
        return;
      }

      if (!wasForeground && nowForeground) {
        const last = get().lastUpdated;
        if (!last || Date.now() - last >= OVERVIEW_MODAL_POLL_MS) {
          void get().fetchOverview(activePollingServerId, true);
        }
      }

      scheduleNextPoll();
    });
  }

  const handleModalVisibilityTransition = (open: boolean) => {
    set({ isModalOpen: open });
    if (open && activePollingServerId) {
      const { lastUpdated, overview } = get();
      if (!lastUpdated || Date.now() - lastUpdated >= OVERVIEW_MODAL_POLL_MS) {
        void get().fetchOverview(activePollingServerId, Boolean(overview));
      }
    }
    scheduleNextPoll();
  };

  return {
    overview: null,
    isLoading: false,
    error: null,
    lastUpdated: null,
    currentServerId: null,

    isModalOpen: false,
    isMobileMicroBarVisible: true,

    setIsModalOpen: (open: boolean) => handleModalVisibilityTransition(open),
    toggleModal: () => handleModalVisibilityTransition(!get().isModalOpen),
    setMobileMicroBarVisible: (visible: boolean) => set({ isMobileMicroBarVisible: visible }),

    fetchOverview: async (serverId: string, silent = false) => {
      if (!serverId) return;
      if (!silent) {
        set({ isLoading: true, error: null });
      }

      try {
        const data = await getServerOverview(serverId);
        set({
          overview: data,
          isLoading: false,
          error: null,
          lastUpdated: Date.now(),
          currentServerId: serverId,
        });
      } catch (err) {
        const msg = formatErrorMessage(err);
        console.warn(`[ServerOverview] Failed to fetch overview for ${serverId}:`, msg);
        set({
          isLoading: false,
          error: msg,
        });
      }
    },

    startPolling: (serverId: string) => {
      if (!serverId) {
        get().stopPolling();
        return;
      }

      if (activePollingServerId === serverId && pollTimer) {
        // Already polling this server
        return;
      }

      get().stopPolling();
      pollGeneration += 1;
      activePollingServerId = serverId;
      set({ currentServerId: serverId });

      // Immediate initial fetch when foregrounded; otherwise defer until restored
      if (isWindowForeground(useWindowActivityStore.getState())) {
        void get().fetchOverview(serverId, false);
      }
      scheduleNextPoll();
    },

    stopPolling: () => {
      pollGeneration += 1;
      clearScheduledPoll();
      activePollingServerId = null;
    },

    reset: () => {
      get().stopPolling();
      set({
        overview: null,
        isLoading: false,
        error: null,
        lastUpdated: null,
        currentServerId: null,
        isModalOpen: false,
      });
    },
  };
});
