import { invoke as tauriInvoke, isTauri as checkIsTauri } from "@tauri-apps/api/core";
import type { ServerConfig } from "../components/Sidebar/ServerManager/ServerManager";

export interface QuickSnippet {
  id: string;
  title: string;
  command: string;
  group_name: string;
  auto_execute: boolean;
  description?: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface SshKey {
  id: string;
  name: string;
  private_key: string;
  passphrase?: string | null;
  has_passphrase?: boolean | null;
  public_key?: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * Checks if the current frontend is running inside the Tauri native desktop window.
 */
export const isRunningInTauri = (): boolean => {
  try {
    return checkIsTauri();
  } catch {
    return false;
  }
};

// Polyfill minimal Tauri internals in standard dev browser preview mode ONLY.
// Stripped from production bundles via `import.meta.env.DEV`.
if (import.meta.env.DEV && typeof window !== "undefined" && !(window as any).__TAURI_INTERNALS__) {
  let callbackId = 1;
  const callbackMap = new Map<number, (res: any) => void>();
  (window as any).__TAURI_INTERNALS__ = {
    callbacks: callbackMap,
    transformCallback: (callback?: (res: any) => void, once?: boolean) => {
      const id = callbackId++;
      if (callback) {
        callbackMap.set(id, (res) => {
          if (once) callbackMap.delete(id);
          callback(res);
        });
      }
      return id;
    },
    unregisterCallback: (id: number) => {
      callbackMap.delete(id);
    },
    invoke: (cmd: string, args?: any) => safeInvoke(cmd, args),
  };
}

const STORAGE_KEY_SERVERS = "remora_mock_servers";
const STORAGE_KEY_SNIPPETS = "remora_mock_quick_snippets";
const STORAGE_KEY_SSH_KEYS = "remora_mock_ssh_keys";

function getMockSshKeys(): SshKey[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SSH_KEYS);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn("Failed to read mock ssh keys from localStorage:", e);
  }
  return [];
}

function saveMockSshKeys(keys: SshKey[]) {
  try {
    localStorage.setItem(STORAGE_KEY_SSH_KEYS, JSON.stringify(keys));
  } catch (e) {
    console.warn("Failed to write mock ssh keys to localStorage:", e);
  }
}

const DEFAULT_MOCK_SNIPPETS: QuickSnippet[] = [
  { id: "default-ses-1", title: "Tmux 保活/挂载", command: "tmux new -A -s remora", group_name: "Session", auto_execute: true, description: "创建或挂载 remora 会话，断网断线命令后台持续运行", sort_order: 1, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-ses-2", title: "Tmux 脱离 (Detach)", command: "tmux detach", group_name: "Session", auto_execute: true, description: "安全脱离当前会话返回普通终端，后台任务继续", sort_order: 2, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-ses-3", title: "Tmux 会话列表", command: "tmux ls", group_name: "Session", auto_execute: true, description: "查看当前服务器上所有持久运行的会话", sort_order: 3, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-sys-1", title: "System Info", command: "uname -a", group_name: "System", auto_execute: true, description: "Print detailed kernel and OS information", sort_order: 1, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-sys-2", title: "Disk Usage", command: "df -h", group_name: "System", auto_execute: true, description: "Show disk space usage in human-readable units", sort_order: 2, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-sys-3", title: "Memory Usage", command: "free -h", group_name: "System", auto_execute: true, description: "Display free and used RAM/Swap", sort_order: 3, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-sys-4", title: "Top Processes", command: "top", group_name: "System", auto_execute: true, description: "Monitor active processes and resource load", sort_order: 4, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-dock-1", title: "Docker PS", command: "docker ps -a", group_name: "Docker", auto_execute: true, description: "List all running and exited containers", sort_order: 1, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-dock-2", title: "Docker Images", command: "docker images", group_name: "Docker", auto_execute: true, description: "List all local container images", sort_order: 2, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-dock-3", title: "Docker Stats", command: "docker stats --no-stream", group_name: "Docker", auto_execute: true, description: "Snapshot of container resource consumption", sort_order: 3, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-dock-4", title: "Compose Status", command: "docker compose ps", group_name: "Docker", auto_execute: true, description: "List containers in current compose stack", sort_order: 4, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-net-1", title: "Listening Ports", command: "ss -tulnp", group_name: "Network", auto_execute: true, description: "Show listening TCP/UDP ports", sort_order: 1, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-net-2", title: "Public IP", command: "curl -s ifconfig.me && echo", group_name: "Network", auto_execute: true, description: "Query public IP address", sort_order: 2, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-git-1", title: "Git Status", command: "git status", group_name: "Git", auto_execute: true, description: "Check workspace dirty state", sort_order: 1, created_at: Date.now(), updated_at: Date.now() },
  { id: "default-git-2", title: "Recent Commits", command: "git log --oneline -n 10", group_name: "Git", auto_execute: true, description: "Display recent 10 commits concisely", sort_order: 2, created_at: Date.now(), updated_at: Date.now() },
];

function getMockSnippets(): QuickSnippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SNIPPETS);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn("Failed to read mock snippets from localStorage:", e);
  }
  return DEFAULT_MOCK_SNIPPETS;
}

function saveMockSnippets(snippets: QuickSnippet[]) {
  try {
    localStorage.setItem(STORAGE_KEY_SNIPPETS, JSON.stringify(snippets));
  } catch (e) {
    console.warn("Failed to save mock snippets to localStorage:", e);
  }
}

function getMockServers(): ServerConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SERVERS);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn("Failed to read mock servers from localStorage:", e);
  }
  return [];
}

function saveMockServers(servers: ServerConfig[]) {
  try {
    localStorage.setItem(STORAGE_KEY_SERVERS, JSON.stringify(servers));
  } catch (e) {
    console.warn("Failed to save mock servers to localStorage:", e);
  }
}

/**
 * Formats any error value (Rust AppError, Error instance, string, or arbitrary object)
 * into a clear, human-readable string without ever displaying "[object Object]".
 */
export function formatErrorMessage(err: unknown): string {
  if (err === null || err === undefined) {
    return "Unknown error";
  }
  if (typeof err === "string") {
    return err.trim();
  }
  if (err instanceof Error) {
    return (err.message || err.toString() || "Unknown error").trim();
  }
  if (typeof err === "object") {
    const obj = err as Record<string, any>;
    // Check common error object properties
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message.trim();
    }
    if (typeof obj.error === "string" && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.details === "string" && obj.details.trim()) {
      return obj.details.trim();
    }

    // Check if it's a Rust Serde enum variant: e.g. { Connection: "connection refused" }
    const keys = Object.keys(obj);
    if (keys.length === 1) {
      const key = keys[0];
      const val = obj[key];
      if (typeof val === "string") {
        return `${key} error: ${val}`.trim();
      }
      if (val && typeof val === "object") {
        return `${key}: ${formatErrorMessage(val)}`.trim();
      }
    }

    // Attempt JSON serialization if non-empty
    try {
      const json = JSON.stringify(err);
      if (json && json !== "{}") {
        return json;
      }
    } catch {}
  }

  try {
    const str = String(err);
    return str === "[object Object]" ? "An unknown error occurred" : str;
  } catch {
    return "An unknown error occurred";
  }
}

