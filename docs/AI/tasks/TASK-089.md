# TASK-089: Source Control 集成 GitHub Actions 手动触发 (workflow_dispatch) 弹窗与通用动态参数表单

## 1. 任务背景与目标

用户在 Source Control 面板中希望紧邻 `PR` 按钮新增一个 `Actions` 按钮，点击后弹出 GitHub Actions 管理弹窗，支持：
1. 查看当前 GitHub 仓库的 Workflows 与最近运行记录；
2. 基于目标分支（`--ref`，默认当前分支）的 `.github/workflows/*.yml|*.yaml` 本地/分支文件自动识别是否支持 `workflow_dispatch`，并通用解析所有 `inputs`（`string` / `choice` / `boolean` / `number` / `environment`、`default`、`required`、`description`）；
3. 支持在弹窗内切换目标分支与 `gh` 账号，提示本地未提交/未推送改动并支持勾选自动 Push 后触发；
4. 安全调用 `gh workflow run`（Base64 + `--json` stdin 传参，严格校验输出标记防假成功），触发后刷新运行列表并提供外部跳转链接。

---

## 2. 计划修改范围

- **文档**: `docs/AI/TASK_INDEX.md`, `docs/AI/SESSION_STATE.md`, `docs/AI/tasks/TASK-089.md`
- **依赖**: `package.json`, `pnpm-lock.yaml` (`js-yaml`, `@types/js-yaml`)
- **Rust 后端**:
  - 新增 `src-tauri/src/commands/git_actions.rs`
  - 修改 `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- **前端**:
  - 新增 `src/utils/workflowParser.ts`
  - 新增 `src/utils/__tests__/workflowParser.test.ts`
  - 新增 `src/components/Sidebar/Git/ActionsModal.tsx`
  - 修改 `src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`, `src/components/Sidebar/Git/GitPanel.tsx`

---

## 3. 验收标准

1. Source Control 面板 `PR` 按钮旁新增 `Actions` 按钮，点击弹出 `ActionsModal`。
2. 支持列表展示与识别 `workflow_dispatch`，兼容任意项目不同分支的 workflow YAML 定义。
3. 支持 `string` / `choice` / `boolean` / `number` / `environment` 动态输入表单与必填校验，也支持无参数的 `workflow_dispatch` 一键触发。
4. Rust 生成的所有远端 Bash 脚本均通过 `bash -n` 语法检查，失败必报明确错误，不出现假成功。
5. `cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过。
