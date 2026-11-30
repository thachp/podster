import { CodeHighlightNode, CodeNode } from "@lexical/code-core";
import { LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import { $convertFromMarkdownString, $convertToMarkdownString, BOLD_ITALIC_STAR, BOLD_STAR, CODE, HEADING, INLINE_CODE, ITALIC_STAR, LINK, ORDERED_LIST, QUOTE, STRIKETHROUGH, UNORDERED_LIST, type ElementTransformer, type TextMatchTransformer, type Transformer } from "@lexical/markdown";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { $getRoot, $isParagraphNode, $isTextNode, createEditor, type EditorThemeClasses, type Klass, type LexicalNode } from "lexical";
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

const VERBATIM: TextMatchTransformer = {
  type: "text-match",
  dependencies: [],
  // Never matches: this only writes, and import and typing leave it alone.
  regExp: /(?!)/,
  replace: () => undefined,
  export: (node, _children, exportFormat) => ($isTextNode(node) && !node.hasFormat("code") ? exportFormat(node, node.getTextContent().replace(/[*_`~]/g, (mark) => STANDIN[mark])) : null),
};

/**
 * A list or quote followed directly by a line of text would swallow it in Markdown (a lazy continuation line), so the
 * editor's separate paragraph would render inside the list. A blank line goes between them. Markdown written that way
 * already doesn't come back the same, so it stays plain and isn't changed.
 */
const endsBlock = (transformer: ElementTransformer): ElementTransformer => ({
  ...transformer,
  export: (node, traverseChildren) => {
    const markdown = transformer.export?.(node, traverseChildren) ?? null;
    const next = node.getNextSibling();
    return markdown !== null && $isParagraphNode(next) && next.getTextContentSize() > 0 ? `${markdown}\n` : markdown;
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

/** The editor's Markdown, inside `editor.read` or `update`. */
export const $toMarkdown = () => $convertToMarkdownString(TRANSFORMERS, undefined, true).replace(STANDINS, (standin) => STANDIN_BACK[standin]);

/** Replaces the editor's content with this Markdown, inside `editor.update`. */
export const $fromMarkdown = (markdown: string) => {
  $getRoot().clear();
  $convertFromMarkdownString(markdown, TRANSFORMERS, undefined, true);
};

export const newEditor = (namespace: string, onError: (error: Error) => void) => createEditor({ namespace, nodes: NODES, theme: THEME, onError });

/** What the editor would write for this Markdown, or null if it can't take it. */
export function throughEditor(markdown: string) {
  try {
    const editor = newEditor("round-trip", (error) => {
      throw error;
    });
    editor.update(() => $fromMarkdown(markdown), { discrete: true });
    return editor.read($toMarkdown);
  } catch {
    // Deep nesting can exhaust the stack. That text stays plain.
    return null;
  }
}

/** Whether this Markdown may open in the editor: small enough, and back exactly as it was. */
export const roundTrips = (markdown: string) => !HAS_STANDIN.test(markdown) && fitsRich(markdown) && throughEditor(markdown) === markdown;
