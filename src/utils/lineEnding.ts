export type LineEnding = "LF" | "CRLF";

/**
 * Detects dominant line ending in text. Returns "CRLF" if `\r\n` appears more frequently
 * or exclusively compared to bare `\n`; otherwise returns "LF".
 */
export function detectLineEnding(text: string): LineEnding {
  if (!text) return "LF";
  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      if (i > 0 && text[i - 1] === "\r") {
        crlfCount++;
      } else {
        lfOnlyCount++;
      }
    }
  }
  return crlfCount > 0 && crlfCount >= lfOnlyCount ? "CRLF" : "LF";
}

/**
 * Normalizes all line endings in `text` to the requested target ("LF" or "CRLF").
 */
export function convertLineEnding(text: string, target: LineEnding): string {
  const lf = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return target === "CRLF" ? lf.replace(/\n/g, "\r\n") : lf;
}

/**
 * Strips trailing spaces and tabs from every line while preserving line breaks.
 */
export function trimTrailingWhitespace(text: string): string {
  return text.replace(/[ \t]+(?=\r?\n|$)/g, "");
}
