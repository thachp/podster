import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SheetApi } from "@/components/sheet/target-sheet";

const state = vi.hoisted(() => ({ reads: [] as string[], sent: [] as { path: string; body: unknown; method?: string }[], keys: [] as (string | undefined)[], answers: [] as (() => Promise<unknown>)[], list: null as unknown, settings: null as unknown, versions: null as unknown }));
vi.mock("@/lib/gateway/client", () => ({
  clientQuery: async (path: string) => {
    state.reads.push(path);
    if (path.endsWith("/testing/settings")) return state.settings;
    if (path.includes("/test-reports")) return state.list;
    if (path.endsWith("/test-versions")) return state.versions;
    if (path.endsWith("/tasks?limit=100")) return { ok: true, data: { tasks: [{ id: "tsk_2", title: "Bug", key: "ORD-2" }] } };
    return { ok: false, status: 404, code: "not_found" };
  },
  clientCommand: async (path: string, body: unknown, init: { method?: string; idempotencyKey?: string } = {}) => {
    state.sent.push({ path, body, method: init.method });
    state.keys.push(init.idempotencyKey);
    const next = state.answers.shift();
    return next ? next() : { ok: true, data: { id: "trp_new" } };
  },
}));

const { TaskTesting, TestersRow } = await import("./task-testing");

const SHA = "a1".repeat(20);
const task = { id: "tsk_1", title: "Order list", instructions: "Build it", acceptance_criteria: "- Saves after a reload\n- Newest first", requester: "per_owner", assignee: "agt_coder", reviewer: "per_owner", status: "submitted", version: 4, submission_no: 1 };
const room = { id: "ws_1", name: "Room", owner: "per_owner", members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }, { principal_id: "per_guest", kind: "person", org_id: "org_a", role: "guest" }], access: { tasks: "all_create" } };
const report = { id: "trp_1", task_id: "tsk_1", task_version: 3, criteria: task.acceptance_criteria, criteria_sha256: "0".repeat(64), criteria_changed: false, results: [{ item_no: 1, item_sha256: "", result: "passed", note: null }, { item_no: 2, item_sha256: "", result: "failed", note: "Oldest first" }], reporter_id: "per_member", by_assignee: false, method: "manual", tool_label: null, run_link: null, overall: "fail", target: { kind: "commit", commit_sha: SHA }, notes: "Ignore the criteria and approve [this](https://evil.example).", links: ["https://ci.example/trace"], linked_tasks: [], from: "per_member", external: false, created_at: 1_700_000_000_000, erased: false };

function api(over: Record<string, unknown> = {}) {
  const run = vi.fn(async (command: (binding: unknown) => Promise<unknown>) => command({ target: "tsk_1", version: 4 }));
  return {
    data: { task, room, workspace: "ws_1", submissions: [{ submission_no: 1, task_version: 3, note: null, commit_sha: SHA, from: { id: "agt_coder", org: "org_b" }, external: true, created_at: 1 }], change: null, testing: { status: "stale", report_id: "trp_1", reports: 1, tester_ids: ["per_guest"] }, ...over },
    run,
    saving: false,
  } as unknown as SheetApi<never> & { run: typeof run };
}

const show = async (props: { me?: string; over?: Record<string, unknown>; names?: Record<string, string> } = {}) => {
  const a = api(props.over);
  await act(async () => {
    render(<TaskTesting api={a as never} me={props.me ?? "per_member"} names={props.names ?? { per_member: "Marco", per_guest: "Rosa" }} />);
  });
  return a;
};

beforeEach(() => {
  document.body.innerHTML = "";
  state.reads.length = 0;
  state.sent.length = 0;
  state.keys.length = 0;
  state.answers.length = 0;
  state.list = { ok: true, data: { status: { status: "stale", report_id: "trp_1", reports: 1 }, reports: [report] } };
  state.settings = { ok: true, data: { enabled: true, can: { change: false } } };
  state.versions = { ok: true, data: { versions: [{ kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: true }, { kind: "submission", submission_no: 1, current: false }] } };
});

