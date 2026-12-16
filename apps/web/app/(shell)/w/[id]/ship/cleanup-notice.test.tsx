import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { StorageCleanup } from "./cleanup-notice";
import { cleanupSide, clock, clockDay, explainCleanupRefusal, fullOn, laterWindow, megabytes, reached } from "./cleanup-model";
import { appServicesOf, type AppServices } from "./services-model";

// A full managed database's note and the owner's cleanup window (issue 892; rulings 93 and 99 with its per-environment
// amendment; apps/demo `svcFullNote()` and checks/managed-databases-cleanup.cjs). Display only: Rust decides every start.

// Local noon, so "today" and "tomorrow" don't depend on the machine's time zone.
const NOW = new Date(2026, 11, 12, 12, 0).getTime();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (ms: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const ORDERS = `svc_${"a1".repeat(16)}`;
const size = (full: boolean) => ({ bytes: full ? 500_000_000 : 38_600_000, read_at: NOW - 10 * MIN, full });
const made = (full = false) => ({ state: "made", failure: null, storage: size(full) });
const raw = ({ live = true, previews = false, cleanup = { production: null, preview: null } as Record<string, unknown> } = {}) => ({
  version: 2,
  services: [{ id: ORDERS, binding: "ORDERS", kind: "d1", state: "connected", added_by: "per_owner", added_at: 1, updated_at: 1, production: made(live), preview: made(false) }],
  store: { production: size(false), preview: size(previews) },
  deletions: [],
  cleanup,
  limits: { databases_per_app: 3, store_counted: true, changes_per_day: 20, database_bytes: 500_000_000 },
});
const services = (over: Parameters<typeof raw>[0] = {}) => appServicesOf(raw(over)) as AppServices;
const opened = (startedAt: number, open = true) => ({ started_at: startedAt, ends_at: startedAt + 30 * MIN, open, next_start_at: startedAt + DAY });

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setUrl("/w/ws_1/ship?section=infrastructure");
  sent.length = 0;
  reply = { status: 200, body: raw({ cleanup: { production: opened(NOW), preview: null } }) };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (read: AppServices, { manages = true, archived = false } = {}) => render(<StorageCleanup roomId="ws_1" services={read} manages={manages} archived={archived} liveHost="k3v9q2.apps.example" now={NOW} />);
const CONTROL = { name: "Open a 30-minute cleanup window" };
const refuse = (code: string, details?: Record<string, unknown>) => {
  reply = { status: 409, body: { error: { code, message: code, ...(details ? { details } : {}) } } };
};

describe("who sees it", () => {
  it("shows nothing while no database is full and no window is open", () => {
    const { container } = show(services({ live: false }));
    expect(container).toBeEmptyDOMElement();
  });

  it("gives the owner and admins the full-database note with the control, in the demo's words", () => {
    show(services());
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent(
      "ORDERS has reached 500 MB, so the app on k3v9q2.apps.example is paused until space is freed: every request that runs its code is refused, reads as well as writes, whichever database they'd use. Static sites aren't affected, and nothing is deleted. The app's own deletes need its code to run, so it can't make room itself. Open a 30-minute cleanup window so the app can delete data.",
    );
    // Ruling 117, F-1: a full app's reads are refused too, so the note never says they go on.
    expect(note).not.toHaveTextContent(/reads go on/i);
    expect(within(note).getByRole("button", CONTROL)).toBeEnabled();
    expect(screen.queryByRole("status", { name: /previews/ })).toBeNull();
  });

  it("gives a member the note with no control, and says who can open one", () => {
    show(services(), { manages: false });
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent("The owner and admins can open a 30-minute cleanup window; members and agents can't.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a member an open window without saying who opened it", () => {
    show(services({ cleanup: { production: opened(NOW - 5 * MIN), preview: null } }), { manages: false });
    const note = screen.getByRole("status", { name: `Cleanup window open on the live site until ${at(NOW + 25 * MIN)}` });
    expect(note).toHaveTextContent("Members and agents can't open one.");
    expect(note.textContent).not.toMatch(/Opened by|per_/);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("starting a window", () => {
  it("asks first, sends {} once to the environment's route, and then shows the window with its end time", async () => {
    const user = userEvent.setup();
    show(services());
    await user.click(screen.getByRole("button", CONTROL));
    const ask = screen.getByRole("region", { name: "Open a 30-minute cleanup window on the live site?" });
    expect(ask).toHaveTextContent("The app on k3v9q2.apps.example runs again for 30 minutes, so it can delete data. Then Podster reads the site's size again, and if it's still full, the app is paused again. You can do this once a day for each site. Changes reach the site within about a minute.");
    expect(sent).toEqual([]);
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/app-storage/production/cleanup", body: {} }]);
    const until = at(NOW + 30 * MIN);
    expect(await screen.findByText(`Cleanup window open on the live site until ${until}. The app runs again within about a minute.`)).toBeInTheDocument();
    const note = screen.getByRole("status", { name: `Cleanup window open on the live site until ${until}` });
    expect(note).toHaveTextContent(`ORDERS has reached 500 MB. Until ${until} the app on k3v9q2.apps.example runs again, so it can delete data.`);
    expect(screen.queryByRole("button", CONTROL)).toBeNull();
    expect(screen.queryByText("Members and agents can't open one.")).toBeNull();
  });

  it("keeps an open window shown after the database shrinks, until it ends", () => {
    const { unmount } = show(services({ live: false, cleanup: { production: opened(NOW - 10 * MIN), preview: null } }));
    const note = screen.getByRole("status", { name: `Cleanup window open on the live site until ${at(NOW + 20 * MIN)}` });
    expect(note).toHaveTextContent(`Until ${at(NOW + 20 * MIN)} the app on k3v9q2.apps.example runs again`);
    expect(note).not.toHaveTextContent("reached");
    unmount();
    const { container } = show(services({ live: false, cleanup: { production: opened(NOW - 40 * MIN, false), preview: null } }));
    expect(container).toBeEmptyDOMElement();
  });

  it("gives the previews their own control and their own day", async () => {
    const user = userEvent.setup();
    reply = { status: 200, body: raw({ previews: true, cleanup: { production: opened(NOW - 2 * 60 * MIN, false), preview: opened(NOW) } }) };
    show(services({ previews: true, cleanup: { production: opened(NOW - 2 * 60 * MIN, false), preview: null } }));
    // The live site's day isn't over, and the previews' is their own.
    expect(screen.getByRole("status", { name: "The live site's storage is full" })).toHaveTextContent("You can open the next at");
    const previews = screen.getByRole("status", { name: "The previews' storage is full" });
    expect(previews).toHaveTextContent("STORE has reached 500 MB, so the app on the preview host is paused until space is freed");
    await user.click(within(previews).getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    expect(sent.map((s) => s.url)).toEqual(["/api/v1/workspaces/ws_1/app-storage/preview/cleanup"]);
    expect(await screen.findByRole("status", { name: `Cleanup window open on the previews until ${at(NOW + 30 * MIN)}` })).toBeInTheDocument();
  });
});

describe("too soon", () => {
  it("says when the last one opened and when the next can, with no control, from the read's next_start_at", () => {
    const last = NOW - 3 * 60 * MIN;
    show(services({ cleanup: { production: opened(last, false), preview: null } }));
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent(`The owner or an admin last opened a cleanup window on the live site at ${at(last)} today, and they can open one once a day for each site; windows Podster's operators open don't count. You can open the next at ${at(last + DAY)} tomorrow. If it can't wait, Podster's operators can open one.`);
    expect(screen.queryByRole("button", CONTROL)).toBeNull();
  });

  it("names the person's last start from next_start_at, never a later operator window's started_at", () => {
    const person = NOW - 5 * 60 * MIN;
    const operator = NOW - 2 * 60 * MIN;
    show(services({ cleanup: { production: { ...opened(operator, false), next_start_at: person + DAY }, preview: null } }));
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent(`last opened a cleanup window on the live site at ${at(person)} today`);
    expect(note).toHaveTextContent(`You can open the next at ${at(person + DAY)} tomorrow.`);
    expect(note).not.toHaveTextContent(at(operator));
  });

  it("uses the refusal's retry_after where the read keeps no window for the current label (a new preview slot)", async () => {
    const user = userEvent.setup();
    const next = NOW + 5 * 60 * MIN;
    refuse("storage_cleanup_too_soon", { retry_after: next });
    show(services({ live: false, previews: true }));
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    const note = await screen.findByText(/You can open the next at/);
    expect(note).toHaveTextContent(`The owner or an admin last opened a cleanup window on the previews at ${at(next - DAY)} yesterday, and they can open one once a day for each site; windows Podster's operators open don't count. You can open the next at ${at(next)} today.`);
    expect(screen.queryByRole("button", CONTROL)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent).toHaveLength(1);
  });
});

describe("refusals, in the server's order", () => {
  it("in an archived room, says so with the way back, and offers no control, whatever else applies", () => {
    show(services({ cleanup: { production: opened(NOW - 60 * MIN, false), preview: null } }), { archived: true });
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent("A cleanup window can't open while the workroom is archived. Unarchive in Settings first.");
    expect(within(note).getByRole("link", { name: "Unarchive in Settings" })).toHaveAttribute("href", "/w/ws_1/settings");
    expect(note).not.toHaveTextContent("You can open the next");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("refused app_suspended: says so in place of the control, and no longer says reads go on", async () => {
    const user = userEvent.setup();
    refuse("app_suspended");
    show(services({ previews: true }));
    await user.click(within(screen.getByRole("status", { name: "The live site's storage is full" })).getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(await within(note).findByText("A cleanup window can't open while Podster's operators have the app suspended. Ask them about the suspension.")).toBeInTheDocument();
    expect(note).not.toHaveTextContent(/reads go on/i);
    expect(note).not.toHaveTextContent("Static sites aren't affected");
    expect(note).toHaveTextContent("Nothing is deleted.");
    // Suspension is the app's, so the previews can't open one either.
    expect(screen.getByRole("status", { name: "The previews' storage is full" })).toHaveTextContent("have the app suspended");
    expect(screen.queryByRole("button", CONTROL)).toBeNull();
  });

  it("refused workspace_archived: says the room is archived", async () => {
    const user = userEvent.setup();
    refuse("workspace_archived");
    show(services());
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    expect(await screen.findByText(/A cleanup window can't open while the workroom is archived\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", CONTROL)).toBeNull();
  });

  it.each([
    ["storage_not_full", 409, "The live site's storage isn't full now, so no cleanup window opened. Nothing changed."],
    ["not_allowed", 403, "You can't open a cleanup window now: only the workroom's owner and admins can, while their place in their organization holds. Nothing changed."],
    ["not_found", 404, "Cleanup windows aren't available on this Podster deployment. Nothing changed."],
  ])("refused %s: says what it means, and nothing changed", async (code, status, words) => {
    const user = userEvent.setup();
    reply = { status, body: { error: { code, message: code } } };
    show(services());
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
  });

  it("refused storage_not_full: reads the page again, so the note doesn't stay beside the alert", async () => {
    const user = userEvent.setup();
    refuse("storage_not_full");
    show(services());
    const before = routerCalls.refresh;
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    await screen.findByRole("alert");
    expect(routerCalls.refresh).toBe(before + 1);
  });

  it("moves focus to the note when a refusal is shown in place of the control, and to the notice otherwise", async () => {
    const user = userEvent.setup();
    refuse("app_suspended");
    const { container } = show(services());
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    await screen.findByText(/have the app suspended/);
    expect(document.activeElement).toBe(container.querySelector('[data-cleanup="production"]'));
    expect(document.activeElement).toContainElement(screen.getByRole("status", { name: "The live site's storage is full" }));
  });

  it("keeps the unknown outcome's notice when its Try again is refused with a state, and shows the state too", async () => {
    const user = userEvent.setup();
    reply = { status: 503, body: { error: { code: "unavailable", message: "unavailable" } } };
    show(services());
    await user.click(screen.getByRole("button", CONTROL));
    await user.click(screen.getByRole("button", { name: "Open cleanup window" }));
    expect(sent).toHaveLength(1);
    refuse("app_suspended");
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/have the app suspended/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("We still can't tell whether this saved.");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });
});

describe("the model", () => {
  it("names the full databases, the store first, disconnected ones included", () => {
    const read = services({ previews: true });
    expect(fullOn(read, "production")).toEqual(["ORDERS"]);
    expect(fullOn(read, "preview")).toEqual(["STORE"]);
    expect(reached(["STORE", "ORDERS"], 500_000_000)).toBe("STORE and ORDERS have reached 500 MB");
    expect(megabytes(1_600_000)).toBe("1.6 MB");
  });

  it("decides archived, then suspended, then too soon; never for a member; and an open window first", () => {
    const read = services();
    const soon = opened(NOW - 60 * MIN, false);
    const base = { services: read, environment: "production" as const, now: NOW, manages: true, retryAfter: null };
    expect(cleanupSide({ ...base, window: soon, archived: true, suspended: true })).toMatchObject({ block: { kind: "archived" } });
    expect(cleanupSide({ ...base, window: soon, archived: false, suspended: true })).toMatchObject({ block: { kind: "suspended" } });
    expect(cleanupSide({ ...base, window: soon, archived: false, suspended: false })).toMatchObject({ block: { kind: "too_soon", next: soon.next_start_at } });
    expect(cleanupSide({ ...base, window: null, archived: false, suspended: false })).toEqual({ kind: "full", full: ["ORDERS"], block: null });
    expect(cleanupSide({ ...base, manages: false, window: soon, archived: true, suspended: true })).toEqual({ kind: "full", full: ["ORDERS"], block: null });
    expect(cleanupSide({ ...base, window: opened(NOW), archived: true, suspended: true })).toMatchObject({ kind: "open" });
  });

  it("keeps the later of the read's window and a start's answer", () => {
    expect(laterWindow(opened(1), opened(2))).toEqual(opened(2));
    expect(laterWindow(opened(3), opened(2))).toEqual(opened(3));
    expect(laterWindow(null, opened(2))).toEqual(opened(2));
    expect(laterWindow(opened(1), null)).toEqual(opened(1));
  });

  it("says times in UTC before the page runs in the viewer's browser", () => {
    const t = Date.UTC(2026, 11, 12, 14, 47);
    expect(clock(t, "UTC")).toBe("2:47 PM UTC");
    expect(clockDay(t + DAY, t, "UTC")).toBe("2:47 PM UTC tomorrow");
    expect(clockDay(t + 3 * DAY, t, "UTC")).toBe("2:47 PM UTC on Dec 15");
    expect(explainCleanupRefusal("preview", "storage_not_full", 409)).toBe("The previews' storage isn't full now, so no cleanup window opened. Nothing changed.");
  });

  it("reads storage and windows only in their shape; an odd one is a failed read, an absent one none", () => {
    expect(appServicesOf({ ...raw(), cleanup: { production: { started_at: "x" }, preview: null } })).toBeNull();
    expect(appServicesOf({ ...raw(), store: { production: { bytes: -1, read_at: 1, full: false }, preview: null } })).toBeNull();
    expect(appServicesOf({ ...raw(), limits: { ...raw().limits, database_bytes: "500 MB" } })).toBeNull();
    expect(appServicesOf({ ...raw(), limits: { ...raw().limits, database_bytes: 0 } })).toBeNull();
    const { cleanup: _cleanup, store: _store, ...older } = raw();
    const read = appServicesOf(older) as AppServices;
    expect(read.cleanup).toBeNull();
    expect(read.store).toBeNull();
  });
});
