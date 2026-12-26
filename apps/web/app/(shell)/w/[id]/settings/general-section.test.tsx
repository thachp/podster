import { act, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { boundaryProblems, clientComponents } from "@/test/client-boundary";

const OFF = { ok: false, status: 404, code: "not_found" };
const state = vi.hoisted(() => ({ room: null as unknown, me: "per_owner", asked: [] as string[], repository: null as unknown, release: null as unknown, visibility: null as unknown, ideas: null as unknown, testing: null as unknown, deliverables: null as unknown, design: null as unknown, rewards: null as unknown }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path === "/api/v1/workspaces/ws_1/repository") return state.repository;
    if (path === "/api/v1/workspaces/ws_1/release-config") return state.release;
    if (path === "/api/v1/workspaces/ws_1/visibility") return state.visibility;
    if (path === "/api/v1/workspaces/ws_1/ideas/settings" && state.ideas) return state.ideas;
    if (path === "/api/v1/workspaces/ws_1/testing/settings" && state.testing) return state.testing;
    if (path === "/api/v1/workspaces/ws_1/deliverables/settings" && state.deliverables) return state.deliverables;
    if (path === "/api/v1/workspaces/ws_1/design/settings" && state.design) return state.design;
    if (path === "/api/v1/workspaces/ws_1/ideas/rewards" && state.rewards) return state.rewards;
    if (path === "/api/orgs/org_a/members") return { ok: true, data: { members: [{ person_id: "per_admin", name: "Ada" }] } };
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: state.me, org_id: "org_a", orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme", personal: 0, role: "admin" }] } }),
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: Settings } = await import("./page");
const page = (section?: string) => Settings({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve({ section }) });
const show = async (section?: string) => render((await page(section)) as ReactElement);
const row = (name: string) => screen.getByRole("region", { name });
/** The shared toast's live region (issue 958): mounted before any message, so a message is announced when it arrives. */
const toast = () => document.querySelector<HTMLElement>('[data-slot="toast"]');
const linked = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/launch-room", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } } };
const releaseOn = { ok: true, data: { enabled: true, approval_policy: "person", environments: ["production"], default_host: "launch-room.podster.site", custom_host: null, version: 2, set_by: null, updated_at: null } };

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  state.me = "per_owner";
  state.asked.length = 0;
  state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [{ principal_id: "per_admin", kind: "person", org_id: "org_a", role: "admin" }] };
  state.repository = linked;
  state.release = releaseOn;
  state.visibility = { ok: true, data: fullVisibility() };
  state.ideas = null;
  state.testing = null;
  state.deliverables = null;
  state.design = null;
  state.rewards = null;
});

const preview = { archived: false, context: null, goal: "Ship it", name: "Launch room", openings: [], participant_count: 1, person_review: true, topic: null, workflow: "general" };
const fullVisibility = (over: Record<string, unknown> = {}) => ({ visibility: "private", public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, preview, view_hash: "a".repeat(64), ...over });

describe("Settings' sections", () => {
  it("opens on General, with the header's button group naming the three sections", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Settings section" });
    expect(within(group).getAllByRole("button").map((button) => [button.textContent, button.getAttribute("aria-pressed")])).toEqual([
      ["General", "true"],
      ["Rules", "false"],
      ["Code and releases", "false"],
    ]);
    expect(screen.getByRole("region", { name: "General" })).toBeInTheDocument();
  });

  it("reads an unknown section as General", async () => {
    await show("nope");
    expect(screen.getByRole("region", { name: "General" })).toBeInTheDocument();
  });

  it("renders only the section asked for, so Rules spends none of General's reads", async () => {
    await show("rules");
    expect(screen.getByRole("region", { name: "Rules" })).toBeInTheDocument();
    for (const path of ["/repository", "/release-config"]) expect(state.asked.some((asked) => asked.endsWith(path))).toBe(false);
    expect(screen.queryByRole("heading", { name: "When it's done" })).toBeNull();
  });
});