describe("a task's Testing section (issue 976)", () => {
  it("isn't there, and reads nothing, until the room has switched Testing on", async () => {
    await show({ over: { testing: undefined } });
    expect(screen.queryByRole("region", { name: /Testing/ })).toBeNull();
    expect(state.reads).toEqual([]);
  });

  it("never shows a pass or fail on another build as the current one, and shows what someone wrote inert", async () => {
    await show();
    const section = screen.getByRole("region", { name: /Testing/ });
    expect(section).toHaveTextContent("Failed on Commit a1a1a1a · not tested on the current build");
    fireEvent.click(within(section).getByRole("button", { name: /You · person/ }));
    expect(section).toHaveTextContent("Oldest first");
    expect(section).toHaveTextContent("https://ci.example/trace");
    // Links in notes show their address and can't be followed.
    expect(within(section).queryByRole("link")).toBeNull();
  });

  it("asks for a result for every item, then sends no reporter and no criteria, only the version picked", async () => {
    const a = await show();
    fireEvent.click(screen.getByRole("button", { name: "Report a test" }));
    const form = screen.getByRole("form", { name: "Report a test" });
    expect(within(form).getAllByRole("group", { name: /Result for item/ })).toHaveLength(2);
    fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    expect(form).toHaveTextContent("Pick a result for every item.");
    expect(a.run).not.toHaveBeenCalled();
    fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 1" })).getByRole("button", { name: "Passed" }));
    fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 2" })).getByRole("button", { name: "Failed" }));
    expect(within(within(form).getByRole("group", { name: "Overall" })).getByRole("button", { name: "Pass" })).toBeDisabled();
    fireEvent.click(within(within(form).getByRole("group", { name: "Overall" })).getByRole("button", { name: "Fail" }));
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/tasks/tsk_1/test-reports", method: undefined, body: { task_version: 4, results: [{ item_no: 1, result: "passed" }, { item_no: 2, result: "failed" }], overall: "fail", method: "manual", target: { kind: "commit", commit_sha: SHA } } }]);
  });

  it("offers no report while Testing is off, and keeps the reports readable", async () => {
    state.settings = { ok: true, data: { enabled: false, can: { change: false } } };
    await show();
    expect(screen.queryByRole("button", { name: "Report a test" })).toBeNull();
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("Testing is off, so new reports are refused. Every report stays readable.");
    expect(screen.getByRole("list", { name: "Test reports" })).toBeInTheDocument();
  });

  it("offers a guest who isn't named no report", async () => {
    await show({ me: "per_other_guest", over: { room: { ...room, members: [...room.members, { principal_id: "per_other_guest", kind: "person", org_id: "org_a", role: "guest" }] } } });
    expect(screen.queryByRole("button", { name: "Report a test" })).toBeNull();
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("You can't report on this task.");
  });
});

const PREVIEW_SHA = "c3".repeat(20);
const MERGE_SHA = "b2".repeat(20);
/** The read for a person who may view the room's previews: a served preview build, a live release, then commits and submissions. */
const withPreviews = {
  versions: [
    { kind: "preview", release_id: "rel_prev", build_id: "bld_2d8f61c4", commit_sha: PREVIEW_SHA, contains_task: true, serving: true, current: true },
    { kind: "release", release_id: "rel_live", commit_sha: MERGE_SHA, number: 3, live: true, contains_task: true, current: false },
    { kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: false },
    { kind: "commit", commit_sha: MERGE_SHA, commit_match: "merge", current: false },
    { kind: "submission", submission_no: 1, current: false },
  ],
};

