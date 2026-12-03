import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls } from "@/test/next-navigation";
import type { PairingView } from "@/app/(focused)/pairing/model";
import { LOOK_EVERY_MS, RunnerPairing } from "./runner-pairing";

const CODE = "c0dE_c0dE_c0dE_c0dE_c0dE_c0dE_c0dE_c0dE_c0d";
const GATEWAY = "https://gateway.example.test";
const THUMB = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const COMMAND = `npx --ignore-scripts podster@test pair --gateway ${GATEWAY} --agent agt_1`;

const session = (over: Partial<PairingView> = {}): PairingView => ({ agent_id: "agt_1", org_id: "org_a", name: "Mac", status: "pending", key_thumbprint: null, expires_at: Date.now() + 600_000, ...over });

/** Answers by path: each test sets what the gateway says now. */
let reads: () => PairingView;
let starts: string[];
let calls: { path: string; method: string; body: unknown }[];
let refuse: Record<string, { status: number; code: string }>;

beforeEach(() => {
  reads = () => session();
  starts = [];
  calls = [];
  refuse = {};
  let made = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, method: init?.method ?? "GET", body });
      if (refuse[path]) return Response.json({ error: { code: refuse[path].code } }, { status: refuse[path].status });
      if (path === "/api/pairing") {
        made += 1;
        const id = `agt_${made}`;
        starts.push(id);
        const view = session({ agent_id: id, name: body?.name ?? "" });
        reads = () => view;
        return Response.json({ ...view, code: made === 1 ? CODE : `${CODE}-${made}` });
      }
      if (path.endsWith("/activate")) return Response.json(session({ status: "activated", key_thumbprint: THUMB, connected: true }));
      if (path.endsWith("/cancel")) return Response.json(session({ status: "canceled" }));
      return Response.json(reads());
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const list = () => screen.getByRole("list", { name: "Add an agent with Runner" });
const current = () => list().querySelector('[aria-current="step"]');

async function begin(user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })) {
  await user.type(screen.getByLabelText("Name it"), "Mac");
  await user.click(screen.getByRole("button", { name: "Start pairing" }));
  await screen.findByText(CODE);
  return user;
}

/** One look by the Sheet, as its timer makes it. */
const look = () => act(async () => void (await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS)));