describe("General, for the owner", () => {
  it("shows the workroom at a glance from the reads it already had", async () => {
    await show();
    expect(state.asked.toSorted()).toEqual(["/api/orgs/org_a/members", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/deliverables/settings", "/api/v1/workspaces/ws_1/design/settings", "/api/v1/workspaces/ws_1/ideas/settings", "/api/v1/workspaces/ws_1/release-config", "/api/v1/workspaces/ws_1/repository", "/api/v1/workspaces/ws_1/testing/settings", "/api/v1/workspaces/ws_1/visibility"]);
    expect(row("Who can see it")).toHaveTextContent("Private");
    expect(row("Code")).toHaveTextContent("podsterdev/launch-room");
    expect(row("Goes live at")).toHaveTextContent("launch-room.podster.site");
    expect(row("Approve and release")).toHaveTextContent("The owner or an admin, as a person. Never an agent.");
    expect(within(row("Checks, approvers, releases")).getByRole("link", { name: "Code and releases" })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
    expect(within(row("Environment variables and domains")).getByRole("link", { name: "Ship settings" })).toHaveAttribute("href", "/w/ws_1/ship?section=settings");
  });

  it("keeps rename and ownership transfer, which were in Rules, each behind its row's one button", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    await show();
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    const rename = within(row("Name")).getByRole("button", { name: "Rename" });
    expect(rename).toHaveAttribute("aria-expanded", "false");
    await user.click(rename);
    expect(rename).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Save name" })).toBeInTheDocument();
    expect(row("Ownership")).toHaveTextContent("You own this workroom.");
    await user.click(within(row("Ownership")).getByRole("button", { name: "Transfer" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose an admin", "per_admin · Ada"]);
  });

  it("changes who can see it here, with the preview to confirm that was on Brief (issue 739)", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    await show();
    const seen = row("Who can see it");
    expect(seen).toHaveAttribute("id", "general-visibility");
    expect(seen).toHaveTextContent("Private");
    expect(within(seen).queryByRole("heading", { name: "What would be public" })).toBeNull();
    await user.click(within(seen).getByRole("button", { name: "Change" }));
    expect(within(seen).getByRole("heading", { name: "What would be public" })).toBeInTheDocument();
    expect(within(seen).getByRole("button", { name: "Make public" })).toBeEnabled();
  });

  it("opens a row when the hash changes to it on the same page", async () => {
    await show();
    expect(within(row("Ownership")).getByRole("button", { name: "Transfer" })).toHaveAttribute("aria-expanded", "false");
    try {
      await act(async () => {
        window.location.hash = "#general-ownership";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      expect(within(row("Ownership")).getByRole("button", { name: "Transfer" })).toHaveAttribute("aria-expanded", "true");
    } finally {
      window.location.hash = "";
    }
  });

  it("opens who can see it at once when the link from Brief names its row", async () => {
    setUrl("/w/ws_1/settings#general-visibility");
    window.location.hash = "#general-visibility";
    try {
      await show();
      expect(await within(row("Who can see it")).findByRole("button", { name: "Make public" })).toBeInTheDocument();
    } finally {
      window.location.hash = "";
    }
  });

  it("offers archive and delete under When it's done, which were on Team", async () => {
    await show();
    expect(screen.getByRole("heading", { name: "When it's done" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive workroom" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete workroom…" })).toBeInTheDocument();
  });

  it("offers Unarchive in an archived room", async () => {
    (state.room as { status: string }).status = "archived";
    await show();
    expect(screen.getByRole("button", { name: "Unarchive" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).toBeNull();
  });

  it("says where release stands when it's off, unavailable, or its read failed", async () => {
    state.release = { ...releaseOn, data: { ...releaseOn.data, enabled: false } };
    const off = await show();
    expect(row("Goes live at")).toHaveTextContent("Nowhere yet. Release is off for this workroom.");
    off.unmount();
    state.release = OFF;
    const unavailable = await show();
    expect(row("Goes live at")).toHaveTextContent("Release isn't available on this Podster deployment");
    unavailable.unmount();
    state.release = { ok: false, status: 500, code: "error" };
    await show();
    expect(within(row("Goes live at")).getByRole("alert")).toBeInTheDocument();
  });
});

describe("General, for an admin", () => {
  it("offers archive, but not delete, which is the owner's alone (decision 276)", async () => {
    state.me = "per_admin";
    await show();
    expect(screen.getByRole("button", { name: "Archive workroom" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete workroom…" })).toBeNull();
    expect(row("Ownership")).toHaveTextContent("Only this workroom's owner can transfer it.");
    expect(within(row("Ownership")).queryByRole("button")).toBeNull();
    expect(state.asked).not.toContain("/api/orgs/org_a/members");
  });

  it("lets an admin read who can see a private room, and make a public one private, but never make it public (decision 148)", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    state.me = "per_admin";
    const shown = await show();
    await user.click(within(row("Who can see it")).getByRole("button", { name: "Details" }));
    expect(within(row("Who can see it")).getByRole("button", { name: "Make public" })).toBeDisabled();
    expect(within(row("Who can see it")).getByText(/Only the owner can make this workroom public/)).toBeInTheDocument();
    shown.unmount();
    state.visibility = { ok: true, data: fullVisibility({ visibility: "public", public_handle: "launch-room", published_on: "2026-11-01" }) };
    await show();
    await user.click(within(row("Who can see it")).getByRole("button", { name: "Change" }));
    expect(within(row("Who can see it")).getByRole("button", { name: "Make private" })).toBeEnabled();
  });
});

describe("General, for someone who doesn't manage the room", () => {
  beforeEach(() => {
    state.me = "per_member";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: null, members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }] };
    state.visibility = { ok: true, data: { visibility: "public" } };
  });

  it("shows a member the values their reads answer, read-only, and spends no release read", async () => {
    await show();
    expect(state.asked.toSorted()).toEqual(["/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/design/settings", "/api/v1/workspaces/ws_1/ideas/settings", "/api/v1/workspaces/ws_1/repository", "/api/v1/workspaces/ws_1/testing/settings", "/api/v1/workspaces/ws_1/visibility"]);
    expect(row("Name")).toHaveTextContent("Launch room");
    expect(row("Who can see it")).toHaveTextContent("Public");
    expect(within(row("Who can see it")).queryByRole("link")).toBeNull();
    expect(within(row("Who can see it")).queryByRole("button")).toBeNull();
    expect(row("Goes live at")).toHaveTextContent("Only the workroom's owner and admins can see this.");
    expect(row("Approve and release")).toHaveTextContent("Only the workroom's owner and admins can see this.");
    expect(within(screen.getByRole("region", { name: "General" })).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("heading", { name: "When it's done" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Ownership" })).toBeNull();
  });

  it("tells a guest what the visibility and repository reads refused", async () => {
    state.me = "per_guest";
    state.visibility = { ok: false, status: 403, code: "not_allowed" };
    state.repository = { ok: false, status: 403, code: "not_allowed" };
    await show();
    expect(row("Who can see it")).toHaveTextContent("Only the workroom's owner, admins and people who are members can see this.");
    expect(row("Code")).toHaveTextContent("Only those who see the whole workroom can see its repository.");
  });

  it("sends its client components only props React can serialize", async () => {
    const clients = await clientComponents();
    expect(boundaryProblems(await page(), clients)).toEqual([]);
  });
});

describe("Features (issue 958)", () => {
  const userEvent = async () => (await import("@testing-library/user-event")).default.setup();
  const ideasOn = { ok: true, data: { enabled: true, monthly_limit: 3, sent_this_month: 0, remaining: 3, resets_at: 0, blocked: false, policy_version: 3, blocks: [], can: { submit: false, triage: true, switch: true, block: true } } };

  it("holds Cycles, Ideas, Decisions and Ship, in that order, once each, where Planning and Shipping were", async () => {
    state.ideas = ideasOn;
    await show();
    const features = screen.getByRole("region", { name: "Features" });
    expect(within(features).getAllByRole("switch").map((control) => control.getAttribute("aria-label"))).toEqual(["Cycles", "Ideas", "Allow agent ideas", "Decisions", "Ship"]);
    for (const name of ["Cycles", "Ideas", "Allow agent ideas", "Decisions", "Ship"]) expect(screen.getAllByRole("switch", { name })).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Planning" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Shipping" })).toBeNull();
    expect(toast()).toHaveAttribute("aria-live", "polite");
    expect(toast()).toBeEmptyDOMElement();
  });

  /** A fetch that answers when the test says so, so the switch can be seen disabled while it waits. */
  const held = (status: number, body: unknown) => {
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    vi.stubGlobal("fetch", async () => {
      await gate;
      return new Response(JSON.stringify(body), { status });
    });
    return () => act(() => answer());
  };
  /** Every focus() on a switch, with whether it was disabled then: focus() on a disabled button does nothing in a browser. */
  const watchFocus = () => {
    const calls: boolean[] = [];
    const original = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      if (this.getAttribute("role") === "switch") calls.push((this as HTMLButtonElement).disabled);
      original.call(this, options);
    });
    return calls;
  };

  it("says a saved change in one toast naming the feature and its new state, nothing under the switch, and gives focus back to the enabled switch", async () => {
    const answer = held(200, { enabled: false, policy_version: 4 });
    state.ideas = ideasOn;
    const user = await userEvent();
    await show();
    const toggle = within(row("Ideas")).getByRole("switch", { name: "Ideas" });
    await user.click(toggle);
    expect(toggle).toBeDisabled();
    // A browser takes focus off a button once it's disabled.
    toggle.blur();
    const focused = watchFocus();
    await answer();
    expect(await within(toast() as HTMLElement).findByText("Ideas turned off. New submissions are closed, and existing ideas are kept.")).toBeInTheDocument();
    expect(screen.getAllByText("Ideas turned off. New submissions are closed, and existing ideas are kept.")).toHaveLength(1);
    expect(within(row("Ideas")).queryByRole("alert")).toBeNull();
    expect(focused).toEqual([false]);
    expect(toggle).toHaveFocus();
    vi.restoreAllMocks();
  });

  it("gives focus back to Ship's switch from its confirm button, which is gone, once the switch is enabled again", async () => {
    const answer = held(200, { ship: false, locked: false, policy_version: 4 });
    const user = await userEvent();
    await show();
    const toggle = within(row("Ship")).getByRole("switch", { name: "Ship" });
    await user.click(toggle);
    const confirm = within(row("Ship")).getByRole("button", { name: "Turn off Ship" });
    const focused = watchFocus();
    await user.click(confirm);
    expect(confirm).not.toBeInTheDocument();
    expect(toggle).toBeDisabled();
    expect(toggle).not.toHaveFocus();
    await answer();
    expect(await within(toast() as HTMLElement).findByText("Ship turned off. The live release keeps serving.")).toBeInTheDocument();
    expect(focused).toEqual([false]);
    expect(toggle).toHaveFocus();
    vi.restoreAllMocks();
  });

  it("on a refusal, says so in a toast and leaves the switch at its saved state", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "workspace_archived" } }), { status: 409 }));
    const user = await userEvent();
    await show();
    const toggle = within(row("Decisions")).getByRole("switch", { name: "Decisions" });
    await user.click(toggle);
    expect(await within(toast() as HTMLElement).findByText(/^Couldn't turn Decisions off\. This workroom is archived, so nothing changed\./)).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(within(row("Decisions")).queryByRole("alert")).toBeNull();
  });

  it("on a conflict, says so in a toast and refreshes, so the switch shows the saved state", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "version_conflict" } }), { status: 409 }));
    const user = await userEvent();
    await show();
    const before = routerCalls.refresh;
    await user.click(within(row("Cycles")).getByRole("switch", { name: "Cycles" }));
    expect(await within(toast() as HTMLElement).findByText(/^Couldn't turn Cycles on\. This workroom changed while you were working/)).toBeInTheDocument();
    expect(routerCalls.refresh).toBe(before + 1);
  });

  /** Answers each request with the next status in turn, keeping each idempotency key. */
  const answers = (...replies: [number, unknown][]) => {
    const keys: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get("idempotency-key"));
      const [status, body] = replies[Math.min(keys.length - 1, replies.length - 1)];
      return new Response(JSON.stringify(body), { status });
    });
    return keys;
  };
  const turnOffShip = async (user: Awaited<ReturnType<typeof userEvent>>) => {
    await user.click(within(row("Ship")).getByRole("switch", { name: "Ship" }));
    await user.click(within(row("Ship")).getByRole("button", { name: "Turn off Ship" }));
  };

  it("keeps an unknown outcome under the switch, with Try again, and no toast", async () => {
    answers([503, {}]);
    const user = await userEvent();
    await show();
    await turnOffShip(user);
    const alert = await within(row("Ship")).findByRole("alert");
    expect(alert).toHaveTextContent("We can't tell whether this saved.");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(toast()).toBeEmptyDOMElement();
    expect(within(row("Ship")).getByRole("switch", { name: "Ship" })).toHaveAttribute("aria-checked", "true");
  });

  it("repeats an unknown change under the same key when switched again, and once that saves, refreshes and says so in the toast", async () => {
    const keys = answers([503, {}], [200, { ship: false, locked: false, policy_version: 4 }]);
    const user = await userEvent();
    await show();
    await turnOffShip(user);
    await within(row("Ship")).findByRole("alert");
    const before = routerCalls.refresh;
    await turnOffShip(user);
    expect(await within(toast() as HTMLElement).findByText("Ship turned off. The live release keeps serving.")).toBeInTheDocument();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(routerCalls.refresh).toBe(before + 1);
    expect(within(row("Ship")).queryByRole("alert")).toBeNull();
  });

  it("keeps a retried unknown's own words under the switch, such as a rate limit's", async () => {
    answers([503, {}], [429, { error: { code: "rate_limited" } }]);
    const user = await userEvent();
    await show();
    await turnOffShip(user);
    await within(row("Ship")).findByRole("alert");
    await turnOffShip(user);
    expect(await within(row("Ship")).findByText(/Too many requests, so we still can't tell whether this saved\. Wait a minute and try again\./)).toBeInTheDocument();
    expect(toast()).toBeEmptyDOMElement();
  });

  it("keeps a signed-out person's notice, with Sign in, under the switch", async () => {
    answers([401, { error: { code: "unauthenticated" } }]);
    const user = await userEvent();
    await show();
    await user.click(within(row("Cycles")).getByRole("switch", { name: "Cycles" }));
    const alert = await within(row("Cycles")).findByRole("alert");
    expect(alert).toHaveTextContent("You've been signed out, so this didn't save.");
    expect(within(alert).getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(toast()).toBeEmptyDOMElement();
  });
});

describe("Features' Cycles switch (CYCLES.md, ruling 1)", () => {
  const userEvent = async () => (await import("@testing-library/user-event")).default.setup();

  it("is a switch for the owner, off by default, saying what turning it off keeps", async () => {
    await show();
    const cycles = row("Cycles");
    expect(within(cycles).getByRole("switch", { name: "Cycles" })).toHaveAttribute("aria-checked", "false");
    expect(cycles).toHaveTextContent("Turning it off hides cycles and keeps each task's cycle");
    expect(cycles).toHaveTextContent("The owner and human admins can change this.");
  });

  it("sends the room's policy version and the new value, and shows it only once the server answers", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? "null")) });
      return new Response(JSON.stringify({ cycles: true, policy_version: 4 }), { status: 200 });
    });
    const user = await userEvent();
    await show();
    const toggle = within(row("Cycles")).getByRole("switch", { name: "Cycles" });
    await user.click(toggle);
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/planning", method: "PUT", body: { policy_version: 3, cycles: true } }]);
    expect(await within(toast() as HTMLElement).findByText("Cycles turned on. The Board shows the current cycle.")).toBeInTheDocument();
    // The server's answer, held until the page's refresh catches up (issue 1386), never a guess before it answers.
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("says when it's on what the Board does, for an admin too", async () => {
    state.me = "per_admin";
    (state.room as { cycles_enabled?: boolean }).cycles_enabled = true;
    await show();
    expect(within(row("Cycles")).getByRole("switch", { name: "Cycles" })).toHaveAttribute("aria-checked", "true");
    expect(row("Cycles")).toHaveTextContent("The Board shows the current cycle, and tasks can be put in one. Turning this off hides cycles and keeps each task's cycle.");
  });

  it("is read-only, with a sentence, for someone who doesn't manage the room, and in an archived room", async () => {
    state.me = "per_member";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: null, cycles_enabled: true, members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }] };
    const member = await show();
    expect(within(row("Cycles")).queryByRole("switch")).toBeNull();
    expect(row("Cycles")).toHaveTextContent("On");
    expect(row("Cycles")).toHaveTextContent("The owner and human admins can change this.");
    member.unmount();
    state.me = "per_owner";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "archived", policy_version: 3, members: [] };
    await show();
    expect(within(row("Cycles")).queryByRole("switch")).toBeNull();
    expect(row("Cycles")).toHaveTextContent("Bring this workroom back to change this.");
  });
});

