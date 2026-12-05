import React, { useMemo, useState, useEffect, useRef } from "react";
import { Marked, Renderer } from "marked";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import "highlight.js/styles/github-dark.css";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("zsh", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("docker", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("toml", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("jsx", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("makefile", makefile);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("text", plaintext);
hljs.registerLanguage("txt", plaintext);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("scss", scss);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("tsx", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);
import {
  ListTree,
  Clock,
  FileText,
  X,
  PenLine,
  Search,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import { EditorTab, useEditorStore } from "../../stores/editorStore";
import { getTabKey } from "../../utils/editorCache";
import { copyTextToClipboard } from "../../utils/clipboard";
import DOMPurify from "dompurify";
import mermaid from "mermaid";

let mermaidInitialized = false;
function initMermaid() {
  if (mermaidInitialized) return;
  try {
    mermaid.initialize({
      startOnLoad: false,
      suppressErrorRendering: true,
      securityLevel: "strict",
      theme: "dark",
      themeVariables: {
        darkMode: true,
        background: "#0d1117",
        mainBkg: "#161b22",
        primaryColor: "#1f6feb",
        primaryTextColor: "#f0f6fc",
        primaryBorderColor: "#388bfd",
        lineColor: "#8b949e",
        secondaryColor: "#238636",
        tertiaryColor: "#161b22",
        nodeBorder: "#388bfd",
        clusterBkg: "#161b22",
        clusterBorder: "#30363d",
        defaultLinkColor: "#8b949e",
        titleColor: "#f0f6fc",
        edgeLabelBackground: "#161b22",
        actorBkg: "#161b22",
        actorBorder: "#388bfd",
        actorTextColor: "#f0f6fc",
        actorLineColor: "#8b949e",
        signalColor: "#8b949e",
        signalTextColor: "#f0f6fc",
        labelBoxBkgColor: "#161b22",
        labelBoxBorderColor: "#30363d",
        labelTextColor: "#f0f6fc",
        loopTextColor: "#f0f6fc",
        noteBorderColor: "#d29922",
        noteBkgColor: "#272115",
        noteTextColor: "#f0f6fc",
        activationBorderColor: "#388bfd",
        activationBkgColor: "#1f6feb",
        sequenceNumberColor: "#ffffff",
      },
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif',
    });
    mermaidInitialized = true;
  } catch (err) {
    console.error("[MarkdownViewer] Failed to initialize Mermaid:", err);
  }
}

// Global cache for rendered Mermaid SVGs & parse errors: code -> { svg?: string; error?: string }
const mermaidRenderCache = new Map<string, { svg?: string; error?: string }>();
const mermaidPendingRenders = new Set<string>();

function setMermaidCache(key: string, value: { svg?: string; error?: string }) {
  if (mermaidRenderCache.size >= 500) {
    const oldestKey = mermaidRenderCache.keys().next().value;
    if (oldestKey) mermaidRenderCache.delete(oldestKey);
  }
  mermaidRenderCache.set(key, value);
}

// Extract all unique mermaid code blocks from markdown AST
function extractMermaidBlocks(content: string): string[] {
  if (!content || !content.toLowerCase().includes("mermaid")) return [];
  try {
    const lexer = new Marked();
    const tokens = lexer.lexer(content);
    const blocks: string[] = [];
    const walk = (toks: any[]) => {
      for (const t of toks) {
        if (t.type === "code" && (t.lang || "").trim().toLowerCase() === "mermaid") {
          const code = (t.text || "").trim();
          if (code && !blocks.includes(code)) {
            blocks.push(code);
          }
        }
        if (t.tokens) walk(t.tokens);
        if (t.items) {
          for (const it of t.items) {
            if (it.tokens) walk(it.tokens);
          }
        }
      }
    };
    walk(tokens);
    return blocks;
  } catch {
    return [];
  }
}

interface MarkdownViewerProps {
  tab: EditorTab;
  readOnly?: boolean;
}

interface HeadingItem {
  id: string;
  text: string;
  depth: number;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\u4e00-\u9fa5\- ]+/g, "")
    .replace(/\s+/g, "-");
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function sanitizeHref(rawHref?: string | null): string {
  if (!rawHref) return "#";
  const normalized = rawHref.replace(/[\x00-\x20\x7f]/g, "").trim();
  if (
    normalized.startsWith("#") ||
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../")
  ) {
    return normalized;
  }
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:")
  ) {
    return normalized;
  }
  return "#";
}

function sanitizeMermaidSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["foreignObject", "style"],
    FORBID_TAGS: ["script", "iframe", "object", "embed"],
  });
}

const alertConfig: Record<
  string,
  {
    border: string;
    bg: string;
    text: string;
    title: string;
    iconSvg: string;
  }
