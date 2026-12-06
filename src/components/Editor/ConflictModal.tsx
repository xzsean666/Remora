import React, { Suspense, lazy, useState } from "react";
import { AlertTriangle, Columns2, Rows3 } from "lucide-react";
import { useEditorStore } from "../../stores/editorStore";

const DiffViewer = lazy(() =>
  import("./DiffViewer").then((m) => ({ default: m.DiffViewer }))
);

export const ConflictModal: React.FC = () => {
  const { conflictInfo, resolveConflict } = useEditorStore();
  const [diffMode, setDiffMode] = useState<"split" | "unified">("split");

  if (!conflictInfo) return null;

  const hasDiff =
    conflictInfo.remoteContent !== undefined &&
    conflictInfo.localContent !== undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-5 overflow-hidden">
      <div
        className={`bg-vscode-sidebar border border-vscode-border rounded-xl shadow-2xl w-full max-h-[88vh] flex flex-col p-5 gap-4 text-xs animate-in fade-in zoom-in-95 duration-150 overflow-hidden ${
          hasDiff ? "max-w-4xl" : "max-w-md"
        }`}
      >
        <div className="flex items-start justify-between gap-3 flex-shrink-0">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className="p-2 rounded-full bg-amber-500/20 text-amber-400 flex-shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-vscode-textBright mb-1">
                检测到远程文件保存冲突 (File Conflict)
              </h3>
              <p className="text-vscode-textMuted leading-relaxed">
                该文件自你打开后已被外部进程修改。请在下方比对远程最新版本与本地未保存修改，再决定覆盖或重新加载。
              </p>
              <div
                className="mt-2 px-2.5 py-1.5 bg-vscode-bg/80 rounded border border-vscode-border font-mono text-[11px] text-vscode-text truncate min-w-0"
                title={conflictInfo.path}
              >
                {conflictInfo.path}
              </div>
            </div>
          </div>

          {hasDiff && (
            <div className="flex items-center bg-vscode-bg/80 p-0.5 rounded border border-vscode-border/70 text-[11px] flex-shrink-0">
              <button
                type="button"
                onClick={() => setDiffMode("split")}
                className={`px-2 py-1 rounded flex items-center gap-1 transition-colors cursor-pointer ${
                  diffMode === "split"
                    ? "bg-vscode-activityBarActive text-white font-medium"
                    : "text-vscode-textMuted hover:text-white"
                }`}
              >
                <Columns2 className="w-3 h-3" />
                <span>双栏对比</span>
              </button>
              <button
                type="button"
                onClick={() => setDiffMode("unified")}
                className={`px-2 py-1 rounded flex items-center gap-1 transition-colors cursor-pointer ${
                  diffMode === "unified"
                    ? "bg-vscode-activityBarActive text-white font-medium"
                    : "text-vscode-textMuted hover:text-white"
                }`}
              >
                <Rows3 className="w-3 h-3" />
                <span>行内对比</span>
              </button>
            </div>
          )}
        </div>

        {hasDiff && (
          <div className="flex-1 min-h-[260px] max-h-[52vh] border border-vscode-border rounded-lg overflow-hidden">
            <Suspense
              fallback={
                <div className="h-full flex items-center justify-center text-vscode-textMuted">
                  Loading diff viewer...
                </div>
              }
            >
              <DiffViewer
                original={conflictInfo.remoteContent || ""}
                modified={conflictInfo.localContent || ""}
                filePath={conflictInfo.path}
                mode={diffMode}
                originalLabel="Remote Latest (远程最新)"
                modifiedLabel="Local Unsaved (本地编辑)"
                className="h-full"
              />
            </Suspense>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-vscode-border/60 flex-shrink-0">
          <button
            type="button"
            onClick={() => resolveConflict("cancel")}
            className="px-3 py-1.5 rounded bg-vscode-hover text-vscode-text hover:text-white transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => resolveConflict("reload")}
            className="px-3 py-1.5 rounded bg-vscode-bg text-vscode-textBright hover:bg-vscode-selected transition-colors border border-vscode-border cursor-pointer"
          >
            Reload from Remote
          </button>
          <button
            type="button"
            onClick={() => resolveConflict("overwrite")}
            className="px-3 py-1.5 rounded bg-amber-600 text-white font-medium hover:bg-amber-500 transition-colors shadow-sm cursor-pointer"
          >
            Overwrite Remote
          </button>
        </div>
      </div>
    </div>
  );
};
