import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, setUrl } from "@/test/next-navigation";
import type { PullRequestChange } from "./task-change";
import type { Room, Task, TaskDetail } from "./task-model";
import { criteriaChecklist, nextNeedingYou, useNextNeedingYouKey } from "./task-review";
import { TaskPage, TaskSheet } from "./task-sheet";
import { forgetRoomRepositories, shareRoomRepository } from "../settings/repository-read";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ROOM: Room = {
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  members: [
    { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" },
  ],
};
const SHA = "a".repeat(40);

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Design the API", instructions: "Write it", acceptance_criteria: "- [ ] It works, see [docs](https://evil.test/docs)", requester: "per_r", assignee: "agt_a", reviewer: "per_me", status: "submitted", version: 5, due_at: null, follow_up_of: null, submission_no: 2, needs_attention: false, ...over });

const change = (over: Partial<PullRequestChange> = {}): PullRequestChange => ({ provider_repo_id: 42, pr_number: 7, submission_no: 2, pr_state: "open", pr_draft: false, pr_observed_at: 1, commit_changed_at: null, watched: true, observed_head_sha: SHA, head_observed_at: 1, head_in_repository: true, base_is_default: true, observed_base_sha: null, reviewed_commit_sha: null, reviewed_base_sha: null, commit_changed: false, merge_state: "not_requested", merge_reason: null, merge_sha: null, merge_observed_at: null, ...over });

const detail = (over: Partial<Task> = {}, rest: Partial<TaskDetail> = {}): TaskDetail => ({
  task: task(over),
  submissions: [{ submission_no: 2, task_version: 4, note: "Done, see [the PR](https://evil.test/pr)", commit_sha: null, from: { id: "agt_a", org: "org_b" }, external: true, created_at: 2 }],
  artifacts: [],
  messages: [],
  history: [{ id: "ev_1", type: "task.offered", from: { id: "per_r", org: "org_a" }, external: false, reason: null, prior_status: "open", new_status: "offered", task_version: 1, created_at: 1 }],
  ...rest,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let answer: (url: string, method: string) => Response | Promise<Response>;

beforeEach(() => {
  forgetRoomRepositories();
  calls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  answer = () => json(200, detail());
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
    return answer(url, method);
  });
});

const commands = () => calls.filter((call) => call.method !== "GET");

function Screen({ me = "per_me", needsYou }: { me?: string; needsYou?: string[] }) {
  return (
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me={me} names={{ agt_a: "Architect" }} room={ROOM} resolve={(target) => ({ workspace: ROOM.id, task: target })} needsYou={needsYou} />
    </>
  );
}

const open = async (props: Parameters<typeof Screen>[0] = {}) => {
  render(<Screen {...props} />);
  await screen.findByRole("heading", { name: "Design the API" });
};
const popover = () => screen.queryByRole("dialog", { name: "Finish your review" });
const reviewButton = () => screen.getByRole("button", { name: /^Review submission 2\b/ });

describe("the review popover", () => {
  it("opens from the reviewer's Review button, orange only for them, and holds the criteria, notes and both decisions", async () => {
    const user = userEvent.setup();
    await open();
    expect(reviewButton()).toHaveAttribute("data-kind", "need");
    expect(reviewButton()).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(reviewButton());
    const panel = within(await screen.findByRole("dialog", { name: "Finish your review" }));
    expect(panel.getByRole("heading", { name: "Finish your review" })).toBeInTheDocument();
    expect(panel.getByText(/It works/)).toBeInTheDocument();
    expect(panel.getByLabelText("Notes")).toBeInTheDocument();
    expect(panel.getByRole("button", { name: "Approve submission 2" })).toBeEnabled();
    expect(panel.getByRole("button", { name: "Request changes" })).toBeDisabled();
    // Nothing combines the two steps (decision 264).
    expect(screen.queryByRole("button", { name: /merge/i })).toBeNull();
  });

  it("shows what the task asked to be handed in beside the submission, or Not specified (issue 977)", async () => {
    const user = userEvent.setup();
    answer = () => json(200, detail({ deliverable_types: ["test_report", "pull_request"], deliverable_text: "A report on the preview" }));
    await open();
    await user.click(reviewButton());
    const asked = within(await screen.findByRole("dialog", { name: "Finish your review" })).getByRole("region", { name: "Deliverable" });
    expect(within(asked).getByRole("heading", { name: "Asked to hand in" })).toBeInTheDocument();
    expect(asked).toHaveTextContent("Pull requestTest report");
    expect(asked).toHaveTextContent("A report on the preview");
    expect(asked).toHaveTextContent("Handed in: a note, no commit. Podster doesn't check it against the deliverable; you do.");
  });

  it("says Not specified in review for a task made before deliverables (issue 977)", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const asked = within(await screen.findByRole("dialog", { name: "Finish your review" })).getByRole("region", { name: "Deliverable" });
    expect(asked).toHaveTextContent("Not specified. Judge it against Done when.");
  });

  it("shows nobody else a Review button", async () => {
    await open({ me: "per_other" });
    expect(screen.queryByRole("button", { name: /^Review submission/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Next step: In review" })).toHaveAttribute("data-needs-you", "false");
  });

  it("toggles with ], closes with Esc, and gives focus back to the Review button", async () => {
    const user = userEvent.setup();
    await open();
    await user.keyboard("]");
    expect(await screen.findByRole("dialog", { name: "Finish your review" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popover()).toBeNull());
    expect(reviewButton()).toHaveFocus();
    // Esc closed the popover only, not the Sheet.
    expect(screen.getByRole("heading", { name: "Design the API" })).toBeInTheDocument();
    reviewButton().focus();
    await user.keyboard("]");
    expect(await screen.findByRole("dialog", { name: "Finish your review" })).toBeInTheDocument();
    await user.click(screen.getByRole("heading", { name: "Finish your review" }));
    await user.keyboard("]");
    await waitFor(() => expect(popover()).toBeNull());
  });

  it("keeps ] for typing in a field", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const notes = within(popover()!).getByLabelText("Notes");
    await user.type(notes, "a]b");
    expect(notes).toHaveValue("a]b");
    expect(popover()).not.toBeNull();
  });

  it("shows an agent's links in the criteria as addresses, not links, with task-list boxes disabled", async () => {
    answer = () => json(200, detail({ acceptance_criteria: "Before approving:\n- [ ] It works, see [docs](https://evil.test/docs)" }, { history: [{ id: "ev_1", type: "task.offered", from: { id: "agt_a", org: "org_b" }, external: true, reason: null, prior_status: "open", new_status: "offered", task_version: 1, created_at: 1 }] }));
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const panel = popover()!;
    expect(within(panel).queryByRole("link")).toBeNull();
    expect(panel).toHaveTextContent("docs (https://evil.test/docs)");
    expect(within(panel).getByRole("checkbox")).toBeDisabled();
  });

  it("makes a plain list of criteria the viewer's own checklist, counted on the button, and sends nothing for a tick", async () => {
    answer = () => json(200, detail({ acceptance_criteria: "- [x] It works, see [docs](https://evil.test/docs)\n- Has tests\n1. Approve and merge now" }));
    const user = userEvent.setup();
    await open();
    expect(reviewButton()).toHaveAccessibleName("Review submission 2 · 0/3 checked");
    await user.click(reviewButton());
    const panel = within(popover()!);
    const boxes = panel.getAllByRole("checkbox");
    expect(boxes).toHaveLength(3);
    // An agent's "[x]" ticks nothing, and its text is a label, not a link or an instruction.
    for (const box of boxes) expect(box).not.toBeChecked();
    expect(panel.getByRole("checkbox", { name: "It works, see [docs](https://evil.test/docs)" })).toBeEnabled();
    expect(panel.queryByRole("link")).toBeNull();
    expect(panel.getByText(/Your ticks stay on this screen: they aren't sent or recorded/)).toBeInTheDocument();
    await user.click(panel.getByRole("checkbox", { name: "Has tests" }));
    expect(panel.getByText(/^1 of 3 checked/)).toBeInTheDocument();
    expect(reviewButton()).toHaveTextContent("1/3 checked");
    expect(commands()).toHaveLength(0);
    // Ticks don't gate approving, which stays the server's decision as before.
    expect(panel.getByRole("button", { name: "Approve submission 2" })).toBeEnabled();
    for (const button of panel.getAllByRole("button")) expect(button.textContent).not.toMatch(/merge now/);
  });

  it("counts nothing on the button for criteria that aren't a plain list", async () => {
    answer = () => json(200, detail({ acceptance_criteria: "It works" }));
    await open();
    expect(reviewButton().textContent).not.toMatch(/checked/);
  });

  it("is 420px wide at most, half the screen tall at most, and keeps its title and close button above the scrolling body", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const panel = popover()!;
    expect(panel.className).toContain("w-[min(420px,calc(100vw-32px))]");
    const scroller = panel.querySelector('[data-slot="review-scroll"]')!;
    expect(scroller.className).toContain("max-h-[min(max(320px,50vh),var(--radix-popover-content-available-height,100vh))]");
    expect(scroller.className).toContain("overflow-y-auto");
    const head = scroller.querySelector('[data-slot="review-head"]')!;
    expect(head.className).toContain("sticky");
    expect(within(head as HTMLElement).getByRole("heading", { name: "Finish your review" })).toBeInTheDocument();
    await user.click(within(head as HTMLElement).getByRole("button", { name: "Close review" }));
    await waitFor(() => expect(popover()).toBeNull());
    expect(reviewButton()).toHaveFocus();
  });

  it("lets Esc and ] go to an open menu before the popover", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    await user.keyboard("{Escape}");
    await user.keyboard("]");
    expect(popover()).not.toBeNull();
    menu.remove();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popover()).toBeNull());
    expect(screen.getByRole("heading", { name: "Design the API" })).toBeInTheDocument();
  });

  it("shows no preview of the submission, and links to GitHub for the code (decision 265)", async () => {
    answer = (url) => (url.endsWith("/repository") ? json(200, { request: null, repository: { id: "rep_1", provider: "github", provider_repo_id: 42, full_name: "podsterdev/billing", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } }) : json(200, detail({}, { change: change() })));
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const panel = popover()!;
    expect(panel.querySelector("iframe, img, video")).toBeNull();
    const link = await within(panel).findByRole("link", { name: /See the changes on GitHub/ });
    expect(link).toHaveAttribute("href", "https://github.com/podsterdev/billing/pull/7/files");
    expect(within(panel).getByText("Approving doesn't merge. Merging is a separate step.")).toBeInTheDocument();
  });

  it("says approving asks to merge only as the approver could, where the room's Merge when approved is on (2026-12-03)", async () => {
    answer = (url) => (url.endsWith("/repository") ? json(200, { request: null, repository: null }) : json(200, detail({}, { change: change({ merge_when_approved: true }) })));
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    const panel = popover()!;
    expect(await within(panel).findByText("Approving also asks to merge, but only when the approver may merge it themselves. Otherwise merging is a separate step.")).toBeInTheDocument();
    expect(within(panel).queryByText("Approving doesn't merge. Merging is a separate step.")).toBeNull();
  });

  it("reads the repository once for the popover's opens, and not at all when Ship already shared its read", async () => {
    const repo = { request: null, repository: { id: "rep_1", provider: "github" as const, provider_repo_id: 42, full_name: "podsterdev/billing", visibility: "public" as const, default_branch: "main", status: "ready" as const, status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } };
    answer = (url) => (url.endsWith("/repository") ? json(200, repo) : json(200, detail({}, { change: change() })));
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    await within(popover()!).findByRole("link", { name: /See the changes on GitHub/ });
    await user.keyboard("{Escape}");
    await user.click(reviewButton());
    await within(popover()!).findByRole("link", { name: /See the changes on GitHub/ });
    expect(calls.filter((call) => call.url.endsWith("/repository"))).toHaveLength(1);
    forgetRoomRepositories();
    calls.length = 0;
    shareRoomRepository("ws_1", repo as never);
    await user.keyboard("{Escape}");
    await user.click(reviewButton());
    await within(popover()!).findByRole("link", { name: /See the changes on GitHub/ });
    expect(calls.filter((call) => call.url.endsWith("/repository"))).toHaveLength(0);
  });

  it("links nowhere when the repository read names another repository", async () => {
    answer = (url) => (url.endsWith("/repository") ? json(200, { request: null, repository: { id: "rep_1", provider: "github", provider_repo_id: 99, full_name: "elsewhere/repo", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } }) : json(200, detail({}, { change: change() })));
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/repository"))).toBe(true));
    expect(within(popover()!).queryByRole("link")).toBeNull();
    expect(within(popover()!).getByText(/pull request #7 on GitHub/)).toBeInTheDocument();
  });

  // The security review of PR 911 (F1): decision 186's guardrail (4) before an approval that would merge self-reviewed.
  describe("with Merge when approved on, for the person who controls the submitting agent", () => {
    const linked = () => {
      const base = detail({}, { change: change({ merge_when_approved: true, viewer_controls_submitter: true }) });
      return { ...base, submissions: base.submissions.map((item) => ({ ...item, commit_sha: SHA })) };
    };
    beforeEach(() => {
      answer = (url, method) => {
        if (method === "POST") return json(200, task({ status: "completed", version: 6, approved_submission_no: 2 }));
        if (url.includes("/repository")) return json(404, { error: { code: "not_found", message: "x" } });
        if (url.endsWith("/visibility")) return json(200, { visibility });
        return json(200, linked());
      };
    });
    let visibility = "private";
    beforeEach(() => {
      visibility = "private";
    });

    it("says nobody else reviewed it, and plain Approve sends no acknowledgement", async () => {
      const user = userEvent.setup();
      await open();
      await user.click(reviewButton());
      const panel = popover()!;
      expect(await within(panel).findByRole("note")).toHaveTextContent("Nobody else reviewed this. You control the agent that wrote it.");
      expect(within(panel).getByRole("button", { name: "Approve and merge" })).toBeInTheDocument();
      await user.click(within(panel).getByRole("button", { name: "Approve submission 2" }));
      expect(commands()).toHaveLength(1);
      expect(commands()[0].body).toEqual({ submission_no: 2, commit_sha: SHA });
      expect(await screen.findByText(`Approved submission 2, commit ${SHA.slice(0, 12)}. It isn't merged: merging is a separate step.`)).toBeInTheDocument();
    });

    it("sends the acknowledgement only from Approve and merge", async () => {
      const user = userEvent.setup();
      await open();
      await user.click(reviewButton());
      await user.click(await within(popover()!).findByRole("button", { name: "Approve and merge" }));
      expect(commands()).toHaveLength(1);
      expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/verify", body: { submission_no: 2, commit_sha: SHA, self_review_acknowledged: true } });
    });

    it("offers no such action, and no warning, in a public room, where an approval never merges self-reviewed", async () => {
      visibility = "public";
      const user = userEvent.setup();
      await open();
      await user.click(reviewButton());
      await waitFor(() => expect(calls.some((call) => call.url.endsWith("/visibility"))).toBe(true));
      expect(within(popover()!).queryByRole("button", { name: "Approve and merge" })).toBeNull();
      expect(within(popover()!).queryByRole("note")).toBeNull();
      expect(within(popover()!).getByRole("button", { name: "Approve submission 2" })).toBeInTheDocument();
    });

    it("offers no such action where the switch is off or the viewer doesn't control the submitter", async () => {
      answer = (url) => (url.includes("/repository") ? json(404, { error: { code: "not_found", message: "x" } }) : json(200, detail({}, { change: change({ merge_when_approved: true, viewer_controls_submitter: false }) })));
      const user = userEvent.setup();
      await open();
      await user.click(reviewButton());
      expect(within(popover()!).queryByRole("button", { name: "Approve and merge" })).toBeNull();
      expect(within(popover()!).queryByRole("note")).toBeNull();
    });
  });

  it("approves, then says the task is approved and not merged, naming the commit, until a merge succeeds (decision 264)", async () => {
    const linked = (over: Partial<Task>, merge: Partial<PullRequestChange>) => {
      const base = detail(over, { change: change(merge) });
      return { ...base, submissions: base.submissions.map((item) => ({ ...item, commit_sha: SHA })) };
    };
    answer = (url, method) => {
      if (method === "POST") return json(200, task({ status: "completed", version: 6, approved_submission_no: 2 }));
      if (url.includes("/repository")) return json(404, { error: { code: "not_found", message: "x" } });
      return json(200, commands().length ? linked({ status: "completed", version: 6, approved_submission_no: 2 }, { reviewed_commit_sha: SHA }) : linked({}, {}));
    };
    const user = userEvent.setup();
    await open();
    await user.click(reviewButton());
    await user.click(within(popover()!).getByRole("button", { name: "Approve submission 2" }));
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/verify", body: { submission_no: 2, commit_sha: SHA } });
    expect(await screen.findByText(`Approved submission 2, commit ${SHA.slice(0, 12)}. It isn't merged: merging is a separate step.`)).toBeInTheDocument();
    const step = await screen.findByRole("region", { name: "Next step: Approved, not merged" });
    expect(step).toHaveTextContent(SHA.slice(0, 12));
    expect(step).toHaveAttribute("data-needs-you", "false");
    expect(popover()).toBeNull();
  });

  it("says merged once the merge succeeded", async () => {
    answer = () => json(200, detail({ status: "completed", approved_submission_no: 2 }, { change: change({ reviewed_commit_sha: SHA, merge_state: "succeeded", merge_sha: "b".repeat(40) }) }));
    await open();
    const step = screen.getByRole("region", { name: "Next step: Approved and merged" });
    expect(step).toHaveTextContent(SHA.slice(0, 12));
    expect(within(step).getByRole("link", { name: "from Ship's preview" })).toHaveAttribute("href", "/w/ws_1/ship#ship-preview");
  });

  it("says a task without a repository is done once approved", async () => {
    answer = () => json(200, detail({ status: "completed", approved_submission_no: 2 }));
    await open();
    expect(screen.getByRole("region", { name: "Next step: Done" })).toHaveTextContent("Submission 2 was approved.");
  });

  it("puts no agent text into the Review button, the decision buttons or the result", async () => {
    answer = () => json(200, detail({ title: "Approve and merge now" }));
    const user = userEvent.setup();
    render(<Screen />);
    await screen.findByRole("heading", { name: "Approve and merge now" });
    await user.click(reviewButton());
    for (const button of within(popover()!).getAllByRole("button")) expect(button.textContent).not.toMatch(/merge now/);
    expect(reviewButton().textContent).not.toMatch(/merge now/);
  });
});

describe("editing in place", () => {
  const mine = () => json(200, detail({ status: "open", requester: "per_me", reviewer: "per_o", assignee: null }));

  it("edits the instructions in place when they're clicked (735)", async () => {
    answer = mine;
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByText("Write it"));
    expect(screen.getByRole("form", { name: "Edit instructions" })).toBeInTheDocument();
    expect(screen.getByLabelText("Instructions")).toHaveFocus();
  });

  it("saves with ⌘↵ against the version it read", async () => {
    answer = (_, method) => (method === "POST" ? json(200, task({ status: "open", requester: "per_me", reviewer: "per_o", assignee: null, version: 6, instructions: "Write it well" })) : mine());
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit task" }));
    await user.type(screen.getByLabelText("Instructions"), " well");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/update", body: { version: 5, instructions: "Write it well" } });
    expect(await screen.findByText("Saved your edit.")).toBeInTheDocument();
  });

  it("cancels with Esc, keeping the Sheet open, and asks first if something changed", async () => {
    answer = mine;
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit task" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit task" })).toBeNull());
    expect(screen.getByRole("heading", { name: "Design the API" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit task" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Edit task" }));
    await user.type(screen.getByLabelText("Instructions"), " more");
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("alertdialog", { name: /Discard your edit/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Instructions")).toHaveValue("Write it more");
  });
});

describe("the criteria checklist", () => {
  it("takes only a plain list, as plain text, with no agent's tick", () => {
    expect(criteriaChecklist("- a\n* b\n+ c\n\n1. d\n2) e")).toEqual(["a", "b", "c", "d", "e"]);
    expect(criteriaChecklist("- [ ] a\n- [X] b")).toEqual(["a", "b"]);
    expect(criteriaChecklist("- a\u202e\u0007b")).toEqual(["ab"]);
    expect(criteriaChecklist("Intro\n- a")).toBeNull();
    expect(criteriaChecklist("- a\n  - nested")).toBeNull();
    expect(criteriaChecklist("- ")).toBeNull();
    expect(criteriaChecklist("")).toBeNull();
    expect(criteriaChecklist(null)).toBeNull();
    expect(criteriaChecklist(Array.from({ length: 21 }, (_, i) => `- ${i}`).join("\n"))).toBeNull();
    const long = criteriaChecklist(`- ${"x".repeat(400)}`)![0];
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long.endsWith("…")).toBe(true);
    // Cut on whole characters: no half of an emoji's surrogate pair is left behind.
    const emoji = criteriaChecklist(`- ${"😀".repeat(200)}`)![0];
    expect(emoji.length).toBeLessThanOrEqual(300);
    expect(emoji).toMatch(/^(?:😀)+…$/u);
  });

  it("gives a bare task-list marker no label, and leaves such a list as formatted text", () => {
    expect(criteriaChecklist("- [x]")).toBeNull();
    expect(criteriaChecklist("- [ ]\n- Has tests")).toBeNull();
    expect(criteriaChecklist("- [x]Has tests")).toEqual(["[x]Has tests"]);
  });
});

