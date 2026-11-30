import type { Nodes, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * What a piece of Markdown reads as, line by line, for comparing what the editor holds with what the renderer would make of
 * the Markdown it writes: each line's kind of block, and its text in runs with their formatting and link. Blank lines and
 * the space at a line's ends don't count, because rendering drops them too.
 */
export type Run = { text: string; bold: boolean; italic: boolean; strike: boolean; code: boolean; link: string | null };
export type Line = { kind: string; runs: Run[] };

/** Something the editor never makes, such as a table or an image: a line that can't match anything it holds. */
export const OTHER: Line = { kind: "other", runs: [{ text: "\u0000", bold: false, italic: false, strike: false, code: false, link: null }] };

const processor = unified().use(remarkParse).use(remarkGfm);

type Marks = Omit<Run, "text">;
const PLAIN: Marks = { bold: false, italic: false, strike: false, code: false, link: null };

const textOf = (node: Nodes): string => ("value" in node && typeof node.value === "string" ? node.value : "children" in node ? (node.children as Nodes[]).map(textOf).join("") : "");

/**
 * GitHub turns a bare address into a link (an autolink literal). The editor holds it as the text it is, and the text is the
 * same either way, so it counts as text.
 */
const autolinked = (url: string, text: string) => url === text || url === `http://${text}` || url === `mailto:${text}`;

/** What the renderer's parser (remark with GFM, as in agent-content) makes of this Markdown. */
export function linesOfMarkdown(markdown: string): Line[] {
  const lines: Line[] = [];
  let current: Line | null = null;
  const start = (kind: string) => {
    current = { kind, runs: [] };
    lines.push(current);
  };
  const add = (text: string, marks: Marks) => {
    const parts = text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) start(current?.kind ?? "p");
      current!.runs.push({ text: part, ...marks });
    });
  };
  const inline = (node: Nodes, marks: Marks) => {
    switch (node.type) {
      case "text":
      case "html":
        return add(node.value, marks);
      case "inlineCode":
        return add(node.value, { ...marks, code: true });
      case "break":
        return start(current?.kind ?? "p");
      case "strong":
        return node.children.forEach((child) => inline(child, { ...marks, bold: true }));
      case "emphasis":
        return node.children.forEach((child) => inline(child, { ...marks, italic: true }));
      case "delete":
        return node.children.forEach((child) => inline(child, { ...marks, strike: true }));
      case "link":
        return node.children.forEach((child) => inline(child, autolinked(node.url, textOf(node)) ? marks : { ...marks, link: node.url }));
      default:
        lines.push(OTHER);
    }
  };
  const block = (node: RootContent, kind: string, depth: number) => {
    switch (node.type) {
      case "paragraph":
        start(kind);
        return node.children.forEach((child) => inline(child, PLAIN));
      case "heading":
        start(`h${node.depth}`);
        return node.children.forEach((child) => inline(child, PLAIN));
      case "blockquote":
        return node.children.forEach((child) => block(child, "quote", depth));
      case "list":
        node.children.forEach((item) => {
          if (item.checked !== null && item.checked !== undefined) lines.push(OTHER);
          item.children.forEach((child) => (child.type === "list" ? block(child, kind, depth + 1) : block(child, `li:${node.ordered ? "number" : "bullet"}:${depth}`, depth)));
        });
        return;
      case "code":
        for (const line of node.value.split("\n")) lines.push({ kind: "code", runs: [{ text: line, ...PLAIN, code: true }] });
        return;
      case "html":
        start(kind);
        return add(node.value, PLAIN);
      default:
        lines.push(OTHER);
    }
  };
  for (const node of (processor.parse(markdown) as Root).children) block(node, "p", 0);
  return lines;
}

const sameMarks = (a: Run, b: Run) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.link === b.link;

/** Runs merged where their marks agree, a line's ends trimmed outside code, and blank lines left out. */
export function normalized(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const line of lines) {
    const runs: Run[] = [];
    for (const run of line.runs) {
      if (run.text === "") continue;
      const last = runs.at(-1);
      if (last && sameMarks(last, run)) last.text += run.text;
      else runs.push({ ...run });
    }
    if (line.kind !== "code" && runs.length > 0) {
      runs[0].text = runs[0].text.replace(/^\s+/, "");
      runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, "");
    }
    const kept = runs.filter((run) => run.text !== "");
    if (kept.length > 0 || line.kind === "other") out.push({ kind: line.kind, runs: kept });
  }
  return out;
}

export const sameLines = (a: Line[], b: Line[]) => JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
