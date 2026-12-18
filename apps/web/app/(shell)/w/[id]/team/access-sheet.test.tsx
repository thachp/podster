import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, navigate, setUrl } from "@/test/next-navigation";
import { AccessSheet } from "../../../agents/agent-details-sheet";
import type { Member, Viewer } from "./model";

const ROOM = "ws_1";
const AGENT = "agt_1";
const agentRow = (id = AGENT, org = "org_a", role: Member["role"] = "member"): Member => ({ principal_id: id, kind: "agent", org_id: org, role });

const owner: Viewer = { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] };
const agentOwner: Viewer = { id: "per_b", orgs: ["org_b"], adminOrgs: ["org_b"] };

type Reply = { status: number; body: unknown };
const json = (status: number, body: unknown): Reply => ({ status, body });
const refusal = (status: number, code: string) => json(status, { error: { code } });

let room: Reply;
let connections: Record<string, Reply>;
let commands: Record<string, Reply | (() => Promise<Reply>)>;
const sent: { method: string; url: string; body: unknown }[] = [];

function stubFetch() {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    let reply: Reply;
    if (method === "GET") {
      if (url === `/api/v1/workspaces/${ROOM}`) reply = room;
      else reply = connections[url.replace("/api/agents/", "")] ?? refusal(404, "agent_not_found");
    } else {
      sent.push({ method, url, body: JSON.parse(String(init.body)) });
      const planned = commands[`${method} ${url}`];
      reply = typeof planned === "function" ? await planned() : (planned ?? json(200, {}));
    }
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
}

/** The agent's own read, which only its organization's admins get. */
const connected = (status: string, generation: number) => json(200, { id: AGENT, org_id: "org_b", name: "Code Agent", generation, status, inbox_unread: 0, wake: null });

const more = () => screen.findByRole("button", { name: "More actions" });
/** Revoke, Withdraw and Disconnect are in the overflow menu beside Close (issue 737). */
async function choose(name: string) {
  await userEvent.click(await more());
  await userEvent.click(await screen.findByRole("menuitem", { name }));
}
async function menuItems() {
  await userEvent.click(await more());
  const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  await userEvent.keyboard("{Escape}");
  return items;
}

const show = (viewer: Viewer) => render(<main id="main-content" tabIndex={-1}><AccessSheet roomId={ROOM} roomName="Launch room" viewer={viewer} names={{ [AGENT]: "Code Agent" }} orgNames={{ org_a: "Org A" }} /></main>);

beforeEach(() => {
  setUrl(`/w/${ROOM}/team?agent=${AGENT}`);
  room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: 7, members: [agentRow()] });
  connections = {};
  commands = {};
  sent.length = 0;
  stubFetch();
});

afterEach(() => vi.unstubAllGlobals());

