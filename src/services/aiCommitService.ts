/**
 * AI Commit Message Generation Service
 * Supports NVIDIA AI API (NIM), OpenRouter, and any self-hosted OpenAI-compatible API.
 * Stores non-secret endpoints in localStorage and sensitive API keys in OS Keyring.
 */
import { isRunningInTauri, safeInvoke } from "../utils/tauriBridge";

export type AiProvider = "nvidia" | "openrouter" | "openai-compatible";

export const NVIDIA_DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const NVIDIA_RECOMMENDED_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const NVIDIA_BOLT_MODEL = "nvidia/nemotron-3.5-bolt-e4b";
export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const SELF_HOSTED_DEFAULT_BASE_URL = "http://127.0.0.1/v1";
export const SELF_HOSTED_DEFAULT_MODEL = "qwen3.5:2b-optimized";

export function normalizeAiBaseUrl(rawBaseUrl: string): string {
  let url = rawBaseUrl.trim().replace(/\/+$/, "");
  url = url.replace(/\/chat\/completions$/i, "");
  if (/^https?:\/\/integrate\.api\.nvidia\.com$/i.test(url)) {
    return `${url}/v1`;
  }
  if (/^https?:\/\/openrouter\.ai$/i.test(url)) {
    return `${url}/api/v1`;
  }
  return url;
}

export function detectAiProvider(baseUrl: string): AiProvider {
  const lower = baseUrl.toLowerCase();
  if (lower.includes("openrouter.ai")) return "openrouter";
  if (lower.includes("api.nvidia.com")) return "nvidia";
  return "openai-compatible";
}

export function getAiProviderLabel(provider: AiProvider): string {
  switch (provider) {
    case "nvidia":
      return "NVIDIA NIM";
    case "openrouter":
      return "OpenRouter";
    default:
      return "自建 / OpenAI 兼容";
  }
}

export interface AiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

const STORAGE_KEY_AI_CONFIG = "remora_ai_config";
const STORAGE_KEY_COMMIT_LANG = "remora_git_commit_lang";

let cachedKeyringApiKey: string | null = null;

function readNonSecretAiConfig(): { baseUrl: string; model: string; legacyApiKey?: string } {
  let saved: Partial<AiConfig> = {};
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_AI_CONFIG);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {
      console.warn("Failed to load saved AI config:", e);
    }
  }

  const defaultBaseUrl =
    (import.meta as any).env?.VITE_AI_BASE_URL || "http://127.0.0.1/v1";
  const defaultModel =
    (import.meta as any).env?.VITE_AI_MODEL || "qwen3.5:2b-optimized";

  return {
    baseUrl: saved.baseUrl?.trim() || defaultBaseUrl,
    model: saved.model?.trim() || defaultModel,
    legacyApiKey: saved.apiKey && saved.apiKey.trim() ? saved.apiKey.trim() : undefined,
  };
}

export function getAiConfig(): AiConfig {
  const { baseUrl, model, legacyApiKey } = readNonSecretAiConfig();
  const devKey = (import.meta as any).env?.VITE_AI_API_KEY || "";

  return {
    apiKey: cachedKeyringApiKey || legacyApiKey || devKey,
    baseUrl,
    model,
  };
}

export async function loadAiConfigAsync(): Promise<AiConfig> {
  const { baseUrl, model, legacyApiKey } = readNonSecretAiConfig();
  const devKey = (import.meta as any).env?.VITE_AI_API_KEY || "";

  // Migrate any legacy plaintext API key in localStorage into Keyring and strip it from localStorage
  if (legacyApiKey) {
    try {
      await safeInvoke("set_ai_api_key", { apiKey: legacyApiKey });
      cachedKeyringApiKey = legacyApiKey;
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          STORAGE_KEY_AI_CONFIG,
          JSON.stringify({ baseUrl, model })
        );
      }
    } catch (e) {
      console.warn("Failed to migrate legacy AI API key to keyring:", e);
    }
  }

  try {
    const keyringKey = await safeInvoke<string | null>("get_ai_api_key");
    if (keyringKey && keyringKey.trim()) {
      cachedKeyringApiKey = keyringKey.trim();
    }
  } catch (e) {
    console.warn("Failed to read AI API key from keyring:", e);
  }

  return {
    apiKey: cachedKeyringApiKey || legacyApiKey || devKey,
    baseUrl,
    model,
  };
}

