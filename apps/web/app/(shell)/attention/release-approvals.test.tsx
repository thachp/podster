import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { WHAT_AN_APP_IS } from "../w/[id]/settings/release-model";
import type { ApprovalItem } from "./attention-model";
import type { Approvals } from "./load-attention";
import { PREVIEW_DIFFERENCES, STORAGE_WARNING } from "../w/[id]/ship/preview-model";
import { parseApprovals } from "./attention-model";
import { APPROVAL_ENDED, ApprovalCard, ApprovalNotes, approvalsComplete, explainApprovalRefusal } from "./release-approvals";

// M6 step 10(b): release approvals on Today, wired to approveRelease and declineRelease, as Today cards (DEMO-TO-WEB.md slice 4).

const SHA = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const REL = `rel_${"a1".repeat(16)}`;
const item = (over: Partial<ApprovalItem["release"]> = {}): ApprovalItem => ({ workspace: "ws_1", workspaceName: "Billing", release: { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1, ...over } });
const read = (items: ApprovalItem[], over: Partial<Extract<Approvals, { state: "read" }>> = {}): Approvals => ({ state: "read", items, failedRooms: 0, fullRooms: 0, uncheckedRooms: 0, ...over });

let sent: { url: string; method: string; key: string | null; body: unknown }[];
let reply: () => Response;

beforeEach(() => {
  setUrl("/attention");
  sent = [];
  reply = () => new Response(JSON.stringify({ id: REL, state: "queued" }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method ?? "GET", key: new Headers(init?.headers).get("idempotency-key"), body: init?.body });
    return reply();
  });
});

/** What Today renders for approvals: its notes, then a card per release. */
const show = (approvals: Approvals) =>
  render(
    <section aria-label="Release approvals">
      <ApprovalNotes approvals={approvals} />
      {approvals.state === "read" ? approvals.items.map((item) => <ApprovalCard key={item.release.id} item={item} me="per_me" names={{ per_r: "Rae" }} taskTitle={item.release.task_id ? "Ship the todo app" : undefined} />) : null}
    </section>,
  );

