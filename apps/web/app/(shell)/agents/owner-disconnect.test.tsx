import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { AgentList, type AgentRow } from "./agent-list";

const agent = { id: "agt_1", org_id: "org_1", name: "Code Agent", description: null, created_at: 1, revoked_at: null, archived_at: null };
const row = (over: Partial<AgentRow> = {}): AgentRow => ({ agent, organization: "Acme", canOpen: false, linkedByYou: true, ...over });
const other: AgentRow = { agent: { ...agent, id: "agt_2", name: "Plan Agent" }, organization: "Acme", canOpen: false, linkedByYou: false };

type Call = { url: string; method: string; key: string | null };
let sent: Call[];
let answer: () => Response | Promise<Response>;

beforeEach(() => {
  setUrl("/agents");
  sent = [];
  answer = () => Response.json({ id: "agt_1", status: "disconnected", generation: 2 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? "GET", key: new Headers(init.headers).get("idempotency-key") });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

const item = (name: string) => screen.getAllByRole("listitem").find((li) => li.textContent?.includes(name)) as HTMLElement;

describe("an owner who isn't an admin, on Your agents", () => {
  it("gets Disconnect on the agent they linked and nothing else; other agents stay closed", async () => {
    render(<AgentList rows={[row(), other]} truncated={false} canConnect={false} />);
    const mine = item("Code Agent");
    expect(mine).toHaveTextContent("You linked this agent. Its organization's admins manage it; you can disconnect it.");
    expect(within(mine).getAllByRole("button").map((button) => button.textContent)).toEqual(["Disconnect…"]);
    expect(within(mine).queryByRole("link")).toBeNull();
    for (const word of ["Reconnect", "Rename", "Archive"]) expect(mine).not.toHaveTextContent(word);
    const theirs = item("Plan Agent");
    expect(theirs).toHaveTextContent("Details are for this organization's admins");
    expect(within(theirs).queryByRole("button")).toBeNull();
    // Nothing is read for either: an owner who isn't an admin can't read the agent.
    expect(sent).toEqual([]);
  });

  it("asks first, without quoting the agent's name, then disconnects once with a key", async () => {
    let release: (response: Response) => void = () => undefined;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    render(<AgentList rows={[row()]} truncated={false} canConnect={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    const confirm = screen.getByRole("group", { name: "Disconnect the agent you linked" });
    expect(confirm).toHaveTextContent("Disconnect the agent you linked from every workroom?");
    expect(confirm).toHaveTextContent("Only an admin of Acme can reconnect it");
    expect(confirm).not.toHaveTextContent("Code Agent");
    expect(sent).toEqual([]);
    const go = within(confirm).getByRole("button", { name: "Disconnect" });
    await userEvent.dblClick(go);
    expect(go).toBeDisabled();
    expect(within(confirm).getByRole("button", { name: "Keep connected" })).toBeDisabled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "/api/agents/agt_1/disconnect", method: "POST" });
    expect(sent[0].key).toBeTruthy();
    release(Response.json({ id: "agt_1", status: "disconnected", generation: 2 }));
    // The demo's done state, kept by the list: no refresh, which would read the link as gone.
    expect(await screen.findByText("Access revoked. Only an admin of Acme can reconnect it.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/You linked this agent/)).toBeNull();
    expect(routerCalls.refresh).toBe(0);
  });

  it("Keep connected sends nothing", async () => {
    render(<AgentList rows={[row()]} truncated={false} canConnect={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep connected" }));
    expect(screen.getByRole("button", { name: "Disconnect…" })).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("says a refusal changed nothing", async () => {
    answer = () => Response.json({ error: { code: "agent_not_found", message: "agent_not_found" } }, { status: 404 });
    render(<AgentList rows={[row()]} truncated={false} canConnect={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByText(/You can't disconnect this agent any more\..*Nothing changed\./)).toBeInTheDocument();
  });

  it("shows a disconnected one as revoked, with nothing to press", async () => {
    render(<AgentList rows={[row({ agent: { ...agent, revoked_at: 5 } })]} truncated={false} canConnect={false} />);
    await userEvent.click(screen.getByText(/Access revoked \(1\)/));
    expect(screen.getByText("Access revoked. Only an admin of Acme can reconnect it.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("leaves an admin who linked it with the admin's Sheet, not this control", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ id: "agt_1", status: "active" }));
    render(<AgentList rows={[row({ canOpen: true })]} truncated={false} canConnect />);
    expect(screen.getByRole("link", { name: /Code Agent/ })).toHaveAttribute("href", "/agents?agent=agt_1");
    expect(screen.queryByRole("button", { name: "Disconnect…" })).toBeNull();
    expect(screen.queryByText(/You linked this agent/)).toBeNull();
  });

  it("has no axe violations", async () => {
    const { container } = render(<AgentList rows={[row(), other]} truncated={false} canConnect={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