describe("Features' Decisions switch (issue 837, ruling 16)", () => {
  const userEvent = async () => (await import("@testing-library/user-event")).default.setup();

  it("is on by default for the owner, saying turning it off keeps every record", async () => {
    await show();
    const decisions = row("Decisions");
    expect(within(decisions).getByRole("switch", { name: "Decisions" })).toHaveAttribute("aria-checked", "true");
    expect(decisions).toHaveTextContent("Turning this off hides Decisions and keeps every record.");
    expect(decisions).toHaveTextContent("The owner and human admins can change this.");
  });

  it("sends the room's policy version and the new value to its own route, and shows the server's answer only", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? "null")) });
      return new Response(JSON.stringify({ decisions: false, policy_version: 4 }), { status: 200 });
    });
    const user = await userEvent();
    await show();
    const toggle = within(row("Decisions")).getByRole("switch", { name: "Decisions" });
    await user.click(toggle);
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/decision-log", method: "PUT", body: { policy_version: 3, decisions: false } }]);
    expect(await within(toast() as HTMLElement).findByText("Decisions turned off. Nothing can be proposed or changed, and every record is kept.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("says what off means, and is read-only for someone who doesn't manage the room", async () => {
    state.me = "per_member";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: null, decisions_enabled: false, members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }] };
    await show();
    const decisions = row("Decisions");
    expect(within(decisions).queryByRole("switch")).toBeNull();
    expect(decisions).toHaveTextContent("Off");
    expect(decisions).toHaveTextContent("Decisions is off, so nothing can be proposed or changed. Every record is kept");
  });
});

