import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Server components, called and their result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const asked: string[] = [];
let room: Record<string, unknown>;

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    asked.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_me", orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room, isArchived: (r: { status: string }) => r.status === "archived" }));

const { default: Decisions } = await import("./page");
const { default: DecisionPage } = await import("./[decision]/page");
const params = Promise.resolve({ id: "ws_1" });
const LIST = "/api/v1/workspaces/ws_1/decisions";
const summary = (n: number, extra: object = {}) => ({ id: `dec_${n}`, key: `ADR-000${n}`, title: `Decision ${n}`, category: "architecture", status: "proposed", superseded_by: null, author_id: null, version: 1, created_at: 0, updated_at: 86_400_000, archived_at: null, ...extra });

beforeEach(() => {
  setUrl("/w/ws_1/decisions");
  replies.clear();
  asked.length = 0;
  room = { id: "ws_1", name: "Room", owner: "per_owner", status: "active", policy_version: 3 };
});

describe("Decisions", () => {
  it("says what belongs here when there's nothing, and offers to propose only to those who may", async () => {
    replies.set(LIST, { ok: true, data: { decisions: [], can: { propose: true, decide: false } } });
    const { unmount } = render(await Decisions({ params }));
    expect(screen.getByText("No decisions yet.")).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: "New decision" })) expect(link).toHaveAttribute("href", "/w/ws_1/decisions/new");
    unmount();
    replies.set(LIST, { ok: true, data: { decisions: [], can: { propose: false, decide: false } } });
    render(await Decisions({ params }));
    expect(screen.getByText("No decisions yet.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New decision" })).toBeNull();
  });

  it("lists each record's key, title, category, status and date, linking to it", async () => {
    replies.set(LIST, { ok: true, data: { decisions: [summary(1, { status: "accepted" }), summary(2, { category: "delivery", key: "DDR-0001" })], can: { propose: false, decide: false } } });
    render(await Decisions({ params }));
    const rows = within(screen.getByRole("list", { name: "Decisions" })).getAllByRole("link");
    expect(rows[0]).toHaveAttribute("href", "/w/ws_1/decisions/dec_1");
    expect(rows[0]).toHaveTextContent("ADR-0001Decision 1ArchitectureAccepted1970-01-02");
    expect(rows[1]).toHaveTextContent("DDR-0001Decision 2DeliveryProposed");
    expect(screen.queryByRole("link", { name: "New decision" })).toBeNull();
  });

  it("lists the records that aren't archived by default, and the archived ones in their own view (issue 832)", async () => {
    replies.set(LIST, { ok: true, data: { decisions: [summary(1)], can: { propose: true, decide: true } } });
    const { unmount } = render(await Decisions({ params }));
    expect(asked).toEqual([LIST]);
    const views = screen.getByRole("navigation", { name: "Decision views" });
    expect(within(views).getByRole("link", { name: "Current" })).toHaveAttribute("aria-current", "page");
    expect(within(views).getByRole("link", { name: "Archived" })).toHaveAttribute("href", "/w/ws_1/decisions?view=archived");
    unmount();
    asked.length = 0;
    replies.set(LIST, { ok: true, data: { decisions: [summary(2, { status: "rejected", archived_at: 5 })], can: { propose: true, decide: true } } });
    const shown = render(await Decisions({ params, searchParams: Promise.resolve({ view: "archived" }) }));
    expect(asked).toEqual([`${LIST}?archived=true`]);
    expect(within(screen.getByRole("navigation", { name: "Decision views" })).getByRole("link", { name: "Archived" })).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByRole("list", { name: "Decisions" })).getByRole("link")).toHaveAttribute("href", "/w/ws_1/decisions/dec_2");
    shown.unmount();
    replies.set(LIST, { ok: true, data: { decisions: [], can: { propose: true, decide: true } } });
    render(await Decisions({ params, searchParams: Promise.resolve({ view: "archived" }) }));
    expect(screen.getByText("No archived decisions.")).toBeInTheDocument();
  });

  it("offers no proposing in an archived room", async () => {
    room.status = "archived";
    replies.set(LIST, { ok: true, data: { decisions: [summary(1)], can: { propose: true, decide: true } } });
    render(await Decisions({ params }));
    expect(screen.queryByRole("link", { name: "New decision" })).toBeNull();
    expect(screen.getByText(/This workroom is archived/)).toBeInTheDocument();
  });

  it("says a record from elsewhere isn't in this workroom", async () => {
    render(await DecisionPage({ params: Promise.resolve({ id: "ws_1", decision: "dec_other" }) }));
    expect(screen.getByText("That decision isn't in this workroom.")).toBeInTheDocument();
  });
});