/**
 * Safe invoke wrapper that transparently falls back to localStorage/mock
 * when running in standard browser preview mode (http://localhost:1420/).
 * Also wraps rejections with clean human-readable error messages.
 */
export async function safeInvoke<T = any>(cmd: string, args?: Record<string, any>): Promise<T> {
  if (isRunningInTauri()) {
    try {
      return await tauriInvoke<T>(cmd, args);
    } catch (err: any) {
      const msg = formatErrorMessage(err);
      const customErr = new Error(msg);
      (customErr as any).raw = err;
      customErr.toString = () => msg;
      throw customErr;
    }
  }

  if (!import.meta.env.DEV) {
    throw new Error(
      `Command "${cmd}" requires Tauri desktop/mobile runtime.`
    );
  }

  // Running in standard web browser dev mode (e.g. Chrome at http://localhost:1420/)
  console.info(`[Web Preview Mode] Handled mock invoke("${cmd}", ${JSON.stringify(args || {})})`);

  switch (cmd) {
    case "get_servers": {
      return getMockServers() as unknown as T;
    }
    case "save_server": {
      const newServer = args?.server as ServerConfig;
      if (newServer) {
        const servers = getMockServers();
        const existingIdx = servers.findIndex((s) => s.id === newServer.id);
        if (existingIdx !== -1) {
          servers[existingIdx] = newServer;
        } else {
          servers.push(newServer);
        }
        saveMockServers(servers);
      }
      return undefined as unknown as T;
    }
    case "delete_server": {
      const id = args?.id as string;
      if (id) {
        const servers = getMockServers().filter((s) => s.id !== id);
        saveMockServers(servers);
      }
      return undefined as unknown as T;
    }
    case "connect_server": {
      const serverId = args?.serverId as string;
      if (serverId) {
        try {
          const connected: string[] = JSON.parse(localStorage.getItem("remora_mock_connected") || "[]");
          if (!connected.includes(serverId)) {
            connected.push(serverId);
            localStorage.setItem("remora_mock_connected", JSON.stringify(connected));
          }
        } catch {}
      }
      return undefined as unknown as T;
    }
    case "disconnect_server": {
      const serverId = args?.serverId as string;
      if (serverId) {
        try {
          const connected: string[] = JSON.parse(localStorage.getItem("remora_mock_connected") || "[]");
          const next = connected.filter((id: string) => id !== serverId);
          localStorage.setItem("remora_mock_connected", JSON.stringify(next));
        } catch {}
      }
      return undefined as unknown as T;
    }
    case "get_all_connection_states": {
      try {
        const connected: string[] = JSON.parse(localStorage.getItem("remora_mock_connected") || "[]");
        const map: Record<string, any> = {};
        for (const id of connected) {
          map[id] = { status: "connected" };
        }
        return map as unknown as T;
      } catch {
        return {} as unknown as T;
      }
    }
    case "get_recent_projects": {
      try {
        const raw = localStorage.getItem("remora_recent_projects");
        return (raw ? JSON.parse(raw) : []) as unknown as T;
      } catch {
        return [] as unknown as T;
      }
    }
    case "add_recent_project": {
      try {
        const p = args?.project;
        if (p) {
          const raw = localStorage.getItem("remora_recent_projects");
          const list = raw ? JSON.parse(raw) : [];
          const filtered = list.filter((item: any) => item.id !== p.id);
          filtered.unshift(p);
          localStorage.setItem("remora_recent_projects", JSON.stringify(filtered.slice(0, 20)));
        }
      } catch {}
      return undefined as unknown as T;
    }
    case "remove_recent_project": {
      try {
        const id = args?.id;
        const raw = localStorage.getItem("remora_recent_projects");
        if (raw) {
          const list = JSON.parse(raw);
          const filtered = list.filter((item: any) => item.id !== id);
          localStorage.setItem("remora_recent_projects", JSON.stringify(filtered));
        }
      } catch {}
      return undefined as unknown as T;
    }
    case "sftp_read_dir": {
      const p = (args?.path as string) || "/";
      const clean = p === "/" ? "" : p.replace(/\/+$/, "");

      if (clean === "") {
        // System Root /
        return [
          { name: "home", path: "/home", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "root", path: "/root", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "var", path: "/var", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "etc", path: "/etc", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "usr", path: "/usr", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "opt", path: "/opt", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        ] as unknown as T;
      }

      if (clean === "/home") {
        return [
          { name: "ubuntu", path: "/home/ubuntu", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "sean", path: "/home/sean", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        ] as unknown as T;
      }

      if (clean === "/home/ubuntu") {
        return [
          { name: "projects", path: "/home/ubuntu/projects", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "app", path: "/home/ubuntu/app", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "downloads", path: "/home/ubuntu/downloads", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        ] as unknown as T;
      }

      if (clean === "/root") {
        return [
          { name: "my-project", path: "/root/my-project", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "remora-workspace", path: "/root/remora-workspace", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "src", path: "/root/src", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "docs", path: "/root/docs", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "package.json", path: "/root/package.json", is_dir: false, is_symlink: false, size: 1024, mtime: Date.now() },
          { name: "README.md", path: "/root/README.md", is_dir: false, is_symlink: false, size: 512, mtime: Date.now() },
        ] as unknown as T;
      }

      if (clean === "/root/my-project") {
        return [
          { name: "src", path: "/root/my-project/src", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "public", path: "/root/my-project/public", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "config", path: "/root/my-project/config", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "package.json", path: "/root/my-project/package.json", is_dir: false, is_symlink: false, size: 1024, mtime: Date.now() },
          { name: "README.md", path: "/root/my-project/README.md", is_dir: false, is_symlink: false, size: 512, mtime: Date.now() },
        ] as unknown as T;
      }

      if (clean === "/var") {
        return [
          { name: "www", path: "/var/www", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
          { name: "log", path: "/var/log", is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        ] as unknown as T;
      }

      return [
        { name: "src", path: `${clean}/src`, is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        { name: "docs", path: `${clean}/docs`, is_dir: true, is_symlink: false, size: 4096, mtime: Date.now() },
        { name: "package.json", path: `${clean}/package.json`, is_dir: false, is_symlink: false, size: 1024, mtime: Date.now() },
        { name: "README.md", path: `${clean}/README.md`, is_dir: false, is_symlink: false, size: 512, mtime: Date.now() },
      ] as unknown as T;
    }
    case "sftp_read_file": {
      const p = (args?.path as string) || "";
      return {
        content: `// Remote file: ${p}\nconsole.log("Remora Web Preview");\n`,
        size: 100,
        mtime: Date.now(),
      } as unknown as T;
    }
    case "terminal_open": {
      const mockSessionId = `mock-term-${Date.now()}`;
      const onData = args?.onData;
      if (onData && typeof onData.send === "function") {
        (window as any).__lastTerminalChannel = onData;
        setTimeout(() => {
          const banner =
            "\r\n\x1b[36m[Remora Web Preview]\x1b[0m Terminal session active.\r\n" +
            "\x1b[32mroot@remote-server\x1b[0m:\x1b[34m/workspace\x1b[0m# ";
          try {
            onData.send(new TextEncoder().encode(banner));
          } catch {}
        }, 80);
      }
      return mockSessionId as unknown as T;
    }
    case "terminal_write": {
      // In web preview mode, echo typed data back if it's printable
      const data = args?.data as number[] | undefined;
      const onData = (window as any).__lastTerminalChannel;
      if (data && onData && typeof onData.send === "function") {
        try {
          onData.send(new Uint8Array(data));
        } catch {}
      }
      return undefined as unknown as T;
    }
    case "terminal_resize": {
      return undefined as unknown as T;
    }
    case "terminal_close": {
      return undefined as unknown as T;
    }
    case "create_new_window": {
      window.open(window.location.href, "_blank");
      return undefined as unknown as T;
    }
    case "check_update": {
      return {
        available: false,
        current_version: "0.1.0",
      } as unknown as T;
    }
    case "sftp_stat": {
      const p = (args?.path as string) || "";
      return {
        name: p.split("/").pop() || "file",
        path: p,
        is_dir: false,
        is_symlink: false,
        size: 1024,
        mtime: Date.now(),
      } as unknown as T;
    }
    case "sftp_canonicalize": {
      return "/root" as unknown as T;
    }
    case "get_startup_warning": {
      return null as unknown as T;
    }
    case "get_ai_api_key": {
      return null as unknown as T;
    }
    case "set_ai_api_key":
    case "delete_ai_api_key":
    case "transfer_clear_completed": {
      return undefined as unknown as T;
    }
    case "ai_chat_completion": {
      const req = args?.request as {
        endpoint: string;
        apiKey?: string;
        headers?: Record<string, string>;
        body: Record<string, unknown>;
      };
      const resp = await fetch(req.endpoint, {
        method: "POST",
        headers: {
          ...(req.apiKey ? { Authorization: `Bearer ${req.apiKey}` } : {}),
          "Content-Type": "application/json",
          ...(req.headers || {}),
        },
        body: JSON.stringify(req.body),
      });
      return {
        status: resp.status,
        contentType: resp.headers.get("content-type") || "",
        body: await resp.text(),
      } as unknown as T;
    }
    case "sftp_rename":
    case "sftp_remove":
    case "sftp_trash":
    case "sftp_create_file":
    case "sftp_create_dir":
    case "sftp_write_binary_file": {
      return undefined as unknown as T;
    }
    case "read_clipboard_image_native": {
      return null as unknown as T;
    }
    case "transfer_upload": {
      return `mock-upload-${Date.now()}` as unknown as T;
    }
    case "transfer_download": {
      return `mock-download-${Date.now()}` as unknown as T;
    }
    case "transfer_download_folder": {
      return `mock-download-folder-${Date.now()}` as unknown as T;
    }
    case "transfer_list": {
      return [] as unknown as T;
    }
    case "transfer_cancel": {
      return undefined as unknown as T;
    }
    case "get_default_download_dir": {
      return "~/Downloads/Remora" as unknown as T;
    }
    case "open_download_dir": {
      console.log("[Mock] Opening download dir: ~/Downloads/Remora");
      return "~/Downloads/Remora" as unknown as T;
    }
    case "show_item_in_folder": {
      console.log("[Mock] Showing item in folder:", args?.path);
      return undefined as unknown as T;
    }
    case "install_update": {
      return undefined as unknown as T;
    }
    case "get_quick_snippets": {
      return getMockSnippets() as unknown as T;
    }
    case "save_quick_snippet": {
      const snippet = args?.snippet as QuickSnippet;
      if (snippet) {
        const snippets = getMockSnippets();
        const existingIdx = snippets.findIndex((s) => s.id === snippet.id);
        if (existingIdx !== -1) {
          snippets[existingIdx] = snippet;
        } else {
          snippets.push(snippet);
        }
        saveMockSnippets(snippets);
      }
      return undefined as unknown as T;
    }
    case "delete_quick_snippet": {
      const id = args?.id as string;
      if (id) {
        const snippets = getMockSnippets().filter((s) => s.id !== id);
        saveMockSnippets(snippets);
      }
      return undefined as unknown as T;
    }
    case "delete_quick_snippet_group": {
      const groupName = args?.groupName as string;
      if (groupName) {
        const snippets = getMockSnippets().filter((s) => s.group_name !== groupName);
        saveMockSnippets(snippets);
      }
      return undefined as unknown as T;
    }
    case "rename_quick_snippet_group": {
      const oldName = args?.oldName as string;
      const newName = args?.newName as string;
      if (oldName && newName) {
        const snippets = getMockSnippets().map((s) =>
          s.group_name === oldName ? { ...s, group_name: newName, updated_at: Date.now() } : s
        );
        saveMockSnippets(snippets);
      }
      return undefined as unknown as T;
    }
    case "import_quick_snippets": {
      const snippets = (args?.snippets as QuickSnippet[]) || [];
      const overwrite = !!args?.overwrite;
      const existing = overwrite ? [] : getMockSnippets();
      for (const s of snippets) {
        const idx = existing.findIndex((e) => e.id === s.id);
        if (idx !== -1) {
          existing[idx] = s;
        } else {
          existing.push(s);
        }
      }
      saveMockSnippets(existing);
      return snippets.length as unknown as T;
    }
    case "get_ssh_keys": {
      return getMockSshKeys() as unknown as T;
    }
    case "get_ssh_key": {
      const id = args?.id as string;
      const key = getMockSshKeys().find((k) => k.id === id) || null;
      return key as unknown as T;
    }
    case "save_ssh_key": {
      const key = args?.key as SshKey;
      if (key) {
        const keys = getMockSshKeys();
        const idx = keys.findIndex((k) => k.id === key.id);
        if (idx !== -1) {
          keys[idx] = key;
        } else {
          keys.push(key);
        }
        saveMockSshKeys(keys);
      }
      return undefined as unknown as T;
    }
    case "delete_ssh_key": {
      const id = args?.id as string;
      if (id) {
        const keys = getMockSshKeys().filter((k) => k.id !== id);
        saveMockSshKeys(keys);
      }
      return undefined as unknown as T;
    }
    case "get_server_overview": {
      const mockOverview: ServerOverview = {
        cpu_usage: 12.8,
        cpu_cores: 8,
        load_avg: [0.35, 0.42, 0.51],
        mem_total: 16 * 1024 * 1024 * 1024,
        mem_used: 6.8 * 1024 * 1024 * 1024,
        mem_usage: 42.5,
        disk_total: 120 * 1024 * 1024 * 1024,
        disk_used: 48 * 1024 * 1024 * 1024,
        disk_usage: 40.0,
        disk_mount: "/",
        net_rx_speed: 128 * 1024,
        net_tx_speed: 45 * 1024,
        uptime_seconds: 345600,
        timestamp: Date.now(),
      };
      return mockOverview as unknown as T;
    }
    case "gh_get_auth_status": {
      const mockGh: GhAuthStatus = {
        is_installed: true,
        active_account: "demo-user",
        accounts: ["demo-user", "work-user"],
        error: null,
      };
      return mockGh as unknown as T;
    }
    case "gh_switch_account": {
      const mockGh: GhAuthStatus = {
        is_installed: true,
        active_account: (args?.username as string) || "demo-user",
        accounts: ["demo-user", "work-user"],
        error: null,
      };
      return mockGh as unknown as T;
    }
    case "git_stage":
    case "git_unstage":
    case "git_discard": {
      return undefined as unknown as T;
    }
    case "list_workspace_files": {
      return [
        "README.md",
        "package.json",
        "src/App.tsx",
        "src/components/Sidebar/Git/GitPanel.tsx",
        "src-tauri/src/lib.rs",
      ] as unknown as T;
    }
    case "git_commit": {
      return `[main 7f8a9b] ${args?.message || "commit"}` as unknown as T;
    }
    case "git_push": {
      return "Everything up-to-date" as unknown as T;
    }
    case "git_pull": {
      return "Already up to date." as unknown as T;
    }
    case "git_sync": {
      return "Sync completed successfully." as unknown as T;
    }
    case "git_fetch": {
      return "Fetch completed successfully." as unknown as T;
    }
    case "git_sync_merge_branch": {
      const targetBranch = (args?.targetBranch as string) || "origin/main";
      const mockRes: GitSyncMergeResult = {
        success: true,
        status: "merged",
        current_branch: "feat/demo",
        target_branch: targetBranch,
        resolved_target_ref: targetBranch,
        pulled: true,
        pull_skipped_reason: null,
        fetched: true,
        rolled_back: false,
        conflict_files: [],
        conflict_details: "",
        message: `已将 ${targetBranch} 最新代码成功合入当前分支 feat/demo`,
        output: `[git pull --no-edit]\nAlready up to date.\n\n[git fetch origin --prune]\n\n[git merge --no-edit ${targetBranch}]\nMerge made by the 'ort' strategy.`,
      };
      return mockRes as unknown as T;
    }
    case "git_show_commit": {
      return `commit ${args?.commitHash || "abc1234"}\nAuthor: Developer <dev@example.com>\nDate:   Sat Sep 19 12:00:00 2026\n\n    sample commit message\n\n--- a/file.txt\n+++ b/file.txt\n@@ -1,3 +1,4 @@\n+ // updated code` as unknown as T;
    }
    case "git_get_file_head": {
      return "" as unknown as T;
    }
    case "git_get_summary_diff": {
      return "===STATUS===\n M src/components/Sidebar/Git/GitPanel.tsx\n===DIFF===\n+ // git panel updated" as unknown as T;
    }
    case "git_get_pr_preview": {
      const targetBase = (args?.baseBranch as string) || "main";
      const mockPreview: GitPrPreviewResult = {
        current_branch: "feat/demo-pr",
        target_base_branch: targetBase,
        default_base_branch: "main",
        available_base_branches: ["main", "develop", "feat/demo-pr"],
        is_github_repo: true,
        remote_url: "https://github.com/xzsean666/Remora.git",
        gh_installed: true,
        gh_active_account: "demo-user",
        has_uncommitted_changes: false,
        has_remote_head_branch: true,
        unpushed_count: 1,
        has_net_diff: true,
        fetch_warning: null,
        commits: [
          {
            hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            short_hash: "aaaaaaa",
            subject: "feat(git): add PR modal",
            author: "demo-user",
            date_relative: "10 mins ago",
            cherry_status: "pending",
            is_pushed: false,
            merged_pr_number: null,
            merged_pr_url: null,
          },
          {
            hash: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            short_hash: "bbbbbbb",
            subject: "fix(ssh): recover closed channel",
            author: "demo-user",
            date_relative: "1 hour ago",
            cherry_status: "pr_merged",
            is_pushed: true,
            merged_pr_number: 42,
            merged_pr_url: "https://github.com/xzsean666/Remora/pull/42",
          },
        ],
        open_pr: null,
        other_open_prs: [],
        merged_prs: [],
        pr_template: null,
        diff_stat: " src/components/Sidebar/Git/CreatePrModal.tsx | 120 +++",
        diff_patch: "+export const CreatePrModal = () => null;",
        commit_log: "aaaaaaa feat(git): add PR modal",
        error: null,
      };
      return mockPreview as unknown as T;
    }
    case "gh_create_or_update_pr": {
      const num = (args?.existingPrNumber as number) || 88;
      const mockResult: GitPrActionResult = {
        action: args?.existingPrNumber ? "updated" : "created",
        pushed: Boolean(args?.autoPush),
        pr: {
          number: num,
          title: (args?.title as string) || "feat: demo PR",
          body: (args?.body as string) || "",
          url: `https://github.com/xzsean666/Remora/pull/${num}`,
          state: "OPEN",
          is_draft: Boolean(args?.draft),
          base_ref: (args?.baseBranch as string) || "main",
          head_ref: "feat/demo-pr",
          merged_at: null,
          commit_shas: [],
        },
      };
      return mockResult as unknown as T;
    }
    case "gh_close_pr": {
      const num = (args?.prNumber as number) || 88;
      const mockResult: GitPrActionResult = {
        action: "closed",
        pushed: false,
        pr: {
          number: num,
          title: "feat: demo PR",
          body: "",
          url: `https://github.com/xzsean666/Remora/pull/${num}`,
          state: "CLOSED",
          is_draft: false,
          base_ref: "main",
          head_ref: "feat/demo-pr",
          merged_at: null,
          commit_shas: [],
        },
      };
      return mockResult as unknown as T;
    }
    case "gh_list_open_prs": {
      const mockOpenPrs: GitOpenPrListResult = {
        is_github_repo: true,
        gh_installed: true,
        gh_active_account: "demo-user",
        prs: [
          {
            number: 102,
            title: "feat(git): add PR review workbench & AI risk gate",
            url: "https://github.com/xzsean666/Remora/pull/102",
            state: "OPEN",
            is_draft: false,
            base_ref: "main",
            head_ref: "feat/pr-review",
            author_login: "teammate-dev",
            created_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
            updated_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            additions: 84,
            deletions: 12,
            changed_files: 2,
            mergeable: "MERGEABLE",
            review_decision: "REVIEW_REQUIRED",
            viewer_review_state: null,
            is_review_requested: true,
            ci_status: "success",
          },
          {
            number: 88,
            title: "feat: demo PR by current user",
            url: "https://github.com/xzsean666/Remora/pull/88",
            state: "OPEN",
            is_draft: false,
            base_ref: "main",
            head_ref: "feat/demo-pr",
            author_login: "demo-user",
            created_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
            updated_at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
            additions: 15,
            deletions: 3,
            changed_files: 1,
            mergeable: "MERGEABLE",
            review_decision: "",
            viewer_review_state: null,
            is_review_requested: false,
            ci_status: "pending",
          },
        ],
        error: null,
      };
      return mockOpenPrs as unknown as T;
    }
    case "gh_get_pr_detail": {
      const num = (args?.prNumber as number) || 102;
      const isSelf = num === 88;
      const mockDetail: GitPrDetailResult = {
        summary: {
          number: num,
          title: isSelf
            ? "feat: demo PR by current user"
            : "feat(git): add PR review workbench & AI risk gate",
          url: `https://github.com/xzsean666/Remora/pull/${num}`,
          state: "OPEN",
          is_draft: false,
          base_ref: "main",
          head_ref: isSelf ? "feat/demo-pr" : "feat/pr-review",
          author_login: isSelf ? "demo-user" : "teammate-dev",
          created_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
          updated_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          additions: 84,
          deletions: 12,
          changed_files: 2,
          mergeable: "MERGEABLE",
          review_decision: "REVIEW_REQUIRED",
          viewer_review_state: null,
          is_review_requested: !isSelf,
          ci_status: "success",
        },
        body: "## Summary\n- Add Open PRs review tab\n- Guard against fatal AI findings",
        gh_active_account: "demo-user",
        files: [
          {
            path: "src/components/Sidebar/Git/PrReviewTab.tsx",
            additions: 70,
            deletions: 0,
            status: "ADDED",
          },
          {
            path: "src/services/aiPrService.ts",
            additions: 14,
            deletions: 12,
            status: "MODIFIED",
          },
        ],
        commits: [
          {
            oid: "1111111111111111111111111111111111111111",
            short_oid: "1111111",
            message_headline: "feat(git): implement PR review tab",
            author_login: isSelf ? "demo-user" : "teammate-dev",
          },
        ],
        reviews: [],
        comments: [
          {
            id: "IC_mock_1",
            author_login: isSelf ? "demo-user" : "teammate-dev",
            body: "已按要求确认空态边界，这里不会返回 null，另外已在最新 commit 补了防护。",
            created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
            url: `https://github.com/xzsean666/Remora/pull/${num}#issuecomment-1`,
          },
        ],
        review_threads: [
          {
            id: "PRRT_mock_1",
            is_resolved: false,
            is_outdated: false,
            path: "src/components/Sidebar/Git/PrReviewTab.tsx",
            line: 2,
            original_line: 2,
            diff_side: "RIGHT",
            comments: [
              {
                id: "PRRC_mock_1",
                database_id: 1001,
                author_login: isSelf ? "teammate-dev" : "demo-user",
                body: "这里建议补充空态与加载态边界处理。",
                created_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
                url: `https://github.com/xzsean666/Remora/pull/${num}#discussion_r1001`,
              },
            ],
          },
        ],
        diff_patch: `diff --git a/src/components/Sidebar/Git/PrReviewTab.tsx b/src/components/Sidebar/Git/PrReviewTab.tsx
new file mode 100644
--- /dev/null
+++ b/src/components/Sidebar/Git/PrReviewTab.tsx
@@ -0,0 +1,4 @@
+export function PrReviewTab() {
+  return <div>Review</div>;
+}
diff --git a/src/services/aiPrService.ts b/src/services/aiPrService.ts
--- a/src/services/aiPrService.ts
+++ b/src/services/aiPrService.ts
@@ -1,3 +1,4 @@
+// Guard fatal issues before approving
 export const reviewReady = true;`,
        diff_truncated: false,
        error: null,
      };
      return mockDetail as unknown as T;
    }
    case "gh_submit_pr_review": {
      const num = (args?.prNumber as number) || 102;
      const event = (args?.event as string) || "approve";
      const mockReview: GitPrReviewSubmitResult = {
        pr_number: num,
        event,
        pr: {
          number: num,
          title: "feat(git): add PR review workbench & AI risk gate",
          body: "",
          url: `https://github.com/xzsean666/Remora/pull/${num}`,
          state: "OPEN",
          is_draft: false,
          base_ref: "main",
          head_ref: "feat/pr-review",
          merged_at: null,
          commit_shas: [],
        },
      };
      return mockReview as unknown as T;
    }
    case "gh_resolve_pr_review_thread": {
      const threadId = (args?.threadId as string) || "PRRT_mock_1";
      const resolved = Boolean(args?.resolved);
      const mockResolved: GitPrResolveThreadResult = {
        thread_id: threadId,
        is_resolved: resolved,
      };
      return mockResolved as unknown as T;
    }
    case "gh_reply_pr_review_thread": {
      const threadId = (args?.threadId as string) || "PRRT_mock_1";
      const body = String(args?.body || "");
      const mockReply: GitPrReplyThreadResult = {
        thread_id: threadId,
        comment: {
          id: `PRRC_mock_${Date.now()}`,
          database_id: Date.now(),
          author_login: "demo-user",
          body,
          created_at: new Date().toISOString(),
          url: "",
        },
      };
      return mockReply as unknown as T;
    }
    case "gh_merge_pr": {
      const num = (args?.prNumber as number) || 102;
      const method = (args?.method as string) || "merge";
      const mockMerge: GitPrMergeResult = {
        pr_number: num,
        method,
        pr: {
          number: num,
          title: "feat(git): add PR review workbench & AI risk gate",
          body: "",
          url: `https://github.com/xzsean666/Remora/pull/${num}`,
          state: "MERGED",
          is_draft: false,
          base_ref: "main",
          head_ref: "feat/pr-review",
          merged_at: new Date().toISOString(),
          commit_shas: [],
        },
      };
      return mockMerge as unknown as T;
    }
    case "ssh_ping": {
      return 18 as unknown as T;
    }
    case "list_local_ssh_config_hosts": {
      return [] as unknown as T;
    }
    case "forward_list": {
      return [] as unknown as T;
    }
    case "forward_save":
    case "forward_start":
    case "forward_stop":
    case "forward_delete": {
      return undefined as unknown as T;
    }
    case "probe_remote_listening_ports": {
      return [
        { protocol: "tcp", bind_address: "127.0.0.1", port: 3000, process: "node" },
        { protocol: "tcp", bind_address: "127.0.0.1", port: 8888, process: "jupyter" },
      ] as unknown as T;
    }
    case "transfer_retry": {
      return `mock-retry-${Date.now()}` as unknown as T;
    }
    default: {
      throw new Error(
        `Command "${cmd}" requires Tauri desktop runtime. Please run Remora with "pnpm tauri dev".`
      );
    }
  }
}

export interface UpdateInfo {
  available: boolean;
  current_version: string;
  latest_version?: string;
  body?: string;
  date?: string;
}

export const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "avif",
]);

export function isImageFilePath(path: string): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext ? IMAGE_EXTENSIONS.has(ext) : false;
}

const MARKDOWN_EXTENSIONS = new Set([
  "md",
  "markdown",
  "mdown",
  "mkd",
  "mkdn",
  "mdwn",
  "mdx",
]);

export function isMarkdownFilePath(path: string): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext ? MARKDOWN_EXTENSIONS.has(ext) : false;
}

const CSV_EXTENSIONS = new Set(["csv", "tsv"]);

export function isCsvFilePath(path: string): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext ? CSV_EXTENSIONS.has(ext) : false;
}

export function isPdfFilePath(path: string): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "pdf";
}

