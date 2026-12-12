import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { AppDomain, PreviewHostname } from "./custom-domain";
import { CUSTOM_DOMAIN_UNAVAILABLE, describeCheck, explainReleaseRefusal, DNS_DELAY_NOTE, hostnameAvailability, type HostnameRead, type HostnameRequest } from "../settings/release-model";
import { OPENING_NEEDS_ACCESS, type Preview, type PreviewHostnameRead } from "./preview-model";

// The app's custom domain moved from Workroom Settings to Ship, under Settings (DEMO-TO-WEB.md slice 7), with its tests.

const request = (over: Partial<HostnameRequest> = {}): HostnameRequest => ({
  id: "hr_1",
  hostname: "app.example.com",
  state: "pending",
  setup_status: "proof_pending",
  challenge_name: "_podster-challenge.app.example.com",
  challenge_value: "c2b1f0e9d8",
  cname_target: "fallback.apps.example",
  requested_by: "per_owner",
  requested_at: Date.UTC(2026, 10, 12),
  expires_at: Date.UTC(2026, 10, 15),
  end_reason: null,
  checked_at: null,
  next_check_at: Date.UTC(2026, 10, 12),
  provider_status: null,
  ...over,
});

const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/ship?section=settings");
  sent.length = 0;
  reply = { status: 200, body: { request: null } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const confirm = async (open: string, button: string) => {
  await userEvent.click(screen.getByRole("button", { name: open }));
  await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: button }));
};

/** Opens the DNS records, which the app's custom domain keeps closed until asked (issue 786). */
const showRecords = async (user: { click: (element: Element) => Promise<void> } = userEvent) => {
  await user.click(screen.getByRole("button", { name: "Show DNS records" }));
  expect(screen.getByRole("button", { name: "Hide DNS records" })).toHaveAttribute("aria-expanded", "true");
};

const show = (_view: null = null, { hostname = { request: null } as HostnameRead | null, mayConfigure = true, archived = false, requestedByName = null as string | null } = {}) =>
  render(<AppDomain roomId="ws_1" hostname={hostname} controls={mayConfigure && !archived} requestedByName={requestedByName} />);

