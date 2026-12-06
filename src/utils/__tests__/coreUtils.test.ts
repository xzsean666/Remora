import { describe, expect, it } from "vitest";
import { parseSshCommand, tokenizeCommandLine } from "../sshParser";
import {
  convertLineEnding,
  detectLineEnding,
  trimTrailingWhitespace,
} from "../lineEnding";
import { extractSymbolsFromText } from "../outline";
import { shellQuote, shellQuotePath } from "../shell";
import { formatErrorMessage } from "../tauriBridge";

describe("sshParser", () => {
  it("parses standard ssh command with -i, -p, user@host", () => {
    const res = parseSshCommand('ssh -i "/path with space/id_ed25519" -p 2222 deploy@10.0.0.5');
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      host: "10.0.0.5",
      port: 2222,
      username: "deploy",
      keyPath: "/path with space/id_ed25519",
      authType: "private_key",
      name: "deploy@10.0.0.5:2222",
    });
  });

  it("parses -J and -o ProxyJump options", () => {
    const res1 = parseSshCommand("ssh -J ops@bastion.internal:2222 root@10.1.2.3");
    expect(res1.success).toBe(true);
    expect(res1.data?.jumpHost).toBe("ops@bastion.internal:2222");
    expect(res1.data?.host).toBe("10.1.2.3");

    const res2 = parseSshCommand("ssh -o Port=2202 -o ProxyJump=jump.example.com user@target");
    expect(res2.success).toBe(true);
    expect(res2.data?.port).toBe(2202);
    expect(res2.data?.jumpHost).toBe("jump.example.com");
  });

  it("ignores -o ProxyJump=none and handles IPv6 bracket hosts", () => {
    const res = parseSshCommand("ssh -o ProxyJump=none admin@[::1]:2022");
    expect(res.success).toBe(true);
    expect(res.data?.jumpHost).toBe("");
    expect(res.data?.host).toBe("::1");
    expect(res.data?.port).toBe(2022);
    expect(res.data?.username).toBe("admin");
  });

  it("rejects empty or hostless commands", () => {
    expect(parseSshCommand("   ").success).toBe(false);
    expect(parseSshCommand("ssh -p 22").success).toBe(false);
    expect(tokenizeCommandLine(`ssh -i 'a b' host`)).toEqual(["ssh", "-i", "a b", "host"]);
  });
});

describe("lineEnding", () => {
  it("detects LF vs CRLF accurately", () => {
    expect(detectLineEnding("")).toBe("LF");
    expect(detectLineEnding("a\nb\nc\n")).toBe("LF");
    expect(detectLineEnding("a\r\nb\r\nc\r\n")).toBe("CRLF");
    expect(detectLineEnding("a\r\nb\nc\n")).toBe("LF");
  });

  it("converts line endings and trims trailing whitespace", () => {
    expect(convertLineEnding("a\r\nb\rc\n", "LF")).toBe("a\nb\nc\n");
    expect(convertLineEnding("a\nb\r\nc", "CRLF")).toBe("a\r\nb\r\nc");
    expect(trimTrailingWhitespace("foo   \t\nbar \r\nbaz  ")).toBe("foo\nbar\r\nbaz");
  });
});

describe("outline", () => {
  it("extracts headings from markdown", () => {
    const md = "# Title\n\nIntro\n## Setup Steps\n```ts\n# not heading\n```\n### Usage\n";
    const items = extractSymbolsFromText(md, "/docs/README.md");
    expect(items.map((i) => ({ name: i.name, kind: i.kind, depth: i.depth, line: i.line }))).toEqual([
      { name: "Title", kind: "heading", depth: 1, line: 1 },
      { name: "Setup Steps", kind: "heading", depth: 2, line: 4 },
      { name: "Usage", kind: "heading", depth: 3, line: 8 },
    ]);
  });

  it("extracts functions, classes, and interfaces via CodeMirror/TS parser", () => {
    const ts = `
export interface UserProfile {
  id: string;
}

export class AuthService {
  enabled = true;
}

export const refreshSession = async () => true;

export async function connectRemote(host: string) {
  return host;
}
`;
    const items = extractSymbolsFromText(ts, "/src/auth.ts");
    const names = items.map((i) => i.name);
    expect(names).toContain("UserProfile");
    expect(names).toContain("AuthService");
    expect(names).toContain("refreshSession");
    expect(names).toContain("connectRemote");
  });
});

describe("shell quoting", () => {
  it("quotes arbitrary strings safely without $ expansion", () => {
    expect(shellQuote("hello $USER `id`")).toBe("'hello $USER `id`'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuotePath("~")).toBe(`"$HOME"`);
    expect(shellQuotePath("~/my project/dir")).toBe(`"$HOME"/'my project/dir'`);
  });
});

describe("formatErrorMessage", () => {
  it("formats strings, Errors, objects, and Rust Serde enums cleanly", () => {
    expect(formatErrorMessage(null)).toBe("Unknown error");
    expect(formatErrorMessage("  timeout  ")).toBe("timeout");
    expect(formatErrorMessage(new Error("broken pipe"))).toBe("broken pipe");
    expect(formatErrorMessage({ Connection: "refused" })).toBe("Connection error: refused");
    expect(formatErrorMessage({ message: "Conflict detected: mtime mismatch" })).toBe(
      "Conflict detected: mtime mismatch"
    );
  });
});
