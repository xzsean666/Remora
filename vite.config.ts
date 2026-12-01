import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";

const pkgJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "./package.json"), "utf-8")
);

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  // Only inject .env AI API key during local `vite dev` (`command === "serve"`).
  // Production bundles MUST NEVER bake API keys into static frontend assets.
  const hasExplicitAiKey = Boolean(
    env.AI_API_KEY ||
      env.VITE_AI_API_KEY ||
      process.env.AI_API_KEY ||
      process.env.VITE_AI_API_KEY
  );
  const hasNvidiaKey = Boolean(
    env.NVIDIA_API_KEY ||
      env.VITE_NVIDIA_API_KEY ||
      process.env.NVIDIA_API_KEY ||
      process.env.VITE_NVIDIA_API_KEY
  );
  const hasOpenRouterKey = Boolean(
    env.OPEN_ROUTER_API_KEY || process.env.OPEN_ROUTER_API_KEY
  );

  const devAiApiKey =
    command === "serve"
      ? env.AI_API_KEY ||
        env.VITE_AI_API_KEY ||
        process.env.AI_API_KEY ||
        process.env.VITE_AI_API_KEY ||
        env.NVIDIA_API_KEY ||
        env.VITE_NVIDIA_API_KEY ||
        process.env.NVIDIA_API_KEY ||
        process.env.VITE_NVIDIA_API_KEY ||
        env.OPEN_ROUTER_API_KEY ||
        process.env.OPEN_ROUTER_API_KEY ||
        ""
      : "";

  const isUsingNvidiaOnly = !hasExplicitAiKey && hasNvidiaKey;
  const isUsingOpenRouterOnly = !hasExplicitAiKey && !hasNvidiaKey && hasOpenRouterKey;

  const defaultBaseUrl = isUsingNvidiaOnly
    ? "https://integrate.api.nvidia.com/v1"
    : isUsingOpenRouterOnly
      ? "https://openrouter.ai/api/v1"
      : "http://127.0.0.1/v1";

  const defaultModel = isUsingNvidiaOnly
    ? "nvidia/nemotron-3.5-lightning-30b-a3b"
    : isUsingOpenRouterOnly
      ? "nvidia/nemotron-3.5-lightning:free"
      : "qwen3.5:2b-optimized";

  const aiBaseUrl =
    env.AI_BASE_URL ||
    env.VITE_AI_BASE_URL ||
    process.env.AI_BASE_URL ||
    process.env.VITE_AI_BASE_URL ||
    env.NVIDIA_BASE_URL ||
    process.env.NVIDIA_BASE_URL ||
    env.OPENROUTER_BASE_URL ||
    process.env.OPENROUTER_BASE_URL ||
    defaultBaseUrl;

  const aiModel =
    env.AI_MODEL ||
    env.VITE_AI_MODEL ||
    process.env.AI_MODEL ||
    process.env.VITE_AI_MODEL ||
    defaultModel;

  return {
    plugins: [react()],
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkgJson.version || "0.1.36"),
      "import.meta.env.VITE_AI_API_KEY": JSON.stringify(devAiApiKey),
      "import.meta.env.VITE_AI_BASE_URL": JSON.stringify(aiBaseUrl),
      "import.meta.env.VITE_AI_MODEL": JSON.stringify(aiModel),
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return;
            if (id.includes("@codemirror") && !id.includes("@codemirror/language-data") && !id.includes("@codemirror/lang-")) {
              return "vendor-codemirror-core";
            }
            if (id.includes("@xterm")) return "vendor-xterm";
            if (id.includes("lucide-react")) return "vendor-lucide";
            if (id.includes("highlight.js")) return "vendor-hljs";
            if (id.includes("pdfjs-dist")) return "vendor-pdfjs";
            if (id.includes("hyparquet")) return "vendor-parquet";
            if (id.includes("react") || id.includes("zustand")) return "vendor-react";
          },
        },
      },
    },
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});