> = {
  NOTE: {
    border: "border-sky-500",
    bg: "bg-sky-950/25",
    text: "text-sky-300",
    title: "Note",
    iconSvg: `<svg class="w-4 h-4 text-sky-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`,
  },
  TIP: {
    border: "border-emerald-500",
    bg: "bg-emerald-950/25",
    text: "text-emerald-300",
    title: "Tip",
    iconSvg: `<svg class="w-4 h-4 text-emerald-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>`,
  },
  IMPORTANT: {
    border: "border-purple-500",
    bg: "bg-purple-950/25",
    text: "text-purple-300",
    title: "Important",
    iconSvg: `<svg class="w-4 h-4 text-purple-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>`,
  },
  WARNING: {
    border: "border-amber-500",
    bg: "bg-amber-950/25",
    text: "text-amber-300",
    title: "Warning",
    iconSvg: `<svg class="w-4 h-4 text-amber-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  },
  CAUTION: {
    border: "border-rose-500",
    bg: "bg-rose-950/25",
    text: "text-rose-300",
    title: "Caution",
    iconSvg: `<svg class="w-4 h-4 text-rose-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m14.5 9-5 5"/><path d="m9.5 9 5 5"/></svg>`,
  },
};

// Global bounded scroll position cache for markdown tabs (keyed by `${serverId}::${path}`)
const MAX_SCROLL_CACHE = 50;
const markdownScrollCache = new Map<string, number>();

function setMarkdownScrollCache(key: string, val: number) {
  if (markdownScrollCache.has(key)) {
    markdownScrollCache.delete(key);
  } else if (markdownScrollCache.size >= MAX_SCROLL_CACHE) {
    const oldest = markdownScrollCache.keys().next().value;
    if (oldest !== undefined) markdownScrollCache.delete(oldest);
  }
  markdownScrollCache.set(key, val);
}

function clearSearchMarks(root: HTMLElement | null) {
  if (!root) return;
  const marks = root.querySelectorAll("mark.md-search-highlight");
  if (marks.length === 0) return;
  const parents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parents.add(parent);
    parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
  });
  parents.forEach((parent) => parent.normalize());
}

export const MarkdownViewer: React.FC<MarkdownViewerProps> = ({ tab }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const renderedRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const matchMarksRef = useRef<HTMLElement[]>([]);
  const [showToc, setShowToc] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string>("");
  const [mermaidVersion, setMermaidVersion] = useState(0);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isCaseSensitive, setIsCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  const currentMatchIndexRef = useRef(0);
  currentMatchIndexRef.current = currentMatchIndex;
  const shouldScrollOnHighlightRef = useRef(false);
  const { setMarkdownViewMode, saveActiveFile } = useEditorStore();

  const openSearch = React.useCallback(() => {
    shouldScrollOnHighlightRef.current = true;
    setIsSearchOpen(true);
    setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 10);
  }, []);

  const closeSearch = React.useCallback(() => {
    setIsSearchOpen(false);
    clearSearchMarks(renderedRef.current);
    matchMarksRef.current = [];
    setMatchCount(0);
    setCurrentMatchIndex(0);
  }, []);

  const goToMatch = React.useCallback((delta: number) => {
    const marks = matchMarksRef.current;
    if (marks.length === 0) return;
    setCurrentMatchIndex((prev) => {
      const next = (prev + delta + marks.length) % marks.length;
      marks.forEach((m, idx) => {
        if (idx === next) {
          m.classList.add("md-search-highlight-active");
        } else {
          m.classList.remove("md-search-highlight-active");
        }
      });
      marks[next]?.scrollIntoView({ behavior: "smooth", block: "center" });
      return next;
    });
  }, []);

  // Support Ctrl+S / Cmd+S save and Ctrl+F / Cmd+F document search in MarkdownViewer
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isMac = navigator.platform.toUpperCase().indexOf("MAC") >= 0;
      const modKey = isMac ? e.metaKey : e.ctrlKey;
      if (modKey && (e.key === "s" || e.key === "S")) {
        // Avoid duplicate save when CodeMirror in split mode already handled Mod-s
        const target = e.target as HTMLElement | null;
        if (target?.closest(".cm-editor")) return;
        e.preventDefault();
        saveActiveFile();
        return;
      }
      if (modKey && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F")) {
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(".cm-editor") ||
          target?.closest(".xterm") ||
          target?.closest("[data-terminal-container]") ||
          target?.closest("aside") ||
          document.querySelector(".fixed.inset-0")
        ) {
          return;
        }
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === "Escape" && isSearchOpen) {
        const target = e.target as HTMLElement | null;
        if (target === searchInputRef.current || renderedRef.current?.contains(target)) {
          e.preventDefault();
          closeSearch();
        }
      }
    };

    const handleCustomOpenSearch = () => {
      if (tab.viewMode !== "split") {
        openSearch();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("remora:open-editor-search", handleCustomOpenSearch);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("remora:open-editor-search", handleCustomOpenSearch);
    };
  }, [saveActiveFile, openSearch, closeSearch, isSearchOpen, tab.viewMode]);

  // Debounce content updates slightly so typing in Split mode stays smooth at 60fps
  const [debouncedContent, setDebouncedContent] = useState(tab.content);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedContent(tab.content);
    }, 60);
    return () => clearTimeout(timer);
  }, [tab.content]);

  // Extract outline headings using marked.lexer
  const headings = useMemo<HeadingItem[]>(() => {
    try {
      const markedInstance = new Marked();
      const tokens = markedInstance.lexer(debouncedContent || "");
      const items: HeadingItem[] = [];
      for (const t of tokens) {
        if (t.type === "heading" && t.depth <= 3) {
          const rawText = (t.text || "").trim();
          items.push({
            id: slugify((t.raw || "").replace(/^[#\s]+/, "").trim()),
            text: rawText,
            depth: t.depth,
          });
        }
      }
      return items;
    } catch {
      return [];
    }
  }, [debouncedContent]);

  // Document statistics
  const stats = useMemo(() => {
    const raw = debouncedContent || "";
    const lines = raw.split("\n").length;
    const cjkChars = (raw.match(/[\u4e00-\u9fa5]/g) || []).length;
    const words = (raw.replace(/[\u4e00-\u9fa5]/g, " ").match(/\b\w+\b/g) || []).length;
    const totalCount = words + cjkChars;
    const readTimeMinutes = Math.max(1, Math.ceil(totalCount / 220));
    return {
      lines,
      words: totalCount,
      readTime: readTimeMinutes,
    };
  }, [debouncedContent]);

  // Render HTML using customized Marked parser
  const htmlContent = useMemo(() => {
    try {
      let mermaidBlockSeq = 0;
      const marked = new Marked({
        gfm: true,
        breaks: true,
      });

      marked.use({
        renderer: {
          // Syntax-highlighted code blocks with language badge and copy button
          code({ text, lang }: { text: string; lang?: string }) {
            const rawText = text ?? "";
            const rawLang = (lang || "").trim();
            let highlighted = "";
            if (rawLang && hljs.getLanguage(rawLang)) {
              try {
                highlighted = hljs.highlight(rawText, { language: rawLang }).value;
              } catch {
                highlighted = escapeHtml(rawText);
              }
            } else {
              highlighted = escapeHtml(rawText);
            }

            const langLabel = rawLang ? rawLang.toUpperCase() : "CODE";
            const encoded = encodeURIComponent(rawText);

            if (rawLang.toLowerCase() === "mermaid") {
              const blockId = `mmd-${mermaidBlockSeq++}`;
              const trimmedCode = rawText.trim();
              const cached = mermaidRenderCache.get(trimmedCode);

              let chartInnerHtml = "";
              let isSourceExpanded = false;

              if (cached?.svg) {
                chartInnerHtml = cached.svg;
              } else if (cached?.error) {
                isSourceExpanded = true;
                chartInnerHtml = `
                  <div class="w-full p-3 bg-rose-950/30 border border-rose-800/40 rounded text-xs text-rose-300 select-text">
                    <div class="flex items-center gap-1.5 font-semibold text-rose-400 mb-1">
                      <svg class="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                      <span>Mermaid 图表解析错误</span>
                    </div>
                    <pre class="font-mono text-[11px] whitespace-pre-wrap text-rose-300/80 mb-2 overflow-x-auto">${escapeHtml(cached.error)}</pre>
                    <div class="text-[11px] text-vscode-textMuted">已自动展开下方源码供参考与修正</div>
                  </div>
                `;
              } else {
                chartInnerHtml = `
                  <div class="flex items-center gap-2 text-vscode-textMuted text-xs font-mono py-4">
                    <svg class="w-4 h-4 animate-spin text-vscode-activityBarActive" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>
                    <span>渲染图表中...</span>
                  </div>
                `;
              }

              return `<div class="mermaid-block-wrapper my-4 rounded-lg overflow-hidden border border-vscode-border/80 bg-[#161b22] shadow-sm" data-block-id="${blockId}">
                <div class="mermaid-block-header flex items-center justify-between px-3.5 py-1.5 bg-[#1c2128] border-b border-vscode-border/50 text-xs select-none">
                  <div class="flex items-center gap-1.5 font-mono text-[11px] text-vscode-textMuted">
                    <span class="w-2 h-2 rounded-full ${cached?.error ? "bg-rose-400 shadow-rose-400/50" : "bg-emerald-400 shadow-emerald-400/50"} inline-block shadow-xs"></span>
                    <span class="font-medium text-vscode-textBright/90">MERMAID</span>
                    <span class="text-[10px] text-vscode-textMuted/70 ml-0.5">DIAGRAM</span>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <button class="toggle-mermaid-btn flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10 transition-colors cursor-pointer select-none ${isSourceExpanded ? "bg-white/10 text-vscode-textBright" : ""}" data-block="${blockId}" title="展开或收起源码">
                      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>
                      <span class="toggle-text">${isSourceExpanded ? "隐藏源码" : "查看源码"}</span>
                    </button>
                    <button class="copy-code-btn flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10 transition-colors cursor-pointer select-none" data-code="${encoded}" title="复制 Mermaid 源码">
                      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                      <span>Copy</span>
                    </button>
                  </div>
                </div>
                <div class="mermaid-chart-area p-4 overflow-x-auto flex justify-center items-center bg-[#0d1117] min-h-[80px]" data-code="${encoded}">
                  ${cached?.svg ? `<!--REMORA_MMD_SVG:${encoded}-->` : chartInnerHtml}
                </div>
                <div class="mermaid-source-area ${isSourceExpanded ? "" : "hidden"} border-t border-vscode-border/50">
                  <pre class="p-4 overflow-x-auto text-[13px] font-mono leading-relaxed bg-[#161b22] m-0"><code class="hljs language-mermaid">${highlighted}</code></pre>
                </div>
              </div>`;
            }

            return `<div class="code-block-wrapper my-4 rounded-lg overflow-hidden border border-vscode-border/80 bg-[#161b22] shadow-sm">
              <div class="code-block-header flex items-center justify-between px-3.5 py-1.5 bg-[#1c2128] border-b border-vscode-border/50 text-xs select-none">
                <div class="flex items-center gap-1.5 font-mono text-[11px] text-vscode-textMuted">
                  <span class="w-2 h-2 rounded-full bg-vscode-activityBarActive/80 inline-block"></span>
                  <span class="font-medium text-vscode-textBright/90">${escapeHtml(langLabel)}</span>
                </div>
                <button class="copy-code-btn flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-vscode-textMuted hover:text-vscode-textBright hover:bg-white/10 transition-colors cursor-pointer select-none" data-code="${encoded}">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                  <span>Copy</span>
                </button>
              </div>
              <pre class="p-4 overflow-x-auto text-[13px] font-mono leading-relaxed bg-[#161b22] m-0"><code class="hljs ${rawLang ? `language-${escapeHtml(rawLang)}` : ""}">${highlighted}</code></pre>
            </div>`;
          },

          // GitHub-style Alerts callout renderer (> [!NOTE], > [!TIP], etc.)
          blockquote(token: any) {
            const rawText = token.text || "";
            const match = rawText.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*\n)?([\s\S]*)$/i);
            if (match) {
              const type = match[1].toUpperCase();
              const cfg = alertConfig[type] || alertConfig.NOTE;

              // Remove the [!TYPE] marker from the first token's text
              if (token.tokens && token.tokens[0] && token.tokens[0].tokens && token.tokens[0].tokens[0]) {
                token.tokens[0].tokens[0].text = (token.tokens[0].tokens[0].text || "").replace(
                  /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i,
                  ""
                );
              }
              const bodyHtml = this.parser.parse(token.tokens || []);

              return `<div class="markdown-alert markdown-alert-${type.toLowerCase()} border-l-4 ${cfg.border} ${cfg.bg} my-4 p-3.5 rounded-r shadow-xs">
                <div class="flex items-center gap-2 font-semibold text-xs mb-1.5 uppercase tracking-wider ${cfg.text}">
                  ${cfg.iconSvg}
                  <span>${cfg.title}</span>
                </div>
                <div class="text-[13.5px] leading-relaxed text-[#c9d1d9] pl-6">${bodyHtml}</div>
              </div>`;
            }

            return `<blockquote>${this.parser.parse(token.tokens || [])}</blockquote>`;
          },

          // Slugified anchor headings
          heading(token: any) {
            const depth = token.depth || 1;
            const id = slugify((token.raw || "").replace(/^[#\s]+/, "").trim());
            const inlineHtml = this.parser.parseInline(token.tokens || []);
            return `<h${depth} id="${id}" class="heading-anchor group flex items-center gap-2">
              <span>${inlineHtml}</span>
              <a href="#${id}" class="opacity-0 group-hover:opacity-100 text-vscode-textMuted hover:text-vscode-activityBarActive transition-opacity text-sm font-normal select-none" title="Direct link to this section">#</a>
            </h${depth}>`;
          },

          // External vs Anchor Links
          link(token: any) {
            const href = sanitizeHref(token.href);
            const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
            const text = this.parser.parseInline(token.tokens || []);
            const isExternal = href.startsWith("http://") || href.startsWith("https://");
            return `<a href="${escapeHtml(href)}"${title}${isExternal ? ' class="external-link" target="_blank" rel="noopener noreferrer"' : ""}>${text}</a>`;
          },

          // Table with responsive horizontal scroll wrapper
          table(token: any) {
            let defaultTable = "";
            try {
              defaultTable = Renderer.prototype.table.call(this, token);
            } catch {
              defaultTable = "";
            }
            return `<div class="table-wrapper my-4 overflow-x-auto rounded-lg border border-vscode-border/70 shadow-xs">${defaultTable}</div>`;
          },
        },
      });

      const rawHtml = marked.parse(debouncedContent || "") as string;
      const sanitizedHtml = DOMPurify.sanitize(rawHtml, {
        USE_PROFILES: { html: true, svg: true },
        ADD_ATTR: ["target", "rel", "data-code", "data-block", "data-block-id"],
        FORBID_TAGS: [
          "script",
          "style",
          "iframe",
          "object",
          "embed",
          "form",
          "textarea",
          "select",
          "base",
          "meta",
          "link",
        ],
        ALLOW_DATA_ATTR: false,
      });

      // Hydrate cached Mermaid SVG blocks generated under strict mode
      return sanitizedHtml.replace(/<!--REMORA_MMD_SVG:([^>]+?)-->/g, (_m, enc) => {
        try {
          const code = decodeURIComponent(enc).trim();
          const cached = mermaidRenderCache.get(code);
          if (cached?.svg) {
            return sanitizeMermaidSvg(cached.svg);
          }
        } catch {}
        return "";
      });
    } catch (err) {
      console.error("[MarkdownViewer] Parse error:", err);
      return `<div class="p-4 text-rose-300 bg-rose-950/30 border border-rose-800/40 rounded-lg my-4">
        <p class="font-semibold mb-1 text-xs">Markdown 渲染异常 (Render fallback to raw content):</p>
        <pre class="whitespace-pre-wrap font-mono text-xs text-vscode-text select-text">${escapeHtml(debouncedContent || "")}</pre>
      </div>`;
    }
  }, [debouncedContent, mermaidVersion]);

  // Restore scroll position on mount
  useEffect(() => {
    const tabKey = getTabKey(tab.serverId, tab.path);
    const savedTop = markdownScrollCache.get(tabKey);
    if (savedTop !== undefined && containerRef.current) {
      containerRef.current.scrollTop = savedTop;
    }

    const container = containerRef.current;
    return () => {
      if (container) {
        setMarkdownScrollCache(tabKey, container.scrollTop);
      }
    };
  }, [tab.serverId, tab.path]);

  // Render Mermaid diagrams asynchronously via cache-first architecture with 4s circuit breaker
  useEffect(() => {
    const rawContent = debouncedContent || "";
    const blocks = extractMermaidBlocks(rawContent);
    if (blocks.length === 0) return;

    // Filter out blocks that are already cached or currently pending
    const uncachedBlocks = blocks.filter(
      (code) => !mermaidRenderCache.has(code) && !mermaidPendingRenders.has(code)
    );
    if (uncachedBlocks.length === 0) return;

    initMermaid();
    let isMounted = true;

    // Mark as pending
    uncachedBlocks.forEach((code) => mermaidPendingRenders.add(code));

    const renderBatch = async () => {
      let anyRendered = false;

      for (const code of uncachedBlocks) {
        if (!isMounted) break;

        const uniqueSuffix = Math.random().toString(36).slice(2, 9);
        const renderId = `mermaid-render-${uniqueSuffix}`;

        try {
          let timer: any;
          const timeoutPromise = new Promise<{ svg: string }>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error("Mermaid 渲染超时 (4s Timeout Circuit Breaker)"));
            }, 4000);
          });

          const { svg } = await Promise.race([
            mermaid.render(renderId, code),
            timeoutPromise,
          ]);
          clearTimeout(timer);

          setMermaidCache(code, { svg });
          anyRendered = true;
        } catch (err: any) {
          const errMsg = err?.message || String(err);
          console.warn("[MarkdownViewer] Mermaid rendering error:", errMsg);
          setMermaidCache(code, { error: errMsg });
          anyRendered = true;
        } finally {
          mermaidPendingRenders.delete(code);

          // Clean up any leaked DOM elements created by Mermaid on document.body
          try {
            const leaked = document.getElementById("d" + renderId) || document.getElementById(renderId);
            if (leaked) leaked.remove();
            const orphanElements = document.querySelectorAll(`[id^="dmermaid-render-"]`);
            orphanElements.forEach((el) => el.remove());
          } catch {
            // ignore DOM cleanup error
          }
        }
      }

      if (isMounted && anyRendered) {
        setMermaidVersion((v) => v + 1);
      }
    };

    renderBatch();

    return () => {
      isMounted = false;
    };
  }, [debouncedContent]);

  // Highlight search matches safely in rendered Markdown DOM
  useEffect(() => {
    const root = renderedRef.current;
    if (!root) return;

    clearSearchMarks(root);
    matchMarksRef.current = [];

    const trimmed = searchQuery.trim();
    if (!isSearchOpen || !trimmed) {
      setMatchCount(0);
      setCurrentMatchIndex(0);
      return;
    }

    const needle = isCaseSensitive ? searchQuery : searchQuery.toLowerCase();
    if (!needle) {
      setMatchCount(0);
      setCurrentMatchIndex(0);
      return;
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (
          parent.closest(
            "svg, style, script, .mermaid-chart-area, .mermaid-block-header, .code-block-header, .hidden, .copy-code-btn, .toggle-mermaid-btn"
          )
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      textNodes.push(current as Text);
      current = walker.nextNode();
    }

    const marks: HTMLElement[] = [];
    const MAX_MARKS = 2000;

    for (const textNode of textNodes) {
      if (marks.length >= MAX_MARKS) break;
      const rawText = textNode.nodeValue || "";
      const haystack = isCaseSensitive ? rawText : rawText.toLowerCase();
      let pos = haystack.indexOf(needle);
      if (pos === -1) continue;

      const fragment = document.createDocumentFragment();
      let lastIdx = 0;

      while (pos !== -1 && marks.length < MAX_MARKS) {
        if (pos > lastIdx) {
          fragment.appendChild(document.createTextNode(rawText.slice(lastIdx, pos)));
        }
        const mark = document.createElement("mark");
        mark.className = "md-search-highlight";
        mark.textContent = rawText.slice(pos, pos + needle.length);
        fragment.appendChild(mark);
        marks.push(mark);

        lastIdx = pos + needle.length;
        pos = haystack.indexOf(needle, lastIdx);
      }

      if (lastIdx < rawText.length) {
        fragment.appendChild(document.createTextNode(rawText.slice(lastIdx)));
      }
      textNode.parentNode?.replaceChild(fragment, textNode);
    }

    matchMarksRef.current = marks;
    setMatchCount(marks.length);

    if (marks.length > 0) {
      const targetIdx = shouldScrollOnHighlightRef.current
        ? 0
        : Math.min(currentMatchIndexRef.current, marks.length - 1);
      setCurrentMatchIndex(targetIdx);
      marks[targetIdx]?.classList.add("md-search-highlight-active");
      if (shouldScrollOnHighlightRef.current) {
        marks[targetIdx]?.scrollIntoView({ behavior: "smooth", block: "center" });
        shouldScrollOnHighlightRef.current = false;
      }
    } else {
      setCurrentMatchIndex(0);
      shouldScrollOnHighlightRef.current = false;
    }
  }, [htmlContent, isSearchOpen, searchQuery, isCaseSensitive]);

  // Handle click delegation (Copy Code, Toggle Mermaid, Anchor scroll, External links)
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    // 1. Copy Code Button
    const copyBtn = target.closest(".copy-code-btn") as HTMLElement;
    if (copyBtn) {
      const encoded = copyBtn.getAttribute("data-code");
      if (encoded) {
        const code = decodeURIComponent(encoded);
        copyTextToClipboard(code).then(() => {
          const originalHtml = copyBtn.innerHTML;
          copyBtn.innerHTML = `<svg class="w-3.5 h-3.5 text-emerald-400 inline mr-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg><span class="text-emerald-400 font-medium">Copied!</span>`;
          setTimeout(() => {
            copyBtn.innerHTML = originalHtml;
          }, 2000);
        });
      }
      return;
    }

    // 2. Toggle Mermaid Source / Chart View
    const toggleMermaidBtn = target.closest(".toggle-mermaid-btn") as HTMLElement;
    if (toggleMermaidBtn) {
      const wrapper = toggleMermaidBtn.closest(".mermaid-block-wrapper");
      if (wrapper) {
        const sourceArea = wrapper.querySelector(".mermaid-source-area");
        const toggleText = toggleMermaidBtn.querySelector(".toggle-text");
        if (sourceArea) {
          const isHidden = sourceArea.classList.contains("hidden");
          if (isHidden) {
            sourceArea.classList.remove("hidden");
            if (toggleText) toggleText.textContent = "隐藏源码";
            toggleMermaidBtn.classList.add("bg-white/10", "text-vscode-textBright");
          } else {
            sourceArea.classList.add("hidden");
            if (toggleText) toggleText.textContent = "查看源码";
            toggleMermaidBtn.classList.remove("bg-white/10", "text-vscode-textBright");
          }
        }
      }
      return;
    }

    // 2. Link Navigation
    const anchor = target.closest("a") as HTMLAnchorElement;
    if (anchor && anchor.href) {
      const href = anchor.getAttribute("href");
      if (!href) return;

      if (href.startsWith("#")) {
        e.preventDefault();
        const id = href.slice(1);
        const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
        const headingElement = containerRef.current?.querySelector(`#${escapedId}`);
        if (headingElement) {
          headingElement.scrollIntoView({ behavior: "smooth", block: "start" });
          setActiveHeadingId(id);
        }
      } else if (href.startsWith("http://") || href.startsWith("https://") || href.startsWith("mailto:")) {
        e.preventDefault();
        try {
          import("@tauri-apps/plugin-opener").then(({ openUrl }) => {
            openUrl(href).catch(() => window.open(href, "_blank", "noopener,noreferrer"));
          });
        } catch {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      }
    }
  };

  const scrollToHeading = (id: string) => {
    const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
    const headingElement = containerRef.current?.querySelector(`#${escapedId}`);
    if (headingElement) {
      headingElement.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveHeadingId(id);
    }
  };

  return (
    <div className="w-full h-full flex flex-col relative overflow-hidden bg-vscode-bg select-text">
      {/* Scoped Custom Markdown CSS */}
      <style>{`
        .markdown-rendered {
          color: #c9d1d9;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
          line-height: 1.68;
          font-size: 14px;
          word-wrap: break-word;
        }
        .markdown-rendered h1,
        .markdown-rendered h2,
        .markdown-rendered h3,
        .markdown-rendered h4,
        .markdown-rendered h5,
        .markdown-rendered h6 {
          margin-top: 24px;
          margin-bottom: 12px;
          font-weight: 600;
          line-height: 1.35;
          color: #f0f6fc;
        }
        .markdown-rendered h1 {
          font-size: 1.85rem;
          padding-bottom: 0.4rem;
          border-bottom: 1px solid rgba(255, 255, 255, 0.12);
          margin-top: 0.5rem;
        }
        .markdown-rendered h2 {
          font-size: 1.4rem;
          padding-bottom: 0.3rem;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          margin-top: 2rem;
        }
        .markdown-rendered h3 {
          font-size: 1.15rem;
          margin-top: 1.5rem;
        }
        .markdown-rendered h4 {
          font-size: 1rem;
        }
        .markdown-rendered p {
          margin-top: 0;
          margin-bottom: 16px;
          line-height: 1.72;
          color: #c9d1d9;
        }
        .markdown-rendered strong {
          color: #f0f6fc;
          font-weight: 600;
        }
        .markdown-rendered em {
          font-style: italic;
        }
        .markdown-rendered blockquote {
          margin: 16px 0;
          padding: 8px 16px;
          color: #8b949e;
          border-left: 0.25em solid #388bfd;
          background-color: rgba(56, 139, 253, 0.08);
          border-radius: 0 6px 6px 0;
        }
        .markdown-rendered ul,
        .markdown-rendered ol {
          margin-top: 0;
          margin-bottom: 16px;
          padding-left: 2em;
        }
        .markdown-rendered ul {
          list-style-type: disc;
        }
        .markdown-rendered ol {
          list-style-type: decimal;
        }
        .markdown-rendered li {
          margin-top: 4px;
          margin-bottom: 4px;
        }
        .markdown-rendered li > p {
          margin-top: 8px;
          margin-bottom: 8px;
        }
        .markdown-rendered code:not(pre code) {
          padding: 0.2em 0.45em;
          margin: 0 2px;
          font-size: 85%;
          white-space: break-spaces;
          background-color: rgba(110, 118, 129, 0.22);
          border: 1px solid rgba(255, 255, 255, 0.07);
          border-radius: 6px;
          font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
          color: #f0883e;
        }
        .markdown-rendered hr {
          height: 1px;
          padding: 0;
          margin: 24px 0;
          background-color: rgba(255, 255, 255, 0.12);
          border: 0;
        }
        .markdown-rendered a {
          color: #58a6ff;
          text-decoration: none;
        }
        .markdown-rendered a:hover {
          text-decoration: underline;
        }
        .markdown-rendered img {
          max-width: 100%;
          box-sizing: content-box;
          border-radius: 8px;
          margin: 16px 0;
          border: 1px solid rgba(255, 255, 255, 0.1);
        }
        .markdown-rendered table {
          border-spacing: 0;
          border-collapse: collapse;
          width: 100%;
          margin: 0;
          font-size: 13px;
        }
        .markdown-rendered th {
          font-weight: 600;
          background-color: #161b22;
          color: #f0f6fc;
          padding: 8px 14px;
          border: 1px solid #30363d;
        }
        .markdown-rendered td {
          padding: 8px 14px;
          border: 1px solid #30363d;
        }
        .markdown-rendered tr:nth-child(2n) {
          background-color: rgba(22, 27, 34, 0.5);
        }
        .markdown-rendered tr:hover {
          background-color: rgba(255, 255, 255, 0.03);
        }
        .markdown-rendered input[type="checkbox"] {
          margin-right: 6px;
          vertical-align: middle;
          accent-color: #1f6feb;
          cursor: pointer;
        }
        .mermaid-block-wrapper {
          border-color: rgba(255, 255, 255, 0.12);
        }
        .mermaid-chart-area svg {
          max-width: 100% !important;
          height: auto !important;
          display: block;
          margin: 0 auto;
        }
        .mermaid-chart-area svg text {
          font-family: inherit;
        }
        mark.md-search-highlight {
          background-color: rgba(250, 204, 21, 0.28);
          color: #fef08a;
          border-radius: 3px;
          padding: 0 1px;
          box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.4);
        }
        mark.md-search-highlight.md-search-highlight-active {
          background-color: #ea580c;
          color: #ffffff;
          font-weight: 600;
          box-shadow: 0 0 0 2px rgba(251, 146, 60, 0.85);
        }
      `}</style>

      {/* Viewer Floating Tools (Search, TOC Outline toggle & Edit Source) */}
      <div
        className={`absolute top-3 z-20 flex flex-col items-end gap-2 select-none animate-in fade-in duration-150 transition-all ${
          showToc ? "right-[276px]" : "right-5"
        }`}
      >
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => (isSearchOpen ? closeSearch() : openSearch())}
            className={`px-2.5 py-1 rounded-md text-xs flex items-center gap-1.5 border backdrop-blur-md transition-all shadow-sm cursor-pointer ${
              isSearchOpen
                ? "bg-vscode-activityBarActive text-white border-vscode-activityBarActive/80 font-medium"
                : "bg-vscode-sidebar/90 text-vscode-textBright border-vscode-border/90 hover:bg-vscode-hover hover:text-white"
            }`}
            title="在 Markdown 文档中搜索 (Ctrl+F)"
          >
            <Search className="w-3.5 h-3.5 text-sky-400" />
            <span className="text-[11px]">搜索</span>
          </button>

          {headings.length > 0 && (
            <button
              onClick={() => setShowToc(!showToc)}
              className={`px-2.5 py-1 rounded-md text-xs flex items-center gap-1.5 border backdrop-blur-md transition-all shadow-sm cursor-pointer ${
                showToc
                  ? "bg-vscode-activityBarActive text-white border-vscode-activityBarActive/80 font-medium"
                  : "bg-vscode-sidebar/85 text-vscode-text border-vscode-border/80 hover:bg-vscode-hover hover:text-white"
              }`}
              title="查看文档大纲 (Table of Contents)"
            >
              <ListTree className="w-3.5 h-3.5" />
              <span className="text-[11px]">大纲 ({headings.length})</span>
            </button>
          )}

          <button
            onClick={() => setMarkdownViewMode(tab.path, "source", tab.serverId)}
            className="px-2.5 py-1 rounded-md text-xs flex items-center gap-1.5 bg-vscode-sidebar/85 border border-vscode-border/80 text-vscode-text hover:bg-vscode-hover hover:text-white backdrop-blur-md transition-all shadow-sm cursor-pointer"
            title="切换至编辑模式 (Ctrl+E)"
          >
            <PenLine className="w-3.5 h-3.5 text-sky-400" />
            <span className="text-[11px]">编辑源码</span>
          </button>
        </div>

        {/* Prominent In-Document Search Bar */}
        {isSearchOpen && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#252526]/95 border border-vscode-activityBarActive/70 shadow-2xl backdrop-blur-md w-[min(380px,calc(100vw-2.5rem))] animate-in fade-in slide-in-from-top-2 duration-150">
            <Search className="w-4 h-4 text-vscode-activityBarActive flex-shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                shouldScrollOnHighlightRef.current = true;
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  goToMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeSearch();
                }
              }}
              placeholder="搜索文档内容 (Enter 下一个)..."
              className="flex-1 min-w-0 h-7 bg-[#141414] border border-vscode-border focus:border-vscode-activityBarActive rounded-md px-2.5 text-[13px] text-vscode-textBright placeholder-vscode-textMuted/70 outline-hidden transition-colors"
            />

            <button
              type="button"
              onClick={() => {
                shouldScrollOnHighlightRef.current = true;
                setIsCaseSensitive((v) => !v);
              }}
              title="区分大小写"
              className={`px-1.5 h-7 rounded text-xs font-mono transition-colors cursor-pointer flex-shrink-0 ${
                isCaseSensitive
                  ? "bg-vscode-activityBarActive text-white font-bold"
                  : "text-vscode-textMuted hover:text-white hover:bg-white/10"
              }`}
            >
              Aa
            </button>

            <span
              className={`text-xs font-mono px-1.5 min-w-[46px] text-center flex-shrink-0 ${
                searchQuery.trim() && matchCount === 0
                  ? "text-rose-400 font-medium"
                  : "text-vscode-textMuted"
              }`}
            >
              {searchQuery.trim()
                ? matchCount > 0
                  ? `${currentMatchIndex + 1}/${matchCount}`
                  : "0/0"
                : ""}
            </span>

            <button
              type="button"
              onClick={() => goToMatch(-1)}
              disabled={matchCount === 0}
              title="上一个匹配 (Shift+Enter)"
              className="p-1 rounded hover:bg-white/10 text-vscode-textBright disabled:opacity-30 cursor-pointer transition-colors"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => goToMatch(1)}
              disabled={matchCount === 0}
              title="下一个匹配 (Enter)"
              className="p-1 rounded hover:bg-white/10 text-vscode-textBright disabled:opacity-30 cursor-pointer transition-colors"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={closeSearch}
              title="关闭搜索 (Esc)"
              className="p-1 rounded hover:bg-white/10 text-vscode-textMuted hover:text-white cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Main Content Layout with optional TOC outline sidebar */}
      <div className="flex-1 flex min-h-0 min-w-0 relative">
        {/* Rendered HTML Container */}
        <div
          ref={containerRef}
          onClick={handleClick}
          className="flex-1 overflow-y-auto overflow-x-hidden p-6 sm:p-10 scrollbar-thin scrollbar-thumb-vscode-border"
        >
          <div className="max-w-4xl mx-auto pb-16">
            <div
              ref={renderedRef}
              className="markdown-rendered"
              dangerouslySetInnerHTML={{ __html: htmlContent as string }}
            />
          </div>
        </div>

        {/* Outline / TOC Drawer */}
        {showToc && headings.length > 0 && (
          <div className="w-64 border-l border-vscode-border/80 bg-vscode-sidebar/95 flex flex-col flex-shrink-0 z-10 select-none animate-in slide-in-from-right-4 duration-200">
            <div className="h-9 px-3 border-b border-vscode-border/70 flex items-center justify-between text-xs text-vscode-textBright font-medium">
              <div className="flex items-center gap-1.5">
                <ListTree className="w-3.5 h-3.5 text-vscode-activityBarActive" />
                <span>文档大纲</span>
              </div>
              <button
                onClick={() => setShowToc(false)}
                className="p-1 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white transition-colors"
                title="关闭大纲"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 scrollbar-thin">
              {headings.map((h, i) => {
                const isActive = activeHeadingId === h.id;
                return (
                  <button
                    key={`${h.id}-${i}`}
                    onClick={() => scrollToHeading(h.id)}
                    className={`w-full text-left px-2 py-1 rounded transition-colors truncate block text-xs ${
                      isActive
                        ? "bg-vscode-activityBarActive/20 text-vscode-activityBarActive font-medium"
                        : "text-vscode-text hover:bg-vscode-hover hover:text-white"
                    } ${
                      h.depth === 1
                        ? "font-medium"
                        : h.depth === 2
                        ? "pl-4 text-[11.5px] opacity-90"
                        : "pl-6 text-[11px] opacity-75"
                    }`}
                    title={h.text}
                  >
                    {h.text}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Reading Mode Bottom Status Bar */}
      <div className="h-6 px-3 bg-vscode-sidebar/95 border-t border-vscode-border/60 flex items-center justify-between text-[11px] text-vscode-textMuted select-none flex-shrink-0">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <Clock className="w-3 h-3 text-sky-400" />
            预计阅读 {stats.readTime} 分钟
          </span>
          <span className="opacity-40">|</span>
          <span className="flex items-center gap-1">
            <FileText className="w-3 h-3 text-emerald-400" />
            {stats.words} 字 · {stats.lines} 行
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] text-vscode-textMuted/70">
            按 <kbd className="px-1 py-0.2 bg-vscode-border/60 rounded font-mono text-[9px] text-vscode-textBright">Ctrl+F</kbd> 搜索 ·{" "}
            <kbd className="px-1 py-0.2 bg-vscode-border/60 rounded font-mono text-[9px] text-vscode-textBright">Ctrl+E</kbd> 切换编辑
          </span>
        </div>
      </div>
    </div>
  );
};
