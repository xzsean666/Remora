import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractChangedFilesFromSummaryDiff,
  generateCommitMessage,
  sanitizeAiCommitMessage,
} from "../aiCommitService";

describe("sanitizeAiCommitMessage", () => {
  it("preserves multi-line subject and bullet list body", () => {
    const raw = `feat(git): 优化 AI Commit 生成与展示

- 优化 Prompt 支持按条目列举多项变更
- 修复多行响应被截断为单行的问题
  - 保留缩进子列表格式
- 调整 Commit 输入框自动增高`;

    expect(sanitizeAiCommitMessage(raw)).toBe(raw);
  });

  it("inserts a blank line between subject and body if omitted", () => {
    const raw = `feat(ui): update git panel layout\n- resize commit textarea\n- expand diff summary`;
    expect(sanitizeAiCommitMessage(raw)).toBe(
      `feat(ui): update git panel layout\n\n- resize commit textarea\n- expand diff summary`
    );
  });

  it("strips think blocks, code fences, git commit prefix, and matching quotes while keeping body", () => {
    const raw = `<think>analyzing diff...</think>
\`\`\`text
git commit -m "fix(ssh): 修复多处连接与传输边界问题

- 修复断线重连后状态未刷新问题
- 修复 SFTP 大文件写入校验"
\`\`\``;

    expect(sanitizeAiCommitMessage(raw)).toBe(
      `fix(ssh): 修复多处连接与传输边界问题\n\n- 修复断线重连后状态未刷新问题\n- 修复 SFTP 大文件写入校验`
    );
  });

  it("preserves internal trailing quotes when not wrapped in matching quotes", () => {
    const raw = `feat(parser): support "quoted" tokens`;
    expect(sanitizeAiCommitMessage(raw)).toBe(raw);
  });

  it("returns empty string for empty or think-only responses", () => {
    expect(sanitizeAiCommitMessage("   \n  ")).toBe("");
    expect(sanitizeAiCommitMessage("<think>only reasoning</think>")).toBe("");
  });
});

describe("generateCommitMessage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("requests multi-line bullet format and returns full multi-line response", async () => {
    const mockCommit = `feat(git): 完善多文件变更 Commit 生成能力

- 优化 AI Commit Prompt 支持分条列举改动
- 提升 git_get_summary_diff 摘要长度并补充 stat 统计
- 支持提交框多行自适应高度展示`;

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: mockCommit } }],
        }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const diff = "===STATUS===\n M a.ts\n M b.ts\n===STAT===\n a.ts | 10 +\n===DIFF===\n+code";
    const result = await generateCommitMessage(diff, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "zh",
    });

    expect(result).toBe(mockCommit);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, init] = fetchMock.mock.calls[0];
    const parsedBody = JSON.parse(String((init as RequestInit).body));
    expect(parsedBody.max_tokens).toBe(1000);
    expect(parsedBody.messages[0].content).toContain("bulleted list");
    expect(parsedBody.messages[0].content).toContain("简体中文");
    expect(parsedBody.messages[0].content).not.toContain("优化 AI Commit 生成与多文件变更展示");
    expect(parsedBody.messages[1].content).toContain("Changed files (2): a.ts, b.ts");
    expect(parsedBody.messages[1].content).toContain("===STAT===");
  });

  it("uses english imperative bullet instructions when language is en", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: "feat(git): improve commit generator\n\n- add bulleted body support\n- increase diff limit",
              },
            },
          ],
        }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateCommitMessage("===STATUS===\n M a.ts", {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "en",
    });

    expect(result).toBe(
      "feat(git): improve commit generator\n\n- add bulleted body support\n- increase diff limit"
    );
    const [, init] = fetchMock.mock.calls[0];
    const parsedBody = JSON.parse(String((init as RequestInit).body));
    expect(parsedBody.messages[0].content).toContain("imperative mood");
    expect(parsedBody.messages[0].content).not.toContain("support multi-line bulleted AI commit generation");
  });

  it("retries once to expand single-line reply into bulleted list when multiple files changed", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            choices: [{ message: { content: "feat(app): update multiple files" } }],
          }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    "feat(app): update multiple files\n\n- Update a.ts logic\n- Fix b.ts styling\n- Add c.ts tests",
                },
              },
            ],
          }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const diff = "===STATUS===\n M src/a.ts\n M src/b.ts\n?? src/c.ts\n===STAT===\n src/a.ts | 5 +\n===DIFF===\n+code";
    const result = await generateCommitMessage(diff, {
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      language: "en",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toBe(
      "feat(app): update multiple files\n\n- Update a.ts logic\n- Fix b.ts styling\n- Add c.ts tests"
    );
  });

  it("extracts staged-only files when staged changes exist, otherwise all status files", () => {
    const mixed =
      "===STATUS===\nM  src/staged.ts\nR  old.ts -> src/new.ts\n M src/unstaged.ts\n?? src/untracked.ts\n===STAT===\n";
    expect(extractChangedFilesFromSummaryDiff(mixed)).toEqual([
      "src/staged.ts",
      "src/new.ts",
    ]);

    const unstagedOnly = "===STATUS===\n M src/a.ts\n?? src/b.ts\n D src/c.ts\n";
    expect(extractChangedFilesFromSummaryDiff(unstagedOnly)).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
    ]);
  });
});
