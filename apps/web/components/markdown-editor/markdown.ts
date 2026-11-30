import { $isCodeNode, CodeHighlightNode, CodeNode } from "@lexical/code-core";
import { $isLinkNode, LinkNode } from "@lexical/link";
import { $isListItemNode, $isListNode, ListItemNode, ListNode } from "@lexical/list";
import { $convertFromMarkdownString, $convertToMarkdownString, BOLD_ITALIC_STAR, BOLD_STAR, CODE, HEADING, INLINE_CODE, ITALIC_STAR, LINK, ORDERED_LIST, QUOTE, STRIKETHROUGH, UNORDERED_LIST, type ElementTransformer, type TextMatchTransformer, type Transformer } from "@lexical/markdown";
import { $isHeadingNode, $isQuoteNode, HeadingNode, QuoteNode } from "@lexical/rich-text";
import { $getRoot, $isElementNode, $isLineBreakNode, $isParagraphNode, $isTextNode, createEditor, type EditorThemeClasses, type ElementNode, type Klass, type LexicalNode, type TextNode } from "lexical";
import { linesOfMarkdown, OTHER, sameLines, type Line } from "./lines";
import { fitsRich } from "./limits";

/**
 * GitHub Markdown is what's stored, and the editor is only a way to write it. Two rules keep what people write exactly as
 * they wrote it, which is what the closed trial (PR 80) got wrong:
 *
 * 1. Text is written out verbatim. Lexical escapes `*`, `_`, `` ` `` and `~` in plain text, so `file_name` went out as
 *    `file\_name` and `C:\Users` changed. Here a text-match rule runs first for every unformatted text node and hands
 *    Lexical the text with those four characters swapped for private-use stand-ins, which it doesn't escape, and they're
 *    swapped back afterwards. Formatting the person applied still gets its markers.
 * 2. Lines stay lines: each line is a paragraph, and Enter starts a new line, as in the textarea it replaces, so `a\nb`
 *    stays `a\nb` and blank lines are kept.
 *
 * Text that wouldn't come back exactly (`roundTrips`), such as an escape, an entity or a list indented by two, never
 * opens in the editor: it stays in the plain Markdown box, so opening it can't change it.
 */
const STANDIN: Record<string, string> = { "*": "\uE000", _: "\uE001", "`": "\uE002", "~": "\uE003" };
const STANDIN_BACK: Record<string, string> = Object.fromEntries(Object.entries(STANDIN).map(([mark, standin]) => [standin, mark]));
const STANDINS = /[\uE000-\uE003]/g;
const HAS_STANDIN = /[\uE000-\uE003]/;

/**
 * Whether this export escapes text. Text goes out as written first, and only if that wouldn't read back the same (see
 * `$exportMarkdown`) does the whole text go out again with every character that could mean something escaped.
 */
let escaping = false;

/** Characters that can be Markdown anywhere in a line. A backslash before any of them is always just that character. */
const ANYWHERE = /[\\`*_~[\]()<>&#|!]/g;
const ADDRESS = /((?:https?:\/\/|www\.)[^\s<]+)/;

/** Text with nothing in it left to read as Markdown, written so Lexical doesn't escape it again. */
function escaped(text: string, lineStart: boolean, inLink: boolean) {
  // A web address stays whole: GitHub links it as it is (an autolink literal), and nothing inside one is a delimiter, so an
  // escape there would only cut the link short. Not in a link's own text, where a bracket would end it.
  let out = (inLink ? [text] : text.split(ADDRESS)).map((part, index) => (index % 2 === 1 ? part.replace(/[*_`~]/g, (mark) => STANDIN[mark]) : part.replace(ANYWHERE, (mark) => `\\${STANDIN[mark] ?? mark}`))).join("");
  // At a line's start, list, heading-underline and thematic-break markers too.
  if (lineStart) out = out.replace(/^(\s*)([-+=])/, "$1\\$2").replace(/^(\s*\d+)([.)])/, "$1\\$2");
  return out;
}

const startsLine = (node: TextNode) => {
  const before = node.getPreviousSibling();
  return (before === null || $isLineBreakNode(before)) && !$isLinkNode(node.getParent());
};

