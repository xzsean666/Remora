import React from "react";
import { ChevronRight, Copy, Folder } from "lucide-react";
import { copyTextToClipboard } from "../../utils/clipboard";
import { useConnectionStore } from "../../stores/connectionStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { getFileIcon } from "../../utils/fileIcons";

interface BreadcrumbsProps {
  serverId: string;
  filePath: string;
  cursor?: { line: number; ch: number; selectionLen?: number };
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  serverId,
  filePath,
  cursor,
}) => {
  const serverName = useConnectionStore((s) => s.serverMetas[serverId]?.name);
  const rootPath = useFileTreeStore((s) => s.rootPath);

  const normalizedRoot = rootPath ? rootPath.replace(/\/+$/, "") : "";
  const relPath =
    normalizedRoot && filePath.startsWith(`${normalizedRoot}/`)
      ? filePath.slice(normalizedRoot.length + 1)
      : filePath;

  const segments = relPath.split("/").filter(Boolean);
  const rootName = normalizedRoot ? normalizedRoot.split("/").filter(Boolean).pop() : null;

  return (
    <div className="h-6 px-3 bg-[#1e1e1e] border-b border-vscode-border/40 flex items-center justify-between text-[11px] text-vscode-textMuted select-none flex-shrink-0 gap-2">
      <div className="flex items-center gap-1 min-w-0 overflow-x-auto scrollbar-none">
        {serverName && (
          <>
            <span className="text-sky-400/90 font-medium flex-shrink-0 truncate max-w-[120px]">
              {serverName}
            </span>
            <ChevronRight className="w-3 h-3 opacity-50 flex-shrink-0" />
          </>
        )}
        {rootName && relPath !== filePath && (
          <>
            <span className="flex items-center gap-1 text-vscode-text/80 flex-shrink-0">
              <Folder className="w-3 h-3 opacity-75" />
              <span>{rootName}</span>
            </span>
            <ChevronRight className="w-3 h-3 opacity-50 flex-shrink-0" />
          </>
        )}
        {segments.map((seg, idx) => {
          const isLast = idx === segments.length - 1;
          return (
            <React.Fragment key={`${seg}-${idx}`}>
              <span
                onClick={() =>
                  copyTextToClipboard(filePath, {
                    toastLabel: `已复制路径: ${filePath}`,
                  })
                }
                title={`点击复制完整路径: ${filePath}`}
                className={`flex items-center gap-1 cursor-pointer hover:text-vscode-textBright transition-colors flex-shrink-0 ${
                  isLast ? "text-vscode-textBright font-medium" : "text-vscode-textMuted"
                }`}
              >
                {isLast ? getFileIcon(seg, false, false) : null}
                <span>{seg}</span>
              </span>
              {!isLast && <ChevronRight className="w-3 h-3 opacity-50 flex-shrink-0" />}
            </React.Fragment>
          );
        })}
      </div>

      <div className="flex items-center gap-2 flex-shrink-0 text-[10px] font-mono">
        {cursor && (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("remora:open-goto-line"))}
            title="跳转到指定行 (Ctrl+G)"
            className="text-vscode-textMuted hover:text-vscode-textBright cursor-pointer"
          >
            Ln {cursor.line}, Col {cursor.ch}
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            copyTextToClipboard(filePath, {
              toastLabel: `已复制路径: ${filePath}`,
            })
          }
          title="复制远程文件路径"
          className="p-0.5 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
        >
          <Copy className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
