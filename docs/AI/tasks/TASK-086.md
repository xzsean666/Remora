# TASK-086: Git 分支 PR 工作流、AI PR 内容生成、已合入 Commit 检测及 SSH 通道断连自愈修复

## 1. 任务背景与目标

1. **Git PR 全流程能力升级**：
   - 支持在 Source Control 面板一键发起当前分支到指定目标分支的 Pull Request（默认识别仓库默认分支，支持搜索切换目标分支，支持已有 Open PR 检测与更新、Draft PR、未推送自动 Push 并创建）。
   - 支持点击 AI 一键生成结构化 PR 标题与 Markdown 描述正文（基于 `origin/<base>...HEAD` 净 Diff、Commit 历史与 `.github/pull_request_template.md` 模板，支持中/英切换与 Markdown 编辑/实时预览）。
   - 支持精确检测当前分支上已经 PR / 合入目标分支的提交，兼顾 Merge Commit、Rebase and Merge（`git cherry -v` 补丁哈希匹配）与 Squash and Merge（`gh pr list --state all --json ...commits` 关联已合并 PR 编号与链接）。
2. **SSH 通道打开失败与刷新无法恢复修复 (`tmp/image.png`)**：
   - 根治 `SSH connection error: Failed to open SSH channel: Failed to open channel` 报错持续出现且点击 Source Control 刷新无效的问题。
   - 通过每服务器 `exec` 并发信号量限流防止 `MaxSessions` 瞬时打满、`open_channel` 瞬态 `ChannelOpenFailure` 重试、失效句柄强制清理 (`invalidate_handle_if_same`) 以及 Git/PR 命令连接错误自动强制重连重试，确保异常可自愈。

---

## 2. 计划修改与新增范围

- **文档**: `docs/AI/TASK_INDEX.md`, `docs/AI/SESSION_STATE.md`, `docs/AI/tasks/TASK-086.md`
- **Rust 后端**:
  - `src-tauri/src/core/shell.rs`, `src-tauri/src/core/mod.rs`, `src-tauri/src/terminal/session.rs`
  - `src-tauri/src/connection/manager.rs`
  - `src-tauri/src/commands/git.rs`, `src-tauri/src/commands/git_pr.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- **前端**:
  - `src/services/aiCommitService.ts`, `src/services/aiPrService.ts`, `src/services/__tests__/aiPrService.test.ts`
  - `src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/CreatePrModal.tsx`, `src/components/Sidebar/Git/GitPanel.tsx`

---

## 3. 验收标准

1. 点击 Source Control 面板的「发起 PR」按钮可打开清晰的 `CreatePrModal`，自动探测默认目标分支与当前分支状态，无代码紊乱或状态串扰。
2. 能准确区分支线上「待 PR 提交」与「已合入提交」（支持 `git cherry -` 补丁检测与 `gh` 已合并 PR 提交关联），并在已有 Open PR 时支持直接查看或更新内容。
3. 点击「AI 生成 PR 内容」可稳定产出结构化 Title 与 Markdown Body，支持编辑/预览、中英文切换及已有 PR 模板适配。
4. 遇到 `Failed to open SSH channel` 通道失败时能够自动退避重试并在句柄失效时自动重连恢复；点击刷新按钮可正常恢复状态。
5. `cargo test`、`pnpm test`、`pnpm exec tsc --noEmit` 与 `pnpm build` 全部通过。