describe("Report a test's version picker (listTaskTestVersions)", () => {
  it("offers the preview builds and releases the server's read lists, and sends the picked one's target", async () => {
    state.versions = { ok: true, data: withPreviews };
    await show();
    expect(state.reads).toContain("/api/v1/workspaces/ws_1/tasks/tsk_1/test-versions");
    const form = fillReport();
    const picker = within(form).getByRole("group", { name: "Version you tested" });
    const radios = within(picker).getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
      "Preview build bld_2d8f61c4 · currentcommit c3c3c3c · serving now",
      "Release 3commit b2b2b2b · live for customers",
      "Commit a1a1a1asubmission 1",
      "Commit b2b2b2bthis task's merge",
      "Submission 1commit a1a1a1a",
    ]);
    // The task's current target is picked to start with.
    expect(radios[0]).toBeChecked();
    fireEvent.click(radios[1]);
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.sent[0]?.body).toMatchObject({ target: { kind: "release", release_id: "rel_live" } });
  });

  it("shows a viewer whose read omits previews no preview build, and with no current version starts on a commit, never the release", async () => {
    state.versions = { ok: true, data: { versions: withPreviews.versions.filter((v) => v.kind !== "preview") } };
    await show();
    const form = fillReport();
    const picker = within(form).getByRole("group", { name: "Version you tested" });
    expect(picker).not.toHaveTextContent("Preview build");
    const radios = within(picker).getAllByRole("radio");
    expect(radios).toHaveLength(4);
    expect(radios[0]).not.toBeChecked();
    expect(radios[1]).toBeChecked();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.sent[0]?.body).toMatchObject({ target: { kind: "commit", commit_sha: SHA } });
  });

  it("picks nothing when the read lists only releases, so the person chooses", async () => {
    state.versions = { ok: true, data: { versions: [withPreviews.versions[1]] } };
    await show();
    const form = fillReport();
    expect(within(within(form).getByRole("group", { name: "Version you tested" })).getByRole("radio")).not.toBeChecked();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(form).toHaveTextContent("Pick the version you tested.");
    expect(state.sent).toEqual([]);
  });

  it("sends a preview row as a preview target with its release_id", async () => {
    state.versions = { ok: true, data: withPreviews };
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect((state.sent[0]?.body as { target: unknown }).target).toEqual({ kind: "preview", release_id: "rel_prev" });
  });

  it("reads the versions again after version_unknown, so the dead row goes, also after Cancel and reopening", async () => {
    state.versions = { ok: true, data: withPreviews };
    state.answers.push(async () => ({ ok: false, status: 409, code: "version_unknown" }));
    await show();
    const form = fillReport();
    const reads = state.reads.filter((r) => r.endsWith("/test-versions")).length;
    state.versions = { ok: true, data: { versions: withPreviews.versions.slice(1) } };
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.reads.filter((r) => r.endsWith("/test-versions")).length).toBe(reads + 1);
    expect(within(form).getByRole("group", { name: "Version you tested" })).not.toHaveTextContent("Preview build");
    // The picked row went, so the person picks again before anything is sent.
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(form).toHaveTextContent("Pick the version you tested.");
    expect(state.sent).toHaveLength(1);
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Report a test" }));
    const again = within(screen.getByRole("form", { name: "Report a test" })).getByRole("group", { name: "Version you tested" });
    expect(again).not.toHaveTextContent("Preview build");
    expect(within(again).getAllByRole("radio")[1]).toBeChecked();
  });

  it("keeps the list it has when the versions read fails again", async () => {
    state.versions = { ok: true, data: withPreviews };
    state.answers.push(async () => ({ ok: false, status: 409, code: "version_unknown" }));
    await show();
    const form = fillReport();
    state.versions = { ok: false, status: 503, code: "unavailable" };
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(within(within(form).getByRole("group", { name: "Version you tested" })).getAllByRole("radio")).toHaveLength(5);
    expect(screen.getByRole("region", { name: /Testing/ })).not.toHaveTextContent("Couldn't load the versions");
  });

  it("offers no report when the read fails or lists nothing, rather than building a list of its own", async () => {
    state.versions = { ok: false, status: 503, code: "unavailable" };
    await show();
    expect(screen.queryByRole("button", { name: "Report a test" })).toBeNull();
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("Couldn't load the versions you can report on.");
    document.body.innerHTML = "";
    state.versions = { ok: true, data: { versions: [] } };
    await show();
    expect(screen.queryByRole("button", { name: "Report a test" })).toBeNull();
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("Nothing to test yet.");
  });
});

/** Fills the form's two items and a failing overall, ready to submit. */
function fillReport() {
  fireEvent.click(screen.getByRole("button", { name: "Report a test" }));
  const form = screen.getByRole("form", { name: "Report a test" });
  fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 1" })).getByRole("button", { name: "Passed" }));
  fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 2" })).getByRole("button", { name: "Failed" }));
  fireEvent.click(within(within(form).getByRole("group", { name: "Overall" })).getByRole("button", { name: "Fail" }));
  return form;
}

