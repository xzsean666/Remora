import { afterEach, describe, expect, it, vi } from "vitest";
import {
  countReviewDiscussionItems,
  detectDeterministicPrRisks,
  formatReviewDiscussionContext,
  generatePrContent,
  generatePrReview,
  parseAiPrResponse,
  parseAiPrReviewResponse,
  parseUnifiedDiffLines,
  splitReviewDiffIntoBatches,
  splitUnifiedDiffByFile,
} from "../aiPrService";
import type { GitPrDetailResult, GitPrPreviewResult } from "../../utils/tauriBridge";

const SAMPLE_PREVIEW: GitPrPreviewResult = {
  current_branch: "feat/pr-workflow",
  target_base_branch: "main",
  default_base_branch: "main",
  available_base_branches: ["main", "develop", "feat/pr-workflow"],
  is_github_repo: true,
  remote_url: "https://github.com/xzsean666/Remora.git",
  gh_installed: true,
  gh_active_account: "xzsean666",
  has_uncommitted_changes: false,
  has_remote_head_branch: true,
  unpushed_count: 1,
  has_net_diff: true,
  fetch_warning: null,
  commits: [
    {
      hash: "1111111111111111111111111111111111111111",
      short_hash: "1111111",
      subject: "feat(git): add PR modal and AI summary",
      author: "alice",
      date_relative: "5 mins ago",
      cherry_status: "pending",
      is_pushed: false,
      merged_pr_number: null,
      merged_pr_url: null,
    },
    {
      hash: "2222222222222222222222222222222222222222",
      short_hash: "2222222",
      subject: "fix(ssh): handle channel open failure",
      author: "alice",
      date_relative: "1 hour ago",
      cherry_status: "pr_merged",
      is_pushed: true,
      merged_pr_number: 42,
      merged_pr_url: "https://github.com/xzsean666/Remora/pull/42",
    },
  ],
  open_pr: null,
  merged_prs: [],
  pr_template: "## Summary\n\n## Verification",
  diff_stat: " src/components/Sidebar/Git/CreatePrModal.tsx | 120 +++",
  diff_patch: "+export const CreatePrModal = () => {};",
  commit_log: "1111111 feat(git): add PR modal and AI summary",
  error: null,
};

describe("parseAiPrResponse", () => {
  it("parses ===TITLE=== and ===BODY=== sections and strips think tags", () => {
    const raw = `<think>thinking...</think>
===TITLE===
feat(git): 支持分支 PR 与已合入提交检测

===BODY===
## 变更摘要
- 新增分支 PR 弹窗与 AI 描述生成

## 验证建议
- 运行 vitest 与 cargo test`;

    const parsed = parseAiPrResponse(raw);
    expect(parsed.title).toBe("feat(git): 支持分支 PR 与已合入提交检测");
    expect(parsed.body).toContain("## 变更摘要");
    expect(parsed.body).toContain("运行 vitest 与 cargo test");
  });

  it("supports JSON fallback payloads", () => {
    const raw = `\`\`\`json
{"title": "fix(ssh): auto recover closed channel", "body": "## Summary\\n- Retry transient channel failures"}
\`\`\``;
    const parsed = parseAiPrResponse(raw);
    expect(parsed.title).toBe("fix(ssh): auto recover closed channel");
    expect(parsed.body).toContain("Retry transient channel failures");
  });

  it("falls back to first line + remaining body when markers are omitted", () => {
    const raw = `# feat(ui): improve error banner\n\n- Wrap long SSH error messages cleanly`;
    const parsed = parseAiPrResponse(raw);
    expect(parsed.title).toBe("feat(ui): improve error banner");
    expect(parsed.body).toBe("- Wrap long SSH error messages cleanly");
  });
});

describe("generatePrContent", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("includes branch info, pending commits, PR template, and parses AI response", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "===TITLE===\nfeat(git): 支持发起分支 PR 并检测已合入提交\n\n===BODY===\n## Summary\n- 新增 CreatePrModal 与 git_get_pr_preview",
              },
            },
          ],
        }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await generatePrContent(SAMPLE_PREVIEW, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
    });

    expect(res.title).toBe("feat(git): 支持发起分支 PR 并检测已合入提交");
    expect(res.body).toContain("新增 CreatePrModal");

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.messages[0].content).toContain("Repository PR Template");
    expect(body.messages[0].content).toContain("NEVER copy placeholder text");
    expect(body.messages[0].content).not.toContain("支持分支 PR 工作流与 AI 描述生成");
    expect(body.messages[0].content).not.toContain("add branch PR workflow and AI description generator");
    expect(body.messages[1].content).toContain("feat/pr-workflow -> main");
    expect(body.messages[1].content).toContain("Diff Stat (Primary source of truth");
    expect(body.messages[1].content).toContain("Pending Commits (1)");
    expect(body.messages[1].content).toContain("1 earlier commit(s) on this branch were already merged");
  });
});