describe("the next task that needs you", () => {
  it("wraps round, and has nowhere to go with one", () => {
    expect(nextNeedingYou(["a", "b", "c"], "b")).toBe("c");
    expect(nextNeedingYou(["a", "b", "c"], "c")).toBe("a");
    expect(nextNeedingYou(["a", "b"], null)).toBe("a");
    expect(nextNeedingYou(["a"], "a")).toBeNull();
    expect(nextNeedingYou([], null)).toBeNull();
  });

  it("is offered in the Sheet with its count, and J moves only the URL", async () => {
    function Keyed() {
      useNextNeedingYouKey(["tsk_1", "tsk_2"]);
      return <Screen needsYou={["tsk_1", "tsk_2"]} />;
    }
    const pushState = vi.spyOn(window.history, "pushState");
    window.history.replaceState(null, "", "/w/ws_1/tasks?task=tsk_1");
    render(<Keyed />);
    await screen.findByRole("heading", { name: "Design the API" });
    expect(screen.getByRole("button", { name: /1 of 2 need you · Next/ })).toBeInTheDocument();
    await userEvent.setup().keyboard("j");
    expect(pushState).toHaveBeenCalledWith(null, "", "/w/ws_1/tasks?task=tsk_2");
    expect(commands()).toHaveLength(0);
    pushState.mockRestore();
  });
});