export function isParquetFilePath(path: string): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "parquet" || ext === "pq";
}


export interface ReadBinaryFileResponse {
  data_base64: string;
  mime_type: string;
  size: number;
  mtime: number;
}

export async function createNewWindow(): Promise<void> {
  await safeInvoke("create_new_window");
}

/**
 * Detects if the current frontend instance is running inside a secondary / new window.
 * Secondary windows should start with a clean empty workspace (no auto-restore), mimicking VS Code.
 */
export function isNewOrAuxiliaryWindow(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("new_window") === "1" || params.get("isNewWindow") === "true") {
      return true;
    }
    const label = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
    if (label && label !== "main") {
      return true;
    }
  } catch {}
  return false;
}

/**
 * Asynchronous auxiliary window detector using the official WebviewWindow API.
 */
export async function isAuxiliaryWindowAsync(): Promise<boolean> {
  if (isNewOrAuxiliaryWindow()) return true;
  if (!isRunningInTauri()) return false;
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const label = getCurrentWebviewWindow().label;
    return Boolean(label && label !== "main");
  } catch {
    return false;
  }
}

/**
 * Dynamically updates the native OS desktop window title, matching VS Code convention:
 * "[Project Name] - Remora" or "Remora".
 */
export async function setAppWindowTitle(title: string): Promise<void> {
  if (typeof document !== "undefined") {
    document.title = title;
  }
  if (!isRunningInTauri()) return;
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().setTitle(title);
  } catch (err) {
    console.debug("Failed to set native window title:", err);
  }
}

