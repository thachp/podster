import { describe, expect, it } from "vitest";
import type { RootContent } from "hast";
import { LONG_RUN_CHARS, RUN_BREAK_EVERY, RunBreaker, longRunPieces } from "./long-runs";
import { parseBody } from "./parse";

const textOf = (nodes: RootContent[]): string => nodes.map((node) => (node.type === "text" ? node.value : node.type === "element" ? textOf(node.children as RootContent[]) : "")).join("");
const wbrsIn = (nodes: RootContent[]): number => nodes.reduce((sum, node) => sum + (node.type === "element" ? (node.tagName === "wbr" ? 1 : wbrsIn(node.children as RootContent[])) : 0), 0);

describe("longRunPieces", () => {
  it("leaves ordinary text alone, words up to the limit included", () => {
    expect(longRunPieces("A short message with words")).toEqual(["A short message with words"]);
    const words = `${"a".repeat(LONG_RUN_CHARS)} ${"b".repeat(LONG_RUN_CHARS)}`;
    expect(longRunPieces(words)).toEqual([words]);
  });

  it("breaks a long run after LONG_RUN_CHARS, then every RUN_BREAK_EVERY, and keeps every character", () => {
    const text = `before ${"ع".repeat(8192)} after`;
    const pieces = longRunPieces(text);
    expect(pieces.join("")).toBe(text);
    expect(pieces.length).toBe(1 + Math.ceil((8192 - LONG_RUN_CHARS) / RUN_BREAK_EVERY));
    expect([...pieces[0]].length).toBe("before ".length + LONG_RUN_CHARS);
    expect(pieces.slice(1, -1).every((piece) => [...piece].length === RUN_BREAK_EVERY)).toBe(true);
  });

  it("never parts a mark or a joined sequence from what it belongs to", () => {
    const text = "بِ".repeat(200) + "👩‍💻".repeat(100) + "❤️".repeat(100);
    const pieces = longRunPieces(text);
    expect(pieces.length).toBeGreaterThan(10);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces.slice(1)) expect(piece).not.toMatch(/^[\p{M}‍︀-️]/u);
    for (const piece of pieces.slice(0, -1)) expect(piece.endsWith("‍")).toBe(false);
  });

  it("keeps a surrogate pair whole", () => {
    const pieces = longRunPieces("𝒜".repeat(200));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => !/^[\udc00-\udfff]/.test(piece) && !/[\ud800-\udbff]$/.test(piece))).toBe(true);
  });

  it("counts a run across pieces until it's ended", () => {
    const breaker = new RunBreaker();
    expect(breaker.cut("a".repeat(LONG_RUN_CHARS))).toHaveLength(1);
    expect(breaker.cut("bb")).toEqual(["", "bb"]);
    breaker.end();
    expect(breaker.cut("c".repeat(LONG_RUN_CHARS))).toHaveLength(1);
  });
});

describe("parseBody with long runs", () => {
  for (const [name, body] of [
    ["one text node", `x${"ع".repeat(8190)}`],
    ["the pieces the parser makes of `]`", "]".repeat(8190)],
  ] as const) {
    it(`breaks ${name}, and the text reads the same`, () => {
      const parsed = parseBody(body)!;
      expect(wbrsIn(parsed.tree.children)).toBeGreaterThan(100);
      expect(textOf(parsed.tree.children)).toBe(body);
    });
  }

  it("breaks a run of `**` that the parser makes elements of", () => {
    expect(wbrsIn(parseBody(`${"**".repeat(4095)}a${"**".repeat(4095)}`)!.tree.children)).toBeGreaterThan(100);
  });

  it("leaves ordinary Markdown as it was", () => {
    expect(wbrsIn(parseBody("Some **bold** text, a [link](https://example.com) and `code`.\n\n- a list")!.tree.children)).toBe(0);
  });
});
