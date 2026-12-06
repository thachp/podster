import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { AgentContent } from "@/components/agent-content/agent-content";
import type { Outcome } from "@/components/agent-content/diagrams/renderer";
import { MarkdownField } from "./markdown-field";

// The renderer, faked: every diagram draws as an image named by its source's length and theme.
vi.mock("@/components/agent-content/diagrams/renderer", () => ({
  requestDiagram: (source: string, theme: string, listener: (outcome: Outcome) => void) => {
    queueMicrotask(() => listener({ drawn: { src: `data:image/svg+xml;base64,${btoa(`${theme}:${source}`)}`, width: 300, height: 100 } }));
    return () => undefined;
  },
}));

const ER = "erDiagram\n  accTitle: Orders schema\n  customers ||--o{ orders : places";
const BRIEF = `## Data model\n\n\`\`\`mermaid\n${ER}\n\`\`\``;

function Field({ start = "" }: { start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <span id="label">Brief</span>
      <MarkdownField id="box" labelledBy="label" value={value} onChange={setValue} rows={6} preview />
      <output data-testid="saved">{value}</output>
    </>
  );
}

describe("Write | Preview in the Markdown field (MERMAID.md D1, MM-05)", () => {
  it("previews the draft as saving shows it, diagram included, and leaves the text alone", async () => {
    const user = userEvent.setup();
    render(<Field start={BRIEF} />);
    const field = document.querySelector('[data-slot="markdown-field"]') as HTMLElement;
    const choice = within(field).getByRole("group", { name: "Write or preview" });
    expect(within(choice).getByRole("button", { name: "Write" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(choice).getByRole("button", { name: "Preview" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    const previewed = await within(field).findByRole("img", { name: "Entity relationship diagram: Orders schema" });

    const { container } = render(<AgentContent author={{ name: "You", kind: "person", viewer: true }} body={BRIEF} bare diagrams ownText />);
    const saved = await within(container).findByRole("img", { name: "Entity relationship diagram: Orders schema" });
    expect(previewed.getAttribute("src")).toBe(saved.getAttribute("src"));

    await user.click(within(choice).getByRole("button", { name: "Write" }));
    expect(screen.getByRole("textbox")).toHaveValue(BRIEF);
    expect(screen.getByTestId("saved").textContent).toBe(BRIEF);
  });

  it("isn't there unless the field asks, as a thread's box doesn't (issue 735)", () => {
    render(<MarkdownField id="plain" label="Post a message" value="" onChange={() => undefined} />);
    expect(screen.queryByRole("group", { name: "Write or preview" })).toBeNull();
  });

  it("says when there's nothing to preview", async () => {
    const user = userEvent.setup();
    render(<Field />);
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByText("Nothing to preview.")).toBeInTheDocument();
  });
});
