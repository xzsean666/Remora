# TASK-080: 修复终端粘贴后输入中文导致重复粘贴前序数据的缺陷 (Fix Terminal Duplicate Paste Emission on Chinese IME Input After Paste)

## Objective
修复 Remora 集成终端在用户粘贴数据后，随后键入中文时先前粘贴的数据被二次重复粘贴的缺陷。彻底根除因上游 xterm.js 遗漏 `e.preventDefault()` 导致 hidden helper textarea 积存剪贴板残留，进而在后续 IME 合成生命周期中错误差量计算并重放粘贴数据的系统性问题。

## Scope
- 修改 `src/components/Terminal/XtermView.tsx`：
  - 在 `textarea` 和 `term.element` 捕获阶段拦截 `paste` 事件：
    - 记录 `lastPastedData` 与 `lastPastedTime`；
    - 执行 `e.preventDefault()` 杜绝浏览器在 hidden textarea 中堆积文本残留；
    - 立即并延迟在下个事件循环微任务清空 `textarea.value = ""`；
  - 在 `handleCompositionStart` 捕获阶段前置清空 `textarea.value = ""`，确保 xterm 计算合成起始索引为 0；
  - 在 `term.onData` 中增加针对 IME 合成窗口期间重发 `lastPastedData` 的深度防护拦截；
  - 完善事件监听器的卸载清理逻辑。
- 文档更新：
  - 更新 `docs/AI/TASK_INDEX.md`
  - 更新 `docs/AI/SESSION_STATE.md`

## Allowed Files
- `src/components/Terminal/XtermView.tsx`
- `docs/AI/tasks/TASK-080.md`
- `docs/AI/TASK_INDEX.md`
- `docs/AI/SESSION_STATE.md`

## Dependencies
- 前置依赖: TASK-009, TASK-020, TASK-055

## Acceptance Criteria
1. 终端正常支持通过快捷键或右键粘贴剪贴板内容，单次粘贴精准发送 1 遍。
2. 粘贴任何内容（命令行、URL、中文、多行文本）后立即输入中文，先前粘贴的内容绝不再被二次触发重复粘贴。
3. 中文输入法（拼音、候选字确认、连打）输入流畅且上屏文本准确。
4. 英文打字、连击、按键长按、快捷键零副作用。
5. 前端编译 `pnpm run build` 与后端单测 `cargo test` 100% 全量通过。

## Status
DONE

## Verification Results
- `pnpm tsc --noEmit`: 成功通过，0 错误 0 告警。
- `pnpm run build`: 静态检查与 Vite 生产构建打包成功（4824 modules transformed, built in 34.84s）。
- `cargo test --manifest-path src-tauri/Cargo.toml`: 成功通过，44 项单元测试 + 1 项 E2E 测试 100% 绿灯全量通过。
- 自动化仿真测试 (`test_terminal_paste_ime.mjs`):
  - 验证 Paste 事件被捕获并成功调用 `e.preventDefault()`，hidden textarea 维持空字符串状态 (`""`)；
  - 验证在粘贴 URL、命令或文本后紧随触发 IME 合成 (`compositionstart`)，xterm 误重放的粘贴内容被精准识别并成功拦截丢弃；
  - 验证中文输入法上屏文本正常发送写入 PTY 终端通道；
  - 验证英文打字、连击、回车执行完全不受拦截，直通运行无延迟。
