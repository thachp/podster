import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { linesOfMarkdown } from "./lines";
import { MarkdownField, NOTES } from "./markdown-field";

// This file tests the real editor, which test/setup.ts keeps out of other component tests.
vi.unmock("@/components/markdown-editor/rich-loader");

let latest = "";
function Field({ start = "", autoFocus = false }: { start?: string; autoFocus?: boolean }) {
  const [value, setValue] = useState(start);
  latest = value;
  return (
    <>
      <span id="label">Post a message</span>
      <span id="hint">Everyone on this task reads it.</span>
      <MarkdownField id="box" labelledBy="label" describedBy="hint" value={value} autoFocus={autoFocus} onChange={setValue} />
    </>
  );
}
const field = () => document.querySelector('[data-slot="markdown-field"]') as HTMLElement;
const rich = async () => waitFor(() => expect(field()).toHaveAttribute("data-mode", "rich"));

/** A paste, as a browser sends one: plain and HTML text that differ, so taking the HTML would show. */
function paste(target: HTMLElement, plain: string, html = `<b onclick="window.pwned=1">${plain}</b><img src=x onerror="window.pwned=2">`) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { getData: (type: string) => (type === "text/plain" ? plain : type === "text/html" ? html : ""), types: ["text/plain", "text/html"], files: [] } });
  fireEvent(target, event);
}

