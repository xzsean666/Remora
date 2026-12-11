# TASK-090: 修复 PR 提交状态锁、支持关闭当前 PR 并优化 AI 标题与描述生成 Prompt

## 1. 任务背景与目标

1. **修复创建/更新 PR 按钮提前恢复可点击的缺陷**：
   - 原 `gitStore.submitPr` 在 `ghCreateOrUpdatePr` 返回后立即重置 `prSubmitting: false`，此时后续的 `fetchStatus` 与 `fetchPrPreview` 仍在通过 SSH 刷新状态，导致弹窗底部的「创建 PR」按钮在 PR 尚未刷新为 `open_pr` 前短暂恢复可点击，容易被重复触发提交。
   - 修复为将 `prSubmitting` / `prClosing` 的重置置于全部刷新步骤（`fetchStatus` + `fetchPrPreview`）完成后的 `finally` 块中，并在 `CreatePrModal.tsx` 同步禁用提交、关闭、刷新、切换分支及切换账号按钮直到全流程结束。
2. **新增关闭当前 PR 能力 (`gh_close_pr` & UI 按钮)**：
   - 当当前分支对目标 Base 分支已有开启中的 `openPr` 时，不仅支持「更新 PR #N」，还新增「关闭 PR #N」操作按钮（带内联二次确认栏，防止误操作），通过后端 `gh_close_pr` 执行 `gh pr close`（保留本地及远程分支）并查询最新 PR 状态，随后刷新 `fetchStatus` 与 `fetchPrPreview`。
3. **优化 AI PR 与 AI Commit Prompt 及 Diff 采样优先级**：
   - 排查 `Early-Summer-Studio/soneium-portal-frontend#8` 发现：原 `aiPrService.ts` 与 `aiCommitService.ts` 的系统提示词中含有具体领域示例标题（`feat(git): add branch PR workflow and AI description generator` / `feat(git): support multi-line bulleted AI commit generation`），导致模型直接照搬示例标题，同时大体积文档变更（如 `docs/*.md`）按字母序排在 `src/` 之前挤占了 `18KB` `DIFF_PATCH` 预算。
   - 移除可误复制的具体业务标题示例，改用抽象结构占位符并显式禁止复制占位文本；强化以真实 `Diff Stat` / `Diff Patch` 为第一事实源、忽略与 Diff 不符的陈旧 Commit 标题、并保持 `===TITLE===` 与 `===BODY===` 严格一致；后端 `DIFF_PATCH` 优先采样非 Markdown 代码 Diff（上限 16KB），再附加 `.md`/`.mdx` 文档 Diff（上限 4KB，总计 18KB）。

---

## 2. 修改与创建文件

- **创建**: `docs/AI/tasks/TASK-090.md`
- **修改**:
  - `src-tauri/src/commands/git_pr.rs`
  - `src-tauri/src/lib.rs`
  - `src/utils/tauriBridge.ts`
  - `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/CreatePrModal.tsx`
  - `src/services/aiPrService.ts`
  - `src/services/aiCommitService.ts`
  - `src/services/__tests__/aiPrService.test.ts`
  - `src/services/__tests__/aiCommitService.test.ts`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 83 项单元测试 + 1 项 E2E 集成测试全部通过。
- `pnpm test`: 5 个测试文件、37 项测试用例全部通过。
- `pnpm exec tsc --noEmit`: 退出码 0。
- `pnpm build`: 生产构建通过。
