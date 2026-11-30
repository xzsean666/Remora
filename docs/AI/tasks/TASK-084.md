# TASK-084: 升级 AI Commit 引擎支持 NVIDIA AI API (NIM) 与 Nemotron 3.5 模型预设并消除 WebView CORS 阻塞

## 1. 任务背景与目标

Remora 原先的 AI Commit Message 生成链路仅重点适配了自建 OpenAI 兼容服务（`http://127.0.0.1/v1`）与 OpenRouter（`https://openrouter.ai/api/v1`），存在以下不足：
1. **缺少 NVIDIA AI API (NIM) 一等公民支持与示例配置**：`.env.example`、`vite.config.ts` 与前端 `AiConfigModal.tsx` 未内置 NVIDIA NIM (`https://integrate.api.nvidia.com/v1`) 与 `NVIDIA_API_KEY` 配置模板及快捷预设；
2. **WebView CORS 跨域阻塞风险**：实测 `https://integrate.api.nvidia.com/v1/chat/completions` 不返回 `Access-Control-Allow-Origin` 响应头，前端 WebView 直接 `fetch()` 会被浏览器 CORS 策略拦截；
3. **推理字段与模型参数兼容性不足**：NVIDIA NIM / vLLM 常使用 `reasoning_content` 返回推理过程，且部分紧凑型或非推理模型在收到 `reasoning_effort` 等额外字段时可能返回 400/422 错误。

本任务目标：
- 为 NVIDIA AI API (NIM) 提供开箱即用支持，选型并推荐 `nvidia/nemotron-3.5-lightning-30b-a3b`（MoE 30B 总参数 / 3B 激活参数，兼顾极速响应与高质量代码 Diff 理解），同时将超轻量级的 `nvidia/nemotron-3.5-bolt-e4b` 作为备选预设与示例写入配置模板与弹窗；
- 通过 Rust 后端代理 AI HTTP 请求彻底规避 WebView CORS 拦截；
- 完整保留 OpenRouter 与自建 OpenAI 兼容模型的原有行为与生产零密钥打包安全策略。

---

## 2. 核心实现

1. **Rust 原生 HTTP 代理命令 (`src-tauri/Cargo.toml` & `src-tauri/src/lib.rs`)**:
   - 复用 `Cargo.lock` 已有的 `reqwest = "0.13"`（`rustls-no-provider`, `system-proxy`）与 `rustls = "0.23"`（`ring`），不引入额外未锁定依赖；
   - 新增 `validate_ai_endpoint` 与异步 Tauri 命令 `ai_chat_completion`，校验 `http://`/`https://` 端点并注入 `Authorization: Bearer <key>` 与扩展请求头转发至目标 AI 接口，从根本上解决 NVIDIA NIM 无 CORS 头导致 WebView `fetch` 失败的问题，同时支持系统代理与桌面/Android 全平台运行。

2. **多 Provider 自适应与容错重试引擎 (`src/services/aiCommitService.ts`)**:
   - 新增 `normalizeAiBaseUrl`（自动剥离多余尾斜杠或误填的 `/chat/completions`，自动为 `https://integrate.api.nvidia.com` 补全 `/v1`、为 `https://openrouter.ai` 补全 `/api/v1`）；
   - 新增 `detectAiProvider` 与 `getAiProviderLabel`，精确区分 `nvidia` (`api.nvidia.com`)、`openrouter` (`openrouter.ai`) 与 `openai-compatible`；
   - 在 Tauri 运行时优先走 `safeInvoke("ai_chat_completion", ...)`，在浏览器 dev 预览回退 `fetch`（并在 `src/utils/tauriBridge.ts` 补充对应 mock 分支）；
   - 若服务端对 `reasoning` / `reasoning_effort` 推理抑制字段返回 HTTP 400/422，自动以标准 OpenAI 请求体重试一次；
   - 统一提取 `message.content`、`message.reasoning_content` 与 `message.reasoning`（含 SSE `delta` 流），并清洗 `<think>...</think>`、残留标签、Markdown 围栏与 `git commit -m` 前缀。

3. **环境变量与构建配置 (`vite.config.ts`, `.env.example`, `.env`)**:
   - `vite.config.ts` 新增 `NVIDIA_API_KEY` / `VITE_NVIDIA_API_KEY` 与 `NVIDIA_BASE_URL` 识别；当仅配置 `NVIDIA_API_KEY` 时自动默认 `https://integrate.api.nvidia.com/v1` 与 `nvidia/nemotron-3.5-lightning-30b-a3b`；生产打包阶段仍严格禁止写入任何密钥；
   - `.env.example` 与本地 `.env` 补充清晰的 NVIDIA NIM 配置示例（含推荐模型 `nvidia/nemotron-3.5-lightning-30b-a3b` 与轻量备选 `nvidia/nemotron-3.5-bolt-e4b`）。

4. **AI 配置弹窗可视化升级 (`src/components/Sidebar/Git/AiConfigModal.tsx`)**:
   - 更新 API Key / Base URL / Model 提示与占位符，新增实时 Provider 识别徽标（`NVIDIA NIM` / `OpenRouter` / `自建 / OpenAI 兼容`）；
   - 新增 `nemotron-3.5-lightning-30b-a3b (NVIDIA 推荐)` 与 `nemotron-3.5-bolt-e4b (NVIDIA 轻量)` 一键预设按钮，并修复切换预设时跨服务商 Base URL 的切换逻辑。

---

## 3. 验证结果

- `cargo test --manifest-path src-tauri/Cargo.toml`: 通过（57 项单元测试 + 1 项 E2E 集成测试全通，包含新增 `test_validate_ai_endpoint`）。
- `pnpm tsc --noEmit && pnpm build`: 通过（TypeScript 0 报错，Vite 生产构建成功）。
- `dist/` 密钥泄露扫描: 通过（`checked_env_keys=['AI_API_KEY'] leaked=False`）。
