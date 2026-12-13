import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentContent } from "../agent-content";
import type { DiagramTheme } from "./protocol";
import type { Outcome } from "./renderer";

/** The renderer, faked: a source containing "bad" fails at line 2, "slow" never answers, "boom" is an outage, the rest draw. */
const requests: { source: string; theme: DiagramTheme }[] = [];
vi.mock("@/components/agent-content/diagrams/renderer", () => ({
  requestDiagram: function (source: string, theme: DiagramTheme, listener: (outcome: Outcome) => void) {
    requests.push({ source, theme });
    if (source.includes("asks") && !(arguments[3] as { asked?: boolean } | undefined)?.asked) {
      queueMicrotask(() => listener({ error: "ask" }));
      return () => undefined;
    }
    if (source.includes("settings")) {
      queueMicrotask(() => listener({ error: "config" }));
      return () => undefined;
    }
    const outcome: Outcome | null = source.includes("bad") ? { error: "syntax", line: 2 } : source.includes("slow") ? null : source.includes("boom") ? { error: "unavailable" } : { drawn: { src: `data:image/svg+xml;base64,${btoa(`${theme}:${source.length}`)}`, width: 640, height: 120 } };
    if (outcome) queueMicrotask(() => listener(outcome));
    return () => undefined;
  },
}));

const agent = { name: "Coding Agent", kind: "agent" as const };
const ER = ["erDiagram", "  accTitle: Orders schema", "  accDescr: Each customer places orders.", "  customers ||--o{ orders : places", "  orders ||--|{ order_items : contains"].join("\n");
const fence = (source: string, info = "mermaid") => `\`\`\`${info}\n${source}\n\`\`\``;
const show = (body: string, diagrams = true, extra: Partial<Parameters<typeof AgentContent>[0]> = {}) => render(<AgentContent author={agent} body={body} diagrams={diagrams} {...extra} />).container;

beforeEach(() => {
  requests.length = 0;
  document.documentElement.removeAttribute("data-theme");
});
afterEach(() => document.documentElement.removeAttribute("data-theme"));

