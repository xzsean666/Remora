# TASK-094: Open PRs 评审工作台全面增强（已 Approve 状态锁、底部 Merge、结构化详尽评语、加强审计与行内评论/Resolve）

## 1. 任务背景与目标

针对 Open PRs 评审工作台进行五项实用体验与闭环能力增强：
1. **已 Approve 状态锁定**：当前账号已 Approve 过的 PR，底部 `Approve` 按钮必须禁用并展示 `已 Approve` 状态，防止重复点击。
2. **底部操作栏同步提供 Merge**：在底部固定操作栏中同步提供 Merge 策略选择、删源分支开关与 `Merge PR` 按钮（以及已合并提示），浏览长 Diff 后无需滚回顶部即可直接合并。
3. **结构化分条详尽 Markdown 评语**：升级 AI 审查 Prompt，要求生成包含 `### 审查结论`、`### 改动要点` 与 `### 详细检查与建议` 的结构化分条 Markdown 评语，并补齐前端编辑区高度与 Markdown 预览列表/标题/代码样式。
4. **「加强审计」大 PR 分批多轮 AI 审查**：新增「加强审计」勾选框，当文件数或 Diff 体积较大时按文件/Hunk 拆分为多批分别调用 AI 审查再汇总精炼，同时强制保持 `BLOCK` > `WARN` > `PASS` 的安全单调性，避免上下文过长或模型注意力下降。
5. **具体代码行内评论与 Review Thread Resolve / Unresolve 闭环**：
   - `gh_get_pr_detail` 通过 `gh api graphql` 拉取 `reviewThreads`（含 `isResolved`、`isOutdated`、`path`、`line`/`originalLine`、`diffSide` 与回复列表）。
   - 解析 Unified Diff 行号与新旧侧，在具体代码行内嵌渲染已有讨论串并支持**回复**、**回复并 Resolve** 与 **Resolve / Reopen**。
   - 支持悬停代码行点击添加**待提交行内批注**（随 Review 一并提交）或**立即行内评论**，并在顶部提供讨论概览与快速定位。

---

## 2. 修改与创建文件

- **创建文件**:
  - `docs/AI/tasks/TASK-094.md`
- **修改文件**:
  - `src-tauri/src/commands/git_pr.rs`
  - `src-tauri/src/lib.rs`
  - `src/services/aiPrService.ts`
  - `src/utils/tauriBridge.ts`
  - `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/PrReviewTab.tsx`
  - `src/services/__tests__/aiPrService.test.ts`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（91 个单元测试 + 1 个 E2E 集成测试全部通过）。
- `pnpm test`: 通过（5 个测试文件，47 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`tsc && vite build` 生产构建成功，退出码 0）。
