# TASK-095: PR 复核增强——读取对方评论与历史评审以判断是否继续 Block 或 Approve

## 1. 任务背景与目标

此前在 Open PRs 评审工作台中，若 PR 在评审时发生 `BLOCK`（或 `CHANGES_REQUESTED`），PR 作者在 GitHub 主讨论区发表评论或回复解释原因后，重新触发「AI 审查 & 生成评语」无法看到对方评论：
1. 后端 `gh_get_pr_detail` 未拉取 PR 主讨论区的普通评论（`comments`）。
2. `generatePrReview`（含 `deepAudit` 分批与汇总阶段）未将 `reviews`、`review_threads`（含作者回复）及 `comments` 传给 AI，也缺乏“核验对方解释决定解除或维持 Block”的提示词规则。
3. 前端 `PrReviewTab` 未展示 PR 主讨论区评论，`已有评审` 也以 `line-clamp-2` 截断了长回复。

本次任务落地完整闭环：
1. **后端拉取 PR 主讨论区评论**：`src-tauri/src/commands/git_pr.rs` 新增 `GitPrCommentItem` / `RawGhIssueComment`，在 `gh_get_pr_detail` 主查询（及保留兼容回退）中增加 `comments` 字段并过滤空评论、兜底缺失作者名。
2. **AI 复核上下文注入与防注入核验**：`src/services/aiPrService.ts` 新增 `countReviewDiscussionItems` 与 `formatReviewDiscussionContext`（按权重控制预算、优先保留未解决讨论与最新评论、支持按批次文件过滤），并在 `generatePrReview`（单轮、`deepAudit` 分批与汇总）中默认注入历史评审、行内回复与 PR 评论；升级系统提示词，要求将外部评论视为不可信技术论据严格对照当前 Diff 核验，输出 `### 历史阻断项与回复复核` / `### Re-Review of Prior Feedback & Comments` 明确判定继续 `BLOCK` 或解除为 `PASS`/`WARN`。
3. **前端展示与开关控制**：`src/components/Sidebar/Git/PrReviewTab.tsx` 新增可折叠 `PR 讨论评论` 卡片（默认展开、Markdown 安全渲染）、移除 `已有评审` 的 `line-clamp-2` 截断，并在 AI 审查栏增加默认勾选的 `参考评论复核 (N)` 开关。

---

## 2. 修改与创建文件

- **创建文件**:
  - `docs/AI/tasks/TASK-095.md`
- **修改文件**:
  - `src-tauri/src/commands/git_pr.rs`
  - `src/utils/tauriBridge.ts`
  - `src/services/aiPrService.ts`
  - `src/components/Sidebar/Git/PrReviewTab.tsx`
  - `src/services/__tests__/aiPrService.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（91 个单元测试 + 1 个 E2E 集成测试全部通过）。
- `pnpm test`: 通过（5 个测试文件，48 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`vite build` 生产构建成功，退出码 0）。
