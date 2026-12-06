import { describe, expect, it } from "vitest";
import { altText, LIMITS, NOTES, screen } from "./screen";

const ER = ["erDiagram", "  accTitle: Orders schema", "  accDescr: Each customer places orders.", "  customers ||--o{ orders : places", "  orders ||--|{ order_items : contains", "  customers {", "    text id PK", "  }"].join("\n");
const refused = (source: string) => {
  const result = screen(source);
  expect(result.ok, source.slice(0, 60)).toBe(false);
  return result.ok ? "" : result.note;
};

describe("screening a diagram before drawing (MERMAID.md D2.4, D3b, D3f)", () => {
  it("knows the five allowed kinds and reads accTitle and accDescr", () => {
    expect(screen(ER)).toEqual({ ok: true, kind: "Entity relationship diagram", title: "Orders schema", description: "Each customer places orders.", offset: 0 });
    for (const [source, kind] of [
      ["flowchart LR\n A --> B", "Flowchart"],
      ["graph TD\n A --> B", "Flowchart"],
      ["sequenceDiagram\n A->>B: hi", "Sequence diagram"],
      ["classDiagram\n class Order", "Class diagram"],
      ["stateDiagram-v2\n [*] --> Open", "State diagram"],
      ["stateDiagram\n [*] --> Open", "State diagram"],
      ["%% a comment\n\nflowchart TD\n A --> B", "Flowchart"],
    ] as const) {
      expect(screen(source)).toMatchObject({ ok: true, kind });
    }
    expect(altText("Entity relationship diagram", "Orders schema")).toBe("Entity relationship diagram: Orders schema");
    expect(altText("Flowchart", null)).toBe("Flowchart. Choose Source to read it as text.");
  });

  it("caps accTitle at 120 characters and reads a block accDescr", () => {
    const result = screen(`flowchart TD\n accTitle: ${"t".repeat(200)}\n accDescr {\n  Two\n  lines\n }\n A --> B`);
    expect(result).toMatchObject({ ok: true, description: "Two lines" });
    expect(result.ok && result.title?.length).toBe(120);
  });

  it("never reaches the renderer for other kinds (MM-16)", () => {
    for (const source of ["gantt\n title Plan\n dateFormat YYYY-MM-DD", "xychart-beta\n x-axis [a, b]", "radar-beta\n axis a", "architecture-beta\n service db(database)", "pie\n \"a\": 1", "mindmap\n root", "flowchart-elk TD\n A --> B", "C4Context\n Person(a, \"A\")", "", "hello"]) {
      expect(refused(source)).toBe(NOTES.unsupported);
    }
  });

  it("refuses clicks, links and callbacks, in any case and after a semicolon (MM-10)", () => {
    expect(refused('flowchart TD\n A --> B\n click A href "javascript:alert(1)"')).toBe("Diagrams can’t have clicks or links, so this one isn’t drawn. Line 3 has click.");
    expect(refused("flowchart TD\n A --> B\n click A call fn()")).toMatch(/Line 3 has click\.$/);
    expect(refused('flowchart TD\n A --> B\n CLICK A "https://example.com"')).toMatch(/Line 3 has click\.$/);
    expect(refused("flowchart TD\n A --> B; click A callback")).toMatch(/Line 2 has click\.$/);
    expect(refused('sequenceDiagram\n participant A\n link A: Dashboard @ https://example.com')).toMatch(/Line 3 has link\.$/);
    expect(refused('sequenceDiagram\n participant A\n links A: {"Dashboard": "https://example.com"}')).toMatch(/Line 3 has links\.$/);
    expect(refused("classDiagram\n class A\n callback A \"fn\"")).toMatch(/Line 3 has callback\.$/);
    expect(refused('flowchart TD\n A["x href y"] --> B')).toMatch(/Line 2 has href\.$/);
    // Overcounting on purpose: a label line that starts with the word is refused too, and the note says why.
    expect(refused("flowchart TD\n click here --> B")).toMatch(/Line 2 has click\.$/);
  });

  it("refuses directives and front matter that sets anything but a title (MM-11)", () => {
    expect(refused('%%{init: {"securityLevel": "loose"}}%%\nflowchart TD\n A --> B')).toBe("Diagrams can’t change their own settings, so this one isn’t drawn. Line 1 starts with %%{.");
    expect(refused('flowchart TD\n %%{init: {"themeCSS": "body{display:none}"}}%%\n A --> B')).toMatch(/Line 2 starts with %%\{\.$/);
    expect(refused('flowchart TD\n A --> B %%{config: {"theme": "dark"}}%%')).toMatch(/Line 2 has %%\{\.$/);
    expect(refused("---\nconfig:\n  theme: dark\n---\nflowchart TD\n A --> B")).toBe("Diagrams can’t change their own settings, so this one isn’t drawn. Line 2 sets something other than a title.");
    expect(refused("---\ntitle: Orders\n  look: handDrawn\n---\nflowchart TD\n A --> B")).toMatch(/Line 3 sets something other than a title\.$/);
    expect(refused("---\ntitle: never closed\nflowchart TD")).toBe("Mermaid couldn’t read line 1.");
    expect(screen("---\ntitle: Orders\n---\nflowchart TD\n A --> B")).toMatchObject({ ok: true, kind: "Flowchart", offset: 3 });
  });

  it("refuses sources too large or shaped to make layout explode (MM-16, S0)", () => {
    expect(refused(`flowchart LR\n${"A --> B\n".repeat(6_300)}`)).toBe(NOTES.tooLarge);
    expect(refused(`flowchart LR\n${Array.from({ length: 401 }, (_, i) => ` n${i}`).join("\n")}`)).toBe(NOTES.tooLarge);
    const edges = Array.from({ length: LIMITS.edges + 1 }, (_, i) => `a${i % 50} --> b${i % 50}`).join("\n");
    expect(edges.length).toBeLessThan(LIMITS.chars);
    expect(refused(`flowchart LR\n${edges}`)).toBe(NOTES.tooLarge);
    expect(screen(`flowchart LR\n${edges.split("\n").slice(0, LIMITS.edges).join("\n")}`).ok).toBe(true);
    expect(refused(`flowchart LR\n${Array.from({ length: LIMITS.nodes + 1 }, (_, i) => ` n${i}`).join("\n")}`)).toBe(NOTES.tooLarge);
    expect(screen(`flowchart LR\n${Array.from({ length: LIMITS.nodes }, (_, i) => ` n${i}`).join("\n")}`).ok).toBe(true);
    expect(refused(`flowchart LR\n A["${"x".repeat(LIMITS.lineChars)}"] --> B`)).toBe(NOTES.tooLarge);
    expect(refused(`flowchart LR\n${Array.from({ length: LIMITS.subgraphs + 1 }, (_, i) => ` subgraph s${i}\n  x${i}\n end`).join("\n")}`)).toBe(NOTES.tooLarge);
    const nested = `flowchart LR\n${Array.from({ length: LIMITS.depth + 1 }, (_, i) => ` subgraph s${i}`).join("\n")}\n x\n${" end\n".repeat(LIMITS.depth + 1)}`;
    expect(refused(nested)).toBe(NOTES.tooLarge);
    // An ordinary ER diagram with attribute blocks is well inside every limit.
    expect(screen(ER).ok).toBe(true);
  });

  it("refuses an indented or stray --- that could open settings (security review L2)", () => {
    const indented = "  ---\n  config:\n    theme: dark\n    securityLevel: loose\n  ---\n  flowchart TD\n  A --> B";
    expect(refused(indented)).toBe("Diagrams can’t change their own settings, so this one isn’t drawn. Line 1 starts a settings block.");
    expect(refused("\n---\nconfig:\n  theme: dark\n---\nflowchart TD\n A --> B")).toMatch(/Line 2 starts a settings block\.$/);
    expect(refused("flowchart TD\n A --> B\n---\nconfig: {}\n---")).toMatch(/Line 3 starts a settings block\.$/);
    expect(refused("---\ntitle: Orders\n---\nflowchart TD\n A --> B\n ---")).toMatch(/Line 6 starts a settings block\.$/);
    // An edge drawn with dashes isn't a line of its own.
    expect(screen("flowchart TD\n A --- B").ok).toBe(true);
  });

  it("counts lines after normalising line endings", () => {
    expect(refused("flowchart TD\r\n A --> B\r\n click A call x()")).toMatch(/Line 3 has click\.$/);
  });
});
