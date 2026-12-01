import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(cleanup);

// jsdom has no workers. Component tests get agent text formatted at once, through the real parser, and use-parsed-body.test.tsx
// and parse-client.test.ts test the real path. The browser run in e2e/a11y.mjs is what shows it working.
vi.mock("@/components/agent-content/use-parsed-body", async () => {
  const { parseBody } = await import("@/components/agent-content/parse");
  return {
    useParsedBody: (text: string) => {
      const parsed = parseBody(text);
      return parsed ? { kind: "ready", tree: parsed.tree } : { kind: "failed" };
    },
  };
});

// jsdom can't really edit a contenteditable, so component tests keep a Markdown field's plain box. markdown.test.ts and
// markdown-field.test.tsx test the editor's Markdown and its loading, and the browser run in e2e/a11y.mjs tests the editor.
vi.mock("@/components/markdown-editor/rich-loader", () => ({ loadRich: () => new Promise(() => undefined) }));

// jsdom has neither, and the Sidebar and Radix ask for them.
vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};
// jsdom has no layout for a Range either. The formatting editor asks one where the caret is, to keep it in view.
Range.prototype.getBoundingClientRect = () => new DOMRect();
Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Element.prototype.hasPointerCapture = () => false;
if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
