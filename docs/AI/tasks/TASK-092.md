# TASK-092: PR 弹窗新增 Open PRs 评审 Tab、AI 致命错误门禁拦截、Approve 评语生成与合并支持

## 1. 任务背景与目标

用户在 Source Control 的 `PR` 入口中需要一站式的 PR Review 与合并工作台：
1. 在现有 PR 弹窗中增加 `Open PRs` 评审 Tab（保留统一固定的默认打开模式，避免猜测分支带来困惑），展示仓库当前所有开启中的 PR，支持按「全部 / 待我 Review / 我发起的」与关键词筛选。
2. 支持选中任意 Open PR 查看 PR 描述、Commits、已有评审记录、改动文件清单与内嵌代码 Diff，并提前识别本人发起的 PR（禁止自批）。
3. 支持一键「AI 审查 & 生成评语」，结合确定性规则检查（冲突标记、高危密钥特征、PR 冲突/CI 状态）与 AI 分级（`PASS` / `WARN` / `BLOCK`）生成本地变更速览与可编辑 Review 评语；当发现致命或严重错误（`BLOCK` 或确定性高危问题）时默认拦截并禁用 `Approve`，引导提交 `Request Changes`，同时保留人工复核解锁开关以防模型误报。
4. Approve 完成后提供便捷的 `Merge PR` 按钮，支持选择合并策略（Merge / Squash / Rebase）并一键完成合并，自动刷新列表与本地 Git 状态。

---

## 2. 核心实现

1. **Rust 后端 (`src-tauri/src/commands/git_pr.rs`, `src-tauri/src/lib.rs`)**:
   - 新增 `gh_list_open_prs`、`gh_get_pr_detail`、`gh_submit_pr_review` 与 `gh_merge_pr` 四个 Tauri 命令及对应数据结构。
   - 沿用动态随机段标记防 Diff 劫持、服务端代理环境变量自动注入与 Base64 传参防 Shell 注入机制，并对超大 Diff 做 120KB 截断保护。
2. **AI 审查与确定性兜底 (`src/services/aiPrService.ts`)**:
   - 新增 `detectDeterministicPrRisks` 检测新增行 Git 冲突标记、高危凭证泄漏特征、PR 合并冲突与 CI 失败。
   - 新增 `generatePrReview` 与 `parseAiPrReviewResponse`，过滤 lock 文件与构建噪音后调用 AI 生成 `VERDICT`（`PASS`/`WARN`/`BLOCK`）、本地速览、问题定位与待发送评语。
3. **前端桥接与状态管理 (`src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`)**:
   - 封装 4 个命令调用与 Web 预览 Mock；在 `gitStore` 增加 Open PR 列表、PR 详情、Review 提交与 Merge 状态及并发请求去重保护。
4. **前端 UI (`src/components/Sidebar/Git/PrReviewTab.tsx`, `src/components/Sidebar/Git/CreatePrModal.tsx`, `src/components/Sidebar/Git/GitPanel.tsx`)**:
   - 将 `CreatePrModal` 升级为双 Tab 工作台（`发起 / 当前 PR` | `Open PRs`），统一默认打开在 `发起 / 当前 PR` Tab；取消 `GitPanel` 在 detached HEAD 时对 `PR` 按钮的禁用。
   - 新建 `PrReviewTab.tsx`，实现左侧 Open PR 筛选列表与右侧详情/Diff/AI 门禁审查/Approve/Request Changes/Comment 及 Approve 后快捷 Merge 流程。

---

## 3. 修改与创建文件

- **创建文件**:
  - `src/components/Sidebar/Git/PrReviewTab.tsx`
  - `docs/AI/tasks/TASK-092.md`
- **修改文件**:
  - `src-tauri/src/commands/git_pr.rs`
  - `src-tauri/src/lib.rs`
  - `src/services/aiPrService.ts`
  - `src/utils/tauriBridge.ts`
  - `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/CreatePrModal.tsx`
  - `src/components/Sidebar/Git/GitPanel.tsx`
  - `src/services/__tests__/aiPrService.test.ts`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 4. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（90 个单元测试 + 1 个 E2E 集成测试全部通过，含 `bash -n` 语法校验与 Open PR 列表/详情/Review/Merge 解析单测）。
- `pnpm test`: 通过（5 个测试文件，42 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`tsc && vite build` 生产构建成功，退出码 0）。

