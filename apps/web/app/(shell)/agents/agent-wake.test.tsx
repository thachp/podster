import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";
import { AgentList, type AgentRow } from "./agent-list";
import { waitText, wakeAddressText, wakeStateText } from "./agent-wake";

// An agent's wake address, set or cleared by a person (setAgentWake, deleteAgentWake; the architect's ruling of 2026-12-29),
// after apps/demo's "feature: Agent wake": its organization's admins read it from getAgent's `wake`; a controller who isn't an
// admin has no read (question A) and sees only the answer to their own set; the signing secret is shown once.

const SECRET = "whsec_6f1c0a9e3b7d42c58e0f1a2b3c4d5e6f9a8b7c6d5e4f30211f2e3d4c5b6a7980";
const GOOD = "https://hooks.example-co.dev/podster/wake";
const BASE = { id: "agt_1", org_id: "org_1", name: "Notes Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, participation_policy: "invitations_only", workroom_creation: false, paired: false };
const SET = { url: GOOD, debounce: 3600, enabled: true, last_sent_at: null, consecutive_failures: 0 };

let agent: Record<string, unknown> = { ...BASE };
const calls: { url: string; method: string; body: unknown }[] = [];
let answer: (url: string, method: string) => Response | Promise<Response> | undefined = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
  const special = answer(url, method);
  if (special) return Promise.resolve(special);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  if (url === "/api/agents/agt_1/work-log-settings") return Promise.resolve(Response.json({ share_without_review: false, prompt_excerpts: false, runner_paired: false, set_by: null, set_at: null }));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: [], truncated: false }));
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

/** A set that the server takes: the wake changes, and the answer carries the secret once. */
const takesSet = (url: string, method: string) => {
  if (url !== "/api/agents/agt_1/wake") return undefined;
  if (method === "PUT") {
    agent = { ...agent, wake: SET };
    return Response.json({ url: GOOD, debounce: 3600, enabled: true, secret: SECRET });
  }
  agent = { ...agent, wake: null };
  return Response.json({ deleted: true });
};
const refuse = (code: string, status: number) => (url: string, method: string) => (url === "/api/agents/agt_1/wake" && method !== "GET" ? Response.json({ error: { code } }, { status }) : undefined);

