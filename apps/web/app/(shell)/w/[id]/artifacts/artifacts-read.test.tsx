import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** A server component, so it's called and its result rendered. The gateway is the only thing replaced. */
const queries = vi.hoisted(() => [] as string[]);
let identity: GatewayResult<unknown>;

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    queries.push(path);
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => identity,
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => ({ id: "ws_1", name: "Launch room", owner: "per_o", status: "active", policy_version: 3, members: [] }), canManageWorkroom: () => true, isArchived: () => false }));
vi.mock("../tasks/go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const { ArtifactsRead } = await import("./artifacts-read");

beforeEach(() => {
  setUrl("/w/ws_1/artifacts");
  queries.length = 0;
  identity = { ok: true, data: { id: "per_me", orgs: [], admin_orgs: [] } };
});

describe("the Artifacts page's reads", () => {
  it("reads no expected outputs, no output's history and no tasks, and shows none (owner, 2026-11-29)", async () => {
    render(await ArtifactsRead({ id: "ws_1" }));
    expect(screen.getByRole("heading", { name: "Artifacts" })).toBeInTheDocument();
    expect(queries.filter((path) => path.includes("/outputs") || path.includes("/tasks"))).toEqual([]);
    expect(screen.queryByText(/expected output/i)).toBeNull();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("says a rate-limited read is that, and offers to try again, rather than the error page", async () => {
    identity = { ok: false, status: 429, code: "rate_limited" };
    render(await ArtifactsRead({ id: "ws_1" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many requests just now/);
    expect(screen.getByRole("button", { name: "try again" })).toBeInTheDocument();
  });

  it("says any other failed read couldn't refresh", async () => {
    identity = { ok: false, status: 503, code: "upstream_unavailable" };
    render(await ArtifactsRead({ id: "ws_1" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Couldn't refresh/);
  });
});
