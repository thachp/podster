import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { eventLabel } from "../activity/event-labels";
import { forgetRoomRepositories } from "../settings/repository-read";
import type { RoomRepository, UpstreamPullRequest } from "../settings/repository-model";
import { mergeLabel, TaskChangePanel, type PullRequestChange } from "./task-change";
import {
  explainMergeRefusal,
  explainSendRefusal,
  failureSentence,
  PUBLIC_SELF_MERGE_ACKNOWLEDGE,
  PUBLIC_SELF_SEND_ACKNOWLEDGE,
  PUBLIC_SELF_SEND_WARNING,
  REVIEW_AGAIN,
  REVIEWER_UNKNOWN,
  SELF_REVIEWED_SEND_WARNING,
  SELF_REVIEWED_WARNING,
  SELF_SEND_REASON,
  SELF_SEND_REFUSAL,
  SEND_TO_GITHUB,
} from "./task-merge";
import { verbFor, type Room, type Task, type TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";
import { UpstreamPullRequestRow } from "./upstream-pr";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const REVIEWED = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const ROOM: Room = { id: "ws_1", name: "Bakery", owner: "per_o", members: [{ principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }, { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }] };
const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Pickup times", instructions: "Build it", acceptance_criteria: null, requester: "per_r", assignee: "agt_a", reviewer: "per_rv", status: "completed", version: 5, due_at: null, follow_up_of: null, submission_no: 2, approved_submission_no: 2, needs_attention: false, ...over });
const change = (over: Partial<PullRequestChange> = {}): PullRequestChange => ({ provider_repo_id: 1, pr_number: 7, submission_no: 2, pr_state: "open", pr_draft: false, pr_observed_at: 1, commit_changed_at: null, watched: true, observed_head_sha: REVIEWED, head_observed_at: 1, head_in_repository: true, base_is_default: true, observed_base_sha: null, reviewed_commit_sha: REVIEWED, reviewed_base_sha: null, commit_changed: false, merge_state: "not_requested", merge_reason: null, merge_sha: null, merge_observed_at: null, ...over });
const detail = (over: Partial<PullRequestChange> = {}): TaskDetail => ({ task: task(), change: change(over), submissions: [], artifacts: [], messages: [], history: [] });
const pr = (over: Partial<UpstreamPullRequest> = {}): UpstreamPullRequest => ({ task_id: "tsk_1", submission_no: 2, pr_number: 41, commit_sha: REVIEWED, state: "open", opened_at: Date.UTC(2026, 11, 1), observed_at: Date.UTC(2026, 11, 1), ...over });
const room = (prs: UpstreamPullRequest[] = []): RoomRepository => ({
  request: null,
  repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/menu-site", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1, source: "upstream", upstream_full_name: "bakery-on-elm/menu-site", upstream_visibility: "public", synced_at: 1 },
  may_request: true,
  upstream_pull_requests: prs,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MERGE_GRANT = { id: "pg_1", principal_id: "per_me", action: "merge", delegated_by: "per_o", created_at: 1, expires_at: null, revoked_at: null, state: "live" };

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let reads: { task: () => Response; repository: () => Response };

beforeEach(() => {
  calls = [];
  forgetRoomRepositories();
  setUrl("/w/ws_1/tasks?task=tsk_1");
  reads = { task: () => json(200, detail()), repository: () => json(200, room()) };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (url.endsWith("/repository/grants")) return json(200, { grants: [MERGE_GRANT] });
    if (url.endsWith("/repository")) return reads.repository();
    if (url.endsWith("/release-config")) return json(404, { error: { code: "not_found" } });
    if (url.endsWith("/merge")) return json(200, { task_id: "tsk_1", merge_state: "requested" });
    return reads.task();
  });
});

const open = async () => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me="per_me" names={{}} room={ROOM} resolve={(target) => ({ workspace: "ws_1", task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Pickup times" });
  fireEvent.click(screen.getByRole("tab", { name: "Release" }));
};

describe("in a room on the person's own repository", () => {
  it("names the merge Send to GitHub, says what it does, and sends the same command", async () => {
    await open();
    const button = await screen.findByRole("button", { name: SEND_TO_GITHUB });
    expect(button).toHaveAccessibleDescription(/open a pull request from reviewed commit a1b2c3d4e5f6 on your repository, bakery-on-elm\/menu-site\. You merge it on GitHub\./);
    await userEvent.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Send reviewed commit a1b2c3d4e5f6 to GitHub?");
    expect(dialog).toHaveTextContent("Podster doesn't merge it: you do, on GitHub");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(calls.find((call) => call.method === "POST")).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/merge", body: { submission_no: 2, commit_sha: REVIEWED } });
    expect(screen.getByText("Not sent")).toBeInTheDocument();
  });

  it("offers it again after a failed send, saying why in the send's words", async () => {
    reads.task = () => json(200, detail({ merge_state: "failed", merge_reason: "upstream_pr_conflict", merge_finished_at: 2 }));
    await open();
    expect(await screen.findByRole("button", { name: `${SEND_TO_GITHUB} again` })).toBeInTheDocument();
    expect(screen.getByText(/Nothing was sent to GitHub: your repository already has a pull request from this task's branch that isn't Podster's own/)).toBeInTheDocument();
  });

  it("shows the pull request's state on GitHub, from upstream_pull_requests, with a way to open it", async () => {
    reads.task = () => json(200, detail({ merge_state: "sent" }));
    reads.repository = () => json(200, room([pr()]));
    await open();
    expect(await screen.findByText("Pull request #41 · Open on GitHub")).toBeInTheDocument();
    expect(screen.getAllByText("Sent to GitHub").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Open on GitHub" })).toHaveAttribute("href", "https://github.com/bakery-on-elm/menu-site/pull/41");
    expect(screen.queryByRole("button", { name: SEND_TO_GITHUB })).toBeNull();
  });
});

describe("the self-merge acknowledgement and refusals in a room on the person's own repository", () => {
  it("asks for the public acknowledgement in the send's words", async () => {
    reads.task = () => json(200, detail({ public_acknowledgement_for_viewer: true }));
    await open();
    await userEvent.click(await screen.findByRole("button", { name: SEND_TO_GITHUB }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(PUBLIC_SELF_SEND_WARNING);
    expect(within(dialog).queryByRole("checkbox", { name: PUBLIC_SELF_MERGE_ACKNOWLEDGE })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("checkbox", { name: PUBLIC_SELF_SEND_ACKNOWLEDGE }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ public_repository_acknowledged: true }));
  });

  it("warns a self-reviewed send in the send's words", async () => {
    reads.task = () => json(200, detail({ self_review_for_viewer: true }));
    await open();
    await userEvent.click(await screen.findByRole("button", { name: SEND_TO_GITHUB }));
    const note = within(await screen.findByRole("alertdialog")).getByRole("note");
    expect(note).toHaveTextContent(SELF_REVIEWED_SEND_WARNING);
    expect(note).not.toHaveTextContent(SELF_REVIEWED_WARNING);
  });

  it("says the read's self-merge hint as sending", async () => {
    reads.task = () => json(200, detail({ viewer_merge_refusal: "self_merge" }));
    await open();
    expect(await screen.findByText(SELF_SEND_REASON)).toBeInTheDocument();
    expect(screen.getByText("Approving doesn't send anything to GitHub. Sending is a separate step.")).toBeInTheDocument();
  });

  it("says the send's refusal in the send's words", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (url.endsWith("/repository/grants")) return json(200, { grants: [MERGE_GRANT] });
      if (url.endsWith("/repository")) return reads.repository();
      if (url.endsWith("/merge")) return json(403, { error: { code: "self_merge", message: "no" } });
      return reads.task();
    });
    await open();
    await userEvent.click(await screen.findByRole("button", { name: SEND_TO_GITHUB }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
    expect(await screen.findByText(SELF_SEND_REFUSAL)).toBeInTheDocument();
  });

  const CODES = ["unknown", "merge_unavailable", "grant_required", "public_participant", "self_merge", "public_repository_unacknowledged", "self_review", REVIEWER_UNKNOWN, REVIEW_AGAIN, "controller_departed", "task_not_linked", "repo_not_ready", "not_approved", "commit_changed", "change_not_found", "review_required", "change_unwatched", "merge_already_requested", "already_merged", "merge_request_limit", "rate_limited", "access_revoked", "agent_disconnected", "not_found", "standing_unknown", "grant_expired", "grant_stale", "submission_mismatch", "task_not_found", "invalid_argument", "workspace_archived", "something_new"];

  it.each(CODES)("%s never says merge, except the merge grant's name", (code) => {
    const sentence = explainSendRefusal(code, 403);
    expect(sentence.replace(/merge grant/g, "")).not.toMatch(/merg/i);
    expect(sentence).toMatch(/\S/);
  });

  it("keeps a merge's own refusals in a managed room", () => {
    expect(explainMergeRefusal("self_review", 403)).toMatch(/can't be merged yet/);
    expect(explainSendRefusal("self_review", 403)).toMatch(/can't be sent to GitHub yet/);
    expect(explainSendRefusal("something_new", 500)).toBe(explainSendRefusal("unknown"));
    expect(explainSendRefusal("something_new", 409)).toMatch(/^Nothing was sent to GitHub\. .*something_new/);
  });
});

describe("each pull request state", () => {
  const show = (state: UpstreamPullRequest["state"] | null, merge: PullRequestChange["merge_state"] = "sent") =>
    render(<TaskChangePanel change={change({ merge_state: merge })} upstream upstreamState={<UpstreamPullRequestRow room={room(state ? [pr({ state })] : [])} taskId="tsk_1" change={change({ merge_state: merge })} />} />);

  it("sent, not read yet", () => {
    show(null);
    expect(screen.getByText("Sent to GitHub")).toBeInTheDocument();
    expect(screen.getByText(/Podster hasn't read the pull request on your repository yet/)).toBeInTheDocument();
  });

  it("open on GitHub, for the person to merge there", () => {
    show("open");
    expect(screen.getByText("Pull request #41 · Open on GitHub")).toBeInTheDocument();
    expect(screen.getByText(/You merge it on GitHub/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open on GitHub" })).toHaveAttribute("rel", "noopener noreferrer nofollow");
  });

  it("merged on GitHub", () => {
    show("merged");
    expect(screen.getByText("Pull request #41 · Merged on GitHub")).toBeInTheDocument();
  });

  it("closed on GitHub, which is final for the task", () => {
    show("closed");
    expect(screen.getByText("Pull request #41 · Closed on GitHub")).toBeInTheDocument();
    expect(screen.getByText(/That's final for this task: the way on is a follow-up task/)).toBeInTheDocument();
  });

  it("names the send's stages in its own words", () => {
    expect(mergeLabel(change({ merge_state: "sent" }))).toBe("Sent to GitHub");
    expect(mergeLabel(change({ merge_state: "requested" }), true)).toBe("Send requested");
    expect(mergeLabel(change({ merge_state: "failed" }), true)).toBe("Send failed");
    expect(mergeLabel(change({ merge_state: "not_requested" }), true)).toBe("Not sent");
    expect(mergeLabel(change({ merge_state: "requested" }))).toBe("Merge requested");
  });
});

describe("a failed send's wording", () => {
  it("says upstream_pr_conflict and commit_changed as a send's, and keeps a merge's commit_changed as it was", () => {
    expect(failureSentence("upstream_pr_conflict", true)).toBe("your repository already has a pull request from this task's branch that isn't Podster's own, so none was opened beside it");
    expect(failureSentence("commit_changed", true)).toBe("the working copy's branch for this task already holds another commit, so the way on is a follow-up task");
    expect(failureSentence("commit_changed")).toBe("the pull request's head moved off the reviewed commit, so the way on is a follow-up task");
    for (const code of ["upstream_access_lost", "upstream_gone", "upstream_archived", "existing_repositories_off"]) expect(failureSentence(code, true), code).not.toMatch(/stopped \(/);
  });

  it("shows commit_changed in the send's words on the panel", () => {
    render(<TaskChangePanel change={change({ merge_state: "failed", merge_reason: "commit_changed" })} upstream />);
    expect(screen.getByText(/Nothing was sent to GitHub: the working copy's branch for this task already holds another commit/)).toBeInTheDocument();
  });
});

describe("history", () => {
  it("labels the send's events in the room's history and the task's", () => {
    expect(eventLabel("upstream_pr.opened")).toBe("sent a task to GitHub as a pull request");
    expect(eventLabel("upstream_pr.merged")).toBe("saw a task's pull request merged on GitHub");
    expect(eventLabel("upstream_pr.closed")).toBe("saw a task's pull request closed on GitHub");
    expect(verbFor({ type: "upstream_pr.opened", prior_status: null })).toBe("sent the reviewed commit to GitHub as a pull request");
    expect(verbFor({ type: "upstream_pr.closed", prior_status: null })).toBe("saw the pull request closed on GitHub");
  });
});
