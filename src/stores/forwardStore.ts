import { create } from "zustand";
import { safeInvoke } from "../utils/tauriBridge";

export interface PortForwardRule {
  id: string;
  server_id: string;
  label?: string | null;
  local_port: number;
  remote_host: string;
  remote_port: number;
  auto_start: boolean;
  created_at: number;
}

export interface PortForwardStatus {
  rule: PortForwardRule;
  active: boolean;
  active_connections: number;
  error?: string | null;
}

export interface ListeningPortInfo {
  protocol: string;
  bind_address: string;
  port: number;
  process?: string | null;
}

interface ForwardState {
  forwards: PortForwardStatus[];
  listeningPorts: ListeningPortInfo[];
  loading: boolean;
  probing: boolean;

  fetchForwards: (serverId?: string) => Promise<void>;
  saveAndStartForward: (rule: PortForwardRule, startNow?: boolean) => Promise<void>;
  startForward: (ruleId: string, serverId?: string) => Promise<void>;
  stopForward: (ruleId: string, serverId?: string) => Promise<void>;
  deleteForward: (ruleId: string, serverId?: string) => Promise<void>;
  probeListeningPorts: (serverId: string) => Promise<void>;
}

export const useForwardStore = create<ForwardState>((set, get) => ({
  forwards: [],
  listeningPorts: [],
  loading: false,
  probing: false,

  fetchForwards: async (serverId?: string) => {
    set({ loading: true });
    try {
      const list = await safeInvoke<PortForwardStatus[]>("forward_list", {
        serverId: serverId || null,
      });
      set({ forwards: list || [], loading: false });
    } catch {
      set({ loading: false });
    }
  },

  saveAndStartForward: async (rule: PortForwardRule, startNow = true) => {
    await safeInvoke("forward_save", { rule });
    if (startNow) {
      await safeInvoke("forward_start", { ruleId: rule.id });
    }
    await get().fetchForwards(rule.server_id);
  },

  startForward: async (ruleId: string, serverId?: string) => {
    await safeInvoke("forward_start", { ruleId });
    await get().fetchForwards(serverId);
  },

  stopForward: async (ruleId: string, serverId?: string) => {
    await safeInvoke("forward_stop", { ruleId });
    await get().fetchForwards(serverId);
  },

  deleteForward: async (ruleId: string, serverId?: string) => {
    await safeInvoke("forward_delete", { ruleId });
    await get().fetchForwards(serverId);
  },

  probeListeningPorts: async (serverId: string) => {
    set({ probing: true });
    try {
      const list = await safeInvoke<ListeningPortInfo[]>("probe_remote_listening_ports", {
        serverId,
      });
      set({ listeningPorts: list || [], probing: false });
    } catch (e) {
      set({ probing: false });
      throw e;
    }
  },
}));
