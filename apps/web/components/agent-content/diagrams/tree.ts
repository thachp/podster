import type { Element, ElementContent, Root as HastRoot, RootContent } from "hast";
import { LIMITS } from "./screen";

/**
 * Marks the ```mermaid fences in a parsed body that a diagram panel shows (docs/spec/MERMAID.md D1, D3f). Only the exact info
 * string `mermaid` counts: `Mermaid`, `mermaid-js` and every other fence stay ordinary code. The first 10 are drawn and the
 * rest say so. A fence that the shortening cut open (`cutLast`) stays ordinary code, as it is today.
 */

const isMermaid = (pre: Element) => {
  const code = pre.children.find((child): child is Element => child.type === "element");
  if (!code || code.tagName !== "code" || pre.children.some((child) => child.type === "element" && child !== code)) return null;
  const names = Array.isArray(code.properties?.className) ? code.properties.className : String(code.properties?.className ?? "").split(/\s+/);
  return names.includes("language-mermaid") ? code : null;
};

const textOf = (node: ElementContent): string => (node.type === "text" ? node.value : node.type === "element" ? node.children.map(textOf).join("") : "");

/** The tree with each diagram's `pre` carrying `data-diagram` (its source) and, past the 10th, `data-held`. Untouched when there's none. */
export function markDiagrams(tree: HastRoot, cutLast: boolean): HastRoot {
  const found: Element[] = [];
  const visit = (nodes: RootContent[]) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.tagName === "pre" && isMermaid(node)) found.push(node);
      else visit(node.children as RootContent[]);
    }
  };
  visit(tree.children);
  if (cutLast) found.pop();
  if (found.length === 0) return tree;
  const marked = new Map(found.map((pre, index) => [pre, index]));
  const copy = (nodes: RootContent[]): RootContent[] =>
    nodes.map((node) => {
      if (node.type !== "element") return node;
      const index = marked.get(node);
      if (index === undefined) return { ...node, children: copy(node.children as RootContent[]) as Element["children"] };
      const code = isMermaid(node)!;
      return { ...node, properties: { ...node.properties, dataDiagram: code.children.map(textOf).join("").replace(/\n$/, ""), ...(index >= LIMITS.perBody ? { dataHeld: "per_body" } : {}) } };
    });
  return { ...tree, children: copy(tree.children) };
}

/** Whether text ends inside an open ``` or ~~~ fence, as a body shortened for display can. */
export function endsInsideFence(text: string): boolean {
  let open: string | null = null;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence) continue;
    if (open === null) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length && /^ {0,3}[`~]+\s*$/.test(line)) open = null;
  }
  return open !== null;
}
