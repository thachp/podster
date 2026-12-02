import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { CreateWorkroomForm } from "./create-form";
import { UpstreamReturn } from "./upstream-return";
import type { UpstreamOffer, UpstreamRepository } from "./upstream-model";

const repo = (over: Partial<UpstreamRepository> & Pick<UpstreamRepository, "id" | "full_name">): UpstreamRepository => ({
  visibility: "public",
  default_branch: "main",
  size_kb: 2048,
  archived: false,
  fork: false,
  pickable: true,
  refusal: null,
  ...over,
});

const LIST = [
  repo({ id: 11, full_name: "bakery-on-elm/menu-site" }),
  repo({ id: 12, full_name: "bakery-on-elm/storefront", visibility: "private", pickable: false, refusal: "private_upstream_not_supported" }),
  repo({ id: 13, full_name: "bakery-on-elm/photos", size_kb: 2 * 1024 * 1024, pickable: false, refusal: "repository_too_large" }),
  repo({ id: 14, full_name: "bakery-on-elm/old-site", archived: true, pickable: false, refusal: "upstream_archived" }),
  repo({ id: 15, full_name: "elena-lopez/recipes-fork", fork: true, pickable: false, refusal: "upstream_is_fork" }),
];

const connected: UpstreamOffer = { kind: "connected", installations: [{ id: 7, account_name: "bakery-on-elm" }], truncated: false };

type Sent = { method: string; url: string; body: unknown; key: string | null };
const sent: Sent[] = [];
let linkAnswer: () => Response;
let reposAnswer: () => Response;
let installAnswer: () => Response;

beforeEach(() => {
  sent.length = 0;
  linkAnswer = () => new Response(JSON.stringify({ request: null, repository: null, may_request: true, upstream_pull_requests: [] }), { status: 200 });
  reposAnswer = () => new Response(JSON.stringify({ installation_id: 7, repositories: LIST, truncated: false }), { status: 200 });
  installAnswer = () => new Response(JSON.stringify({ url: "https://github.com/apps/podster-upstream/installations/new?state=s" }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url.startsWith("/api/github/upstream/repositories")) return reposAnswer();
    if (method === "GET") return new Response(JSON.stringify({ policy_version: 1 }), { status: 200 });
    sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, key: new Headers(init.headers).get("idempotency-key") });
    if (url === "/api/github/upstream/install") return installAnswer();
    if (url.endsWith("/repository/link")) return linkAnswer();
    if (url.endsWith("/roles")) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const code = () => screen.getByRole("region", { name: "Code" });
const useMine = () => userEvent.click(screen.getByRole("radio", { name: /Use my GitHub repository/ }));

async function clearRoles() {
  for (let left = screen.queryAllByRole("button", { name: /^Remove / }); left.length > 0; left = screen.queryAllByRole("button", { name: /^Remove / })) await userEvent.click(left[0]!);
  await new Promise((done) => requestAnimationFrame(() => done(null)));
}

describe("the source choice", () => {
  it("isn't shown at all while the installations read doesn't answer", () => {
    render(<CreateWorkroomForm repo="available" />);
    expect(screen.queryByRole("radio", { name: /Use my GitHub repository/ })).toBeNull();
    expect(screen.getByRole("radio", { name: /New repository/ })).toBeInTheDocument();
  });

  it("offers New repository and Use my GitHub repository as the demo does, with the demo's line", () => {
    render(<CreateWorkroomForm repo="available" upstream={{ kind: "connect" }} />);
    const mine = screen.getByRole("radio", { name: /Use my GitHub repository/ });
    expect(mine).toBeEnabled();
    expect(mine.closest("label")).toHaveTextContent("Agents work in a copy. You get pull requests.");
    expect(screen.getByRole("radio", { name: /New repository/ })).toBeInTheDocument();
  });

  it("is unavailable, with the new repository's reason, where the organization can't ask for a repository", () => {
    render(<CreateWorkroomForm repo="taken-back" upstream={{ kind: "connect" }} />);
    const mine = screen.getByRole("radio", { name: /Use my GitHub repository/ });
    expect(mine).toBeDisabled();
    expect(mine.closest("label")).toHaveTextContent("taken managed repositories away");
  });

  it("asks to install on GitHub first, says what it asks for, public only and the size limit, and goes to GitHub's page only", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...location, assign });
    render(<CreateWorkroomForm repo="available" upstream={{ kind: "connect" }} />);
    await userEvent.type(screen.getByLabelText("Name"), "Bakery preorders");
    await useMine();
    expect(code()).toHaveTextContent("Read code · Open pull requests");
    expect(code()).toHaveTextContent("Public repositories only, for now.");
    expect(code()).toHaveTextContent("Up to 1 GB");
    await userEvent.click(within(code()).getByRole("button", { name: "Install on GitHub" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("https://github.com/apps/podster-upstream/installations/new?state=s"));
    expect(sent.map((s) => s.url)).toEqual(["/api/github/upstream/install"]);
    // What was typed comes back with the person, in this tab only.
    expect(JSON.parse(window.sessionStorage.getItem("podster-create-draft") ?? "{}")).toMatchObject({ name: "Bakery preorders" });
  });

  it("never follows an install answer that isn't GitHub's", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...location, assign });
    installAnswer = () => new Response(JSON.stringify({ url: "https://evil.example/apps/x" }), { status: 200 });
    render(<CreateWorkroomForm repo="available" upstream={{ kind: "connect" }} />);
    await useMine();
    await userEvent.click(within(code()).getByRole("button", { name: "Install on GitHub" }));
    expect(await within(code()).findByRole("alert")).toHaveTextContent("couldn't read your GitHub repositories");
    expect(assign).not.toHaveBeenCalled();
  });

  it("can't create until a repository is picked", async () => {
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await useMine();
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    expect(screen.getByText(/Pick one of your repositories/)).toBeInTheDocument();
  });
});

