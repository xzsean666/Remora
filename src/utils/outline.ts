import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";

export type SymbolKind =
  | "function"
  | "class"
  | "interface"
  | "struct"
  | "enum"
  | "method"
  | "heading"
  | "variable";

export interface SymbolOutlineItem {
  name: string;
  kind: SymbolKind;
  line: number;
  col: number;
  depth?: number;
}

const HEADING_EXTS = new Set([".md", ".markdown", ".mdx"]);

function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase();
  return Array.from(HEADING_EXTS).some((ext) => lower.endsWith(ext));
}

function mapNodeKind(nodeName: string): SymbolKind | null {
  switch (nodeName) {
    case "FunctionDeclaration":
    case "FunctionDefinition":
    case "FunctionItem":
    case "ArrowFunction":
      return "function";
    case "MethodDeclaration":
    case "MethodDefinition":
      return "method";
    case "ClassDeclaration":
    case "ClassDefinition":
      return "class";
    case "InterfaceDeclaration":
      return "interface";
    case "StructItem":
    case "StructDeclaration":
      return "struct";
    case "EnumItem":
    case "EnumDeclaration":
      return "enum";
    case "TypeAliasDeclaration":
    case "TypeItem":
      return "interface";
    case "ImplItem":
      return "class";
    default:
      return null;
  }
}

/**
 * Extracts symbols from an active CodeMirror 6 EditorState using its Lezer syntax tree.
 * Falls back to lightweight text extraction if no AST symbols are yielded.
 */
export function extractSymbolsFromCodeMirror(
  state: EditorState,
  filePath: string
): SymbolOutlineItem[] {
  const docText = state.doc.toString();
  if (isMarkdownPath(filePath)) {
    return extractSymbolsFromText(docText, filePath);
  }

  const results: SymbolOutlineItem[] = [];
  const seen = new Set<string>();
  const tree = syntaxTree(state);

  tree.iterate({
    enter(node) {
      const kind = mapNodeKind(node.name);
      if (!kind) return;

      // Locate identifier child node for a clean symbol name
      let name = "";
      let child = node.node.firstChild;
      while (child) {
        const cn = child.name;
        if (
          cn === "VariableDefinition" ||
          cn === "PropertyDefinition" ||
          cn === "TypeDefinition" ||
          cn === "Identifier" ||
          cn === "TypeIdentifier" ||
          cn === "PropertyName" ||
          cn === "Name"
        ) {
          const text = state.doc.sliceString(child.from, child.to).trim();
          if (text && text.length <= 80 && !text.includes("\n")) {
            name = text;
            break;
          }
        }
        child = child.nextSibling;
      }

      if (!name) return;
      const lineObj = state.doc.lineAt(node.from);
      const key = `${lineObj.number}:${name}`;
      if (seen.has(key)) return;
      seen.add(key);

      results.push({
        name,
        kind,
        line: lineObj.number,
        col: node.from - lineObj.from + 1,
      });
    },
  });

  if (results.length === 0) {
    return extractSymbolsFromText(docText, filePath);
  }
  return results;
}

/**
 * Regex/line-based symbol extraction for Markdown headings and common languages (Rust/TS/JS/Python/Go).
 */
export function extractSymbolsFromText(
  content: string,
  filePath: string
): SymbolOutlineItem[] {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  const items: SymbolOutlineItem[] = [];

  if (isMarkdownPath(filePath)) {
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
      if (m) {
        items.push({
          name: m[2].trim(),
          kind: "heading",
          line: i + 1,
          col: 1,
          depth: m[1].length,
        });
      }
    }
    return items;
  }

  const patterns: Array<{ re: RegExp; kind: SymbolKind }> = [
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: "function" },
    { re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: "function" },
    { re: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
    { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
    { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/, kind: "interface" },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][\w]*)/, kind: "function" },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][\w]*)/, kind: "struct" },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][\w]*)/, kind: "enum" },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][\w]*)/, kind: "interface" },
    { re: /^\s*impl(?:<[^>]+>)?\s+([A-Za-z_][\w:<>]*)/, kind: "class" },
    { re: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/, kind: "function" },
    { re: /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(/, kind: "function" },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { re, kind } of patterns) {
      const m = line.match(re);
      if (m && m[1]) {
        items.push({
          name: m[1],
          kind,
          line: i + 1,
          col: (line.indexOf(m[1]) >= 0 ? line.indexOf(m[1]) : 0) + 1,
        });
        break;
      }
    }
  }

  return items;
}