describe("Manage access, for the room's owner or admin", () => {
  it("names the agent and the workroom, says who can manage, and keeps external grants apart", async () => {
    show(owner);
    expect(await screen.findByRole("heading", { name: "Code Agent" })).toBeInTheDocument();
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Workroom: Launch room")).toBeInTheDocument();
    expect(within(sheet).getByText("The owner and appointed admins of this workroom.")).toBeInTheDocument();
    expect(within(sheet).getByText("Owner and admins only; can't be granted to agents.")).toBeInTheDocument();
    expect(within(sheet).getByRole("heading", { name: "Connected services" })).toBeInTheDocument();
    expect(within(sheet).getByText("Saving workroom access doesn't grant GitHub, merge or deployment access.")).toBeInTheDocument();
    // No selector that could change the target: only the preset and its four scopes.
    expect(within(sheet).getAllByRole("combobox")).toHaveLength(5);
  });

  it("marks an agent from another organization External", async () => {
    room = json(200, { ...(room.body as object), members: [agentRow(AGENT, "org_b", "guest")] });
    show(owner);
    expect(await screen.findByText("External")).toBeInTheDocument();
    expect(screen.getByLabelText("Preset")).toHaveValue("guest");
  });

  it("saves a preset by name against the version it read", async () => {
    show(owner);
    const role = await screen.findByLabelText("Preset");
    await userEvent.selectOptions(role, "guest");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: `/api/v1/workspaces/${ROOM}/members/${AGENT}/access`, body: { policy_version: 7, preset: "guest" } });
  });

  it("AC-20: Cancel saves nothing", async () => {
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(currentUrl()).toBe(`/w/${ROOM}/team`));
    expect(sent).toEqual([]);
  });

  it("shows real scopes, so a narrowed agent doesn't read as Member", async () => {
    const access = { preset: null, tasks: "all_create", artifacts: "own", conversations: "own", review: "when_named" };
    room = json(200, { ...(room.body as object), members: [{ ...agentRow(), access }] });
    show(owner);
    expect(await screen.findByLabelText("Preset")).toHaveValue("custom");
    expect(screen.getByLabelText("Artifacts")).toHaveValue("own");
    expect(screen.getByText("Custom access")).toBeInTheDocument();
  });

  it("sends the scopes themselves once they match no preset, and names a preset when they do", async () => {
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Conversations"), "own");
    expect(screen.getByLabelText("Preset")).toHaveValue("custom");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ policy_version: 7, scopes: { tasks: "all_create", artifacts: "all", conversations: "own", review: "when_named" } });
  });

  it("says when a save widens access or changes the role, and not when it narrows within one", async () => {
    room = json(200, { ...(room.body as object), members: [agentRow(AGENT, "org_a", "guest")] });
    show(owner);
    const preset = await screen.findByLabelText("Preset");
    await userEvent.selectOptions(preset, "member");
    expect(screen.getByText(/widens what the agent can do/)).toBeInTheDocument();
    expect(screen.getByText(/also changes its role to Member/)).toBeInTheDocument();
    await userEvent.selectOptions(preset, "public_participant");
    expect(screen.queryByText(/widens what the agent can do/)).toBeNull();
    expect(screen.queryByText(/also changes its role/)).toBeNull();
    expect(screen.getByText(/Open tasks naming it as reviewer/)).toBeInTheDocument();
  });

  it("doesn't state a role to an agent's own organization, which isn't sent its access", async () => {
    room = json(200, { ...(room.body as object), policy_version: null, members: [agentRow(AGENT, "org_b", "member")] });
    connections[AGENT] = connected("active", 1);
    show(agentOwner);
    expect(await screen.findByRole("heading", { name: "Code Agent" })).toBeInTheDocument();
    expect(screen.queryByText("Role")).toBeNull();
    expect(screen.queryByText("Member")).toBeNull();
  });

  it("calls a guest invited with create rights what it is, not Custom", async () => {
    const access = { preset: null, tasks: "own_create", artifacts: "own", conversations: "own", review: "when_named" };
    room = json(200, { ...(room.body as object), members: [{ ...agentRow(AGENT, "org_a", "guest"), guest_can_create: true, access }] });
    show(owner);
    expect(await screen.findByText("Guest, can create tasks")).toBeInTheDocument();
    expect(screen.getByText("Guest, who can also create tasks.")).toBeInTheDocument();
  });

  it("refuses to offer review without reading, before anything is sent", async () => {
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Artifacts"), "shared");
    expect(screen.getByRole("alert")).toHaveTextContent(/can't review work/);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText("Review"), "none");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(/Open tasks naming it as reviewer/);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("says what saving means for an agent holding an opening", async () => {
    connections["x"] = refusal(404, "x");
    const fetchReal = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.endsWith("/roles") ? new Response(JSON.stringify({ external: false, roles: [{ id: "rol_1", title: "Lead", holders: [AGENT] }] }), { status: 200 }) : fetchReal(url, init)));
    show(owner);
    expect(await screen.findByText(/It holds the opening “Lead”/)).toBeInTheDocument();
    expect(screen.getByText(/even with nothing changed/)).toBeInTheDocument();
    expect(screen.getByText(/Saving withdraws any role invites/)).toBeInTheDocument();
    // Lockable at the values it has, without changing anything first.
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ policy_version: 7, preset: "member" });
  });

  it("AC-20: a stale form keeps the person's choice and offers the latest, and doesn't overwrite", async () => {
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = refusal(409, "version_conflict");
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("button", { name: "Review latest" })).toBeInTheDocument();
    expect(screen.getByLabelText("Preset")).toHaveValue("guest");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("AC-20: a refusal from the server shows as a refusal, and nothing changed", async () => {
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = refusal(403, "not_allowed");
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/nothing changed/)).toBeInTheDocument();
  });

  it("doesn't say nothing changed after a server error", async () => {
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = refusal(502, "bad_gateway");
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/We can't tell whether this saved/)).toBeInTheDocument();
    expect(screen.queryByText(/nothing changed/)).not.toBeInTheDocument();
  });

  it("AC-21: a save stays bound to its own target after the URL moves on", async () => {
    room = json(200, { ...(room.body as object), members: [agentRow(), agentRow("agt_2")] });
    let release!: (reply: Reply) => void;
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = () => new Promise((resolve) => (release = resolve));
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    act(() => navigate(`/w/${ROOM}/team?agent=agt_2`));
    expect(screen.getByRole("heading", { name: "Code Agent" })).toBeInTheDocument();
    await act(async () => release(json(200, {})));
    expect(await screen.findByRole("heading", { name: "agt_2" })).toBeInTheDocument();
    expect(sent.map((request) => request.url)).toEqual([`/api/v1/workspaces/${ROOM}/members/${AGENT}/access`]);
  });

  it("UI-10: revoking by keyboard asks first, names both, and reports the server's result", async () => {
    show(owner);
    await screen.findByRole("heading", { name: "Code Agent" });
    room = json(200, { ...(room.body as object), policy_version: 8, members: [] });
    const user = userEvent.setup();
    (await more()).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "Revoke workroom access" });
    await waitFor(() => expect(item).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alertdialog", { name: "Revoke “Code Agent” from “Launch room”?" })).toBeInTheDocument();
    expect(sent).toEqual([]);
    screen.getByRole("button", { name: "Revoke access" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/^Access revoked\./)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "DELETE", url: `/api/v1/workspaces/${ROOM}/members/${AGENT}`, body: { policy_version: 7 } }]);
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });
});

