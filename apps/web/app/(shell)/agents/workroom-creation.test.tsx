import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";

// Issue 972: an organization admin's switch that lets an agent create workrooms there, on the agent Sheet.

const BASE = { id: "agt_1", org_id: "org_1", name: "Code Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, participation_policy: "invitations_only", workroom_creation: false };

let agent: Record<string, unknown> = { ...BASE };
const calls: { url: string; method: string; body: unknown }[] = [];
let answer: (url: string, method: string) => Response | undefined = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
  const special = answer(url, method);
  if (special) return Promise.resolve(special);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: [], truncated: false }));
  if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Promise.resolve(Response.json({ events: [], acked_seq: 0, unread: 0, dropped: 0 }));
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

beforeEach(() => {
  calls.length = 0;
  agent = { ...BASE };
  answer = () => undefined;
  vi.stubGlobal("fetch", vi.fn(server));
  setUrl("/agents?agent=agt_1");
});

const Screen = () => (
  <>
    <SheetLink param="agent" target="agt_1">
      Open it
    </SheetLink>
    <AgentSheet organizations={[{ id: "org_1", name: "Acme" }]} descriptions={{}} />
  </>
);
const section = async () => within((await screen.findByRole("heading", { name: "Can create workrooms" })).closest("section")!);
const writes = () => calls.filter((c) => c.method !== "GET" && c.url.includes("workroom-creation"));

describe("the workroom-creation switch on the agent Sheet", () => {
  it("is off by default, and turning it on sends the whole value", async () => {
    answer = (_url, method) => {
      if (method !== "PUT") return undefined;
      agent = { ...agent, workroom_creation: true };
      return Response.json({ allowed: true, set_at: 1 });
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    const toggle = here.getByRole("switch", { name: "Can create workrooms" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(here.getByText(/Being in another workroom doesn't let it create one/)).toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ url: "/api/agents/agt_1/workroom-creation", method: "PUT", body: { allowed: true } });
    expect(await here.findByText(/It can create private workrooms here/)).toBeInTheDocument();
    await waitFor(() => expect(here.getByRole("switch", { name: "Can create workrooms" })).toHaveAttribute("aria-checked", "true"));
  });

  it("turning it off says the workrooms it made stay", async () => {
    agent = { ...BASE, workroom_creation: true };
    answer = (_url, method) => (method === "PUT" ? Response.json({ allowed: false, set_at: 2 }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("switch", { name: "Can create workrooms" }));
    await waitFor(() => expect(writes()[0]?.body).toEqual({ allowed: false }));
    expect(await here.findByRole("status")).toHaveTextContent(/The ones it made stay/);
  });

  it("explains a refusal, and that nothing changed", async () => {
    answer = (_url, method) => (method === "PUT" ? Response.json({ error: { code: "agent_not_found" } }, { status: 404 }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("switch", { name: "Can create workrooms" }));
    expect(await here.findByRole("alert")).toHaveTextContent(/Only an admin of this agent's organization can change this. Nothing changed/);
  });

  it("can't change while the agent is disconnected", async () => {
    agent = { ...BASE, status: "disconnected" };
    render(<Screen />);
    const here = await section();
    expect(here.getByRole("switch", { name: "Can create workrooms" })).toBeDisabled();
  });
});
