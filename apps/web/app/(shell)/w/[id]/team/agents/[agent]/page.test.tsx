import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({ room: null as unknown, asked: [] as string[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path === "/api/agents") return { ok: true, data: { agents: [{ id: "agt_1", name: "Code Agent" }] } };
    if (path.startsWith("/api/v1/workspaces/ws_1/tasks?"))
      return {
        ok: true,
        data: {
          tasks: [
            { id: "tsk_1", title: "Mine", status: "accepted", requester: "per_o", reviewer: "per_o", assignee: "agt_1", version: 1, submission_no: 0 },
            { id: "tsk_2", title: "Someone else's", status: "accepted", requester: "per_o", reviewer: "per_o", assignee: "agt_2", version: 1, submission_no: 0 },
          ],
          next_cursor: "tsk_2",
        },
      };
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_o", org_id: "org_a", orgs: ["org_a"], admin_orgs: ["org_a"] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
  rateLimited: async () => {
    throw new Error("rate limited");
  },
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: AgentInRoom } = await import("./page");
const show = async (agent: string) => render((await AgentInRoom({ params: Promise.resolve({ id: "ws_1", agent }) })) as ReactElement);

describe("an agent's page, on the server", () => {
  beforeEach(() => {
    setUrl("/w/ws_1/team/agents/agt_1");
    state.asked.length = 0;
    state.room = {
      id: "ws_1",
      name: "Billing",
      owner: "per_o",
      owner_org: "org_a",
      status: "active",
      policy_version: 2,
      members: [
        { principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" },
        { principal_id: "per_m", kind: "person", org_id: "org_a", role: "member" },
      ],
    };
  });

  it("shows only this agent's work from the newest page, and says older work wasn't read", async () => {
    await show("agt_1");
    expect(screen.getByRole("link", { name: "Mine" })).toBeInTheDocument();
    expect(screen.queryByText("Someone else's")).toBeNull();
    expect(screen.getByText(/newest tasks only/)).toBeInTheDocument();
  });

  it("is the not-found page for an agent the room's read doesn't list, a person, or an ID of another shape, without reading tasks", async () => {
    for (const agent of ["agt_9", "per_m", "agt_1.x"]) await expect(show(agent)).rejects.toBeInstanceOf(NotFoundSignal);
    expect(state.asked.filter((path) => path.includes("/tasks"))).toEqual([]);
  });
});
