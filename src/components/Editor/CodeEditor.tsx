import React, { useEffect, useRef } from "react";
import { Compartment, EditorState, Extension } from "@codemirror/state";
import { EditorView, lineNumbers, highlightActiveLineGutter, highlightActiveLine, drawSelection, dropCursor, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { foldGutter, foldKeymap, bracketMatching, syntaxHighlighting, defaultHighlightStyle, LanguageDescription } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap, openSearchPanel } from "@codemirror/search";
import { oneDark } from "@codemirror/theme-one-dark";
import { languages } from "@codemirror/language-data";
import { useEditorStore, EditorTab } from "../../stores/editorStore";
import { getEditorCache, getTabKey, setEditorCache } from "../../utils/editorCache";

interface CodeEditorProps {
  tab: EditorTab;
}

export const CodeEditor: React.FC<CodeEditorProps> = ({ tab }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartment = useRef(new Compartment());
  const { updateContent, saveActiveFile } = useEditorStore();

  // Store latest callbacks in refs to avoid recreating extensions
  const updateContentRef = useRef(updateContent);
  updateContentRef.current = updateContent;
  const saveActiveFileRef = useRef(saveActiveFile);
  saveActiveFileRef.current = saveActiveFile;

  const currentTabRef = useRef(tab);
  currentTabRef.current = tab;

  useEffect(() => {
    if (!containerRef.current) return;

    let isMounted = true;
    const langDesc = LanguageDescription.matchFilename(languages, tab.path);

    const createExtensions = (): Extension[] => [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      langCompartment.current.of(langDesc?.support ? [langDesc.support] : []),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      oneDark,
      EditorView.theme({
        "&": {
          height: "100%",
          backgroundColor: "#1e1e1e",
          fontSize: "13px",
          fontFamily: 'Consolas, Monaco, "Courier New", monospace',
        },
        ".cm-scroller": {
          overflow: "auto",
          lineHeight: "1.5",
        },
        ".cm-gutters": {
          backgroundColor: "#1e1e1e",
          color: "#858585",
          border: "none",
          borderRight: "1px solid rgba(255, 255, 255, 0.07)",
        },
        ".cm-activeLine": {
          backgroundColor: "rgba(255, 255, 255, 0.04)",
        },
        ".cm-activeLineGutter": {
          backgroundColor: "rgba(255, 255, 255, 0.08)",
          color: "#c6c6c6",
        },
        ".cm-panels": {
          backgroundColor: "#252526",
          color: "#cccccc",
          borderColor: "rgba(255, 255, 255, 0.12)",
          zIndex: "20",
        },
        ".cm-panels.cm-panels-top": {
          borderBottom: "1px solid rgba(0, 122, 204, 0.45)",
          boxShadow: "0 4px 14px rgba(0, 0, 0, 0.35)",
        },
        ".cm-panel.cm-search": {
          padding: "8px 12px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px",
          fontSize: "12.5px",
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        ".cm-panel.cm-search input.cm-textfield": {
          backgroundColor: "#141414",
          color: "#f3f4f6",
          border: "1px solid #3c3c3c",
          borderRadius: "6px",
          padding: "5px 10px",
          fontSize: "13px",
          minWidth: "210px",
          outline: "none",
          margin: "0",
        },
        ".cm-panel.cm-search input.cm-textfield:focus": {
          borderColor: "#007acc",
          boxShadow: "0 0 0 2px rgba(0, 122, 204, 0.3)",
        },
        ".cm-panel.cm-search button.cm-button": {
          backgroundImage: "none",
          backgroundColor: "#2d2d30",
          color: "#e5e7eb",
          border: "1px solid #454545",
          borderRadius: "6px",
          padding: "4px 10px",
          fontSize: "12px",
          cursor: "pointer",
          margin: "0",
          textTransform: "none",
        },
        ".cm-panel.cm-search button.cm-button:hover": {
          backgroundColor: "#007acc",
          borderColor: "#007acc",
          color: "#ffffff",
        },
        ".cm-panel.cm-search label": {
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          fontSize: "12px",
          color: "#cbd5e1",
          padding: "2px 6px",
          borderRadius: "4px",
          cursor: "pointer",
        },
        ".cm-panel.cm-search label:hover": {
          backgroundColor: "rgba(255, 255, 255, 0.06)",
        },
        ".cm-panel.cm-search button[name='close']": {
          fontSize: "16px",
          lineHeight: "1",
          padding: "2px 8px",
          color: "#9ca3af",
          borderRadius: "4px",
          cursor: "pointer",
          top: "8px",
          right: "8px",
        },
        ".cm-panel.cm-search button[name='close']:hover": {
          backgroundColor: "rgba(255, 255, 255, 0.12)",
          color: "#ffffff",
        },
        ".cm-searchMatch": {
          backgroundColor: "rgba(250, 204, 21, 0.28)",
          outline: "1px solid rgba(250, 204, 21, 0.45)",
          borderRadius: "2px",
        },
        ".cm-searchMatch.cm-searchMatch-selected": {
          backgroundColor: "rgba(234, 88, 12, 0.85)",
          outline: "1px solid rgba(251, 146, 60, 0.95)",
          color: "#ffffff",
        },
      }),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...searchKeymap,
        {
          key: "Mod-s",
          run: () => {
            saveActiveFileRef.current();
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const newDoc = update.state.doc.toString();
          updateContentRef.current(
            currentTabRef.current.path,
            newDoc,
            currentTabRef.current.serverId
          );
        }
      }),
    ];

    const tabKey = getTabKey(tab.serverId, tab.path);
    const cached = getEditorCache(tabKey);
    let state: EditorState;
    if (cached && cached.state.doc.toString() === tab.content) {
      state = cached.state;
    } else {
      state = EditorState.create({
        doc: tab.content,
        extensions: createExtensions(),
      });
    }

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;

    if (tab.targetPosition) {
      const pos = tab.targetPosition;
      const lineNum = Math.max(1, Math.min(pos.line, state.doc.lines));
      const lineObj = state.doc.line(lineNum);
      const ch = Math.max(0, (pos.ch ?? 1) - 1);
      const offset = Math.min(lineObj.from + ch, lineObj.to);
      requestAnimationFrame(() => {
        if (isMounted && viewRef.current) {
          viewRef.current.dispatch({
            selection: { anchor: offset, head: offset },
            scrollIntoView: true,
          });
          viewRef.current.focus();
        }
      });
    } else if (cached) {
      requestAnimationFrame(() => {
        if (isMounted && viewRef.current?.scrollDOM) {
          viewRef.current.scrollDOM.scrollTop = cached.scrollTop;
          viewRef.current.scrollDOM.scrollLeft = cached.scrollLeft;
        }
      });
    }

    if (langDesc && !langDesc.support) {
      langDesc.load().then((support) => {
        if (isMounted && viewRef.current) {
          viewRef.current.dispatch({
            effects: langCompartment.current.reconfigure(support),
          });
        }
      }).catch((err) => {
        console.warn("Failed to load syntax parser for", tab.path, err);
      });
    }

    const handleCustomOpenSearch = () => {
      if (viewRef.current) {
        openSearchPanel(viewRef.current);
        viewRef.current.focus();
      }
    };
    window.addEventListener("remora:open-editor-search", handleCustomOpenSearch);

    return () => {
      isMounted = false;
      window.removeEventListener("remora:open-editor-search", handleCustomOpenSearch);
      if (viewRef.current) {
        setEditorCache(tabKey, {
          state: viewRef.current.state,
          scrollTop: viewRef.current.scrollDOM.scrollTop,
          scrollLeft: viewRef.current.scrollDOM.scrollLeft,
        });
        viewRef.current.destroy();
        viewRef.current = null;
      }
    };
  }, [tab.serverId, tab.path]);

  // Handle updates to targetPosition while the same tab is already mounted
  useEffect(() => {
    const pos = tab.targetPosition;
    const view = viewRef.current;
    if (!pos || !view) return;

    const doc = view.state.doc;
    const lineNum = Math.max(1, Math.min(pos.line, doc.lines));
    const lineObj = doc.line(lineNum);
    const ch = Math.max(0, (pos.ch ?? 1) - 1);
    const offset = Math.min(lineObj.from + ch, lineObj.to);

    requestAnimationFrame(() => {
      if (viewRef.current) {
        viewRef.current.dispatch({
          selection: { anchor: offset, head: offset },
          scrollIntoView: true,
        });
        viewRef.current.focus();
      }
    });
  }, [tab.targetPosition?.line, tab.targetPosition?.ch]);

  // Synchronize document if tab content was updated externally (e.g. reload on conflict)
  useEffect(() => {
    const view = viewRef.current;
    if (view) {
      const currentDoc = view.state.doc.toString();
      if (currentDoc !== tab.content) {
        view.dispatch({
          changes: { from: 0, to: currentDoc.length, insert: tab.content },
        });
      }
    }
  }, [tab.content]);

  return <div ref={containerRef} className="w-full h-full overflow-hidden" />;
};

