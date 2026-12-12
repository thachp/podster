import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { HostnameRequest } from "../settings/release-model";
import { DemoHostname } from "./demo-hostname";
import { demoHostnameRead, demoViewChips, describeDemoHostname, explainDemoHostnameRefusal } from "./hostname-model";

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

  it("while waiting for proof, shows the TXT and CNAME records, DNS and TLS apart, and Check now", async () => {
    owner(request());
    expect(screen.getByRole("region", { name: "TXT record" })).toHaveTextContent("_podster-challenge.demo.example.com");
    expect(screen.getByRole("region", { name: "TXT record" })).toHaveTextContent("c2b1f0e9d8");
    expect(screen.getByRole("region", { name: "CNAME record" })).toHaveTextContent("fallback.apps.example");
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("DNS waiting");
    reply = { status: 200, body: { request: request() } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(sent.map((s) => [s.method, s.url])).toEqual([["POST", `${BASE}/check`]]);
    expect(await screen.findByText(/didn't find your TXT record yet/)).toBeInTheDocument();
    // No field to ask for a second name while one is held.
    expect(screen.queryByRole("textbox", { name: "Custom Demo hostname" })).toBeNull();
  });

  it("once active, says it serves the current Demo, with no link of its own", async () => {
    owner(request({ state: "claimed", setup_status: "active" }));
    expect(screen.getByText(/It serves the current Demo/)).toBeInTheDocument();
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("TLS active");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("removes the name after a confirmation", async () => {
    owner(request({ state: "claimed", setup_status: "active" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    expect(sent.map((s) => [s.method, s.url])).toEqual([["DELETE", BASE]]);
  });

  it("while Design is off, greys asking and checking but still lets the owner remove it", async () => {
    const { unmount } = owner(request({ state: "claimed", setup_status: "provider_pending" }), { off: true });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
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

  it("shows someone else a name that serves, and nothing to change", () => {
    render(<DemoHostname roomId="ws_1" owner={false} read={null} view={{ hostname: "demo.example.com", setup_status: "active" }} off={false} writable />);
    expect(screen.getByText("demo.example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("shows someone else the DNS and TLS chips, worked out from the status getDemo gives them", () => {
    const { unmount } = render(<DemoHostname roomId="ws_1" owner={false} read={null} view={{ hostname: "demo.example.com", setup_status: "active" }} off={false} writable />);
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("DNS proved");
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("TLS active");
    unmount();
    render(<DemoHostname roomId="ws_1" owner={false} read={null} view={{ hostname: "demo.example.com", setup_status: "provider_pending" }} off={false} writable />);
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("DNS proved");
    expect(screen.getByLabelText("DNS and TLS")).toHaveTextContent("TLS waiting");
    // Nothing the owner alone reads: no records, no Check now.
    expect(screen.queryByRole("region", { name: "TXT record" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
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
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("title", "Only the owner can remove the Demo's hostname");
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

  it("works out a viewer's DNS and TLS chips from the setup status alone", () => {
    expect(demoViewChips("proof_pending")).toEqual({ dns: "waiting", tls: "waiting" });
    expect(demoViewChips("provider_pending")).toEqual({ dns: "proved", tls: "waiting" });
    expect(demoViewChips("active")).toEqual({ dns: "proved", tls: "active" });
    expect(demoViewChips("ended")).toBeNull();
    expect(demoViewChips("failed")).toBeNull();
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
