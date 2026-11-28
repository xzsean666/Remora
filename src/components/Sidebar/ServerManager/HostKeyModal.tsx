import React from "react";
import { ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useHostKeyStore } from "../../../stores/hostKeyStore";

export const HostKeyModal: React.FC = () => {
  const { challenge, accept, cancel } = useHostKeyStore();
  if (!challenge) return null;

  const isMismatch = challenge.isMismatch;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs select-none"
      onClick={cancel}
    >
      <div
        className={`w-full max-w-md bg-[#1e1e1e] border rounded-xl shadow-2xl overflow-hidden flex flex-col text-xs text-vscode-text ${
          isMismatch ? "border-rose-500/70" : "border-vscode-border"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-4 py-3 border-b flex items-center justify-between ${
            isMismatch
              ? "bg-rose-950/50 border-rose-500/40 text-rose-200"
              : "bg-[#252526] border-vscode-border text-vscode-textBright"
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {isMismatch ? (
              <ShieldAlert className="w-4 h-4 text-rose-400 flex-shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-sky-400 flex-shrink-0" />
            )}
            <span>
              {isMismatch
                ? "警告：SSH 主机公钥已变更"
                : "验证 SSH 主机公钥指纹 (TOFU)"}
            </span>
          </div>
          <button
            type="button"
            onClick={cancel}
            className="p-1 rounded hover:bg-white/10 text-vscode-textMuted hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 leading-relaxed">
          <p className="text-vscode-textBright">
            {isMismatch ? (
              <span className="text-rose-300">
                远程主机 <span className="font-mono font-semibold">{challenge.host}:{challenge.port}</span>{" "}
                提供的公钥指纹与本地记录不一致。这可能意味着服务器重装了系统，也可能是中间人劫持攻击！
              </span>
            ) : (
              <span>
                首次连接到主机{" "}
                <span className="font-mono font-semibold text-white">
                  {challenge.host}:{challenge.port}
                </span>
                ，请确认服务器公钥指纹是否可信：
              </span>
            )}
          </p>

          <div className="p-3 rounded-lg bg-[#141414] border border-vscode-border/80 space-y-2 font-mono text-[11px] select-text break-all">
            <div>
              <span className="text-vscode-textMuted font-sans">算法 (Algorithm): </span>
              <span className="text-sky-300">{challenge.algorithm}</span>
            </div>
            {isMismatch && challenge.expectedFingerprint && (
              <div>
                <span className="text-vscode-textMuted font-sans">原记录指纹 (Expected): </span>
                <span className="text-amber-300 block mt-0.5">{challenge.expectedFingerprint}</span>
              </div>
            )}
            <div>
              <span className="text-vscode-textMuted font-sans">
                {isMismatch ? "当前收到指纹 (Received): " : "指纹 (Fingerprint): "}
              </span>
              <span className={isMismatch ? "text-rose-300 block mt-0.5" : "text-emerald-300 block mt-0.5"}>
                {challenge.fingerprint}
              </span>
            </div>
          </div>

          <p className="text-[11px] text-vscode-textMuted">
            {isMismatch
              ? "除非您确定该服务器已重新生成或更换 SSH 主机密钥，否则请立即取消连接。"
              : "信任后 Remora 将本地记住该指纹，后续重连会自动比对校验。"}
          </p>
        </div>

        <div className="px-4 py-2.5 bg-[#252526] border-t border-vscode-border flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={cancel}
            className="px-3 py-1.5 rounded bg-[#333333] hover:bg-[#3e3e3e] text-vscode-textBright font-medium transition-colors cursor-pointer"
          >
            取消连接
          </button>
          <button
            type="button"
            onClick={accept}
            className={`px-3.5 py-1.5 rounded text-white font-medium transition-colors cursor-pointer ${
              isMismatch
                ? "bg-rose-600 hover:bg-rose-500"
                : "bg-vscode-activityBarActive hover:brightness-110"
            }`}
          >
            {isMismatch ? "确认变更并覆盖信任" : "信任并连接"}
          </button>
        </div>
      </div>
    </div>
  );
};
