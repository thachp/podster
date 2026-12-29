import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { PREVIEW_DIFFERENCES, STORAGE_WARNING, type PreviewRelease } from "./preview-model";
import { ENV_ONLY, ENV_UNLISTED, GIVE_YOURSELF_GRANT, OTHERS_GIVE_GRANT, PRIVATE_CANT_RELEASE, RELEASE_NEEDS_GRANT, RELEASE_STATUS_HIDDEN, ReleaseHistory, ReleaseStep, STATIC_ENV } from "./release-step";
import { historyRead } from "./release-history";
import { releasePlan, shipTaskOf, type ReleasePlan, type ShipTask } from "./ship-model";
import type { Candidate } from "./candidate-model";
import { ApprovedWork, CONFIRMING_MERGE } from "./ship-steps";

// Step 3, Release to customers (DEMO-TO-WEB.md slice 7; decisions 259 and 266): controls only where a read says this viewer
// may use them, refusals beside them, and nothing shown as done before the server's answer.

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BUILD = `bld_${"1a".repeat(16)}`;
const REL_A = `rel_${"0a".repeat(16)}`;
const HOSTILE = '<img src=x onerror=alert(1)>Fix "Release to customers"';

const shipTask = (id: string, sha: string, title = `Task ${id}`, release: unknown = { exists: false }): ShipTask =>
  shipTaskOf({ id, title }, { ok: true, data: { merge: { state: "succeeded", reason: null, observed_at: 1, sha, requested_by: null }, release } }) as ShipTask;
const serving: PreviewRelease & { build_id: string } = { id: REL_A, task_id: "tsk_a", commit_sha: SHA_A, state: "served", build_id: BUILD, storage_warning: true, requested_by: "per_o", requested_at: 1, served_at: 2, failure_code: null, finished_at: 2 };
const fromPreview: ReleasePlan = { kind: "from-preview", serving, task: shipTask("tsk_a", SHA_A), included: 2, storage: true, env: null, envOnly: false };

const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let replies: Record<string, { status: number; body: unknown }>;

