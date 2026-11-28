import { safeInvoke, formatErrorMessage } from "./tauriBridge";
import { useHostKeyStore, type HostKeyChallenge } from "../stores/hostKeyStore";

function parseHostKeyChallenge(serverId: string, rawMsg: string): HostKeyChallenge | null {
  if (rawMsg.includes("HOST_KEY_UNVERIFIED|")) {
    const idx = rawMsg.indexOf("HOST_KEY_UNVERIFIED|");
    const parts = rawMsg.slice(idx).split("|");
    if (parts.length >= 5) {
      return {
        serverId,
        host: parts[1],
        port: Number(parts[2]) || 22,
        algorithm: parts[3],
        fingerprint: parts[4].trim(),
        isMismatch: false,
      };
    }
  } else if (rawMsg.includes("HOST_KEY_MISMATCH|")) {
    const idx = rawMsg.indexOf("HOST_KEY_MISMATCH|");
    const parts = rawMsg.slice(idx).split("|");
    if (parts.length >= 6) {
      return {
        serverId,
        host: parts[1],
        port: Number(parts[2]) || 22,
        algorithm: parts[3],
        expectedFingerprint: parts[4].trim(),
        fingerprint: parts[5].trim(),
        isMismatch: true,
      };
    }
  }
  return null;
}

/**
 * Connects to an SSH server with Trust-On-First-Use (TOFU) interactive host key prompt.
 */
export async function connectServerWithTofu(serverId: string): Promise<void> {
  try {
    await safeInvoke("connect_server", { serverId });
  } catch (err) {
    const msg = formatErrorMessage(err);
    const challenge = parseHostKeyChallenge(serverId, msg);
    if (!challenge) {
      throw err;
    }

    const trustDecision = await useHostKeyStore.getState().requestTrust(challenge);
    if (!trustDecision) {
      throw new Error("已取消连接：未确认 SSH 主机公钥指纹");
    }

    await safeInvoke("connect_server", { serverId, trustMode: trustDecision });
  }
}