describe("Features' Ship switch (issue 891, ruling 23)", () => {
  const userEvent = async () => (await import("@testing-library/user-event")).default.setup();

  it("is on by default for the owner, and asks before turning it off, sending the policy version only on the confirm", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? "null")) });
      return new Response(JSON.stringify({ ship: false, locked: false, policy_version: 4 }), { status: 200 });
    });
    const user = await userEvent();
    await show();
    const ship = row("Ship");
    const toggle = within(ship).getByRole("switch", { name: "Ship" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(ship).toHaveTextContent("Previews, releases, and the app's variables and domains.");
    expect(ship).toHaveTextContent("The owner and human admins can change this.");
    await user.click(toggle);
    expect(sent).toEqual([]);
    const confirm = within(ship).getByRole("group", { name: "Turn off Ship?" });
    expect(confirm).toHaveTextContent("Turning Ship off takes nothing down.");
    expect(confirm).toHaveTextContent("approvals and promotions to the Release branch, new custom domains and their checks, and changes");
    await user.click(within(confirm).getByRole("button", { name: "Turn off Ship" }));
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/ship", method: "PUT", body: { policy_version: 3, ship: false } }]);
    expect(await within(toast() as HTMLElement).findByText("Ship turned off. The live release keeps serving.")).toBeInTheDocument();
  });

  it("turns on at once, and while off General says so", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? "null")));
      return new Response(JSON.stringify({ ship: true, locked: false, policy_version: 4 }), { status: 200 });
    });
    state.room = { ...(state.room as object), ship_enabled: false };
    const user = await userEvent();
    await show();
    expect(row("Approve")).toBeInTheDocument();
    expect(row("Environment variables and domains")).toHaveTextContent("Ship is off");
    expect(within(row("Environment variables and domains")).queryByRole("link")).toBeNull();
    await user.click(within(row("Ship")).getByRole("switch", { name: "Ship" }));
    expect(sent).toEqual([{ policy_version: 3, ship: true }]);
  });

  it("is off and locked, with no control, in a room on an existing repository", async () => {
    state.room = { ...(state.room as object), ship_enabled: false, ship_locked: true };
    await show();
    const ship = row("Ship");
    const toggle = within(ship).getByRole("switch", { name: "Ship" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(ship).toHaveTextContent("Locked");
    expect(ship).toHaveTextContent("It can't be turned on here.");
    expect(row("Goes live at")).toHaveTextContent("Not released by Podster");
  });

  it("is read-only for someone who doesn't manage the room", async () => {
    state.me = "per_member";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: null, ship_enabled: false, members: [] };
    await show();
    const ship = row("Ship");
    expect(within(ship).queryByRole("switch")).toBeNull();
    expect(ship).toHaveTextContent("Off");
    expect(ship).toHaveTextContent("The owner and human admins can change this.");
  });
});

