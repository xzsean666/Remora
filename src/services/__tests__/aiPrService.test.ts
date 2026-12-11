import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrContent, parseAiPrResponse } from "../aiPrService";
import type { GitPrPreviewResult } from "../../utils/tauriBridge";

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
