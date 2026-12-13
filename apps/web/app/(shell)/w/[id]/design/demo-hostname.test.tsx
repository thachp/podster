import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { HostnameRequest } from "../settings/release-model";
import { DemoHostname } from "./demo-hostname";
import { demoHostnameLine, demoHostnameRead, describeDemoHostname, explainDemoHostnameRefusal, servingView } from "./hostname-model";

const request = (over: Partial<HostnameRequest> = {}): HostnameRequest => ({
  id: "hr_1",
  hostname: "demo.example.com",
  state: "pending",
  setup_status: "proof_pending",
  challenge_name: "_podster-challenge.demo.example.com",
  challenge_value: "c2b1f0e9d8",
  cname_target: "fallback.apps.example",
  requested_by: "per_owner",
  requested_at: Date.UTC(2026, 11, 9),
  expires_at: Date.UTC(2026, 11, 12),
  end_reason: null,
  checked_at: null,
  next_check_at: Date.UTC(2026, 11, 9),
  provider_status: null,
  ...over,
});

const BASE = "/api/v1/workspaces/ws_1/demo-hostname";
const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/design");
  sent.length = 0;
  reply = { status: 200, body: { request: null } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const owner = (req: HostnameRequest | null, { off = false, writable = true } = {}) => render(<DemoHostname roomId="ws_1" owner read={{ kind: "read", request: req }} view={null} off={off} writable={writable} requestedByName="You" />);

describe("the custom Demo hostname (issue 979, slice G6)", () => {
  it("with none, lets the owner ask for a name after a confirmation, with an idempotency key", async () => {
    owner(null);
    await userEvent.type(screen.getByRole("textbox", { name: "Custom Demo hostname" }), "demo.example.com");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("serves the current Demo, with the same access setting");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask for the record" }));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "PUT", url: BASE, body: { hostname: "demo.example.com" } });
    expect(sent[0]?.key).toBeTruthy();
  });

  it("while waiting for proof, shows the TXT and CNAME records, DNS waiting alone, and Check now", async () => {
    owner(request());
    expect(screen.getByRole("region", { name: "TXT record" })).toHaveTextContent("_podster-challenge.demo.example.com");
    expect(screen.getByRole("region", { name: "TXT record" })).toHaveTextContent("c2b1f0e9d8");
    expect(screen.getByRole("region", { name: "CNAME record" })).toHaveTextContent("fallback.apps.example");
    expect(screen.getByText(/add these two records/)).toBeInTheDocument();
    expect(screen.getByText("Waiting for DNS · Podster checks every few minutes")).toBeInTheDocument();
    // The demo shows a pending request's DNS chip alone: TLS has nothing to wait for until DNS is proved.
    expect(screen.getByRole("group", { name: "DNS and TLS" })).toHaveTextContent(/^DNS waiting$/);
    reply = { status: 200, body: { request: request() } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(sent.map((s) => [s.method, s.url])).toEqual([["POST", `${BASE}/check`]]);
    expect(await screen.findByText(/didn't find your TXT record yet/)).toBeInTheDocument();
    // No field to ask for a second name while one is held.
    expect(screen.queryByRole("textbox", { name: "Custom Demo hostname" })).toBeNull();
  });

  it("drops a pending request at once from Remove, with no confirmation, as the demo does", async () => {
    owner(request());
    expect(screen.queryByRole("button", { name: "Drop this request" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent.map((s) => [s.method, s.url])).toEqual([["DELETE", BASE]]);
    expect(await screen.findByText("The request is dropped.")).toBeInTheDocument();
  });

  it("while TLS waits, shows DNS proved, the records to keep, Check now, and removes the name after a confirmation", async () => {
    owner(request({ state: "claimed", setup_status: "provider_pending" }));
    expect(screen.getByText("DNS proved · waiting for HTTPS, so it doesn't serve the Demo yet")).toBeInTheDocument();
    expect(screen.getByText("Waiting for HTTPS")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "DNS and TLS" })).toHaveTextContent(/DNS proved.*TLS waiting/);
    expect(screen.getByRole("region", { name: "TXT record" })).toHaveTextContent("c2b1f0e9d8");
    // Said once, above the records: the state text leaves it out.
    expect(screen.getAllByText(/Keep (these|both) records published/)).toHaveLength(1);
    // It doesn't serve yet, so the records keep it from starting, not from stopping (demo PR 1138).
    expect(screen.getByText(/the name won't start serving if it's gone\./)).toBeInTheDocument();
    expect(screen.queryByText(/stops serving if it's gone/)).toBeNull();
    expect(screen.getByRole("button", { name: "Check now" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove demo.example.com?");
    expect(dialog).toHaveTextContent("It doesn't serve the Demo yet. Podster then removes the name and gives up its claim.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(sent.map((s) => [s.method, s.url])).toEqual([["DELETE", BASE]]);
    expect(await screen.findByText("Removed. Podster is removing the name.")).toBeInTheDocument();
  });

  it("once active, says it serves the current Demo, keeps the records shown, with no link of its own", async () => {
    owner(request({ state: "claimed", setup_status: "active" }));
    expect(screen.getByText(/It serves the current Demo/)).toBeInTheDocument();
    expect(screen.getByText("Serves the current Demo · HTTPS on")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "DNS and TLS" })).toHaveTextContent(/DNS proved.*TLS active/);
    expect(screen.getByRole("region", { name: "CNAME record" })).toHaveTextContent("fallback.apps.example");
    expect(screen.getAllByText(/Keep (these|both) records published/)).toHaveLength(1);
    expect(screen.getByText(/the name stops serving if it's gone\./)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("removes an active name after a confirmation saying it stops serving the Demo first", async () => {
    owner(request({ state: "claimed", setup_status: "active" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("It stops serving the Demo first.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(sent.map((s) => [s.method, s.url])).toEqual([["DELETE", BASE]]);
    expect(await screen.findByText("Removed. The name stops serving the Demo.")).toBeInTheDocument();
  });

  it("while Design is off, greys asking and checking, saying why, but still lets the owner remove it", async () => {
    const { unmount } = owner(request({ state: "claimed", setup_status: "provider_pending" }), { off: true });
    expect(screen.getByRole("button", { name: "Check now" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check now" })).toHaveAttribute("title", "Design is off. Turn it on in Settings to change this.");
    expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(sent).toEqual([]);
    unmount();
    owner(null, { off: true });
    expect(screen.getByRole("textbox", { name: "Custom Demo hostname" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveAttribute("title", "Design is off. Turn it on in Settings to change this.");
  });

  it("explains a refusal in Podster's words", async () => {
    owner(null);
    reply = { status: 409, body: { error: { code: "hostname_unavailable" } } };
    await userEvent.type(screen.getByRole("textbox", { name: "Custom Demo hostname" }), "app.example.com");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ask for the record" }));
    expect(await screen.findByText(/can't use that name for the Demo/)).toBeInTheDocument();
  });

  it("shows someone else a name that serves, its DNS and TLS chips, and no Remove at all", () => {
    render(<DemoHostname roomId="ws_1" owner={false} read={null} view={{ hostname: "demo.example.com", setup_status: "active" }} off={false} writable />);
    expect(screen.getByText("demo.example.com")).toBeInTheDocument();
    expect(screen.getByText("Serves the current Demo · HTTPS on")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "DNS and TLS" })).toHaveTextContent(/DNS proved.*TLS active/);
    // The demo shows them nothing to change: no greyed Remove, no records, no Check now.
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("region", { name: "TXT record" })).toBeNull();
    expect(sent).toEqual([]);
  });

  it("shows someone else nothing of a name that isn't active, should getDemo ever give one", () => {
    for (const setup_status of ["proof_pending", "provider_pending", "ended", "failed"] as const) {
      const { unmount } = render(<DemoHostname roomId="ws_1" owner={false} read={null} view={{ hostname: "demo.example.com", setup_status }} off={false} writable />);
      expect(screen.queryByText("demo.example.com")).toBeNull();
      expect(screen.queryByRole("group", { name: "DNS and TLS" })).toBeNull();
      expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
      unmount();
    }
    expect(sent).toEqual([]);
  });

  it("tells someone else Design is off before saying who can, as the demo does", () => {
    const { unmount } = render(<DemoHostname roomId="ws_1" owner={false} read={null} view={null} off writable />);
    expect(screen.getByRole("button", { name: "Connect" })).toHaveAttribute("title", "Design is off. Turn it on in Settings to change this.");
    unmount();
    render(<DemoHostname roomId="ws_1" owner={false} read={null} view={null} off={false} writable />);
    expect(screen.getByRole("button", { name: "Connect" })).toHaveAttribute("title", "Only the owner can set the Demo's hostname");
    expect(sent).toEqual([]);
  });

  it("shows a refused owner read the refusal's words, never an invitation to refresh", () => {
    const { unmount } = render(<DemoHostname roomId="ws_1" owner read={{ kind: "refused" }} view={null} off={false} writable />);
    expect(screen.getByRole("button", { name: "Connect" })).toHaveAttribute("title", "Only the owner can set the Demo's hostname");
    expect(screen.queryByText(/Refresh|Try again/)).toBeNull();
    unmount();
    render(<DemoHostname roomId="ws_1" owner read={{ kind: "refused" }} view={{ hostname: "demo.example.com", setup_status: "active" }} off={false} writable />);
    expect(screen.getByText("demo.example.com")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("the Demo hostname's words", () => {
  it("reads the owner's answer, and treats anything else as a failure", () => {
    expect(demoHostnameRead({ ok: true, data: { request: null } })).toEqual({ kind: "read", request: null });
    expect(demoHostnameRead({ ok: true, data: { request: request() } })).toEqual({ kind: "read", request: request() });
    expect(demoHostnameRead({ ok: true, data: { request: { hostname: "x" } } })).toEqual({ kind: "failed" });
    expect(demoHostnameRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "refused" });
    expect(demoHostnameRead({ ok: false, status: 500, code: "internal_error" })).toEqual({ kind: "failed" });
  });

  it("shows a viewer only an active name", () => {
    const view = { hostname: "demo.example.com", setup_status: "active" } as const;
    expect(servingView(view)).toEqual(view);
    for (const setup_status of ["proof_pending", "provider_pending", "ended", "failed"] as const) expect(servingView({ hostname: "demo.example.com", setup_status })).toBeNull();
    expect(servingView(null)).toBeNull();
    expect(servingView(undefined)).toBeNull();
  });

  it("words the owner's line, and the badge, as the demo says what's waiting", () => {
    expect(demoHostnameLine(request())).toBe("Waiting for DNS · Podster checks every few minutes");
    expect(demoHostnameLine(request({ state: "claimed", setup_status: "provider_pending" }))).toBe("DNS proved · waiting for HTTPS, so it doesn't serve the Demo yet");
    expect(demoHostnameLine(request({ state: "claimed", setup_status: "active" }))).toBe("Serves the current Demo · HTTPS on");
    expect(demoHostnameLine(request({ state: "ending", setup_status: "active" }))).toBeNull();
    expect(describeDemoHostname(request()).label).toBe("Waiting for DNS");
    expect(describeDemoHostname(request({ state: "claimed", setup_status: "provider_pending" })).label).toBe("Waiting for HTTPS");
    expect(describeDemoHostname(request({ state: "claimed", setup_status: "active" })).label).toBe("Active");
    // The keep-records sentence is the records intro's on the Demo card, never the state text's.
    for (const setup_status of ["provider_pending", "active"] as const) expect(describeDemoHostname(request({ state: "claimed", setup_status })).text).not.toMatch(/Keep both records/);
  });

  it("says a takedown ended it as the Demo's, not the app's", () => {
    expect(describeDemoHostname(request({ state: "ended", setup_status: "ended", end_reason: "hostname_unpublished" })).text).toContain("The Demo was taken down.");
    expect(describeDemoHostname(request({ state: "ended", setup_status: "ended", end_reason: "hostname_unmapped" })).text).toContain("The owner removed it.");
  });

  it("never blames Ship or release for a refusal", () => {
    expect(explainDemoHostnameRefusal("design_off")).toContain("Removing it still works");
    expect(explainDemoHostnameRefusal("not_allowed")).toBe("Only this workroom's owner, as a person, can set the Demo's hostname. Nothing changed.");
  });
});
