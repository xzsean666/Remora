# TASK-097: 自己发起的 PR 在他人 Approve 后展示 Merge 按钮（手动刷新生效）

## 1. 任务背景与目标

此前 `PrReviewTab.tsx` 仅在 `isAlreadyApprovedByViewer` 为 `true`（即当前账号自己提交过 Approve）时展示顶部与底部的 Merge 控件。当 PR 是当前账号自己发起时（`isSelfPr`），GitHub 不允许自批 Approve，因此即使他人已经 Approve，作者视角也看不到 Merge 按钮。

本次任务按最小改动落地：
1. **无轮询、纯手动刷新**：复用 `CreatePrModal.tsx` 现有的手动「刷新」按钮（会同时刷新 Open PR 列表与当前 PR 详情），不引入任何后台定时器或持续轮询。
2. **准确识别他人 Approve 状态**：在 `PrReviewTab.tsx` 新增并导出 `summarizePrApprovals(reviews, authorLogin, reviewDecision)`，按时间顺序取每位非作者评审人的最新强状态（`APPROVED` / `CHANGES_REQUESTED` / `DISMISSED`），忽略后续 `COMMENTED` 避免误覆盖 Approve；兼容未配置分支保护导致 `review_decision` 为空的仓库。
3. **作者视角展示 Merge 按钮与状态提示**：
   - 当 `isSelfPr && approvalSummary.hasOtherApproval` 时，顶部状态卡片与底部操作栏同步展示 Merge 控件（策略选择、删源分支开关、`Merge PR #N` 按钮）及具体 Approver 列表。
   - 若仍有其他评审人处于 `CHANGES_REQUESTED` 或 `review_decision === "REVIEW_REQUIRED"`，在状态卡片内附带醒目提示标签。
   - 左侧 PR 列表卡片在 `isMine && pr.review_decision === "APPROVED"` 时同步展示 `已获 Approve` 徽标。

---

## 2. 修改与创建文件

- **创建文件**:
  - `src/components/Sidebar/Git/__tests__/prApproval.test.ts`
  - `docs/AI/tasks/TASK-097.md`
- **修改文件**:
  - `src/components/Sidebar/Git/PrReviewTab.tsx`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 3. 验证结果

- `pnpm test`: 通过（6 个测试文件，53 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`vite build` 生产构建成功，退出码 0）。
