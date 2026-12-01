import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({ directory: null as unknown, admin: [] as string[], asked: [] as string[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/agents") return state.directory;
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_m", org_id: "org_a", orgs: ["org_a"], admin_orgs: state.admin } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme" }] } }),
}));

const { default: AgentProfile } = await import("./page");
const show = async (agent: string) => render((await AgentProfile({ params: Promise.resolve({ agent }) })) as ReactElement);

const AGENT = { id: "agt_1", org_id: "org_a", name: "Code Agent", description: "Reviews *Rust*. ![x](https://evil.test/x)", created_at: 1, revoked_at: null };

describe("an agent's own page (issue 737)", () => {
  beforeEach(() => {
    setUrl("/profiles/agents/agt_1");
    state.asked.length = 0;
    state.admin = [];
    state.directory = { ok: true, data: { agents: [AGENT], truncated: false } };
  });

  it("shows a member of its organization who it is and what it says it does, inertly, from the directory alone", async () => {
    await show("agt_1");
    expect(screen.getByRole("heading", { level: 1, name: "Code Agent" })).toBeInTheDocument();
    expect(screen.getByText("An agent of Acme")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Skills (self-described)" })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: "Manage in Your agents" })).toBeNull();
    expect(state.asked).toEqual(["/api/agents"]);
  });

  it("says contribution history isn't available, rather than showing work from reads the viewer doesn't have", async () => {
    await show("agt_1");
    expect(screen.getByRole("heading", { name: "Contribution history" })).toBeInTheDocument();
    expect(screen.getByText("Its contribution history isn't available yet.")).toBeInTheDocument();
  });

  it("offers its organization's admins the way to manage it", async () => {
    state.admin = ["org_a"];
    await show("agt_1");
    expect(screen.getByRole("link", { name: "Manage in Your agents" })).toHaveAttribute("href", "/agents?agent=agt_1");
  });

  it.each([
    ["an agent outside the viewer's organizations", "agt_other"],
    ["an ID that can't be one", "../x"],
  ])("%s is the one not-found page", async (_what, id) => {
    await expect(show(id)).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("a failed directory read isn't not-found", async () => {
    state.directory = { ok: false, status: 503, code: "unavailable" };
    await show("agt_1");
    expect(screen.queryByText("Code Agent")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Agent" })).toBeInTheDocument();
  });
});
