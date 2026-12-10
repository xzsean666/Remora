# 当前会话状态 (SESSION_STATE.md)

本文档用于跨 Session 恢复工程上下文与进度。每次会话结束前必须更新此文件。

---

## 1. 当前目标与任务
- **当前 Goal**: 在 Source Control 面板 PR 按钮旁新增 GitHub Actions 手动触发 (`workflow_dispatch`) 弹窗与通用动态参数表单
- **当前 Task**: **TASK-089 — Source Control 集成 GitHub Actions 手动触发 (workflow_dispatch) 弹窗与通用动态参数表单** [DONE]
- **当前状态**: DONE（`cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过）

---

## 2. 本次会话完成内容

1. **Rust 后端 GitHub Actions 探测与安全触发命令 (`src-tauri/src/commands/git_actions.rs`, `commands/mod.rs`, `lib.rs`)**:
   - 新增 `gh_get_workflows_overview`：单次 SSH 复合脚本（`r##"..."##` + 随机段标记 + `build_remote_proxy_prefix`）获取当前/可用分支、未提交与未推送状态、`gh workflow list --all --json`、`gh run list --limit 15 --json`，以及目标分支 `--ref` 下的 `.github/workflows/*.yml|*.yaml`（按工作区 -> `refs/heads/<ref>` -> `refs/remotes/origin/<ref>` 优先级 Base64 读取），并增加 `gh auth status` 兜底识别活跃账号。
   - 新增 `gh_trigger_workflow`：校验分支引用与输入 JSON，支持可选自动 Push，并通过 Base64 解码经 stdin 管道传入 `gh workflow run ... --ref ... --json`（无参数时直接触发），严格要求 `===REMORA_WF_DISPATCH_OK===` 确认标记且禁止假成功，并在触发后拉取最新 Run 记录。
   - 新增 `gh_list_workflow_runs`：轻量刷新工作流运行状态与结论。
   - 补充 Rust 单元测试（含全组合 `bash -n` 语法校验、Base64 YAML 解析与 local-only 工作流、错误/缺标记拦截及参数归一化）。
2. **前端通用 Workflow YAML 解析器 (`src/utils/workflowParser.ts`, `src/utils/__tests__/workflowParser.test.ts`, `package.json`)**:
   - 引入 `js-yaml` 与 `@types/js-yaml`，实现 `parseWorkflowDispatch`、`createInitialInputValues` 与 `buildWorkflowDispatchPayload`，兼容 `'on'` / `on` / `true`、字符串/数组/对象触发格式及 `string` / `choice` / `boolean` / `number` / `environment` 输入类型与必填校验。
   - 新增 Vitest 单元测试并直接解析校验仓库真实的 `.github/workflows/release.yml`。
3. **Source Control UI 与 Store 集成 (`src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`, `src/components/Sidebar/Git/ActionsModal.tsx`, `src/components/Sidebar/Git/GitPanel.tsx`)**:
   - 在 `GitPanel.tsx` 的 `PR` 按钮旁新增 `Actions` 按钮；新建 `ActionsModal.tsx`，支持分支 `--ref` 切换与按分支重解析 YAML、弹窗内 `gh` 账号切换、未提交/未推送提示与自动 Push 勾选、Workflow 列表（区分手动/仅自动/分支缺失/未注册）、动态参数表单与重置、最近运行状态列表（`queued`/`in_progress`/`success`/`failure`/`cancelled`）及浏览器跳转查看详情。

---

## 3. 修改与创建的文件
- **创建文件**:
  - `docs/AI/tasks/TASK-089.md`
  - `src-tauri/src/commands/git_actions.rs`
  - `src/utils/workflowParser.ts`
  - `src/utils/__tests__/workflowParser.test.ts`
  - `src/components/Sidebar/Git/ActionsModal.tsx`
- **修改文件**:
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`
  - `package.json`
  - `pnpm-lock.yaml`
  - `src-tauri/src/commands/mod.rs`
  - `src-tauri/src/lib.rs`
  - `src/utils/tauriBridge.ts`
  - `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/GitPanel.tsx`

---

## 4. 已运行的验证命令及结果
- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（82 个单元测试 + 1 个 E2E 集成测试全部通过）。
- `pnpm test`: 通过（5 个测试文件，36 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`tsc && vite build` 生产构建成功，退出码 0）。