describe("General's Ideas rows (issue 919)", () => {
  const ideas = (over: Record<string, unknown> = {}, can: Record<string, boolean> = {}) => ({ ok: true, data: { enabled: false, monthly_limit: 3, sent_this_month: 0, remaining: 3, resets_at: 0, blocked: false, policy_version: 3, blocks: [], ...over, can: { submit: false, triage: true, switch: true, block: true, ...can } } });

  it("shows the owner's Allow agent ideas switch while Ideas is on, off by default, between Ideas and the limit (issue 952)", async () => {
    state.ideas = ideas({ enabled: true, agent_monthly_limit: 3 });
    await show();
    const agentRow = row("Allow agent ideas");
    expect(within(agentRow).getByRole("switch", { name: "Allow agent ideas" })).toHaveAttribute("aria-checked", "false");
    expect(agentRow).toHaveTextContent("Let member agents here send ideas through MCP for a person to decide on.");
    const labels = [...document.querySelectorAll('[data-slot="compact-row"] h2')].map((heading) => heading.textContent);
    expect(labels.indexOf("Allow agent ideas")).toBe(labels.indexOf("Ideas") + 1);
    expect(labels.indexOf("Ideas per person each month")).toBe(labels.indexOf("Allow agent ideas") + 1);
  });

  it("says what agents may do once the owner allows agent ideas, and hides the row while Ideas is off", async () => {
    state.ideas = ideas({ enabled: true, agents_enabled: true, agent_monthly_limit: 3 });
    const { unmount } = await show();
    expect(within(row("Allow agent ideas")).getByRole("switch", { name: "Allow agent ideas" })).toHaveAttribute("aria-checked", "true");
    expect(row("Allow agent ideas")).toHaveTextContent("3 each a month, apart from people's");
    unmount();
    state.ideas = ideas({ enabled: false, agents_enabled: true });
    await show();
    expect(screen.queryByRole("region", { name: "Allow agent ideas" })).toBeNull();
  });

  it("gives the owner the Ideas switch beside Cycles, off by default, with no monthly limit while it's off", async () => {
    state.ideas = ideas();
    await show();
    const ideasRow = row("Ideas");
    expect(within(ideasRow).getByRole("switch", { name: "Ideas" })).toHaveAttribute("aria-checked", "false");
    expect(ideasRow).toHaveTextContent("Only the workroom's owner can change this.");
    expect(screen.queryByRole("region", { name: "Ideas per person each month" })).toBeNull();
    // Beside Cycles, in Features.
    const labels = [...document.querySelectorAll('[data-slot="compact-row"] h2')].map((heading) => heading.textContent);
    expect(labels.indexOf("Ideas")).toBe(labels.indexOf("Cycles") + 1);
  });

  it("shows the monthly limit while it's on, as a choice of 1 to 20 for the owner", async () => {
    state.ideas = ideas({ enabled: true, monthly_limit: 5 });
    await show();
    const limit = within(row("Ideas per person each month")).getByRole("combobox", { name: "Ideas per person each month" });
    expect(limit).toHaveValue("5");
    expect(within(limit).getAllByRole("option")).toHaveLength(20);
  });

  it("shows anyone else whether it's on, and no switch: only the owner turns it (an admin included)", async () => {
    state.ideas = ideas({ enabled: true, policy_version: undefined }, { switch: false });
    await show();
    expect(within(row("Ideas")).queryByRole("switch")).toBeNull();
    expect(row("Ideas")).toHaveTextContent("On");
    expect(within(row("Ideas per person each month")).queryByRole("combobox")).toBeNull();
    expect(row("Ideas per person each month")).toHaveTextContent("3");
  });

  it("leaves the rows out where the read is refused, and says so on an outage", async () => {
    await show();
    expect(screen.queryByRole("region", { name: "Ideas" })).toBeNull();
    state.ideas = { ok: false, status: 503, code: "error" };
    document.body.innerHTML = "";
    await show();
    expect(row("Ideas")).toHaveTextContent("Couldn't refresh.");
  });
});

