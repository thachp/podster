import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { ReleaseSection } from "./release-section";
import { SettingsActions } from "./settings-actions";
import type { DeployGrantsProps } from "./deploy-grants";
import type { RepoGrant } from "./repository-model";
import { deployCandidates, deployGrants, forwardConfig, newerConfig, releaseConfigOf, shortIds, describeHostname, explainDeployGrantRefusal, explainReleaseRefusal, holdsName, hostnameProblem, releaseAvailability, releaseView, setupRelease, switchGranted, UNAVAILABLE, WHAT_AN_APP_IS, type HostnameRequest, type Prerequisites, type ReleaseConfig } from "./release-model";

const config = (over: Partial<ReleaseConfig> = {}): ReleaseConfig => ({ enabled: false, approval_policy: "person", environments: ["production"], default_host: null, custom_host: null, version: 4, set_by: null, updated_at: null, preview_branch: null, release_branch: null, branches_state: "ready", branches_reason: null, releasing_branch: null, ...over });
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
const ready: Prerequisites = { isPublic: true, repositoryReady: true };

const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  reply = { status: 200, body: config({ enabled: true, version: 5 }) };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (view: ReturnType<typeof releaseView>, { mayConfigure = true, archived = false, setByName = null as string | null } = {}) => render(<ReleaseSection roomId="ws_1" view={view} prerequisites={ready} mayConfigure={mayConfigure} archived={archived} setByName={setByName} />);

const confirm = async (open: string, button: string) => {
  await userEvent.click(screen.getByRole("button", { name: open }));
  await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: button }));
};

describe("the section's state, from the server's reads", () => {
  it("is Unavailable while the deployment answers release's routes as missing ones, and a failed read is a failure, not off", () => {
    expect(releaseView({ kind: "off" }, ready)).toMatchObject({ state: "unavailable", label: "Unavailable", text: UNAVAILABLE });
    expect(releaseView({ kind: "failed" }, ready)).toEqual({ state: "failed" });
  });

  it("reads 409 release_not_available as Unavailable, like the missing route's 404, and nothing else that isn't an answer", () => {
    expect(releaseAvailability({ ok: false, status: 409, code: "release_not_available" })).toEqual({ kind: "off" });
    expect(releaseAvailability({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "off" });
    for (const failure of [{ status: 409, code: "version_conflict" }, { status: 404, code: "workspace_not_found" }, { status: 403, code: "access_revoked" }, { status: 0, code: "read_failed" }]) expect(releaseAvailability({ ok: false, ...failure }).kind).toBe("failed");
  });

  it("is Not configured when release is off and nothing the page read stands in its way", () => {
    expect(releaseView({ kind: "on", data: config() }, ready)).toMatchObject({ state: "not-configured", label: "Not configured", missing: [] });
  });

  it("is Needs approval when release is off and the room is private or its repository isn't ready, naming each and who resolves it", () => {
    const view = releaseView({ kind: "on", data: config() }, { isPublic: false, repositoryReady: false });
    expect(view).toMatchObject({ state: "needs-approval", label: "Needs approval" });
    expect(view.state === "needs-approval" && view.missing).toEqual(["The workroom has to be public. Its owner makes it public under Visibility.", "Its repository has to be Ready. The owner or an admin sets it up under Repository."]);
    // What the page couldn't read is never taken as in place.
    expect(releaseView({ kind: "on", data: config() }, { isPublic: null, repositoryReady: null })).toMatchObject({ state: "needs-approval" });
  });

  it("is Ready when release is on, whatever else is read, and says that publishes nothing by itself", () => {
    const view = releaseView({ kind: "on", data: config({ enabled: true }) }, { isPublic: false, repositoryReady: null });
    expect(view).toMatchObject({ state: "ready", label: "Ready" });
    expect(view.state === "ready" && view.text).toMatch(/Switching it on published nothing/);
  });
});

describe("Unavailable", () => {
  it("shows the state and offers nothing: no control, no field, no link, no custom domain", () => {
    show(releaseView({ kind: "off" }, ready));
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByLabelText("Hostname")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed read says so, rather than Unavailable", () => {
    show(releaseView({ kind: "failed" }, ready));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByText("Unavailable")).toBeNull();
  });
});