describe("coming back from GitHub", () => {
  it.each([
    ["connected", "Podster can read your repositories now. Pick one."],
    ["cancelled", "Nothing was connected."],
    ["requested", "Your GitHub organization's owner has to approve Podster. Come back once they have."],
    ["refused", "That installation isn't one your GitHub account can use."],
  ] as const)("says %s in the section's words, and opens the picker", async (outcome, words) => {
    render(<CreateWorkroomForm repo="available" upstream={outcome === "connected" ? connected : { kind: "connect" }} outcome={outcome} />);
    expect(screen.getByRole("radio", { name: /Use my GitHub repository/ })).toBeChecked();
    expect(code()).toHaveTextContent(words);
    if (outcome === "cancelled" || outcome === "refused") expect(within(code()).getByRole("button", { name: "Install on GitHub again" })).toBeInTheDocument();
    if (outcome === "connected") expect(await within(code()).findByRole("list", { name: "Repositories" })).toBeInTheDocument();
  });

  it("brings back what was typed before leaving, once", async () => {
    window.sessionStorage.setItem("podster-create-draft", JSON.stringify({ name: "Bakery preorders", goal: "Cakes", context: "", visibility: "private" }));
    render(<CreateWorkroomForm repo="available" upstream={connected} outcome="connected" />);
    await vi.waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Bakery preorders"));
    expect(window.sessionStorage.getItem("podster-create-draft")).toBeNull();
  });

  it("drops a draft left from a trip that never came back, when someone arrives without an outcome word", async () => {
    window.sessionStorage.setItem("podster-create-draft", JSON.stringify({ name: "Bakery preorders", goal: "Cakes", context: "", visibility: "public" }));
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await vi.waitFor(() => expect(window.sessionStorage.getItem("podster-create-draft")).toBeNull());
    expect(screen.getByLabelText("Name")).toHaveValue("");
  });

  it("sends the person back to the workroom whose panel sent them to GitHub, with GitHub's word", async () => {
    setUrl("/workrooms/new?github=connected");
    window.sessionStorage.setItem("podster-upstream-return", JSON.stringify({ room: "ws_9", at: Date.now() }));
    render(<UpstreamReturn outcome="connected" />);
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_9/settings?section=code&github=connected"));
    expect(window.sessionStorage.getItem("podster-upstream-return")).toBeNull();
  });

  it("stays on Start a workroom when nothing was kept, or the person left from here", () => {
    setUrl("/workrooms/new?github=connected");
    // render runs the effect inside act, so a replace would already have happened.
    render(<UpstreamReturn outcome="connected" />);
    expect(currentUrl()).toBe("/workrooms/new?github=connected");
  });

  it("forgets a workroom's kept return when the person leaves for GitHub from here instead", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...location, assign });
    window.sessionStorage.setItem("podster-upstream-return", JSON.stringify({ room: "ws_9", at: Date.now() }));
    render(<CreateWorkroomForm repo="available" upstream={{ kind: "connect" }} />);
    await useMine();
    await userEvent.click(within(code()).getByRole("button", { name: "Install on GitHub" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalled());
    expect(window.sessionStorage.getItem("podster-upstream-return")).toBeNull();
  });
});

