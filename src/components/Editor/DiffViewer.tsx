import React, { useEffect, useRef } from "react";
import { EditorState, Extension } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { syntaxHighlighting, defaultHighlightStyle, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
import { MergeView, unifiedMergeView } from "@codemirror/merge";

interface DiffViewerProps {
  original: string;
  modified: string;
  filePath: string;
  mode?: "split" | "unified";
  originalLabel?: string;
  modifiedLabel?: string;
  className?: string;
}

const diffTheme = EditorView.theme({
  "&": {
    backgroundColor: "#1e1e1e",
    fontSize: "12.5px",
    fontFamily: 'Consolas, Monaco, "Courier New", monospace',
    height: "100%",
  },
  ".cm-scroller": {
    overflow: "auto",
    lineHeight: "1.5",
  },
  ".cm-gutters": {
    backgroundColor: "#1e1e1e",
    color: "#858585",
    border: "none",
    borderRight: "1px solid rgba(255,255,255,0.07)",
  },
});

export const DiffViewer: React.FC<DiffViewerProps> = ({
  original,
  modified,
  filePath,
  mode = "split",
  originalLabel = "Original",
  modifiedLabel = "Modified",
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let cancelled = false;
    let mergeView: MergeView | null = null;
    let unifiedView: EditorView | null = null;

    const langDesc = LanguageDescription.matchFilename(languages, filePath);

    async function mount() {
      let langExt: Extension[] = [];
      if (langDesc) {
        try {
          const support = langDesc.support || (await langDesc.load());
          langExt = [support];
        } catch {
          langExt = [];
        }
      }
      if (cancelled || !host) return;

      const baseExtensions: Extension[] = [
        lineNumbers(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        oneDark,
        diffTheme,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        ...langExt,
      ];

      host.innerHTML = "";

      if (mode === "split") {
        mergeView = new MergeView({
          parent: host,
          a: {
            doc: original,
            extensions: baseExtensions,
          },
          b: {
            doc: modified,
            extensions: baseExtensions,
          },
          collapseUnchanged: { margin: 3, minSize: 5 },
          highlightChanges: true,
          gutter: true,
        });
      } else {
        unifiedView = new EditorView({
          parent: host,
          state: EditorState.create({
            doc: modified,
            extensions: [
              ...baseExtensions,
              unifiedMergeView({
                original,
                mergeControls: false,
                highlightChanges: true,
                gutter: true,
                collapseUnchanged: { margin: 3, minSize: 5 },
              }),
            ],
          }),
        });
      }
    }

    mount();

    return () => {
      cancelled = true;
      if (mergeView) {
        mergeView.destroy();
        mergeView = null;
      }
      if (unifiedView) {
        unifiedView.destroy();
        unifiedView = null;
      }
    };
  }, [original, modified, filePath, mode]);

  return (
    <div className={`flex flex-col min-h-0 min-w-0 overflow-hidden bg-[#1e1e1e] ${className}`}>
      {mode === "split" && (
        <div className="grid grid-cols-2 border-b border-vscode-border/70 bg-[#252526] text-[11px] font-mono text-vscode-textMuted flex-shrink-0 select-none">
          <div className="px-3 py-1 border-r border-vscode-border/70 truncate text-rose-300/90">
            {originalLabel}
          </div>
          <div className="px-3 py-1 truncate text-emerald-300/90">
            {modifiedLabel}
          </div>
        </div>
      )}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 overflow-auto [&_.cm-mergeView]:h-full [&_.cm-mergeViewEditors]:h-full [&_.cm-editor]:h-full"
      />
    </div>
  );
};
