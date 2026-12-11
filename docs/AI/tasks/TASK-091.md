# TASK-091: Source Control 新增当前分支拉取、Fetch Origin 与指定分支合并（冲突自动回滚及冲突定位提示）

## 1. 任务背景与目标

用户在 Git Source Control 面板的 `PR` 按钮旁需要一个一键同步并合并指定分支的新能力：
1. 先拉取当前分支远端最新提交（避免其他人更新了当前分支产生遗漏）。
2. 执行 `git fetch origin --prune` 同步远端所有分支最新引用。
3. 将用户指定的目标分支最新代码合并 (`git merge --no-edit`) 到当前分支。
4. 若拉取或合并阶段发生代码冲突，必须在回滚前先采集冲突文件清单、冲突状态码与精确行号/冲突片段，随后立即自动执行回滚（`git merge --abort` / `git rebase --abort`）并校验工作区已恢复干净，在 UI 清晰提示哪里有冲突以便后续自主解决。

---

## 2. 核心实现

1. **后端命令 `git_sync_merge_branch` (`src-tauri/src/commands/git.rs`, `src-tauri/src/lib.rs`)**:
   - 新增 `GitMergeConflictFile` 与 `GitSyncMergeResult` 数据结构，注册 `git_sync_merge_branch` Tauri 命令。
   - 使用 `build_git_remote_proxy_prefix` 注入服务端代理变量，`shell_quote_path` / `validate_git_ref` 防注入，动态 UUID `sec_marker` 防止文本内容劫持输出分段。
   - 前置安全校验：检测有效 Git 工作树、非 detached HEAD、不存在未完成的 `MERGE_HEAD`/`rebase-merge`/`rebase-apply`/`CHERRY_PICK_HEAD` 与既有 unmerged 冲突。
   - 按序执行 Step 1（`git pull --no-edit`，若无 upstream 则在 `fetch origin` 后检测并同步 `origin/<current_branch>`，纯本地分支则跳过并记录原因）-> Step 2（`git fetch origin --prune`）-> Step 3（解析目标分支引用并执行 `git merge --no-edit`）。
   - 冲突采集与自动回滚（`emit_conflict_and_rollback`）：在回滚前采集 `git status --porcelain=v1` 冲突代码（`UU`/`AA`/`DD`/`AU`/`UA`/`DU`/`UD`）、`git diff --name-only --diff-filter=U` 与 `grep -n -C 2 -E '^(<<<<<<<|=======|>>>>>>>)'` 冲突行号片段（含 `git diff --no-color` 兜底），随后执行 `git merge --abort` / `git rebase --abort` 并确认 `MERGE_HEAD` 与 unmerged 列表已彻底清空，输出 `rolled_back: true`。
2. **前端 Bridge 与状态管理 (`src/utils/tauriBridge.ts`, `src/stores/gitStore.ts`)**:
   - 新增 `gitSyncMergeBranch` 封装与 Web 预览 mock，在 `gitStore` 抽离共用分支记忆辅助函数（同时服务 `remora_pr_target_base_v1` 与 `remora_merge_target_branch_v1`），新增 `isSyncMerging`、`lastSyncMergeResult`、`syncMergeError`、`syncMergeBranch` 与 `clearSyncMergeResult`，完成后自动刷新 `fetchStatus` 与编辑器 clean tabs。
3. **前端交互 UI (`src/components/Sidebar/Git/SyncMergeModal.tsx`, `src/components/Sidebar/Git/GitPanel.tsx`)**:
   - 在 `GitPanel.tsx` 顶部 `PR` 按钮旁新增 `Merge` 按钮，支持窄侧边栏自动换行不溢出；当存在冲突回滚结果时展示可关闭的摘要提示条并支持一键重新打开详情弹窗。
   - 新增 `SyncMergeModal.tsx`，支持搜索或输入目标分支（优先列出 `origin/*` 远程分支并提供本地分支误选提示）、三步执行流程预览、执行状态锁、合并成功/已是最新结果展示，以及冲突回滚后的逐文件冲突类型徽标、精确行号代码片段展示、复制完整冲突报告与点击冲突文件直接在编辑器打开。

---

## 3. 修改与创建文件

- **创建文件**:
  - `src/components/Sidebar/Git/SyncMergeModal.tsx`
  - `docs/AI/tasks/TASK-091.md`
- **修改文件**:
  - `src-tauri/src/commands/git.rs`
  - `src-tauri/src/lib.rs`
  - `src/utils/tauriBridge.ts`
  - `src/stores/gitStore.ts`
  - `src/components/Sidebar/Git/GitPanel.tsx`
  - `src/stores/__tests__/stores.test.ts`
  - `docs/AI/TASK_INDEX.md`
  - `docs/AI/SESSION_STATE.md`

---

## 4. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（87 个单元测试 + 1 个 E2E 集成测试全部通过，含 `bash -n` 脚本语法与冲突回滚输出解析单测）。
- `pnpm test`: 通过（5 个测试文件，38 个测试用例全部通过）。
- `pnpm exec tsc --noEmit`: 通过（退出码 0）。
- `pnpm build`: 通过（`tsc && vite build` 生产构建成功，退出码 0）。
