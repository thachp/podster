import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";

// Rulings 122 and 124: rotating an agent's A2A endpoint token and signing secret with an overlap, on its Sheet, for its
// organization's admins (apps/demo's a2aBody). The API decides every change; these stand in for its answers.

const NOW = Date.UTC(2026, 11, 18, 12);
const IN_7_DAYS = Date.UTC(2026, 11, 25, 12);
const TOKEN = "tok_rotate_9Qm2Lx7Vb4";
const SECRET = "a2asec_" + "c".repeat(64);
const SECRET_2 = "a2asec_" + "d".repeat(64);

const OFFERS = { url: "https://qa.example.com/a2a", version: 2, enabled: true, consecutive_failures: 0, has_token: true, token_state: "stored", set_at: 1, delivery: "offers", next_token_state: "none", next_expires_at: null, next_secret_state: "none", next_secret_expires_at: null, next_secret_answering: false };
const NUDGE = { ...OFFERS, url: "https://nudge.example.com/podster", version: 3, delivery: "nudge", control: "verified", nudge_on: true };
const BASE = { id: "agt_1", org_id: "org_1", name: "Code Agent", generation: 1, status: "active", inbox_unread: 0, wake: null };

let agent: Record<string, unknown> = { ...BASE, a2a_endpoint: OFFERS };
const calls: { url: string; method: string; body: unknown }[] = [];
let answer: (url: string, method: string, body: unknown) => Response | undefined = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ url, method, body });
  const special = answer(url, method, body);
  if (special) return Promise.resolve(special);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: [], truncated: false }));
  if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Promise.resolve(Response.json({ events: [], acked_seq: 0, unread: 0, dropped: 0 }));
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

/** The endpoint after a write, as the API would read it next, and the write's own answer. */
const endpointNow = () => agent.a2a_endpoint as Record<string, unknown>;
const becomes = (change: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  agent = { ...agent, a2a_endpoint: { ...endpointNow(), ...change } };
  return Response.json({ ...endpointNow(), ...extra });
};
const refuse = (status: number, code: string) => Response.json({ error: { code } }, { status });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  calls.length = 0;
  agent = { ...BASE, a2a_endpoint: OFFERS };
  answer = () => undefined;
  vi.stubGlobal("fetch", vi.fn(server));
  setUrl("/agents?agent=agt_1");
});
afterEach(() => {
  vi.useRealTimers();
});

const Screen = () => (
  <>
    <SheetLink param="agent" target="agt_1">
      Open it
    </SheetLink>
    <AgentSheet organizations={[{ id: "org_1", name: "Acme" }]} descriptions={{}} />
  </>
);
const section = async () => within((await screen.findByRole("heading", { name: "A2A endpoint" })).closest("section")!);
const writes = () => calls.filter((c) => c.method !== "GET" && c.url.includes("a2a-endpoint"));
/** Every value a browser store holds, or nothing where the store can't be read. */
const stored = (store: Storage | undefined) => {
  if (!store || typeof store.key !== "function") return "";
  return Array.from({ length: store.length }, (_, i) => `${store.key(i)}=${store.getItem(store.key(i) ?? "")}`).join("\n");
};
/** Nothing secret anywhere: the page's text, any field's value, the address, or the browser's storage. */
const nowhere = (value: string) => {
  expect(document.body.textContent).not.toContain(value);
  for (const input of Array.from(document.querySelectorAll("input"))) expect(input.value).not.toContain(value);
  expect(document.body.innerHTML).not.toContain(value);
  expect(window.location.href).not.toContain(value);
  expect(stored(window.localStorage)).not.toContain(value);
  expect(stored(window.sessionStorage)).not.toContain(value);
};

