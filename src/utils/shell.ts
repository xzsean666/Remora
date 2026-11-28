/**
 * POSIX single-quote wrapper preventing $, backticks, subshells $(...),
 * and trailing backslashes from being evaluated inside double quotes.
 */
export function shellQuote(arg: string): string {
  const cleaned = arg.replace(/\0/g, "");
  return `'${cleaned.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quotes a remote directory/file path while safely preserving leading `~` or `~/` expansion.
 */
export function shellQuotePath(path: string): string {
  const cleaned = path.replace(/[\0\r\n]/g, "").trim();
  if (cleaned === "~") {
    return `"$HOME"`;
  }
  if (cleaned.startsWith("~/")) {
    return `"$HOME"/${shellQuote(cleaned.slice(2))}`;
  }
  return shellQuote(cleaned);
}
