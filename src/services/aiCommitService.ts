/**
 * AI Commit Message Generation Service
 * Supports OpenRouter or any OpenAI-compatible API.
 * Stores non-secret endpoints in localStorage and sensitive API keys in OS Keyring.
 */
import { safeInvoke } from "../utils/tauriBridge";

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

/**
 * Generates a clean Conventional Commit message via self-hosted model or OpenRouter / OpenAI API.
 */
export async function generateCommitMessage(
  summaryDiff: string,
  options: GenerateCommitOptions = {}
): Promise<string> {
  const config = await loadAiConfigAsync();
  const apiKey = options.apiKey || config.apiKey;
  const rawBaseUrl = options.baseUrl || config.baseUrl || "http://127.0.0.1/v1";
  const baseUrl = rawBaseUrl.replace(/\/+$/, "");
  const model = options.model || config.model || "qwen3.5:2b-optimized";
  const language = options.language || getSavedCommitLang();

  if (!apiKey || apiKey.trim() === "") {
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
  const isOpenRouter = baseUrl.toLowerCase().includes("openrouter.ai");

  const headers: Record<string, string> = {
    "Authorization": `Bearer ${apiKey.trim()}`,
    "Content-Type": "application/json",
  };

  if (isOpenRouter) {
    headers["HTTP-Referer"] = "https://github.com/xzsean666/Remora";
    headers["X-Title"] = "Remora Git Assistant";
  }

  const requestBody: Record<string, any> = {
    model: model.trim(),
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.2,
    max_tokens: 300,
  };

  if (isOpenRouter) {
    requestBody.reasoning = { max_tokens: 0 };
  } else {
    requestBody.reasoning_effort = "none";
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(requestBody),
  });

  if (!resp.ok) {
    let errorText = "";
    try {
      const errJson = await resp.json();
      errorText = errJson?.error?.message || JSON.stringify(errJson);
    } catch {
      errorText = await resp.text();
    }
    throw new Error(`AI 请求失败 (${resp.status}): ${errorText || resp.statusText}`);
  }

  let rawContent = "";
  const contentType = resp.headers.get("content-type") || "";

  if (contentType.includes("text/event-stream") && resp.body) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let streamBuffer = "";
    let done = false;
    while (!done) {
      const { value, done: isDone } = await reader.read();
      done = isDone;
      if (value) {
        streamBuffer += decoder.decode(value, { stream: !done });
      }
    }

    const lines = streamBuffer.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (jsonStr === "[DONE]") continue;
      try {
        const chunk = JSON.parse(jsonStr);
        const deltaContent = chunk?.choices?.[0]?.delta?.content;
        if (deltaContent) {
          rawContent += deltaContent;
        }
      } catch {}
    }
  } else {
    const data = await resp.json();
    rawContent = data?.choices?.[0]?.message?.content || "";

    if (!rawContent.trim() && data?.choices?.[0]?.message?.reasoning) {
      rawContent = data.choices[0].message.reasoning;
    }
  }

  if (!rawContent) {
    throw new Error("AI 未返回有效的 Commit 描述信息");
  }

  rawContent = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  rawContent = rawContent.replace(/^```[a-z0-9_-]*\s*/i, "").replace(/\s*```$/i, "").trim();
  rawContent = rawContent.replace(/^["'`]+/, "").replace(/["'`]+$/, "").trim();
  rawContent = rawContent.replace(/^git\s+commit\s+-m\s+/i, "").replace(/^["']/, "").replace(/["']$/, "").trim();

  const lines = rawContent.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[0] || rawContent;
}
