import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({
  asked: [] as string[],
  identity: { ok: true, data: { id: "per_a", org_id: "org_a", orgs: ["org_a"], admin_orgs: ["org_a"], inbox_unread: 0 } } as unknown,
  releaseSwitch: { ok: false, status: 404, code: "not_found" } as unknown,
  provisioning: { ok: false, status: 404, code: "not_found" } as unknown,
  installations: { ok: false, status: 404, code: "not_found" } as unknown,
}));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path.endsWith("/release-delegation")) {
      if (state.releaseSwitch === "throw") throw new Error("connection lost");
      return state.releaseSwitch;
    }
    if (path.endsWith("/provisioning-delegation")) return state.provisioning;
    if (path === "/api/github/upstream/installations") {
      if (state.installations === "throw") throw new Error("connection lost");
      return state.installations;
    }
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => state.identity,
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme", personal: 0, role: "admin" }, { id: "org/b c", name: "Odd", personal: 0, role: "admin" }, { id: "org_me", name: "Pat", personal: 1, role: "admin" }] } }),
}));

const { default: NewWorkroom } = await import("./page");
const show = async (query: Record<string, string> = {}) => render((await NewWorkroom({ searchParams: Promise.resolve(query) })) as ReactElement);
const release = () => screen.getByRole("region", { name: "Going live" });
const identity = (org_id: string, admin_orgs: string[]) => ({ ok: true, data: { id: "per_a", org_id, orgs: [org_id], admin_orgs, inbox_unread: 0 } });

describe("release at workroom setup", () => {
  beforeEach(() => {
    setUrl("/workrooms/new");
    state.asked.length = 0;
    state.identity = identity("org_a", ["org_a"]);
    state.releaseSwitch = { ok: false, status: 404, code: "not_found" };
    state.provisioning = { ok: false, status: 404, code: "not_found" };
  });

  it("reads the acting organization's release switch, and shows Unavailable while it answers as a missing route", async () => {
    await show();
    expect(state.asked).toEqual(["/api/v1/orgs/org_a/release-delegation", "/api/v1/orgs/org_a/provisioning-delegation", "/api/github/upstream/installations"]);
    expect(release()).toHaveTextContent("Unavailable");
  });

  it("shows Not configured or Needs approval from the switch's answer", async () => {
    state.releaseSwitch = { ok: true, data: { granted: true, generation: 0, last_take: 0, set_by: null, set_at: null } };
    const first = await show();
    expect(release()).toHaveTextContent("Not configured");
    first.unmount();
    state.releaseSwitch = { ok: true, data: { granted: false, generation: 1, last_take: 1, set_by: "per_op", set_at: 1 } };
    await show();
    expect(release()).toHaveTextContent("Needs approval");
  });

  it("a read that throws, or a 200 of another shape, says it couldn't check, and the page still renders", async () => {
    for (const answer of ["throw", { ok: true, data: null }, { ok: true, data: {} }, { ok: true, data: { granted: "no" } }]) {
      state.releaseSwitch = answer;
      const shown = await show();
      expect(screen.getByRole("heading", { name: "Create a workroom" })).toBeInTheDocument();
      expect(release()).toHaveTextContent("Couldn't check");
      expect(release()).not.toHaveTextContent("taken release away");
      shown.unmount();
    }
  });

  it("encodes the organization's ID in the path", async () => {
    state.identity = identity("org/b c", ["org/b c"]);
    await show();
    expect(state.asked).toEqual(["/api/v1/orgs/org%2Fb%20c/release-delegation", "/api/v1/orgs/org%2Fb%20c/provisioning-delegation", "/api/github/upstream/installations"]);
  });

  it("reads nothing for someone refused, or whose identity couldn't be read", async () => {
    state.identity = identity("org_a", []);
    const refused = await show();
    expect(state.asked).toEqual([]);
    expect(screen.queryByRole("region", { name: "Going live" })).toBeNull();
    refused.unmount();
    state.identity = { ok: false, status: 500, code: "error" };
    await show();
    expect(state.asked).toEqual([]);
    expect(release()).toHaveTextContent("Couldn't check");
  });
});

