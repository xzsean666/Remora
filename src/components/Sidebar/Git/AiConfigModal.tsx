import React, { useState, useEffect } from "react";
import { X, Sparkles, Key, Globe, Cpu, Check, RotateCcw, Eye, EyeOff } from "lucide-react";
import {
  detectAiProvider,
  getAiProviderLabel,
  loadAiConfigAsync,
  normalizeAiBaseUrl,
  NVIDIA_BOLT_MODEL,
  NVIDIA_DEFAULT_BASE_URL,
  NVIDIA_RECOMMENDED_MODEL,
  OPENROUTER_DEFAULT_BASE_URL,
  saveAiConfigAsync,
  SELF_HOSTED_DEFAULT_BASE_URL,
  SELF_HOSTED_DEFAULT_MODEL,
} from "../../../services/aiCommitService";

interface AiConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export const AiConfigModal: React.FC<AiConfigModalProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    if (isOpen) {
      loadAiConfigAsync().then((cfg) => {
        if (!active) return;
        setApiKey(cfg.apiKey);
        setBaseUrl(cfg.baseUrl);
        setModel(cfg.model);
        setSavedSuccess(false);
      });
    }
    return () => {
      active = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = async () => {
    await saveAiConfigAsync({
      apiKey: apiKey.trim(),
      baseUrl: normalizeAiBaseUrl(baseUrl),
      model: model.trim(),
    });
    setSavedSuccess(true);
    setTimeout(() => {
      setSavedSuccess(false);
      onSaved?.();
      onClose();
    }, 500);
  };

  const handleReset = () => {
    const defaultKey = (import.meta as any).env?.VITE_AI_API_KEY || "";
    const defaultBaseUrl =
      (import.meta as any).env?.VITE_AI_BASE_URL || SELF_HOSTED_DEFAULT_BASE_URL;
    const defaultModel =
      (import.meta as any).env?.VITE_AI_MODEL || SELF_HOSTED_DEFAULT_MODEL;

    setApiKey(defaultKey);
    setBaseUrl(defaultBaseUrl);
    setModel(defaultModel);
  };

  const hasEnvKey = Boolean((import.meta as any).env?.VITE_AI_API_KEY);
  const currentProvider = detectAiProvider(normalizeAiBaseUrl(baseUrl || SELF_HOSTED_DEFAULT_BASE_URL));
  const currentProviderLabel = getAiProviderLabel(currentProvider);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-[#1e1e1e] border border-vscode-border rounded-xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150 text-vscode-text text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#252526] border-b border-vscode-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-purple-400 flex-shrink-0" />
            <span className="font-semibold text-white">AI Commit Message 配置</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 space-y-4">
          {/* API Key */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-vscode-textBright font-medium flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5 text-amber-400" />
                <span>API Key (NVIDIA NIM / OpenRouter / 自建 / OpenAI)</span>
              </label>
              {hasEnvKey && (
                <span className="text-[10px] text-emerald-400 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-800/60">
                  Build/Env 已内置
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="nvapi-... / sk-or-... / sk-..."
                className="w-full bg-[#141414] border border-vscode-border/80 focus:border-vscode-activityBarActive rounded px-2.5 py-1.5 pr-8 text-vscode-textBright font-mono text-xs outline-hidden"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-vscode-textMuted hover:text-white transition-colors"
                title={showKey ? "隐藏 Key" : "显示 Key"}
              >
                {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <p className="text-[11px] text-vscode-textMuted">
              支持 NVIDIA NIM (<code className="text-emerald-300">nvapi-...</code>)、OpenRouter、自建模型及任何 OpenAI 兼容接口密钥。
            </p>
          </div>

          {/* Base URL */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-vscode-textBright font-medium flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-sky-400" />
                <span>Base URL</span>
              </label>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded border ${
                  currentProvider === "nvidia"
                    ? "text-emerald-300 bg-emerald-950/60 border-emerald-800/60"
                    : currentProvider === "openrouter"
                      ? "text-sky-300 bg-sky-950/60 border-sky-800/60"
                      : "text-purple-300 bg-purple-950/60 border-purple-800/60"
                }`}
              >
                {currentProviderLabel}
              </span>
            </div>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://integrate.api.nvidia.com/v1 或 https://openrouter.ai/api/v1"
              className="w-full bg-[#141414] border border-vscode-border/80 focus:border-vscode-activityBarActive rounded px-2.5 py-1.5 text-vscode-textBright font-mono text-xs outline-hidden"
            />
          </div>

          {/* Model */}
          <div className="space-y-1.5">
            <label className="text-vscode-textBright font-medium flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-emerald-400" />
              <span>Model Name</span>
            </label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={NVIDIA_RECOMMENDED_MODEL}
              className="w-full bg-[#141414] border border-vscode-border/80 focus:border-vscode-activityBarActive rounded px-2.5 py-1.5 text-vscode-textBright font-mono text-xs outline-hidden"
            />
            <div className="flex flex-wrap gap-1 pt-1">
              <span className="text-[10px] text-vscode-textMuted self-center">快捷预设:</span>
              <button
                type="button"
                onClick={() => {
                  setModel(NVIDIA_RECOMMENDED_MODEL);
                  setBaseUrl(NVIDIA_DEFAULT_BASE_URL);
                }}
                className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/70 hover:bg-emerald-900/70 text-emerald-300 border border-emerald-700/50 transition-colors cursor-pointer"
                title="NVIDIA NIM 首选推荐：30B MoE 仅激活 3B 参数，兼顾极速响应与高质量 Diff 理解"
              >
                nemotron-3.5-lightning-30b-a3b (NVIDIA 推荐)
              </button>
              <button
                type="button"
                onClick={() => {
                  setModel(NVIDIA_BOLT_MODEL);
                  setBaseUrl(NVIDIA_DEFAULT_BASE_URL);
                }}
                className="text-[10px] px-1.5 py-0.5 rounded bg-[#1d2c25] hover:bg-[#253b31] text-teal-300 border border-teal-800/50 transition-colors cursor-pointer"
                title="NVIDIA NIM 超轻量级 4B 模型，极低延迟"
              >
                nemotron-3.5-bolt-e4b (NVIDIA 轻量)
              </button>
              <button
                type="button"
                onClick={() => {
                  setModel(SELF_HOSTED_DEFAULT_MODEL);
                  if (!baseUrl || detectAiProvider(baseUrl) !== "openai-compatible") {
                    setBaseUrl(SELF_HOSTED_DEFAULT_BASE_URL);
                  }
                }}
                className="text-[10px] px-1.5 py-0.5 rounded bg-[#2a2a2a] hover:bg-[#383838] text-purple-300 border border-purple-900/40 transition-colors cursor-pointer"
                title="自建本地/私有部署模型"
              >
                qwen3.5:2b (自建)
              </button>
              <button
                type="button"
                onClick={() => {
                  setModel("nvidia/nemotron-3.5-lightning:free");
                  setBaseUrl(OPENROUTER_DEFAULT_BASE_URL);
                }}
                className="text-[10px] px-1.5 py-0.5 rounded bg-[#2a2a2a] hover:bg-[#383838] text-gray-300 transition-colors cursor-pointer"
                title="OpenRouter 免费极速模型"
              >
                nemotron-3.5 (OpenRouter)
              </button>
              <button
                type="button"
                onClick={() => {
                  setModel("google/gemma-4-31b-it:free");
                  setBaseUrl(OPENROUTER_DEFAULT_BASE_URL);
                }}
                className="text-[10px] px-1.5 py-0.5 rounded bg-[#2a2a2a] hover:bg-[#383838] text-gray-300 transition-colors cursor-pointer"
                title="OpenRouter 免费模型"
              >
                gemma-4-31b (OpenRouter)
              </button>
            </div>
            <p className="text-[11px] text-vscode-textMuted leading-relaxed pt-0.5">
              NVIDIA NIM 推荐选用 <code className="text-emerald-300">nvidia/nemotron-3.5-lightning-30b-a3b</code>（速度快且代码理解稳），追求极限轻量可选 <code className="text-teal-300">nvidia/nemotron-3.5-bolt-e4b</code>。
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 bg-[#252526] border-t border-vscode-border flex items-center justify-between">
          <button
            type="button"
            onClick={handleReset}
            className="px-2.5 py-1 rounded hover:bg-[#333333] text-vscode-textMuted hover:text-white text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            title="恢复默认设置"
          >
            <RotateCcw className="w-3 h-3" />
            <span>恢复默认</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded bg-[#333333] hover:bg-[#3e3e3e] text-vscode-textBright text-xs font-medium transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-3.5 py-1 rounded bg-vscode-activityBarActive hover:bg-vscode-activityBarActive/90 text-white text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {savedSuccess ? <Check className="w-3.5 h-3.5" /> : null}
              <span>{savedSuccess ? "已保存" : "保存配置"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
