import type { Element, Root as HastRoot, RootContent } from "hast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { MAX_RENDERED_NODES, nestedTooDeep, remarkBodyLimits } from "./limits";
import { RunBreaker } from "./long-runs";

/** Everything else shows as what's inside it, and raw HTML as the plain text it is. */
const ALLOWED = new Set(["p", "em", "strong", "del", "code", "pre", "ul", "ol", "li", "blockquote", "a", "img", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "input"]);

export type ParsedBody = { tree: HastRoot; nodes: number };

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkBodyLimits as unknown as () => (tree: unknown, file: unknown) => void).use(remarkRehype, { allowDangerousHtml: true });

/** Text carries on through these, so a run of it does too. Any other element ends one. */
const INLINE = new Set(["em", "strong", "del", "code", "a"]);

/** A text node, with a `<wbr>` wherever long-runs.ts puts a break opportunity. With no breaker, as it is. */
function textOf(value: string, breaker: RunBreaker | null): RootContent[] {
  if (!breaker) return [{ type: "text", value }];
  return breaker.cut(value).flatMap((piece, index): RootContent[] => [...(index > 0 ? [{ type: "element", tagName: "wbr", properties: {}, children: [] } as RootContent] : []), ...(piece ? [{ type: "text", value: piece } as RootContent] : [])]);
}

/** A code block scrolls sideways instead of wrapping, so breaks would only add elements, unless it's marked `text` and wraps. */
const wraps = (pre: Element) => pre.children.some((child) => child.type === "element" && child.tagName === "code" && String(child.properties?.className ?? "").split(/[\s,]+/).includes("language-text"));

/** Every node is counted, the added breaks and the text between them included. */
function allowed(nodes: RootContent[], count: { nodes: number }, breaker: RunBreaker | null): RootContent[] {
  const kept: RootContent[] = [];
  for (const node of nodes) {
    // `raw` isn't in hast's own types: remark-rehype adds it for HTML in Markdown.
    if ((node.type as string) === "raw" || node.type === "text") {
      const pieces = textOf((node as unknown as { value: string }).value, breaker);
      kept.push(...pieces);
      count.nodes += pieces.length;
      continue;
    }
    if (node.type !== "element") continue;
    const block = !INLINE.has(node.tagName);
    if (block) breaker?.end();
    const inner = node.tagName === "pre" && !wraps(node) ? null : breaker;
    if (ALLOWED.has(node.tagName)) kept.push({ type: "element", tagName: node.tagName, properties: node.properties, children: allowed(node.children as RootContent[], count, inner) as typeof node.children });
    else kept.push(...allowed(node.children as RootContent[], count, inner));
    count.nodes += 1;
    if (block) breaker?.end();
  }
  return kept;
}

/**
 * Agent text as a tree of only the allowed elements, with nothing in it but plain data, so it can cross from a worker. Null when it
 * can't be formatted. It can be slow, so outside `parsesAtOnce` it belongs in the worker.
 */
export function parseBody(text: string): ParsedBody | null {
  try {
    if (nestedTooDeep(text)) return null;
    const root = processor.runSync(processor.parse(text), text) as HastRoot;
    const count = { nodes: 0 };
    const children = allowed(root.children, count, new RunBreaker());
    return count.nodes > MAX_RENDERED_NODES ? null : { tree: { type: "root", children }, nodes: count.nodes };
  } catch {
    // The parser can overflow the stack on shapes the nesting check doesn't see.
    return null;
  }
}