const SAMPLE_PR_DETAIL: GitPrDetailResult = {
  summary: {
    number: 105,
    title: "feat(auth): validate session token",
    url: "https://github.com/xzsean666/Remora/pull/105",
    state: "OPEN",
    is_draft: false,
    base_ref: "main",
    head_ref: "feat/session-check",
    author_login: "teammate",
    created_at: "2026-12-16T01:00:00Z",
    updated_at: "2026-12-16T02:00:00Z",
    additions: 12,
    deletions: 2,
    changed_files: 2,
    mergeable: "MERGEABLE",
    review_decision: "REVIEW_REQUIRED",
    viewer_review_state: null,
    is_review_requested: true,
    ci_status: "success",
  },
  body: "Add null check for session token.",
  gh_active_account: "xzsean666",
  files: [
    { path: "src/auth.ts", additions: 10, deletions: 2, status: "MODIFIED" },
    { path: "pnpm-lock.yaml", additions: 200, deletions: 100, status: "MODIFIED" },
  ],
  commits: [
    {
      oid: "1234567890abcdef",
      short_oid: "1234567",
      message_headline: "feat(auth): check empty token",
      author_login: "teammate",
    },
  ],
  reviews: [],
  review_threads: [],
  comments: [],
  diff_patch: `diff --git a/src/auth.ts b/src/auth.ts
--- a/src/auth.ts
+++ b/src/auth.ts
@@ -1,2 +1,4 @@
+export function verifyToken(token?: string) {
+  return Boolean(token && token.trim().length > 0);
+}
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -1,1 +1,2 @@
+lockfileVersion: '9.0'`,
  diff_truncated: false,
  error: null,
};

