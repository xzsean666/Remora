import React, { useEffect, useRef } from "react";
import { Compartment, EditorState, Extension } from "@codemirror/state";
import {
  EditorView,
  lineNumbers,
  highlightActiveLineGutter,
  highlightActiveLine,
  drawSelection,
  dropCursor,
  keymap,
  rectangularSelection,
  crosshairCursor,
  highlightWhitespace,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  foldGutter,
  foldKeymap,
  bracketMatching,
  syntaxHighlighting,
  defaultHighlightStyle,
  LanguageDescription,
  indentUnit,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
  openSearchPanel,
  gotoLine,
  selectNextOccurrence,
} from "@codemirror/search";
import { oneDark } from "@codemirror/theme-one-dark";
import { languages } from "@codemirror/language-data";
import { useEditorStore, EditorTab } from "../../stores/editorStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useSearchStore } from "../../stores/searchStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { getEditorCache, getTabKey, setEditorCache } from "../../utils/editorCache";
import { extractSymbolsFromCodeMirror } from "../../utils/outline";

interface CodeEditorProps {
  tab: EditorTab;
}

function buildFontTheme(fontSize: number): Extension {
  return EditorView.theme({
    "&": {
      height: "100%",
      backgroundColor: "#1e1e1e",
      fontSize: `${fontSize}px`,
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
  });
}

const langCompartment = new Compartment();
const themeCompartment = new Compartment();
const tabSizeCompartment = new Compartment();
const wrapCompartment = new Compartment();
const whitespaceCompartment = new Compartment();

export const CodeEditor: React.FC<CodeEditorProps> = ({ tab }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  const { updateContent, saveActiveFile, setCursorPos, setTabSymbols } = useEditorStore();
  const {
    editorFontSize,
    editorTabSize,
    editorWordWrap,
    editorShowWhitespace,
    updateSettings,
  } = useSettingsStore();

  // Store latest callbacks in refs to avoid recreating extensions
  const updateContentRef = useRef(updateContent);
  updateContentRef.current = updateContent;
  const saveActiveFileRef = useRef(saveActiveFile);
  saveActiveFileRef.current = saveActiveFile;
  const setCursorPosRef = useRef(setCursorPos);
  setCursorPosRef.current = setCursorPos;
  const setTabSymbolsRef = useRef(setTabSymbols);
  setTabSymbolsRef.current = setTabSymbols;

  const currentTabRef = useRef(tab);
  currentTabRef.current = tab;

  useEffect(() => {
    if (!containerRef.current) return;

    let isMounted = true;
    let symbolTimer: ReturnType<typeof setTimeout> | null = null;
    const langDesc = LanguageDescription.matchFilename(languages, tab.path);
    const settingsSnapshot = useSettingsStore.getState();

    const syncCursorAndSymbols = (view: EditorView, docChanged: boolean) => {
      const sel = view.state.selection.main;
      const lineObj = view.state.doc.lineAt(sel.head);
      const selectionLen = Math.abs(sel.to - sel.from);
      setCursorPosRef.current(
        currentTabRef.current.path,
        {
          line: lineObj.number,
          ch: sel.head - lineObj.from + 1,
          selectionLen: selectionLen > 0 ? selectionLen : undefined,
        },
        currentTabRef.current.serverId
      );

      if (docChanged) {
        if (symbolTimer) clearTimeout(symbolTimer);
        symbolTimer = setTimeout(() => {
          if (!isMounted || !viewRef.current) return;
          const syms = extractSymbolsFromCodeMirror(
            viewRef.current.state,
            currentTabRef.current.path
          );
          setTabSymbolsRef.current(
            currentTabRef.current.path,
            syms,
            currentTabRef.current.serverId
          );
        }, 350);
      }
    };

    const createExtensions = (): Extension[] => [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      crosshairCursor(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      langCompartment.of(langDesc?.support ? [langDesc.support] : []),
      tabSizeCompartment.of([
        EditorState.tabSize.of(settingsSnapshot.editorTabSize),
        indentUnit.of(" ".repeat(settingsSnapshot.editorTabSize)),
      ]),
      wrapCompartment.of(
        settingsSnapshot.editorWordWrap ? EditorView.lineWrapping : []
      ),
      whitespaceCompartment.of(
        settingsSnapshot.editorShowWhitespace ? highlightWhitespace() : []
      ),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      oneDark,
      themeCompartment.of(buildFontTheme(settingsSnapshot.editorFontSize)),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...searchKeymap,
        indentWithTab,
        {
          key: "Mod-s",
          run: () => {
            saveActiveFileRef.current();
            return true;
          },
        },
        {
          key: "Mod-g",
          run: (view) => gotoLine(view),
        },
        {
          key: "Mod-d",
          run: selectNextOccurrence,
        },
        {
          key: "Alt-z",
          run: () => {
            const curr = useSettingsStore.getState().editorWordWrap;
            useSettingsStore.getState().updateSettings({ editorWordWrap: !curr });
            return true;
          },
        },
        {
          key: "Alt-Shift-f",
          run: (view) => {
            const sel = view.state.selection.main;
            const selected =
              sel.to > sel.from
                ? view.state.doc.sliceString(sel.from, sel.to).trim()
                : "";
            if (!selected || selected.includes("\n")) return false;
            const searchStore = useSearchStore.getState();
            searchStore.setQuery(selected);
            useLayoutStore.getState().setActiveSidebarTab("search");
            const srvId =
              useConnectionStore.getState().activeServerId ||
              useFileTreeStore.getState().currentServerId;
            const root = useFileTreeStore.getState().rootPath;
            if (srvId && root) {
              searchStore.executeSearch(srvId, root);
            }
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
        if (update.docChanged || update.selectionSet) {
          syncCursorAndSymbols(update.view, update.docChanged);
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
    syncCursorAndSymbols(view, false);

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
      langDesc
        .load()
        .then((support) => {
          if (isMounted && viewRef.current) {
            viewRef.current.dispatch({
              effects: langCompartment.reconfigure(support),
            });
            const syms = extractSymbolsFromCodeMirror(
              viewRef.current.state,
              currentTabRef.current.path
            );
            setTabSymbolsRef.current(
              currentTabRef.current.path,
              syms,
              currentTabRef.current.serverId
            );
          }
        })
        .catch((err) => {
          console.warn("Failed to load syntax parser for", tab.path, err);
        });
    }

    const handleCustomOpenSearch = () => {
      if (viewRef.current) {
        openSearchPanel(viewRef.current);
        viewRef.current.focus();
      }
    };
    const handleCustomGotoLine = () => {
      if (viewRef.current) {
        gotoLine(viewRef.current);
        viewRef.current.focus();
      }
    };
    window.addEventListener("remora:open-editor-search", handleCustomOpenSearch);
    window.addEventListener("remora:open-goto-line", handleCustomGotoLine);

    return () => {
      isMounted = false;
      if (symbolTimer) clearTimeout(symbolTimer);
      window.removeEventListener("remora:open-editor-search", handleCustomOpenSearch);
      window.removeEventListener("remora:open-goto-line", handleCustomGotoLine);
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

  // Reconfigure CodeMirror settings live when user preferences change
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        themeCompartment.reconfigure(buildFontTheme(editorFontSize)),
        tabSizeCompartment.reconfigure([
          EditorState.tabSize.of(editorTabSize),
          indentUnit.of(" ".repeat(editorTabSize)),
        ]),
        wrapCompartment.reconfigure(
          editorWordWrap ? EditorView.lineWrapping : []
        ),
        whitespaceCompartment.reconfigure(
          editorShowWhitespace ? highlightWhitespace() : []
        ),
      ],
    });
  }, [editorFontSize, editorTabSize, editorWordWrap, editorShowWhitespace, updateSettings]);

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

  // Synchronize document if tab content was updated externally (e.g. reload on conflict / search replace)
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
