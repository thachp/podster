import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { DecisionEditor } from "./decision-editor";

type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent: Sent[] = [];

beforeEach(() => {
  setUrl("/w/ws_1/decisions/new");
  sent.length = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ id: "dec_9", key: "PDR-0001" }), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const more = () => screen.getByText("More details").closest("details")!;

describe("proposing a decision", () => {
  it("proposes with only a title, the default category and its context, and opens what it made", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="product" tasks={[]} />);
    expect(screen.getByRole("radio", { name: "Product" })).toBeChecked();
    expect(more().open).toBe(false);
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Ship public repositories first");
    await userEvent.type(screen.getByRole("textbox", { name: "Context" }), "Two repo kinds compete.");
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    await screen.findByText("Proposed PDR-0001.");
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions", body: { title: "Ship public repositories first", category: "product", deciders: [], references: [], task_ids: [], context: "Two repo kinds compete.", outcome: "", rationale: "", consequences: "" } }]);
    expect(currentUrl()).toBe("/w/ws_1/decisions/dec_9");
  });

  it("keeps the lean template's other fields, deciders and tasks under More details, and sends them", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="product" tasks={[{ id: "tsk_1", title: "Link repositories" }]} />);
    expect(screen.queryByText("Decision drivers")).toBeNull();
    expect(more()).toContainElement(screen.getByText("Trade-offs"));
    expect(more()).toContainElement(screen.getByRole("textbox", { name: "Deciders" }));
    await userEvent.click(screen.getByText("More details"));
    expect(more().open).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Ship public repositories first");
    await userEvent.type(screen.getByRole("textbox", { name: "Context" }), "Why");
    await userEvent.type(screen.getByRole("textbox", { name: "Deciders" }), "Owner{Enter}{Enter}Planner agent");
    await userEvent.click(screen.getByRole("checkbox", { name: "Link repositories" }));
    // Closing and reopening the section keeps what's in it.
    await userEvent.click(screen.getByText("More details"));
    expect(more().open).toBe(false);
    await userEvent.click(screen.getByText("More details"));
    expect(screen.getByRole("textbox", { name: "Deciders" })).toHaveValue("Owner\n\nPlanner agent");
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    await screen.findByText("Proposed PDR-0001.");
    expect(sent[0]?.body).toMatchObject({ context: "Why", deciders: ["Owner", "Planner agent"], task_ids: ["tsk_1"] });
  });

  it("keeps a detail written for one category when the category changes and back", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="architecture" tasks={[]} />);
    await userEvent.click(screen.getByText("More details"));
    await userEvent.type(screen.getByRole("textbox", { name: "Decision drivers" }), "Latency");
    await userEvent.click(screen.getByRole("radio", { name: "Product" }));
    expect(screen.queryByText("Decision drivers")).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Architecture" }));
    for (const label of ["Context and problem statement", "Decision drivers", "Considered options", "Decision outcome", "Why it wins", "Consequences"]) expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Decision drivers" })).toHaveValue("Latency");
  });

  it("won't propose without a title and context: it says so beside each and focuses the first", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="product" tasks={[]} />);
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    expect(screen.getByText("Write a title.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "   ");
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "A title");
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    expect(screen.queryByText("Write a title.")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Context" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Context" })).toHaveAccessibleDescription(/Write the context/);
    expect(sent).toEqual([]);
  });

  it("still saves an existing record with no context, since that's never required of what's already there", async () => {
    const record = { id: "dec_1", key: "PDR-0001", title: "Old", category: "product", status: "proposed", superseded_by: null, author_id: null, version: 2, created_at: 0, updated_at: 0, archived_at: null, archived_by: null, context: "", drivers: "", options: "", outcome: "", rationale: "", consequences: "", deciders: [], references: [], tasks: [], replacement: null, supersedes: [], history: [], can: { edit: true, decide: false, archive: false } } as const;
    render(<DecisionEditor roomId="ws_1" record={{ ...record, deciders: [], references: [], tasks: [], supersedes: [], history: [] }} tasks={[]} onDone={() => {}} />);
    expect(screen.queryByRole("radio")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved. It's still proposed.");
    expect(sent[0]?.body).toMatchObject({ version: 2, title: "Old", context: "" });
  });
});