export async function checkUpdate(): Promise<UpdateInfo> {
  return await safeInvoke<UpdateInfo>("check_update");
}

export async function installUpdate(): Promise<void> {
  await safeInvoke("install_update");
}

export async function getQuickSnippets(): Promise<QuickSnippet[]> {
  return await safeInvoke<QuickSnippet[]>("get_quick_snippets");
}

export async function saveQuickSnippet(snippet: QuickSnippet): Promise<void> {
  await safeInvoke("save_quick_snippet", { snippet });
}

export async function deleteQuickSnippet(id: string): Promise<void> {
  await safeInvoke("delete_quick_snippet", { id });
}

export async function deleteQuickSnippetGroup(groupName: string): Promise<void> {
  await safeInvoke("delete_quick_snippet_group", { groupName });
}

export async function renameQuickSnippetGroup(oldName: string, newName: string): Promise<void> {
  await safeInvoke("rename_quick_snippet_group", { oldName, newName });
}

export async function importQuickSnippets(snippets: QuickSnippet[], overwrite: boolean = false): Promise<number> {
  return await safeInvoke<number>("import_quick_snippets", { snippets, overwrite });
}

export async function getSshKeys(): Promise<SshKey[]> {
  return await safeInvoke<SshKey[]>("get_ssh_keys");
}