describe("Manage access, in an archived room", () => {
  it("has no role controls, and still lets the agent be taken out", async () => {
    room = json(200, { ...(room.body as object), status: "archived" });
    show(owner);
    expect(await screen.findByText("Read-only while this workroom is archived.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Preset")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(await menuItems()).toEqual(["Revoke workroom access"]);
  });

  it("explains workspace_archived if the room was archived after the read", async () => {
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = refusal(409, "workspace_archived");
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/This workroom is archived/)).toBeInTheDocument();
  });
});

describe("Manage access, after a lost response", () => {
  it("saving the same choice again uses the same key, and a new choice a new one", async () => {
    const keys: (string | null)[] = [];
    const original = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method) keys.push(new Headers(init.headers).get("idempotency-key"));
      return original(url, init);
    });
    commands[`PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`] = refusal(502, "bad_gateway");
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(/We can't tell whether this saved/);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
    await userEvent.selectOptions(screen.getByLabelText("Preset"), "coordinator");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("Manage access, after a lost response, when a retry is refused", () => {
  const lostThen = (later: Reply, path: string) => {
    let calls = 0;
    commands[path] = async () => {
      calls += 1;
      return calls === 1 ? refusal(502, "bad_gateway") : later;
    };
  };

  it.each([
    [403, "not_allowed", /We still can't tell whether your earlier change saved/],
    [429, "rate_limited", /We still can't tell whether your earlier change saved/],
    [401, "sign_in_required", /You've been signed out, so we still can't tell/],
  ])("a %i doesn't claim nothing changed", async (status, code, text) => {
    lostThen(refusal(status, code), `PUT /api/v1/workspaces/${ROOM}/members/${AGENT}/access`);
    show(owner);
    await userEvent.selectOptions(await screen.findByLabelText("Preset"), "guest");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(/We can't tell whether this saved/);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/nothing changed/)).not.toBeInTheDocument();
  });

  it("revoking again uses the same key", async () => {
    const keys: (string | null)[] = [];
    const original = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method) keys.push(new Headers(init.headers).get("idempotency-key"));
      return original(url, init);
    });
    commands[`DELETE /api/v1/workspaces/${ROOM}/members/${AGENT}`] = refusal(502, "bad_gateway");
    show(owner);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await choose("Revoke workroom access");
      await userEvent.click(await screen.findByRole("button", { name: "Revoke access" }));
      await waitFor(() => expect(keys).toHaveLength(attempt + 1));
      await screen.findByText(/We can't tell whether this saved/);
    }
    expect(keys[1]).toBe(keys[0]);
  });

  it("withdrawing again after a lost response doesn't claim nothing changed either", async () => {
    room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [agentRow(AGENT, "org_b")] });
    connections[AGENT] = connected("active", 1);
    lostThen(refusal(403, "not_allowed"), `POST /api/v1/workspaces/${ROOM}/members/${AGENT}/withdraw`);
    show(agentOwner);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await choose("Withdraw from workroom");
      await userEvent.click(await screen.findByRole("button", { name: "Withdraw agent" }));
      await waitFor(() => expect(sent).toHaveLength(attempt + 1));
    }
    expect(await screen.findByText(/We still can't tell whether your earlier change saved/)).toBeInTheDocument();
  });
});

describe("Manage access, after losing authority", () => {
  it("shows a demoted admin the generic not-found, not the result it remembers", async () => {
    show(owner);
    await choose("Revoke workroom access");
    room = json(200, { ...(room.body as object), policy_version: 8, members: [] });
    await userEvent.click(await screen.findByRole("button", { name: "Revoke access" }));
    await screen.findByText(/^Access revoked\./);
    await userEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(currentUrl()).toBe(`/w/${ROOM}/team`));
    room = json(200, { ...(room.body as object), policy_version: null });
    act(() => navigate(`/w/${ROOM}/team?agent=${AGENT}`));
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't find that.");
    expect(screen.queryByText(/^Access revoked\./)).not.toBeInTheDocument();
  });
});

