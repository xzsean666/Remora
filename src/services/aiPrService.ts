import type { GitPrPreviewResult } from "../utils/tauriBridge";
import {
  GenerateCommitOptions,
  getSavedCommitLang,
  requestAiChatCompletion,
} from "./aiCommitService";

export interface GeneratedPrContent {
  title: string;
  body: string;
}

function stripThinkAndFence(raw: string): string {
  let text = raw.replace(/\r\n?/g, "\n");
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  text = text.replace(/<\/?think>/gi, "").trim();
  text = text.replace(/^```[a-z0-9_-]*\s*\n?/i, "").replace(/\n?\s*```$/i, "").trim();
  return text;
}

/**
 * Parses AI-generated PR output into structured `{ title, body }`.
 * Supports `===TITLE===` / `===BODY===` markers, JSON payloads, or plain Markdown fallback.
 */
export function parseAiPrResponse(rawContent: string): GeneratedPrContent {
  const cleaned = stripThinkAndFence(rawContent);
  if (!cleaned) {
    throw new Error("AI 未返回有效的 PR 描述内容");
  }

  // 1. Primary delimiter format: ===TITLE=== ... ===BODY=== ...
  const titleMarker = /===\s*TITLE\s*===/i;
  const bodyMarker = /===\s*BODY\s*===/i;
  if (titleMarker.test(cleaned) && bodyMarker.test(cleaned)) {
    const [, afterTitle = ""] = cleaned.split(titleMarker);
    const [rawTitle = "", rawBody = ""] = afterTitle.split(bodyMarker);
    const title = rawTitle.replace(/\n+/g, " ").replace(/^#+\s*/, "").trim();
    const body = rawBody.trim();
    if (title) {
      return { title: title.slice(0, 120), body };
    }
  }

  // 2. JSON fallback if model returned JSON despite prompt instructions
  if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
    try {
      const parsed = JSON.parse(cleaned);
      if (typeof parsed?.title === "string" && parsed.title.trim()) {
        return {
          title: parsed.title.trim().slice(0, 120),
          body: typeof parsed.body === "string" ? parsed.body.trim() : "",
        };
      }
    } catch {}
  }

  // 3. Fallback: first non-empty line as title, remaining lines as Markdown body
  const lines = cleaned.split("\n");
  const firstIdx = lines.findIndex((l) => l.trim().length > 0);
  if (firstIdx === -1) {
    throw new Error("AI 未返回有效的 PR 描述内容");
  }
  const firstLine = lines[firstIdx]
    .trim()
    .replace(/^title\s*:\s*/i, "")
    .replace(/^#+\s*/, "")
    .trim();
  const restBody = lines
    .slice(firstIdx + 1)
    .join("\n")
    .trim();

  if (!firstLine) {
    throw new Error("AI 未返回有效的 PR 标题");
  }

  return {
    title: firstLine.slice(0, 120),
    body: restBody,
  };
}

/**
 * Generates structured PR title and Markdown body from branch diff, pending commits, and PR template.
 */
export async function generatePrContent(
  preview: GitPrPreviewResult,
  options: GenerateCommitOptions = {}
): Promise<GeneratedPrContent> {
  const language = options.language || getSavedCommitLang();

  const pendingCommits = preview.commits.filter((c) => c.cherry_status === "pending");
  const alreadyMergedCommits = preview.commits.filter((c) => c.cherry_status !== "pending");

  const hasDiff = Boolean(preview.diff_stat.trim() || preview.diff_patch.trim());
  const hasCommits = preview.commits.length > 0 || Boolean(preview.commit_log.trim());
  if (!hasDiff && !hasCommits) {
    throw new Error("当前分支相对目标分支没有可总结的改动或提交");
  }

  const langRule =
    language === "zh"
      ? `Language: Both PR title and Markdown body MUST be written in Chinese (简体中文).
Required output structure (replace EVERY <...> placeholder with real content derived strictly from Diff Stat and Diff Patch; NEVER copy placeholder text):
===TITLE===
<type>(<scope>): <用一句话准确概括本次真实代码改动>

===BODY===
## 变更摘要
- <简明说明本次 PR 的核心目的与解决的问题>

## 主要改动
- <按模块/文件维度梳理 Diff 中的关键实现变化>

## 测试与验证
- <列出已执行或建议执行的验证项，禁止编造未运行的测试结果>`
      : `Language: Both PR title and Markdown body MUST be written in English.
Required output structure (replace EVERY <...> placeholder with real content derived strictly from Diff Stat and Diff Patch; NEVER copy placeholder text):
===TITLE===
<type>(<scope>): <concise summary of the actual code changes>

===BODY===
## Summary
- <Briefly describe the core purpose of this pull request based on the diff>

## Key Changes
- <Group concrete code changes logically by module or file from the diff>

## Verification
- <List executed checks from the input or recommended verification steps; never invent test runs>`;

  const templateRule = preview.pr_template
    ? `\nRepository PR Template (follow its sections/structure closely when writing ===BODY===):\n${preview.pr_template.slice(0, 2500)}`
    : "";

  const systemPrompt = `You are a senior software engineer writing a clear, accurate GitHub Pull Request title and description.
Analyze the net branch diff (${preview.target_base_branch}...${preview.current_branch}), changed files, and commit history, then output strictly using the ===TITLE=== and ===BODY=== markers.

Rules:
1. ===TITLE=== must be a single concise line (under 72 chars, Conventional Commits style: <type>(<scope>): <summary> or <type>: <summary>) that accurately describes the PRIMARY change shown in Diff Stat and Diff Patch.
2. Source-of-truth priority: Ground both ===TITLE=== and ===BODY=== primarily in the actual changed files (Diff Stat) and code changes (Diff Patch). Treat commit subjects as secondary context ONLY—if any commit message is generic, stale, or contradicts the actual files in Diff Stat/Diff Patch, IGNORE that commit message.
3. Title-Body consistency: ===TITLE=== and ===BODY=== MUST describe the exact same real changes. Never invent unrelated features, and never copy placeholder/template wording.
4. ===BODY=== must be clean GitHub-flavored Markdown summarizing the net changes accurately without inventing unverified test results.
5. ${langRule}
6. Output ONLY ===TITLE=== and ===BODY=== sections. Do NOT wrap the entire output in markdown code fences.${templateRule}`;

  const pendingSection =
    pendingCommits.length > 0
      ? pendingCommits
          .slice(0, 30)
          .map((c) => `- ${c.short_hash} ${c.subject} (${c.author})`)
          .join("\n")
      : "(No unmerged pending commits listed)";

  const mergedNote =
    alreadyMergedCommits.length > 0
      ? `\nNote: ${alreadyMergedCommits.length} earlier commit(s) on this branch were already merged into ${preview.target_base_branch} and should NOT be treated as new work unless reflected in the net diff.`
      : "";

  const userPrompt = `Branch: ${preview.current_branch} -> ${preview.target_base_branch}

Diff Stat (Primary source of truth — changed files):
${(preview.diff_stat || "(none)").slice(0, 3500)}

Diff Patch (Primary source of truth — actual code changes):
${(preview.diff_patch || "(no diff patch)").slice(0, 16000)}

Pending Commits (${pendingCommits.length}) [Secondary context — ignore any subject that does not match Diff Stat/Patch]:
${pendingSection}${mergedNote}

Commit Log [Secondary context]:
${(preview.commit_log || "(none)").slice(0, 3500)}

Generate an accurate, diff-grounded ===TITLE=== and ===BODY=== now:`;

  const res = await requestAiChatCompletion(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      maxTokens: 1400,
      temperature: 0.2,
    }
  );

  return parseAiPrResponse(res.rawText);
}