export async function getSshKey(id: string): Promise<SshKey | null> {
  return await safeInvoke<SshKey | null>("get_ssh_key", { id });
}

export async function saveSshKey(key: SshKey): Promise<void> {
  await safeInvoke("save_ssh_key", { key });
}

export async function deleteSshKey(id: string): Promise<void> {
  await safeInvoke("delete_ssh_key", { id });
}

export interface TmuxSessionInfo {
  name: string;
  windows: number;
  attached: boolean;
  created_at: number;
}

export interface TmuxListResult {
  installed: boolean;
  sessions: TmuxSessionInfo[];
  error?: string | null;
}

export async function listTmuxSessions(serverId: string): Promise<TmuxListResult> {
  return await safeInvoke<TmuxListResult>("tmux_list_sessions", { serverId });
}

export async function killTmuxSession(serverId: string, sessionName: string): Promise<void> {
  await safeInvoke("tmux_kill_session", { serverId, sessionName });
}

export async function killAllTmuxSessions(serverId: string): Promise<void> {
  await safeInvoke("tmux_kill_all_sessions", { serverId });
}

export async function createTmuxSession(
  serverId: string,
  sessionName: string,
  initialDir?: string
): Promise<void> {
  await safeInvoke("tmux_new_session", {
    serverId,
    sessionName,
    initialDir: initialDir || null,
  });
}

