import React from "react";
import { FolderTree, Search, Server, GitBranch, Zap, ArrowLeftRight, Settings, TerminalSquare, CopyPlus, FileCode, Network } from "lucide-react";
import { useLayoutStore, SidebarTab } from "../../stores/layoutStore";
import { useGitStore } from "../../stores/gitStore";
import { useTransferStore } from "../../stores/transferStore";
import { useForwardStore } from "../../stores/forwardStore";
import { createNewWindow } from "../../utils/tauriBridge";

export const ActivityBar: React.FC = () => {
  const {
    activeSidebarTab,
    isSidebarOpen,
    toggleSidebarTab,
    isTerminalOpen,
    toggleTerminal,
    isEditorOpen,
    toggleEditor,
  } = useLayoutStore();
  const { changes } = useGitStore();
  const transfers = useTransferStore((s) => s.transfers);
  const forwards = useForwardStore((s) => s.forwards);
  const activeTransferCount = transfers.filter(
    (t) => t.status === "transferring" || t.status === "pending"
  ).length;
  const activeForwardCount = forwards.filter((f) => f.active).length;

  const navItems: { id: SidebarTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: "explorer", label: "Project Explorer (Ctrl+Shift+E)", icon: <FolderTree className="w-5 h-5" /> },
    { id: "search", label: "Search across Files (Ctrl+Shift+F)", icon: <Search className="w-5 h-5" /> },
    {
      id: "git",
      label: "Source Control (Ctrl+Shift+G)",
      icon: <GitBranch className="w-5 h-5" />,
      badge: changes.length > 0 ? changes.length : undefined,
    },
    { id: "servers", label: "SSH Servers (Ctrl+Shift+S)", icon: <Server className="w-5 h-5" /> },
    {
      id: "ports",
      label: "Port Forwarding / SSH 端口转发",
      icon: <Network className="w-5 h-5" />,
      badge: activeForwardCount > 0 ? activeForwardCount : undefined,
    },
    { id: "snippets", label: "Quick Inputs / 快捷命令 (Ctrl+Shift+K)", icon: <Zap className="w-5 h-5" /> },
    {
      id: "transfers",
      label: "File Transfers (Ctrl+Shift+T)",
      icon: <ArrowLeftRight className="w-5 h-5" />,
      badge: activeTransferCount > 0 ? activeTransferCount : undefined,
    },
  ];

  return (
    <aside className="w-12 bg-vscode-activityBar flex flex-col items-center py-2 justify-between border-r border-vscode-border flex-shrink-0 select-none z-30">
      <div className="flex flex-col gap-2 w-full items-center">
        {navItems.map((item) => {
          const isActive = isSidebarOpen && activeSidebarTab === item.id;
          return (
            <button
              key={item.id}
              title={item.label}
              onClick={() => toggleSidebarTab(item.id)}
              className={`p-2.5 rounded transition-colors relative w-10 h-10 flex items-center justify-center cursor-pointer ${
                isActive
                  ? "text-vscode-textBright bg-vscode-hover"
                  : "text-vscode-textMuted hover:text-white hover:bg-vscode-hover"
              }`}
            >
              {isActive && (
                <div className="absolute left-0 top-1 bottom-1 w-0.5 bg-vscode-activityBarActive rounded-r" />
              )}
              <div className="relative flex items-center justify-center">
                {item.icon}
                {item.badge !== undefined && (
                  <span className="absolute -top-1.5 -right-2 bg-vscode-activityBarActive text-white text-[9px] font-bold px-1 rounded-full min-w-[14px] text-center leading-3 shadow-xs">
                    {item.badge}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 w-full items-center">
        <button
          title="New Window (Ctrl+Shift+N)"
          onClick={() => createNewWindow()}
          className="p-2.5 rounded transition-colors w-10 h-10 flex items-center justify-center text-vscode-textMuted hover:text-white hover:bg-vscode-hover cursor-pointer"
        >
          <CopyPlus className="w-5 h-5" />
        </button>
        <button
          title={isEditorOpen ? "Toggle File Editor / 关闭文件展示 (Ctrl+Alt+E)" : "Toggle File Editor / 打开文件展示 (Ctrl+Alt+E)"}
          onClick={toggleEditor}
          className={`p-2.5 rounded transition-colors w-10 h-10 flex items-center justify-center cursor-pointer ${
            isEditorOpen
              ? "text-vscode-activityBarActive bg-vscode-hover"
              : "text-vscode-textMuted hover:text-white hover:bg-vscode-hover"
          }`}
        >
          <FileCode className="w-5 h-5" />
        </button>
        <button
          title="Toggle Terminal Panel (Ctrl+`)"
          onClick={toggleTerminal}
          className={`p-2.5 rounded transition-colors w-10 h-10 flex items-center justify-center cursor-pointer ${
            isTerminalOpen
              ? "text-vscode-activityBarActive bg-vscode-hover"
              : "text-vscode-textMuted hover:text-white hover:bg-vscode-hover"
          }`}
        >
          <TerminalSquare className="w-5 h-5" />
        </button>
        <button
          title="Settings"
          onClick={() => toggleSidebarTab("settings")}
          className={`p-2.5 rounded transition-colors w-10 h-10 flex items-center justify-center ${
            isSidebarOpen && activeSidebarTab === "settings"
              ? "text-vscode-textBright bg-vscode-hover"
              : "text-vscode-textMuted hover:text-white hover:bg-vscode-hover"
          }`}
        >
          <Settings className="w-5 h-5" />
        </button>
      </div>
    </aside>
  );
};