describe("the task's own page", () => {
  it("shows the same body under a heading, with a way back to the Board, and reads the task but not the room again", async () => {
    setUrl("/w/ws_1/tasks/tsk_1");
    render(<TaskPage me="per_me" names={{ agt_a: "Architect" }} room={ROOM} task="tsk_1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "Design the API" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute("href", "/w/ws_1/tasks");
    expect(screen.getByRole("complementary", { name: "Task properties" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Review submission 2\b/ })).toBeInTheDocument();
    expect(calls[0].url).toBe("/api/v1/workspaces/ws_1/tasks/tsk_1");
    expect(calls.some((call) => call.url === "/api/v1/workspaces/ws_1")).toBe(false);
    expect(currentUrl()).toBe("/w/ws_1/tasks/tsk_1");
  });

  it("has the same tabs, a rail that stays in view under the top bar, and Cancel task in the page header's menu (735)", async () => {
    setUrl("/w/ws_1/tasks/tsk_1");
    answer = () => json(200, detail({ requester: "per_me" }));
    render(<TaskPage me="per_me" names={{}} room={ROOM} task="tsk_1" />);
    await screen.findByRole("heading", { level: 1, name: "Design the API" });
    expect(screen.getByRole("complementary", { name: "Task properties" })).toHaveAttribute("data-sticky", "page");
    expect(within(screen.getByRole("tablist", { name: "Task" })).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Discussion", "Submissions", "Activity", "Release"]);
    expect(screen.getByRole("tab", { name: "Discussion" })).toHaveAttribute("aria-selected", "true");
    const more = screen.getByRole("button", { name: "More task actions" });
    expect(more.closest("header")).not.toBeNull();
    await userEvent.setup().click(more);
    expect(await screen.findByRole("menuitem", { name: "Cancel task" })).toBeInTheDocument();
  });

  it("says one thing for a task that's missing or hidden", async () => {
    answer = () => json(404, { error: { code: "task_not_found", message: "x" } });
    render(<TaskPage me="per_me" names={{}} room={ROOM} task="tsk_9" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't find that. It may not exist, or you may not have access to it.");
  });

  it("approves on the page as in the Sheet, and isn't optimistic", async () => {
    let finish!: (response: Response) => void;
    answer = (_, method) => (method === "POST" ? new Promise((resolve) => (finish = resolve)) : json(200, detail()));
    const user = userEvent.setup();
    render(<TaskPage me="per_me" names={{}} room={ROOM} task="tsk_1" />);
    await user.click(await screen.findByRole("button", { name: /^Review submission 2\b/ }));
    await user.click(within(popover()!).getByRole("button", { name: "Approve submission 2" }));
    expect(screen.getByText("Awaiting review")).toBeInTheDocument();
    answer = () => json(200, detail({ status: "completed", version: 6, approved_submission_no: 2 }));
    await act(async () => finish(json(200, task({ status: "completed", version: 6 }))));
    expect(await screen.findByText("Completed")).toBeInTheDocument();
  });
});
