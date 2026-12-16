import type { GitPrDetailResult, GitPrPreviewResult } from "../utils/tauriBridge";
import {
  GenerateCommitOptions,
  getSavedCommitLang,
  requestAiChatCompletion,
} from "./aiCommitService";

export interface GeneratedPrContent {
  title: string;
  body: string;
}

export type PrReviewVerdict = "PASS" | "WARN" | "BLOCK";

export interface DeterministicPrRiskReport {
  blockers: string[];
  warnings: string[];
}

export interface GeneratedPrReview {
  verdict: PrReviewVerdict;
  summary: string;
  findings: string[];
  message: string;
}

export interface ParsedPrFileDiff {
  path: string;
  patch: string;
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

const LOCKFILE_OR_NOISE_PATTERNS = [
  /(?:^|\/)pnpm-lock\.yaml$/i,
  /(?:^|\/)package-lock\.json$/i,
  /(?:^|\/)Cargo\.lock$/i,
  /(?:^|\/)yarn\.lock$/i,
  /(?:^|\/)bun\.lockb$/i,
  /\.lock$/i,
  /\.min\.(?:js|css)$/i,
];

function isNoisyDiffFile(path: string): boolean {
  return LOCKFILE_OR_NOISE_PATTERNS.some((re) => re.test(path.trim()));
}

/**
 * Splits a unified `gh pr diff` patch into per-file sections.
 */
export function splitUnifiedDiffByFile(diffPatch: string): ParsedPrFileDiff[] {
  const normalized = diffPatch.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const chunks = normalized.split(/^diff --git /m).filter((c) => c.trim().length > 0);
  const files: ParsedPrFileDiff[] = [];

  for (const chunk of chunks) {
    const fullChunk = `diff --git ${chunk}`.trimEnd();
    const firstLine = chunk.split("\n", 1)[0] || "";
    const headerMatch = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
    let path = headerMatch ? headerMatch[2].trim() : "";

    if (!path || path === "/dev/null") {
      const plusMatch = chunk.match(/^\+\+\+\s+b\/(.+)$/m);
      const minusMatch = chunk.match(/^---\s+a\/(.+)$/m);
      path = (plusMatch?.[1] || minusMatch?.[1] || firstLine).trim();
    }

    files.push({ path, patch: fullChunk });
  }

  return files;
}

/**
 * Runs deterministic, zero-hallucination safety checks on a PR's metadata and added diff lines.
 */
export function detectDeterministicPrRisks(detail: GitPrDetailResult): DeterministicPrRiskReport {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (detail.summary.mergeable === "CONFLICTING") {
    warnings.push("PR 与目标分支存在合并冲突 (CONFLICTING)，合入前需先解决冲突");
  }
  if (detail.summary.ci_status === "failure") {
    warnings.push("PR 关联的 CI 检查存在失败项，请确认是否影响合入");
  }
  if (detail.diff_truncated) {
    warnings.push("PR Diff 体积较大，已按上限截断展示与审查（大 PR 建议结合局部文件核查）");
  }

  const fileSections = splitUnifiedDiffByFile(detail.diff_patch);
  const conflictFiles = new Set<string>();
  const secretFiles = new Set<string>();

  const conflictLineRe = /^\+(<{7}\s|={7}$|>{7}\s)/;
  const secretLineRe =
    /^\+.*(?:-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{24,})/;

  for (const section of fileSections) {
    for (const line of section.patch.split("\n")) {
      if (!line.startsWith("+") || line.startsWith("+++ ")) continue;
      if (conflictLineRe.test(line)) {
        conflictFiles.add(section.path);
      }
      if (secretLineRe.test(line)) {
        secretFiles.add(section.path);
      }
    }
  }

  if (conflictFiles.size > 0) {
    blockers.push(
      `检测到新增代码中残留未解决的 Git 冲突标记（<<<<<<< / ======= / >>>>>>>）：${Array.from(conflictFiles).join(", ")}`
    );
  }
  if (secretFiles.size > 0) {
    blockers.push(
      `检测到疑似硬编码私钥或敏感 API Token 特征：${Array.from(secretFiles).join(", ")}`
    );
  }

  return { blockers, warnings };
}

function buildPrioritizedReviewDiff(detail: GitPrDetailResult): string {
  const sections = splitUnifiedDiffByFile(detail.diff_patch);
  if (sections.length === 0) {
    return (detail.diff_patch || "(no diff patch)").slice(0, 14000);
  }

  const codeSections: string[] = [];
  const skippedFiles: string[] = [];

  for (const sec of sections) {
    if (isNoisyDiffFile(sec.path)) {
      skippedFiles.push(sec.path);
    } else {
      codeSections.push(sec.patch);
    }
  }

  let combined = codeSections.join("\n\n");
  if (!combined && sections.length > 0) {
    combined = sections.map((s) => s.patch).join("\n\n");
  }
  if (skippedFiles.length > 0) {
    combined += `\n\n[Skipped lock/minified files (${skippedFiles.length}): ${skippedFiles.join(", ")}]`;
  }
  return combined.slice(0, 15000);
}

/**
 * Parses AI PR review output into verdict (`PASS` | `WARN` | `BLOCK`), local summary, findings, and message.
 */
export function parseAiPrReviewResponse(rawContent: string): GeneratedPrReview {
  const cleaned = stripThinkAndFence(rawContent);
  if (!cleaned) {
    throw new Error("AI 未返回有效的 PR 评审结果");
  }

  const verdictMarker = /===\s*VERDICT\s*===/i;
  const summaryMarker = /===\s*SUMMARY\s*===/i;
  const findingsMarker = /===\s*FINDINGS\s*===/i;
  const messageMarker = /===\s*MESSAGE\s*===/i;

  const parseVerdictToken = (raw: string): PrReviewVerdict => {
    const upper = raw.toUpperCase();
    if (/\bBLOCK\b/.test(upper) || upper.includes("FATAL") || upper.includes("CRITICAL")) {
      return "BLOCK";
    }
    if (/\bWARN\b/.test(upper) || upper.includes("WARNING")) {
      return "WARN";
    }
    return "PASS";
  };

  const normalizeFindings = (raw: string): string[] =>
    raw
      .split("\n")
      .map((l) => l.trim().replace(/^[-*•]\s*/, "").trim())
      .filter((l) => l.length > 0 && !/^(none|无|n\/a)$/i.test(l));

  if (verdictMarker.test(cleaned) && messageMarker.test(cleaned)) {
    const extractSection = (startRe: RegExp, endRes: RegExp[]): string => {
      const m = startRe.exec(cleaned);
      if (!m) return "";
      const startIdx = m.index + m[0].length;
      let endIdx = cleaned.length;
      for (const endRe of endRes) {
        const em = endRe.exec(cleaned.slice(startIdx));
        if (em) {
          endIdx = Math.min(endIdx, startIdx + em.index);
        }
      }
      return cleaned.slice(startIdx, endIdx).trim();
    };

    const rawVerdict = extractSection(verdictMarker, [summaryMarker, findingsMarker, messageMarker]);
    const summary = extractSection(summaryMarker, [findingsMarker, messageMarker]);
    const rawFindings = extractSection(findingsMarker, [messageMarker]);
    const message = extractSection(messageMarker, []);

    const verdict = parseVerdictToken(rawVerdict);
    const findings = normalizeFindings(rawFindings);

    if (verdict === "BLOCK" && findings.length === 0 && summary) {
      findings.push(summary.split("\n")[0].replace(/^[-*•]\s*/, "").trim());
    }

    return {
      verdict,
      summary: summary || (findings[0] ?? ""),
      findings,
      message: message || summary || "LGTM.",
    };
  }

  // JSON fallback
  if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
    try {
      const parsed = JSON.parse(cleaned);
      const verdict = parseVerdictToken(String(parsed?.verdict || "PASS"));
      const findings = Array.isArray(parsed?.findings)
        ? parsed.findings.map((x: unknown) => String(x).trim()).filter(Boolean)
        : [];
      const summary = typeof parsed?.summary === "string" ? parsed.summary.trim() : "";
      const message = typeof parsed?.message === "string" ? parsed.message.trim() : "";
      if (message || summary) {
        return {
          verdict,
          summary,
          findings,
          message: message || summary,
        };
      }
    } catch {}
  }