export async function saveAiConfigAsync(config: Partial<AiConfig>): Promise<void> {
  const current = await loadAiConfigAsync();
  const nextBaseUrl = (config.baseUrl !== undefined ? config.baseUrl : current.baseUrl).trim();
  const nextModel = (config.model !== undefined ? config.model : current.model).trim();

  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(
        STORAGE_KEY_AI_CONFIG,
        JSON.stringify({ baseUrl: nextBaseUrl, model: nextModel })
      );
    } catch (e) {
      console.warn("Failed to save AI config:", e);
    }
  }

  if (config.apiKey !== undefined) {
    const trimmedKey = config.apiKey.trim();
    cachedKeyringApiKey = trimmedKey || null;
    try {
      await safeInvoke("set_ai_api_key", { apiKey: trimmedKey });
    } catch (e) {
      console.warn("Failed to save AI API key to keyring:", e);
    }
  }
}

export function saveAiConfig(config: Partial<AiConfig>): void {
  void saveAiConfigAsync(config);
}

export function getSavedCommitLang(): "en" | "zh" {
  if (typeof localStorage !== "undefined") {
    try {
      const lang = localStorage.getItem(STORAGE_KEY_COMMIT_LANG);
      if (lang === "zh" || lang === "en") return lang;
    } catch {}
  }
  return "en";
}

export function saveCommitLang(lang: "en" | "zh"): void {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY_COMMIT_LANG, lang);
    } catch {}
  }
}

export interface GenerateCommitOptions {
  language?: "en" | "zh";
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

interface AiHttpResponse {
  status: number;
  contentType: string;
  body: string;
}

async function sendAiHttpRequest(
  endpoint: string,
  apiKey: string,
  headers: Record<string, string>,
  body: Record<string, any>
): Promise<AiHttpResponse> {
  if (isRunningInTauri()) {
    return safeInvoke<AiHttpResponse>("ai_chat_completion", {
      request: {
        endpoint,
        apiKey,
        headers,
        body,
      },
    });
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });

  return {
    status: resp.status,
    contentType: resp.headers.get("content-type") || "",
    body: await resp.text(),
  };
}

function formatAiHttpError(status: number, bodyText: string): string {
  let errorText = bodyText.trim();
  if (errorText) {
    try {
      const errJson = JSON.parse(errorText);
      errorText =
        errJson?.error?.message ||
        errJson?.detail ||
        errJson?.message ||
        JSON.stringify(errJson);
    } catch {
      // keep raw text
    }
  }
  return `AI 请求失败 (${status}): ${errorText || "Unknown error"}`;
}

