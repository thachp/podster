import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubmissionWorkLog, WorkLogReviewPage } from "./task-work-log";
import type { WorkLog, WorkLogBrief } from "./work-log-model";

// A submission's Agent work log on the web (issue 980, W6), following apps/demo: on the task, "Not provided" with no log, the
// read-only view of a log in its labelled parts, Remove for the owner, and a link to the review page for the person who
// controls the agent; on the demo's "Review work log" page, the draft's review (edit, remove, share, leave out) and
// withdraw. Agent words are plain text. Commands send the log's version, and after an unknown outcome Try again resends the
// same key. Who may is Rust's.

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const PATH = "/api/v1/workspaces/ws_1/tasks/tsk_1/submissions/1/work-log";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

/** A log as the room reads it to `per_me`. Unless a test says otherwise, `you` is what policy gives a controller who shared
 * it, or who reviews the draft: review on a draft, withdraw on a log `per_me` shared. */
const log = (over: Partial<WorkLog> = {}): WorkLog => {
  const built = base(over);
  return { ...built, you: over.you ?? { review: built.state === "draft", withdraw: built.state === "shared" && built.shared_by === "per_me", remove: false } };
};
const base = (over: Partial<WorkLog>): WorkLog => ({
  task_id: "tsk_1",
  submission_no: 1,
  state: "shared",
  source: "mcp",
  recorded: { submission_no: 1, task_version: 3, submitted_by: { id: "agt_a", org: "org_b" }, external: true, submitted_at: 1_796_385_600_000, commit_sha: null, no_code: true, connection: "mcp", checks: null },
  observed: null,
  edited: null,
  you: { review: false, withdraw: false, remove: false },
  reported: { instructions: ["Read the brief first."], choices: ["**Five steps**, <b>one</b> page."], checked: ["Followed each step."], unverified: ["No phone check."] },
  excerpts: null,
  attached_at: 1,
  shared_at: 2,
  shared_by: "per_ctl",
  ended_at: null,
  ended_by: null,
  version: 2,
  ...over,
});

type Call = { url: string; method: string; body: any; key: string | null };
let calls: Call[];
let reads: WorkLog[];
let command: (url: string, method: string) => Response | Promise<Response>;
let reviewerId: string;
let taskAnswer: () => Response;

beforeEach(() => {
  calls = [];
  reads = [log()];
  command = () => json(200, { task_id: "tsk_1", submission_no: 1, state: "shared", version: 3 });
  reviewerId = "per_own";
  taskAnswer = () => json(200, { task: { id: "tsk_1", title: "Write the staff setup notes", reviewer: reviewerId, submission_no: 1 }, submissions: [{ submission_no: 1, from: { id: "agt_a", org: "org_b" }, external: true, work_log: { state: "draft", source: "mcp" } }] });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    if (method === "GET" && url.endsWith("/tasks/tsk_1")) return taskAnswer();
    if (method === "GET") return reads.length > 1 ? json(200, reads.shift()) : reads.length ? json(200, reads[0]) : refused(404, "work_log_not_found");
    return command(url, method);
  });
});

const sent = () => calls.filter((call) => call.method !== "GET");

function page({ me = "per_me", archived = false }: { me?: string; archived?: boolean } = {}) {
  return render(<WorkLogReviewPage workspace="ws_1" roomName="Billing" task="tsk_1" me={me} names={{ per_ctl: "Sam Rivera", per_own: "Elena Lopez", agt_a: "Notes Agent" }} role="member" archived={archived} />);
}

function show(brief: WorkLogBrief, { me = "per_me", role = "member", archived = false }: { me?: string; role?: string; archived?: boolean } = {}) {
  return render(<SubmissionWorkLog workspace="ws_1" task="tsk_1" submission={1} brief={brief} me={me} names={{ per_ctl: "Sam Rivera", per_own: "Elena Lopez" }} role={role} archived={archived} agent={{ name: "Notes Agent", organization: "Agents Inc", external: true }} reviewer={{ name: "Elena Lopez", isMe: false }} />);
}

