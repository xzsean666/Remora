# TASK-075: TMUX 默认会话名智能生成与终端快捷命令回车执行修复 (Smart TMUX Default Session Name & Terminal Quick Snippet Execution Fix)

## 1. 任务背景与目标

1. **TMUX 默认新建会话名智能预填**:
   - 痛点：用户点击 TMUX 呼出管理器时，新建会话输入框默认为空，用户需要每次手动输入会话名。
   - 目标：自动感知当前活动终端工作路径或工作区根目录名（如 `/ssd0/git/Remora` -> `Remora`），并在末尾拼接下划线与 3 位随机字符（如 `Remora_a3f`），自动预填至输入框；且在输入框内部配备随机重新生成按钮与空值智能兜底。

2. **终端快捷命令回车执行修复**:
   - 痛点：用户使用快捷输入（Quick Snippet，如 `/new`）并开启“自动执行”时，终端仅输入了一次换行（Line Feed）而并未真正执行命令。
   - 原因剖析：在交互式 CLI（如 `agy`、`claude`、`python` 等）或启用多行缓冲区的 shell（如 `zsh`、带 bracketed paste 的 `bash`）中，`\n`（ASCII 10，LF / Ctrl+J）被视为多行文本的“换行输入”而非提交执行；只有键盘回车对应的控制符 `\r`（ASCII 13，CR / Ctrl+M）才能触发终端的 `accept-line` 执行。
   - 目标：在 `quickSnippetStore.ts` 中规范化所有换行符为 `\r`，确保自动执行时百分之百模拟回车提交，彻底杜绝“换行不执行”的缺陷。

---

## 2. 方案设计与实现

### 2.1 TMUX 智能命名算法 (`src/components/Terminal/TmuxManagerModal.tsx`)
1. **路径解析与命名过滤**:
   - 实现 `getDefaultTmuxSessionName(dirPath: string): string` 辅助函数；
   - 剔除路径尾随斜杠，截取最后一个路径片段；
   - 若路径为根或空，回退为 `Remora`；
   - 过滤非安全字符为 `_`，拼接 `_${Math.random().toString(36).substring(2, 5)}`。
2. **状态初始化与输入框交互**:
   - 使用 `wasOpenRef` 保证在弹窗每次从关闭切换至打开时，精准初始化 `newSessionName`；
   - 在输入框右侧嵌入极简微型 `RefreshCw` 刷新按钮，允许用户随时一键重新滚动随机后缀；
   - 在创建会话与创建后均联动更新默认会话名。

### 2.2 终端快捷命令回车归一化 (`src/stores/quickSnippetStore.ts`)
1. **自动执行回车替换**:
   - 在 `sendToTerminal` 中，当 `autoExecute` 为 `true` 时：
     `const textToSend = command.replace(/\r\n|\n/g, "\r").replace(/\r*$/, "\r");`
   - 将内部与尾部的全部换行统一转为 `\r`，保证每条指令均直接触发执行；
2. **纯填入模式保护**:
   - 当 `autoExecute` 为 `false` 时：
     `const textToSend = command.replace(/[\r\n]+$/, "");`
   - 剥除所有尾随换行，确保仅将内容填入终端提示符之后，方便用户修改参数而绝不误触发执行。
3. **全局辅助指令同步更新**:
   - 将 `FileTreeNode.tsx`、`ProjectExplorer.tsx` 与 `TmuxManagerModal.tsx` 中向终端发送的 `cd` 与安装脚本尾部换行从 `\n` 升级为 `\r`。

---

## 3. 验收标准与验证结果

1. [x] 打开 TMUX 会话管理器时，新建会话名默认显示为 `Remora_xxx`（基于当前目录提取并带随机后缀）。
2. [x] 输入框内提供重新生成按钮，点击可随时换取新的随机后缀；留空提交时亦自动应用该命名规则。
3. [x] 在终端或交互式 CLI（如 `agy`）中通过快捷输入发送 `/new`，直接触发命令执行，不再发生仅换行不执行的问题。
4. [x] 前端 `pnpm run build` 成功完成 `tsc` 静态类型检查与 Vite 生产构建。
