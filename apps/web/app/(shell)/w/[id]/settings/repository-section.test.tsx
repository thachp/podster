import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { RepositorySection } from "./repository-section";
import { availability, explainGrantRefusal, explainRepositoryRefusal, nameProblem, publicWarning, reasonSentence, repositoryUrl, type RepoLink, type RepoRequest, type RoomRepository } from "./repository-model";

const request = (over: Partial<RepoRequest> = {}): RepoRequest => ({ id: "rr_1", state: "pending", name: "engineering", visibility: "public", reason: null, requested_by: "per_owner", requested_at: Date.UTC(2026, 10, 10), updated_at: Date.UTC(2026, 10, 10), attempts_left: 4, ...over });
const link = (over: Partial<RepoLink> = {}): RepoLink => ({ id: "rl_1", provider: "github", provider_repo_id: 42, full_name: "podsterdev/engineering", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: Date.UTC(2026, 10, 10), updated_at: 1, ...over });

const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  reply = { status: 200, body: { request: request(), repository: null } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("idempotency-key") });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (state: RoomRepository, { runsRepository = true, archived = false } = {}) => render(<RepositorySection roomId="ws_1" state={state} runsRepository={runsRepository} archived={archived} />);

describe("the switch, as the server says it", () => {
  it("reads only a missing route's answer as off; anything else that isn't an answer is a failure", () => {
    expect(availability({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "off" });
    expect(availability({ ok: true, data: { request: null, repository: null } })).toMatchObject({ kind: "on" });
    for (const failure of [{ status: 404, code: "workspace_not_found" }, { status: 403, code: "not_allowed" }, { status: 500, code: "error" }, { status: 429, code: "rate_limited" }]) expect(availability({ ok: false, ...failure }).kind).toBe("failed");
  });
});

describe("each state, in words", () => {
  it("none requested: whoever runs the repository, the owner or an admin, is offered the form", () => {
    show({ request: null, repository: null, delegated: true });
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create a repository" })).toBeDisabled();
  });

  it("someone who doesn't run the repository sees state only, and is told the owner and admins can", () => {
    show({ request: null, repository: null }, { runsRepository: false });
    expect(screen.queryByLabelText("Repository name")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Only this workroom's owner and admins can create its repository.")).toBeInTheDocument();
  });

  it("says grants are given under Who can approve and merge, on this same page, not on Team", () => {
    show({ request: null, repository: null });
    expect(screen.getByText(/The owner and admins grant push or merge to each participant under Who can approve and merge,/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/on Team/);
  });

  it("an owner or admin the deployment doesn't let ask is told so in a sentence, and is offered neither the form nor a retry", () => {
    const sentence = "Creating a repository isn't available to your account on this Podster deployment yet, so one can't be created or set up again from here.";
    const first = show({ request: null, repository: null, delegated: true, may_request: false });
    expect(screen.getByRole("note")).toHaveTextContent(sentence);
    expect(screen.queryByLabelText("Repository name")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    first.unmount();
    // A failed setup shows its state and its reason, and no retry.
    const failed = show({ request: request({ state: "failed", reason: "name_taken", attempts_left: 3 }), repository: null, delegated: true, may_request: false });
    expect(screen.getByText("Setup failed")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(sentence);
    expect(screen.queryByRole("button", { name: "Retry setup" })).toBeNull();
    failed.unmount();
    // A repository the room already has is shown as ever, with no note: nothing about it is closed.
    const linked = show({ request: request({ state: "ready" }), repository: link(), may_request: false });
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
    linked.unmount();
    // Someone who doesn't run the repository is told what they always were, not this.
    const member = show({ request: null, repository: null, may_request: false }, { runsRepository: false });
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByText("Only this workroom's owner and admins can create its repository.")).toBeInTheDocument();
    member.unmount();
    // The API's yes, and an answer without the field, both offer the form.
    for (const state of [{ request: null, repository: null, delegated: true, may_request: true }, { request: null, repository: null, delegated: true }]) {
      const offered = show(state);
      expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
      expect(screen.queryByRole("note")).toBeNull();
      offered.unmount();
    }
    const retryable = show({ request: request({ state: "failed", reason: "name_taken", attempts_left: 3 }), repository: null, delegated: true, may_request: true });
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeInTheDocument();
    retryable.unmount();
  });

  it("setting up", () => {
    show({ request: request(), repository: null });
    expect(screen.getByText("Setting up")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ready, with the repository's name and the one link built from a valid GitHub name", () => {
    show({ request: request({ state: "ready" }), repository: link() });
    expect(screen.getByText("Ready")).toBeInTheDocument();
    const anchor = screen.getByRole("link", { name: "podsterdev/engineering" });
    expect(anchor).toHaveAttribute("href", "https://github.com/podsterdev/engineering");
    expect(anchor).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(screen.getByText("Public on GitHub")).toBeInTheDocument();
  });

  it("failed, with the reason code as a sentence and the attempts left, and retry only for the owner", () => {
    show({ request: request({ state: "failed", reason: "name_taken", attempts_left: 3 }), repository: null });
    expect(screen.getByText("Setup failed")).toBeInTheDocument();
    expect(screen.getByText(/A repository with that name already exists/)).toBeInTheDocument();
    expect(screen.getByText(/3 attempts left\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeInTheDocument();
  });

  it("offers no retry when none is left, and says so", () => {
    show({ request: request({ state: "failed", reason: "ruleset_missing", attempts_left: 0 }), repository: null });
    expect(screen.queryByRole("button", { name: "Retry setup" })).toBeNull();
    expect(screen.getByText(/as many times as a workroom is allowed/)).toBeInTheDocument();
  });

  it("uncertain: says honestly a repository may or may not exist, and promises no operator's check that doesn't exist", () => {
    show({ request: request({ state: "uncertain", reason: "creation_outcome_unknown" }), repository: null }, { runsRepository: false });
    expect(screen.getByText("Outcome unknown")).toBeInTheDocument();
    expect(screen.getByText(/may or may not have been created/)).toBeInTheDocument();
    expect(screen.getByText(/a retry uses a new name/)).toBeInTheDocument();
    expect(screen.queryByText(/operator can/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("degraded and suspended say coding tasks are blocked", () => {
    const { unmount } = show({ request: request({ state: "ready" }), repository: link({ status: "degraded", status_reason: "ruleset_differs" }) });
    expect(screen.getByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText(/coding tasks are blocked/)).toBeInTheDocument();
    unmount();
    show({ request: request({ state: "ready" }), repository: link({ status: "suspended" }) });
    expect(screen.getByText("Suspended")).toBeInTheDocument();
    expect(screen.getByText(/coding tasks are blocked/)).toBeInTheDocument();
    // Nothing in Podster suspends a repository yet, so nothing says Podster did.
    expect(screen.queryByText(/Podster has suspended/)).toBeNull();
  });

  it("says plainly there's no reset once setup has run as often as it may, and no operator can reset it", () => {
    show({ request: request({ state: "failed", reason: "provider_refused", attempts_left: 0 }), repository: null });
    expect(screen.getByText(/it can't be reset yet/)).toBeInTheDocument();
    expect(screen.queryByText(/operator can reset/)).toBeNull();
    expect(explainRepositoryRefusal("retry_limit_reached")).not.toMatch(/operator/);
  });

  it("says plainly when an operator took managed repositories away from the organization, instead of a button that will be refused", () => {
    show({ request: null, repository: null, delegated: false });
    expect(screen.getByRole("note")).toHaveTextContent("A Podster operator has taken managed repositories away from this workroom's organization");
    expect(screen.getByRole("note")).toHaveTextContent("Only an operator can restore it.");
    expect(screen.queryByRole("button", { name: "Create a repository" })).toBeNull();
  });

  it("says it couldn't check when the delegation is unknown, and still lets the owner ask", () => {
    show({ request: null, repository: null });
    expect(screen.getByText(/couldn't check whether managed repositories are still available to this workroom's organization/)).toBeInTheDocument();
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
  });

  it("offers nothing in an archived room", () => {
    show({ request: null, repository: null, delegated: true }, { archived: true });
    expect(screen.queryByLabelText("Repository name")).toBeNull();
    expect(screen.getByText(/archived, so a repository can't be created/)).toBeInTheDocument();
  });
});

describe("asking for the repository", () => {
  it("names Podster's organization as the server's read gives it, and says only \"Podster's GitHub organization\" without one", async () => {
    for (const [organization, wording] of [["podsterdev", "in Podster's GitHub organization, podsterdev, not in yours"], [null, "in Podster's GitHub organization, not in yours"]] as const) {
      const { unmount } = show({ request: null, repository: null, delegated: true, organization });
      await userEvent.type(screen.getByLabelText("Repository name"), "engineering");
      await userEvent.click(screen.getByRole("button", { name: "Create a repository" }));
      const dialog = await screen.findByRole("alertdialog");
      expect(within(dialog).getByText(new RegExp(wording))).toBeInTheDocument();
      if (organization === null) expect(within(dialog).queryByText(/podsterdev/)).toBeNull();
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      unmount();
    }
    expect(sent).toHaveLength(0);
  });

  it("checks the name to the API's rule, and sends nothing until the confirmation is confirmed", async () => {
    show({ request: null, repository: null, delegated: true });
    const field = screen.getByLabelText("Repository name");
    await userEvent.type(field, "Bad_Name");
    await userEvent.tab();
    expect(screen.getByText(/Use lower-case letters, digits and hyphens/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create a repository" })).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.type(field, "engineering");
    await userEvent.click(screen.getByRole("button", { name: "Create a repository" }));
    const dialog = await screen.findByRole("alertdialog");
    // Before anything is created: public, in Podster's organization and not the room's, anything an agent with a push
    // grant pushes is public at once, and Podster can't delete it for them today.
    const lines = publicWarning(undefined);
    for (const line of lines) expect(within(dialog).getByText(line)).toBeInTheDocument();
    expect(lines.join(" ")).toMatch(/public on GitHub, in Podster's GitHub organization, not in yours/);
    expect(lines.join(" ")).toMatch(/Any agent given a push grant can publish files there/);
    expect(lines.join(" ")).toMatch(/Podster can't delete it for you today/);
    expect(sent).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Create a repository" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create public repository" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/repository", body: { name: "engineering", visibility: "public" } });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText(/Asked for the repository/)).toBeInTheDocument();
  });

  it("shows the API's refusal when it disagrees, a reserved name included", async () => {
    reply = { status: 409, body: { error: { code: "name_reserved", message: "name_reserved" } } };
    show({ request: null, repository: null, delegated: true });
    await userEvent.type(screen.getByLabelText("Repository name"), "podster");
    await userEvent.click(screen.getByRole("button", { name: "Create a repository" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create public repository" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That name is reserved");
  });

  it("retries with a confirmation, under one key per intent", async () => {
    reply = { status: 500, body: {} };
    show({ request: request({ state: "failed", reason: "setup_call_failed", attempts_left: 2 }), repository: null });
    await userEvent.click(screen.getByRole("button", { name: "Retry setup" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Retry setup" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/repository/retry", body: {} });
    // An unknown outcome: trying again repeats the same intent under the same key.
    reply = { status: 200, body: { request: request(), repository: null } };
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });
});

describe("what's rendered inertly", () => {
  it("shows a hostile repository name as text, links only a valid GitHub name, and strips invisible characters", () => {
    const hostile = "<img src=x onerror=alert(1)>/[x](javascript:alert(1))";
    show({ request: request({ state: "ready" }), repository: link({ full_name: hostile, default_branch: "main‮evil" }) });
    expect(screen.getByText(hostile)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("mainevil")).toBeInTheDocument();
  });

  it("shows a degraded link's reason through the same filter as its neighbours", () => {
    show({ request: request({ state: "ready" }), repository: link({ status: "degraded", status_reason: "ruleset_\u202Ediffers\u200B" }) });
    expect(screen.getByText("ruleset_differs")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[\u202E\u200B]/);
  });

  it("announces the name field's problem through a live region it's described by", async () => {
    show({ request: null, repository: null, delegated: true });
    const field = screen.getByLabelText("Repository name");
    await userEvent.type(field, "Bad_Name");
    await userEvent.tab();
    const message = screen.getByText(/Use lower-case letters, digits and hyphens/);
    expect(message).toHaveAttribute("aria-live", "polite");
    expect(field).toHaveAccessibleDescription(message.textContent!);
    expect(field).toHaveAttribute("aria-invalid", "true");
  });

  it("builds a link only from an owner/name shape", () => {
    expect(repositoryUrl("podsterdev/engineering")).toBe("https://github.com/podsterdev/engineering");
    for (const bad of ["podsterdev/../x", "https://evil.example/x", "a/b/c", "podsterdev/..", "javascript:alert(1)", "evil.example/x y", "-x/y"]) expect(repositoryUrl(bad), bad).toBeNull();
  });
});

describe("every code as a sentence", () => {
  it("names every refusal for asking, retrying, granting and taking back", () => {
    const generic = explainRepositoryRefusal("something_new");
    for (const code of ["name_reserved", "not_delegated", "repository_requests_closed", "repository_request_limit", "delegation_unavailable", "private_unavailable", "repo_request_exists", "retry_limit_reached", "retry_too_soon", "repo_request_not_found", "setup_in_progress", "already_ready", "not_allowed", "not_found", "workspace_archived", "rate_limited", "invalid_argument"]) {
      const text = explainRepositoryRefusal(code);
      expect(text, code).not.toBe(generic);
      expect(text, code).toMatch(/\.$/);
    }
    const genericGrant = explainGrantRefusal("something_new");
    for (const code of ["grantee_not_participant", "grantee_public", "repo_not_linked", "grant_not_found", "invalid_argument", "not_allowed", "not_found", "workspace_archived"]) expect(explainGrantRefusal(code), code).not.toBe(genericGrant);
  });

  it("turns every reason code the contract lists into its own sentence", () => {
    const codes = ["managed_repositories_off", "provisioning_not_configured", "token_refused", "not_delegated", "repository_requests_closed", "delegation_unavailable", "room_archived", "requester_not_owner", "requester_lost_authority", "name_taken", "provider_refused", "wrong_owner", "creation_outcome_unknown", "read_back_failed", "setup_call_failed", "repository_gone", "wrong_repository", "visibility_differs", "archived", "no_initial_commit", "actions_enabled", "actions_unreadable", "ruleset_missing", "ruleset_inactive", "ruleset_differs", "bypass_differs", "unexpected_ruleset", "settings_differ", "workflow_permissions_differ", "provider_rate_limited", "authority_lost", "internal_error"];
    const sentences = codes.map(reasonSentence);
    expect(new Set(sentences).size).toBe(codes.length);
    // None falls back to the code itself.
    for (const [index, text] of sentences.entries()) expect(text, codes[index]).not.toContain("Setup stopped (");
    expect(reasonSentence("brand_new")).toBe("Setup stopped (brand_new).");
  });

  it("checks names as the API does", () => {
    expect(nameProblem("engineering-2")).toBeNull();
    expect(nameProblem("")).not.toBeNull();
    expect(nameProblem("-lead")).not.toBeNull();
    expect(nameProblem("a".repeat(65))).not.toBeNull();
    expect(nameProblem("a".repeat(64))).toBeNull();
    expect(nameProblem("has.dot")).not.toBeNull();
  });
});

describe("a working copy of the person's own repository (issue 741)", () => {
  it("says Setting up the working copy until the link is ready", () => {
    show({ request: request({ source: "upstream", name: "copy-99" }), repository: null, may_request: true });
    expect(screen.getByText("Setting up")).toBeInTheDocument();
    expect(screen.getByText(/Setting up the working copy/)).toBeInTheDocument();
    expect(screen.getByText("Working copy's name")).toBeInTheDocument();
    expect(screen.getByText("Your GitHub repository, through a working copy")).toBeInTheDocument();
  });

  it("shows its source, the upstream's name and visibility, and when it last synced", () => {
    show({ request: null, repository: link({ source: "upstream", full_name: "podsterdev/menu-site", upstream_full_name: "bakery-on-elm/menu-site", upstream_visibility: "public", synced_at: Date.UTC(2026, 11, 1, 9, 30) }), may_request: true });
    expect(screen.getByText(/Approved work is sent to your repository on GitHub as a pull request/)).toBeInTheDocument();
    expect(screen.getByText("Your GitHub repository, through a working copy")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "bakery-on-elm/menu-site" })).toHaveAttribute("href", "https://github.com/bakery-on-elm/menu-site");
    expect(screen.getByRole("link", { name: "podsterdev/menu-site" })).toHaveAttribute("href", "https://github.com/podsterdev/menu-site");
    expect(screen.getByText("Working copy")).toBeInTheDocument();
    expect(screen.getByText("Its visibility").nextElementSibling).toHaveTextContent("Public on GitHub");
    expect(screen.getByText("Last synced").nextElementSibling).toHaveTextContent("2026-12-01 09:30 UTC");
  });

  it("says Not yet before a first sync, and a managed repository's source as such", () => {
    const first = show({ request: null, repository: link({ source: "upstream", upstream_full_name: "bakery-on-elm/menu-site", upstream_visibility: "public", synced_at: null }) });
    expect(screen.getByText("Last synced").nextElementSibling).toHaveTextContent("Not yet");
    first.unmount();
    show({ request: null, repository: link() });
    expect(screen.getByText("A new repository Podster set up")).toBeInTheDocument();
    expect(screen.queryByText("Last synced")).toBeNull();
  });

  it("says why a copy is degraded or setup failed in plain words", () => {
    const first = show({ request: null, repository: link({ source: "upstream", status: "degraded", status_reason: "sync_diverged", upstream_full_name: "a/b", upstream_visibility: "public", synced_at: 1 }) });
    expect(screen.getByText(/no longer follows yours/)).toBeInTheDocument();
    first.unmount();
    show({ request: request({ source: "upstream", state: "failed", reason: "fork_not_allowed" }), repository: null });
    expect(screen.getByText(/Your organization doesn't allow forks of private repositories. An owner can change that on GitHub./)).toBeInTheDocument();
    expect(reasonSentence("upstream_empty")).toBe("Your repository is empty, so there was nothing to copy.");
    expect(reasonSentence("sync_refused")).toMatch(/^GitHub refused to bring the copy's default branch up to date with yours/);
  });
});