beforeEach(() => {
  setUrl("/w/ws_1/ship");
  sent.length = 0;
  replies = {};
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    const reply = replies[`${method} ${url}`] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (plan: ReleasePlan, { mayRelease = true, managesPreview = true } = {}) => render(<ReleaseStep roomId="ws_1" plan={plan} mayRelease={mayRelease} managesPreview={managesPreview} />);

const open = async (name: string) => {
  await userEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("alertdialog");
};

describe("from a current preview", () => {
  it("names the preview's build in the control's confirmation, then asks for a release naming the preview release", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 200, body: { id: `rel_${"0c".repeat(16)}`, state: "awaiting_approval" } };
    show(fromPreview);
    expect(document.body).toHaveTextContent("Customers get build bld_1a1a1a1a, exactly what the preview shows: 2 approved changes.");
    const dialog = await open("Release to customers");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Release build bld_1a1a1a1a to customers?");
    expect(dialog).toHaveTextContent(BUILD);
    expect(dialog).toHaveTextContent(PREVIEW_DIFFERENCES);
    expect(dialog).toHaveTextContent(STORAGE_WARNING);
    expect(sent).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    expect(await screen.findByText(/Build bld_1a1a1a1a waits for the owner or an admin/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/releases", body: { task_id: "tsk_a", commit_sha: SHA_A, from_preview: REL_A }, key: expect.any(String) }]);
  });

  it.each([
    ["grant_required", 403, /deployment grant/],
    ["release_needs_public_room", 409, /Only a public workroom can publish/],
    ["preview_not_served", 409, /never reached the preview/],
    ["release_pending", 409, /already waiting for approval/],
  ])("says the refusal %s beside the control, and that nothing was asked for", async (code, status, words) => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status, body: { error: { code } } };
    show(fromPreview);
    await userEvent.click(within(await open("Release to customers")).getByRole("button", { name: "Ask to release" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent(/Nothing (new )?was asked for\./);
    expect(screen.getByRole("button", { name: "Release to customers" })).toBeInTheDocument();
  });

  it("isn't offered to someone the grants read lists no live deployment grant for, and says why", () => {
    show(fromPreview, { mayRelease: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body).toHaveTextContent(RELEASE_NEEDS_GRANT);
  });

  it("tells the owner or an admin to give themselves a grant in Settings' Code and releases, linked there", () => {
    show(fromPreview, { mayRelease: false, managesPreview: true });
    expect(screen.getByRole("link", { name: GIVE_YOURSELF_GRANT })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
    expect(document.body).toHaveTextContent(`${RELEASE_NEEDS_GRANT} Give yourself a deployment grant in Settings → Code and releases.`);
    expect(document.body).not.toHaveTextContent(/Rules|on Team/);
  });

  it("tells anyone else the owner or an admin gives one in Settings' Code and releases", () => {
    show(fromPreview, { mayRelease: false, managesPreview: false });
    expect(screen.queryByRole("link", { name: GIVE_YOURSELF_GRANT })).toBeNull();
    expect(document.body).toHaveTextContent(`${RELEASE_NEEDS_GRANT} The owner or an admin gives one in Settings → Code and releases.`);
    expect(OTHERS_GIVE_GRANT).toBe("The owner or an admin gives one in Settings → Code and releases.");
  });
});

describe("decision 266: no release beside the preview's", () => {
  it("with newer approved work, Update preview takes Release to customers' place, and builds the newest merged commit", async () => {
    show({ kind: "update-preview", task: shipTask("tsk_b", SHA_B, "Add a filter") });
    expect(screen.queryByRole("button", { name: "Release to customers" })).toBeNull();
    expect(document.body).toHaveTextContent("Update the preview first, so it includes the newest approved work: Add a filter, merged as bbbbbbb.");
    await userEvent.click(within(await open("Update preview")).getByRole("button", { name: "Update preview" }));
    await screen.findByText(/keeps serving its current build/);
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/tasks/tsk_b/preview", body: { commit_sha: SHA_B }, key: expect.any(String) }]);
  });

  it("beside an older preview, shows the newest merge's release already asked for or going live, and keeps Update preview for managers", async () => {
    const merged = (id: string, sha: string, at: number, release: unknown = { exists: false }) =>
      shipTaskOf({ id, title: `Task ${id}` }, { ok: true, data: { merge: { state: "succeeded", reason: null, observed_at: at, sha, requested_by: null }, release } }) as ShipTask;
    const older = { ...serving, requested_at: 150, served_at: 160, finished_at: 160 };
    const planOf = (release: unknown) =>
      releasePlan({ read: { kind: "read", preview: { state: "active", serving: older, replacement: null, default_host: "p.podster.site", custom_host: null } }, tasks: [merged("tsk_a", SHA_A, 100), merged("tsk_b", SHA_B, 200, release)], failedChecks: 0, isPublic: true, archived: false });
    const pending = (state: string) => ({ exists: true, release_id: `rel_${"0b".repeat(16)}`, commit_sha: SHA_B, state, observed_at: 1, failure_code: null, served: false, result_url: null, waiting: null });
    const BEHIND = "The preview doesn't include the newest approved work yet: Task tsk_b, merged as bbbbbbb.";
    const cases: [unknown, string][] = [
      [pending("awaiting_approval"), "A release of commit bbbbbbb waits for the owner or an admin to approve it."],
      [pending("uploading"), "A release of commit bbbbbbb is going out to customers."],
      [null, RELEASE_STATUS_HIDDEN],
    ];
    for (const [release, text] of cases) {
      for (const managesPreview of [true, false]) {
        const { unmount } = show(planOf(release), { managesPreview });
        expect(document.body).toHaveTextContent(text);
        expect(document.body).toHaveTextContent(BEHIND);
        expect(document.body).not.toHaveTextContent("Reload to try again");
        expect(screen.queryByRole("button", { name: /Release/ })).toBeNull();
        // Update preview to the owner and admins only, as today.
        expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(managesPreview ? ["Update preview"] : []);
        unmount();
      }
    }
    // The control beside a waiting release asks for the newest merged commit's preview, as step 3's own one does.
    show(planOf(pending("awaiting_approval")));
    await userEvent.click(within(await open("Update preview")).getByRole("button", { name: "Update preview" }));
    await screen.findByText(/keeps serving its current build/);
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/tasks/tsk_b/preview", body: { commit_sha: SHA_B }, key: expect.any(String) }]);
  });

  it("with no release pending for the newest merge, still offers Update preview in step 3's own place", () => {
    const merged = (id: string, sha: string, at: number) => shipTaskOf({ id, title: `Task ${id}` }, { ok: true, data: { merge: { state: "succeeded", reason: null, observed_at: at, sha, requested_by: null }, release: { exists: false } } }) as ShipTask;
    const older = { ...serving, requested_at: 150, served_at: 160, finished_at: 160 };
    show(releasePlan({ read: { kind: "read", preview: { state: "active", serving: older, replacement: null, default_host: "p.podster.site", custom_host: null } }, tasks: [merged("tsk_a", SHA_A, 100), merged("tsk_b", SHA_B, 200)], failedChecks: 0, isPublic: true, archived: false }));
    expect(document.body).toHaveTextContent("Update the preview first, so it includes the newest approved work: Task tsk_b, merged as bbbbbbb.");
    expect(screen.getByRole("button", { name: "Update preview" })).toBeInTheDocument();
  });

  it("says a release status hidden from this viewer plainly, never asking them to reload", () => {
    show({ kind: "unchecked", hidden: true });
    // Per task, as the API hides it (a viewer shown that task's merge alone), never claimed for the whole room.
    expect(RELEASE_STATUS_HIDDEN).toBe("Podster doesn't show you the release status of this finished task, so Ship offers no release here.");
    expect(document.body).toHaveTextContent(RELEASE_STATUS_HIDDEN);
    expect(document.body).not.toHaveTextContent("Reload");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Update preview only to the owner and admins, by the release configuration's answer", () => {
    show({ kind: "update-preview", task: shipTask("tsk_b", SHA_B) }, { managesPreview: false });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("while previews are on and nothing is current, offers no release at all", () => {
    for (const plan of [{ kind: "make-preview" }, { kind: "wait-preview" }, { kind: "unchecked" }, { kind: "unknown" }] as ReleasePlan[]) {
      const { unmount } = show(plan);
      expect(screen.queryByRole("button", { name: /Release/ })).toBeNull();
      unmount();
    }
  });

  it("offers a direct release only while previews are off, naming the commit", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 200, body: { id: `rel_${"0c".repeat(16)}`, state: "awaiting_approval" } };
    show({ kind: "direct", task: shipTask("tsk_b", SHA_B) as ShipTask & { mergeSha: string }, env: null, envOnly: false });
    expect(document.body).toHaveTextContent("Previews are switched off on this Podster deployment");
    const dialog = await open("Release to customers");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Release commit bbbbbbb to customers?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    await screen.findByText(/Commit bbbbbbb waits for the owner or an admin/);
    expect(sent.map((s) => s.body)).toEqual([{ task_id: "tsk_b", commit_sha: SHA_B }]);
  });
});

describe("what the server says, said", () => {
  it("a private room says it can't release, and offers no control (decision 251)", () => {
    show({ kind: "private" });
    expect(document.body).toHaveTextContent(PRIVATE_CANT_RELEASE);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a release waiting for approval shows as waiting, with its build, and isn't asked for again", () => {
    show({ kind: "waiting", release: { exists: true, release_id: REL_A, commit_sha: SHA_A, state: "awaiting_approval", observed_at: 1, failure_code: null, served: false, result_url: null, waiting: null }, task: shipTask("tsk_a", SHA_A), build: BUILD });
    expect(document.body).toHaveTextContent("A release of build bld_1a1a1a1a waits for the owner or an admin to approve it.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("history and going back", () => {
  const REL_B = `rel_${"0b".repeat(16)}`;
  const REL_C = `rel_${"0c".repeat(16)}`;
  const AT = Date.UTC(2026, 10, 28, 17, 45);
  const record = (id: string, sha: string, state: string, served: boolean, number: number | null, extra: Record<string, unknown> = {}) => ({ id, number, task_id: "tsk_a", commit_sha: sha, state, served, requested_at: AT - 60_000, approved_at: AT - 30_000, finished_at: AT, rollback_to: null, failure_code: null, ...extra });
  const page = (numbered = true) => ({ ok: true as const, data: { releases: [record(REL_C, SHA_B, "awaiting_approval", false, numbered ? 3 : null, { approved_at: null, finished_at: null }), record(REL_B, SHA_B, "served", true, numbered ? 2 : null, { task_id: "tsk_b", finished_at: null, rollback_to: REL_A }), record(REL_A, SHA_A, "replaced", false, numbered ? 1 : null)], next_cursor: null } });
  const titles = { tsk_a: HOSTILE, tsk_b: "Task b" };
  const history = (mayGoBack = true, numbered = true) => render(<ReleaseHistory roomId="ws_1" history={historyRead(page(numbered))!} titles={titles} mayGoBack={mayGoBack} repository={null} />);

  it("lists live first, then earlier releases by their number in the room, with the server's time in UTC", () => {
    history();
    const rows = within(screen.getByRole("list", { name: "Release history" })).getAllByRole("listitem");
    // The release still awaiting approval is step 3's, and isn't repeated here.
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/^r2bbbbbbb.*Nov 28, 5:44 PM UTC.*went back to r1.*Live$/), expect.stringMatching(/^r1aaaaaaa.*Nov 28, 5:45 PM UTC.*Replaced by a later release · changes kept/)]);
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(screen.getByRole("region", { name: "History" })).not.toHaveTextContent("Only releases of tasks you can see");
  });

  it("names no release by number when the server gave none, and says the list is only what the viewer may see", () => {
    history(true, false);
    const rows = within(screen.getByRole("list", { name: "Release history" })).getAllByRole("listitem");
    expect(rows[0].textContent).toMatch(/^bbbbbbb/);
    expect(rows[0]).toHaveTextContent("went back to an earlier release");
    expect(screen.getByRole("region", { name: "History" })).toHaveTextContent("Only releases of tasks you can see are listed.");
  });

  it("asks first, says it needs approval, then sends the rollback with no body and shows the server's answer", async () => {
    replies[`POST /api/v1/workspaces/ws_1/releases/${REL_A}/rollback`] = { status: 200, body: { id: `rel_${"0d".repeat(16)}`, state: "awaiting_approval", rollback_to: REL_A } };
    history();
    const dialog = await open("Go back to the release of commit aaaaaaa");
    expect(dialog).toHaveTextContent("It needs approval by the owner or an admin");
    expect(sent).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to go back" }));
    expect(await screen.findByText("Asked. Going back to commit aaaaaaa waits for the owner or an admin to approve it.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: `/api/v1/workspaces/ws_1/releases/${REL_A}/rollback`, body: {}, key: expect.any(String) }]);
  });

  it("says a refusal beside it", async () => {
    replies[`POST /api/v1/workspaces/ws_1/releases/${REL_A}/rollback`] = { status: 409, body: { error: { code: "rollback_target_invalid" } } };
    history();
    await userEvent.click(within(await open("Go back to the release of commit aaaaaaa")).getByRole("button", { name: "Ask to go back" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("can't be gone back to");
  });

  it("offers no going back without a deployment grant, and keeps a task's title as text, out of every control", () => {
    const { container } = history(false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent(HOSTILE);
  });

  it("says plainly when there's nothing to show, and that a long history is cut at 50", () => {
    const { container } = render(<ReleaseHistory roomId="ws_1" history={{ kind: "rows", rows: [], more: true, numbered: true, records: [] }} titles={{}} mayGoBack repository={null} />);
    expect(container).toHaveTextContent("No release has gone live, left or ended yet.");
    expect(container).toHaveTextContent("Showing the newest 50 releases.");
  });

  it("says a failed read as a failure", () => {
    const { container } = render(<ReleaseHistory roomId="ws_1" history={{ kind: "failed" }} titles={{}} mayGoBack repository={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(container).not.toHaveTextContent("No release");
  });

  it("where the list is refused, shows each checked task's latest release, with Go back, as before", async () => {
    const status = (id: string, sha: string, state: string, served: boolean) => ({ exists: true, release_id: id, commit_sha: sha, state, observed_at: AT, failure_code: null, served, result_url: null, waiting: null });
    const tasks = [shipTask("tsk_a", SHA_A, "Task a", status(REL_A, SHA_A, "replaced", false)), shipTask("tsk_b", SHA_B, "Task b", status(REL_B, SHA_B, "served", true))];
    const read = historyRead({ ok: false, status: 403, code: "not_allowed" }, tasks)!;
    render(<ReleaseHistory roomId="ws_1" history={read} titles={titles} mayGoBack repository={null} />);
    const rows = within(screen.getByRole("list", { name: "Release history" })).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/^bbbbbbb.*Live$/), expect.stringContaining("Replaced by a later release")]);
    expect(screen.getByRole("region", { name: "History" })).toHaveTextContent("Each finished task's latest release, for the 2 tasks Ship read.");
    replies[`POST /api/v1/workspaces/ws_1/releases/${REL_A}/rollback`] = { status: 200, body: {} };
    await userEvent.click(within(await open("Go back to the release of commit aaaaaaa")).getByRole("button", { name: "Ask to go back" }));
    expect(sent).toEqual([{ method: "POST", url: `/api/v1/workspaces/ws_1/releases/${REL_A}/rollback`, body: {}, key: expect.any(String) }]);
  });

  it("where the list is refused and the task read failed, says the failure, with no count", () => {
    const { container } = render(<ReleaseHistory roomId="ws_1" history={historyRead({ ok: false, status: 403, code: "not_allowed" }, [], true)!} titles={{}} mayGoBack repository={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(container).not.toHaveTextContent("tasks Ship read");
  });

  it("has no accessibility violations", async () => {
    const { container } = history();
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});

describe("agent text", () => {
  it("stays out of every label and confirmation verb, and is shown as text", async () => {
    const { container } = show({ kind: "update-preview", task: shipTask("tsk_b", SHA_B, HOSTILE) });
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent(HOSTILE);
    const dialog = await open("Update preview");
    for (const button of within(dialog).getAllByRole("button")) expect(button.textContent).not.toContain("Fix");
    expect(within(dialog).getByRole("heading").textContent).not.toContain("Fix");
  });

  it("has no accessibility violations", async () => {
    const { container } = show(fromPreview);
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});

describe("a release that carries only variable changes (decision 277)", () => {
  const changes = { added: ["SHOP_TZ", "SUPPORT_EMAIL"], changed: ["CURRENCY"], removed: ["OLD_FLAG"] };
  const envOnly: ReleasePlan = { kind: "from-preview", serving, task: shipTask("tsk_a", SHA_A), included: 0, storage: false, env: changes, envOnly: true };

  it("says it carries only variable changes, lists them by name, and asks for the live commit's build again", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 200, body: { id: `rel_${"0c".repeat(16)}`, state: "awaiting_approval" } };
    show(envOnly);
    expect(document.body).toHaveTextContent(ENV_ONLY);
    expect(document.body).not.toHaveTextContent("Nothing new to release");
    const list = screen.getByRole("list", { name: "Variable changes" });
    expect(list).toHaveTextContent("Added: SHOP_TZ, SUPPORT_EMAIL");
    expect(list).toHaveTextContent("Changed: CURRENCY");
    expect(list).toHaveTextContent("Removed: OLD_FLAG");
    const dialog = await open("Release to customers");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Release the app's variable changes to customers?");
    expect(dialog).toHaveTextContent(BUILD);
    expect(dialog).toHaveTextContent(ENV_ONLY);
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    await screen.findByText(/Build bld_1a1a1a1a waits for the owner or an admin/);
    // The same request as any release from a preview: the room decides it, and the approval names the variables' version.
    expect(sent.map((s) => s.body)).toEqual([{ task_id: "tsk_a", commit_sha: SHA_A, from_preview: REL_A }]);
  });

  it("lists only the kinds of change there are, and says so where the server couldn't compare", () => {
    const { unmount } = show({ ...envOnly, env: { added: [], changed: ["CURRENCY"], removed: [] } } as ReleasePlan);
    expect(screen.getByRole("list", { name: "Variable changes" }).textContent).toBe("Changed: CURRENCY");
    unmount();
    show({ ...envOnly, env: "unlisted" } as ReleasePlan);
    expect(document.body).toHaveTextContent(ENV_UNLISTED);
  });

  it("names variable changes beside new code, and offers no control without a grant", () => {
    const { unmount } = show({ ...fromPreview, env: changes } as ReleasePlan);
    expect(document.body).toHaveTextContent("It also carries changes to the app's variables.");
    expect(document.body).not.toHaveTextContent(ENV_ONLY);
    unmount();
    show(envOnly, { mayRelease: false });
    expect(screen.queryByRole("button", { name: "Release to customers" })).toBeNull();
    expect(document.body).toHaveTextContent(RELEASE_NEEDS_GRANT);
  });

  it("with previews on and the live commit the newest, releases the variables directly without claiming previews are off", async () => {
    show({ kind: "direct", task: shipTask("tsk_a", SHA_A) as ShipTask & { mergeSha: string }, env: changes, envOnly: true, previewsOn: true });
    expect(document.body).toHaveTextContent("Customers already have everything approved so far, so there's no new code to try in a preview.");
    expect(document.body).toHaveTextContent(ENV_ONLY);
    expect(document.body).not.toHaveTextContent("Previews are switched off");
    const dialog = await open("Release to customers");
    expect(dialog).toHaveTextContent("It's the code customers already have.");
    expect(dialog).not.toHaveTextContent("Nobody tried it in a preview first.");
  });

  it("offers nothing when neither the commit nor the variables changed, and says why for a static site", () => {
    const { unmount } = show({ kind: "nothing-new" });
    expect(document.body).toHaveTextContent("Nothing new to release.");
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    show({ kind: "nothing-new", staticEnv: true });
    expect(document.body).toHaveTextContent(STATIC_ENV);
  });
});

describe("where a release comes from (issue 835, slice R3)", () => {
  const candidate = (over: Partial<Candidate> = {}): Candidate => ({ branch: "main", sha: SHA_A, taskId: "tsk_a", tasksSinceLive: ["tsk_a", "tsk_c"], liveTasks: [], liveReleaseId: REL_A, state: "ready", ...over });
  const showWith = (c: Candidate, titles: Record<string, string> = {}) => render(<ReleaseStep roomId="ws_1" plan={fromPreview} mayRelease managesPreview candidate={c} titles={titles} liveName="r12" liveCommit={SHA_B} />);

  it("names the branch, the commit and the tasks since the live release, titles as plain text, as the demo does", () => {
    showWith(candidate(), { tsk_a: HOSTILE, tsk_c: "Spanish" });
    expect(document.body).toHaveTextContent(`From main at ${SHA_A.slice(0, 7)} · includes 2 tasks since r12 (${HOSTILE}, Spanish)`);
    expect(document.querySelector("img")).toBeNull();
  });

  it("says nothing of a candidate that isn't the commit this step would release, and shows no card before a refusal", () => {
    showWith(candidate({ sha: SHA_B, state: "unexpected" }));
    expect(document.body).not.toHaveTextContent("From main at");
    expect(document.body).not.toHaveTextContent("Not published");
  });

  it.each([
    ["release_candidate_stale", "This isn't the newest build on main any more", "Release the newest instead"],
    ["release_would_discard_live", "This build doesn't include what customers have now", "Roll back…"],
    ["release_branch_unexpected", "main on GitHub isn't where Podster left it", null],
  ])("after a request refused %s, shows the demo's Not published panel, and Dismiss clears it", async (code, title, action) => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: code === "release_branch_unexpected" ? 409 : 409, body: { error: { code, message: code } } };
    showWith(candidate());
    const dialog = await open("Release to customers");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    const panel = (await screen.findByText(title)).closest("[data-slot=panel]") as HTMLElement;
    expect(panel).toHaveTextContent("Not published");
    if (action) expect(within(panel).getByText(action)).toBeInTheDocument();
    if (code !== "release_would_discard_live") expect(panel).toHaveTextContent("customers still get r12");
    await userEvent.click(within(panel).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(title)).toBeNull();
  });

  it("says a merge not promoted to the release branch yet, offering no newest build to release instead (issue 951)", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 409, body: { error: { code: "release_candidate_stale", message: "x", details: { candidate_sha: SHA_B, reason: "not_promoted" } } } };
    showWith(candidate({ branch: "release" }));
    const dialog = await open("Release to customers");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    const panel = (await screen.findByText("This build isn't on release yet")).closest("[data-slot=panel]") as HTMLElement;
    expect(panel).toHaveTextContent("To release this, promote it to release first. Nothing was published, and customers still get r12.");
    expect(within(panel).queryByText("Release the newest instead")).toBeNull();
  });

  it("says a merge Podster hasn't confirmed yet, and Try again reads Ship again rather than resending (issue 951)", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 409, body: { error: { code: "merge_not_confirmed", message: "x" } } };
    showWith(candidate());
    const dialog = await open("Release to customers");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    const panel = (await screen.findByText("Podster hasn't confirmed this merge yet")).closest("[data-slot=panel]") as HTMLElement;
    expect(panel).toHaveTextContent("Not published");
    expect(panel).toHaveTextContent("Try again in a few minutes.");
    const posts = sent.filter((s) => s.method === "POST").length;
    const refreshes = routerCalls.refresh;
    await userEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(routerCalls.refresh).toBe(refreshes + 1);
    expect(sent.filter((s) => s.method === "POST")).toHaveLength(posts);
    expect(screen.queryByText("Podster hasn't confirmed this merge yet")).toBeNull();
  });

  it("shows release_branch_unverified (503) as the demo's panel with Try again, which repeats the same attempt under its key", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 503, body: { error: { code: "release_branch_unverified", message: "x" } } };
    showWith(candidate());
    const dialog = await open("Release to customers");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    const panel = (await screen.findByText("Podster couldn't check main on GitHub")).closest("[data-slot=panel]") as HTMLElement;
    expect(panel).toHaveTextContent("Not published");
    expect(panel).toHaveTextContent("So nothing was published. Customers still get r12. Try again in a few minutes.");
    expect(document.body).not.toHaveTextContent("We can't tell whether this saved");
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 200, body: { id: `rel_${"0e".repeat(16)}`, state: "awaiting_approval" } };
    await userEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/waits for the owner or an admin/)).toBeInTheDocument();
    expect(screen.queryByText("Podster couldn't check main on GitHub")).toBeNull();
    const posts = sent.filter((s) => s.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]!.key).toBe(posts[0]!.key);
    expect(posts[1]!.body).toEqual(posts[0]!.body);
  });

  it("has no accessibility violations with the panel shown", async () => {
    replies["POST /api/v1/workspaces/ws_1/releases"] = { status: 409, body: { error: { code: "release_branch_unexpected", message: "x" } } };
    const { container } = showWith(candidate());
    const dialog = await open("Release to customers");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    await screen.findByText("Not published");
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});

describe("a separate Release branch's candidate (issue 835, slice R5)", () => {
  const CANDIDATE = "c".repeat(40);
  const branchCandidate: Candidate = { branch: "release", sha: CANDIDATE, taskId: null, tasksSinceLive: ["tsk_a"], liveTasks: [], liveReleaseId: REL_A, state: "ready" };
  const showCandidate = (plan: ReleasePlan, opts: { mayRelease?: boolean; managesPreview?: boolean } = {}) =>
    render(<ReleaseStep roomId="ws_1" plan={plan} mayRelease={opts.mayRelease ?? true} managesPreview={opts.managesPreview ?? true} candidate={branchCandidate} titles={{ tsk_a: "Spanish" }} liveName="r12" liveCommit={SHA_B} />);

  it("offers to preview an unpreviewed candidate, and releases it by the head it shows", async () => {
    replies["POST /api/v1/workspaces/ws_1/release-candidate/preview"] = { status: 200, body: { id: `rel_${"0d".repeat(16)}`, state: "queued" } };
    showCandidate({ kind: "candidate", sha: CANDIDATE, preview: null, previewsOn: true });
    expect(document.body).toHaveTextContent("From release at ccccccc · includes 1 task since r12 (Spanish)");
    expect(document.body).toHaveTextContent("Not previewed yet. A promotion makes a new build");
    const previewDialog = await open("Preview the release candidate");
    await userEvent.click(within(previewDialog).getByRole("button", { name: "Make preview" }));
    expect(await screen.findByText(/until the release candidate answers/)).toBeInTheDocument();
    const releaseDialog = await open("Release to customers");
    expect(releaseDialog).toHaveTextContent("This build wasn't previewed.");
    await userEvent.click(within(releaseDialog).getByRole("button", { name: "Ask to release" }));
    expect(await screen.findByText(/waits for the owner or an admin to approve it/)).toBeInTheDocument();
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ["/api/v1/workspaces/ws_1/release-candidate/preview", { expected_sha: CANDIDATE }],
      ["/api/v1/workspaces/ws_1/releases", { candidate: "release_branch_head", expected_sha: CANDIDATE }],
    ]);
  });

  it("publishes the candidate's preview build when the preview shows it, and offers no preview of it again", async () => {
    const previewed = { ...serving, task_id: null, commit_sha: CANDIDATE, storage_warning: false };
    showCandidate({ kind: "candidate", sha: CANDIDATE, preview: previewed, previewsOn: true });
    expect(document.body).toHaveTextContent("The preview shows this build.");
    expect(screen.queryByRole("button", { name: "Preview the release candidate" })).toBeNull();
    const dialog = await open("Release to customers");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Release build bld_1a1a1a1a to customers?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to release" }));
    await screen.findByText(/waits for the owner or an admin/);
    expect(sent[0].body).toEqual({ candidate: "release_branch_head", expected_sha: CANDIDATE, from_preview: REL_A });
  });

  it("offers neither control to someone without a grant who doesn't manage previews, and says to promote when nothing is new", () => {
    const { unmount } = showCandidate({ kind: "candidate", sha: CANDIDATE, preview: null, previewsOn: true }, { mayRelease: false, managesPreview: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body).toHaveTextContent(RELEASE_NEEDS_GRANT);
    unmount();
    showCandidate({ kind: "promote-first" });
    expect(document.body).toHaveTextContent("Nothing new on release since r12. Customers get only what's on it, so promote it from the preview above first.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("approved work whose merge Podster hasn't confirmed yet (issue 951)", () => {
  const asked = (id: string, title: string, state = "requested") =>
    shipTaskOf({ id, title }, { ok: true, data: { merge: { state, reason: null, observed_at: null, sha: null, requested_by: null }, release: { exists: false } } }) as ShipTask;

  it("lists it as confirming, titles as plain text, and says it can be released once confirmed", () => {
    render(<ApprovedWork tasks={[asked("tsk_f", HOSTILE), shipTask("tsk_a", SHA_A, "Spanish")]} read={{ kind: "read", preview: null }} repository={null} failedChecks={0} unchecked={0} />);
    const list = screen.getByRole("list", { name: "Approved, merge not confirmed yet" });
    expect(list).toHaveTextContent(HOSTILE);
    expect(list).toHaveTextContent("Confirming merge");
    expect(document.querySelector("img")).toBeNull();
    expect(document.body).toHaveTextContent(CONFIRMING_MERGE);
    // The confirmed merge is approved work as before; the confirming one isn't among it.
    expect(within(screen.getByRole("list", { name: "Approved, not live yet" })).queryByText(HOSTILE)).toBeNull();
  });

  it("doesn't say nothing waits while a merge is still being confirmed", () => {
    render(<ApprovedWork tasks={[asked("tsk_f", "French", "outcome_unknown")]} read={{ kind: "read", preview: null }} repository={null} failedChecks={0} unchecked={0} />);
    expect(document.body).not.toHaveTextContent("Nothing approved and merged waits to go live.");
    expect(document.body).toHaveTextContent("Confirming merge");
  });
});
