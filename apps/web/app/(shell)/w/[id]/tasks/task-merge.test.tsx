import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { TaskChangePanel, mergeLabel, type PullRequestChange } from "./task-change";
import { APPROVING_DOESNT_MERGE, APPROVING_DOESNT_SEND, APPROVING_MERGES_IF_ALLOWED, APPROVING_SENDS_IF_ALLOWED, approvingSays, canOfferMerge, explainMergeRefusal, failureSentence, mergeOffered, REVIEW_AGAIN, REVIEWER_UNKNOWN, reviewAgainRefusal, CONTROLLER_UNKNOWN_REASON, PUBLIC_SELF_MERGE_ACKNOWLEDGE, PUBLIC_SELF_MERGE_WARNING, SELF_MERGE_REASON, SELF_MERGE_REFUSAL, SELF_REVIEWED_WARNING } from "./task-merge";
import { verbFor } from "./task-model";
import type { Room, Task, TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";
import { MERGE_RELEASES_NOTHING } from "./release-stage";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const REVIEWED = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const ROOM: Room = { id: "ws_1", name: "Billing", owner: "per_o", members: [{ principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }, { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }] };
const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Design the API", instructions: "Write it", acceptance_criteria: null, requester: "per_r", assignee: "agt_a", reviewer: "per_rv", status: "completed", version: 5, due_at: null, follow_up_of: null, submission_no: 2, approved_submission_no: 2, needs_attention: false, ...over });
const change = (over: Partial<PullRequestChange> = {}): PullRequestChange => ({ provider_repo_id: 1, pr_number: 7, submission_no: 2, pr_state: "open", pr_draft: false, pr_observed_at: 1, commit_changed_at: null, watched: true, observed_head_sha: REVIEWED, head_observed_at: 1, head_in_repository: true, base_is_default: true, observed_base_sha: null, reviewed_commit_sha: REVIEWED, reviewed_base_sha: null, commit_changed: false, merge_state: "not_requested", merge_reason: null, merge_sha: null, merge_observed_at: null, merge_requested_by: null, merge_requested_at: null, merge_finished_at: null, ...over });
const detail = (over: Partial<PullRequestChange> | null | "absent" = {}, taskOver: Partial<Task> = {}): TaskDetail => ({ task: task(taskOver), ...(over === "absent" ? {} : { change: over === null ? null : change(over) }), submissions: [], artifacts: [], messages: [], history: [] });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });
const MERGE_GRANT = { id: "pg_1", principal_id: "per_me", action: "merge", delegated_by: "per_o", created_at: 1, expires_at: null, revoked_at: null, state: "live" };
const LINK = { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/billing", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 };

type Call = { url: string; method: string; body: unknown; key: string | null };
let calls: Call[];
let reads: { task: () => Response; grants: () => Response; repository: () => Response; merge: () => Response };

beforeEach(() => {
  calls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  reads = { task: () => json(200, detail()), grants: () => json(200, { grants: [MERGE_GRANT] }), repository: () => json(200, { request: null, repository: LINK }), merge: () => json(200, { task_id: "tsk_1", merge_state: "requested", commit_sha: REVIEWED, submission_no: 2, requested_at: 1 }) };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    if (url.endsWith("/repository/grants")) return reads.grants();
    if (url.endsWith("/repository")) return reads.repository();
    if (url.endsWith("/merge")) return reads.merge();
    return reads.task();
  });
});