describe("General's payments_open words (Ruling 111)", () => {
  const ideasOn = { ok: true, data: { enabled: true, monthly_limit: 3, sent_this_month: 0, remaining: 3, resets_at: 0, blocked: false, policy_version: 3, blocks: [], can: { submit: false, triage: true, switch: true, block: true } } };
  const round = { id: "irr_1", status: "funded", version: 1, funder_id: "per_owner", base_minor: 2000, budget_minor: 10000, currency: "usd", fee_minor: 0, payment_method: "card", funded_minor: 10000, committed_minor: 0, reserved_minor: 0, available_minor: 10000, opened_at: 1, funded_at: 1, closes_at: null, closed_at: null, close_reason: null, refund_minor: null, refund_status: null, failure_code: null };
  const WORDS = (what: string) => `Idea reward payments here haven't settled yet, so this workroom can't be ${what} until they do: a round of idea rewards is open.`;

  it("passes the rewards row's hold to delete and to make public, from the read it already made", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    state.ideas = ideasOn;
    state.rewards = { ok: true, data: { switched_on: true, round, ended_rounds: [], owed: [], can: { open: false, close: true } } };
    const posted: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      posted.push(url);
      return new Response(JSON.stringify({ error: { code: "payments_open" } }), { status: 409 });
    });
    try {
      await show();
      expect(state.asked.filter((path) => path.endsWith("/ideas/rewards"))).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: "Delete workroom…" }));
      const dialog = await screen.findByRole("alertdialog");
      await user.type(within(dialog).getByRole("textbox"), "Launch room");
      await user.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(WORDS("deleted"));
      const seen = row("Who can see it");
      await user.click(within(seen).getByRole("button", { name: "Change" }));
      await user.click(within(seen).getByRole("button", { name: "Make public" }));
      const confirm = await screen.findByRole("alertdialog");
      await user.click(within(confirm).getByRole("button", { name: "Make public" }));
      expect(await within(seen).findByRole("alert")).toHaveTextContent(WORDS("made public"));
      // Neither refusal made a read of its own: only the two commands went out.
      expect(posted).toEqual(["/api/v1/workspaces/ws_1/delete", "/api/v1/workspaces/ws_1/visibility"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("General's Testing row (issue 976)", () => {
  const testing = (enabled: boolean, change = true) => ({ ok: true, data: { enabled, can: { change }, ...(change ? { policy_version: 3 } : {}) } });

  it("gives the owner the Testing switch, off by default, between Decisions and Ship", async () => {
    state.testing = testing(false);
    await show();
    const testingRow = row("Testing");
    expect(within(testingRow).getByRole("switch", { name: "Testing" })).toHaveAttribute("aria-checked", "false");
    expect(testingRow).toHaveTextContent("Off until you need it. Turning it off keeps every report.");
    expect(testingRow).toHaveTextContent("The owner and human admins can change this.");
    const labels = [...document.querySelectorAll('[data-slot="compact-row"] h2')].map((heading) => heading.textContent);
    expect(labels.indexOf("Testing")).toBe(labels.indexOf("Decisions") + 1);
    expect(labels.indexOf("Ship")).toBe(labels.indexOf("Testing") + 1);
  });

  it("shows anyone else whether it's on, with no switch, and leaves the row out where the read is refused", async () => {
    state.testing = testing(true, false);
    const { unmount } = await show();
    expect(within(row("Testing")).queryByRole("switch")).toBeNull();
    expect(row("Testing")).toHaveTextContent("On");
    expect(row("Testing")).toHaveTextContent("A report never approves, merges or releases anything.");
    unmount();
    state.testing = null;
    await show();
    expect(screen.queryByRole("region", { name: "Testing" })).toBeNull();
  });
});

describe("General's Require a deliverable row (issue 977)", () => {
  const deliverables = (enabled: boolean, change = true) => ({ ok: true, data: { enabled, can: { change }, ...(change ? { policy_version: 3 } : {}) } });

  it("gives the owner the switch, off in this existing room, between Testing and Ship", async () => {
    state.testing = { ok: true, data: { enabled: false, can: { change: true }, policy_version: 3 } };
    state.deliverables = deliverables(false);
    await show();
    const dlv = row("Require a deliverable on new tasks");
    expect(within(dlv).getByRole("switch", { name: "Require a deliverable on new tasks" })).toHaveAttribute("aria-checked", "false");
    expect(dlv).toHaveTextContent("new workrooms start with it on");
    expect(dlv).toHaveTextContent("The owner and human admins can change this.");
    const labels = [...document.querySelectorAll('[data-slot="compact-row"] h2')].map((heading) => heading.textContent);
    expect(labels.indexOf("Require a deliverable on new tasks")).toBe(labels.indexOf("Testing") + 1);
    expect(labels.indexOf("Ship")).toBe(labels.indexOf("Require a deliverable on new tasks") + 1);
  });

  it("says what on means, and a member neither reads it nor sees the row", async () => {
    state.deliverables = deliverables(true);
    const { unmount } = await show();
    expect(row("Require a deliverable on new tasks")).toHaveTextContent("Older tasks keep working and read Not specified.");
    unmount();
    state.me = "per_member";
    state.room = { ...(state.room as object), owner: "per_owner", policy_version: null, members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }] };
    state.asked.length = 0;
    await show();
    expect(screen.queryByRole("region", { name: "Require a deliverable on new tasks" })).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/deliverables/settings");
  });
});

