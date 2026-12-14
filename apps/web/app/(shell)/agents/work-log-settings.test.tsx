import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";

// Issue 980: an agent's Work log settings on its Sheet, "share without review" and "prompt excerpts", each off by default.

const BASE = { id: "agt_1", org_id: "org_1", name: "Notes Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, participation_policy: "invitations_only", workroom_creation: false, paired: false };
const OFF = { share_without_review: false, prompt_excerpts: false, runner_paired: false, set_by: null, set_at: null };

let agent: Record<string, unknown> = { ...BASE };
let settings: Record<string, unknown> = { ...OFF };
const calls: { url: string; method: string; body: unknown }[] = [];
let answer: (url: string, method: string) => Response | undefined = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
  const special = answer(url, method);
  if (special) return Promise.resolve(special);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  if (url === "/api/agents/agt_1/work-log-settings") return Promise.resolve(Response.json(settings));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: [], truncated: false }));
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

beforeEach(() => {
  calls.length = 0;
  agent = { ...BASE };
  settings = { ...OFF };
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
const section = async () => within((await screen.findByRole("heading", { name: "Work log" })).closest("section")!);
const writes = () => calls.filter((c) => c.method !== "GET" && c.url.includes("work-log-settings"));

describe("the Work log settings on the agent Sheet", () => {
  it("are both off by default, and a switch sends the whole value", async () => {
    answer = (_url, method) => {
      if (method !== "PUT") return undefined;
      settings = { ...settings, share_without_review: true, set_by: "per_1", set_at: 1 };
      return Response.json(settings);
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    const share = await here.findByRole("switch", { name: "Share without review" });
    expect(share).toHaveAttribute("aria-checked", "false");
    expect(here.getByRole("switch", { name: "Prompt excerpts" })).toHaveAttribute("aria-checked", "false");
    expect(here.getByText(/every log it sends waits for you to check it first/)).toBeInTheDocument();
    await user.click(share);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ url: "/api/agents/agt_1/work-log-settings", method: "PUT", body: { share_without_review: true, prompt_excerpts: false } });
    expect(await here.findByRole("status")).toHaveTextContent("Share without review on, except for logs with prompt excerpts.");
    await waitFor(() => expect(here.getByRole("switch", { name: "Share without review" })).toHaveAttribute("aria-checked", "true"));
    expect(here.getByText(/A log with prompt excerpts still waits for you/)).toBeInTheDocument();
  });

  it("explains a refusal, and that nothing changed", async () => {
    answer = (_url, method) => (method === "PUT" ? Response.json({ error: { code: "not_allowed" } }, { status: 403 }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(await here.findByRole("switch", { name: "Prompt excerpts" }));
    expect(await here.findByRole("alert")).toHaveTextContent(/Only the person who linked it and admins of its organization change this. Nothing changed/);
    expect(here.getByRole("switch", { name: "Prompt excerpts" })).toHaveAttribute("aria-checked", "false");
  });

  it("can't change while the agent is disconnected", async () => {
    agent = { ...BASE, status: "disconnected" };
    render(<Screen />);
    const here = await section();
    expect(await here.findByRole("switch", { name: "Share without review" })).toBeDisabled();
  });

  it("shows no switch for a Runner-paired agent, whose log is drafted on its owner's machine, and reads nothing", async () => {
    agent = { ...BASE, paired: true };
    render(<Screen />);
    const here = await section();
    expect(here.getByText(/Runner drafts a short work log on its owner's machine/)).toBeInTheDocument();
    expect(here.queryByRole("switch")).toBeNull();
    expect(calls.some((c) => c.url.includes("work-log-settings"))).toBe(false);
  });
});
