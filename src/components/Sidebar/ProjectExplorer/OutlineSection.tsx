import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ListTree } from "lucide-react";
import { useEditorStore } from "../../../stores/editorStore";
import { useLayoutStore } from "../../../stores/layoutStore";
import { extractSymbolsFromText, type SymbolKind } from "../../../utils/outline";

function kindBadge(kind: SymbolKind): { label: string; colorClass: string } {
  switch (kind) {
    case "function":
      return { label: "fn", colorClass: "text-purple-400 bg-purple-500/15" };
    case "method":
      return { label: "m", colorClass: "text-fuchsia-400 bg-fuchsia-500/15" };
    case "class":
      return { label: "C", colorClass: "text-amber-400 bg-amber-500/15" };
    case "interface":
      return { label: "I", colorClass: "text-cyan-400 bg-cyan-500/15" };
    case "struct":
      return { label: "S", colorClass: "text-emerald-400 bg-emerald-500/15" };
    case "enum":
      return { label: "E", colorClass: "text-orange-400 bg-orange-500/15" };
    case "heading":
      return { label: "#", colorClass: "text-sky-400 bg-sky-500/15" };
    default:
      return { label: "T", colorClass: "text-slate-300 bg-slate-500/15" };
  }
}

export const OutlineSection: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const { tabs, activeTabKey, openFile } = useEditorStore();
  const { isMobile, setMobileTab } = useLayoutStore();

  const activeTab = useMemo(() => {
    if (!activeTabKey) return null;
    return tabs.find((t) => `${t.serverId}::${t.path}` === activeTabKey) || null;
  }, [tabs, activeTabKey]);

  const symbols = useMemo(() => {
    if (!activeTab || activeTab.fileType === "diff" || activeTab.fileType === "pdf" || activeTab.fileType === "parquet" || activeTab.fileType === "image") {
      return [];
    }
    if (activeTab.symbols && activeTab.symbols.length > 0) {
      return activeTab.symbols;
    }
    return extractSymbolsFromText(activeTab.content || "", activeTab.path);
  }, [activeTab]);

  const currentLine = activeTab?.cursor?.line ?? 1;
  const activeSymbolIndex = useMemo(() => {
    let idx = -1;
    for (let i = 0; i < symbols.length; i++) {
      if (symbols[i].line <= currentLine) idx = i;
      else break;
    }
    return idx;
  }, [symbols, currentLine]);

  return (
    <div className="border-t border-vscode-border bg-vscode-sidebar flex flex-col flex-shrink-0 select-none">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full h-7 px-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-vscode-textMuted hover:text-vscode-textBright hover:bg-vscode-hover/60 transition-colors cursor-pointer"
        title={expanded ? "折叠文档大纲" : "展开文档大纲"}
      >
        <span className="flex items-center gap-1 min-w-0 truncate">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 flex-shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 flex-shrink-0" />
          )}
          <ListTree className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
          <span className="truncate">Outline</span>
          {activeTab && (
            <span className="text-[10px] font-normal normal-case text-vscode-textMuted/80 truncate ml-1">
              {activeTab.name}
            </span>
          )}
        </span>
        <span className="text-[10px] px-1.5 py-0.2 rounded bg-vscode-bg/70 text-vscode-textMuted font-mono flex-shrink-0">
          {symbols.length}
        </span>
      </button>

      {expanded && (
        <div className="max-h-48 overflow-y-auto border-t border-vscode-border/40 py-1 text-xs">
          {!activeTab ? (
            <div className="px-3 py-2 text-[11px] text-vscode-textMuted">
              打开文件以查看符号大纲
            </div>
          ) : symbols.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-vscode-textMuted">
              当前文件无可识别符号
            </div>
          ) : (
            symbols.map((sym, index) => {
              const badge = kindBadge(sym.kind);
              const isActive = index === activeSymbolIndex;
              const indentPx = Math.min(4, Math.max(0, (sym.depth ?? 1) - 1)) * 10;
              return (
                <button
                  key={`${sym.name}-${sym.line}-${sym.col}-${index}`}
                  type="button"
                  onClick={() => {
                    openFile(activeTab.serverId, activeTab.path, false, {
                      line: sym.line,
                      ch: sym.col,
                    });
                    if (isMobile) setMobileTab("editor");
                  }}
                  style={{ paddingLeft: `${8 + indentPx}px` }}
                  className={`w-full pr-2 py-1 flex items-center gap-1.5 text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-vscode-selected/35 text-vscode-textBright"
                      : "text-vscode-text hover:bg-vscode-hover/60"
                  }`}
                  title={`${sym.kind} ${sym.name} (Line ${sym.line})`}
                >
                  <span
                    className={`w-4 h-4 rounded text-[9px] font-mono font-bold flex items-center justify-center flex-shrink-0 ${badge.colorClass}`}
                  >
                    {badge.label}
                  </span>
                  <span className="truncate flex-1 text-[11px]">{sym.name}</span>
                  <span className="text-[10px] font-mono text-vscode-textMuted/70 flex-shrink-0">
                    :{sym.line}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