describe("the rest of the page", () => {
  beforeEach(() => {
    setUrl("/workrooms/new");
    state.asked.length = 0;
    state.identity = identity("org_a", ["org_a"]);
    state.releaseSwitch = { ok: false, status: 404, code: "not_found" };
    state.provisioning = { ok: false, status: 404, code: "not_found" };
    state.installations = { ok: false, status: 404, code: "not_found" };
  });

  it("names the owning organization as plain text, with no picker", async () => {
    await show();
    expect(screen.getByText(/Owned by Acme\. You'll be its owner/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Owned by" })).toBeNull();
    expect(screen.queryByText(/nobody can take this workroom over/)).toBeNull();
  });

  it("says a workroom in a personal organization has no successor", async () => {
    state.identity = identity("org_me", ["org_me"]);
    await show();
    expect(screen.getByText(/nobody can take this workroom over/)).toBeInTheDocument();
  });

  it("offers a new repository only where the provisioning read says the organization holds it", async () => {
    const first = await show();
    expect(screen.getByRole("radio", { name: /New repository/ })).toBeDisabled();
    first.unmount();
    state.provisioning = { ok: true, data: { provider: "github", granted: true, set_by: null, set_at: null } };
    const second = await show();
    expect(screen.getByRole("radio", { name: /New repository/ })).toBeEnabled();
    second.unmount();
    state.provisioning = { ok: true, data: { provider: "github", granted: false, set_by: "per_op", set_at: 1 } };
    await show();
    expect(screen.getByRole("radio", { name: /New repository/ })).toBeDisabled();
    expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("taken managed repositories away");
  });

  it("offers no Going-live switch, domain or existing repository at creation", async () => {
    state.releaseSwitch = { ok: true, data: { granted: true, generation: 0, last_take: 0, set_by: null, set_at: null } };
    await show();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/podster\.site|own domain/i)).toBeNull();
    expect(screen.queryByText(/my GitHub repository/i)).toBeNull();
    expect(screen.queryByText(/task list first/i)).toBeNull();
  });

  describe("Use my GitHub repository (issue 741)", () => {
    beforeEach(() => {
      state.provisioning = { ok: true, data: { provider: "github", granted: true, set_by: null, set_at: null } };
    });

    it("is hidden while the installations read answers as a missing route, or throws, and the outcome word is then ignored", async () => {
      const first = await show({ github: "connected" });
      expect(screen.queryByRole("radio", { name: /Use my GitHub repository/ })).toBeNull();
      expect(screen.queryByText(/Podster can read your repositories now/)).toBeNull();
      first.unmount();
      state.installations = "throw";
      await show();
      expect(screen.queryByRole("radio", { name: /Use my GitHub repository/ })).toBeNull();
    });

    it("is offered once the read answers, asking to install on GitHub without a GitHub token", async () => {
      state.installations = { ok: false, status: 401, code: "upstream_authorization_required" };
      await show();
      expect(screen.getByRole("radio", { name: /Use my GitHub repository/ })).toBeEnabled();
      expect(screen.getByRole("radio", { name: /Use my GitHub repository/ })).not.toBeChecked();
    });

    it("opens the picker on the way back from GitHub, with the outcome's words", async () => {
      state.installations = { ok: false, status: 401, code: "upstream_authorization_required" };
      await show({ github: "requested" });
      expect(screen.getByRole("radio", { name: /Use my GitHub repository/ })).toBeChecked();
      expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("Your GitHub organization's owner has to approve Podster. Come back once they have.");
    });

    it("ignores an outcome word it doesn't know", async () => {
      state.installations = { ok: false, status: 401, code: "upstream_authorization_required" };
      await show({ github: "<b>hi</b>" });
      expect(screen.getByRole("radio", { name: /Use my GitHub repository/ })).not.toBeChecked();
    });
  });
});
