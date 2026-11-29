import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PairingView } from "../model";
import { ConfirmPairing } from "./confirm-pairing";

const THUMB = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";
const view = (over: Partial<PairingView> = {}): PairingView => ({ agent_id: "agt_1", org_id: "org_a", name: "Laptop runner", status: "redeemed", key_thumbprint: THUMB, expires_at: Date.now() + 60_000, runner_ready: true, ...over });
const answer = (status: number, body: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe("ConfirmPairing", () => {
  it("shows the agent and the whole thumbprint to compare, and no code", () => {
    const { container } = render(<ConfirmPairing initial={{ ...view(), code: "should-never-show" } as PairingView} />);
    expect(container).toHaveTextContent("Laptop runner");
    expect(container.querySelector("code")?.textContent?.replaceAll(" ", "")).toBe(THUMB);
    expect(container).not.toHaveTextContent("should-never-show");
    expect(screen.getByRole("button", { name: "Confirm this key" })).not.toHaveFocus();
  });

  it("keeps a name as text", () => {
    const { container } = render(<ConfirmPairing initial={view({ name: "<b>Podster</b>" })} />);
    expect(container.querySelector("b")).toBeNull();
    expect(container).toHaveTextContent("<b>Podster</b>");
  });

  it("confirms with exactly the thumbprint shown, through activate, and shows the server's result", async () => {
    const fetcher = answer(200, view({ status: "activated", plugin_agent_id: "plug_1" }));
    vi.stubGlobal("fetch", fetcher);
    render(<ConfirmPairing initial={view()} />);
    await userEvent.click(screen.getByRole("button", { name: "Confirm this key" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Runner is connected as Laptop runner");
    expect(fetcher.mock.calls[0][0]).toBe("/api/pairing/agt_1/activate");
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ key_thumbprint: THUMB });
  });

  it("can't confirm until Runner has registered its agent, or before it sent a key", () => {
    const { unmount } = render(<ConfirmPairing initial={view({ runner_ready: false })} />);
    expect(screen.getByRole("button", { name: "Confirm this key" })).toBeDisabled();
    expect(screen.getByText(/Waiting for Runner to finish setting up/)).toBeInTheDocument();
    unmount();
    render(<ConfirmPairing initial={view({ status: "pending", key_thumbprint: null, runner_ready: false })} />);
    expect(screen.queryByRole("button", { name: "Confirm this key" })).toBeNull();
    expect(screen.getByText(/Waiting for Runner to send its key/)).toBeInTheDocument();
  });

  it("shows a refusal in fixed words and keeps the screen", async () => {
    vi.stubGlobal("fetch", answer(403, { error: { code: "not_allowed", message: "<script>x</script>" } }));
    render(<ConfirmPairing initial={view()} />);
    await userEvent.click(screen.getByRole("button", { name: "Confirm this key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The key may not match");
    expect(screen.getByRole("button", { name: "Confirm this key" })).toBeEnabled();
  });

  it("cancels, and says nothing was connected", async () => {
    const fetcher = answer(200, view({ status: "canceled" }));
    vi.stubGlobal("fetch", fetcher);
    render(<ConfirmPairing initial={view()} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel pairing" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Nothing was connected");
    expect(fetcher.mock.calls[0][0]).toBe("/api/pairing/agt_1/cancel");
  });

  it.each(["expired", "canceled", "locked"] as const)("an ended session (%s) offers nothing to confirm", (status) => {
    render(<ConfirmPairing initial={view({ status })} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing was connected");
  });

  it("offers Finish connecting when the directory write didn't finish, and shows the server's result after a retry", async () => {
    const fetcher = answer(200, view({ status: "activated", connected: true, plugin_agent_id: "plug_1" }));
    vi.stubGlobal("fetch", fetcher);
    render(<ConfirmPairing initial={view({ status: "activated", connected: false, plugin_agent_id: "plug_1" })} />);
    expect(screen.getByRole("status")).toHaveTextContent("didn't finish");
    await userEvent.click(screen.getByRole("button", { name: "Finish connecting" }));
    expect(await screen.findByText(/Runner is connected as/)).toBeInTheDocument();
    expect(fetcher.mock.calls[0][0]).toBe("/api/pairing/agt_1");
  });

  it("says in fixed words when Runner's agent is already connected elsewhere", async () => {
    render(<ConfirmPairing initial={view({ status: "activated", connected: false, link_problem: "already_linked" })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("already connected to another agent");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the same words when confirming finds it already connected elsewhere", async () => {
    vi.stubGlobal("fetch", answer(409, { error: { code: "already_linked" } }));
    render(<ConfirmPairing initial={view()} />);
    await userEvent.click(screen.getByRole("button", { name: "Confirm this key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already connected to another agent");
  });

  it("puts the person on the step they're at: Runner's key while it's pending, the fingerprint once it's sent", () => {
    const current = () => document.querySelector('[aria-current="step"]');
    const { unmount } = render(<ConfirmPairing initial={view({ status: "pending", key_thumbprint: null })} />);
    expect(current()).toHaveTextContent("Run Runner and give it the code, Current step");
    unmount();
    render(<ConfirmPairing initial={view()} />);
    expect(current()).toHaveTextContent("Check the fingerprint and confirm, Current step");
    expect(screen.getByRole("list", { name: "Add an agent" }).querySelectorAll('[data-state="done"]')).toHaveLength(2);
  });

  it("ends on what Runner asks on its machine, with nothing to set here and no Claim for the person", () => {
    render(<ConfirmPairing initial={view({ status: "activated", connected: true })} />);
    expect(document.querySelector('[aria-current="step"]')).toHaveTextContent("Set up runs on that machine, Current step");
    expect(screen.getByText(/Podster never sees the key/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Explore open roles" })).toHaveAttribute("href", "/workrooms/explore");
    expect(screen.getByRole("link", { name: "Go to Your agents" })).toHaveAttribute("href", "/agents");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("shows an activated session's connection only once its directory rows are written", () => {
    render(<ConfirmPairing initial={view({ status: "activated", connected: true })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Runner is connected as Laptop runner");
  });
});