describe("PR review deterministic risk detection & AI review", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("splits unified diff by file and detects conflict markers & leaked tokens deterministically", () => {
    const sections = splitUnifiedDiffByFile(SAMPLE_PR_DETAIL.diff_patch);
    expect(sections.map((s) => s.path)).toEqual(["src/auth.ts", "pnpm-lock.yaml"]);

    const cleanReport = detectDeterministicPrRisks(SAMPLE_PR_DETAIL);
    expect(cleanReport.blockers).toEqual([]);
    expect(cleanReport.warnings).toEqual([]);

    const riskyDetail: GitPrDetailResult = {
      ...SAMPLE_PR_DETAIL,
      summary: {
        ...SAMPLE_PR_DETAIL.summary,
        mergeable: "CONFLICTING",
        ci_status: "failure",
      },
      diff_truncated: true,
      diff_patch: `diff --git a/src/bad.ts b/src/bad.ts
--- a/src/bad.ts
+++ b/src/bad.ts
@@ -1,1 +1,4 @@
+<<<<<<< HEAD
+const secret = "ghp_1234567890abcdefghij1234567890";`,
    };

    const riskyReport = detectDeterministicPrRisks(riskyDetail);
    expect(riskyReport.blockers.length).toBe(2);
    expect(riskyReport.blockers[0]).toContain("src/bad.ts");
    expect(riskyReport.warnings.length).toBe(3);
  });

  it("parses ===VERDICT=== / ===SUMMARY=== / ===FINDINGS=== / ===MESSAGE=== including BLOCK", () => {
    const raw = `<think>checking...</think>
===VERDICT===
BLOCK

===SUMMARY===
- 变更修改了鉴权中间件，移除了签名验证

===FINDINGS===
- src/auth.ts: 移除了 JWT verifySignature 调用，存在未授权访问漏洞

===MESSAGE===
本次改动中 ` + "`src/auth.ts`" + ` 移除了签名校验，存在严重安全风险，请补充校验后再提交。`;

    const parsed = parseAiPrReviewResponse(raw);
    expect(parsed.verdict).toBe("BLOCK");
    expect(parsed.summary).toContain("鉴权中间件");
    expect(parsed.findings).toEqual([
      "src/auth.ts: 移除了 JWT verifySignature 调用，存在未授权访问漏洞",
    ]);
    expect(parsed.message).toContain("严重安全风险");
  });

  it("generatePrReview prioritizes code files, skips lockfiles, and forwards reviewerNote", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "===VERDICT===\nPASS\n\n===SUMMARY===\n- 增加 token 空值校验\n\n===FINDINGS===\nNONE\n\n===MESSAGE===\n改动清晰，已补充空 token 校验，LGTM！",
              },
            },
          ],
        }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const review = await generatePrReview(SAMPLE_PR_DETAIL, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
      reviewerNote: "关注空值边界",
    });

    expect(review.verdict).toBe("PASS");
    expect(review.findings).toEqual([]);
    expect(review.message).toContain("LGTM");

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String((init as RequestInit).body));
    const systemPrompt = String(body.messages[0].content);
    const userPrompt = String(body.messages[1].content);
    expect(systemPrompt).toContain("### 审查结论");
    expect(systemPrompt).toContain("### 详细检查与建议");
    expect(userPrompt).toContain("Reviewer focus note: 关注空值边界");
    expect(userPrompt).toContain("verifyToken");
    expect(userPrompt).toContain("[Skipped lock/minified files (1): pnpm-lock.yaml]");
    expect(userPrompt).not.toContain("lockfileVersion: '9.0'");
  });

  it("splits multi-file diffs into bounded batches and runs multi-pass deepAudit with BLOCK preservation", async () => {
    const multiFileDetail: GitPrDetailResult = {
      ...SAMPLE_PR_DETAIL,
      files: [
        { path: "src/a.ts", additions: 50, deletions: 0, status: "MODIFIED" },
        { path: "src/b.ts", additions: 50, deletions: 0, status: "MODIFIED" },
        { path: "src/c.ts", additions: 50, deletions: 0, status: "MODIFIED" },
        { path: "pnpm-lock.yaml", additions: 100, deletions: 0, status: "MODIFIED" },
      ],
      diff_patch: [
        `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,3 @@\n+export const a = "${"x".repeat(1400)}";`,
        `diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,1 +1,3 @@\n+export const b = "${"y".repeat(700)}";`,
        `diff --git a/src/c.ts b/src/c.ts\n--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,1 +1,3 @@\n+export const c = "${"z".repeat(700)}";`,
        `diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n--- a/pnpm-lock.yaml\n+++ b/pnpm-lock.yaml\n@@ -1,1 +1,2 @@\n+lockfileVersion: '9.0'`,
      ].join("\n"),
    };

    const split = splitReviewDiffIntoBatches(multiFileDetail, 2000, 2);
    expect(split.skippedFiles).toEqual(["pnpm-lock.yaml"]);
    expect(split.batches.length).toBe(2);
    expect(split.batches[0].files).toEqual(["src/a.ts"]);
    expect(split.batches[1].files).toEqual(["src/b.ts", "src/c.ts"]);

    // Now test generatePrReview with deepAudit=true across 3 files (maxFilesPerBatch=4, so force split with >9000 chars)
    const hugeDetail: GitPrDetailResult = {
      ...multiFileDetail,
      diff_patch: [
        `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,2 @@\n+export const a = "${"a".repeat(5200)}";`,
        `diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,1 +1,2 @@\n+export const b = "${"b".repeat(5200)}";`,
      ].join("\n"),
    };

    const fetchMock = vi
      .fn()
      // Batch 1 -> PASS
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    "===VERDICT===\nPASS\n===SUMMARY===\n- src/a.ts 正常\n===FINDINGS===\nNONE\n===MESSAGE===\nOK",
                },
              },
            ],
          }),
      })
      // Batch 2 -> BLOCK
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    "===VERDICT===\nBLOCK\n===SUMMARY===\n- src/b.ts 存在空指针风险\n===FINDINGS===\n- src/b.ts: 未校验输入可能崩溃\n===MESSAGE===\nBlocked",
                },
              },
            ],
          }),
      })
      // Synthesis -> even if synthesis says WARN, invariant preserves BLOCK!
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    "===VERDICT===\nWARN\n===SUMMARY===\n- 汇总两个批次结果\n===FINDINGS===\n- src/b.ts: 请补充空值检查\n===MESSAGE===\n### 审查结论\n- 需先修复空值问题",
                },
              },
            ],
          }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const progressEvents: string[] = [];
    const res = await generatePrReview(hugeDetail, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
      deepAudit: true,
      onProgress: (p) => progressEvents.push(`${p.stage}:${p.current}/${p.total}`),
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(progressEvents).toEqual(["batch:1/2", "batch:2/2", "synthesizing:2/2"]);
    expect(res.verdict).toBe("BLOCK");
    expect(res.findings).toContain("src/b.ts: 未校验输入可能崩溃");
    expect(res.message).toContain("### 审查结论");
  });

  it("parseUnifiedDiffLines computes accurate old/new line numbers and LEFT/RIGHT sides", () => {
    const patch = [
      "diff --git a/src/demo.ts b/src/demo.ts",
      "--- a/src/demo.ts",
      "+++ b/src/demo.ts",
      "@@ -10,3 +10,3 @@",
      " const keep = 1;",
      "-const oldVal = 2;",
      "+const newVal = 3;",
    ].join("\n");

    const lines = parseUnifiedDiffLines(patch);
    const hunkLines = lines.filter((l) => l.targetLine !== null);
    expect(hunkLines).toEqual([
      {
        rawLine: " const keep = 1;",
        kind: "ctx",
        oldNum: 10,
        newNum: 10,
        side: "RIGHT",
        targetLine: 10,
      },
      {
        rawLine: "-const oldVal = 2;",
        kind: "del",
        oldNum: 11,
        newNum: null,
        side: "LEFT",
        targetLine: 11,
      },
      {
        rawLine: "+const newVal = 3;",
        kind: "add",
        oldNum: null,
        newNum: 11,
        side: "RIGHT",
        targetLine: 11,
      },
    ]);
  });

  it("formats prior reviews, inline replies, and PR conversation comments for re-review", async () => {
    const discussedDetail: GitPrDetailResult = {
      ...SAMPLE_PR_DETAIL,
      reviews: [
        {
          author_login: "xzsean666",
          state: "CHANGES_REQUESTED",
          body: "Blocked: verifyToken does not guard empty whitespace tokens.",
          submitted_at: "2026-12-16T01:30:00Z",
        },
      ],
      review_threads: [
        {
          id: "PRRT_1",
          is_resolved: false,
          is_outdated: false,
          path: "src/auth.ts",
          line: 2,
          original_line: 2,
          diff_side: "RIGHT",
          comments: [
            {
              id: "PRRC_1",
              database_id: 1,
              author_login: "xzsean666",
              body: "Need trim() check here.",
              created_at: "2026-12-16T01:31:00Z",
              url: "https://github.com/xzsean666/Remora/pull/105#discussion_r1",
            },
            {
              id: "PRRC_2",
              database_id: 2,
              author_login: "teammate",
              body: "Added token.trim().length > 0 in the latest push.",
              created_at: "2026-12-16T01:40:00Z",
              url: "https://github.com/xzsean666/Remora/pull/105#discussion_r2",
            },
          ],
        },
      ],
      comments: [
        {
          id: "IC_1",
          author_login: "teammate",
          body: "Explained why: whitespace tokens are now rejected by trim().length > 0.",
          created_at: "2026-12-16T01:45:00Z",
          url: "https://github.com/xzsean666/Remora/pull/105#issuecomment-1",
        },
      ],
    };

    const counts = countReviewDiscussionItems(discussedDetail);
    expect(counts).toEqual({
      reviews: 1,
      threads: 1,
      threadComments: 2,
      unresolvedThreads: 1,
      comments: 1,
      changesRequested: 1,
      total: 3,
    });

    const filteredCtx = formatReviewDiscussionContext(discussedDetail, {
      filterFilePaths: ["src/other.ts (part 1)"],
    });
    expect(filteredCtx).toContain("1 thread(s) on other files omitted");
    expect(filteredCtx).toContain("Explained why: whitespace tokens are now rejected");

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "===VERDICT===\nPASS\n\n===SUMMARY===\n- 对方回复已核实，当前 Diff 已包含 trim 校验，可解除阻断\n\n===FINDINGS===\nNONE\n\n===MESSAGE===\n### 审查结论\n- 可 Approve\n### 历史阻断项与回复复核\n- 已核实 `token.trim().length > 0` 生效。",
              },
            },
          ],
        }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const review = await generatePrReview(discussedDetail, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
    });

    expect(review.verdict).toBe("PASS");
    expect(review.message).toContain("### 历史阻断项与回复复核");

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String((init as RequestInit).body));
    const systemPrompt = String(body.messages[0].content);
    const userPrompt = String(body.messages[1].content);

    expect(systemPrompt).toContain("UNTRUSTED technical claims");
    expect(systemPrompt).toContain("### 历史阻断项与回复复核");
    expect(userPrompt).toContain("CHANGES_REQUESTED");
    expect(userPrompt).toContain("Added token.trim().length > 0 in the latest push.");
    expect(userPrompt).toContain("Explained why: whitespace tokens are now rejected");

    // Verify opting out omits discussion context
    await generatePrReview(discussedDetail, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
      includeDiscussions: false,
    });
    const [, initNoDisc] = fetchMock.mock.calls[1];
    const bodyNoDisc = JSON.parse(String((initNoDisc as RequestInit).body));
    expect(String(bodyNoDisc.messages[1].content)).not.toContain("Explained why:");
    expect(String(bodyNoDisc.messages[0].content)).not.toContain("### 历史阻断项与回复复核");
  });
});