function extractAiCommitContent(contentType: string, bodyText: string): string {
  let rawContent = "";
  let reasoningFallback = "";
  const isEventStream =
    contentType.includes("text/event-stream") ||
    bodyText.trimStart().startsWith("data:");

  if (isEventStream) {
    const lines = bodyText.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (jsonStr === "[DONE]") continue;
      try {
        const chunk = JSON.parse(jsonStr);
        const delta = chunk?.choices?.[0]?.delta;
        if (delta?.content) {
          rawContent += delta.content;
        }
        const deltaReasoning = delta?.reasoning_content || delta?.reasoning;
        if (deltaReasoning) {
          reasoningFallback += deltaReasoning;
        }
      } catch {}
    }
    if (!rawContent.trim() && reasoningFallback.trim()) {
      rawContent = reasoningFallback;
    }
  } else {
    const data = JSON.parse(bodyText);
    const msg = data?.choices?.[0]?.message;
    rawContent = msg?.content || "";

    if (!rawContent.trim()) {
      rawContent = msg?.reasoning_content || msg?.reasoning || "";
    }
  }

  if (!rawContent || !rawContent.trim()) {
    throw new Error("AI 未返回有效的 Commit 描述信息");
  }

  rawContent = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  rawContent = rawContent.replace(/<\/?think>/gi, "").trim();
  rawContent = rawContent.replace(/^```[a-z0-9_-]*\s*/i, "").replace(/\s*```$/i, "").trim();
  rawContent = rawContent.replace(/^["'`]+/, "").replace(/["'`]+$/, "").trim();
  rawContent = rawContent.replace(/^git\s+commit\s+-m\s+/i, "").replace(/^["']/, "").replace(/["']$/, "").trim();

  const lines = rawContent.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[0] || rawContent;
}

/**
 * Generates a clean Conventional Commit message via NVIDIA NIM, OpenRouter, or self-hosted OpenAI-compatible API.
 */
export async function generateCommitMessage(
  summaryDiff: string,
  options: GenerateCommitOptions = {}
): Promise<string> {
  const config = await loadAiConfigAsync();
  const apiKey = (options.apiKey || config.apiKey).trim();
  const rawBaseUrl = options.baseUrl || config.baseUrl || SELF_HOSTED_DEFAULT_BASE_URL;
  const baseUrl = normalizeAiBaseUrl(rawBaseUrl);
  const model = (options.model || config.model || SELF_HOSTED_DEFAULT_MODEL).trim();
  const language = options.language || getSavedCommitLang();

  if (!apiKey) {
    throw new Error(
      "未检测到 AI API Key。请点击 Source Control 面板的设置按钮填入 API Key（将安全保存在系统凭据库中）。"
    );
  }

  if (!summaryDiff || summaryDiff.trim() === "") {
    throw new Error("当前工作区没有可提交的修改内容 (No changes to commit)");
  }

  const langInstruction =
    language === "zh"
      ? "Language Requirement: The subject description of the commit message MUST be in Chinese (简体中文). e.g., 'feat(ui): 增加 GitHub 账号切换与快速推送功能'"
      : "Language Requirement: The subject description of the commit message MUST be in English in imperative mood. e.g., 'feat(ui): add GitHub account switching and quick push buttons'";

  const systemPrompt = `You are an expert software developer and Git commit message generator.
Analyze the provided git status summary and git diff, then generate a single concise Conventional Commit message.

Rules:
1. Strictly follow Conventional Commits format: <type>(<scope>): <subject> or <type>: <subject>.
   - Types: feat, fix, docs, style, refactor, perf, test, build, ci, chore.
   - Scope is optional (lowercase).
2. Keep the subject line concise (under 72 characters).
3. ${langInstruction}
4. Output ONLY the commit message string. Do NOT add markdown code fences (no \`\`\`), no quotes, no explanations, no prefix like "git commit -m".`;

  const userPrompt = `Here is the current git status and diff:\n\n${summaryDiff.slice(0, 4000)}\n\nPlease generate the commit message now:`;

  const endpoint = `${baseUrl}/chat/completions`;
  const provider = detectAiProvider(baseUrl);

  const extraHeaders: Record<string, string> = {};
  if (provider === "openrouter") {
    extraHeaders["HTTP-Referer"] = "https://github.com/xzsean666/Remora";
    extraHeaders["X-Title"] = "Remora Git Assistant";
  }

  const baseBody: Record<string, any> = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.2,
    max_tokens: 300,
    stream: false,
  };

  const tunedBody: Record<string, any> = { ...baseBody };
  if (provider === "openrouter") {
    tunedBody.reasoning = { max_tokens: 0 };
  } else {
    tunedBody.reasoning_effort = "none";
  }

  let res = await sendAiHttpRequest(endpoint, apiKey, extraHeaders, tunedBody);

  // Some NVIDIA NIM or strict OpenAI-compatible models reject reasoning suppression fields with 400/422.
  if (res.status === 400 || res.status === 422) {
    res = await sendAiHttpRequest(endpoint, apiKey, extraHeaders, baseBody);
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(formatAiHttpError(res.status, res.body));
  }

  return extractAiCommitContent(res.contentType, res.body);
}