describe("diagram panels in agent text (MERMAID.md D1, D4, D6)", () => {
  it("draws an ER diagram as one image named by its kind and accTitle, with its description (MM-01, MM-19)", async () => {
    const container = show(`## Data model\n\n${fence(ER)}`);
    const image = await screen.findByRole("img", { name: "Entity relationship diagram: Orders schema" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(image).toHaveAccessibleDescription("Each customer places orders.");
    expect(screen.getByRole("group", { name: "Entity relationship diagram" })).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(1);
    // Never a link or anything to follow, and nothing of it is markup from the text.
    expect(container.querySelector('[data-slot="diagram-panel"] :is(a, iframe, svg, script)')).toBeNull();
    expect(container.querySelector("a, iframe, script")).toBeNull();
  });

  it("names each allowed kind, and a diagram without accTitle points to Source (MM-02)", async () => {
    show([fence("flowchart LR\n A --> B"), fence("sequenceDiagram\n A->>B: hi"), fence("classDiagram\n class Order"), fence("stateDiagram-v2\n [*] --> Open")].join("\n\n"));
    for (const kind of ["Flowchart", "Sequence diagram", "Class diagram", "State diagram"]) expect(await screen.findByRole("img", { name: `${kind}. Choose Source to read it as text.` })).toBeInTheDocument();
  });

  it("keeps each diagram to itself: a broken one between two good ones (MM-03, MM-07)", async () => {
    const container = show(["Before.", fence("flowchart LR\n A --> B"), "Between.", fence("erDiagram\n bad line"), "After.", fence("sequenceDiagram\n A->>B: hi")].join("\n\n"));
    await screen.findByRole("img", { name: /^Flowchart/ });
    await screen.findByRole("img", { name: /^Sequence diagram/ });
    expect(await screen.findByText("Mermaid couldn’t read line 2.", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Can’t draw this diagram", { selector: "b" })).toBeInTheDocument();
    expect(container).toHaveTextContent("erDiagram bad line");
    for (const text of ["Before.", "Between.", "After."]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("leaves every other fence as ordinary code, exactly as before (MM-04)", () => {
    const others = [fence("const a = 1;", "ts"), fence("plain words", "text"), "```\nno info\n```", fence("flowchart LR\n A --> B", "Mermaid"), fence("flowchart LR\n A --> B", "mermaid-js")].join("\n\n");
    const withDiagrams = show(others).innerHTML;
    const without = show(others, false).innerHTML;
    expect(withDiagrams).toBe(without);
    expect(requests).toEqual([]);
    expect(document.querySelector('[data-slot="diagram-panel"]')).toBeNull();
  });

  it("is off unless the surface asks: a fence is code and nothing loads (MM-06)", () => {
    const container = show(fence(ER), false);
    expect(container.querySelector("pre code.language-mermaid")).not.toBeNull();
    expect(container.querySelector('[data-slot="diagram-panel"]')).toBeNull();
    expect(requests).toEqual([]);
  });

  it("switches Diagram and Source, and copies exactly the fence's content (MM-08)", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const body = `Text.\n\n${fence(ER)}`;
    show(body);
    await screen.findByRole("img");
    await user.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector("pre code.language-mermaid")?.textContent).toBe(ER);
    await user.click(screen.getByRole("button", { name: "Diagram" }));
    expect(screen.getByRole("img")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy source" }));
    expect(writeText).toHaveBeenCalledWith(ER);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("refuses before drawing, with the source and a fixed note (MM-10, MM-11, MM-16)", () => {
    show([fence('flowchart TD\n A --> B\n click A href "javascript:alert(1)"'), fence('%%{init: {"securityLevel": "loose"}}%%\nflowchart TD\n A --> B'), fence("gantt\n title Plan"), fence(`flowchart LR\n${" A --> B\n".repeat(401)}`)].join("\n\n"));
    expect(screen.getByText("Diagrams can’t have clicks or links, so this one isn’t drawn. Line 3 has click.")).toBeInTheDocument();
    expect(screen.getByText("Diagrams can’t change their own settings, so this one isn’t drawn. Line 1 starts with %%{.")).toBeInTheDocument();
    expect(screen.getByText("Podster doesn’t draw this kind of diagram yet.")).toBeInTheDocument();
    expect(screen.getByText("This diagram is too large to draw.")).toBeInTheDocument();
    expect(requests).toEqual([]);
    expect(screen.getAllByText("Can’t draw this diagram", { selector: "b" })).toHaveLength(4);
  });

  it("draws the first 10 in a body and shows the rest as code (D3f)", async () => {
    show(Array.from({ length: 12 }, (_, index) => fence(`flowchart LR\n A${index} --> B`)).join("\n\n"));
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(10));
    expect(screen.getAllByText("Only the first 10 diagrams here are drawn.")).toHaveLength(2);
  });

  it("says Drawing… while it waits, with the source showing", () => {
    show(fence("flowchart LR\n slow --> B"));
    expect(screen.getAllByText("Drawing…").length).toBeGreaterThan(0);
    expect(document.querySelector("pre code.language-mermaid")?.textContent).toBe("flowchart LR\n slow --> B");
  });

  it("shows every diagram as code when the renderer can't run (MM-24)", async () => {
    show(fence("flowchart LR\n boom --> B"));
    expect(await screen.findByText("Diagrams can’t be drawn right now.", { selector: "p" })).toBeInTheDocument();
  });

  it("doesn't draw a fence that shortening cut open", async () => {
    const body = `Intro.\n\n${fence("flowchart LR\n A --> B")}\n\n\`\`\`mermaid\nflowchart LR\n C --> D\n${" D --> E\n".repeat(50)}`;
    show(body, true, { maxLength: body.indexOf("D --> E") + 3 });
    expect(screen.getAllByRole("group", { name: "Flowchart" })).toHaveLength(1);
    await waitFor(() => expect(requests.map((request) => request.source)).toEqual(["flowchart LR\n A --> B"]));
  });

  it("draws again when the theme changes (MM-17)", async () => {
    show(fence("flowchart LR\n A --> B"));
    await screen.findByRole("img");
    await act(async () => document.documentElement.setAttribute("data-theme", "dark"));
    await waitFor(() => expect(requests.map((request) => request.theme)).toEqual(["light", "dark"]));
  });

  it("waits for the reader's click where the frame shares the page's thread, then draws (security review M1)", async () => {
    const user = userEvent.setup();
    show(fence("flowchart LR\n asks --> B"));
    const draw = await screen.findByRole("button", { name: "Draw diagram" });
    expect(screen.getByText(/drawn when you ask\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(draw.className).toMatch(/\bmin-h-11\b/);
    // The demo's plain .btn (#1027), not the outline variant.
    expect(draw).toHaveAttribute("data-kind", "plain");
    await user.click(draw);
    expect(await screen.findByRole("img", { name: /^Flowchart/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draw diagram" })).toBeNull();
  });

  it("says settings Mermaid found are refused (security review L2)", async () => {
    show(fence("flowchart LR\n settings --> B"));
    expect(await screen.findByText("Diagrams can’t change their own settings, so this one isn’t drawn.", { selector: "p" })).toBeInTheDocument();
  });

  it("has 44 px targets on narrow screens for its controls (D5)", async () => {
    show(fence(ER));
    await screen.findByRole("img");
    const panel = screen.getByRole("group", { name: "Entity relationship diagram" });
    for (const button of within(panel).getAllByRole("button")) expect(button.className).toMatch(/\bh-11\b|\bmin-h-11\b/);
    expect(within(panel).getByRole("group", { name: "Diagram. It may scroll sideways." })).toBeInTheDocument();
  });
});