let logged: unknown[][];
beforeEach(() => {
  calls.length = 0;
  agent = { ...BASE };
  answer = () => undefined;
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(server));
  setUrl("/agents?agent=agt_1");
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const Sheet = () => (
  <>
    <SheetLink param="agent" target="agt_1">
      Open it
    </SheetLink>
    <AgentSheet organizations={[{ id: "org_1", name: "Acme" }]} descriptions={{}} />
  </>
);
const section = async () => within((await screen.findByRole("heading", { name: /^Wake address/ })).closest("section")!);
const writes = () => calls.filter((c) => c.url.endsWith("/wake"));
const reads = () => calls.filter((c) => c.url === "/api/agents/agt_1" && c.method === "GET").length;
/** Everything in Web Storage. Node's own `localStorage` stands in for jsdom's here, with no file, so it's read only if it works. */
const stored = () => {
  const all: string[] = [];
  for (const store of [window.sessionStorage, window.localStorage]) {
    if (typeof store?.key !== "function") continue;
    for (let i = 0; i < store.length; i++) all.push(`${store.key(i)}=${store.getItem(store.key(i) ?? "")}`);
  }
  return all.join("\n");
};
/** Nowhere but the page itself: never logged, stored or put in the address. */
const secretKeptOut = () => {
  expect(JSON.stringify(logged)).not.toContain(SECRET);
  expect(stored()).not.toContain(SECRET);
  expect(window.location.href).not.toContain(SECRET);
};

async function setAddress(user: ReturnType<typeof userEvent.setup>, here: ReturnType<typeof within>, url = GOOD, wait = "1 hour") {
  await user.click(here.getByRole("button", { name: /^Set (an|a new) address$/ }));
  await user.type(here.getByLabelText("Address"), url);
  await user.selectOptions(here.getByLabelText("At most one wake every"), wait);
  await user.click(here.getByRole("button", { name: "Set address" }));
}

describe("an admin, on the agent's Sheet", () => {
  it("reads none set, and Runner's line shows only for a paired agent with no wake", async () => {
    agent = { ...BASE, paired: true };
    render(<Sheet />);
    const here = await section();
    expect(here.getByText(/None set\./)).toBeInTheDocument();
    expect(here.getByText(/Podster isn't waking Notes Agent/)).toBeInTheDocument();
    expect(here.getByText(/Runner checks the inbox itself/)).toBeInTheDocument();
    expect(here.getByRole("button", { name: "Set an address" })).toBeEnabled();
    expect(here.getByRole("button", { name: "Clear…" })).toBeEnabled();
    expect(here.getByText(/Only admins of Acme and the person who linked it see and change this/)).toBeInTheDocument();
    expect(here.getByText(/As an admin, yours is recorded as an admin's/)).toBeInTheDocument();
    expect(screen.queryByText(/You can't change it from here yet/)).toBeNull();
  });

  it("reads the wake getAgent gives it: address, wait, state and last send, and why it's off", async () => {
    agent = { ...BASE, paired: true, wake: { url: "https://menu.bakery.co/podster/wake", debounce: 300, enabled: false, last_sent_at: Date.UTC(2026, 11, 16, 9, 12), consecutive_failures: 3 } };
    render(<Sheet />);
    const here = await section();
    // Only the host, with "/…" for its path (the architect's ruling of 2026-12-29 on PR 1444): never the full URL.
    expect(here.getByText("menu.bakery.co/…")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("/podster/wake");
    expect(here.getByText("At most one every 5 minutes")).toBeInTheDocument();
    expect(here.getByText("Off after 3 failed sends in a row")).toBeInTheDocument();
    expect(here.getByText(/Podster stopped waking Notes Agent after 3 failed sends in a row\. Check that the address answers 2xx within 10 seconds/)).toBeInTheDocument();
    expect(here.queryByText(/Runner checks the inbox itself/)).toBeNull();
    expect(here.getByRole("button", { name: "Set a new address" })).toBeInTheDocument();
  });

  it("sets it with the wait picked, shows the secret once with Copy, and reads the agent again", async () => {
    answer = takesSet;
    const user = userEvent.setup();
    // After userEvent's setup, which puts its own clipboard in place.
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Sheet />);
    const here = await section();
    const before = reads();
    await setAddress(user, here);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ url: "/api/agents/agt_1/wake", method: "PUT", body: { url: GOOD, debounce: 3600 } });
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText("Copy it now")).toBeInTheDocument();
    expect(screen.getByText(/Podster won't show it again\. Give it to whatever receives the wakes/)).toBeInTheDocument();
    expect(screen.getByText("Wake address set. Copy the new signing secret now.")).toBeInTheDocument();
    // Re-read after the set: what admins see is the server's answer.
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(await screen.findByText("At most one every 1 hour")).toBeInTheDocument();
    expect(screen.getByText("On · no failed sends")).toBeInTheDocument();
    expect(screen.getByText("Not yet")).toBeInTheDocument();
    expect(screen.getByText("hooks.example-co.dev/…")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(GOOD);
    // The secret is in a labelled region that takes focus, never a live region that would read it out.
    const panel = screen.getByRole("region", { name: "Signing secret" });
    expect(panel).toHaveFocus();
    for (let el: HTMLElement | null = screen.getByText(SECRET); el; el = el.parentElement) {
      expect(["status", "alert", "log", "marquee", "timer"]).not.toContain(el.getAttribute("role"));
      expect(el.hasAttribute("aria-live")).toBe(false);
    }
    // Copy keeps it on screen.
    await user.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SECRET));
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    secretKeptOut();
    // "I've copied it" drops it for good.
    await user.click(screen.getByRole("button", { name: "I've copied it" }));
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);
    secretKeptOut();
  });

  it("drops the secret on any other action: opening the form, asking to clear, and leaving", async () => {
    answer = takesSet;
    const user = userEvent.setup();
    const view = render(<Sheet />);
    let here = await section();
    await setAddress(user, here);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    here = await section();
    await user.click(await here.findByRole("button", { name: "Set a new address" }));
    expect(screen.queryByText(SECRET)).toBeNull();
    await user.click(here.getByRole("button", { name: "Cancel" }));

    await setAddress(user, here);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    await user.click(await here.findByRole("button", { name: "Clear…" }));
    expect(screen.queryByText(SECRET)).toBeNull();
    await user.click(here.getByRole("button", { name: "Cancel" }));

    await setAddress(user, here);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    view.unmount();
    expect(document.body.innerHTML).not.toContain(SECRET);
    secretKeptOut();
  });

  it("clears it after asking, and reads none set again", async () => {
    agent = { ...BASE, wake: SET };
    answer = takesSet;
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Clear…" }));
    expect(here.getByText("Clear the wake address?")).toBeInTheDocument();
    expect(here.getByText(/Nothing in its inbox is lost/)).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    await user.click(here.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(writes()).toEqual([{ url: "/api/agents/agt_1/wake", method: "DELETE", body: undefined }]));
    expect(await here.findByText("Cleared. Podster won't wake Notes Agent until an address is set again.")).toBeInTheDocument();
    expect(await here.findByText(/None set\./)).toBeInTheDocument();
  });

  it("asks for an address before sending anything", async () => {
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Set an address" }));
    await user.click(here.getByRole("button", { name: "Set address" }));
    expect(here.getByRole("alert")).toHaveTextContent("Enter an address.");
    expect(writes()).toHaveLength(0);
  });

  it("words invalid_wake_url as the demo's one plain refusal and keeps what was typed", async () => {
    answer = refuse("invalid_wake_url", 400);
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await setAddress(user, here, "https://localhost/wake");
    const alert = await here.findByRole("alert");
    expect(alert).toHaveTextContent("Podster can't send wakes to that address");
    expect(alert).toHaveTextContent(/Local and private network names, such as localhost, aren't allowed\. Nothing changed\./);
    expect(alert).toHaveTextContent("400 invalid_wake_url");
    expect(here.getByLabelText("Address")).toHaveValue("https://localhost/wake");
    expect(here.getByLabelText("Address")).toHaveAttribute("aria-invalid", "true");
    expect(here.getByText(/None set\./)).toBeInTheDocument();
    expect(screen.queryByText("Copy it now")).toBeNull();
  });

  it("words invalid_argument as a wait it can't use", async () => {
    answer = refuse("invalid_argument", 400);
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await setAddress(user, here);
    const alert = await here.findByRole("alert");
    expect(alert).toHaveTextContent("Podster can't use that wait");
    expect(alert).toHaveTextContent("Pick a wait from 1 minute to 1 day. Nothing changed.");
    expect(alert).toHaveTextContent("400 invalid_argument");
  });

  it("shows agent_disconnected as the demo's disconnected state, with no way to set or clear", async () => {
    answer = refuse("agent_disconnected", 403);
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await setAddress(user, here);
    expect(await here.findByText("Notes Agent is disconnected, so its wake can't be set or cleared")).toBeInTheDocument();
    expect(here.getByText(/Once an admin of Acme reconnects it, set an address again/)).toBeInTheDocument();
    expect(here.getByText("403 agent_disconnected")).toBeInTheDocument();
    expect(here.queryByRole("button")).toBeNull();
  });

  it("offers nothing to set or clear for a disconnected agent", async () => {
    agent = { ...BASE, status: "disconnected", wake: null };
    render(<Sheet />);
    const here = await section();
    expect(here.getByText("Notes Agent is disconnected, so its wake can't be set or cleared")).toBeInTheDocument();
    expect(here.queryByRole("button")).toBeNull();
  });

  it("answers agent_not_found as gone", async () => {
    answer = refuse("agent_not_found", 404);
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await setAddress(user, here);
    expect(await here.findByText("You can't change this agent's wake any more. Nothing changed.")).toBeInTheDocument();
    expect(here.queryByRole("button")).toBeNull();
    expect(here.queryByLabelText("Address")).toBeNull();
  });

  it("says a lost answer may or may not have gone through, and that a secret it made is lost", async () => {
    answer = refuse("unavailable", 503);
    const user = userEvent.setup();
    render(<Sheet />);
    const here = await section();
    await setAddress(user, here);
    expect(await here.findByText(/We couldn't confirm that, so it may or may not have gone through\. If a new address was set, its signing secret is lost/)).toBeInTheDocument();
    expect(screen.queryByText("Copy it now")).toBeNull();
  });
});

const linked = { id: "agt_1", org_id: "org_1", name: "Code Agent", description: null, created_at: 1, revoked_at: null, archived_at: null };
const row = (over: Partial<AgentRow> = {}): AgentRow => ({ agent: linked, organization: "Rivera Labs", canOpen: false, linkedByYou: true, ...over });

describe("a controller who isn't an admin, on Your agents", () => {
  beforeEach(() => setUrl("/agents"));

  it("has no read: it can't show an address set before, then shows only the answer to their own set", async () => {
    answer = takesSet;
    const user = userEvent.setup();
    render(<AgentList rows={[row()]} truncated={false} canConnect={false} />);
    const here = await section();
    expect(here.getByText(/Podster doesn't show an address set before\./)).toBeInTheDocument();
    expect(here.getByText(/it can set its own, and so can admins of Rivera Labs\. Setting one here replaces it\./)).toBeInTheDocument();
    expect(here.getByText(/Only you, as the person who linked it, and admins of Rivera Labs see and change this/)).toBeInTheDocument();
    expect(here.queryByText(/As an admin/)).toBeNull();
    await setAddress(user, here);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    // Only the host form once it's set (the architect's ruling of 2026-12-29 on PR 1444), never the path they typed.
    expect(here.getByText("hooks.example-co.dev/…")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(GOOD);
    expect(document.body.textContent).not.toContain("/podster/wake");
    expect(here.getByText("At most one every 1 hour")).toBeInTheDocument();
    expect(here.getByText("On · set just now")).toBeInTheDocument();
    // It never reads the agent: getAgent answers them 404.
    expect(calls.filter((c) => c.method === "GET")).toEqual([]);
    secretKeptOut();
    await user.click(here.getByRole("button", { name: "Clear…" }));
    expect(screen.queryByText(SECRET)).toBeNull();
    await user.click(here.getByRole("button", { name: "Clear" }));
    expect(await here.findByText(/^Cleared\.$/)).toBeInTheDocument();
    expect(here.queryByText("hooks.example-co.dev/…")).toBeNull();
    expect(calls.filter((c) => c.method === "GET")).toEqual([]);
  });

  it("isn't there for a member who didn't link it, for an agent already disconnected, or for an admin's row", () => {
    render(<AgentList rows={[row({ linkedByYou: false }), row({ agent: { ...linked, id: "agt_2", revoked_at: 5 } })]} truncated={false} canConnect={false} />);
    expect(screen.queryByRole("heading", { name: /^Wake address/ })).toBeNull();
  });

  it("goes once they disconnect it themselves (ruling WK-06b)", async () => {
    answer = (url) => (url.endsWith("/disconnect") ? Response.json({ id: "agt_1", status: "disconnected", generation: 2 }) : undefined);
    const user = userEvent.setup();
    render(<AgentList rows={[row()]} truncated={false} canConnect={false} />);
    await section();
    await user.click(screen.getByRole("button", { name: "Disconnect…" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: /^Wake address/ })).toBeNull());
  });
});

describe("wording", () => {
  it("shows an admin only the host, with /… for a path or query", () => {
    const wake = { debounce: 900, last_sent_at: null, enabled: true, consecutive_failures: 0 };
    expect(wakeAddressText({ ...wake, url: "https://hooks.example.dev/" })).toBe("hooks.example.dev");
    expect(wakeAddressText({ ...wake, url: "https://hooks.example.dev/x/tok_123" })).toBe("hooks.example.dev/…");
    expect(wakeAddressText({ ...wake, url: "https://hooks.example.dev/?k=tok_123" })).toBe("hooks.example.dev/…");
    expect(wakeAddressText({ ...wake, url: "not a url" })).toBe("Can't show it");
  });

  it("says a wait off the list plainly, and each state", () => {
    expect(waitText(900)).toBe("15 minutes");
    expect(waitText(86400)).toBe("1 day");
    expect(waitText(7200)).toBe("2 hours");
    expect(waitText(120)).toBe("2 minutes");
    expect(waitText(90)).toBe("90 seconds");
    const wake = { url: GOOD, debounce: 900, last_sent_at: null };
    expect(wakeStateText({ ...wake, enabled: true, consecutive_failures: 0 })).toBe("On · no failed sends");
    expect(wakeStateText({ ...wake, enabled: true, consecutive_failures: 1 })).toBe("On · 1 failed send in a row");
    expect(wakeStateText({ ...wake, enabled: false, consecutive_failures: 0 })).toBe("Off");
  });
});
