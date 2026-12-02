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

describe("proposing a decision", () => {
  it("sends the lean template for a product decision, without an outcome, and opens what it made", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="product" tasks={[{ id: "tsk_1", title: "Link repositories" }]} />);
    expect(screen.queryByText("Decision drivers")).toBeNull();
    expect(screen.getByText("Trade-offs")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Ship public repositories first");
    await userEvent.type(screen.getByRole("textbox", { name: "Deciders" }), "Owner{Enter}{Enter}Planner agent");
    await userEvent.click(screen.getByRole("checkbox", { name: "Link repositories" }));
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    await screen.findByText("Proposed PDR-0001.");
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions", body: { title: "Ship public repositories first", category: "product", deciders: ["Owner", "Planner agent"], references: [], task_ids: ["tsk_1"], context: "", outcome: "", rationale: "", consequences: "" } }]);
    expect(currentUrl()).toBe("/w/ws_1/decisions/dec_9");
  });

  it("switches to the full ADR template, and can't propose without a title", async () => {
    render(<DecisionEditor roomId="ws_1" record={null} category="product" tasks={[]} />);
    await userEvent.click(screen.getByRole("radio", { name: /Architecture/ }));
    for (const label of ["Context and problem statement", "Decision drivers", "Considered options", "Decision outcome", "Why it wins", "Consequences"]) expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Propose" })).toBeDisabled();
  });
});
