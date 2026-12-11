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
    // Avoid re-transmitting cached Keyring secret over IPC when Rust already holds it
    const shouldOmitStoredKey = Boolean(cachedKeyringApiKey && apiKey === cachedKeyringApiKey);
    return safeInvoke<AiHttpResponse>("ai_chat_completion", {
      request: {
        endpoint,
        ...(shouldOmitStoredKey ? {} : { apiKey }),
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

/**
 * Normalizes raw AI commit output while preserving multi-line Conventional Commit body lists.
 */
export function sanitizeAiCommitMessage(rawContent: string): string {
  let text = rawContent.replace(/\r\n?/g, "\n");
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  text = text.replace(/<\/?think>/gi, "").trim();
  text = text.replace(/^```[a-z0-9_-]*\s*\n?/i, "").replace(/\n?\s*```$/i, "").trim();
  text = text.replace(/^git\s+commit\s+-m\s+/i, "").trim();

  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith("`") && text.endsWith("`"))
  ) {
    text = text.slice(1, -1).trim();
  }

  const normalizedLines = text
    .split("\n")
    .map((line) => line.trimEnd());

  while (normalizedLines.length > 0 && normalizedLines[0].trim() === "") {
    normalizedLines.shift();
  }
  while (
    normalizedLines.length > 0 &&
    normalizedLines[normalizedLines.length - 1].trim() === ""
  ) {
    normalizedLines.pop();
  }

  if (normalizedLines.length === 0) {
    return "";
  }

  // Ensure a blank line between the subject line and the commit body if the model omitted it.
  if (normalizedLines.length > 1 && normalizedLines[1].trim() !== "") {
    normalizedLines.splice(1, 0, "");
  }

  return normalizedLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function extractRawAiResponseText(contentType: string, bodyText: string): string {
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

  return rawContent;
}

function extractAiCommitContent(contentType: string, bodyText: string): string {
  const rawContent = extractRawAiResponseText(contentType, bodyText);
  const sanitized = rawContent ? sanitizeAiCommitMessage(rawContent) : "";
  if (!sanitized) {
    throw new Error("AI 未返回有效的 Commit 描述信息");
  }

  return sanitized;
}

export interface AiCompletionRequestOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
}

/**
 * Shared OpenAI-compatible chat completion helper with Keyring secret resolution,
 * provider detection, and 400/422 reasoning parameter fallback.
 */
export async function requestAiChatCompletion(
  messages: { role: string; content: string }[],
  options: AiCompletionRequestOptions = {}
): Promise<{ contentType: string; body: string; rawText: string }> {
  const config = await loadAiConfigAsync();
  const apiKey = (options.apiKey || config.apiKey).trim();
  const rawBaseUrl = options.baseUrl || config.baseUrl || SELF_HOSTED_DEFAULT_BASE_URL;
  const baseUrl = normalizeAiBaseUrl(rawBaseUrl);
  const model = (options.model || config.model || SELF_HOSTED_DEFAULT_MODEL).trim();

  if (!apiKey) {
    throw new Error(
      "未检测到 AI API Key。请点击 Source Control 面板的设置按钮填入 API Key（将安全保存在系统凭据库中）。"
    );
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const provider = detectAiProvider(baseUrl);

  const extraHeaders: Record<string, string> = {};
  if (provider === "openrouter") {
    extraHeaders["HTTP-Referer"] = "https://github.com/xzsean666/Remora";
    extraHeaders["X-Title"] = "Remora Git Assistant";
  }

  const baseBody: Record<string, any> = {
    model,
    messages,
    temperature: options.temperature ?? 0.2,
    max_tokens: options.maxTokens ?? 1000,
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

  const rawText = extractRawAiResponseText(res.contentType, res.body);
  return {
    contentType: res.contentType,
    body: res.body,
    rawText,
  };
}

/**
 * Extracts changed file paths from git_get_summary_diff output (===STATUS=== / ===STAT===).
 */
export function extractChangedFilesFromSummaryDiff(summaryDiff: string): string[] {
  const lines = summaryDiff.replace(/\r\n?/g, "\n").split("\n");
  let section: "none" | "status" | "stat" | "other" = "none";
  const allStatusFiles: { path: string; staged: boolean }[] = [];
  const statFiles: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === "===STATUS===") {
      section = "status";
      continue;
    }
    if (trimmed === "===STAT===") {
      section = "stat";
      continue;
    }
    if (trimmed === "===DIFF===" || trimmed === "===UNTRACKED===") {
      section = "other";
      continue;
    }

    if (section === "status" && rawLine.length >= 4 && !rawLine.startsWith("!!")) {
      const idxChar = rawLine[0];
      const staged = idxChar !== " " && idxChar !== "?";
      let filePath = rawLine.slice(3).trim();
      const arrowIdx = filePath.indexOf(" -> ");
      if (arrowIdx >= 0) {
        filePath = filePath.slice(arrowIdx + 4).trim();
      }
      filePath = filePath.replace(/^"+|"+$/g, "");
      if (filePath) {
        allStatusFiles.push({ path: filePath, staged });
      }
    } else if (section === "stat" && rawLine.includes(" | ")) {
      const statPath = rawLine.split(" | ")[0]?.trim();
      if (statPath) {
        statFiles.push(statPath);
      }
    }
  }

  const hasStaged = allStatusFiles.some((f) => f.staged);
  const statusSelected = (hasStaged
    ? allStatusFiles.filter((f) => f.staged)
    : allStatusFiles
  ).map((f) => f.path);

  const combined = statusSelected.length > 0 ? statusSelected : statFiles;
  return Array.from(new Set(combined));
}

/**
 * Generates a clean Conventional Commit message via NVIDIA NIM, OpenRouter, or self-hosted OpenAI-compatible API.
 */
export async function generateCommitMessage(
  summaryDiff: string,
  options: GenerateCommitOptions = {}
): Promise<string> {
  const language = options.language || getSavedCommitLang();

  if (!summaryDiff || summaryDiff.trim() === "") {
    throw new Error("当前工作区没有可提交的修改内容 (No changes to commit)");
  }

  const config = await loadAiConfigAsync();
  const apiKey = (options.apiKey || config.apiKey).trim();
  if (!apiKey) {
    throw new Error(
      "未检测到 AI API Key。请点击 Source Control 面板的设置按钮填入 API Key（将安全保存在系统凭据库中）。"
    );
  }

  const changedFiles = extractChangedFilesFromSummaryDiff(summaryDiff);
  const isMultiFile = changedFiles.length >= 2;
  const hasMultipleHunks =
    (summaryDiff.match(/^@@ /gm) || []).length >= 2 || summaryDiff.length > 2000;
  const requireMultiLine = isMultiFile || hasMultipleHunks;

  const langInstruction =
    language === "zh"
      ? `Language Requirement: Both the subject description and all bullet points MUST be written in Chinese (简体中文).
   Required structure (replace EVERY <...> placeholder with real content from the diff; NEVER copy placeholder text):
   <type>(<scope>): <一句话准确概括本次实际改动>

   - <按模块/文件说明关键改动 1>
   - <按模块/文件说明关键改动 2>`
      : `Language Requirement: Both the subject description and all bullet points MUST be written in English in imperative mood.
   Required structure (replace EVERY <...> placeholder with real content from the diff; NEVER copy placeholder text):
   <type>(<scope>): <imperative summary of the actual changes>

   - <Concrete change 1 derived from the diff>
   - <Concrete change 2 derived from the diff>`;

  const bodyRule = requireMultiLine
    ? `2. Body bullet list (REQUIRED for this commit):
   - Multiple files or changes were detected (${changedFiles.length || "multiple"} files). You MUST NOT output only a single line.
   - Leave ONE blank line after the subject line and write a clear bulleted list using "- " (3 to 8 concise bullets grouped by logical change, covering the changed modules/files in ===STATUS===, ===STAT===, ===DIFF===, and ===UNTRACKED===).`
    : `2. Body bullet list (when there are multiple changes):
   - If there are multiple distinct changes, modified modules/files, or non-trivial updates, leave ONE blank line after the subject line and write a clear bulleted list using "- " (typically 2 to 7 concise bullets grouped by logical change, covering all relevant files in ===STATUS=== and ===STAT===).
   - Only if there is a single small, trivial change, a single subject line is enough.`;

  const systemPrompt = `You are an expert software developer and Git commit message generator.
Analyze the provided git status summary (===STATUS===), diff stat (===STAT===), git diff (===DIFF===), and untracked files (===UNTRACKED=== if present), then generate a well-structured Conventional Commit message.

Rules:
1. Subject line (Line 1): Strictly follow Conventional Commits format: <type>(<scope>): <subject> or <type>: <subject>.
   - Types: feat, fix, docs, style, refactor, perf, test, build, ci, chore.
   - Scope is optional (lowercase).
   - Keep the subject line concise (under 72 characters) and accurately summarize the overall theme of the ACTUAL diff.
${bodyRule}
3. ${langInstruction}
4. Ground every detail strictly in ===STATUS===, ===STAT===, ===DIFF===, and ===UNTRACKED===. NEVER invent unrelated features or copy placeholder/template phrases.
5. Output ONLY the raw commit message text. Do NOT add markdown code fences (no \`\`\`), no surrounding quotes, no explanations, no prefix like "git commit -m".`;

  const fileListNote =
    changedFiles.length > 0
      ? `\nChanged files (${changedFiles.length}): ${changedFiles.slice(0, 25).join(", ")}${changedFiles.length > 25 ? ` ... (+${changedFiles.length - 25} more)` : ""}`
      : "";
  const multiLineReminder = requireMultiLine
    ? `\nIMPORTANT: Because ${changedFiles.length || "multiple"} files/hunks were changed, you MUST return BOTH the subject line AND a multi-line "- " bulleted list explaining the changes across those files. Do NOT return only one sentence.`
    : "";

  const userPrompt = `Here is the current git status, diff stat, and diff:${fileListNote}${multiLineReminder}\n\n${summaryDiff.slice(0, 18000)}\n\nPlease generate the commit message now:`;

  const requestWithBody = async (messages: { role: string; content: string }[]) => {
    const res = await requestAiChatCompletion(messages, {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      maxTokens: 1000,
      temperature: 0.2,
    });
    return extractAiCommitContent(res.contentType, res.body);
  };

  const initialMessages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];
  const initialResult = await requestWithBody(initialMessages);

  // Safety net: if >= 2 files changed and the model still collapsed the reply to 1 line,
  // ask once to expand it into a subject + bulleted body covering all changed files.
  if (isMultiFile && !initialResult.includes("\n")) {
    try {
      const expansionLang = language === "zh" ? "Chinese (简体中文)" : "English (imperative mood)";
      const expanded = await requestWithBody([
        ...initialMessages,
        { role: "assistant", content: initialResult },
        {
          role: "user",
          content: `Your previous reply only contained a single line, but ${changedFiles.length} files were modified (${changedFiles.slice(0, 20).join(", ")}). Keep the subject line on line 1, add ONE blank line, and write 3 to 7 "- " bullet points in ${expansionLang} summarizing the concrete changes across these files. Output ONLY the complete commit message.`,
        },
      ]);
      if (expanded.includes("\n")) {
        return expanded;
      }
    } catch {
      // Fall back to initialResult if follow-up call fails
    }
  }

  return initialResult;
}