describe("staging a new bearer token", () => {
  it("takes a pasted token in a password field that's never filled back in, and never shows it", async () => {
    answer = (url, method, body) => (method === "PUT" && (body as { next_token?: string }).next_token ? becomes({ next_token_state: "stored", next_expires_at: IN_7_DAYS }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    expect(here.getByText(/stored, never shown/)).toBeTruthy();
    expect(here.queryByRole("button", { name: "Verify under the new secret" })).toBeNull();
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    const field = here.getByLabelText("New token") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.value).toBe("");
    // Empty and malformed are refused here, and nothing is sent.
    await user.click(here.getByRole("button", { name: "Stage token" }));
    expect(here.getByRole("alert").textContent).toBe("Paste the new token.");
    // The field stays open for another try, emptied each time.
    await user.type(here.getByLabelText("New token"), "has a space");
    await user.click(here.getByRole("button", { name: "Stage token" }));
    expect(here.getByRole("alert").textContent).toContain("printable characters with no spaces");
    expect(writes()).toEqual([]);
    nowhere("has a space");
    // Cancelling drops what was typed: opening it again starts empty.
    await user.type(here.getByLabelText("New token"), TOKEN);
    await user.click(here.getByRole("button", { name: "Cancel" }));
    nowhere(TOKEN);
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    expect((here.getByLabelText("New token") as HTMLInputElement).value).toBe("");
    await user.type(here.getByLabelText("New token"), TOKEN);
    await user.click(here.getByRole("button", { name: "Stage token" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: "/api/agents/agt_1/a2a-endpoint", method: "PUT", body: { url: OFFERS.url, next_token: TOKEN } });
    expect(await here.findByText("New token staged · expires in 7 days")).toBeTruthy();
    expect(here.getByText(/Not current by Dec 25, it's dropped and the current one stays/)).toBeTruthy();
    expect(here.getByText(/answers 401 or 403/)).toBeTruthy();
    nowhere(TOKEN);
    expect(here.queryByLabelText(/new token/i)).toBeNull();
  });

  it("promotes, stages another or withdraws a staged one, saying what's sent", async () => {
    agent = { ...BASE, a2a_endpoint: { ...OFFERS, next_token_state: "stored", next_expires_at: Date.UTC(2026, 11, 21, 12) } };
    answer = (url, method, body) => {
      if (method !== "PUT") return undefined;
      const b = body as Record<string, unknown>;
      if (b.promote_next) return becomes({ next_token_state: "none", next_expires_at: null });
      if (b.next_token === null) return becomes({ next_token_state: "none", next_expires_at: null });
      return becomes({ next_token_state: "stored", next_expires_at: IN_7_DAYS });
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    expect(here.getByText("New token staged · expires in 3 days")).toBeTruthy();
    expect(here.getByText(/Not current by Dec 21/)).toBeTruthy();
    // Stage another replaces it, with its own 7 days.
    await user.click(here.getByRole("button", { name: "Stage another" }));
    expect(here.getByText(/It replaces the one staged now./)).toBeTruthy();
    await user.type(here.getByLabelText("Another new token"), TOKEN + "x");
    await user.click(here.getByRole("button", { name: "Stage token" }));
    expect(await here.findByText("New token staged · expires in 7 days")).toBeTruthy();
    expect(here.getByRole("status").textContent).toContain("It replaces the token staged before");
    nowhere(TOKEN);
    await user.click(here.getByRole("button", { name: "Promote now" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ method: "PUT", body: { url: OFFERS.url, promote_next: true } }));
    expect(await here.findByText("The new token is current. The old one is deleted.")).toBeTruthy();
    expect(here.queryByText(/New token staged/)).toBeNull();
    // Staged again, then withdrawn: the current token is still sent.
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    await user.type(here.getByLabelText("New token"), TOKEN);
    await user.click(here.getByRole("button", { name: "Stage token" }));
    await user.click(await here.findByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ body: { url: OFFERS.url, next_token: null } }));
    expect(await here.findByText("Withdrawn. The current token is still sent.")).toBeTruthy();
    nowhere(TOKEN);
  });

  it("withdraws, and says when the current token can't be read either", async () => {
    agent = { ...BASE, a2a_endpoint: { ...OFFERS, token_state: "unreadable", next_token_state: "unreadable", next_expires_at: IN_7_DAYS } };
    answer = (url, method, body) => (method === "PUT" && (body as Record<string, unknown>).next_token === null ? becomes({ next_token_state: "none", next_expires_at: null }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    // Unreadable after a key change: the staged one can't be made current, only withdrawn or replaced.
    expect(here.getByText("New token staged · can't be read")).toBeTruthy();
    expect(here.getByText(/requests go without one. Set the token again/)).toBeTruthy();
    expect(here.queryByRole("button", { name: "Promote now" })).toBeNull();
    expect(here.queryByText(/expires in/)).toBeNull();
    expect(here.getByRole("button", { name: "Stage another" })).toBeTruthy();
    await user.click(here.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ method: "PUT", body: { url: OFFERS.url, next_token: null } }));
    expect((await here.findByRole("status")).textContent).toBe("Withdrawn. The current token can't be read either, so requests go without one until you set it again.");
  });

  it("is refused while a secret is staged (409 rotation_pending), and the typed token goes nowhere", async () => {
    agent = { ...BASE, a2a_endpoint: { ...OFFERS, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    answer = (url, method) => (method === "PUT" ? refuse(409, "rotation_pending") : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    await user.type(here.getByLabelText("New token"), TOKEN);
    await user.click(here.getByRole("button", { name: "Stage token" }));
    const alert = await here.findByRole("alert");
    expect(alert.textContent).toContain("One rotation at a time");
    expect(alert.textContent).toContain("A new signing secret is staged for this endpoint");
    expect(alert.textContent).toContain("409 rotation_pending");
    nowhere(TOKEN);
    // A definite refusal isn't a lost answer.
    expect(screen.queryByText(/We couldn't confirm that/)).toBeNull();
  });
});

describe("staging a new signing secret", () => {
  it("shows it once with Copy, and never again after I've copied it, another action, a re-render or leaving", async () => {
    let made = 0;
    answer = (url, method, body) => {
      if (method !== "PUT") return undefined;
      const b = body as Record<string, unknown>;
      if (b.next_secret === "stage") return becomes({ next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS }, { next_signing_secret: made++ ? SECRET_2 : SECRET });
      if (b.next_secret === "withdraw") return becomes({ next_secret_state: "none", next_secret_expires_at: null });
      if (b.next_secret === "promote") return becomes({ next_secret_state: "none", next_secret_expires_at: null });
      return undefined;
    };
    const user = userEvent.setup();
    // After setup, which puts its own clipboard in place.
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { unmount } = render(<Screen />);
    let here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new secret" }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ method: "PUT", body: { url: OFFERS.url, next_secret: "stage" } }));
    expect(await here.findByText(SECRET)).toBeTruthy();
    expect(here.getByText(/Podster won't show it again/)).toBeTruthy();
    expect(here.getByText("New secret staged · expires in 7 days")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toContain(SECRET));
    // Copy keeps it shown.
    await user.click(here.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(here.getByText(SECRET)).toBeTruthy();
    await user.click(here.getByRole("button", { name: "I've copied it" }));
    nowhere(SECRET);
    expect(here.getByText("New secret staged · expires in 7 days")).toBeTruthy();
    // Stage another makes and shows a new one once; any other action clears it.
    await user.click(here.getByRole("button", { name: "Stage another" }));
    expect(await here.findByText(SECRET_2)).toBeTruthy();
    nowhere(SECRET);
    await user.click(here.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ body: { next_secret: "withdraw" } }));
    nowhere(SECRET_2);
    expect((await here.findByRole("status")).textContent).toBe("Withdrawn. The current secret keeps signing.");
    // Staged again, then the page is left and opened again: the shown secret doesn't come back.
    made = 0;
    await user.click(here.getByRole("button", { name: "Stage a new secret" }));
    expect(await here.findByText(SECRET)).toBeTruthy();
    unmount();
    render(<Screen />);
    here = await section();
    expect(here.getByText("New secret staged · expires in 7 days")).toBeTruthy();
    nowhere(SECRET);
    // An offers endpoint promotes at once, with no proof.
    await user.click(here.getByRole("button", { name: "Promote now" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ body: { url: OFFERS.url, next_secret: "promote" } }));
    expect(await here.findByText("The new secret is current. The old one is deleted.")).toBeTruthy();
  });

  it("is refused while a token is staged (409 rotation_pending), and shows nothing", async () => {
    agent = { ...BASE, a2a_endpoint: { ...OFFERS, next_token_state: "stored", next_expires_at: IN_7_DAYS } };
    answer = (url, method) => (method === "PUT" ? refuse(409, "rotation_pending") : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new secret" }));
    const alert = await here.findByRole("alert");
    expect(alert.textContent).toContain("A new token is staged for this endpoint");
    expect(alert.textContent).toContain("Nothing changed.");
    expect(document.body.textContent).not.toContain("a2asec_");
  });

  it("can only be withdrawn or replaced when it can't be read", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "unreadable", next_secret_expires_at: IN_7_DAYS } };
    render(<Screen />);
    const here = await section();
    expect(here.getByText("New secret staged · can't be read")).toBeTruthy();
    expect(here.getByText(/The current secret keeps signing./)).toBeTruthy();
    expect(here.queryByRole("button", { name: "Verify under the new secret" })).toBeNull();
    expect(here.queryByRole("button", { name: "Promote now" })).toBeNull();
    expect(here.getByRole("button", { name: "Stage another" })).toBeTruthy();
    expect(here.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });
});

describe("a nudge endpoint's secret rotation", () => {
  it("ends with Verify: wrong_proof leaves it waiting, the answering callout says to verify, and a proof makes it current", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    let proved = false;
    answer = (url, method) => {
      if (url !== "/api/agents/agt_1/a2a-endpoint/verify" || method !== "POST") return undefined;
      if (!proved) return Response.json({ ...endpointNow(), verified: false, reason: "wrong_proof" });
      agent = { ...agent, a2a_endpoint: { ...endpointNow(), next_secret_state: "none", next_secret_expires_at: null, next_secret_answering: false } };
      return Response.json({ ...endpointNow(), verified: true });
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    expect(here.getByText(/control verified/)).toBeTruthy();
    expect(here.getByText(/must end with Verify/)).toBeTruthy();
    expect(here.getByText(/Each new secret gets 5 challenges, and Code Agent gets 10 an hour/)).toBeTruthy();
    expect(here.queryByText(/answering only under the new secret/)).toBeNull();
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ url: "/api/agents/agt_1/a2a-endpoint/verify", method: "POST" }));
    const alert = await here.findByRole("alert");
    expect(alert.textContent).toContain("The proof didn't match the new secret");
    expect(alert.textContent).toContain("The current secret stays verified and the new one is still waiting");
    expect(alert.textContent).toContain("wrong_proof");
    expect(here.getByText("New secret staged · expires in 7 days")).toBeTruthy();
    // The endpoint now answers only under the staged secret.
    agent = { ...agent, a2a_endpoint: { ...endpointNow(), next_secret_answering: true } };
    proved = true;
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    expect(await here.findByText("Proved under the new secret. It's current now, the old one is deleted, and nudges stay on.")).toBeTruthy();
    expect(here.queryByText(/New secret staged/)).toBeNull();
  });

  it("shows the answering callout, in orange, until it's verified", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS, next_secret_answering: true } };
    render(<Screen />);
    const here = await section();
    const callout = here.getByText("Your endpoint is answering only under the new secret. Verify now or it stops working on Dec 25.");
    expect(callout.closest("[data-needs-you]")).toHaveAttribute("data-needs-you", "true");
  });

  it("words the two challenge limits, and neither reads as a lost answer", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    let code = "verify_attempts_exhausted";
    answer = (url, method) => (url.endsWith("/verify") && method === "POST" ? refuse(429, code) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    let alert = await here.findByRole("alert");
    expect(alert.textContent).toContain("429 verify_attempts_exhausted");
    expect(alert.textContent).toContain("Stage another secret to get 5 more");
    code = "verify_rate_limited";
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    await waitFor(() => expect(here.getByRole("alert").textContent).toContain("429 verify_rate_limited"));
    alert = here.getByRole("alert");
    expect(alert.textContent).toContain("Code Agent has had 10 challenges in the last hour");
    expect(alert.textContent).toContain("No rotation, new address or delete resets this");
    expect(screen.queryByText(/We couldn't confirm that/)).toBeNull();
  });

  it("warns before a promote by hand, which clears the proof and nudges; Verify and the switch bring them back", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    answer = (url, method, body) => {
      if (url.endsWith("/a2a-endpoint") && method === "PUT" && (body as Record<string, unknown>).next_secret === "promote") return becomes({ next_secret_state: "none", next_secret_expires_at: null, control: "unverified", nudge_on: false });
      if (url.endsWith("/verify") && method === "POST") {
        agent = { ...agent, a2a_endpoint: { ...endpointNow(), control: "verified" } };
        return Response.json({ ...endpointNow(), verified: true });
      }
      if (url.endsWith("/nudge") && method === "PUT") return becomes({ nudge_on: (body as { on: boolean }).on });
      return undefined;
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Promote now" }));
    expect(here.getByText("Make the new secret current without a proof?")).toBeTruthy();
    expect(here.getByText(/clears this endpoint's proof of control and turns nudges off/)).toBeTruthy();
    await user.click(here.getByRole("button", { name: "Cancel" }));
    expect(writes()).toEqual([]);
    await user.click(here.getByRole("button", { name: "Promote now" }));
    await user.click(here.getByRole("button", { name: "Make it current and clear" }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ method: "PUT", body: { url: NUDGE.url, next_secret: "promote" } }));
    expect(await here.findByText(/control not verified/)).toBeTruthy();
    const nudges = here.getByRole("switch", { name: "Send nudges" });
    expect(nudges).toHaveAttribute("aria-checked", "false");
    expect(nudges).toBeDisabled();
    expect(here.getByText(/Verify the endpoint first/)).toBeTruthy();
    await user.click(here.getByRole("button", { name: "Verify the endpoint" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ url: "/api/agents/agt_1/a2a-endpoint/verify", method: "POST" }));
    await waitFor(() => expect(here.getByRole("switch", { name: "Send nudges" })).not.toBeDisabled());
    expect(here.queryByRole("button", { name: "Verify the endpoint" })).toBeNull();
    await user.click(here.getByRole("switch", { name: "Send nudges" }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ url: "/api/agents/agt_1/a2a-endpoint/nudge", method: "PUT", body: { on: true, version: 3 } }));
    await waitFor(() => expect(here.getByRole("switch", { name: "Send nudges" })).toHaveAttribute("aria-checked", "true"));
  });
});

describe("who sees it", () => {
  it("isn't shown when the agent read refuses the viewer, as for a linker who isn't an admin", async () => {
    answer = (url) => (url === "/api/agents/agt_1" ? refuse(404, "agent_not_found") : undefined);
    render(<Screen />);
    await waitFor(() => expect(calls.some((c) => c.url === "/api/agents/agt_1")).toBe(true));
    expect(screen.queryByRole("heading", { name: "A2A endpoint" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stage a new token" })).toBeNull();
  });

  it("offers no rotation while the agent is disconnected", async () => {
    agent = { ...BASE, status: "disconnected", a2a_endpoint: { ...OFFERS, next_token_state: "stored", next_expires_at: IN_7_DAYS } };
    render(<Screen />);
    const here = await section();
    expect(here.getByText("New token staged · expires in 7 days")).toBeTruthy();
    for (const name of ["Stage a new token", "Stage a new secret", "Promote now", "Withdraw", "Stage another"]) expect(here.queryByRole("button", { name })).toBeNull();
  });
});

describe("review fixes", () => {
  it("clears a secret the rotation showed when the section's own Change, New signing secret or Save acts, so two never show", async () => {
    answer = (url, method, body) => {
      if (method !== "PUT") return undefined;
      const b = body as Record<string, unknown>;
      if (b.next_secret === "stage") return becomes({ next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS }, { next_signing_secret: SECRET });
      if (b.rotate_secret) return becomes({ next_secret_state: "none", next_secret_expires_at: null }, { signing_secret: SECRET_2 });
      return undefined;
    };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new secret" }));
    expect(await here.findByText(SECRET)).toBeTruthy();
    await user.click(here.getByRole("button", { name: "Change" }));
    nowhere(SECRET);
    await user.click(here.getByRole("button", { name: "Cancel" }));
    // Staged again, then New signing secret: only the new one shows.
    await user.click(await here.findByRole("button", { name: "Stage another" }));
    expect(await here.findByText(SECRET)).toBeTruthy();
    await user.click(here.getByRole("button", { name: "New signing secret" }));
    nowhere(SECRET);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make a new secret" }));
    expect(await here.findByText(SECRET_2)).toBeTruthy();
    nowhere(SECRET);
  });

  it("words 503 token_storage_unavailable as a refusal when staging or promoting, never as a lost answer", async () => {
    answer = (url, method) => (method === "PUT" ? refuse(503, "token_storage_unavailable") : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    let here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    await user.type(here.getByLabelText("New token"), TOKEN);
    await user.click(here.getByRole("button", { name: "Stage token" }));
    let alert = await here.findByRole("alert");
    expect(alert.textContent).toContain("503 token_storage_unavailable");
    expect(alert.textContent).toContain("Nothing changed.");
    nowhere(TOKEN);
    await user.click(here.getByRole("button", { name: "Stage a new secret" }));
    await waitFor(() => expect(here.getByRole("alert").textContent).toContain("signing secret just now"));
    expect(screen.queryByText(/We couldn't confirm that/)).toBeNull();
  });

  it("words 503 token_storage_unavailable when promoting a staged token", async () => {
    agent = { ...BASE, a2a_endpoint: { ...OFFERS, next_token_state: "stored", next_expires_at: IN_7_DAYS } };
    answer = (url, method) => (method === "PUT" ? refuse(503, "token_storage_unavailable") : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Promote now" }));
    expect((await here.findByRole("alert")).textContent).toContain("503 token_storage_unavailable");
    expect(here.getByText("New token staged · expires in 7 days")).toBeTruthy();
    expect(screen.queryByText(/We couldn't confirm that/)).toBeNull();
  });

  it("keeps password managers off both token fields", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Stage a new token" }));
    const next = here.getByLabelText("New token");
    for (const field of [next]) {
      expect(field).not.toHaveAttribute("name");
      expect(field).toHaveAttribute("autocomplete", "new-password");
      expect(field).toHaveAttribute("data-1p-ignore");
      expect(field).toHaveAttribute("data-lpignore", "true");
    }
    await user.click(here.getByRole("button", { name: "Cancel" }));
    await user.click(here.getByRole("button", { name: "Change" }));
    const set = here.getByLabelText("Bearer token (optional)");
    expect(set).not.toHaveAttribute("name");
    expect(set).toHaveAttribute("autocomplete", "new-password");
    expect(set).toHaveAttribute("data-1p-ignore");
    expect(set).toHaveAttribute("data-lpignore", "true");
  });

  it("says a verify made the new secret current only when the answer has nothing staged", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    answer = (url, method) => (url.endsWith("/verify") && method === "POST" ? Response.json({ ...endpointNow(), verified: true }) : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    expect(await here.findByText("Verified. The new secret is still staged, so it isn't current yet.")).toBeTruthy();
    expect(here.queryByText(/It's current now/)).toBeNull();
  });

  it("says plainly that a switched-off endpoint can't be challenged", async () => {
    agent = { ...BASE, a2a_endpoint: { ...NUDGE, next_secret_state: "staged", next_secret_expires_at: IN_7_DAYS } };
    answer = (url, method) => (url.endsWith("/verify") && method === "POST" ? refuse(409, "endpoint_switched_off") : undefined);
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "Verify under the new secret" }));
    expect((await here.findByRole("alert")).textContent).toContain("It's switched off");
  });

  it("says, before a new signing secret on a nudge endpoint, that it clears the proof and turns nudges off", async () => {
    agent = { ...BASE, a2a_endpoint: NUDGE };
    const user = userEvent.setup();
    render(<Screen />);
    const here = await section();
    await user.click(here.getByRole("button", { name: "New signing secret" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("clears the proof of control and turns nudges off");
  });
});