describe("General's Design row (issue 979)", () => {
  const design = (over: Record<string, unknown> = {}) => ({ ok: true, data: { enabled: false, locked: false, changed_by: null, changed_at: null, can: { switch: true }, ...over } });

  it("gives the owner the Design switch, off by default, right after Ship, and says a Demo isn't the app", async () => {
    state.design = design();
    await show();
    const designRow = row("Design");
    expect(within(designRow).getByRole("switch", { name: "Design" })).toHaveAttribute("aria-checked", "false");
    expect(designRow).toHaveTextContent("A Demo is a design, not the app.");
    expect(designRow).toHaveTextContent("Works with Ship off.");
    const labels = [...document.querySelectorAll('[data-slot="compact-row"] h2')].map((heading) => heading.textContent);
    expect(labels.indexOf("Design")).toBe(labels.indexOf("Ship") + 1);
  });

  it("is off and locked, with a greyed switch, in a room on an existing repository", async () => {
    state.design = design({ locked: true, can: { switch: false } });
    await show();
    const locked = within(row("Design")).getByRole("switch", { name: "Design" });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAttribute("aria-checked", "false");
    expect(row("Design")).toHaveTextContent("Locked");
    expect(row("Design")).toHaveTextContent("It can't be turned on here.");
  });

  it("shows a member a greyed switch with who can change it, and leaves the row out where the deployment has no Design", async () => {
    state.design = design({ enabled: true, changed_by: "per_owner", can: { switch: false } });
    const { unmount } = await show();
    const greyed = within(row("Design")).getByRole("switch", { name: "Design" });
    expect(greyed).toBeDisabled();
    expect(greyed).toHaveAttribute("aria-checked", "true");
    expect(greyed).toHaveAttribute("title", "The owner and human admins can change this.");
    expect(row("Design")).toHaveTextContent("On");
    unmount();
    state.design = null;
    await show();
    expect(screen.queryByRole("region", { name: "Design" })).toBeNull();
  });
});