// --- Git Integration ---

export interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
  unstaged?: boolean;
  raw_status: string;
}

export interface GitStatusResult {
  is_repo: boolean;
  current_branch: string | null;
  branches: string[];
  remote_branches?: string[];
  changes: GitFileChange[];
  ignored: string[];
  error?: string | null;
}

export async function getGitStatus(
  serverId: string,
  repoPath: string
): Promise<GitStatusResult> {
  return await safeInvoke<GitStatusResult>("git_get_status", { serverId, repoPath });
}

export async function gitCheckout(
  serverId: string,
  repoPath: string,
  branch: string,
  createNew?: boolean,
  isRemote?: boolean
): Promise<string> {
  return await safeInvoke<string>("git_checkout", {
    serverId,
    repoPath,
    branch,
    createNew: createNew || false,
    isRemote: isRemote || false,
  });
}

export async function getGitDiff(
  serverId: string,
  repoPath: string,
  filePath: string
): Promise<string> {
  return await safeInvoke<string>("git_get_diff", { serverId, repoPath, filePath });
}

export async function getGitFileHead(
  serverId: string,
  repoPath: string,
  filePath: string
): Promise<string> {
  return await safeInvoke<string>("git_get_file_head", { serverId, repoPath, filePath });
}

export interface GhAuthStatus {
  is_installed: boolean;
  active_account: string | null;
  accounts: string[];
  error?: string | null;
}

export async function getGhAuthStatus(serverId: string): Promise<GhAuthStatus> {
  return await safeInvoke<GhAuthStatus>("gh_get_auth_status", { serverId });
}

export async function switchGhAccount(serverId: string, username: string): Promise<GhAuthStatus> {
  return await safeInvoke<GhAuthStatus>("gh_switch_account", { serverId, username });
}

export async function gitCommit(
  serverId: string,
  repoPath: string,
  message: string,
  stageAll: boolean = true
): Promise<string> {
  return await safeInvoke<string>("git_commit", {
    serverId,
    repoPath,
    message,
    stageAll,
  });
}

export async function gitPush(serverId: string, repoPath: string): Promise<string> {
  return await safeInvoke<string>("git_push", { serverId, repoPath });
}

export async function gitPull(serverId: string, repoPath: string): Promise<string> {
  return await safeInvoke<string>("git_pull", { serverId, repoPath });
}

export async function gitSync(serverId: string, repoPath: string): Promise<string> {
  return await safeInvoke<string>("git_sync", { serverId, repoPath });
}

export async function gitGetSummaryDiff(serverId: string, repoPath: string): Promise<string> {
  return await safeInvoke<string>("git_get_summary_diff", { serverId, repoPath });
}

export async function gitFetch(serverId: string, repoPath: string): Promise<string> {
  return await safeInvoke<string>("git_fetch", { serverId, repoPath });
}

export async function gitShowCommit(
  serverId: string,
  repoPath: string,
  commitHash: string
): Promise<string> {
  return await safeInvoke<string>("git_show_commit", { serverId, repoPath, commitHash });
}

export interface GitMergeConflictFile {
  path: string;
  code: string;
}

export interface GitSyncMergeResult {
  success: boolean;
  status:
    | "merged"
    | "up_to_date"
    | "conflict_rolled_back"
    | "pull_conflict_rolled_back"
    | "aborted_precondition"
    | "error"
    | string;
  current_branch: string;
  target_branch: string;
  resolved_target_ref: string;
  pulled: boolean;
  pull_skipped_reason?: string | null;
  fetched: boolean;
  rolled_back: boolean;
  conflict_files: GitMergeConflictFile[];
  conflict_details: string;
  message: string;
  output: string;
}

export async function gitSyncMergeBranch(
  serverId: string,
  repoPath: string,
  targetBranch: string
): Promise<GitSyncMergeResult> {
  return await safeInvoke<GitSyncMergeResult>("git_sync_merge_branch", {
    serverId,
    repoPath,
    targetBranch,
  });
}

export interface GitPrCommitStatus {
  hash: string;
  short_hash: string;
  subject: string;
  author: string;
  date_relative: string;
  cherry_status: "pending" | "patch_merged" | "pr_merged" | string;
  is_pushed: boolean;
  merged_pr_number?: number | null;
  merged_pr_url?: string | null;
}