const open = async (me = "per_me") => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me={me} names={{}} room={ROOM} resolve={(target) => ({ workspace: "ws_1", task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Design the API" });
  // The merge control is in the Release tab.
  fireEvent.click(screen.getByRole("tab", { name: "Release" }));
};
const repositoryReads = () => calls.filter((call) => call.url.includes("/repository"));

describe("merging from the task Sheet", () => {
  it("with managed repositories off, the task read has no change, and the Sheet reads nothing more", async () => {
    reads.task = () => json(200, detail("absent"));
    await open();
    expect(screen.queryByRole("heading", { name: "Release" })).toBeNull();
    expect(repositoryReads()).toEqual([]);
  });

  it("offers a merge grant's holder the merge, and confirms it naming the reviewed commit and the default branch before sending", async () => {
    await open();
    const button = await screen.findByRole("button", { name: "Merge reviewed commit" });
    expect(button).toHaveAccessibleDescription(/reviewed commit a1b2c3d4e5f6 into the repository's default branch, main/);
    await userEvent.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Merge reviewed commit a1b2c3d4e5f6?");
    expect(dialog).toHaveTextContent("into the repository's default branch, main");
    // M6: the confirmation says that merging releases nothing.
    expect(dialog).toHaveTextContent(MERGE_RELEASES_NOTHING);
    // The button's description is the paragraph it names, which carries the sentence as plain text.
    const described = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(described).not.toBeNull();
    expect(described).toHaveTextContent(MERGE_RELEASES_NOTHING);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    const sent = calls.find((call) => call.method === "POST")!;
    expect(sent).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/merge", body: { submission_no: 2, commit_sha: REVIEWED } });
    expect(sent.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses one key per intent: asking again after a lost answer sends the same key", async () => {
    reads.merge = () => json(500, {});
    await open();
    for (let i = 0; i < 2; i++) {
      await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
      await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(i + 1));
    }
    const keys = calls.filter((call) => call.method === "POST").map((call) => call.key);
    expect(keys[0]).toBe(keys[1]);
  });

  it("asks again after a failed merge under a new key, and retries that ask under its own", async () => {
    // Once the merge is asked for, the job runs and fails; the Sheet's next read says so, with when it ended.
    let asked = false;
    const firstMerge = reads.merge;
    reads.merge = () => {
      asked = true;
      return firstMerge();
    };
    reads.task = () => json(200, asked ? detail({ merge_state: "failed", merge_reason: "provider_refused", merge_requested_at: 100, merge_finished_at: 200 }) : detail());
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    // The control stays mounted. Now the asks are lost answers.
    reads.merge = () => json(500, {});
    for (let i = 0; i < 2; i++) {
      await userEvent.click(await screen.findByRole("button", { name: "Ask to merge again" }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
      await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(i + 2));
    }
    const [first, again, retried] = calls.filter((call) => call.method === "POST").map((call) => call.key);
    expect(again).not.toBe(first);
    expect(retried).toBe(again);
  });

  it("sends one request however fast Merge is pressed twice", async () => {
    let answer: (response: Response) => void = () => undefined;
    reads.merge = () => new Promise<Response>((done) => (answer = done)) as unknown as Response;
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    const confirm = within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" });
    await userEvent.click(confirm);
    await userEvent.click(confirm);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    answer(json(200, { task_id: "tsk_1", merge_state: "requested", commit_sha: REVIEWED, submission_no: 2, requested_at: 1 }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("passes axe with the control offered and with its confirmation open", async () => {
    await open();
    const button = await screen.findByRole("button", { name: "Merge reviewed commit" });
    const rules = { rules: { "color-contrast": { enabled: false } } };
    expect((await axe.run(screen.getByRole("dialog"), rules)).violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(button);
    expect((await axe.run(await screen.findByRole("alertdialog"), rules)).violations.map((v) => v.id)).toEqual([]);
  });

  it("shows the API's refusal as a sentence", async () => {
    reads.merge = () => refused(403, "self_merge");
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
    expect(await screen.findByText(SELF_MERGE_REFUSAL)).toBeInTheDocument();
  });

  it("says a 503 that recorded nothing as a refusal, not an unknown outcome", async () => {
    reads.merge = () => refused(503, "merge_unavailable");
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
    expect(await screen.findByText("Podster's merge isn't set up right now, so nothing was asked for.")).toBeInTheDocument();
  });

  it("offers nothing without a live merge grant", async () => {
    reads.grants = () => json(200, { grants: [{ ...MERGE_GRANT, action: "push" }] });
    await open();
    await waitFor(() => expect(repositoryReads().length).toBe(2));
    expect(screen.queryByRole("button", { name: "Merge reviewed commit" })).toBeNull();
  });

  it("names the default branch generically when the viewer can't read the repository", async () => {
    reads.repository = () => refused(403, "not_allowed");
    await open();
    expect(await screen.findByRole("button", { name: "Merge reviewed commit" })).toHaveAccessibleDescription(/into the repository's default branch\. Approving doesn't merge/);
  });
});

// Decision 186 as amended by the owner on 2026-11-20: in a private room, the person who controls the agent that wrote
// the work and approved it may merge it. The Sheet says so plainly; the API decides.
// Seen on staging 2026-11-27: a 403 `self_merge` showed at the Sheet's top, off screen, and the confirmation closed on
// what looked like nothing. Every refusal now shows beside the button, and stays after the confirmation closes.
describe("a refused merge, beside its button", () => {
  const confirmMerge = async () => {
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge" }));
  };
  const control = () => screen.getByRole("button", { name: "Merge reviewed commit" }).parentElement!;

  it.each([
    [403, "self_merge"], [404, "task_not_found"], [403, "grant_required"], [403, "grant_expired"], [403, "grant_stale"], [403, "public_participant"], [403, "self_review"], [403, "controller_departed"],
    [409, "task_not_linked"], [409, "repo_not_ready"], [409, "not_approved"], [409, "submission_mismatch"], [409, "commit_changed"], [409, "review_required"], [409, "change_unwatched"], [409, "change_not_found"],
    [409, "merge_already_requested"], [409, "already_merged"], [503, "standing_unknown"], [503, "merge_unavailable"], [429, "rate_limited"], [429, "merge_request_limit"], [400, "invalid_argument"],
    [403, "access_revoked"], [403, "agent_disconnected"], [409, "workspace_archived"], [404, "not_found"],
  ] as const)("%i %s shows its own sentence inline, and keeps it after the confirmation closes", async (status, code) => {
    reads.merge = () => refused(status, code);
    await open();
    await confirmMerge();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const sentence = explainMergeRefusal(code, status === 503 ? 409 : status);
    expect(await within(control()).findByRole("alert")).toHaveTextContent(sentence);
    // Only once: not also at the Sheet's top.
    expect(screen.getAllByRole("alert").filter((alert) => alert.textContent?.includes(sentence))).toHaveLength(1);
    // Still there after the confirmation opens and is dismissed again, which sends nothing.
    await userEvent.click(screen.getByRole("button", { name: "Merge reviewed commit" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(within(control()).getByRole("alert")).toHaveTextContent(sentence);
  });

  it("says self_merge plainly: who did the work, and who can merge it", async () => {
    reads.merge = () => refused(403, "self_merge");
    await open();
    await confirmMerge();
    const alert = await within(control()).findByRole("alert");
    expect(alert).toHaveTextContent(/you control the agent that did this work, or are it, or Podster can't confirm who controls that agent/);
    expect(alert).toHaveTextContent(/Someone who doesn't control that agent and holds a merge grant can merge it/);
    expect(alert).toHaveTextContent(/only in a private workroom, or in a public one if they're its owner, and only if they approved this commit themselves/);
    expect(alert).toHaveTextContent(/Nothing was asked for/);
    // Decision numbers stay in the code's comments, never on the page.
    expect(alert.textContent).not.toMatch(/decision/i);
  });

  it("names a code it doesn't know, inline", async () => {
    reads.merge = () => refused(403, "something_new");
    await open();
    await confirmMerge();
    expect(await within(control()).findByRole("alert")).toHaveTextContent("The merge wasn't asked for. You may no longer be allowed to do this. Podster refused this: something_new.");
  });

  it("clears the refusal when the merge is asked for again", async () => {
    reads.merge = () => refused(429, "rate_limited");
    await open();
    await confirmMerge();
    expect(await within(control()).findByRole("alert")).toHaveTextContent(/Too many merges/);
    reads.merge = () => json(200, { task_id: "tsk_1", merge_state: "requested", commit_sha: REVIEWED, submission_no: 2, requested_at: 1 });
    await confirmMerge();
    await waitFor(() => expect(screen.queryByText(/Too many merges/)).toBeNull());
  });
});

describe("the read's hint that this viewer can't merge", () => {
  it("says why and who can merge in place of the button, and sends nothing", async () => {
    reads.task = () => json(200, detail({ viewer_merge_refusal: "self_merge" }));
    await open();
    expect(await screen.findByText(SELF_MERGE_REASON)).toBeInTheDocument();
    expect(screen.getByText(APPROVING_DOESNT_MERGE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Merge reviewed commit" })).toBeNull();
    expect(screen.queryByText(/Merging asks Podster/)).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("says plainly when nobody can confirm who controls the agent, without telling the viewer they control it", async () => {
    reads.task = () => json(200, detail({ viewer_merge_refusal: "self_merge_controller_unknown" }));
    await open();
    expect(await screen.findByText(CONTROLLER_UNKNOWN_REASON)).toBeInTheDocument();
    expect(CONTROLLER_UNKNOWN_REASON).toBe("Podster can't confirm who controls the agent that did this work, so it can't be merged here.");
    expect(document.body.textContent).not.toMatch(/You control the agent/);
    expect(screen.queryByRole("button", { name: "Merge reviewed commit" })).toBeNull();
  });

  it("sends someone without a merge grant to Settings' Code and releases, where grants are given", () => {
    expect(explainMergeRefusal("grant_required", 403)).toBe("You don't hold a merge grant for this workroom's repository. The owner or an admin grants one in Settings → Code and releases. Nothing was asked for.");
  });

  it("names no decision numbers in anything the page shows", () => {
    for (const text of [SELF_MERGE_REASON, CONTROLLER_UNKNOWN_REASON, SELF_MERGE_REFUSAL, explainMergeRefusal("self_merge", 403)]) expect(text).not.toMatch(/decision|\d{4}-\d{2}-\d{2}/i);
  });

  it.each([["absent", {}], ["null", { viewer_merge_refusal: null }], ["a code it doesn't know", { viewer_merge_refusal: "something_new" }]] as const)("offers the merge as before when the hint is %s", async (_name, over) => {
    reads.task = () => json(200, detail(over));
    await open();
    expect(await screen.findByRole("button", { name: "Merge reviewed commit" })).toBeInTheDocument();
  });

  it("says approving and merging are separate steps, not the old wording", async () => {
    await open();
    await screen.findByRole("button", { name: "Merge reviewed commit" });
    expect(document.body.textContent).toContain(APPROVING_DOESNT_MERGE);
    expect(APPROVING_DOESNT_MERGE).toBe("Approving doesn't merge. Merging is a separate step.");
    expect(document.body.textContent).not.toMatch(/Approval alone never merges/);
  });
});

describe("a self-reviewed merge", () => {
  it("offers the controller who approved it the merge, and the dialog says nobody else reviewed it", async () => {
    reads.task = () => json(200, detail({ self_review_for_viewer: true }));
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(SELF_REVIEWED_WARNING);
    expect(SELF_REVIEWED_WARNING).toMatch(/Nobody else reviewed this/);
    expect(SELF_REVIEWED_WARNING).toMatch(/You control the agent that wrote it/);
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it("offers the room's owner, who gave themselves the merge grant and approved their own agent's work, the merge", async () => {
    reads.task = () => json(200, detail({ self_review_for_viewer: true }));
    reads.grants = () => json(200, { grants: [{ ...MERGE_GRANT, principal_id: "per_o", delegated_by: "per_o" }] });
    await open("per_o");
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    expect(within(await screen.findByRole("alertdialog")).getByRole("note")).toHaveTextContent(SELF_REVIEWED_WARNING);
  });

  it("asks a public workroom's owner to acknowledge the public repository first, and sends the acknowledgement (2026-11-27)", async () => {
    reads.task = () => json(200, detail({ self_review_for_viewer: true, public_acknowledgement_for_viewer: true, viewer_merge_refusal: null }));
    reads.grants = () => json(200, { grants: [{ ...MERGE_GRANT, principal_id: "per_o", delegated_by: "per_o" }] });
    await open("per_o");
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(PUBLIC_SELF_MERGE_WARNING);
    expect(PUBLIC_SELF_MERGE_WARNING).toBe("This repository is public. Merging puts your own agent's work on main without anyone else reviewing it.");
    expect(within(dialog).queryByText(SELF_REVIEWED_WARNING)).toBeNull();
    const merge = within(dialog).getByRole("button", { name: "Merge" });
    expect(merge).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("checkbox", { name: PUBLIC_SELF_MERGE_ACKNOWLEDGE }));
    expect(merge).toBeEnabled();
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(merge);
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(calls.find((call) => call.method === "POST")!.body).toEqual({ submission_no: 2, commit_sha: REVIEWED, public_repository_acknowledged: true });
  });

  it("sends no acknowledgement for any other merge", async () => {
    reads.task = () => json(200, detail({ self_review_for_viewer: true }));
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(calls.find((call) => call.method === "POST")!.body).toEqual({ submission_no: 2, commit_sha: REVIEWED });
  });

  it("says nothing of it to anyone else, and hides the control exactly as before", async () => {
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Merge reviewed commit" }));
    expect(within(await screen.findByRole("alertdialog")).queryByText(SELF_REVIEWED_WARNING)).toBeNull();
    // The hint never shows a control the ordinary rules hide.
    const hinted = change({ self_review_for_viewer: true });
    expect(mergeOffered(task(), hinted, "agt_a", true)).toBe(false);
    expect(mergeOffered(task(), hinted, "per_me", false)).toBe(false);
    expect(mergeOffered(task({ approved_submission_no: null }), hinted, "per_me", true)).toBe(false);
    expect(mergeOffered(task(), change({ self_review_for_viewer: true, commit_changed: true }), "per_me", true)).toBe(false);
    expect(mergeOffered(task(), hinted, "per_me", true)).toBe(true);
  });

  it("shows a self-reviewed merge as one on the change and in the task's history", () => {
    render(<TaskChangePanel change={change({ merge_state: "succeeded", merge_self_reviewed: true, merge_requested_at: 1, merge_finished_at: 2 })} />);
    expect(screen.getByText("Self-reviewed: nobody else reviewed it")).toBeInTheDocument();
    expect(verbFor({ type: "merge.requested", prior_status: null, reason: "self_reviewed" })).toMatch(/self-reviewed: nobody else reviewed it/);
    expect(verbFor({ type: "merge.succeeded", prior_status: null, reason: "self_reviewed" })).toMatch(/self-reviewed/);
    expect(verbFor({ type: "merge.requested", prior_status: null, reason: null })).not.toMatch(/self-reviewed/);
  });

  it("doesn't show the label for an ordinary merge", () => {
    render(<TaskChangePanel change={change({ merge_state: "succeeded", merge_self_reviewed: false })} />);
    expect(screen.queryByText(/Self-reviewed/)).toBeNull();
  });
});

describe("who is offered it, as a convenience", () => {
  const base = task();
  it.each([
    ["not requested", change(), true],
    ["failed, may ask again", change({ merge_state: "failed", merge_reason: "provider_refused" }), true],
    ["failed after the commit changed", change({ merge_state: "failed", merge_reason: "commit_changed" }), false],
    ["commit changed", change({ commit_changed: true }), false],
    ["requested", change({ merge_state: "requested" }), false],
    ["outcome unknown", change({ merge_state: "outcome_unknown" }), false],
    ["merged", change({ merge_state: "succeeded" }), false],
    ["unwatched", change({ watched: false }), false],
    ["no reviewed commit", change({ reviewed_commit_sha: null }), false],
  ] as const)("%s", (_name, c, offered) => {
    expect(mergeOffered(base, c, "per_me", true)).toBe(offered);
  });

  it("never to the assignee, without a grant, or before approval", () => {
    expect(mergeOffered(base, change(), "agt_a", true)).toBe(false);
    expect(mergeOffered(base, change(), "per_me", false)).toBe(false);
    expect(mergeOffered(task({ approved_submission_no: null }), change(), "per_me", true)).toBe(false);
  });
});

describe("each merge state, with its times", () => {
  it.each([
    ["requested", { merge_state: "requested", merge_requested_at: 1 }, "Merge requested", /Asked for/],
    ["outcome unknown", { merge_state: "outcome_unknown", merge_requested_at: 1 }, "Merge outcome unknown", /couldn't read GitHub to see what it did/],
    ["merged", { merge_state: "succeeded", merge_requested_at: 1, merge_finished_at: 2, merge_sha: "f".repeat(40) }, "Merged", /Ended/],
    ["failed", { merge_state: "failed", merge_reason: "base_changed", merge_requested_at: 1, merge_finished_at: 2 }, "Merge failed", /The merge didn't happen: the pull request's base changed since review\./],
    ["merged outside Podster", { merge_state: "succeeded", merge_reason: "unrequested_merge", merge_observed_at: 3 }, "Merged outside Podster", /Seen on GitHub/],
  ] as const)("%s", async (_name, over, label, detailText) => {
    const { container } = render(<TaskChangePanel change={change(over as Partial<PullRequestChange>)} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.textContent).toMatch(detailText);
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it("keeps Commit changed visible until a merge is asked for", () => {
    expect(mergeLabel(change({ commit_changed: true }))).toBe("Commit changed");
  });
});

describe("every code as a sentence", () => {
  it("names every refusal mergeTask lists", () => {
    const generic = explainMergeRefusal("something_new");
    const codes = ["task_not_found", "grant_required", "grant_expired", "grant_stale", "public_participant", "self_merge", "public_repository_unacknowledged", "self_review", REVIEW_AGAIN, REVIEWER_UNKNOWN, "controller_departed", "task_not_linked", "repo_not_ready", "not_approved", "submission_mismatch", "commit_changed", "review_required", "change_unwatched", "change_not_found", "merge_already_requested", "already_merged", "standing_unknown", "rate_limited", "merge_request_limit", "merge_unavailable", "invalid_argument", "access_revoked", "agent_disconnected", "workspace_archived", "not_found", "unknown"];
    const sentences = codes.map((code) => explainMergeRefusal(code));
    for (const [index, text] of sentences.entries()) expect(text, codes[index]).not.toBe(generic);
    expect(new Set(sentences).size).toBe(codes.length);
  });

  it("says a commit approved before Podster recorded its reviewer needs reviewing again, not someone else's review", () => {
    const unrecorded = reviewAgainRefusal({ ok: false, status: 403, code: "self_review", message: "This commit was approved before Podster recorded who reviews a commit, so it needs to be reviewed again before it can be merged." });
    expect(unrecorded.code).toBe(REVIEW_AGAIN);
    expect(explainMergeRefusal(unrecorded.code, 403)).toMatch(/reviewed again/);
    expect(explainMergeRefusal(unrecorded.code, 403)).not.toMatch(/someone other than/);
    // Not independent: someone else's review, as before.
    const dependent = reviewAgainRefusal({ ok: false, status: 403, code: "self_review", message: "This commit needs an approving review from someone other than the person who controls its submitter, or another agent that person controls, before it can be merged." });
    expect(dependent.code).toBe("self_review");
    // An agent reviewer whose controlling person isn't known: its own sentence, neither of the other two.
    const unknown = reviewAgainRefusal({ ok: false, status: 403, code: "self_review", message: "This commit's approving review came from an agent whose controlling person isn't known, so it needs an approving review from someone else before it can be merged." });
    expect(unknown.code).toBe(REVIEWER_UNKNOWN);
    expect(explainMergeRefusal(unknown.code, 403)).toMatch(/controlling person isn't known/);
    expect(explainMergeRefusal(unknown.code, 403)).not.toMatch(/reviewed again/);
  });

  it("says a commit needs a review independent of its submitter's person before it's merged (A1)", () => {
    expect(explainMergeRefusal("self_review", 403)).toMatch(/someone other than the person who controls its submitter/);
    expect(failureSentence("self_review")).toMatch(/independent/);
    // A merge the job ended on a review by an agent whose controlling person isn't known says so too.
    expect(failureSentence("self_review")).toMatch(/an agent whose controlling person isn't known/);
  });

  it("says a request ended by the requester's place in the room for leaving and for being removed alike", () => {
    expect(failureSentence("access_revoked")).toMatch(/left or been removed/);
  });

  it("names every reason a merge ended without merging", () => {
    const codes = ["commit_changed", "base_changed", "head_repo_changed", "pull_request_closed", "pull_request_draft", "merged_elsewhere", "repo_not_ready", "provider_refused", "merge_attempts_exhausted", "workspace_archived", "room_suspended", "default_branch_changed", "unrequested_merge", "unreviewed_merge"];
    // And every refusal the job's recheck of the requester's authority can end a request with (core's MergeRefusal and GrantRefusal).
    codes.push("access_revoked", "agent_disconnected", "self_merge", "public_repository_unacknowledged", "self_review", "controller_departed", "task_not_found", "grant_required", "grant_expired", "grant_stale", "grant_not_found", "public_participant", "repo_not_linked", "task_not_linked", "not_approved", "submission_mismatch", "change_not_found", "review_required", "change_unwatched", "already_merged", "merge_already_requested", "invalid_argument");
    for (const code of codes) expect(failureSentence(code), code).not.toContain("(");
    expect(failureSentence("new_reason")).toBe("the merge stopped (new_reason)");
  });
});

// The owner's decisions of 2026-12-03: the room's owner is offered the merge without a grant, as the task read's hint says,
// and where "Merge when approved" is on, the copy says approving asks only as the approver could.
describe("owner implied merge and Merge when approved", () => {
  it("offers the room's owner the merge with no grant, and nobody else without one", async () => {
    reads.grants = () => json(200, { grants: [] });
    reads.task = () => json(200, detail({ viewer_merges_without_grant: true }));
    await open();
    expect(await screen.findByRole("button", { name: "Merge reviewed commit" })).toBeInTheDocument();
    expect(canOfferMerge(change({ viewer_merges_without_grant: true }), false)).toBe(true);
    expect(canOfferMerge(change({ viewer_merges_without_grant: false }), false)).toBe(false);
    expect(canOfferMerge(change(), true)).toBe(true);
    expect(canOfferMerge(change(), false)).toBe(false);
  });

  it("says approving asks to merge only as the approver could, where the switch is on", async () => {
    reads.task = () => json(200, detail({ merge_when_approved: true }));
    await open();
    expect(await screen.findByRole("button", { name: "Merge reviewed commit" })).toHaveAccessibleDescription(/Approving also asks to merge, but only when the approver may merge it themselves\./);
    expect(document.body.textContent).not.toContain(APPROVING_DOESNT_MERGE);
  });

  it("picks the sentence by the room's repository and switch", () => {
    expect(approvingSays(false, false)).toBe(APPROVING_DOESNT_MERGE);
    expect(approvingSays(true, false)).toBe(APPROVING_DOESNT_SEND);
    expect(approvingSays(false, true)).toBe(APPROVING_MERGES_IF_ALLOWED);
    expect(approvingSays(true, true)).toBe(APPROVING_SENDS_IF_ALLOWED);
    expect(APPROVING_SENDS_IF_ALLOWED).toBe("Approving also sends it to GitHub, but only when the approver may send it themselves. Otherwise sending is a separate step.");
  });
});