describe("the Markdown field", () => {
  it("is a plain box until focused, then loads the editor with the same name, description and text", async () => {
    render(<Field start="Some **bold** and file_name" />);
    const box = screen.getByRole("textbox", { name: "Post a message" });
    expect(box.tagName).toBe("TEXTAREA");
    expect(field()).toHaveAttribute("data-mode", "plain");
    act(() => box.focus());
    await rich();
    const editor = screen.getByRole("textbox", { name: "Post a message" });
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(editor).toHaveAttribute("aria-multiline", "true");
    expect(editor).toHaveAccessibleDescription("Everyone on this task reads it.");
    await waitFor(() => expect(editor.querySelector("strong, .font-semibold")).toHaveTextContent("bold"));
    // Where focus goes is the browser run's to check (e2e/a11y.mjs): jsdom doesn't move it into a contenteditable.
    expect(latest).toBe("Some **bold** and file_name");
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeInTheDocument();
  });

  it("takes focus with it when it replaces the focused plain box, and leaves it alone once the keyboard has moved on", async () => {
    const first = render(<Field start="hello" />);
    act(() => screen.getByRole("textbox", { name: "Post a message" }).focus());
    await rich();
    expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveFocus();
    first.unmount();

    render(
      <>
        <Field start="hello" />
        <button type="button">Elsewhere</button>
      </>,
    );
    act(() => screen.getByRole("textbox", { name: "Post a message" }).focus());
    // The keyboard moves on while the editor's code is still loading (CI run 46551900138).
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    await rich();
    // Let the editor's effects and pending updates run. The browser run in e2e/a11y.mjs checks this with real timing.
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });

  it("puts the Markdown toggle at the top right, beside a header, when it's given one, and still toggles", async () => {
    const user = userEvent.setup();
    function Headed() {
      const [value, setValue] = useState("hello");
      return <MarkdownField id="box" labelledBy="label" value={value} autoFocus onChange={setValue} header={<span id="label">Context</span>} />;
    }
    render(<Headed />);
    await rich();
    const toggle = screen.getByRole("button", { name: "Markdown" });
    const row = screen.getByText("Context").parentElement!;
    expect(row).toContainElement(toggle);
    expect(row.compareDocumentPosition(screen.getByRole("textbox", { name: "Context" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Markdown" })).toHaveLength(1);
    await user.click(toggle);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Context" }).tagName).toBe("TEXTAREA"));
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  it("moves focus into the box that the Markdown toggle shows, each way", async () => {
    const user = userEvent.setup();
    render(<Field start="hello" autoFocus />);
    await rich();
    const toggle = screen.getByRole("button", { name: "Markdown" });
    await user.click(toggle);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveFocus());
    expect(screen.getByRole("textbox", { name: "Post a message" }).tagName).toBe("TEXTAREA");
    // Back to formatting: the toggle keeps focus as it's clicked, and the editor takes it anyway, because the person asked.
    await user.click(toggle);
    await rich();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveFocus());
    expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveAttribute("contenteditable", "true");
  });

  it("keeps text the editor would change in the plain box, says why, and changes nothing", async () => {
    render(<Field start={"An escape: \\_x"} autoFocus />);
    await screen.findByText(NOTES.wouldChange);
    expect(field()).toHaveAttribute("data-mode", "plain");
    expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveValue("An escape: \\_x");
    expect(latest).toBe("An escape: \\_x");
  });

  it("shows exactly what's saved under Markdown, and goes back", async () => {
    const user = userEvent.setup();
    render(<Field start={"- one\n- two"} autoFocus />);
    await rich();
    const toggle = screen.getByRole("button", { name: "Markdown" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(screen.getByRole("textbox", { name: "Post a message" })).toHaveValue("- one\n- two");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    await rich();
    expect(screen.getByRole("textbox", { name: "Post a message" }).querySelectorAll("li")).toHaveLength(2);
  });

  it("takes only the plain text of a paste, writes it as typed, and runs nothing", async () => {
    render(<Field autoFocus />);
    await rich();
    const editor = screen.getByRole("textbox", { name: "Post a message" });
    paste(editor, "_id ~/foo C:\\Users\\me **x**");
    // Read back as the renderer reads it, it's exactly what was pasted: `**x**` is escaped so it doesn't turn bold.
    await waitFor(() => expect(linesOfMarkdown(latest).flatMap((line) => line.runs.map((run) => run.text)).join("")).toBe("_id ~/foo C:\\Users\\me **x**"));
    expect(linesOfMarkdown(latest)[0].runs.every((run) => !run.bold)).toBe(true);
    expect(editor.querySelector("img, b[onclick]")).toBeNull();
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it.each(["insertReplacementText", "insertFromPaste", "insertFromDrop", "insertFromYank"])("takes only the plain text of a %s input, so the HTML importer never runs", async (inputType) => {
    render(<Field autoFocus />);
    await rich();
    const editor = screen.getByRole("textbox", { name: "Post a message" });
    const event = new Event("beforeinput", { bubbles: true, cancelable: true });
    Object.assign(event, {
      inputType,
      dataTransfer: { getData: (type: string) => (type === "text/plain" ? "plain words" : type === "text/html" ? '<img src=x onerror="window.pwned=3"><b>other</b>' : ""), types: ["text/plain", "text/html"], files: [] },
      getTargetRanges: () => [],
    });
    fireEvent(editor, event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(latest).toBe("plain words"));
    expect(editor.querySelector("img, b")).toBeNull();
    expect(editor).not.toHaveTextContent("other");
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it("says it's required, in either box", async () => {
    render(
      <MarkdownField id="req" label="Instructions" required autoFocus value="x" onChange={() => undefined} />,
    );
    expect(screen.getByRole("textbox", { name: "Instructions" })).toBeRequired();
    await rich();
    expect(screen.getByRole("textbox", { name: "Instructions" })).toHaveAttribute("aria-required", "true");
  });

  it("puts a paste too large for the editor in the plain box, at the end, and says so", async () => {
    render(<Field start="Start" autoFocus />);
    await rich();
    const editor = screen.getByRole("textbox", { name: "Post a message" });
    paste(editor, "x".repeat(5000));
    await screen.findByText(NOTES.largePaste);
    expect(field()).toHaveAttribute("data-mode", "plain");
    expect(latest).toBe(`Start${"x".repeat(5000)}`);
  });

  it("moves through the toolbar by arrow keys, as one tab stop", async () => {
    const user = userEvent.setup();
    render(<Field autoFocus />);
    await rich();
    // Enabled once the editor is made.
    await waitFor(() => expect(screen.getByRole("button", { name: "Bold" })).toBeEnabled());
    const buttons = screen.getAllByRole("button").filter((button) => button.closest('[role="toolbar"]'));
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Bold", "Italic", "Inline code", "Link", "Bulleted list", "Numbered list", "Code block"]);
    expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    act(() => buttons[0].focus());
    await user.keyboard("{ArrowRight}");
    expect(buttons[1]).toHaveFocus();
    await user.keyboard("{End}");
    expect(buttons[6]).toHaveFocus();
  });

  it("refuses a link that isn't a web address", async () => {
    const user = userEvent.setup();
    render(<Field autoFocus />);
    await rich();
    await waitFor(() => expect(screen.getByRole("button", { name: "Link" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Link" }));
    const address = screen.getByLabelText("Link address");
    await user.clear(address);
    await user.type(address, "javascript:alert(1)");
    await user.click(screen.getByRole("button", { name: "Add link" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Use a web address");
    expect(latest).toBe("");
  });
});
