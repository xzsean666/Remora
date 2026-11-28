import { create } from "zustand";

export interface HostKeyChallenge {
  serverId: string;
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  expectedFingerprint?: string;
  isMismatch: boolean;
}

interface HostKeyState {
  challenge: HostKeyChallenge | null;
  resolvePromise: ((mode: "tofu" | "override" | null) => void) | null;
  requestTrust: (challenge: HostKeyChallenge) => Promise<"tofu" | "override" | null>;
  accept: () => void;
  cancel: () => void;
}

export const useHostKeyStore = create<HostKeyState>((set, get) => ({
  challenge: null,
  resolvePromise: null,

  requestTrust: (challenge) => {
    const prevResolver = get().resolvePromise;
    if (prevResolver) {
      prevResolver(null);
    }
    return new Promise((resolve) => {
      set({ challenge, resolvePromise: resolve });
    });
  },

  accept: () => {
    const { challenge, resolvePromise } = get();
    set({ challenge: null, resolvePromise: null });
    if (resolvePromise) {
      resolvePromise(challenge?.isMismatch ? "override" : "tofu");
    }
  },

  cancel: () => {
    const { resolvePromise } = get();
    set({ challenge: null, resolvePromise: null });
    if (resolvePromise) {
      resolvePromise(null);
    }
  },
}));