describe("RunnerPairing", () => {
  it("lists Claude, Codex and Grok Build, offers Claude, and says plainly that the other two aren't available yet", () => {
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    const group = screen.getByRole("group", { name: "Agent" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.closest("label")?.querySelector(".font-medium")?.textContent)).toEqual(["Claude", "Codex", "Grok Build"]);
    const claude = screen.getByRole("radio", { name: /^Claude/ });
    expect(claude).toBeChecked();
    expect(claude).toBeEnabled();
    const codex = screen.getByRole("radio", { name: /^Codex/ });
    const grok = screen.getByRole("radio", { name: /^Grok Build/ });
    expect(codex).toBeDisabled();
    expect(grok).toBeDisabled();
    expect(codex).toHaveAccessibleDescription("Not available yet. Podster Runner can't run Codex agents.");
    expect(grok).toHaveAccessibleDescription("Not available yet. Podster Runner can't run Grok Build agents.");
    // Nothing on the picker claims Codex or Grok Build works.
    expect(screen.queryByText(/Recommended|Works with|Opt-in|Agent SDK/)).toBeNull();
    expect(within(list()).getAllByRole("listitem")).toHaveLength(4);
    expect(current()).toHaveTextContent(/Choose the agent, Current step/);
  });

  it("can't choose Codex or Grok Build, even when asked to offer them", async () => {
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await userEvent.click(screen.getByRole("radio", { name: /^Codex/ }));
    await userEvent.click(screen.getByRole("radio", { name: /^Grok Build/ }));
    expect(screen.getByRole("radio", { name: /^Claude/ })).toBeChecked();
  });

  it("can't start pairing for Codex or Grok Build even when the caller names them: readiness is Runner's verified adapter, not a setting", async () => {
    const user = userEvent.setup();
    render(<RunnerPairing gateway={GATEWAY} providers={["codex", "grok"]} />);
    for (const name of [/^Codex/, /^Grok Build/]) {
      const radio = screen.getByRole("radio", { name });
      expect(radio).toBeDisabled();
      expect(radio).not.toBeChecked();
    }
    expect(screen.getByRole("radio", { name: /^Codex/ })).toHaveAccessibleDescription("Not available yet. Podster Runner can't run Codex agents.");
    expect(screen.getByRole("radio", { name: /^Grok Build/ })).toHaveAccessibleDescription("Not available yet. Podster Runner can't run Grok Build agents.");
    expect(screen.getByText("Runner pairing isn't offered on this deployment.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start pairing" })).toBeDisabled();
    // Submitting the form another way (Enter in the name field) still starts nothing.
    await user.type(screen.getByLabelText("Name it"), "Mac{Enter}");
    expect(calls).toEqual([]);
    expect(current()).toHaveTextContent(/Choose the agent, Current step/);
  });

  it("choosing Claude, the ready provider, reaches the existing pairing steps with its name", async () => {
    const user = userEvent.setup();
    render(<RunnerPairing gateway={GATEWAY} providers={["codex", "claude", "grok"]} />);
    // Only Claude is offered, whatever else is named, and it carries no "not available" note.
    expect(screen.getByRole("radio", { name: /^Codex/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Grok Build/ })).toBeDisabled();
    const claude = screen.getByRole("radio", { name: /^Claude/ });
    await user.click(claude);
    expect(claude).toBeChecked();
    expect(claude).not.toHaveAccessibleDescription();
    await begin(user);
    expect(calls[0]).toEqual({ path: "/api/pairing", method: "POST", body: { name: "Mac" } });
    expect(within(list()).getAllByRole("listitem")[0]).toHaveTextContent("Claude · Mac");
    expect(current()).toHaveTextContent(/Start Podster Runner, Current step/);
    expect(screen.getByLabelText("Command for Runner")).toHaveTextContent(new RegExp(`^${COMMAND}$`));
  });

  it("offers no pairing when the deployment names no provider, and says why Claude can't be chosen", async () => {
    render(<RunnerPairing gateway={GATEWAY} providers={[]} />);
    expect(screen.getByText("Runner pairing isn't offered on this deployment.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Claude/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Claude/ })).toHaveAccessibleDescription("Not offered on this deployment.");
    expect(screen.getByRole("button", { name: "Start pairing" })).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("starts with the name alone, then shows the exact command and the one-time code, with the code kept out of the command", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin();
    // The provider isn't sent: pairing takes a name and nothing else.
    expect(calls[0]).toEqual({ path: "/api/pairing", method: "POST", body: { name: "Mac" } });
    expect(screen.getByLabelText("Command for Runner")).toHaveTextContent(new RegExp(`^${COMMAND}$`));
    expect(screen.getByLabelText("Command for Runner").textContent).not.toContain(CODE);
    expect(screen.getByLabelText("One-time code")).toHaveTextContent(CODE);
    expect(screen.queryByRole("button", { name: /Copy One-time code/i })).toBeNull();
    expect(screen.getByText(/It works once, until/)).toBeInTheDocument();
    expect(screen.getByText("Waiting for Runner to send its key…")).toBeInTheDocument();
    expect(current()).toHaveTextContent(/Start Podster Runner, Current step/);
    expect(within(list()).getAllByRole("listitem")[0]).toHaveTextContent("Claude · Mac");
    expect(screen.getByRole("link", { name: "Open this pairing on its own page" })).toHaveAttribute("href", "/pairing/agt_1");
  });

  it("copies the command exactly", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    await user.click(screen.getByRole("button", { name: "Copy Command for Runner" }));
    expect(writeText.mock.calls).toEqual([[COMMAND]]);
  });

  it("keeps the code out of the address and the browser's storage", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(userEvent.setup());
    expect(window.location.href).not.toContain(CODE);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(CODE);
  });

  it("follows the server from pending to the fingerprint, and confirms the thumbprint it was shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    reads = () => session({ status: "redeemed", key_thumbprint: THUMB, runner_ready: false });
    await look();
    expect(current()).toHaveTextContent(/Connect it, Current step/);
    expect(screen.getByLabelText("Check the fingerprint matches your terminal")).toHaveTextContent("abcd efgh ijkl");
    expect(screen.getByRole("button", { name: "It matches" })).toBeDisabled();
    reads = () => session({ status: "redeemed", key_thumbprint: THUMB, runner_ready: true });
    await look();
    await user.click(screen.getByRole("button", { name: "It matches" }));
    expect(calls.find((call) => call.path === "/api/pairing/agt_1/activate")?.body).toEqual({ key_thumbprint: THUMB });
    await screen.findByText(/is paired\. It has no workroom access yet\./);
    expect(current()).toHaveTextContent(/Add your model key, Current step/);
    expect(screen.getByText(/is paired\. It has no workroom access yet\./)).toBeInTheDocument();
    expect(screen.getByText(/put your Anthropic API key in a file only you can read/)).toBeInTheDocument();
    expect(screen.getByLabelText("Command to start Runner")).toHaveTextContent("npx --ignore-scripts podster@test run --provider-key-file ~/podster-model.key");
    expect(routerCalls.refresh).toBeGreaterThan(0);
  });

  it("a fingerprint that doesn't match cancels, and says nothing was made", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    reads = () => session({ status: "redeemed", key_thumbprint: THUMB, runner_ready: true });
    await look();
    await user.click(screen.getByRole("button", { name: "It doesn't match" }));
    expect(await screen.findByText(/This pairing was canceled\. Nothing was connected and no agent was made/)).toBeInTheDocument();
    expect(calls.some((call) => call.path === "/api/pairing/agt_1/cancel")).toBe(true);
  });

  it("recovers from an expired code with a new pairing under the same name, never a second agent", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    reads = () => session({ status: "expired" });
    await look();
    expect(screen.getByText(/This code expired before it was confirmed\. Nothing was connected and no agent was made/)).toBeInTheDocument();
    expect(screen.queryByText(CODE)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Get a new code" }));
    expect(await screen.findByText(`${CODE}-2`)).toBeInTheDocument();
    expect(starts).toEqual(["agt_1", "agt_2"]);
    expect(calls.filter((call) => call.path === "/api/pairing").map((call) => call.body)).toEqual([{ name: "Mac" }, { name: "Mac" }]);
    expect(screen.getByLabelText("Command for Runner")).toHaveTextContent(/--agent agt_2$/);
    // The expired one can't be confirmed: nothing was ever activated.
    expect(calls.some((call) => call.path.endsWith("/activate"))).toBe(false);
  });

  it("says a locked pairing failed, and offers a new code", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin();
    reads = () => session({ status: "locked" });
    await look();
    expect(screen.getByText(/locked after too many wrong codes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get a new code" })).toBeInTheDocument();
  });

  it("a confirmation that finds the code expired shows the server's answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    reads = () => session({ status: "redeemed", key_thumbprint: THUMB, runner_ready: true });
    await look();
    refuse["/api/pairing/agt_1/activate"] = { status: 409, code: "invalid_transition" };
    reads = () => session({ status: "expired", key_thumbprint: THUMB });
    await user.click(screen.getByRole("button", { name: "It matches" }));
    expect(await screen.findByText(/This code expired/)).toBeInTheDocument();
  });

  it("says when Runner's agent is already linked elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await begin(user);
    reads = () => session({ status: "redeemed", key_thumbprint: THUMB, runner_ready: true });
    await look();
    refuse["/api/pairing/agt_1/activate"] = { status: 409, code: "already_linked" };
    await user.click(screen.getByRole("button", { name: "It matches" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already connected to another agent");
  });

  it("shows a refused start in fixed words, including the hourly limit", async () => {
    refuse["/api/pairing"] = { status: 409, code: "limit_exceeded" };
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Start pairing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("started 5 pairings in the last hour");
  });

  it("looks only while it's waiting on Runner", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RunnerPairing gateway={GATEWAY} providers={["claude"]} />);
    await look();
    expect(calls).toEqual([]);
    await begin();
    reads = () => session({ status: "expired" });
    await look();
    const count = calls.length;
    await look();
    await look();
    expect(calls.length).toBe(count);
  });
});