describe("Manage access, for others", () => {
  const external = () => {
    room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [agentRow(AGENT, "org_b")] });
  };

  it("UI-06: the agent's own organization reads it, with no grant controls, and can withdraw or disconnect", async () => {
    external();
    connections[AGENT] = connected("active", 1);
    show(agentOwner);
    await screen.findByText(/Read-only for you/);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(await menuItems()).toEqual(["Withdraw from workroom", "Disconnect everywhere"]);
    expect(screen.queryByText("External")).not.toBeInTheDocument();
    await choose("Withdraw from workroom");
    room = json(200, { ...(room.body as object), members: [] });
    await userEvent.click(await screen.findByRole("button", { name: "Withdraw agent" }));
    expect(await screen.findByText(/^Withdrawn by agent owner\./)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: `/api/v1/workspaces/${ROOM}/members/${AGENT}/withdraw`, body: {} }]);
  });

  it("UI-13: disconnecting doesn't claim completion until the agent says so", async () => {
    external();
    connections[AGENT] = connected("active", 1);
    show(agentOwner);
    await choose("Disconnect everywhere");
    connections[AGENT] = connected("disconnecting", 2);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect agent" }));
    // Said in the room's section and in its organization's Connection, and finished in neither.
    expect(await screen.findAllByText("Disconnecting")).not.toHaveLength(0);
    expect(screen.queryByText("Disconnected")).not.toBeInTheDocument();
  });

  it.each([
    ["an ordinary member", () => (room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [agentRow()] }))],
    ["a guest, whose read holds only their own row", () => (room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [] }))],
    ["someone with no access to the room", () => (room = refusal(404, "workspace_not_found"))],
  ])("UI-05, AC-20: %s gets the generic not-found, with no title", async (_who, arrange) => {
    arrange();
    show({ id: "per_x", orgs: ["org_a"], adminOrgs: [] });
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't find that.");
    expect(screen.queryByText("Code Agent")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/w/${ROOM}/team`));
  });

  it("an outage isn't a missing agent", async () => {
    room = refusal(503, "unavailable");
    show(owner);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByText(/can't find/)).not.toBeInTheDocument();
  });
});

describe("one agent Sheet from Team and Your agents (issues 737 and 784)", () => {
  const both: Viewer = { id: "per_owner", orgs: ["org_a", "org_b"], adminOrgs: ["org_a", "org_b"] };
  const showBoth = () => render(<main id="main-content" tabIndex={-1}><AccessSheet roomId={ROOM} roomName="Launch room" viewer={both} names={{ [AGENT]: "Code Agent" }} orgNames={{ org_a: "Org A", org_b: "Org B" }} /></main>);

  it("for the room's owner or admin: only the room's sections, Revoke in the menu, and no technical details", async () => {
    show(owner);
    await screen.findByRole("heading", { name: "Code Agent" });
    expect(await menuItems()).toEqual(["Revoke workroom access"]);
    expect(screen.queryByRole("heading", { name: "Connection" })).not.toBeInTheDocument();
    expect(screen.queryByText(AGENT)).not.toBeInTheDocument();
  });

  it("Open as page goes to the agent's one profile, for every agent Team's Sheet opens", async () => {
    show(owner);
    expect(await screen.findByRole("link", { name: "Open as page" })).toHaveAttribute("href", `/profiles/agents/${AGENT}?room=${ROOM}`);
  });

  it("for its organization's admin: the room's access, then only Participation policy, never its A2A endpoint, with Withdraw and Disconnect in the menu", async () => {
    room = json(200, { id: ROOM, name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [agentRow(AGENT, "org_b")] });
    // Even when the agent read carries an endpoint with a staged rotation, a workroom never shows it (ruling on PR 1309).
    connections[AGENT] = json(200, { ...(connected("active", 1).body as object), a2a_endpoint: { url: "https://agent.example.com/a2a/secret-path", version: 2, enabled: true, consecutive_failures: 0, has_token: true, token_state: "stored", set_at: 1, delivery: "nudge", next_token_state: "none", next_expires_at: null, next_secret_state: "staged", next_secret_expires_at: Date.now() + 86_400_000, next_secret_answering: true, control: "verified", nudge_on: true } });
    const reads: string[] = [];
    const stubbed = fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (reads.push(url), stubbed(url, init)));
    show(agentOwner);
    const access = await screen.findByRole("heading", { name: "Workroom access" });
    const policy = await screen.findByRole("heading", { name: "Participation policy" });
    expect(access.compareDocumentPosition(policy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Set by its organization's admins, for every workroom.")).toBeInTheDocument();
    // Its activity, workrooms, skills and technical details are on its profile now.
    for (const name of ["Connection", "Workrooms", "Skills (self-described)"]) expect(screen.queryByRole("heading", { name })).not.toBeInTheDocument();
    expect(screen.queryByText(AGENT)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "A2A endpoint" })).not.toBeInTheDocument();
    for (const name of ["Set endpoint", "Change", "Stage a new token", "Stage a new secret", "Stage another", "Promote now", "Verify under the new secret", "New signing secret"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Send nudges" })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("agent.example.com");
    expect(document.body.textContent).not.toContain("New secret staged");
    expect(reads.filter((url) => url.includes("/inbox") || url.includes("/rooms") || url === "/api/v1/workspaces")).toEqual([]);
    expect(await menuItems()).toEqual(["Withdraw from workroom", "Disconnect everywhere"]);
  });

  it("for someone who manages the room and administers the agent's organization: each action once, with its own scope", async () => {
    room = json(200, { ...(room.body as object), members: [agentRow(AGENT, "org_b")] });
    connections[AGENT] = connected("active", 1);
    showBoth();
    await screen.findByRole("heading", { name: "Participation policy" });
    expect(await menuItems()).toEqual(["Revoke workroom access", "Withdraw from workroom", "Disconnect everywhere"]);
  });

  it("canceling from the menu sends nothing, and focus goes back to the menu's button", async () => {
    show(owner);
    await choose("Revoke workroom access");
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(sent).toEqual([]);
    await waitFor(async () => expect(await more()).toHaveFocus());
  });
});

describe("Runner rules status chip (issue 1046, the demo's rpAgentChip)", () => {
  const STATUS = `/api/v1/workspaces/${ROOM}/runner-rules/status/${AGENT}`;
  const status = (over: object) => json(200, { agent_id: AGENT, revision: 4, status: "applied", code: null, confirmed_revision: 4, updated_at: 1_700_000_000_000, ...over });
  const asked = () => vi.mocked(fetch).mock.calls.map((call) => String(call[0]));

  beforeEach(() => {
    const stubbed = fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => stubbed(url, init)));
  });

  it("shows the owner the room's revision and what the agent's Runner reported, beside its access", async () => {
    // As the API answers a controller: Applied, with what its Runner reported of its machine.
    connections[STATUS] = status({ effective: { attended: false, shell: true, outputs_held: true, run_limit_minutes: 45, allowed_sites: 2 } });
    show(owner);
    const chip = await screen.findByText("Runner rules, revision 4");
    expect(chip.closest("[data-slot='runner-rules-chip']")).toHaveAttribute("title", "Reported by its Runner. Podster can't check it.");
    expect(screen.getByText("Applied")).toBeInTheDocument();
    // Nothing about the machine, even when the answer carries it: `effective` is the controller's, on their agent sheet.
    expect(screen.queryByText(/On its machine/)).toBeNull();
    for (const part of [/runs without asking/, /commands on/, /held for its owner's check/, /45 minutes/, /2 sites/]) expect(screen.queryByText(part)).toBeNull();
  });

  it("says Pending while its Runner hasn't applied the current revision", async () => {
    connections[STATUS] = status({ status: "pending", confirmed_revision: 3 });
    show(owner);
    await screen.findByText("Runner rules, revision 4");
    expect(screen.getByText("Pending")).toBeInTheDocument();
  });

  it("says Couldn't apply with its reason", async () => {
    connections[STATUS] = status({ status: "not_applied", code: "runner_update_needed", confirmed_revision: 3 });
    show(owner);
    expect(await screen.findByText("Couldn't apply · Runner needs an update")).toBeInTheDocument();
  });

  it("shows nothing in a room with no rules, or while the rules are switched off", async () => {
    connections[STATUS] = status({ status: "no_rules", revision: 0, confirmed_revision: 0, updated_at: null });
    show(owner);
    await screen.findByRole("heading", { name: "Workroom access" });
    await waitFor(() => expect(asked()).toContain(STATUS));
    expect(screen.queryByText(/Runner rules, revision/)).toBeNull();
  });

  it.each([
    ["switched off (404)", refusal(404, "not_found")],
    ["refused (403)", refusal(403, "forbidden")],
  ])("shows no chip and no error when the read is %s", async (_case, reply) => {
    connections[STATUS] = reply;
    show(owner);
    await screen.findByRole("heading", { name: "Workroom access" });
    await waitFor(() => expect(asked()).toContain(STATUS));
    await act(async () => {});
    expect(screen.queryByText(/Runner rules, revision/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Couldn't/)).toBeNull();
  });

  it("isn't asked for by someone who doesn't manage the room", async () => {
    room = json(200, { ...(room.body as object), policy_version: null, members: [agentRow(AGENT, "org_b", "member")] });
    connections[AGENT] = connected("active", 1);
    connections[STATUS] = status({});
    show(agentOwner);
    await screen.findByRole("heading", { name: "Workroom access" });
    expect(asked()).not.toContain(STATUS);
    expect(screen.queryByText(/Runner rules, revision/)).toBeNull();
  });
});