  // Plain text fallback: keep conservative unless explicit BLOCK keyword appears
  const verdict = /\b(BLOCK|FATAL|CRITICAL)\b/i.test(cleaned) ? "BLOCK" : "PASS";
  return {
    verdict,
    summary: "",
    findings: verdict === "BLOCK" ? [cleaned.split("\n")[0].trim()] : [],
    message: cleaned,
  };
}

/**
 * Generates an AI code review verdict (with fatal-error blocking), local summary, and editable review message.
 */
export async function generatePrReview(
  detail: GitPrDetailResult,
  options: GenerateCommitOptions & { reviewerNote?: string } = {}
): Promise<GeneratedPrReview> {
  const language = options.language || getSavedCommitLang();
  const hasDiff = Boolean(detail.diff_patch.trim() || detail.files.length > 0);
  if (!hasDiff) {
    throw new Error("当前 PR 暂无可审查的代码差异");
  }

  const langRule =
    language === "zh"
      ? "Write ===SUMMARY===, ===FINDINGS===, and ===MESSAGE=== in concise Chinese (简体中文)."
      : "Write ===SUMMARY===, ===FINDINGS===, and ===MESSAGE=== in concise English.";

  const systemPrompt = `You are a careful senior code reviewer auditing a GitHub Pull Request before approval.
Analyze ONLY the provided PR metadata, changed files, and unified diff, then output strictly using the four markers: ===VERDICT===, ===SUMMARY===, ===FINDINGS===, ===MESSAGE===.

Verdict criteria (be strict on real fatal bugs, NEVER invent problems that do not exist in the diff):
- BLOCK: Use ONLY when the diff clearly introduces a fatal or severe defect, such as:
  1) Syntax error, guaranteed runtime crash, null/undefined dereference, or broken build/type contract;
  2) Severe security flaw (hardcoded secrets/tokens, SQL/shell/XSS injection, auth bypass);
  3) Infinite loop, resource/connection leak, or obvious concurrency deadlock/data race;
  4) Accidental deletion of critical logic or unresolved merge conflict markers.
- WARN: No fatal/blocking bug, but there is a minor concern (missing edge-case guard, missing test, small refactor suggestion).
- PASS: Code changes look solid and safe to approve.

Rules:
1. ===VERDICT=== must be a single word: PASS, WARN, or BLOCK.
2. ===SUMMARY=== is a private 2-3 bullet overview for the human reviewer summarizing what the PR changes.
3. ===FINDINGS===: if WARN or BLOCK, list concrete issues referencing exact file paths and symbols seen in the diff; if PASS, output NONE.
4. ===MESSAGE=== is the comment to post on GitHub:
   - If PASS or WARN: write a concise, natural, human-friendly approval message (1-3 sentences) referencing the actual change (and mentioning any minor suggestion gently if WARN).
   - If BLOCK: write a polite, specific change-request comment explaining the exact blocking issue(s) to fix before approval.
5. ${langRule}
6. Output ONLY the four marker sections without wrapping the entire response in code fences.`;

  const fileListText =
    detail.files.length > 0
      ? detail.files
          .slice(0, 40)
          .map((f) => `- ${f.path} (+${f.additions} -${f.deletions})`)
          .join("\n")
      : "(No file list)";

  const commitText =
    detail.commits.length > 0
      ? detail.commits
          .slice(0, 20)
          .map((c) => `- ${c.short_oid} ${c.message_headline}`)
          .join("\n")
      : "(No commits listed)";

  const noteLine = options.reviewerNote?.trim()
    ? `\nReviewer focus note: ${options.reviewerNote.trim()}\n`
    : "";

  const userPrompt = `PR #${detail.summary.number}: ${detail.summary.title}
Author: ${detail.summary.author_login} | Branch: ${detail.summary.head_ref} -> ${detail.summary.base_ref}
Changed stats: +${detail.summary.additions} -${detail.summary.deletions} across ${detail.summary.changed_files} file(s)
${noteLine}
PR Description:
${(detail.body || "(empty)").slice(0, 2000)}

Changed Files:
${fileListText}

Commits:
${commitText}

Code Diff (Primary source of truth):
${buildPrioritizedReviewDiff(detail)}

Respond strictly with ===VERDICT===, ===SUMMARY===, ===FINDINGS===, and ===MESSAGE=== now:`;

  const res = await requestAiChatCompletion(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      maxTokens: 1200,
      temperature: 0.15,
    }
  );

  return parseAiPrReviewResponse(res.rawText);
}
