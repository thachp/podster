import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { RepositorySection, type Relink } from "./repository-section";
import type { RepoRequest, RoomRepository } from "./repository-model";
import type { UpstreamRepository } from "../../../workrooms/new/upstream-model";

const repo = (over: Partial<UpstreamRepository> & Pick<UpstreamRepository, "id" | "full_name">): UpstreamRepository => ({ visibility: "public", default_branch: "main", size_kb: 2048, archived: false, fork: false, pickable: true, refusal: null, ...over });
const connected: Relink = { offer: { kind: "connected", installations: [{ id: 7, account_name: "bakery-on-elm" }], truncated: false }, outcome: null };
const EMPTY: RoomRepository = { request: null, repository: null, delegated: true, may_request: true };
const failed: RepoRequest = { id: "rr_1", state: "failed", name: "menu-site", visibility: "public", reason: "upstream_empty", requested_by: "per_owner", requested_at: 1, updated_at: 1, attempts_left: 4, source: "upstream" };

type Sent = { method: string; url: string; body: unknown; key: string | null };
const sent: Sent[] = [];
let linkAnswer: () => Response;
let installAnswer: () => Response;

beforeEach(() => {
  setUrl("/w/ws_1/settings?section=code&repository=link-refused");
  sent.length = 0;
  linkAnswer = () => new Response(JSON.stringify({ request: null, repository: null }), { status: 200 });
  installAnswer = () => new Response(JSON.stringify({ url: "https://github.com/apps/podster-upstream/installations/new?state=s" }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url.startsWith("/api/github/upstream/repositories")) return new Response(JSON.stringify({ installation_id: 7, repositories: [repo({ id: 11, full_name: "bakery-on-elm/menu-site" })], truncated: false }), { status: 200 });
    sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, key: new Headers(init.headers).get("idempotency-key") });
    if (url === "/api/github/upstream/install") return installAnswer();
    if (url.endsWith("/repository/link")) return linkAnswer();
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const show = (state: RoomRepository = EMPTY, { relink = connected as Relink | null, runsRepository = true, archived = false } = {}) => render(<RepositorySection roomId="ws_1" state={state} runsRepository={runsRepository} archived={archived} relink={relink} />);

async function pickAndLink() {
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await userEvent.click(await screen.findByRole("button", { name: /bakery-on-elm\/menu-site/ }));
  await userEvent.click(screen.getByRole("button", { name: "Link this repository" }));
}

describe("after a refused link, the room's repository panel", () => {
  it("offers Try again and Use a new repository instead, and nothing else until one is chosen", () => {
    show();
    expect(screen.getByRole("note")).toHaveTextContent("Your repository wasn't linked, so this workroom has no repository yet.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use a new repository instead" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Repository name")).toBeNull();
  });

  it("goes to the new-repository request on Use a new repository instead", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Use a new repository instead" }));
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create a repository" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("reopens the picker on Try again, and links this room by GitHub's IDs with a key of its own", async () => {
    show();
    await pickAndLink();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/workspaces/ws_1/repository/link", body: { upstream_repo_id: 11, installation_id: 7 } });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText(/Asked to link your repository/)).toBeInTheDocument();
  });

  it("says a refusal in the link's words, and a second try is a fresh request with a fresh key", async () => {
    linkAnswer = () => new Response(JSON.stringify({ error: { code: "installation_not_yours" } }), { status: 403 });
    show();
    await pickAndLink();
    expect(await screen.findByText("That installation isn't one your GitHub account can use. Nothing was linked.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Link this repository" }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("repeats the same request under the same key after an unknown outcome", async () => {
    linkAnswer = () => new Response(JSON.stringify({ error: { code: "error" } }), { status: 502 });
    show();
    await pickAndLink();
    expect(await screen.findByText(/We can't tell whether this saved/)).toBeInTheDocument();
    linkAnswer = () => new Response("{}", { status: 200 });
    await userEvent.click(screen.getByRole("button", { name: "Link this repository" }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });

  it("sends nothing twice on a double click", async () => {
    let answer: (response: Response) => void = () => undefined;
    linkAnswer = () => new Promise<Response>((done) => (answer = done)) as unknown as Response;
    show();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await userEvent.click(await screen.findByRole("button", { name: /bakery-on-elm\/menu-site/ }));
    const button = screen.getByRole("button", { name: "Link this repository" });
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("button", { name: "Linking…" }));
    answer(new Response("{}", { status: 200 }));
    await screen.findByText(/Asked to link your repository/);
    expect(sent).toHaveLength(1);
  });

  it("keeps this room for GitHub's return when the person has to install on GitHub", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...location, assign });
    show(EMPTY, { relink: { offer: { kind: "connect" }, outcome: null } });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await userEvent.click(screen.getByRole("button", { name: "Install on GitHub" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalled());
    expect(JSON.parse(window.sessionStorage.getItem("podster-upstream-return") ?? "{}")).toMatchObject({ room: "ws_1" });
  });

  it("opens straight in the picker, with GitHub's outcome, when the person comes back here", async () => {
    show(EMPTY, { relink: { ...connected, outcome: "connected" } });
    expect(screen.getByText("Podster can read your repositories now. Pick one.")).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "Repositories" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each([
    ["someone who doesn't run the repository", EMPTY, { runsRepository: false }],
    ["someone the deployment doesn't let ask", { ...EMPTY, may_request: false }, {}],
    ["an organization an operator took repositories from", { ...EMPTY, delegated: false }, {}],
    ["an archived workroom", EMPTY, { archived: true }],
    ["a room whose request is pending", { ...EMPTY, request: { ...failed, state: "pending", reason: null } }, {}],
    ["a room whose installations read doesn't answer", EMPTY, { relink: null }],
  ] as const)("isn't offered to %s", (_who, state, options) => {
    const view = show(state, options);
    expect(within(view.container).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(view.container).queryByRole("button", { name: "Use a new repository instead" })).toBeNull();
  });
});

// EXISTING-REPO.md section 3 after a link failed (the architect's ruling of 2026-12-01): the room accepts a new link or a new
// managed request in place of a failed upstream request, so the panel offers both beside Retry setup.
describe("after a failed link, the room's repository panel", () => {
  const FAILED: RoomRepository = { ...EMPTY, request: failed };

  it("offers Try again and Use a new repository instead, and keeps Retry setup", () => {
    show(FAILED);
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use a new repository instead" })).toBeInTheDocument();
    expect(screen.getByText(/Either replaces this failed request and counts toward today's limit/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Repository name")).toBeNull();
  });

  it("links another repository from the picker on Try again", async () => {
    show(FAILED);
    await pickAndLink();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/workspaces/ws_1/repository/link", body: { upstream_repo_id: 11, installation_id: 7 } });
    expect(await screen.findByText(/Asked to link your repository/)).toBeInTheDocument();
  });

  it("asks for a new repository on Use a new repository instead", async () => {
    show(FAILED);
    await userEvent.click(screen.getByRole("button", { name: "Use a new repository instead" }));
    await userEvent.type(screen.getByLabelText("Repository name"), "menu-site-2");
    await userEvent.click(screen.getByRole("button", { name: "Create a repository" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create public repository" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/repository", body: { name: "menu-site-2", visibility: "public" } });
  });

  it("still offers a new repository when the installations read doesn't answer, without Try again", () => {
    show(FAILED, { relink: null });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Use a new repository instead" })).toBeInTheDocument();
  });

  it.each([
    ["an uncertain link", { ...FAILED, request: { ...failed, state: "uncertain", reason: "creation_outcome_unknown" } }, {}],
    ["a failed new repository", { ...FAILED, request: { ...failed, source: "managed", reason: "name_taken" } }, {}],
    ["someone who doesn't run the repository", FAILED, { runsRepository: false }],
    ["someone the deployment doesn't let ask", { ...FAILED, may_request: false }, {}],
    ["an organization an operator took repositories from", { ...FAILED, delegated: false }, {}],
    ["an archived workroom", FAILED, { archived: true }],
  ] as const)("isn't offered for %s", (_what, state, options) => {
    const view = show(state as RoomRepository, options);
    expect(within(view.container).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(view.container).queryByRole("button", { name: "Use a new repository instead" })).toBeNull();
  });
});