describe("the custom domain", () => {
  const on = () => null;

  it("with none, offers a hostname field that catches a typo before anything is sent", async () => {
    show(on());
    const field = screen.getByLabelText("Hostname");
    await userEvent.type(field, "https://app.example.com");
    await userEvent.tab();
    expect(screen.getByText(/Enter the hostname only/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask for this domain" })).toBeDisabled();
    expect(sent).toHaveLength(0);
  });

  it("asks for a name, confirmed, and says nothing is held until the record is read", async () => {
    reply = { status: 200, body: { request: request() } };
    show(on());
    await userEvent.type(screen.getByLabelText("Hostname"), "app.example.com");
    await userEvent.click(screen.getByRole("button", { name: "Ask for this domain" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Nothing is held until Podster reads the TXT record");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Ask for the record" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", url: "/api/v1/workspaces/ws_1/app-hostname", body: { hostname: "app.example.com" } });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("explains the hostname rules' own refusals", async () => {
    reply = { status: 409, body: { error: { code: "hostname_suspended", message: "x" } } };
    show(on());
    await userEvent.type(screen.getByLabelText("Hostname"), "app.example.com");
    await confirm("Ask for this domain", "Ask for the record");
    expect(await screen.findByRole("alert")).toHaveTextContent("A Podster operator has suspended that name");
  });

  it("pending: shows the TXT and CNAME records to publish, as text, and offers to drop the request, but no second name", async () => {
    show(on(), { hostname: { request: request() } });
    expect(screen.getByText("Waiting for proof")).toBeInTheDocument();
    await showRecords();
    const txt = within(screen.getByRole("region", { name: "TXT record" }));
    expect(txt.getByText("TXT")).toBeInTheDocument();
    expect(txt.getByText("_podster-challenge.app.example.com")).toBeInTheDocument();
    expect(txt.getByText("c2b1f0e9d8")).toBeInTheDocument();
    const cname = within(screen.getByRole("region", { name: "CNAME record" }));
    expect(cname.getByText("CNAME")).toBeInTheDocument();
    expect(cname.getByText("app.example.com")).toBeInTheDocument();
    expect(cname.getByText("fallback.apps.example")).toBeInTheDocument();
    expect(screen.queryByLabelText("Hostname")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    await confirm("Drop this request", "Drop the request");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/api/v1/workspaces/ws_1/app-hostname" });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("copies each record's name and value exactly, and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    show(on(), { hostname: { request: request() } });
    await showRecords(user);
    // Only the last one copied says so: copying another clears the one before.
    for (const what of ["TXT record name", "TXT record value", "CNAME record name", "CNAME record target"]) {
      await user.click(screen.getByRole("button", { name: `Copy ${what}` }));
      expect(await screen.findAllByText("Copied.")).toHaveLength(1);
    }
    expect(writeText.mock.calls).toEqual([["_podster-challenge.app.example.com"], ["c2b1f0e9d8"], ["app.example.com"], ["fallback.apps.example"]]);
    expect(sent).toEqual([]);
    writeText.mockRejectedValueOnce(new Error("denied"));
    await user.click(screen.getByRole("button", { name: "Copy TXT record value" }));
    expect(await screen.findByText("Couldn't copy. Select it and copy it yourself.")).toBeInTheDocument();
    expect(screen.queryByText("Copied.")).toBeNull();
  });

  it("pending: shows when Podster last checked and next will, and Check now sends a keyed command and says what it found", async () => {
    const checked = Date.UTC(2026, 10, 12, 9, 30, 5);
    show(on(), { hostname: { request: request({ checked_at: checked, next_check_at: checked + 60_000 }) } });
    expect(screen.getByText("2026-11-12 09:30:05 UTC")).toBeInTheDocument();
    expect(screen.getByText("2026-11-12 09:31:05 UTC")).toBeInTheDocument();
    reply = { status: 200, body: { request: request({ checked_at: checked + 40_000, next_check_at: checked + 100_000 }) } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText(/didn't find your TXT record yet/)).toBeInTheDocument();
    expect(screen.getByText(DNS_DELAY_NOTE)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/app-hostname/check", body: {} });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    // Found: the request comes back claimed, and the note on DNS delay goes.
    reply = { status: 200, body: { request: request({ state: "claimed", setup_status: "provider_pending", next_check_at: null }) } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText("Podster read your TXT record. This workroom holds the name.")).toBeInTheDocument();
    expect(screen.queryByText(DNS_DELAY_NOTE)).toBeNull();
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("before the first look says Not yet, and Check now's refusals are explained, saying nothing changed", async () => {
    show(on(), { hostname: { request: request() } });
    expect(screen.getByText("Not yet")).toBeInTheDocument();
    reply = { status: 429, body: { error: { code: "hostname_check_too_soon", message: "x" } } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Podster checked this request less than 30 seconds ago. Wait a moment and try again. Nothing changed.");
    expect(screen.queryByText(DNS_DELAY_NOTE)).toBeNull();
  });

  it("Waiting for DNS: shows when Podster last read Cloudflare and next will, and Check now says what Cloudflare reported, by its code", async () => {
    const checked = Date.UTC(2026, 10, 13, 8, 0, 0);
    const waiting = (over: Partial<HostnameRequest> = {}) => request({ state: "claimed", setup_status: "provider_pending", checked_at: checked, next_check_at: checked + 120_000, provider_status: "pending", ...over });
    show(on(), { hostname: { request: waiting() } });
    expect(screen.getByText("Waiting for DNS")).toBeInTheDocument();
    expect(screen.getByText("2026-11-13 08:00:00 UTC")).toBeInTheDocument();
    expect(screen.getByText("2026-11-13 08:02:00 UTC")).toBeInTheDocument();
    reply = { status: 200, body: { request: waiting({ checked_at: checked + 60_000, provider_status: "blocked" }) } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText("Cloudflare hasn't reported the name active yet. Its status: blocked. Podster keeps checking.")).toBeInTheDocument();
    // The note on DNS delay is about the TXT record, which was read already.
    expect(screen.queryByText(DNS_DELAY_NOTE)).toBeNull();
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/app-hostname/check", body: {} });
    reply = { status: 200, body: { request: waiting({ setup_status: "active", provider_status: "active", next_check_at: null }) } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText("Cloudflare reports the name active. The app is served here while a release is served.")).toBeInTheDocument();
    expect(sent).toHaveLength(2);
  });

  it("offers Check now only while waiting for proof or for Cloudflare, and only to who may change release", () => {
    const first = show(on(), { hostname: { request: request() }, mayConfigure: false });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    first.unmount();
    const second = show(on(), { hostname: { request: request({ state: "claimed", setup_status: "active", next_check_at: null }) } });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(screen.queryByText("Last checked")).toBeNull();
    second.unmount();
    const ending = show(on(), { hostname: { request: request({ state: "ending", setup_status: "ended", next_check_at: null }) } });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    ending.unmount();
    const dns = show(on(), { hostname: { request: request({ state: "claimed", setup_status: "provider_pending", next_check_at: null }) } });
    expect(screen.getByRole("button", { name: "Check now" })).toBeInTheDocument();
    expect(screen.getByText("Last checked")).toBeInTheDocument();
    dns.unmount();
    const notAllowed = show(on(), { hostname: { request: request({ state: "claimed", setup_status: "provider_pending" }) }, mayConfigure: false });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    notAllowed.unmount();
    show(on(), { hostname: { request: request() }, archived: true });
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("says what a check found in words, from the request as the server answered it", () => {
    expect(describeCheck(request())).toMatchObject({ notFound: true });
    expect(describeCheck(request({ state: "claimed" }))).toEqual({ text: "Podster read your TXT record. This workroom holds the name.", notFound: false });
    expect(describeCheck(request({ state: "refused", end_reason: "hostname_claimed" }))).toEqual({ text: "Podster read your TXT record, but the name couldn't be claimed. Another workroom holds this name.", notFound: false });
    expect(describeCheck(request({ state: "expired", end_reason: "hostname_request_expired" })).notFound).toBe(false);
    expect(describeCheck(null).notFound).toBe(false);
    // From waiting for Cloudflare (2026-11-27): active, still waiting by Cloudflare's code, or ended with its reason.
    const claimed = { state: "claimed" as const, setup_status: "provider_pending" as const };
    expect(describeCheck(request({ ...claimed, setup_status: "active" }), "provider_pending").text).toMatch(/^Cloudflare reports the name active\./);
    expect(describeCheck(request({ ...claimed, provider_status: null }), "provider_pending")).toEqual({ text: "Cloudflare hasn't reported the name active yet. Podster keeps checking.", notFound: false });
    expect(describeCheck(request({ state: "ending", setup_status: "ended", end_reason: "hostname_moved" }), "provider_pending").text).toBe("Cloudflare's answer ended this workroom's use of the name. The name was moved away from Podster.");
    expect(explainReleaseRefusal("hostname_not_pending")).toMatch(/Nothing changed\.$/);
  });

  it("keeps the DNS records closed at first, with the hostname and its status still shown, behind a Show/Hide control", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    show(on(), { hostname: { request: request() } });
    // Closed: the name and status show; the records and their copy buttons don't.
    expect(screen.getByText("Waiting for proof")).toBeInTheDocument();
    expect(screen.getByText("Hostname")).toBeInTheDocument();
    expect(screen.getAllByText("app.example.com")[0]).toBeVisible();
    const toggle = screen.getByRole("button", { name: "Show DNS records" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();
    expect(screen.queryByRole("region", { name: "TXT record" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy / })).toBeNull();
    // By keyboard: Tab to the control, Enter opens, Space closes, and focus stays on it.
    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAccessibleName("Hide DNS records");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveFocus();
    expect(panel).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy TXT record value" }));
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    toggle.focus();
    await user.keyboard(" ");
    expect(toggle).toHaveAccessibleName("Show DNS records");
    expect(panel).not.toBeVisible();
    // Opening again shows the same values and copy state; nothing was sent.
    await user.click(toggle);
    expect(within(screen.getByRole("region", { name: "TXT record" })).getByText("c2b1f0e9d8")).toBeInTheDocument();
    expect(screen.getByText("Copied.")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("c2b1f0e9d8");
    expect(sent).toEqual([]);
  });

  it("opens the records once a name was just asked for, since that answer says to publish them", async () => {
    reply = { status: 200, body: { request: request() } };
    const view = show(on());
    await userEvent.type(screen.getByLabelText("Hostname"), "app.example.com");
    await confirm("Ask for this domain", "Ask for the record");
    await waitFor(() => expect(sent).toHaveLength(1));
    // The page reads the request again; here the test hands it over as that read would.
    view.rerender(<AppDomain roomId="ws_1" hostname={{ request: request() }} controls requestedByName={null} />);
    expect(screen.getByRole("button", { name: "Hide DNS records" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "TXT record" })).toBeInTheDocument();
  });

  it("with no CNAME target from the server, says so and invents none", async () => {
    show(on(), { hostname: { request: request({ cname_target: null }) } });
    await showRecords();
    const cname = within(screen.getByRole("region", { name: "CNAME record" }));
    expect(cname.getByText(/this deployment has no app domain set up/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy CNAME/ })).toBeNull();
  });

  it("claimed: waits for DNS until Cloudflare reads the name active, keeps the records shown, and removing says serving stops first", async () => {
    const first = show(on(), { hostname: { request: request({ state: "claimed", setup_status: "provider_pending" }) } });
    expect(screen.getByText("Waiting for DNS")).toBeInTheDocument();
    await showRecords();
    expect(screen.getByText("c2b1f0e9d8")).toBeInTheDocument();
    expect(screen.getByText("fallback.apps.example")).toBeInTheDocument();
    first.unmount();
    show(on(), { hostname: { request: request({ state: "claimed", setup_status: "active" }) } });
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText(/Cloudflare reports it active/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove this domain" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("The app stops being served on this name first");
  });

  it("ending holds the room's one name with no control; a refused one says why and offers a new request", () => {
    const first = show(on(), { hostname: { request: request({ state: "ending" }) } });
    expect(screen.getByText("Being removed")).toBeInTheDocument();
    expect(screen.queryByText("c2b1f0e9d8")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByLabelText("Hostname")).toBeNull();
    first.unmount();
    show(on(), { hostname: { request: request({ state: "refused", end_reason: "hostname_claimed" }) } });
    expect(screen.getByText(/Another workroom holds this name/)).toBeInTheDocument();
    expect(screen.getByLabelText("Hostname")).toBeInTheDocument();
  });

  it("a failed hostname read is a failure, not none", () => {
    show(on(), { hostname: "failed" });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByLabelText("Hostname")).toBeNull();
    expect(screen.queryByText("Not available yet")).toBeNull();
  });

  it("while custom domains aren't built, says they aren't available yet and offers no field or control", () => {
    show(on(), { hostname: "unavailable" });
    expect(screen.getByText("Not available yet")).toBeInTheDocument();
    expect(screen.getByText(CUSTOM_DOMAIN_UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByLabelText("Hostname")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads the custom domain's routes answering as missing, or release_not_available, as not yet available, and nothing else", () => {
    expect(hostnameAvailability({ ok: true, data: { request: null } })).toEqual({ request: null });
    expect(hostnameAvailability({ ok: false, status: 404, code: "not_found" })).toBe("unavailable");
    expect(hostnameAvailability({ ok: false, status: 409, code: "release_not_available" })).toBe("unavailable");
    for (const failure of [{ status: 404, code: "workspace_not_found" }, { status: 403, code: "access_revoked" }, { status: 409, code: "hostname_limit" }, { status: 0, code: "read_failed" }, { status: 500, code: "internal_error" }])
      expect(hostnameAvailability({ ok: false, ...failure })).toBe("failed");
  });
});


describe("who asked", () => {
  it("names who asked for a hostname only by the name the server resolved, never by a bare ID", () => {
    const first = show(null, { hostname: { request: request({ requested_by: "per_owner" }) }, requestedByName: "you" });
    expect(screen.getByText("2026-11-12 by you")).toBeInTheDocument();
    first.unmount();
    show(null, { hostname: { request: request({ requested_by: "per_stranger" }) } });
    expect(screen.queryByText(/per_stranger/)).toBeNull();
    expect(screen.getByText("2026-11-12")).toBeInTheDocument();
  });

  it("someone the release configuration didn't answer is told only the owner and admins see it", () => {
    show(null, { hostname: null });
    expect(document.body).toHaveTextContent("Only this workroom's owner and admins see its custom domain");
    expect(screen.queryByLabelText("Hostname")).toBeNull();
  });
});

describe("the preview's custom hostname", () => {
  const preview = (over: Partial<Preview> = {}): Preview => ({ state: "active", serving: null, replacement: null, default_host: "p-7f3k2q9m.podster.site", custom_host: null, ...over });
  const previewRequest = (over: Partial<HostnameRequest> = {}) => request({ hostname: "preview.example.com", challenge_name: "_podster-challenge.preview.example.com", ...over });
  const PATH = "/api/v1/workspaces/ws_1/preview-hostname";
  const manage = ({ hostname = { kind: "read", request: null } as PreviewHostnameRead, room = preview() as Preview | null, controls = true, removable = true, requestedByName = null as string | null } = {}) =>
    render(<PreviewHostname roomId="ws_1" read={{ kind: "read", preview: room }} hostname={hostname} controls={controls} removable={removable} requestedByName={requestedByName} />);

  it("to anyone getPreviewHostname doesn't answer, shows only the name and status the preview read gives, with no control", () => {
    const { unmount } = render(<PreviewHostname roomId="ws_1" read={{ kind: "read", preview: preview({ custom_host: { hostname: "preview.example.com", setup_status: "proof_pending" } }) }} />);
    expect(document.body).toHaveTextContent("preview.example.com · Waiting for DNS · Podster checks every few minutes");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
    unmount();
    // A refusal of the whole read is the same read-only view, never a field.
    render(<PreviewHostname roomId="ws_1" read={{ kind: "read", preview: preview({ custom_host: { hostname: "preview.example.com", setup_status: "active" } }) }} hostname={{ kind: "refused" }} controls removable />);
    expect(screen.getByRole("link", { name: "preview.example.com" })).toHaveAttribute("href", "https://preview.example.com/");
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("with none, Connect asks for the name, confirmed, on the preview's route", async () => {
    reply = { status: 200, body: { request: previewRequest() } };
    manage();
    expect(document.body).toHaveTextContent("separate from the app's own custom domain");
    await userEvent.type(screen.getByLabelText("Custom preview hostname"), "preview.example.com");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("opening it still needs access to this room");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Ask for the record" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", url: PATH, body: { hostname: "preview.example.com" } });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("says each refusal in the preview's own words", async () => {
    reply = { status: 409, body: { error: { code: "hostname_unavailable", message: "x" } } };
    manage();
    await userEvent.type(screen.getByLabelText("Custom preview hostname"), "app.example.com");
    await confirm("Connect", "Ask for the record");
    expect(await screen.findByRole("alert")).toHaveTextContent("It may be this workroom's app's own domain, and one name can't be both. Nothing changed.");
  });

  it("with no preview, offers no field and says a preview comes first", () => {
    manage({ room: null });
    expect(document.body).toHaveTextContent("Make a preview first");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("pending: shows DNS and TLS waiting, the records to publish, Check now and Drop on the preview's routes", async () => {
    manage({ hostname: { kind: "read", request: previewRequest() }, requestedByName: "you" });
    expect(screen.getByText("Waiting for proof")).toBeInTheDocument();
    // The preview's chips stay a pair, as the demo's preview card shows them, in a group named for what they're about.
    expect(screen.getByRole("group", { name: "DNS and TLS" })).toHaveTextContent(/DNS waiting.*TLS waiting/);
    expect(screen.getByText(/add these two records/)).toBeInTheDocument();
    expect(screen.getByText("2026-11-12 by you")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "TXT record" })).getByText("_podster-challenge.preview.example.com")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "CNAME record" })).getByText("fallback.apps.example")).toBeInTheDocument();
    // The preview's records stay open: only the app's custom domain folds them away (issue 786).
    expect(screen.queryByRole("button", { name: /DNS records/ })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    reply = { status: 200, body: { request: previewRequest({ checked_at: 1 }) } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText(/didn't find your TXT record yet/)).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ method: "POST", url: `${PATH}/check`, body: {} });
    await confirm("Drop this request", "Drop the request");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ method: "DELETE", url: PATH });
  });

  it("Check now's refusal is explained, and Cloudflare going active is said of the preview", async () => {
    const waiting = previewRequest({ state: "claimed", setup_status: "provider_pending" });
    manage({ hostname: { kind: "read", request: waiting } });
    expect(screen.getByText("DNS proved")).toBeInTheDocument();
    expect(screen.getByText("TLS waiting")).toBeInTheDocument();
    reply = { status: 409, body: { error: { code: "preview_none", message: "x" } } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom has no preview yet");
    reply = { status: 200, body: { request: { ...waiting, setup_status: "active" } } };
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText("Cloudflare reports the name active. The preview answers here, to people with access to this room.")).toBeInTheDocument();
  });

  it("active: DNS proved, TLS active, Open the preview, and Disconnect says the preview stops answering first", async () => {
    manage({ hostname: { kind: "read", request: previewRequest({ state: "claimed", setup_status: "active" }) } });
    expect(screen.getByText("DNS proved")).toBeInTheDocument();
    expect(screen.getByText("TLS active")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the preview" })).toHaveAttribute("href", "https://preview.example.com/");
    expect(screen.getByText(OPENING_NEEDS_ACCESS)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    // A claimed name's records are to keep, not to add.
    expect(screen.getByText(/Keep these records published\. Podster checks the TXT record again every day/)).toBeInTheDocument();
    expect(screen.queryByText(/add these two records/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("The preview stops answering on this name first");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: PATH });
  });

  it("in an archived room offers only Disconnect, which still works there", () => {
    const first = manage({ hostname: { kind: "read", request: previewRequest({ state: "claimed", setup_status: "provider_pending" }) }, controls: false });
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    first.unmount();
    manage({ hostname: { kind: "read", request: null }, controls: false });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("renders a hostile hostname as text, never as markup or a link", () => {
    const hostile = "<img src=x onerror=alert(1)>.example.com";
    const first = render(<PreviewHostname roomId="ws_1" read={{ kind: "read", preview: preview({ custom_host: { hostname: hostile, setup_status: "active" } }) }} />);
    expect(first.container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    first.unmount();
    const { container } = manage({ hostname: { kind: "read", request: previewRequest({ hostname: hostile, state: "claimed", setup_status: "active" }) } });
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says there's none without a preview, and a failed read fails only itself, never as none", () => {
    const { unmount } = render(<PreviewHostname roomId="ws_1" read={{ kind: "read", preview: null }} />);
    expect(document.body).toHaveTextContent("no preview");
    unmount();
    const second = render(<PreviewHostname roomId="ws_1" read={{ kind: "failed" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    second.unmount();
    manage({ hostname: { kind: "failed" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByRole("textbox")).toBeNull();
    for (const name of ["Connect", "Check now", "Disconnect", "Drop this request"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });
});