describe("a submission's work log", () => {
  it("says Not provided when there's none, and reads nothing", () => {
    show({ state: "none", source: null });
    expect(screen.getByText(/Not provided/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("shows a shared log in its labelled parts, the agent's words as plain text, and nothing to change for a member", async () => {
    const { container } = show({ state: "shared", source: "mcp" });
    expect(await screen.findByText("The agent says")).toBeInTheDocument();
    for (const part of ["Recorded by Podster", "Reported by Runner", "Sent by the agent through MCP. Not a transcript; it may leave things out."]) expect(screen.getByText(part)).toBeInTheDocument();
    expect(screen.getByText("None. This agent isn't paired through Runner.")).toBeInTheDocument();
    // Markup an agent wrote is text, never elements.
    expect(screen.getByText("**Five steps**, <b>one</b> page.")).toBeInTheDocument();
    expect(container.querySelector("b, strong")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove|Withdraw|Share/ })).toBeNull();
    expect(calls.map((call) => call.url)).toEqual([PATH]);
  });

  it("shows Runner's part as the demo lays it out, its values plain text, and hosts off the allow-list only counted", async () => {
    const observed = {
      run_started_at: 1_796_385_000_000,
      run_ended_at: 1_796_385_500_000,
      provider: "anthropic" as const,
      model: "claude-haiku-5-5",
      tools: [{ name: "read", count: 14 }, { name: "shell", count: 9 }],
      refused: [{ tool: "shell", code: "egress_not_allowed", count: 1 }],
      hosts_reached: ["github.com", "registry.npmjs.org"],
      hosts_refused: [],
      hosts_not_listed: 2,
      files_changed: ["src/pages/<b>orders</b>.tsx", "tests/orders.test.ts"],
      branch: "podster/tsk_1",
      commit_sha: "a1b2c3d".padEnd(40, "0"),
    };
    reads = [log({ source: "runner", observed, recorded: { ...base({}).recorded, connection: "runner", no_code: false, commit_sha: observed.commit_sha } })];
    const { container } = show({ state: "shared", source: "runner" });
    expect(await screen.findByText("Reported by Runner on its owner's machine")).toBeInTheDocument();
    expect(screen.getByText("Drafted by Runner from what it observed, and reviewed by its owner.")).toBeInTheDocument();
    for (const [label, text] of [
      ["Model", "Anthropic, claude-haiku-5-5"],
      ["Tools used", "read 14 · shell 9"],
      ["Refused", "1 call · egress_not_allowed"],
      ["Reached", "github.com, registry.npmjs.org"],
      ["Not reached", "2 hosts not on the allow list"],
      ["Files changed", "src/pages/<b>orders</b>.tsx, tests/orders.test.ts"],
      ["Pushed", "podster/tsk_1 at a1b2c3d"],
      ["Tests", "Tests: not run by Runner"],
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText("Run")).toBeInTheDocument();
    // A path an agent named with markup is text, never elements or a link.
    expect(container.querySelector("b, a[href*='orders']")).toBeNull();
  });

  it("lets the room's owner remove a shared log behind a confirmation, at its version", async () => {
    reads = [log({ you: { review: false, withdraw: false, remove: true } }), log({ state: "removed", reported: null, ended_by: "per_me", ended_at: 5, version: 3 })];
    command = () => json(200, { task_id: "tsk_1", submission_no: 1, state: "removed", version: 3 });
    show({ state: "shared", source: "mcp" }, { role: "owner" });
    await userEvent.click(await screen.findByRole("button", { name: "Remove…" }));
    const confirm = screen.getByRole("group", { name: "Remove this work log?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
    await screen.findByText(/Removed by You\. What it said is erased\./);
    expect(sent()).toEqual([{ url: `${PATH}/remove`, method: "POST", body: { version: 2 }, key: expect.any(String) }]);
  });

  it("lets whoever shared it withdraw it, and resends the same key after an unknown outcome", async () => {
    let answers = [json(503, { error: { code: "unavailable", message: "x" } }), json(200, { task_id: "tsk_1", submission_no: 1, state: "withdrawn", version: 3 })];
    command = () => answers.shift()!;
    reads = [log({ shared_by: "per_me" }), log({ state: "withdrawn", reported: null, ended_by: "per_me", ended_at: 5, version: 3 })];
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Withdraw…" }));
    await userEvent.click(screen.getByRole("button", { name: "Withdraw and erase" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Withdrawn")).toBeInTheDocument();
    expect(screen.getByText(/It's erased\. Elena Lopez sees a line saying you withdrew it/)).toBeInTheDocument();
    const [first, second] = sent();
    expect(first.url).toBe(`${PATH}/withdraw`);
    expect(second.key).toBe(first.key);
    expect(second.body).toEqual({ version: 2 });
    answers = [];
  });

  it("gives the controller the draft to check: edit an item, remove one, then share it", async () => {
    const draft = log({ state: "draft", shared_at: null, shared_by: null, version: 1 });
    reads = [draft, { ...draft, version: 2, reported: { ...draft.reported!, checked: ["Followed every step."] } }, { ...draft, version: 3, reported: { ...draft.reported!, checked: ["Followed every step."], unverified: [] } }, log({ version: 4 })];
    command = (url, method) => json(200, { task_id: "tsk_1", submission_no: 1, state: url.endsWith("/share") ? "shared" : "draft", version: method === "PUT" ? 2 : 4 });
    page();
    expect(await screen.findByRole("heading", { name: "Review work log" })).toBeInTheDocument();
    expect(await screen.findByText(/Check it before Elena Lopez sees it\./)).toBeInTheDocument();
    expect(screen.getByText("Write the staff setup notes · Billing · for Elena Lopez")).toBeInTheDocument();
    // Two columns: what the agent wrote, to edit, and a live preview of what the reviewer will see.
    const wrote = () => screen.getByRole("heading", { name: "What Notes Agent wrote" }).closest("section")!;
    expect(screen.getByRole("heading", { name: "What Elena Lopez will see" })).toBeInTheDocument();
    expect(screen.getAllByText("Followed each step.")).toHaveLength(2);
    const checked = within(wrote()).getByText("Followed each step.").closest("li")!;
    await userEvent.click(within(checked).getByRole("button", { name: "Edit" }));
    const box = screen.getByLabelText(/Edit this item/);
    await userEvent.clear(box);
    await userEvent.type(box, "Followed every step.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findAllByText("Followed every step.")).toHaveLength(2);
    expect(sent()[0]).toEqual({ url: PATH, method: "PUT", body: { version: 1, instructions: ["Read the brief first."], choices: ["**Five steps**, <b>one</b> page."], checked: ["Followed every step."], unverified: ["No phone check."], excerpts: [] }, key: expect.any(String) });
    const unverified = within(wrote()).getByText("No phone check.").closest("li")!;
    await userEvent.click(within(unverified).getByRole("button", { name: "Remove this item" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toMatchObject({ version: 2, unverified: [] });
    await screen.findByText("Nothing left here.");
    await userEvent.click(screen.getByRole("button", { name: "Share with the submission" }));
    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[2]).toMatchObject({ url: `${PATH}/share`, method: "POST", body: { version: 3 } });
    // The page moves to the demo's single box for a shared log, which says where it stands.
    expect(await screen.findByText("Shared with the submission")).toBeInTheDocument();
    expect(screen.getByText(/Elena Lopez and others who can read the submission see it now/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Today" })).toHaveAttribute("href", "/attention");
  });

  it("leaves a draft out behind a confirmation, and says why a refused share failed", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1 })];
    command = (url) => (url.endsWith("/share") ? refused(409, "work_log_closed") : json(200, { task_id: "tsk_1", submission_no: 1, state: "omitted", version: 2 }));
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Share with the submission" }));
    expect(await screen.findByText(/can't be shared or changed now/)).toBeInTheDocument();
    reads = [log({ state: "omitted", reported: null, shared_by: null, shared_at: null, ended_by: "per_me", ended_at: 5, version: 2 })];
    await userEvent.click(screen.getByRole("button", { name: "Leave it out…" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Leave the work log out?" })).getByRole("button", { name: "Leave it out" }));
    expect(await screen.findByText("Not shared")).toBeInTheDocument();
    expect(screen.getByText(/You left it out\. Elena Lopez sees “Not provided”/)).toBeInTheDocument();
    expect(sent().map((call) => call.url)).toEqual([`${PATH}/share`, `${PATH}/omit`]);
  });

  it("keeps the task's block read-only, pointing the controller to the review page", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1 })];
    show({ state: "draft", source: "mcp" });
    const link = await screen.findByRole("link", { name: "Review work log" });
    expect(link).toHaveAttribute("href", "/w/ws_1/tasks/tsk_1/work-log");
    expect(screen.queryByRole("button", { name: /Share|Leave it out|Edit/ })).toBeNull();
    expect(screen.queryByText(/Check it before/)).toBeNull();
  });

  it("points whoever shared a log to the page to withdraw it, and offers withdraw nowhere on the task", async () => {
    reads = [log({ shared_by: "per_me" })];
    show({ state: "shared", source: "mcp" });
    expect(await screen.findByRole("link", { name: "Open the work log page" })).toHaveAttribute("href", "/w/ws_1/tasks/tsk_1/work-log");
    expect(screen.queryByRole("button", { name: /Withdraw/ })).toBeNull();
  });

  it("offers no review in an archived room, and reads a log that's gone as Not provided", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1 })];
    page({ archived: true });
    await screen.findByText("The agent says");
    expect(screen.queryByRole("button", { name: "Share with the submission" })).toBeNull();
    reads = [];
    show({ state: "shared", source: "mcp" });
    expect(await screen.findByText(/There's no work log here for you to read now/)).toBeInTheDocument();
  });
});

describe("the review page", () => {
  it("says there's nothing to review when the log isn't one the viewer may read", async () => {
    reads = [];
    page();
    expect(await screen.findByText("The draft was erased")).toBeInTheDocument();
    expect(screen.getByText(/There's nothing here for you to review/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Today" })).toHaveAttribute("href", "/attention");
  });

  it("says there's nothing here when the task itself isn't one the viewer may read", async () => {
    taskAnswer = () => refused(404, "task_not_found");
    page();
    expect(await screen.findByText("The draft was erased")).toBeInTheDocument();
    expect(screen.queryByText(/couldn't read this/)).toBeNull();
  });

  it("shows a named tester's narrow read, whose submissions name nobody, the not-available state instead of failing", async () => {
    // The narrow read (TESTING.md section 3) lists each submission's number, commit and time only, and the log read refuses them.
    taskAnswer = () => json(200, { task: { id: "tsk_1", title: "Write the staff setup notes", reviewer: reviewerId, submission_no: 1 }, submissions: [{ submission_no: 1, commit_sha: null, created_at: 1 }], artifacts: [], files: [], messages: [], history: [], visible: { submissions: "own", conversation: false } });
    reads = [];
    page({ me: "per_guest" });
    expect(await screen.findByText("The draft was erased")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Today" }).closest("p")).toHaveTextContent("Today / The agent");
    expect(screen.queryByText(/couldn't read this/)).toBeNull();
  });

  it("speaks to the viewer when they are the task's reviewer", async () => {
    reviewerId = "per_me";
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1 })];
    page();
    expect(await screen.findByText(/Check it before you see it\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What you will see" })).toBeInTheDocument();
    expect(screen.queryByText(/You sees/)).toBeNull();
  });
});

describe("the follow-ups of PR 1033", () => {
  it("offers an organization admin Withdraw on the task once someone else controls the agent, behind a confirmation", async () => {
    reads = [log({ you: { review: false, withdraw: true, remove: false } }), log({ state: "withdrawn", reported: null, ended_by: "per_me", ended_at: 5, version: 3 })];
    command = () => json(200, { task_id: "tsk_1", submission_no: 1, state: "withdrawn", version: 3 });
    show({ state: "shared", source: "mcp" });
    expect(await screen.findByText(/Sam Rivera no longer controls Notes Agent\. As an admin of its organization/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open the work log page" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw…" }));
    const confirm = screen.getByRole("group", { name: "Withdraw this work log?" });
    expect(within(confirm).getByText(/Sam Rivera and the reviewer are told/)).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole("button", { name: "Withdraw and erase" }));
    await screen.findByText(/Withdrawn by You, an admin of the agent's organization\./);
    expect(sent()).toEqual([{ url: `${PATH}/withdraw`, method: "POST", body: { version: 2 }, key: expect.any(String) }]);
  });

  it("offers no Withdraw where the read doesn't, whatever the viewer's role", async () => {
    reads = [log()];
    show({ state: "shared", source: "mcp" }, { role: "owner" });
    await screen.findByText("The agent says");
    expect(screen.queryByRole("button", { name: /Withdraw|Remove/ })).toBeNull();
  });

  it("tells a controller who lost control that the draft is read-only, and offers nothing on it", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, you: { review: false, withdraw: false, remove: false } })];
    page();
    expect(await screen.findByText(/You no longer control Notes Agent\./)).toBeInTheDocument();
    expect(screen.queryByText(/Check it before/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Share with the submission|Leave it out|Edit|Remove this item/ })).toBeNull();
  });

  it("shows the checks Podster observed for a code task's commit, and when there are none to say", async () => {
    reads = [log({ recorded: { ...base({}).recorded, no_code: false, commit_sha: "ab".repeat(20), checks: { state: "failure", counts: { success: 12, failure: 2, pending: 0 }, observed_at: 1_796_385_600_000 } } })];
    show({ state: "shared", source: "mcp" });
    expect(await screen.findByText(/2 failed, 12 passed/)).toBeInTheDocument();
    reads = [log({ recorded: { ...base({}).recorded, no_code: false, commit_sha: "ab".repeat(20), checks: null } })];
    show({ state: "shared", source: "mcp" });
    expect(await screen.findByText("None observed for this commit")).toBeInTheDocument();
  });

  it("marks the items the controller changed, by name for others and as you on the draft", async () => {
    const edited = { instructions: [false], choices: [true], checked: [false], unverified: [false] };
    reads = [log({ edited })];
    show({ state: "shared", source: "mcp" });
    const item = (await screen.findByText(/\*\*Five steps\*\*/)).closest("li")!;
    expect(within(item).getByText(/· edited by Sam Rivera/)).toBeInTheDocument();
    expect(screen.getAllByText(/edited by/)).toHaveLength(1);
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, edited })];
    page();
    expect(await screen.findByText(/· edited by you/)).toBeInTheDocument();
  });

  // Ruling 115: an edit replaces the whole log, excerpts included, so every save carries the excerpts that stay.
  const EXCERPTS = ["Keep it to one page.", "Don't mention the admin screens."];

  it("keeps the prompt excerpts when the controller edits an item", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, excerpts: EXCERPTS })];
    page();
    const wrote = () => screen.getByRole("heading", { name: "What Notes Agent wrote" }).closest("section")!;
    const excerpts = await screen.findByRole("region", { name: "Prompt excerpts" });
    expect(within(excerpts).getByText(/What you told Notes Agent, quoted by it\. Always reviewed by you/)).toBeInTheDocument();
    // Shown on the draft and in the preview of what the reviewer will see.
    expect(screen.getAllByText("Keep it to one page.")).toHaveLength(2);
    await userEvent.click(within(within(wrote()).getByText("Followed each step.").closest("li")!).getByRole("button", { name: "Edit" }));
    const box = screen.getByLabelText(/Edit this item/);
    await userEvent.clear(box);
    await userEvent.type(box, "Followed every step.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ version: 1, checked: ["Followed every step."], excerpts: EXCERPTS });
  });

  it("keeps the prompt excerpts when the controller removes an item", async () => {
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, excerpts: EXCERPTS })];
    page();
    const wrote = () => screen.getByRole("heading", { name: "What Notes Agent wrote" }).closest("section")!;
    await screen.findByRole("region", { name: "Prompt excerpts" });
    await userEvent.click(within(within(wrote()).getByText("No phone check.").closest("li")!).getByRole("button", { name: "Remove this item" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ version: 1, unverified: [], excerpts: EXCERPTS });
  });

  it("removes exactly one excerpt, keeping the agent's lists as they are", async () => {
    const draft = log({ state: "draft", shared_by: null, shared_at: null, version: 1, excerpts: EXCERPTS });
    reads = [draft, { ...draft, version: 2, excerpts: [EXCERPTS[1]] }];
    command = () => json(200, { task_id: "tsk_1", submission_no: 1, state: "draft", version: 2 });
    page();
    const excerpts = await screen.findByRole("region", { name: "Prompt excerpts" });
    const first = within(excerpts).getByText("Keep it to one page.").closest("li")!;
    await userEvent.click(within(first).getByRole("button", { name: "Remove this excerpt" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual({ url: PATH, method: "PUT", body: { version: 1, ...draft.reported!, excerpts: [EXCERPTS[1]] }, key: expect.any(String) });
    await waitFor(() => expect(screen.queryByText("Keep it to one page.")).toBeNull());
    expect(screen.getAllByText("Don't mention the admin screens.")).toHaveLength(2);
  });

  it("shows excerpts as inert plain text, on the task and on the draft", async () => {
    const hostile = "<b>Bold</b> **star** [link](https://example.com) <a href=\"https://example.com\">a</a>\nsecond line";
    reads = [log({ excerpts: [hostile] })];
    const shared = show({ state: "shared", source: "mcp" });
    expect(await screen.findByText("Prompt excerpts")).toBeInTheDocument();
    expect(screen.getByText("What Sam Rivera told the agent. Each was reviewed before sharing.")).toBeInTheDocument();
    const item = screen.getByText(/\*\*star\*\*/);
    expect(item.textContent).toBe(hostile);
    expect(shared.container.querySelector("b, strong, a, em")).toBeNull();
    shared.unmount();
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, excerpts: [hostile] })];
    const draft = page();
    await screen.findByRole("region", { name: "Prompt excerpts" });
    expect(screen.getAllByText(/\*\*star\*\*/)).toHaveLength(2);
    expect(draft.container.querySelector("b, strong, em, a[href*='example']")).toBeNull();
  });

  it("marks an excerpt with hidden characters on the draft, and still sends the stored text as it is", async () => {
    const hidden = "Keep it short\u{E0041}\u202E";
    reads = [log({ state: "draft", shared_by: null, shared_at: null, version: 1, excerpts: [hidden, EXCERPTS[1]] })];
    page();
    const excerpts = await screen.findByRole("region", { name: "Prompt excerpts" });
    expect(within(excerpts).getByText(/Contains 2 hidden characters\. They aren't shown here, but stay in the excerpt if you share it\./)).toBeInTheDocument();
    expect(within(excerpts).getAllByText(/hidden character/)).toHaveLength(1);
    // A draft isn't shared yet, so its preview doesn't say it was reviewed.
    expect(screen.getByText("What its owner told the agent.")).toBeInTheDocument();
    expect(screen.queryByText(/Each was reviewed before sharing/)).toBeNull();
    const second = within(excerpts).getByText(EXCERPTS[1]).closest("li")!;
    await userEvent.click(within(second).getByRole("button", { name: "Remove this excerpt" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    // The raw stored string goes back, hidden characters and all: the server checks excerpts were only removed.
    expect(sent()[0].body.excerpts).toEqual([hidden]);
  });

  it("shows no excerpts part when the log has none", async () => {
    show({ state: "shared", source: "mcp" });
    await screen.findByText("The agent says");
    expect(screen.queryByText("Prompt excerpts")).toBeNull();
  });

  it("reads an overseen log through the agent's route, and offers nothing", async () => {
    const overseen = "/api/v1/workspaces/ws_1/agents/agt_a/tasks/tsk_1/submissions/1/work-log";
    reads = [log({ you: { review: false, withdraw: false, remove: false } })];
    render(<SubmissionWorkLog workspace="ws_1" overseenAgent="agt_a" task="tsk_1" submission={1} brief={{ state: "shared", source: "mcp" }} me="per_me" names={{}} role={undefined} archived agent={{ name: "Notes Agent", external: true }} reviewer={{ name: "Elena Lopez", isMe: false }} />);
    await screen.findByText("The agent says");
    expect(calls.map((call) => call.url)).toEqual([overseen]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