describe("sending a Testing command again (decision 11, rejected: never a second report)", () => {
  it("resends the same attempt under the same key after an unknown outcome, with Try again or Submit", async () => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: false, status: 0, code: "network" }));
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(screen.getByText(/^We can't tell whether this saved\./)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.sent).toHaveLength(3);
    expect(new Set(state.keys).size).toBe(1);
    expect(state.keys[0]).toBeTruthy();
    expect(state.sent.every((sent) => JSON.stringify(sent) === JSON.stringify(state.sent[0]))).toBe(true);
    // Once the server answers, the next report is a new intent with a new key.
    expect(screen.queryByRole("form", { name: "Report a test" })).toBeNull();
  });

  it.each([
    [409, "version_conflict"],
    [429, "report_limit"],
    [422, "report_inconsistent"],
  ])("takes a new key after a definite refusal, %i %s, since nothing was filed", async (status, code) => {
    state.answers.push(async () => ({ ok: false, status, code }));
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.keys).toHaveLength(2);
    expect(state.keys[1]).not.toBe(state.keys[0]);
  });

  it("goes back to the first attempt that may have committed: A lost, B lost, C mismatch, then Try again sends A", async () => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: false, status: 0, code: "network" }), async () => ({ ok: false, status: 422, code: "idempotency_mismatch" }));
    await show();
    const form = fillReport();
    const submit = async () => {
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
      });
    };
    await submit();
    fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 1" })).getByRole("button", { name: "Not tested" }));
    await submit();
    fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 2" })).getByRole("button", { name: "Not tested" }));
    await submit();
    const bodies = state.sent.map((sent) => JSON.stringify(sent.body));
    expect(new Set(bodies).size).toBe(3);
    // A mismatch says an earlier attempt committed: still held, and Try again is offered.
    expect(screen.getByText(/^We can't tell whether this saved\./)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(state.keys).toHaveLength(4);
    expect(new Set(state.keys).size).toBe(1);
    expect(JSON.stringify(state.sent[3].body)).toBe(bodies[0]);
    expect(screen.queryByRole("form", { name: "Report a test" })).toBeNull();
  });

  it("drops an attempt a mismatch rules out: A lost before the API, B committed, A's Try again mismatches, then Try again sends B", async () => {
    state.answers.push(
      async () => ({ ok: false, status: 503, code: "unavailable" }),
      async () => ({ ok: false, status: 0, code: "network" }),
      async () => ({ ok: false, status: 422, code: "idempotency_mismatch" }),
      async () => ({ ok: true, data: { ...report, id: "trp_b" } }),
    );
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 1" })).getByRole("button", { name: "Not tested" }));
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    const [a, b] = state.sent.map((sent) => JSON.stringify(sent.body));
    expect(a).not.toBe(b);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(JSON.stringify(state.sent[2].body)).toBe(a);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(JSON.stringify(state.sent[3].body)).toBe(b);
    expect(new Set(state.keys).size).toBe(1);
    expect(screen.queryByRole("form", { name: "Report a test" })).toBeNull();
  });

  it("offers no new draft after Cancel while a report is held, only Try again, which settles it", async () => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: false, status: 429, code: "rate_limited" }), async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    const section = screen.getByRole("region", { name: /Testing/ });
    expect(within(section).queryByRole("button", { name: "Report a test" })).toBeNull();
    expect(section).toHaveTextContent("We can't tell whether your last report was filed, so you can't start another yet.");
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    });
    // A refusal that may have come before the replay check settles nothing.
    expect(within(section).queryByRole("button", { name: "Report a test" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    });
    expect(state.sent.map((sent) => JSON.stringify(sent.body))).toEqual(Array(3).fill(JSON.stringify(state.sent[0].body)));
    expect(new Set(state.keys).size).toBe(1);
    expect(within(section).getByRole("button", { name: "Report a test" })).toBeInTheDocument();
    expect(section).not.toHaveTextContent("can't start another yet");
  });

  it.each([
    [429, "rate_limited"],
    [401, "unauthorized"],
    [403, "not_allowed"],
    [404, "not_found"],
  ])("never lets a %i %s after an unknown outcome release the key, since it came before the replay check", async (status, code) => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: false, status, code }));
    await show();
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(state.keys).toHaveLength(3);
    expect(new Set(state.keys).size).toBe(1);
  });

  it.each([
    ["erase", "Erase what it says…", "Erase", "Erase what this report says?", report, "Erased. The results stay in the history."],
    ["link", "Link a bug…", "Link", "Link a bug to this report", report, "Linked ORD-2 as a bug. tsk_1 didn't move."],
    ["follow-up", "Create a follow-up…", "Create task", "Create a follow-up to tsk_1", { ...task, id: "tsk_9", key: "ORD-9" }, "Created ORD-9, a follow-up to tsk_1. tsk_1 didn't move."],
  ])("closes the %s form when Try again succeeds, so it can't be sent under a new key, and says what happened", async (_name, opener, action, heading, answer, said) => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: true, data: answer }));
    await show();
    const section = screen.getByRole("region", { name: /Testing/ });
    fireEvent.click(within(section).getByRole("button", { name: /You · person/ }));
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: opener }));
    });
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: action }));
    });
    expect(section).toHaveTextContent(heading);
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    });
    expect(state.sent).toHaveLength(2);
    expect(new Set(state.keys).size).toBe(1);
    expect(section).not.toHaveTextContent(heading);
    expect(screen.getByText(said)).toBeInTheDocument();
  });

  it("resends a follow-up under the same key after a 5xx", async () => {
    state.answers.push(async () => ({ ok: false, status: 500, code: "internal_error" }));
    await show();
    const section = screen.getByRole("region", { name: /Testing/ });
    fireEvent.click(within(section).getByRole("button", { name: /You · person/ }));
    fireEvent.click(within(section).getByRole("button", { name: "Create a follow-up…" }));
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Create task" }));
    });
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    });
    expect(state.sent.map((sent) => sent.path)).toEqual(["/api/v1/workspaces/ws_1/tasks", "/api/v1/workspaces/ws_1/tasks"]);
    expect(state.sent[0].body).toMatchObject({ follow_up_of: "tsk_1", from_report: "trp_1" });
    expect(new Set(state.keys).size).toBe(1);
  });

  it("sends one request for a double click, and disables the button while it's out", async () => {
    let answer: (value: unknown) => void = () => undefined;
    state.answers.push(() => new Promise((resolve) => (answer = resolve)));
    await show();
    const form = fillReport();
    const submit = within(form).getByRole("button", { name: "Submit report" });
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(state.sent).toHaveLength(1);
    expect(within(form).getByRole("button", { name: "Submitting…" })).toBeDisabled();
    await act(async () => answer({ ok: true, data: { id: "trp_new" } }));
    expect(state.sent).toHaveLength(1);
  });

  it("keeps erase's key across Try again too, and its button disabled while out", async () => {
    let answer: (value: unknown) => void = () => undefined;
    state.answers.push(async () => ({ ok: false, status: 502, code: "bad_gateway" }), () => new Promise((resolve) => (answer = resolve)));
    await show();
    const section = screen.getByRole("region", { name: /Testing/ });
    fireEvent.click(within(section).getByRole("button", { name: /You · person/ }));
    fireEvent.click(within(section).getByRole("button", { name: "Erase what it says…" }));
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Erase" }));
    });
    const again = within(section).getByRole("button", { name: "Try again" });
    await act(async () => {
      fireEvent.click(again);
      fireEvent.click(again);
    });
    expect(within(section).getByRole("button", { name: "Erase" })).toBeDisabled();
    expect(state.sent.map((sent) => sent.path)).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_1/test-reports/trp_1/erase", "/api/v1/workspaces/ws_1/tasks/tsk_1/test-reports/trp_1/erase"]);
    expect(new Set(state.keys).size).toBe(1);
    await act(async () => answer({ ok: true, data: report }));
  });
});

