import React, { useEffect, useState } from "react";
import { AlertTriangle, Save, Trash2, X } from "lucide-react";
import { useEditorStore } from "../../stores/editorStore";

export const UnsavedChangesModal: React.FC = () => {
  const { pendingClosePrompt, resolveClosePrompt } = useEditorStore();
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!pendingClosePrompt) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isSaving) {
        e.preventDefault();
        resolveClosePrompt("cancel");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingClosePrompt, isSaving, resolveClosePrompt]);

  if (!pendingClosePrompt) return null;

  const { dirtyTabs, title, description } = pendingClosePrompt;

  const handleAction = async (action: "save" | "discard" | "cancel") => {
    if (action === "save") {
      setIsSaving(true);
      try {
        await resolveClosePrompt("save");
      } finally {
        setIsSaving(false);
      }
    } else {
      await resolveClosePrompt(action);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4 select-none overflow-hidden"
      onClick={() => !isSaving && handleAction("cancel")}
    >
      <div
        className="bg-vscode-sidebar border border-vscode-border rounded-xl shadow-2xl max-w-md w-full flex flex-col p-5 gap-4 text-xs animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400 flex-shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-vscode-textBright">
                {title}
              </h3>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => handleAction("cancel")}
                className="p-1 rounded text-vscode-textMuted hover:text-white hover:bg-vscode-hover transition-colors cursor-pointer"
                title="取消 (Esc)"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-vscode-textMuted mt-1 leading-relaxed">
              {description}
            </p>
            <div className="mt-2.5 max-h-28 overflow-y-auto p-2 bg-vscode-bg/80 rounded border border-vscode-border space-y-1 font-mono text-[11px]">
              {dirtyTabs.map((t) => (
                <div
                  key={`${t.serverId}::${t.path}`}
                  className="flex items-center justify-between gap-2 text-amber-300"
                  title={t.path}
                >
                  <span className="truncate">{t.name}</span>
                  <span className="text-[10px] text-vscode-textMuted truncate max-w-[180px]">
                    {t.path}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-3 border-t border-vscode-border/60">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleAction("cancel")}
            className="px-3 py-1.5 rounded bg-vscode-hover text-vscode-text hover:text-white transition-colors cursor-pointer disabled:opacity-50"
          >
            取消
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleAction("discard")}
              className="px-3 py-1.5 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-950/50 hover:text-white transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>不保存</span>
            </button>

            <button
              type="button"
              autoFocus
              disabled={isSaving}
              onClick={() => handleAction("save")}
              className="px-3.5 py-1.5 rounded bg-vscode-activityBarActive hover:brightness-110 text-white font-medium transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? "保存中..." : "保存并继续"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
