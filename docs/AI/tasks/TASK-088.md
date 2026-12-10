# TASK-088: 修复新窗口侧边栏默认视图及 PR 创建引号截断与假成功缺陷

## 1. 任务背景与目标

1. **新窗口初始左侧边栏默认打开 Explorer**：
   - 打开新窗口（`isAuxiliaryWindowAsync() === true`）时，不再继承主窗口上次保存的 `active_sidebar_tab`（如 `git`），而是始终初始展示 `explorer`（文件浏览器）且侧边栏处于展开状态、终端默认收起，同时不覆盖主窗口的全局布局持久化配置。
2. **根治创建 PR / Draft PR 不生效且误报 `已创建 PR #0` 的严重缺陷**：
   - 排查 `/ssd0/ems/soneium-portal/soneium-portal` 与 `src-tauri/src/commands/git_pr.rs` 发现：本地 `gh` 账号（`0xcube-666`）、仓库权限与 `dev -> main` 差异均正常；真正根因在于 `gh_create_or_update_pr` 拼装远端 Bash 脚本时，Rust 原始字符串 `r#"echo "===REMORA_PUSHED=1==="#` 与 `r#"echo "===REMORA_PUSHED=0==="#` 中的 `"#` 提前结束了原始字符串字面量，导致 `echo "..."` 缺少闭合双引号，Bash 在执行 `gh pr create` 前即因未闭合引号语法错误中止退出，且未输出 `===REMORA_PR_ERR===`。后端又在缺少确认标记/PR 编号时回退构造了 `pr.number = 0`，从而在前端呈现假成功 `已创建 PR #0`。
   - 修复为使用 `r##"..."##` 保留完整的双引号，抽离可测的脚本构建函数与响应解析函数，在缺少输出标记或未能解析有效 PR 编号/URL 时显式返回错误而非假成功 `PR #0`。

---

## 2. 计划修改范围

- **文档**: `docs/AI/TASK_INDEX.md`, `docs/AI/SESSION_STATE.md`, `docs/AI/tasks/TASK-088.md`
- **Rust 后端**:
  - `src-tauri/src/commands/git_pr.rs`
- **前端**:
  - `src/stores/layoutStore.ts`
  - `src/App.tsx`
  - `src/stores/__tests__/stores.test.ts`

---

## 3. 验收标准

1. 打开新窗口时，即使主窗口持久化配置中记录了 `active_sidebar_tab: "git"`，新窗口左侧边栏仍初始显示 `explorer`（展开），终端初始收起，且不会覆写主窗口配置。
2. `gh_create_or_update_pr` 对 `auto_push = true/false` 与 `draft = true/false` 生成的 Bash 脚本均可通过 `bash -n` 语法校验，`echo "===REMORA_PUSHED=...==="` 引号完整闭合。
3. 当远端命令异常中止或未返回有效 PR 编号/链接时，后端显式返回错误而非返回 `PR #0` 假成功。
4. `cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过。
