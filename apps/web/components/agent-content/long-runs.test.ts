import { describe, expect, it } from "vitest";
import type { RootContent } from "hast";
import { ASCII_BREAK_EVERY, JOINED_RUN_MAX, LONG_RUN_CHARS, RUN_BREAK_EVERY, RunBreaker, longRunPieces } from "./long-runs";
import { parseBody } from "./parse";

const textOf = (nodes: RootContent[]): string => nodes.map((node) => (node.type === "text" ? node.value : node.type === "element" ? textOf(node.children as RootContent[]) : "")).join("");
const wbrsIn = (nodes: RootContent[]): number => nodes.reduce((sum, node) => sum + (node.type === "element" ? (node.tagName === "wbr" ? 1 : wbrsIn(node.children as RootContent[])) : 0), 0);

describe("longRunPieces", () => {
  it("leaves ordinary text alone, words up to the limit included", () => {
    expect(longRunPieces("A short message with words")).toEqual(["A short message with words"]);
    const words = `${"é".repeat(LONG_RUN_CHARS)} ${"ก".repeat(LONG_RUN_CHARS)}`;
    expect(longRunPieces(words)).toEqual([words]);
  });

  it("breaks a long run after LONG_RUN_CHARS, then every RUN_BREAK_EVERY, and keeps every character", () => {
    const text = `before ${"ก".repeat(8192)} after`;
    const pieces = longRunPieces(text);
    expect(pieces.join("")).toBe(text);
    expect(pieces.length).toBe(1 + Math.ceil((8192 - LONG_RUN_CHARS) / RUN_BREAK_EVERY));
    expect([...pieces[0]].length).toBe("before ".length + LONG_RUN_CHARS);
    expect(pieces.slice(1, -1).every((piece) => [...piece].length === RUN_BREAK_EVERY)).toBe(true);
  });

  it("never parts a mark or a joined sequence from what it belongs to", () => {
    const text = "कि".repeat(200) + "بِ".repeat(300) + "👩‍💻".repeat(100) + "❤️".repeat(100);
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

  it("breaks joined letters only where shapes stay, until JOINED_RUN_MAX of them have joined", () => {
    const word = "بتثجحخسشصضطظعغفقكلمنهي".repeat(10);
    expect(longRunPieces(word)).toEqual([word]);
    const pieces = longRunPieces("ع".repeat(8192));
    expect(pieces.length).toBeGreaterThan(8192 / JOINED_RUN_MAX - 2);
    expect(pieces.every((piece) => [...piece].length <= LONG_RUN_CHARS + JOINED_RUN_MAX)).toBe(true);
    // After an alef, which joins only the letter before it, the next letter starts a new shape, so the break waits for that.
    const mixed = longRunPieces("بسا".repeat(100));
    expect(mixed.length).toBeGreaterThan(5);
    expect(mixed.slice(0, -1).every((piece) => piece.endsWith("ا"))).toBe(true);
  });

  it("leaves an ASCII run up to ASCII_BREAK_EVERY alone", () => {
    for (const run of ["*".repeat(ASCII_BREAK_EVERY), `https://example.com/${"a".repeat(ASCII_BREAK_EVERY - 20)}`, `${"]".repeat(ASCII_BREAK_EVERY)} ${"_".repeat(ASCII_BREAK_EVERY)}`]) expect(longRunPieces(run)).toEqual([run]);
  });

  // A run the shaper can't reuse costs its length times its lines, so a 16 KB run must come in pieces no longer than the limit (long-runs.ts, ASCII_BREAK_EVERY).
  for (const [name, run] of [
    ["`*`", "*".repeat(16 * 1024)],
    ["`**` around a letter", `${"**".repeat(4095)}a${"**".repeat(4095)}`],
    ["`]`", "]".repeat(16 * 1024)],
  ] as const) {
    it(`breaks a 16 KB ASCII run of ${name} every ASCII_BREAK_EVERY characters`, () => {
      const pieces = longRunPieces(run);
      expect(pieces.join("")).toBe(run);
      expect(pieces.length).toBeGreaterThanOrEqual(Math.floor(run.length / ASCII_BREAK_EVERY));
      expect(pieces.every((piece) => piece.length <= ASCII_BREAK_EVERY)).toBe(true);
    });
  }

  it("leaves a body of words at the limit unbroken, and breaks each word one past it once", () => {
    const atLimit = Array.from({ length: 60 }, () => "a".repeat(ASCII_BREAK_EVERY)).join(" ");
    expect(longRunPieces(atLimit)).toEqual([atLimit]);
    const pastLimit = Array.from({ length: 60 }, () => "a".repeat(ASCII_BREAK_EVERY + 1)).join(" ");
    const pieces = longRunPieces(pastLimit);
    expect(pieces.join("")).toBe(pastLimit);
    expect(pieces.length).toBe(61);
  });

  it("counts ASCII across non-ASCII letters, and never parts a joiner from what follows", () => {
    const mixed = "aé".repeat(2048);
    expect(longRunPieces(mixed).every((piece) => [...piece].length <= ASCII_BREAK_EVERY)).toBe(true);
    const joined = `${"a".repeat(ASCII_BREAK_EVERY)}\u200d${"a".repeat(ASCII_BREAK_EVERY)}`;
    const pieces = longRunPieces(joined);
    expect(pieces.join("")).toBe(joined);
    for (const piece of pieces.slice(0, -1)) expect(piece.endsWith("\u200d")).toBe(false);
  });

  it("counts a run across pieces until it's ended", () => {
    const breaker = new RunBreaker();
    expect(breaker.cut("ก".repeat(LONG_RUN_CHARS))).toHaveLength(1);
    expect(breaker.cut("กก")).toEqual(["", "กก"]);
    breaker.end();
    expect(breaker.cut("ก".repeat(LONG_RUN_CHARS))).toHaveLength(1);
  });
});

describe("parseBody with long runs", () => {
  for (const [name, body] of [
    ["one text node", `x${"ก".repeat(1024)}`],
    ["the pieces brackets split it into", "ก]".repeat(512)],
  ] as const) {
    it(`breaks ${name}, and the text reads the same`, () => {
      const parsed = parseBody(body)!;
      expect(wbrsIn(parsed.tree.children)).toBeGreaterThan(10);
      expect(textOf(parsed.tree.children)).toBe(body);
    });
  }

  // The parser's own cost for these shapes grows with the square of their length (about 2.4 s for 16 KB of `**`, with or without
  // the breaks; the app's parse time limit stops it in the worker), so a kilobyte is enough to show the breaks.
  it("breaks a run that emphasis makes elements of", () => {
    expect(wbrsIn(parseBody(`${"ก**ก".repeat(300)}`)!.tree.children)).toBeGreaterThan(5);
  });

  it("leaves runs of ASCII up to ASCII_BREAK_EVERY alone, which are cheap to lay out", () => {
    for (const body of ["]".repeat(ASCII_BREAK_EVERY), `${"**".repeat(64)}a${"**".repeat(63)}`, `https://example.com/${"a".repeat(200)}`]) expect(wbrsIn(parseBody(body)!.tree.children)).toBe(0);
  });

  it("breaks a longer ASCII run every ASCII_BREAK_EVERY characters, across the pieces brackets split it into", () => {
    const body = "]".repeat(4096);
    const parsed = parseBody(body)!;
    expect(textOf(parsed.tree.children)).toBe(body);
    expect(wbrsIn(parsed.tree.children)).toBe(4096 / ASCII_BREAK_EVERY - 1);
    expect(wbrsIn(parseBody("a]".repeat(1024))!.tree.children)).toBe(2048 / ASCII_BREAK_EVERY - 1);
  });

  it("leaves ordinary Markdown as it was", () => {
    expect(wbrsIn(parseBody("Some **bold** text, a [link](https://example.com) and `code`.\n\n- a list")!.tree.children)).toBe(0);
  });
});

describe("breaks and grapheme clusters", () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const boundaries = (text: string) => new Set([...segmenter.segment(text)].map((part) => part.index).concat(text.length));
  const cases: [string, string][] = [
    ["regional-indicator flags", "\u{1f1fa}\u{1f1f8}\u{1f1ef}\u{1f1f5}".repeat(60)],
    ["skin-tone modifiers", "\u{1f44d}\u{1f3fd}\u{1f44b}\u{1f3ff}".repeat(60)],
    ["Devanagari conjuncts after a virama", "क्षत्र".repeat(60)],
    ["tag sequences", "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}".repeat(120)],
    ["Hangul conjoining jamo", "각내".repeat(60)],
  ];
  for (const [name, run] of cases) {
    for (const prefix of ["", "x"]) {
      it(`never breaks inside a cluster: ${name}${prefix ? ", shifted by one character" : ""}`, () => {
        const text = prefix + run;
        const pieces = longRunPieces(text);
        expect(pieces.join("")).toBe(text);
        expect(pieces.length).toBeGreaterThan(1);
        const allowedAt = boundaries(text);
        let at = 0;
        for (const piece of pieces.slice(0, -1)) {
          at += piece.length;
          expect(allowedAt.has(at), `a break at ${at} in ${name}`).toBe(true);
        }
      });
    }
  }
});

describe("parseBody's breaks and counts", () => {
  it("adds none inside a code block, which scrolls instead of wrapping", () => {
    expect(wbrsIn(parseBody(`\`\`\`\n${"ก".repeat(500)}\n\`\`\``)!.tree.children)).toBe(0);
  });

  it("adds them in a code block marked text, which wraps", () => {
    expect(wbrsIn(parseBody(`\`\`\`text\n${"ก".repeat(500)}\n\`\`\``)!.tree.children)).toBeGreaterThan(5);
  });

  it("counts the breaks and the text between them", () => {
    const plain = parseBody("ก".repeat(60))!;
    const broken = parseBody("ก".repeat(64 + 32 * 10))!;
    expect(broken.nodes - plain.nodes).toBe(20);
  });
});