describe("the picker", () => {
  it("lists what the person's token reads, and says why each one that can't be picked can't", async () => {
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await useMine();
    const list = await within(code()).findByRole("list", { name: "Repositories" });
    expect(code()).toHaveTextContent("Podster can read bakery-on-elm");
    expect(within(list).getByRole("button", { name: /bakery-on-elm\/menu-site/ })).toBeInTheDocument();
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(list).toHaveTextContent("bakery-on-elm/storefront");
    expect(list).toHaveTextContent("Private repositories need a plan Podster doesn't have yet.");
    expect(list).toHaveTextContent("Over the 1 GB size limit.");
    expect(list).toHaveTextContent("Archived on GitHub, so it can't be used.");
    expect(list).toHaveTextContent("A fork already. Use the repository it was forked from.");
  });

  it("filters by search, and says when nothing matches with a way to add it on GitHub", async () => {
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await useMine();
    await within(code()).findByRole("list", { name: "Repositories" });
    await userEvent.type(screen.getByRole("textbox", { name: "Search repositories" }), "nothing-like-it");
    expect(code()).toHaveTextContent("No repository matches. Is it one the app can read?");
    expect(within(code()).getByRole("button", { name: "Add it on GitHub" })).toBeInTheDocument();
  });

  it("drops a listed repository that isn't the contract's shape rather than break the list", async () => {
    reposAnswer = () => new Response(JSON.stringify({ installation_id: 7, repositories: [{ ...LIST[0], id: 20, full_name: 5 }, { ...LIST[0], id: 21, full_name: null }, LIST[0]], truncated: false }), { status: 200 });
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await useMine();
    const list = await within(code()).findByRole("list", { name: "Repositories" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.type(screen.getByRole("textbox", { name: "Search repositories" }), "menu");
    expect(within(list).getByRole("button", { name: /bakery-on-elm\/menu-site/ })).toBeInTheDocument();
  });

  it("says an installation the person's token doesn't list isn't theirs", async () => {
    reposAnswer = () => new Response(JSON.stringify({ error: { code: "installation_not_yours" } }), { status: 403 });
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await useMine();
    expect(await within(code()).findByRole("alert")).toHaveTextContent("That installation isn't one your GitHub account can use.");
  });

  it("offers Install on GitHub again once the person's GitHub access has ended", async () => {
    reposAnswer = () => new Response(JSON.stringify({ error: { code: "upstream_authorization_required" } }), { status: 401 });
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await useMine();
    expect(await within(code()).findByRole("button", { name: "Install on GitHub again" })).toBeInTheDocument();
    expect(code()).toHaveTextContent("it lasts an hour");
  });

  it("shows the summary with the size limit and public only, then creates the room and links it by GitHub's IDs", async () => {
    setUrl("/workrooms/new");
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await useMine();
    await userEvent.click(await within(code()).findByRole("button", { name: /bakery-on-elm\/menu-site/ }));
    expect(code()).toHaveTextContent("Your repositorybakery-on-elm/menu-site · main");
    expect(code()).toHaveTextContent("Public, like yours");
    expect(code()).toHaveTextContent("2.0 MB, within the 1 GB limit");
    expect(code()).toHaveTextContent("A pull request opens on bakery-on-elm/menu-site. You merge it on GitHub.");
    expect(code()).toHaveTextContent("Public repositories only, for now.");
    expect(screen.getByRole("heading", { name: "3 · Results and review" }).closest("section")).toHaveTextContent("pull requests on your repository");
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
    expect(sent.map((s) => s.url)).toEqual(["/api/v1/workspaces", "/api/workspaces/ws_new/repository/link"]);
    expect(sent[1]?.body).toEqual({ upstream_repo_id: 11, installation_id: 7 });
    expect(sent[1]?.key).toBeTruthy();
  });

  it("says a refused link linked nothing, keeps the room, and never creates a second", async () => {
    setUrl("/workrooms/new");
    linkAnswer = () => new Response(JSON.stringify({ error: { code: "installation_not_yours" } }), { status: 403 });
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await useMine();
    await userEvent.click(await within(code()).findByRole("button", { name: /bakery-on-elm\/menu-site/ }));
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your workroom was created. Don't create it again.");
    expect(alert).toHaveTextContent("Your repository wasn't linked. That installation isn't one your GitHub account can use. Nothing was linked.");
    expect(within(alert).getByRole("link", { name: "Go to Code and releases" })).toHaveAttribute("href", "/w/ws_new/settings?section=code&repository=link-refused");
    expect(sent.filter((s) => s.url === "/api/v1/workspaces")).toHaveLength(1);
  });

  it("links again with the same key after an unknown outcome", async () => {
    setUrl("/workrooms/new");
    linkAnswer = () => new Response(JSON.stringify({ error: { code: "upstream_unavailable" } }), { status: 502 });
    render(<CreateWorkroomForm repo="available" upstream={connected} />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await useMine();
    await userEvent.click(await within(code()).findByRole("button", { name: /bakery-on-elm\/menu-site/ }));
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We can't tell whether linking your repository was asked for");
    linkAnswer = () => new Response("{}", { status: 200 });
    await userEvent.click(within(alert).getByRole("button", { name: "Try those again" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
    const links = sent.filter((s) => s.url.endsWith("/repository/link"));
    expect(links).toHaveLength(2);
    expect(links[1]?.key).toBe(links[0]?.key);
  });
});