describe("switching release on and off", () => {
  it("Not configured offers Switch release on, confirmed, sent with the version read and a key", async () => {
    show(releaseView({ kind: "on", data: config() }, ready));
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Switch release on" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("This publishes nothing by itself.");
    expect(dialog).toHaveTextContent("A released app is public");
    // Stage 1 of apps as Workers: the person is told an app runs code on a server and has a store anyone can write to.
    expect(dialog).toHaveTextContent(WHAT_AN_APP_IS);
    expect(WHAT_AN_APP_IS).toMatch(/run its own code on Podster's servers/);
    expect(WHAT_AN_APP_IS).toMatch(/a store that anyone who opens the app can write to/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch release on" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", url: "/api/v1/workspaces/ws_1/release-config", body: { enabled: true, expected_version: 4 } });
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("Needs approval marks the control disabled but keeps it focusable, described by what's missing, and it opens nothing and sends nothing", async () => {
    show(releaseView({ kind: "on", data: config() }, { isPublic: false, repositoryReady: true }));
    const button = screen.getByRole("button", { name: "Switch release on" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toHaveAttribute("disabled");
    expect(button).toHaveAccessibleDescription(/The workroom has to be public/);
    await userEvent.tab();
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("Ready offers Switch release off, saying it unpublishes, and sends enabled false", async () => {
    show(releaseView({ kind: "on", data: config({ enabled: true, version: 9 }) }, ready));
    expect(screen.getByText("Ready")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Switch release off" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("The app stops being served now");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Switch release off" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", body: { enabled: false, expected_version: 9 } });
  });

  it("explains a refusal in words, and says nothing changed", async () => {
    reply = { status: 409, body: { error: { code: "release_needs_public_room", message: "x" } } };
    show(releaseView({ kind: "on", data: config() }, ready));
    await confirm("Switch release on", "Switch release on");
    expect(await screen.findByRole("alert")).toHaveTextContent("Only a public workroom can release.");
  });

  it("a stale version is a conflict, not a refusal", async () => {
    reply = { status: 409, body: { error: { code: "version_conflict", message: "x" } } };
    show(releaseView({ kind: "on", data: config() }, ready));
    await confirm("Switch release on", "Switch release on");
    expect(await screen.findByRole("alert")).toHaveTextContent("Release settings changed while you were looking.");
  });

  it("after our own change, a second one before the page's refresh lands sends the version our change answered (issue 1380)", async () => {
    reply = { status: 200, body: config({ enabled: true, version: 5, set_by: "per_owner", updated_at: Date.UTC(2026, 11, 24) }) };
    show(releaseView({ kind: "on", data: config() }, ready));
    await confirm("Switch release on", "Switch release on");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ enabled: true, expected_version: 4 });
    // The page's read still says off (the test's refresh never lands); the section shows our answer.
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("2026-12-24 by you")).toBeInTheDocument();
    reply = { status: 200, body: config({ enabled: false, version: 6 }) };
    await confirm("Switch release off", "Switch release off");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toMatchObject({ enabled: false, expected_version: 5 });
    expect(await screen.findByText("Not configured")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("someone else's change after ours is still refused as a conflict, and the section keeps our answer", async () => {
    reply = { status: 200, body: config({ enabled: true, version: 5 }) };
    show(releaseView({ kind: "on", data: config() }, ready));
    await confirm("Switch release on", "Switch release on");
    await screen.findByText("Ready");
    reply = { status: 409, body: { error: { code: "version_conflict", message: "x" } } };
    await confirm("Switch release off", "Switch release off");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toMatchObject({ enabled: false, expected_version: 5 });
    expect(await screen.findByRole("alert")).toHaveTextContent("Release settings changed while you were looking.");
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });

  it("a newer read, after someone else's change, replaces our answer: what's shown and the version sent both come from it", async () => {
    reply = { status: 200, body: config({ enabled: true, version: 5 }) };
    const { rerender } = show(releaseView({ kind: "on", data: config() }, ready));
    await confirm("Switch release on", "Switch release on");
    await screen.findByText("Ready");
    // Someone else switched it off again: the page's refresh lands with version 6.
    rerender(<ReleaseSection roomId="ws_1" view={releaseView({ kind: "on", data: config({ enabled: false, version: 6 }) }, ready)} prerequisites={ready} mayConfigure archived={false} setByName={null} />);
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    reply = { status: 200, body: config({ enabled: true, version: 7 }) };
    await confirm("Switch release on", "Switch release on");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toMatchObject({ enabled: true, expected_version: 6 });
  });

  it("an answer that comes back at or below what's shown never moves the section back", () => {
    const five = config({ enabled: true, version: 5 });
    expect(forwardConfig(five, config({ enabled: false, version: 3 }))).toBe(five);
    expect(forwardConfig(five, config({ enabled: false, version: 5 }))).toBe(five);
    expect(forwardConfig(five, null)).toBe(five);
    const six = config({ version: 6 });
    expect(forwardConfig(five, six)).toBe(six);
    // The read wins once it has caught up with our answer, or gone past it.
    expect(newerConfig(config({ version: 5 }), five).enabled).toBe(false);
    expect(newerConfig(config({ version: 4 }), five)).toBe(five);
    expect(releaseConfigOf({ enabled: true })).toBeNull();
    expect(releaseConfigOf(five)).toEqual(five);
  });

  it("someone who may not configure, or an archived room, sees the state and no control", () => {
    const first = show(releaseView({ kind: "on", data: config({ enabled: true }) }, ready), { mayConfigure: false });
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Only this workroom's owner and admins can change release.")).toBeInTheDocument();
    first.unmount();
    show(releaseView({ kind: "on", data: config() }, ready), { archived: true });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("This workroom is archived, so release can't be changed.")).toBeInTheDocument();
  });

  it("shows the app's address as text, never a link, since these reads don't say a release is served", () => {
    show(releaseView({ kind: "on", data: config({ enabled: true, default_host: "k3v9q2.apps.example" }) }, ready));
    expect(screen.getByText("k3v9q2.apps.example")).toBeInTheDocument();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Ship, under Settings"]);
    expect(screen.getByText(/An address is live only once a release is served there/)).toBeInTheDocument();
  });
});

describe("what isn't available yet", () => {
  it("while release is off for the deployment, says nothing of grants, addresses or serving", () => {
    show(releaseView({ kind: "off" }, ready));
    expect(document.body.textContent).not.toMatch(/Deployment grants|App address|Live|served at|is live/);
  });
});

const deployGrant = (over: Partial<RepoGrant> = {}): RepoGrant => ({ id: "pg_d1", principal_id: "agt_1", action: "deploy", delegated_by: "per_owner", created_at: Date.UTC(2026, 10, 20), expires_at: Date.UTC(2027, 0, 31), revoked_at: null, state: "live", ...over });
const grantsProps = (over: Partial<Omit<DeployGrantsProps, "roomId">> = {}): Omit<DeployGrantsProps, "roomId"> => ({
  read: { kind: "on", grants: [deployGrant()], mayGive: true },
  policyVersion: 9,
  viewerId: "per_owner",
  members: [
    { principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" },
    { principal_id: "agt_pub", kind: "agent", org_id: "org_b", role: "guest", public_claim: true },
    { principal_id: "per_m", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "agt_2", kind: "agent", org_id: "org_a", role: "member" },
  ],
  ownerId: "per_owner",
  roomOrg: "org_a",
  names: { agt_1: "Code Agent", agt_2: "Deploy Agent", per_m: "Mia" },
  ...over,
});
const showGrants = (view: ReturnType<typeof releaseView>, grants: Omit<DeployGrantsProps, "roomId"> | null) =>
  render(<ReleaseSection roomId="ws_1" view={view} prerequisites={ready} mayConfigure archived={false} grants={grants} />);
const readyView = () => releaseView({ kind: "on", data: config({ enabled: true }) }, ready);
/** Settings' Actions menu with the deployment grant, as Code and releases offers it where the read says `mayGive` (issue 789), opened to its form. */
const openDeployForm = async (over: Partial<Omit<DeployGrantsProps, "roomId">> = {}) => {
  const { viewerId, members, ownerId, roomOrg, names, policyVersion } = grantsProps(over);
  const view = render(<SettingsActions repository={null} deploy={{ roomId: "ws_1", viewerId, members, ownerId, roomOrg, names, policyVersion: policyVersion as number }} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Grant deployment" }));
  await screen.findByRole("dialog", { name: "Give a deployment grant" });
  return { ...view, form: screen.getByRole("form", { name: "Give a deployment grant" }) };
};

describe("deployment grants, from the server's reads", () => {
  const listed = { ok: true as const, data: { grants: [deployGrant(), deployGrant({ id: "pg_p", action: "push" }), deployGrant({ id: "pg_m", action: "merge" })] } };
  const where = { linked: true, policyVersion: 9, archived: false };

  it("reads no grants while release is off in the room, and offers none", () => {
    expect(deployGrants(releaseView({ kind: "on", data: config() }, ready), listed, where)).toEqual({ kind: "off" });
    expect(deployGrants(releaseView({ kind: "on", data: config() }, { isPublic: false, repositoryReady: false }), listed, where)).toEqual({ kind: "off" });
  });

  it("is unavailable where the grants read answers as a missing route or there's no linked repository, and a failed read is a failure", () => {
    expect(deployGrants(readyView(), { ok: false, status: 404, code: "not_found" }, where)).toEqual({ kind: "unavailable" });
    expect(deployGrants(readyView(), null, where)).toEqual({ kind: "unavailable" });
    expect(deployGrants(readyView(), listed, { ...where, linked: false })).toEqual({ kind: "unavailable" });
    for (const failure of [{ status: 403, code: "not_allowed" }, { status: 0, code: "read_failed" }, { status: 404, code: "workspace_not_found" }]) expect(deployGrants(readyView(), { ok: false, ...failure }, where)).toEqual({ kind: "failed" });
  });

  it("lists only deploy grants, and offers the form only where the API sent the policy version, to an unarchived room with a linked repository", () => {
    expect(deployGrants(readyView(), listed, where)).toEqual({ kind: "on", grants: [deployGrant()], mayGive: true });
    expect(deployGrants(readyView(), listed, { ...where, policyVersion: null })).toMatchObject({ mayGive: false });
    expect(deployGrants(readyView(), listed, { ...where, archived: true })).toMatchObject({ mayGive: false });
    expect(deployGrants(readyView(), listed, { ...where, linked: null })).toMatchObject({ mayGive: false });
  });

  it("explains each refusal of a deploy grant in words that say nothing changed", () => {
    for (const code of ["invalid_argument", "release_needs_public_room", "grantee_public", "grantee_not_participant", "not_allowed", "repo_not_linked", "grant_not_found"]) {
      const text = explainDeployGrantRefusal(code, 400);
      expect(text).not.toContain(code);
      expect(text).toMatch(/Nothing changed|Reload/);
    }
    expect(explainDeployGrantRefusal("release_needs_public_room")).toMatch(/Only a public workroom can release/);
    expect(explainDeployGrantRefusal("not_allowed")).toMatch(/owner and admins, as people/);
  });
});

describe("deployment grants in the section", () => {
  it("the old fixed Unavailable text is gone, and with release off in the room says why none can be given", () => {
    showGrants(releaseView({ kind: "on", data: config() }, ready), grantsProps({ read: { kind: "off" } }));
    const grants = screen.getByRole("region", { name: "Deployment grants" });
    expect(grants).toHaveTextContent("Off");
    expect(grants).toHaveTextContent("Release is off in this workroom, so nobody can be given a deployment grant.");
    expect(document.body.textContent).not.toMatch(/Nobody can be given a deployment grant on this Podster deployment yet/);
    expect(screen.queryByRole("form", { name: "Give a deployment grant" })).toBeNull();
  });

  it("says when the grants read answers as unavailable, or failed, and offers nothing", () => {
    const { unmount } = showGrants(readyView(), grantsProps({ read: { kind: "unavailable" } }));
    expect(screen.getByRole("region", { name: "Deployment grants" })).toHaveTextContent("Unavailable");
    expect(screen.queryByRole("form", { name: "Give a deployment grant" })).toBeNull();
    unmount();
    showGrants(readyView(), grantsProps({ read: { kind: "failed" } }));
    expect(screen.getByRole("region", { name: "Deployment grants" })).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByRole("form", { name: "Give a deployment grant" })).toBeNull();
  });

  it("lists a live deploy grant: who holds it, who gave it, when, and its expiry", () => {
    showGrants(readyView(), grantsProps());
    const row = within(screen.getByRole("list", { name: "Deployment grants" })).getByRole("listitem");
    expect(row).toHaveTextContent("Code Agent");
    expect(row).toHaveTextContent("Given by You on 2026-11-20 · Expires 2027-01-31");
    expect(row).toHaveTextContent("As last read: Live");
  });

  it("offers the form only where the API allows, and then everyone with a role here but a public claim: the owner, people and agents", async () => {
    const pointer = /Give a deployment grant from Actions/;
    const { unmount } = showGrants(readyView(), grantsProps({ read: { kind: "on", grants: [], mayGive: false } }));
    expect(screen.getByText("Nobody holds a deployment grant here.")).toBeInTheDocument();
    expect(screen.queryByText(pointer)).toBeNull();
    unmount();
    const listed = showGrants(readyView(), grantsProps());
    // Never inline any more: the section points to the Actions menu, whose dialog holds the form.
    expect(screen.getByText(pointer)).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Give a deployment grant" })).toBeNull();
    listed.unmount();
    const { form } = await openDeployForm();
    expect(sent).toHaveLength(0);
    expect(within(form).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose a participant", "…_owner · You (owner)", "agt_1 · Code Agent (agent)", "per_m · Mia (person)", "agt_2 · Deploy Agent (agent)"]);
    expect(within(form).queryByRole("option", { name: /agt_pub/ })).toBeNull();
  });

  it("lets the owner give themselves a deployment grant, and a member person one (decision 200)", async () => {
    const { form } = await openDeployForm();
    await userEvent.selectOptions(within(form).getByLabelText("Who"), "per_owner");
    await userEvent.click(within(form).getByRole("button", { name: "Give the grant" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/repository/grants", body: { principal_id: "per_owner", action: "deploy" } });
    await userEvent.selectOptions(within(form).getByLabelText("Who"), "per_m");
    await userEvent.click(within(form).getByRole("button", { name: "Give the grant" }));
    // The first grant moved the room's version, so the second reads the room again before it's sent (lib/room-version).
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1]).toMatchObject({ method: "GET", url: "/api/v1/workspaces/ws_1" });
    expect(sent[2]).toMatchObject({ method: "POST", body: { principal_id: "per_m", action: "deploy" } });
  });

  it("offers a guest person and another organization's agent, but no person from another organization", async () => {
    const { form } = await openDeployForm({
      members: [
        { principal_id: "per_guest", kind: "person", org_id: "org_a", role: "guest" },
        { principal_id: "per_outside", kind: "person", org_id: "org_x", role: "member" },
        { principal_id: "agt_x", kind: "agent", org_id: "org_x", role: "member" },
      ],
      names: { per_guest: "Gus", per_outside: "Olga", agt_x: "Other Agent" },
    });
    const options = within(form).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Choose a participant", "…_owner · You (owner)", "…_guest · Gus (person)", "agt_x · Other Agent (agent)"]);
    expect(options.some((option) => option?.includes("Olga"))).toBe(false);
  });

  it("tells two people of one name apart by a short ID", async () => {
    const { form } = await openDeployForm({
      members: [
        { principal_id: "per_Ab12CdEf34", kind: "person", org_id: "org_a", role: "member" },
        { principal_id: "per_Zz98YxWv77", kind: "person", org_id: "org_a", role: "member" },
      ],
      names: { per_Ab12CdEf34: "Sam Lee", per_Zz98YxWv77: "Sam Lee" },
    });
    const options = within(form).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Choose a participant", "…_owner · You (owner)", "…CdEf34 · Sam Lee (person)", "…YxWv77 · Sam Lee (person)"]);
    expect(shortIds(["per_aaa111222", "per_bbb111222"])).toEqual({ per_aaa111222: "per_aaa111222", per_bbb111222: "per_bbb111222" });
  });

  it("offers no owner row for an owner who left their organization, and lists a public claim nowhere", () => {
    expect(deployCandidates(grantsProps().members, null, "org_a").map((candidate) => candidate.principal_id)).toEqual(["agt_1", "per_m", "agt_2"]);
    expect(deployCandidates(grantsProps().members, "per_owner")).toContainEqual({ principal_id: "per_owner", kind: "person", owner: true });
    expect(deployCandidates(grantsProps().members, "per_owner").some((candidate) => candidate.principal_id === "agt_pub")).toBe(false);
  });

  it("gives a deploy grant with the room's policy version, and explains a refusal, in the dialog", async () => {
    const { form } = await openDeployForm();
    await userEvent.selectOptions(within(form).getByLabelText("Who"), "agt_2");
    await userEvent.click(within(form).getByRole("button", { name: "Give the grant" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/repository/grants", body: { policy_version: 9, principal_id: "agt_2", action: "deploy" } });
    expect(await screen.findByText(/Gave Deploy Agent a deployment grant/)).toBeInTheDocument();

    reply = { status: 409, body: { error: { code: "release_needs_public_room" } } };
    await userEvent.selectOptions(within(form).getByLabelText("Who"), "agt_1");
    await userEvent.click(within(form).getByRole("button", { name: "Give the grant" }));
    expect(await within(screen.getByRole("dialog")).findByText(explainDeployGrantRefusal("release_needs_public_room"))).toBeInTheDocument();
  });

  it("closes on Escape without sending, and gives focus back to the menu's button", async () => {
    await openDeployForm();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions" })).toHaveFocus());
    expect(sent).toHaveLength(0);
  });

  it("takes a deploy grant back like any other", async () => {
    reply = { status: 200, body: deployGrant({ state: "revoked", revoked_at: 1 }) };
    showGrants(readyView(), grantsProps());
    await confirm("Take back", "Take back");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/api/v1/workspaces/ws_1/repository/grants/pg_d1", body: { policy_version: 9 } });
  });
});

describe("the organization's release switch", () => {
  it("lists an operator's take as what's missing, and never lists the switch it couldn't read", () => {
    const taken = releaseView({ kind: "on", data: config() }, { ...ready, delegated: false });
    expect(taken).toMatchObject({ state: "needs-approval" });
    expect(taken.state === "needs-approval" && taken.missing).toEqual(["A Podster operator has taken release away from this workroom's organization. Only an operator can give it back."]);
    expect(releaseView({ kind: "on", data: config() }, { ...ready, delegated: null })).toMatchObject({ state: "not-configured", missing: [] });
    expect(releaseView({ kind: "on", data: config() }, { ...ready, delegated: true })).toMatchObject({ state: "not-configured" });
  });
});

describe("refusals of release's configuration, as the contract lists them", () => {
  it("explains each code setReleaseConfig can refuse with, in its own words, and says nothing changed", () => {
    const generic = explainReleaseRefusal("something_unlisted");
    for (const code of ["release_off_for_deployment", "release_not_delegated", "release_needs_public_room", "workspace_archived", "public_surface_suspended", "app_suspended", "repo_not_ready", "organization_deleted", "workspace_deleted", "not_allowed", "not_a_participant", "release_not_available"]) {
      const text = explainReleaseRefusal(code, 409);
      expect(text, code).not.toBe(generic);
      expect(text, code).toMatch(/Nothing changed\./);
    }
    // standing_unknown is a 503 that wrote nothing, so it says so, rather than "can't tell whether this saved".
    expect(explainReleaseRefusal("standing_unknown", 503)).toMatch(/Nothing changed\. Try again\./);
  });
});

describe("release at setup", () => {
  it("is Unavailable while the switch's route answers as a missing one, and never guesses from a failure", () => {
    expect(setupRelease({ ok: false, status: 404, code: "not_found" })).toBe("unavailable");
    expect(setupRelease({ ok: true, data: { granted: true, generation: 0, last_take: 0, set_by: null, set_at: null } })).toBe("not-configured");
    expect(setupRelease({ ok: true, data: { granted: false, generation: 2, last_take: 2, set_by: "per_op", set_at: 1 } })).toBe("needs-approval");
    for (const failure of [{ status: 403, code: "not_allowed" }, { status: 404, code: "organization_not_found" }, { status: 429, code: "rate_limited" }, { status: 0, code: "read_failed" }]) expect(setupRelease({ ok: false, ...failure })).toBe("unknown");
    expect(setupRelease(null)).toBe("unknown");
  });

  it("takes a 200 of any other shape as unknown, never as an operator's take, and never throws", () => {
    for (const data of [{}, null, { granted: "false" }, { granted: 0 }, { granted: null }, "granted", []]) {
      const result = { ok: true as const, data: data as never };
      expect(setupRelease(result)).toBe("unknown");
      expect(switchGranted(result)).toBeNull();
    }
    expect(switchGranted({ ok: true, data: { granted: false, generation: 1, last_take: 1, set_by: null, set_at: null } })).toBe(false);
    expect(switchGranted({ ok: false, status: 500, code: "error" })).toBeNull();
  });
});

describe("the hostname rules in words", () => {
  it("catches the obvious before sending, and leaves the rest to the API", () => {
    expect(hostnameProblem("app.example.com")).toBeNull();
    expect(hostnameProblem("App.Example.com.")).toBeNull();
    expect(hostnameProblem("bücher.example")).toBeNull();
    expect(hostnameProblem("")).toBe("Enter a hostname.");
    expect(hostnameProblem("*.example.com")).toMatch(/Wildcard/);
    expect(hostnameProblem("192.0.2.1")).toMatch(/not an IP address/);
    expect(hostnameProblem("[2001:db8::1]")).toMatch(/not an IP address/);
    expect(hostnameProblem("localhost")).toMatch(/full hostname/);
    expect(hostnameProblem("app..example.com")).toMatch(/1 to 63/);
    expect(hostnameProblem("-app.example.com")).toMatch(/letters, digits and hyphens/);
    expect(hostnameProblem("example.com/path")).toMatch(/hostname only/);
  });

  it("names an unknown reason or refusal by its code rather than guessing", () => {
    expect(describeHostname(request({ state: "ended", end_reason: "something_new" })).text).toContain("Reason code: something_new.");
    expect(explainReleaseRefusal("release_not_available")).toMatch(/isn't available/);
    expect(explainReleaseRefusal("not_allowed")).toMatch(/owner and admins/);
  });

  it("pending, claimed and ending hold the room's one name; the rest don't", () => {
    expect(["pending", "claimed", "ending"].map((state) => holdsName(request({ state: state as HostnameRequest["state"] })))).toEqual([true, true, true]);
    expect(["refused", "expired", "ended"].map((state) => holdsName(request({ state: state as HostnameRequest["state"] })))).toEqual([false, false, false]);
    expect(holdsName(null)).toBe(false);
  });
});

describe("who is named", () => {
  it("names who changed release only by the name the server resolved, never by a bare ID", () => {
    const first = show(releaseView({ kind: "on", data: config({ enabled: true, set_by: "per_heir", updated_at: Date.UTC(2026, 10, 12) }) }, ready), { setByName: "Heir" });
    expect(screen.getByText("2026-11-12 by Heir")).toBeInTheDocument();
    first.unmount();
    show(releaseView({ kind: "on", data: config({ enabled: true, set_by: "per_stranger", updated_at: Date.UTC(2026, 10, 12) }) }, ready));
    expect(screen.queryByText(/per_stranger/)).toBeNull();
    expect(screen.getAllByText("2026-11-12")).toHaveLength(1);
  });
});