const VERBATIM: TextMatchTransformer = {
  type: "text-match",
  dependencies: [],
  // Never matches: this only writes, and import and typing leave it alone.
  regExp: /(?!)/,
  replace: () => undefined,
  export: (node, _children, exportFormat) => {
    if (!$isTextNode(node) || node.hasFormat("code")) return null;
    const text = node.getTextContent();
    if (escaping) return exportFormat(node, escaped(text, startsLine(node), $isLinkNode(node.getParent())));
    // Even written as is, a delimiter touching another run's markers is escaped, so `**a**` then `*b` can't read as `**a***b`.
    const touches = (other: LexicalNode | null) => $isTextNode(other) && other.getFormat() !== node.getFormat();
    let out = text.replace(/[*_`~]/g, (mark) => STANDIN[mark]);
    if (touches(node.getPreviousSibling())) out = out.replace(/^[\uE000-\uE003]/, (standin) => `\\${standin}`);
    if (touches(node.getNextSibling())) out = out.replace(/[\uE000-\uE003]$/, (standin) => `\\${standin}`);
    return exportFormat(node, out);
  },
};

/**
 * A list or quote followed directly by a line of text would swallow it in Markdown (a lazy continuation line), so the
 * editor's separate paragraph would render inside the list. A blank line goes between them. Markdown written that way
 * already doesn't come back the same, so it stays plain and isn't changed.
 */
const endsBlock = (transformer: ElementTransformer): ElementTransformer => ({
  ...transformer,
  export: (node, traverseChildren) => {
    let markdown = transformer.export?.(node, traverseChildren) ?? null;
    if (markdown === null) return null;
    const next = node.getNextSibling();
    if ($isParagraphNode(next) && next.getTextContentSize() > 0) markdown = `${markdown}\n`;
    // A list just started under a line of text, with nothing in its first item yet, would read as that line's heading
    // underline (`-`), so a blank line goes before it while it's empty.
    const before = node.getPreviousSibling();
    const first = $isListNode(node) ? node.getFirstChild() : null;
    if ($isParagraphNode(before) && before.getTextContentSize() > 0 && first !== null && first.getTextContentSize() === 0) markdown = `\n${markdown}`;
    return markdown;
  },
});

/** What the editor formats as you type, and writes back: only what the renderer also shows. `_i_` isn't imported as italic, so it stays literal text, written back as it was. */
export const TRANSFORMERS: Transformer[] = [HEADING, endsBlock(QUOTE), endsBlock(UNORDERED_LIST), endsBlock(ORDERED_LIST), CODE, INLINE_CODE, BOLD_ITALIC_STAR, BOLD_STAR, ITALIC_STAR, STRIKETHROUGH, VERBATIM, LINK];
export const NODES: Klass<LexicalNode>[] = [HeadingNode, QuoteNode, ListNode, ListItemNode, CodeNode, CodeHighlightNode, LinkNode];

export const THEME: EditorThemeClasses = {
  paragraph: "min-h-[1.5em]",
  text: { bold: "font-semibold", italic: "italic", strikethrough: "line-through", code: "rounded bg-muted px-1 font-mono text-[0.9em]" },
  heading: { h1: "font-semibold", h2: "font-semibold", h3: "font-semibold", h4: "font-semibold", h5: "font-semibold", h6: "font-semibold" },
  list: { ul: "list-disc pl-5", ol: "list-decimal pl-5", nested: { listitem: "list-none" } },
  quote: "border-l-2 pl-3 text-muted-foreground",
  code: "block overflow-x-auto rounded-md bg-muted p-2 font-mono text-[0.9em] whitespace-pre",
  link: "text-primary underline",
};

const $convert = () => $convertToMarkdownString(TRANSFORMERS, undefined, true).replace(STANDINS, (standin) => STANDIN_BACK[standin]);

/** What the editor holds, line by line, as `linesOfMarkdown` reads Markdown, inside `editor.read` or `update`. */
export function $linesOfEditor(): Line[] {
  const lines: Line[] = [];
  const inline = (element: ElementNode, kind: string, link: string | null) => {
    let line: Line = { kind, runs: [] };
    lines.push(line);
    const walk = (parent: ElementNode, url: string | null) => {
      for (const child of parent.getChildren()) {
        if ($isLineBreakNode(child)) {
          line = { kind, runs: [] };
          lines.push(line);
        } else if ($isLinkNode(child)) walk(child, child.getURL());
        else if ($isTextNode(child)) line.runs.push({ text: child.getTextContent(), bold: child.hasFormat("bold"), italic: child.hasFormat("italic"), strike: child.hasFormat("strikethrough"), code: child.hasFormat("code"), link: url });
        else if ($isElementNode(child)) walk(child, url);
        else lines.push(OTHER);
      }
    };
    walk(element, link);
  };
  const list = (node: ListNode, depth: number) => {
    for (const item of node.getChildren()) {
      if (!$isListItemNode(item)) continue;
      const nested = item.getChildren().find($isListNode);
      if (nested && item.getChildrenSize() === 1) list(nested, depth + 1);
      else inline(item, `li:${node.getListType() === "number" ? "number" : "bullet"}:${depth}`, null);
    }
  };
  for (const node of $getRoot().getChildren()) {
    if ($isCodeNode(node)) for (const text of node.getTextContent().split("\n")) lines.push({ kind: "code", runs: [{ text, bold: false, italic: false, strike: false, code: true, link: null }] });
    else if ($isListNode(node)) {
      if (node.getListType() === "check") lines.push(OTHER);
      list(node, 0);
    } else if ($isHeadingNode(node)) inline(node, `h${node.getTag().slice(1)}`, null);
    else if ($isQuoteNode(node)) inline(node, "quote", null);
    else if ($isElementNode(node)) inline(node, "p", null);
    else lines.push(OTHER);
  }
  return lines;
}

/**
 * The editor's Markdown, inside `editor.read` or `update`, and whether it's faithful: whether the renderer's parser reads it
 * back as the same text with the same formatting and links (the property PR 767's review asked for). Text goes out as
 * written when that holds, so `file_name` and `C:\Users` reach agents unchanged. When it doesn't, such as plain `**x**`, or
 * a link whose text would close it early, every character that could mean something is escaped. If even that wouldn't
 * read back the same, `faithful` is false and the field keeps the text in its plain box.
 */
export function $exportMarkdown(): { markdown: string; faithful: boolean } {
  const wanted = $linesOfEditor();
  const plain = $convert();
  if (sameLines(wanted, linesOfMarkdown(plain))) return { markdown: plain, faithful: true };
  escaping = true;
  let markdown: string;
  try {
    markdown = $convert();
  } finally {
    escaping = false;
  }
  return { markdown, faithful: sameLines(wanted, linesOfMarkdown(markdown)) };
}

/** The editor's Markdown, inside `editor.read` or `update`. */
export const $toMarkdown = () => $exportMarkdown().markdown;

/** Replaces the editor's content with this Markdown, inside `editor.update`. */
export const $fromMarkdown = (markdown: string) => {
  $getRoot().clear();
  $convertFromMarkdownString(markdown, TRANSFORMERS, undefined, true);
};

export const newEditor = (namespace: string, onError: (error: Error) => void) => createEditor({ namespace, nodes: NODES, theme: THEME, onError });

/** What the editor would write for this Markdown, and whether that reads back as the editor shows it, or null if it can't take it. */
export function throughEditor(markdown: string) {
  try {
    const editor = newEditor("round-trip", (error) => {
      throw error;
    });
    editor.update(() => $fromMarkdown(markdown), { discrete: true });
    return editor.read($exportMarkdown);
  } catch {
    // Deep nesting can exhaust the stack. That text stays plain.
    return null;
  }
}

/** Whether this Markdown may open in the editor: small enough, and back exactly as it was. */
export const roundTrips = (markdown: string) => {
  if (HAS_STANDIN.test(markdown) || !fitsRich(markdown)) return false;
  const through = throughEditor(markdown);
  // Back byte for byte, and the editor shows what the renderer would: `_i_` is literal in the editor but italic when
  // rendered, so it stays plain.
  return through !== null && through.faithful && through.markdown === markdown;
};

export { linesOfMarkdown, sameLines };