export interface GitPrInfo {
  number: number;
  title: string;
  body: string;
  url: string;
  state: string;
  is_draft: boolean;
  base_ref: string;
  head_ref: string;
  merged_at?: string | null;
  commit_shas: string[];
}

export interface GitPrPreviewResult {
  current_branch: string;
  target_base_branch: string;
  default_base_branch: string;
  available_base_branches: string[];
  is_github_repo: boolean;
  remote_url?: string | null;
  gh_installed: boolean;
  gh_active_account?: string | null;
  has_uncommitted_changes: boolean;
  has_remote_head_branch: boolean;
  unpushed_count: number;
  has_net_diff: boolean;
  fetch_warning?: string | null;
  commits: GitPrCommitStatus[];
  open_pr?: GitPrInfo | null;
  other_open_prs?: GitPrInfo[];
  merged_prs: GitPrInfo[];
  pr_template?: string | null;
  diff_stat: string;
  diff_patch: string;
  commit_log: string;
  error?: string | null;
}

export interface GitPrActionResult {
  action: "created" | "updated" | "closed" | string;
  pushed: boolean;
  pr: GitPrInfo;
}

export async function gitGetPrPreview(
  serverId: string,
  repoPath: string,
  baseBranch?: string,
  doFetch: boolean = true,
  strictBase: boolean = true
): Promise<GitPrPreviewResult> {
  return await safeInvoke<GitPrPreviewResult>("git_get_pr_preview", {
    serverId,
    repoPath,
    baseBranch: baseBranch || null,
    doFetch,
    strictBase,
  });
}

export async function ghCreateOrUpdatePr(params: {
  serverId: string;
  repoPath: string;
  baseBranch: string;
  title: string;
  body: string;
  draft?: boolean;
  autoPush?: boolean;
  existingPrNumber?: number | null;
}): Promise<GitPrActionResult> {
  return await safeInvoke<GitPrActionResult>("gh_create_or_update_pr", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    baseBranch: params.baseBranch,
    title: params.title,
    body: params.body,
    draft: Boolean(params.draft),
    autoPush: params.autoPush ?? true,
    existingPrNumber: params.existingPrNumber ?? null,
  });
}

export async function ghClosePr(params: {
  serverId: string;
  repoPath: string;
  prNumber: number;
}): Promise<GitPrActionResult> {
  return await safeInvoke<GitPrActionResult>("gh_close_pr", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    prNumber: params.prNumber,
  });
}

export interface GitOpenPrSummary {
  number: number;
  title: string;
  url: string;
  state: string;
  is_draft: boolean;
  base_ref: string;
  head_ref: string;
  author_login: string;
  created_at: string;
  updated_at: string;
  additions: number;
  deletions: number;
  changed_files: number;
  mergeable: string;
  review_decision: string;
  viewer_review_state?: string | null;
  is_review_requested: boolean;
  ci_status: "success" | "failure" | "pending" | "none" | string;
}

export interface GitOpenPrListResult {
  is_github_repo: boolean;
  gh_installed: boolean;
  gh_active_account?: string | null;
  prs: GitOpenPrSummary[];
  error?: string | null;
}

export interface GitPrChangedFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

export interface GitPrReviewItem {
  author_login: string;
  state: string;
  body: string;
  submitted_at: string;
}

export interface GitPrCommentItem {
  id: string;
  author_login: string;
  body: string;
  created_at: string;
  url: string;
}

export interface GitPrCommitItem {
  oid: string;
  short_oid: string;
  message_headline: string;
  author_login: string;
}

export interface GitPrReviewThreadComment {
  id: string;
  database_id?: number | null;
  author_login: string;
  body: string;
  created_at: string;
  url: string;
}

export interface GitPrReviewThread {
  id: string;
  is_resolved: boolean;
  is_outdated: boolean;
  path: string;
  line?: number | null;
  original_line?: number | null;
  diff_side: "LEFT" | "RIGHT" | string;
  comments: GitPrReviewThreadComment[];
}

export interface GitPrInlineCommentInput {
  path: string;
  line: number;
  side?: "LEFT" | "RIGHT";
  body: string;
}

export interface GitPrResolveThreadResult {
  thread_id: string;
  is_resolved: boolean;
}

export interface GitPrReplyThreadResult {
  thread_id: string;
  comment: GitPrReviewThreadComment;
}

export interface GitPrDetailResult {
  summary: GitOpenPrSummary;
  body: string;
  gh_active_account?: string | null;
  files: GitPrChangedFile[];
  commits: GitPrCommitItem[];
  reviews: GitPrReviewItem[];
  review_threads: GitPrReviewThread[];
  comments: GitPrCommentItem[];
  diff_patch: string;
  diff_truncated: boolean;
  error?: string | null;
}

export type PrReviewEvent = "approve" | "comment" | "request_changes";

export interface GitPrReviewSubmitResult {
  pr_number: number;
  event: PrReviewEvent | string;
  pr?: GitPrInfo | null;
}

export type PrMergeMethod = "merge" | "squash" | "rebase";

export interface GitPrMergeResult {
  pr_number: number;
  method: PrMergeMethod | string;
  pr?: GitPrInfo | null;
}

export async function ghListOpenPrs(
  serverId: string,
  repoPath: string,
  limit: number = 50
): Promise<GitOpenPrListResult> {
  return await safeInvoke<GitOpenPrListResult>("gh_list_open_prs", {
    serverId,
    repoPath,
    limit,
  });
}

export async function ghGetPrDetail(
  serverId: string,
  repoPath: string,
  prNumber: number
): Promise<GitPrDetailResult> {
  return await safeInvoke<GitPrDetailResult>("gh_get_pr_detail", {
    serverId,
    repoPath,
    prNumber,
  });
}

export async function ghSubmitPrReview(params: {
  serverId: string;
  repoPath: string;
  prNumber: number;
  event: PrReviewEvent;
  body: string;
  comments?: GitPrInlineCommentInput[];
}): Promise<GitPrReviewSubmitResult> {
  return await safeInvoke<GitPrReviewSubmitResult>("gh_submit_pr_review", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    prNumber: params.prNumber,
    event: params.event,
    body: params.body,
    comments: params.comments ?? [],
  });
}

export async function ghResolvePrReviewThread(params: {
  serverId: string;
  repoPath: string;
  threadId: string;
  resolved: boolean;
}): Promise<GitPrResolveThreadResult> {
  return await safeInvoke<GitPrResolveThreadResult>("gh_resolve_pr_review_thread", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    threadId: params.threadId,
    resolved: params.resolved,
  });
}

export async function ghReplyPrReviewThread(params: {
  serverId: string;
  repoPath: string;
  threadId: string;
  body: string;
}): Promise<GitPrReplyThreadResult> {
  return await safeInvoke<GitPrReplyThreadResult>("gh_reply_pr_review_thread", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    threadId: params.threadId,
    body: params.body,
  });
}

export async function ghMergePr(params: {
  serverId: string;
  repoPath: string;
  prNumber: number;
  method?: PrMergeMethod;
  deleteBranch?: boolean;
}): Promise<GitPrMergeResult> {
  return await safeInvoke<GitPrMergeResult>("gh_merge_pr", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    prNumber: params.prNumber,
    method: params.method ?? "merge",
    deleteBranch: Boolean(params.deleteBranch),
  });
}