describe("release approvals on Today", () => {
  it("has no card and nothing to decide while release is off, and the list counts as whole", () => {
    show({ state: "unavailable" });
    const section = screen.getByRole("region", { name: /Release approvals/ });
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).queryByRole("link")).toBeNull();
    expect(section.textContent).toBe("");
    expect(approvalsComplete({ state: "unavailable" })).toBe(true);
  });

  it("is a card by its commit, room, task and who asked, orange because the list was answered to this approver", () => {
    show(read([item()]));
    const section = screen.getByRole("region", { name: /Release approvals/ });
    const card = within(section).getByRole("article", { name: "Release of commit a1b2c3d4e5f6" });
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(card).toHaveAccessibleDescription("Release waiting for your approval");
    expect(within(card).getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" })).toHaveAttribute("data-kind", "need");
    expect(within(card).getByRole("button", { name: "Decline release of commit a1b2c3d4e5f6" })).toHaveAttribute("data-kind", "plain");
    expect(section).toHaveTextContent("Release of commit a1b2c3d4e5f6");
    expect(section).toHaveTextContent("Ship the todo app · Billing · Asked for by Rae");
    expect(within(section).getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Decline release of commit a1b2c3d4e5f6" })).toBeInTheDocument();
  });

  it("confirms an approval repeating what a released app is, then sends it once with a key, and refreshes", async () => {
    const user = userEvent.setup();
    show(read([item()]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(WHAT_AN_APP_IS);
    expect(dialog).toHaveTextContent("exactly commit a1b2c3d4e5f6");
    expect(sent).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(1));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `/api/v1/workspaces/ws_1/releases/${REL}/approve`, method: "POST", body: undefined });
    expect(sent[0].key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("says the variables a release changes in the approval dialog too, not only on the card (staging, 2026-11-30)", async () => {
    const user = userEvent.setup();
    show(read([item({ env_version: 2, env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] }, env_static: false })]));
    const words = "App variables: this release adds SHOP_TZ.";
    expect(screen.getByRole("article", { name: "Release of commit a1b2c3d4e5f6" })).toHaveTextContent(words);
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(words);
  });

  it("declines through its own route, and the confirmation says nothing is uploaded", async () => {
    const user = userEvent.setup();
    show(read([item()]));
    await user.click(screen.getByRole("button", { name: "Decline release of commit a1b2c3d4e5f6" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Nothing is uploaded");
    expect(dialog).not.toHaveTextContent(WHAT_AN_APP_IS);
    await user.click(within(dialog).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe(`/api/v1/workspaces/ws_1/releases/${REL}/decline`);
  });

  it("says why when refused, and retries a lost answer under the same key", async () => {
    const user = userEvent.setup();
    reply = () => new Response(JSON.stringify({ error: { code: "release_not_available", message: "x" } }), { status: 409 });
    show(read([item()]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("isn't available on this Podster deployment yet. Nothing changed.");
    reply = () => new Response("{}", { status: 500 });
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("We can't tell whether this was recorded"));
    expect(sent).toHaveLength(2);
    expect(sent[0].key).toBe(sent[1].key);
    expect(routerCalls.refresh).toBe(0);
  });

  it("says so when the approval's recheck ended the release, and keeps the row until a reload", async () => {
    const user = userEvent.setup();
    reply = () => new Response(JSON.stringify({ id: REL, state: "failed", failure_code: "requester_lost_authority" }), { status: 200 });
    show(read([item()]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(APPROVAL_ENDED);
    expect(routerCalls.refresh).toBe(0);
    expect(explainApprovalRefusal("invalid_transition", 409)).toMatch(/isn't waiting for approval any more\. .*Nothing changed/);
    expect(explainApprovalRefusal("release_address_pending", 503)).toMatch(/Nothing changed\. Try again/);
    expect(explainApprovalRefusal("release_label_taken", 409)).toMatch(/operators have been told\. Nothing changed/);
  });

  it("says when it couldn't check every room, and never calls a partial list empty", () => {
    show(read([], { failedRooms: 1, uncheckedRooms: 2 }));
    const section = screen.getByRole("region", { name: /Release approvals/ });
    expect(section).toHaveTextContent("Couldn't check 1 workroom");
    expect(section).toHaveTextContent("2 more weren't checked");
    expect(approvalsComplete(read([], { failedRooms: 1 }))).toBe(false);
  });

  it("a failed read says so, and nothing else stands in for it", () => {
    const { unmount } = show({ state: "failed" });
    expect(screen.getByText(/Couldn't check which releases wait for your approval/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Try again/);
    expect(approvalsComplete({ state: "failed" })).toBe(false);
    unmount();
    show({ state: "none" });
    expect(screen.getByRole("region", { name: /Release approvals/ }).textContent).toBe("");
    expect(approvalsComplete(read([]))).toBe(true);
    expect(explainApprovalRefusal("standing_unknown", 503)).toMatch(/Nothing changed/);
    expect(explainApprovalRefusal("not_allowed", 403)).toMatch(/owner and admins/);
  });

  it("passes axe with a release listed and with its confirmation open", async () => {
    const user = userEvent.setup();
    const { container } = show(read([item()]));
    const rules = { rules: { "color-contrast": { enabled: false } } };
    expect((await axe.run(container, rules)).violations.map((v) => v.id)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    expect((await axe.run(await screen.findByRole("alertdialog"), rules)).violations.map((v) => v.id)).toEqual([]);
  });
});

// M8 step 11: a release made from a preview is approved for exactly the build the dialog showed.
const BUILD = `bld_${"b7".repeat(16)}`;
/** Another build in the same answer: the one the preview shows now, and the one a second row was asked for from. */
const OTHER_BUILD = `bld_${"e9".repeat(16)}`;
const PREVIEW_REL = `rel_${"c3".repeat(16)}`;
const fromPreview = (over: Partial<ApprovalItem["release"]> = {}) =>
  item({ from_preview: PREVIEW_REL, build_id: BUILD, preview_served_at: Date.UTC(2026, 10, 27, 9, 30), storage_warning: false, preview_replaced: false, preview_notice: "server words", storage_notice: null, ...over });

describe("approving a release made from a preview", () => {
  it("shows the build in full, the commit, when it reached the preview, who asked, and the differences, then sends that build", async () => {
    const user = userEvent.setup();
    show(read([fromPreview()]));
    expect(screen.getByText("bld_b7b7b7b7")).toHaveAttribute("title", BUILD);
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(`exactly build ${BUILD}`);
    expect(dialog).toHaveTextContent("a1b2c3d4e5f6");
    expect(dialog).toHaveTextContent("2026-11-27 09:30 UTC");
    expect(dialog).toHaveTextContent("Rae");
    expect(dialog).toHaveTextContent(PREVIEW_DIFFERENCES);
    expect(dialog).not.toHaveTextContent("server words");
    expect(dialog).not.toHaveTextContent(STORAGE_WARNING);
    expect(dialog).not.toHaveTextContent("now shows a different build");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: `/api/v1/workspaces/ws_1/releases/${REL}/approve`, method: "POST" });
    expect(JSON.parse(String(sent[0].body))).toEqual({ build: BUILD });
  });

  it("warns when the preview has moved on, and repeats the storage warning, still approving the release's own build", async () => {
    const user = userEvent.setup();
    const other = { ...fromPreview({ id: `rel_${"d4".repeat(16)}`, commit_sha: "f".repeat(40), build_id: OTHER_BUILD }), workspace: "ws_1" };
    show(read([fromPreview({ preview_replaced: true, storage_warning: true }), other]));
    expect(screen.getByText(/the preview now shows a different build/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(`The preview now shows a different build. You are approving ${BUILD}, which was tested on 2026-11-27.`);
    expect(dialog).toHaveTextContent(STORAGE_WARNING);
    expect(dialog).not.toHaveTextContent(OTHER_BUILD);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe(`/api/v1/workspaces/ws_1/releases/${REL}/approve`);
    expect(JSON.parse(String(sent[0].body))).toEqual({ build: BUILD });
    expect(String(sent[0].body)).not.toContain(OTHER_BUILD);
  });

  it("says release_build_changed inline, and declining a preview's release still sends no body", async () => {
    const user = userEvent.setup();
    reply = () => new Response(JSON.stringify({ error: { code: "release_build_changed" } }), { status: 409 });
    show(read([fromPreview()]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/isn't the build this release was asked for.*Nothing changed\./);
    reply = () => new Response(JSON.stringify({ id: REL, state: "declined" }), { status: 200 });
    await user.click(screen.getByRole("button", { name: "Decline release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toBeUndefined();
  });

  it("reads the preview fields for shape, and refuses a preview release with no build", () => {
    const base = { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1 };
    expect(parseApprovals({ releases: [base], more: false })?.releases).toHaveLength(1);
    expect(parseApprovals({ releases: [{ ...base, from_preview: null, build_id: null }], more: false })?.releases).toHaveLength(1);
    expect(parseApprovals({ releases: [{ ...base, from_preview: PREVIEW_REL, build_id: BUILD, preview_replaced: true }], more: false })?.releases).toHaveLength(1);
    expect(parseApprovals({ releases: [{ ...base, from_preview: PREVIEW_REL, build_id: null }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, from_preview: PREVIEW_REL, build_id: "bld_x" }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, preview_replaced: "yes" }], more: false })).toBeNull();
  });

  it("passes axe with the preview dialog open", async () => {
    const user = userEvent.setup();
    show(read([fromPreview({ preview_replaced: true, storage_warning: true })]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    const rules = { rules: { "color-contrast": { enabled: false } } };
    expect((await axe.run(await screen.findByRole("alertdialog"), rules)).violations.map((v) => v.id)).toEqual([]);
  });
});

// Decision 277, stage 1: an approval names the app variables' version the release was asked under, and the card says
// what the release changes in them, by name only.
describe("the app's variables on an approval", () => {
  it("sends the release's env_version, says what it changes by name, and explains release_env_changed", async () => {
    const user = userEvent.setup();
    show(read([item({ env_version: 4, env_static: false, env_changes: { added: ["SHOP_TZ"], changed: ["SUPPORT"], removed: [] }, rollback_env_version: null })]));
    expect(screen.getByText("App variables: this release adds SHOP_TZ; changes SUPPORT.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(JSON.parse(String(sent[0].body))).toEqual({ env_version: 4 });
    expect(explainApprovalRefusal("release_env_changed", 409)).toMatch(/variables changed.*Nothing changed\./);
  });

  it("sends the release's services_version beside env_version (issue 892), and explains release_services_changed", async () => {
    const user = userEvent.setup();
    show(read([item({ env_version: 2, services_version: 3 })]));
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(JSON.parse(String(sent[0].body))).toEqual({ env_version: 2, services_version: 3 });
    expect(explainApprovalRefusal("release_services_changed", 409)).toMatch(/databases changed.*Nothing changed\./);
  });

  it("says a release of unknown kind gets them only if it carries code, and a static one gets none", () => {
    show(read([item({ env_version: 1, env_static: null, env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] } })]));
    expect(screen.getByText("App variables: this release adds SHOP_TZ, if it carries code; a static site gets none.")).toBeInTheDocument();
  });

  it("says a static release gets no variables (ENV-09)", () => {
    show(read([item({ env_version: 1, env_static: true, env_changes: { added: [], changed: [], removed: [] } })]));
    expect(screen.getByText("App variables: none. A static site gets no variables.")).toBeInTheDocument();
  });

  it("describes a rollback by the values the kept script had, and how today's differ", () => {
    show(read([item({ env_version: 2, env_static: false, rollback_env_version: 1, rollback_env: { names: ["SHOP_TZ", "SUPPORT"], changed_since: ["SHOP_TZ"], removed_since: ["SUPPORT"], added_since: ["NEW"] } })]));
    expect(screen.getByText("App variables: going back restores the variables that release had: SHOP_TZ, SUPPORT (SHOP_TZ changed since; SUPPORT removed since; NEW added since, which it won't get). If Podster has to upload it again, it gets today's variables instead.")).toBeInTheDocument();
  });

  it("says nothing of variables when nothing changes, and reads their fields for shape", () => {
    show(read([item({ env_version: 0, env_changes: { added: [], changed: [], removed: [] } })]));
    expect(screen.queryByText(/App variables/)).toBeNull();
    const base = { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1 };
    expect(parseApprovals({ releases: [{ ...base, env_version: 2, env_changes: null, rollback_env_version: 1 }], more: false })?.releases).toHaveLength(1);
    expect(parseApprovals({ releases: [{ ...base, env_version: "2" }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, env_static: "no" }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, rollback_env: { names: [], changed_since: [] } }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, env_version: 2, env_changes: { added: [1], changed: [], removed: [] } }], more: false })).toBeNull();
  });
});

// Issue 892, slice 4 (decision 279): the approval says which databases the release connects and disconnects, by binding
// name only, and a rollback that switches back to the kept script says it binds what that release had.
describe("the app's databases on an approval", () => {
  it("says which databases a release connects and disconnects, in the card and the dialog", async () => {
    const user = userEvent.setup();
    show(read([item({ env_version: 0, env_static: false, services_version: 2, services_changes: { added: ["ORDERS"], removed: ["SESSIONS"] }, services_switch: false })]));
    const words = "Databases: this release connects ORDERS; disconnects SESSIONS.";
    expect(screen.getByText(words)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Approve release of commit a1b2c3d4e5f6" }));
    expect(within(await screen.findByRole("alertdialog")).getByText(words)).toBeInTheDocument();
  });

  it("says a release of unknown kind binds them only if it carries code", () => {
    show(read([item({ services_version: 1, services_changes: { added: ["ORDERS"], removed: [] }, services_switch: false })]));
    expect(screen.getByText("Databases: this release connects ORDERS, if it carries code; a static site gets none.")).toBeInTheDocument();
  });

  it("describes a rollback that switches back by what the kept script had, and today's if it's uploaded again", () => {
    show(read([item({ env_version: 0, env_static: false, services_version: 2, services_changes: { added: ["ORDERS"], removed: [] }, services_switch: true })]));
    expect(screen.getByText("Databases: going back connects ORDERS, to bind what that release had. If Podster has to upload it again, it binds today's databases instead.")).toBeInTheDocument();
  });

  it("says nothing of databases when nothing changes, and reads their fields for shape", () => {
    show(read([item({ services_version: 0, services_changes: { added: [], removed: [] }, services_switch: false })]));
    expect(screen.queryByText(/Databases:/)).toBeNull();
    const base = { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1 };
    expect(parseApprovals({ releases: [{ ...base, services_version: 1, services_changes: null, services_switch: false }], more: false })?.releases).toHaveLength(1);
    expect(parseApprovals({ releases: [{ ...base, services_changes: { added: [1], removed: [] } }], more: false })).toBeNull();
    expect(parseApprovals({ releases: [{ ...base, services_switch: "yes" }], more: false })).toBeNull();
  });
});

describe("a database swapped under the same name on an approval (the review of PR 1018, item 1)", () => {
  it("says which names now point to a different database, though no name was added or removed", () => {
    show(read([item({ env_version: 0, env_static: false, services_version: 4, services_changes: { added: [], removed: [], repointed: ["CARTS", "ORDERS"] }, services_switch: false })]));
    expect(screen.getByText("Databases: CARTS and ORDERS now point to a different database.")).toBeInTheDocument();
  });

  it("says it beside a connect, and on a rollback that switches back", () => {
    show(read([item({ env_version: 0, env_static: false, services_version: 4, services_changes: { added: ["AUDIT"], removed: [], repointed: ["ORDERS"] }, services_switch: true })]));
    expect(screen.getByText("Databases: going back connects AUDIT, to bind what that release had; ORDERS now points to a different database. If Podster has to upload it again, it binds today's databases instead.")).toBeInTheDocument();
  });
});

describe("a database not made now on an approval (the 1018 delta review, L2)", () => {
  it("says the name isn't ready and holds the release, never that it points to a different database", () => {
    show(read([item({ env_version: 0, env_static: false, services_version: 4, services_changes: { added: [], removed: [], repointed: [], not_ready: ["ORDERS"] }, services_switch: false })]));
    expect(screen.getByText("Databases: ORDERS isn't ready, so this release can't go out until it is.")).toBeInTheDocument();
    expect(screen.queryByText(/different database/)).toBeNull();
  });

  it("says it after a connect and a repointed name, for several names, a new one included", () => {
    show(read([item({ env_version: 0, env_static: false, services_version: 4, services_changes: { added: ["AUDIT"], removed: [], repointed: ["CARTS"], not_ready: ["AUDIT", "ORDERS"] }, services_switch: false })]));
    expect(screen.getByText("Databases: this release connects AUDIT; CARTS now points to a different database. AUDIT and ORDERS aren't ready, so this release can't go out until they are.")).toBeInTheDocument();
  });

  it("says it only for code when the release may be a static site", () => {
    show(read([item({ env_version: 0, services_version: 4, services_changes: { added: ["AUDIT"], removed: [], repointed: [], not_ready: ["AUDIT"] }, services_switch: false })]));
    expect(screen.getByText("Databases: this release connects AUDIT, if it carries code; a static site gets none. AUDIT isn't ready, so this release can't go out until it is if it carries code.")).toBeInTheDocument();
  });

  it("refuses a not_ready list that isn't names", () => {
    const base = { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1 };
    expect(parseApprovals({ releases: [{ ...base, services_changes: { added: [], removed: [], repointed: [], not_ready: [1] } }], more: false })).toBeNull();
  });
});