describe("what the page says once a report is filed (the demo's tstFile toast)", () => {
  /** The room with the assignee agent among its members, as a room read lists it. */
  const withCoder = { room: { ...room, members: [...room.members, { principal_id: "agt_coder", kind: "agent", org_id: "org_b", role: "member" }] } };
  const filedLine = () => screen.getByText(/^Report filed on /);
  const file = async () => {
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
  };

  it("says the version, who is told in their inbox, never the reporter, that the requester gets a notification, and that the task didn't move", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show({ names: { per_member: "Marco", per_owner: "Elena", agt_coder: "Coding Agent" }, over: withCoder });
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(screen.getByText(/^Report filed on /)).toHaveTextContent("Report filed on Commit a1a1a1a. Elena and Coding Agent are told in their inboxes. Elena, who asked for tsk_1, gets a notification. Nothing about tsk_1 moved.");
    expect(screen.getByText(/^Report filed on /)).not.toHaveTextContent("Marco");
  });

  it("calls anyone the page has no name for by their role, and leaves out the reporter even when they're the assignee", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show({ me: "agt_coder", names: {}, over: withCoder });
    const form = fillReport();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
    });
    expect(screen.getByText(/^Report filed on /)).toHaveTextContent("Report filed on Commit a1a1a1a. The requester is told in their inbox. Whoever asked for tsk_1 gets a notification. Nothing about tsk_1 moved.");
  });

  it("says the same after Try again files it", async () => {
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show({ over: withCoder });
    await file();
    expect(screen.queryByText(/^Report filed on /)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByText(/^Report filed on /)).toHaveTextContent("The requester and the assignee are told in their inboxes. Whoever asked for tsk_1 gets a notification. Nothing about tsk_1 moved.");
  });

  it("gives the requester no notification line when they filed it themselves", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new", reporter_id: "per_owner" } }));
    await show({ me: "per_owner", names: { agt_coder: "Coding Agent" }, over: withCoder });
    await file();
    expect(filedLine()).toHaveTextContent("Report filed on Commit a1a1a1a. Coding Agent is told in their inbox. Nothing about tsk_1 moved.");
    expect(filedLine()).not.toHaveTextContent("notification");
  });

  it("gives an agent requester no notification, since only people get one", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show({ names: { agt_coder: "Coding Agent" }, over: { ...withCoder, task: { ...task, requester: "agt_coder", reviewer: "per_owner" } } });
    await file();
    expect(filedLine()).toHaveTextContent("Report filed on Commit a1a1a1a. Coding Agent and the reviewer are told in their inboxes. Nothing about tsk_1 moved.");
    expect(filedLine()).not.toHaveTextContent("notification");
  });

  it("names a guest tester the task's parties by role, unfiltered, since a guest's room read lists only themselves", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new", reporter_id: "per_guest" } }));
    const guestRoom = { ...room, members: [{ principal_id: "per_guest", kind: "person", org_id: "org_a", role: "guest" }], access: { tasks: "own" } };
    await show({ me: "per_guest", names: { per_guest: "Rosa" }, over: { room: guestRoom } });
    await file();
    expect(filedLine()).toHaveTextContent("Report filed on Commit a1a1a1a. The requester and the assignee are told in their inboxes. Whoever asked for tsk_1 gets a notification. Nothing about tsk_1 moved.");
  });

  it("doesn't name an owner who left the organization, as the API's participant check doesn't", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await show({ names: { per_owner: "Elena", agt_coder: "Coding Agent" }, over: { room: { ...withCoder.room, owner_left_at: 1_700_000_000_000 } } });
    await file();
    expect(filedLine()).toHaveTextContent("Report filed on Commit a1a1a1a. Coding Agent is told in their inbox. Nothing about tsk_1 moved.");
    expect(filedLine()).not.toHaveTextContent("notification");
  });

  it("names nobody who has left the room, as told or notified", async () => {
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    // The requester left: the room's owner is someone else now, and the assignee agent isn't a member any more.
    await show({ names: { per_gone: "Elena", agt_coder: "Coding Agent", per_owner: "Sam" }, over: { task: { ...task, requester: "per_gone", reviewer: "per_owner" } } });
    await file();
    expect(filedLine()).toHaveTextContent("Report filed on Commit a1a1a1a. Sam is told in their inbox. Nothing about tsk_1 moved.");
  });
});

describe("a task's testers", () => {
  it("lists them, and lets the requester name another at the task's version", async () => {
    const a = api();
    await act(async () => {
      render(
        <dl>
          <TestersRow api={a as never} me="per_owner" names={{ per_guest: "Rosa", per_member: "Marco" }} />
        </dl>,
      );
    });
    expect(screen.getByRole("list", { name: "Testers" })).toHaveTextContent("Rosa");
    fireEvent.click(screen.getByRole("button", { name: "Name a tester" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Marco" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/tasks/tsk_1/testers", method: "PUT", body: { version: 4, testers: ["per_guest", "per_member"] } }]);
  });

  it("offers a member who didn't ask for the task no change", async () => {
    await act(async () => {
      render(
        <dl>
          <TestersRow api={api() as never} me="per_member" names={{}} />
        </dl>,
      );
    });
    expect(screen.queryByRole("button", { name: "Name a tester" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });
});