export interface GitWorkflowSummary {
  id: number;
  name: string;
  path: string;
  state: string;
  yaml_content: string;
  yaml_source: "working_tree" | "local_ref" | "remote_ref" | "missing" | string;
}

export interface GitWorkflowRunInfo {
  database_id: number;
  workflow_database_id: number;
  workflow_name: string;
  display_title: string;
  event: string;
  head_branch: string;
  status: string;
  conclusion?: string | null;
  created_at: string;
  url: string;
}

export interface GitWorkflowsOverviewResult {
  current_branch: string;
  target_ref: string;
  available_refs: string[];
  is_github_repo: boolean;
  remote_url?: string | null;
  gh_installed: boolean;
  gh_active_account?: string | null;
  has_uncommitted_changes: boolean;
  has_remote_ref: boolean;
  unpushed_count: number;
  workflows: GitWorkflowSummary[];
  recent_runs: GitWorkflowRunInfo[];
  fetch_warning?: string | null;
  error?: string | null;
}

export interface GitTriggerWorkflowResult {
  workflow_id: number;
  workflow_path: string;
  ref_branch: string;
  pushed: boolean;
  dispatched: boolean;
  message: string;
  latest_run?: GitWorkflowRunInfo | null;
  recent_runs: GitWorkflowRunInfo[];
}

export async function ghGetWorkflowsOverview(
  serverId: string,
  repoPath: string,
  targetRef?: string,
  doFetch: boolean = false
): Promise<GitWorkflowsOverviewResult> {
  return await safeInvoke<GitWorkflowsOverviewResult>("gh_get_workflows_overview", {
    serverId,
    repoPath,
    targetRef: targetRef || null,
    doFetch,
  });
}

export async function ghTriggerWorkflow(params: {
  serverId: string;
  repoPath: string;
  workflowId: number;
  workflowPath: string;
  refBranch: string;
  inputsJson: string;
  autoPush?: boolean;
}): Promise<GitTriggerWorkflowResult> {
  return await safeInvoke<GitTriggerWorkflowResult>("gh_trigger_workflow", {
    serverId: params.serverId,
    repoPath: params.repoPath,
    workflowId: params.workflowId,
    workflowPath: params.workflowPath,
    refBranch: params.refBranch,
    inputsJson: params.inputsJson,
    autoPush: Boolean(params.autoPush),
  });
}

export async function ghListWorkflowRuns(
  serverId: string,
  repoPath: string,
  workflowId?: number | null,
  workflowPath?: string | null,
  refBranch?: string | null
): Promise<GitWorkflowRunInfo[]> {
  return await safeInvoke<GitWorkflowRunInfo[]>("gh_list_workflow_runs", {
    serverId,
    repoPath,
    workflowId: workflowId ?? null,
    workflowPath: workflowPath || null,
    refBranch: refBranch || null,
  });
}

export async function gitStage(
  serverId: string,
  repoPath: string,
  filePath?: string
): Promise<void> {
  await safeInvoke("git_stage", { serverId, repoPath, filePath });
}

export async function gitUnstage(
  serverId: string,
  repoPath: string,
  filePath?: string
): Promise<void> {
  await safeInvoke("git_unstage", { serverId, repoPath, filePath });
}

export async function gitDiscard(
  serverId: string,
  repoPath: string,
  filePath: string,
  isUntracked?: boolean
): Promise<void> {
  await safeInvoke("git_discard", {
    serverId,
    repoPath,
    filePath,
    isUntracked: Boolean(isUntracked),
  });
}

export async function listWorkspaceFiles(
  serverId: string,
  rootPath: string,
  limit = 5000
): Promise<string[]> {
  return await safeInvoke<string[]>("list_workspace_files", { serverId, rootPath, limit });
}

export interface ServerOverview {
  cpu_usage: number;
  cpu_cores: number;
  load_avg: [number, number, number];
  mem_total: number;
  mem_used: number;
  mem_usage: number;
  disk_total: number;
  disk_used: number;
  disk_usage: number;
  disk_mount: string;
  net_rx_speed: number;
  net_tx_speed: number;
  uptime_seconds: number;
  timestamp: number;
}

export async function getServerOverview(serverId: string): Promise<ServerOverview> {
  return await safeInvoke<ServerOverview>("get_server_overview", { serverId });
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (!bytes || bytes <= 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  if (i >= sizes.length) return (bytes / Math.pow(k, sizes.length - 1)).toFixed(dm) + " " + sizes[sizes.length - 1];
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "0 B/s";
  if (bytesPerSec < 1024) return `${bytesPerSec} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  if (bytesPerSec < 1024 * 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(bytesPerSec / (1024 * 1024 * 1024)).toFixed(1)} GB/s`;
}

export function formatSpeedCompact(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "0B";
  if (bytesPerSec < 1024) return `${bytesPerSec}B`;
  if (bytesPerSec < 1024 * 1024) return `${Math.round(bytesPerSec / 1024)}K`;
  if (bytesPerSec < 1024 * 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)}M`;
  return `${(bytesPerSec / (1024 * 1024 * 1024)).toFixed(1)}G`;
}

export function formatUptime(seconds: number): string {
  if (!seconds || seconds <= 0) return "刚刚启动";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (days > 0) {
    return `${days}天 ${hours}小时`;
  }
  if (hours > 0) {
    return `${hours}小时 ${minutes}分`;
  }
  return `${minutes}分钟`;
}

export interface SearchLineMatch {
  line_number: number;
  column_number: number;
  line_content: string;
  match_start: number;
  match_end: number;
}

export interface SearchFileMatch {
  path: string;
  relative_path: string;
  matches: SearchLineMatch[];
}

export interface SearchResult {
  query: string;
  total_matches: number;
  total_files: number;
  files: SearchFileMatch[];
  truncated: boolean;
  duration_ms: number;
  engine_used: string;
}

export interface SearchParams {
  serverId: string;
  rootPath: string;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  isRegex: boolean;
  includePattern?: string;
  excludePattern?: string;
  maxResults?: number;
}

export async function searchInFiles(params: SearchParams): Promise<SearchResult> {
  return await safeInvoke<SearchResult>("search_in_files", {
    params: {
      server_id: params.serverId,
      root_path: params.rootPath,
      query: params.query,
      case_sensitive: params.caseSensitive,
      whole_word: params.wholeWord,
      is_regex: params.isRegex,
      include_pattern: params.includePattern || null,
      exclude_pattern: params.excludePattern || null,
      max_results: params.maxResults || 1000,
    },
  });
}

export interface SshConfigHost {
  alias: string;
  host_name: string;
  user: string;
  port: number;
  identity_file?: string | null;
  proxy_jump?: string | null;
}

export async function listLocalSshConfigHosts(): Promise<SshConfigHost[]> {
  return await safeInvoke<SshConfigHost[]>("list_local_ssh_config_hosts");
}

export async function pingSshServer(serverId: string): Promise<number> {
  return await safeInvoke<number>("ssh_ping", { serverId });
}

export async function sftpCanonicalize(serverId: string, path: string): Promise<string> {
  return await safeInvoke<string>("sftp_canonicalize", { serverId, path });
}

