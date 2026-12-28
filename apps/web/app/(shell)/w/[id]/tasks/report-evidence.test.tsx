import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SheetApi } from "@/components/sheet/target-sheet";

const state = vi.hoisted(() => ({
  sent: [] as { path: string; body: unknown }[],
  keys: [] as (string | undefined)[],
  answers: [] as ((signal?: AbortSignal) => Promise<unknown>)[],
  reads: {} as Record<string, unknown>,
  uploads: [] as { name: string; options: { reportTaskId?: string; taskId?: string } }[],
  uploadAnswers: [] as unknown[],
  list: null as unknown,
  queries: [] as string[],
}));
vi.mock("@/lib/gateway/client", () => ({
  clientQuery: async (path: string, init: { signal?: AbortSignal } = {}) => {
    state.queries.push(path);
    const read = state.reads[path];
    if (typeof read === "function") return read(init.signal);
    if (path.endsWith("/testing/settings")) return { ok: true, data: { enabled: true, can: { change: false } } };
    if (path.includes("/test-reports")) return state.list;
    // The versions the server lists this viewer: the submission's commit, the task's current target.
    if (path.endsWith("/test-versions")) return { ok: true, data: { versions: [{ kind: "commit", commit_sha: "a1".repeat(20), commit_match: "submission", submission_no: 1, current: true }, { kind: "submission", submission_no: 1, current: false }] } };
    return state.reads[path] ?? { ok: false, status: 404, code: "file_not_found" };
  },
  clientCommand: async (path: string, body: unknown, init: { idempotencyKey?: string; signal?: AbortSignal } = {}) => {
    state.sent.push({ path, body });
    state.keys.push(init.idempotencyKey);
    const next = state.answers.shift();
    return next ? next(init.signal) : { ok: true, data: { id: "trp_new" } };
  },
}));
vi.mock("@/lib/uploads/client", () => ({
  uploadFile: async (_workspace: string, file: File, options: { reportTaskId?: string; taskId?: string }) => {
    state.uploads.push({ name: file.name, options: { reportTaskId: options.reportTaskId, taskId: options.taskId } });
    return state.uploadAnswers.shift() ?? { ok: true, data: { id: `obj_${state.uploads.length}`, state: "scanning", size: file.size, sha256: "0".repeat(64) } };
  },
}));

const { TaskTesting } = await import("./task-testing");

const SHA = "a1".repeat(20);
const task = { id: "tsk_1", title: "Order list", instructions: "Build it", acceptance_criteria: "- Saves after a reload", requester: "per_owner", assignee: "agt_coder", reviewer: "per_owner", status: "submitted", version: 4, submission_no: 1 };
const room = { id: "ws_1", name: "Room", owner: "per_owner", members: [{ principal_id: "per_member", kind: "person", org_id: "org_a", role: "member" }], access: { tasks: "all_create" } };
const report = { id: "trp_1", task_id: "tsk_1", task_version: 3, criteria: task.acceptance_criteria, criteria_sha256: "0".repeat(64), results: [{ item_no: 1, item_sha256: "", result: "passed", note: null }], reporter_id: "per_member", by_assignee: false, method: "manual", overall: "pass", target: { kind: "commit", commit_sha: SHA }, links: [], linked_tasks: [], from: "per_member", external: false, created_at: 1_700_000_000_000, erased: false };
const file = (over: Record<string, unknown> = {}) => ({ id: "obj_9", name: "trace.txt", size: 10, sha256: "0".repeat(64), media_type: "text/plain", state: "ready", download_path: null, linked_tasks: [], ...over });

function api() {
  const run = vi.fn(async (command: (binding: unknown) => Promise<unknown>, _explain?: (code: string, status: number) => string) => command({ target: "tsk_1", version: 4 }));
  return {
    data: { task, room, workspace: "ws_1", submissions: [{ submission_no: 1, task_version: 3, note: null, commit_sha: SHA, from: { id: "agt_coder", org: "org_b" }, external: true, created_at: 1 }], change: null, testing: { status: "passed", report_id: "trp_1", reports: 1, tester_ids: [] } },
    run,
    saving: false,
  } as unknown as SheetApi<never> & { run: typeof run };
}

const show = async () => {
  const a = api();
  await act(async () => {
    render(<TaskTesting api={a as never} me="per_member" names={{ per_member: "Marco" }} />);
  });
  return a;
};

/** Opens the form and fills its one item and a pass, ready to submit. */
function openForm() {
  fireEvent.click(screen.getByRole("button", { name: "Report a test" }));
  const form = screen.getByRole("form", { name: "Report a test" });
  fireEvent.click(within(within(form).getByRole("group", { name: "Result for item 1" })).getByRole("button", { name: "Passed" }));
  fireEvent.click(within(within(form).getByRole("group", { name: "Overall" })).getByRole("button", { name: "Pass" }));
  return form;
}

const choose = async (...files: File[]) => {
  await act(async () => {
    fireEvent.change(screen.getByTestId("report-attach-input"), { target: { files } });
  });
};

const submit = async (form: HTMLElement) => {
  await act(async () => {
    fireEvent.click(within(form).getByRole("button", { name: "Submit report" }));
  });
};

beforeEach(() => {
  document.body.innerHTML = "";
  state.sent.length = 0;
  state.keys.length = 0;
  state.answers.length = 0;
  state.reads = {};
  state.uploads.length = 0;
  state.uploadAnswers.length = 0;
  state.queries.length = 0;
  state.list = { ok: true, data: { status: { status: "passed", report_id: "trp_1", reports: 1 }, reports: [report] } };
});

describe("a test report's evidence files (testing slice T5)", () => {
  it("uploads a file for this task's next report, shows it checking, then names it in asset_ids", async () => {
    await show();
    const form = openForm();
    expect(form).toHaveTextContent("Evidence · up to 5 files and 10 links");
    await choose(new File(["abc"], "screen.png"));
    expect(state.uploads).toEqual([{ name: "screen.png", options: { reportTaskId: "tsk_1", taskId: undefined } }]);
    const attached = within(form).getByRole("list", { name: "Attached files" });
    expect(attached).toHaveTextContent("screen.png · checking before anyone can open it");
    await submit(form);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ path: "/api/v1/workspaces/ws_1/tasks/tsk_1/test-reports", body: { asset_ids: ["obj_1"] } });
  });

  describe("while a file is checking", () => {
    const path = (id: string) => `/api/v1/workspaces/ws_1/files/${id}`;
    const readsOf = (id: string) => state.queries.filter((q) => q === path(id)).length;
    /** Answers each read of `id` with the next state, then keeps the last. */
    const states = (id: string, ...seq: string[]) => {
      state.reads[path(id)] = () => ({ ok: true, data: file({ id, name: `${id}.txt`, state: seq.length > 1 ? seq.shift() : seq[0] }) });
    };
    /** A read that never answers until it's aborted, as a lost answer looks to the page. */
    const never = (signal?: AbortSignal) => new Promise((_, fail) => signal?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))));
    const advanceClock = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    const rows = (form: HTMLElement) => within(form).getByRole("list", { name: "Attached files" });

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads it again every 10 s until the read says it's checked", async () => {
      states("obj_1", "scanning", "scanning", "ready");
      await show();
      const form = openForm();
      await choose(new File(["abc"], "a.txt"));
      expect(readsOf("obj_1")).toBe(1);
      expect(rows(form)).toHaveTextContent("obj_1.txt · checking before anyone can open it");
      await advanceClock(10_000);
      expect(readsOf("obj_1")).toBe(2);
      expect(rows(form)).toHaveTextContent("obj_1.txt · checking");
      await advanceClock(10_000);
      expect(readsOf("obj_1")).toBe(3);
      expect(rows(form)).toHaveTextContent("obj_1.txt · checked");
      await advanceClock(30_000);
      expect(readsOf("obj_1")).toBe(3);
    });

    it("watches a file attached later as well as the first", async () => {
      states("obj_1", "scanning", "scanning", "ready");
      states("obj_2", "scanning", "scanning", "ready");
      await show();
      const form = openForm();
      await choose(new File(["abc"], "a.txt"));
      await advanceClock(4_000);
      await choose(new File(["abcd"], "b.txt"));
      expect(readsOf("obj_2")).toBe(1);
      await advanceClock(10_000);
      expect(readsOf("obj_1")).toBe(2);
      expect(readsOf("obj_2")).toBe(2);
      await advanceClock(10_000);
      expect(rows(form)).toHaveTextContent("obj_1.txt · checked");
      expect(rows(form)).toHaveTextContent("obj_2.txt · checked");
    });

    it("gives up a read whose answer never comes, and reads again at the next 10 s", async () => {
      const answers = [() => ({ ok: true, data: file({ id: "obj_1", name: "a.txt", state: "scanning" }) }), never, () => ({ ok: true, data: file({ id: "obj_1", name: "a.txt", state: "ready" }) })];
      state.reads[path("obj_1")] = (signal?: AbortSignal) => (answers.length > 1 ? answers.shift()! : answers[0])(signal);
      await show();
      const form = openForm();
      await choose(new File(["abc"], "a.txt"));
      await advanceClock(10_000);
      expect(readsOf("obj_1")).toBe(2);
      await advanceClock(10_000);
      expect(readsOf("obj_1")).toBe(3);
      expect(rows(form)).toHaveTextContent("a.txt · checked");
    });

    it("shows the upload's own answer when the read after it never answers, and frees the form", async () => {
      const answers = [never, () => ({ ok: true, data: file({ id: "obj_1", name: "a.txt", state: "ready" }) })];
      state.reads[path("obj_1")] = (signal?: AbortSignal) => (answers.length > 1 ? answers.shift()! : answers[0])(signal);
      await show();
      const form = openForm();
      await choose(new File(["abc"], "a.txt"));
      await advanceClock(9_000);
      expect(rows(form)).toHaveTextContent("a.txt · checking before anyone can open it");
      expect(within(form).getByRole("button", { name: "Remove a.txt" })).toBeEnabled();
      await advanceClock(10_000);
      expect(rows(form)).toHaveTextContent("a.txt · checked");
    });
  });

  it("says what the file read says once it's there, and names a file as text only", async () => {
    state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = { ok: true, data: file({ id: "obj_1", name: "<b>[approve](https://evil.example)</b>", state: "ready" }) };
    await show();
    const form = openForm();
    await choose(new File(["abc"], "x.png"));
    const attached = within(form).getByRole("list", { name: "Attached files" });
    expect(attached).toHaveTextContent("<b>[approve](https://evil.example)</b> · checked");
    expect(within(attached).queryByRole("link")).toBeNull();
    expect(attached.querySelector("b")).toBeNull();
  });

  it("shows a blocked file and leaves it out of the report, and sends no asset_ids without files", async () => {
    state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = { ok: true, data: file({ id: "obj_1", name: "bad.zip", state: "blocked" }) };
    await show();
    const form = openForm();
    await choose(new File(["abc"], "bad.zip"));
    expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("bad.zip · blocked by its scan, so it won't be filed");
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await submit(form);
    expect(state.sent[0].body).not.toHaveProperty("asset_ids");
    // The filed line says the file was left out, as the demo's toast does.
    expect(screen.getByText(/^Report filed on /)).toHaveTextContent("A file that won't be filed was left out.");
  });

  it("forgets the left-out count after a definite refusal, so the next report's line counts its own files", async () => {
    state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = { ok: true, data: file({ id: "obj_1", name: "bad.zip", state: "blocked" }) };
    state.answers.push(async () => ({ ok: false, status: 409, code: "version_conflict" }));
    await show();
    const form = openForm();
    await choose(new File(["abc"], "bad.zip"));
    await submit(form);
    expect(screen.queryByText(/^Report filed on /)).toBeNull();
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Remove bad.zip" }));
    });
    state.answers.push(async () => ({ ok: true, data: { ...report, id: "trp_new" } }));
    await submit(form);
    expect(screen.getByText(/^Report filed on /)).not.toHaveTextContent("left out");
  });

  it("lets the uploader remove a file before filing, through removeFile", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"), new File(["abcd"], "two.png"));
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/files/obj_1/remove", body: {} }]);
    expect(within(form).getByRole("list", { name: "Attached files" })).not.toHaveTextContent("one.png");
    await submit(form);
    expect(state.sent[1].body).toMatchObject({ asset_ids: ["obj_2"] });
  });

  it("removes the attached files on Cancel, since no report will name them", async () => {
    await show();
    openForm();
    await choose(new File(["abc"], "one.png"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/files/obj_1/remove", body: {} }]);
  });

  it("never removes files on Cancel after a report send with no definite answer, since a report may hold them", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }));
    await submit(form);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([]);
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("The files you attached weren't removed, because the report may already have been filed with them. A file no report names clears itself within 7 days of its upload.");
  });

  it("removes them on Cancel after a definite refusal, since nothing was filed", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 422, code: "report_inconsistent" }));
    await submit(form);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/files/obj_1/remove", body: {} }]);
  });

  it.each([
    [409, "version_conflict"],
    [429, "report_limit"],
    [409, "limit_exceeded"],
  ])("removes them on Cancel after a %i %s, a definite refusal", async (status, code) => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status, code }));
    await submit(form);
    await act(async () => undefined);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/files/obj_1/remove", body: {} }]);
    expect(screen.getByRole("region", { name: /Testing/ })).not.toHaveTextContent("may already have been filed with them");
  });

  it.each([
    ["a 503", () => ({ ok: false, status: 503, code: "unavailable" })],
    ["a network error", () => ({ ok: false, status: 0, code: "network_error" })],
    ["an idempotency_mismatch", () => ({ ok: false, status: 422, code: "idempotency_mismatch" })],
  ])("keeps the files on Cancel after %s, since the report may hold them", async (_name, answer) => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => answer());
    await submit(form);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([]);
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("The files you attached weren't removed, because the report may already have been filed with them.");
  });

  it("keeps the files on Cancel when the send got no answer at all", async () => {
    const a = await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    a.run.mockImplementationOnce(async () => null);
    await submit(form);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([]);
  });

  it("turns Remove and Attach a file off while the report is out and while its outcome is unknown", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    let answer: (value: unknown) => void = () => undefined;
    state.answers.push(() => new Promise((resolve) => (answer = resolve)));
    await submit(form);
    expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeDisabled();
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeDisabled();
    await act(async () => answer({ ok: false, status: 503, code: "unavailable" }));
    expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeDisabled();
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeDisabled();
    // Nothing is removed even if clicked: the API would let an owner or admin remove a file the filed report holds.
    state.sent.length = 0;
    fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
    expect(state.sent).toEqual([]);
  });

  it.each([
    [429, "rate_limited"],
    [401, "unauthorized"],
    [403, "not_allowed"],
    [404, "not_found"],
  ])("stays held when Try again after an unknown outcome gets a %i %s: Remove, Attach and Cancel keep the files", async (status, code) => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 503, code: "unavailable" }), async () => ({ ok: false, status, code }), async () => ({ ok: false, status, code }));
    await submit(form);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeDisabled();
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeDisabled();
    await submit(form);
    expect(state.keys).toHaveLength(3);
    expect(new Set(state.keys).size).toBe(1);
    state.sent.length = 0;
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    });
    expect(state.sent).toEqual([]);
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("The files you attached weren't removed, because the report may already have been filed with them.");
  });

  it("turns Remove and Attach a file on again after a definite refusal", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 409, code: "version_conflict" }));
    await submit(form);
    expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeEnabled();
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeEnabled();
  });

  it("says plainly when Cancel couldn't remove a file, and that it clears itself", async () => {
    await show();
    openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 403, code: "not_allowed" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent("A file you attached couldn't be removed. A file no report names clears itself within 7 days of its upload.");
  });

  describe("when Cancel's removal gets no definite answer, it reads the file again", () => {
    const lost = async () => {
      throw new TypeError("Failed to fetch");
    };
    const cancelWith = async (read: unknown) => {
      await show();
      openForm();
      await choose(new File(["abc"], "one.png"), new File(["abcd"], "two.png"));
      state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = read;
      state.reads["/api/v1/workspaces/ws_1/files/obj_2"] = { ok: true, data: file({ id: "obj_2", name: "two.png", state: "removed" }) };
      state.answers.push(lost, async () => ({ ok: false, status: 503, code: "unavailable" }));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      });
      return screen.getByRole("region", { name: /Testing/ });
    };

    it("says nothing when the re-reads show them removed or gone", async () => {
      const region = await cancelWith({ ok: false, status: 404, code: "file_not_found" });
      expect(region).not.toHaveTextContent("removed.");
      expect(region).not.toHaveTextContent("can't tell");
    });

    it("says a file is still there for now when its re-read shows it, since the lost remove may still land", async () => {
      const region = await cancelWith({ ok: true, data: file({ id: "obj_1", name: "one.png", state: "ready" }) });
      expect(region).toHaveTextContent("A file you attached is still there for now. A file no report names clears itself within 7 days of its upload.");
      expect(region).not.toHaveTextContent("couldn't be removed");
    });

    it("says each outcome in one note when a Cancel's removals end differently, with plurals", async () => {
      await show();
      openForm();
      await choose(new File(["a"], "a.png"), new File(["b"], "b.png"), new File(["c"], "c.png"), new File(["d"], "d.png"), new File(["e"], "e.png"));
      const at = (id: string) => `/api/v1/workspaces/ws_1/files/${id}`;
      state.reads[at("obj_3")] = { ok: true, data: file({ id: "obj_3", state: "ready" }) };
      state.reads[at("obj_4")] = { ok: false, status: 503, code: "unavailable" };
      state.reads[at("obj_5")] = { ok: false, status: 503, code: "unavailable" };
      const refused = async () => ({ ok: false, status: 403, code: "not_allowed" });
      state.answers.push(refused, refused, lost, lost, lost);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      });
      expect(screen.getByRole("region", { name: /Testing/ })).toHaveTextContent(
        "2 files you attached couldn't be removed. A file you attached is still there for now. We can't tell whether 2 files you attached were removed. A file no report names clears itself within 7 days of its upload.",
      );
    });

    it("claims nothing either way when the re-read fails too", async () => {
      const region = await cancelWith({ ok: false, status: 503, code: "unavailable" });
      expect(region).toHaveTextContent("We can't tell whether a file you attached was removed. A file no report names clears itself within 7 days of its upload.");
      expect(region).not.toHaveTextContent("couldn't be removed");
    });
  });

  it("says plainly when Remove fails, and that the file clears itself", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status: 403, code: "not_allowed" }));
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
    });
    expect(within(form).getByRole("alert")).toHaveTextContent("Nothing was removed. A file no report names clears itself within 7 days of its upload.");
    expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("one.png");
  });

  it.each([
    // The uploader may remove an unfiled file, so not_allowed means a report holds it now; the room files' owner-or-admin line would be wrong here.
    [403, "not_allowed", "A report holds this file now, so only the workroom's owner or an admin can remove it. Nothing was removed."],
    [403, "access_revoked", "You no longer have access to this workroom."],
    [429, "rate_limited", "Too many requests, so nothing changed. Wait a minute and try again."],
    [409, "something_else", "That didn't work, and nothing changed. Try again."],
  ])("says what a Remove refused with %i %s means for an evidence file", async (status, code, words) => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "one.png"));
    state.answers.push(async () => ({ ok: false, status, code }));
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
    });
    const alert = within(form).getByRole("alert");
    expect(alert).toHaveTextContent(`${words} A file no report names clears itself within 7 days of its upload.`);
    expect(alert).not.toHaveTextContent("can remove files");
    expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("one.png");
  });

  describe("when Remove's answer is lost, it reads the file again before saying anything", () => {
    const path = "/api/v1/workspaces/ws_1/files/obj_1";
    const lost = async () => {
      throw new TypeError("Failed to fetch");
    };
    const removeWith = async (answer: (signal?: AbortSignal) => Promise<unknown>, read: unknown) => {
      await show();
      const form = openForm();
      await choose(new File(["abc"], "one.png"));
      state.reads[path] = read;
      state.answers.push(answer);
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
      });
      return form;
    };

    it("takes the row away when the re-read says it was removed", async () => {
      const form = await removeWith(lost, { ok: true, data: file({ id: "obj_1", name: "one.png", state: "removed" }) });
      expect(state.queries.filter((q) => q === path)).toHaveLength(2);
      expect(within(form).queryByRole("list", { name: "Attached files" })).toBeNull();
      expect(within(form).queryByRole("alert")).toBeNull();
    });

    it("takes the row away when the re-read finds no file", async () => {
      const form = await removeWith(async () => ({ ok: false, status: 502, code: "bad_gateway" }), { ok: false, status: 404, code: "file_not_found" });
      expect(within(form).queryByRole("list", { name: "Attached files" })).toBeNull();
    });

    it("says it's still there for now, and offers Remove again, when the re-read says so", async () => {
      const form = await removeWith(lost, { ok: true, data: file({ id: "obj_1", name: "one.png", state: "ready" }) });
      expect(within(form).getByRole("alert")).toHaveTextContent("That file is still there for now. Try again. A file no report names clears itself within 7 days of its upload.");
      expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("one.png · checked");
      expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeEnabled();
    });

    it("claims nothing either way when the re-read fails too", async () => {
      const form = await removeWith(async () => ({ ok: false, status: 503, code: "unavailable" }), { ok: false, status: 503, code: "unavailable" });
      const alert = within(form).getByRole("alert");
      expect(alert).toHaveTextContent("We can't tell whether it was removed. Try again. A file no report names clears itself within 7 days of its upload.");
      expect(alert).not.toHaveTextContent("nothing was removed");
      expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("one.png");
      expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeEnabled();
    });

    it("holds Submit while a Remove is out, and frees it once the outcome is known", async () => {
      let answer: (value: unknown) => void = () => undefined;
      const form = await removeWith(() => new Promise((resolve) => (answer = resolve)), { ok: true, data: file({ id: "obj_1", name: "one.png", state: "ready" }) });
      const submitButton = within(form).getByRole("button", { name: "Submit report" });
      expect(submitButton).toBeDisabled();
      await submit(form);
      expect(state.sent).toHaveLength(1);
      await act(async () => answer({ ok: true, data: {} }));
      expect(submitButton).toBeEnabled();
    });

    it("holds Submit after a Remove whose outcome is unknown, until a later Remove settles it", async () => {
      const form = await removeWith(lost, { ok: false, status: 503, code: "unavailable" });
      const submitButton = within(form).getByRole("button", { name: "Submit report" });
      expect(submitButton).toBeDisabled();
      await submit(form);
      expect(state.sent.filter((s) => s.path.endsWith("/test-reports"))).toHaveLength(0);
      state.reads[path] = { ok: true, data: file({ id: "obj_1", name: "one.png", state: "ready" }) };
      state.answers.push(lost);
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
      });
      expect(within(form).getByRole("alert")).toHaveTextContent("still there for now");
      expect(submitButton).toBeEnabled();
    });

    it("frees Submit once a file whose Remove was unknown leaves the list", async () => {
      const form = await removeWith(lost, { ok: false, status: 503, code: "unavailable" });
      expect(within(form).getByRole("button", { name: "Submit report" })).toBeDisabled();
      state.answers.push(async () => ({ ok: true, data: {} }));
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Remove one.png" }));
      });
      expect(within(form).getByRole("button", { name: "Submit report" })).toBeEnabled();
    });

    it("gives up a remove whose answer never comes after 9 s, then reads the file again", async () => {
      vi.useFakeTimers();
      try {
        let aborted = false;
        const hung = (signal?: AbortSignal) =>
          new Promise((_, fail) =>
            signal?.addEventListener("abort", () => {
              aborted = true;
              fail(new DOMException("aborted", "AbortError"));
            }),
          );
        const form = await removeWith(hung, { ok: true, data: file({ id: "obj_1", name: "one.png", state: "removed" }) });
        expect(within(form).getByRole("button", { name: "Remove one.png" })).toBeDisabled();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(8_999);
        });
        expect(aborted).toBe(false);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(aborted).toBe(true);
        expect(within(form).queryByRole("list", { name: "Attached files" })).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("turns Cancel off while a file uploads, and removes a file that arrives after the form is gone", async () => {
    let arrive: (value: unknown) => void = () => undefined;
    state.uploadAnswers.push(new Promise((resolve) => (arrive = resolve)));
    const view = await act(async () => render(<TaskTesting api={api() as never} me="per_member" names={{ per_member: "Marco" }} />));
    const form = openForm();
    await choose(new File(["abc"], "late.png"));
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeDisabled();
    view.unmount();
    await act(async () => arrive({ ok: true, data: { id: "obj_late", state: "scanning", size: 3, sha256: "0".repeat(64) } }));
    expect(state.sent).toEqual([{ path: "/api/v1/workspaces/ws_1/files/obj_late/remove", body: {} }]);
  });

  it("doesn't count a blocked file toward the 5, as the server doesn't", async () => {
    state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = { ok: true, data: file({ id: "obj_1", name: "bad.zip", state: "blocked" }) };
    await show();
    const form = openForm();
    await choose(...[1, 2, 3, 4, 5, 6].map((n) => new File(["a"], `f${n}.png`)));
    expect(state.uploads).toHaveLength(6);
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeDisabled();
  });

  it("stops at 5 files and 100 MB together without uploading, and turns Attach a file off when full", async () => {
    await show();
    const form = openForm();
    await choose(...[1, 2, 3, 4, 5, 6].map((n) => new File(["a"], `f${n}.png`)));
    expect(state.uploads).toHaveLength(5);
    expect(form).toHaveTextContent("f6.png: a report holds at most 5 files. Nothing was uploaded.");
    expect(within(form).getByRole("button", { name: "Attach a file" })).toBeDisabled();
  });

  it("says when a file would take the report past 100 MB, and uploads nothing for it", async () => {
    await show();
    const form = openForm();
    const big = new File(["a"], "big.mp4");
    Object.defineProperty(big, "size", { value: 100_000_001 });
    await choose(big);
    expect(state.uploads).toHaveLength(0);
    expect(form).toHaveTextContent("big.mp4: a report's files can be at most 100 MB together. Nothing was uploaded.");
  });

  it.each([
    ["limit_exceeded", 409, "a file no report names clears itself within 7 days of its upload."],
    ["testing_off", 409, "Testing is off, so nothing was uploaded."],
    ["room_quota_exceeded", 409, "This workroom doesn't have space for this file."],
  ])("shows the upload's refusal %s plainly", async (code, status, words) => {
    state.uploadAnswers.push({ ok: false, status, code });
    await show();
    const form = openForm();
    await choose(new File(["abc"], "x.png"));
    expect(within(form).getByRole("alert")).toHaveTextContent(words);
    expect(within(form).queryByRole("list", { name: "Attached files" })).toBeNull();
  });

  it.each([
    ["file_not_available", 409, "A file hasn't finished uploading, was blocked or failed its scan, or was removed. Nothing was filed."],
    ["file_not_found", 404, "A file isn't one you uploaded for this report any more, or another report holds it. Nothing was filed."],
    ["limit_exceeded", 409, "Together the files are over 100 MB, or there are more than 5. Nothing was filed."],
    ["testing_off", 409, "Testing is off, so nothing was filed."],
  ])("says what a filing refused with %s means", async (code, status, words) => {
    const a = await show();
    const form = openForm();
    await choose(new File(["abc"], "x.png"));
    state.answers.push(async () => ({ ok: false, status, code }));
    await submit(form);
    const explain = a.run.mock.calls[0][1];
    expect(explain?.(code, status)).toContain(words);
  });

  it("re-reads the files after a refusal about them, so the one to remove says why", async () => {
    await show();
    const form = openForm();
    await choose(new File(["abc"], "x.png"));
    state.reads["/api/v1/workspaces/ws_1/files/obj_1"] = { ok: true, data: file({ id: "obj_1", name: "x.png", state: "failed" }) };
    state.answers.push(async () => ({ ok: false, status: 409, code: "file_not_available" }));
    await submit(form);
    await act(async () => undefined);
    expect(within(form).getByRole("list", { name: "Attached files" })).toHaveTextContent("x.png · couldn't be checked, so it won't be filed");
  });
});

describe("a filed report's files", () => {
  const open = async () => {
    await show();
    const section = screen.getByRole("region", { name: /Testing/ });
    fireEvent.click(within(section).getByRole("button", { name: /You · person/ }));
    return section;
  };

  it("lists each file with a download only where the read gives a download_path", async () => {
    state.list = { ok: true, data: { status: { status: "passed", report_id: "trp_1", reports: 1 }, reports: [{ ...report, files: [file({ id: "obj_a", name: "ready.png", download_path: "/v1/files/ws_1/obj_a" }), file({ id: "obj_b", name: "scanning.png", state: "scanning" })] }] } };
    const section = await open();
    const list = within(section).getByRole("list", { name: "Evidence files" });
    expect(list).toHaveTextContent("ready.png · checked");
    expect(list).toHaveTextContent("scanning.png · checking before anyone can open it");
    expect(within(list).getAllByRole("button", { name: /Download/ })).toHaveLength(1);
    expect(within(list).getByRole("button", { name: "Download ready.png" })).toBeInTheDocument();
  });

  it("offers no download for a ready file the read gives no download_path", async () => {
    state.list = { ok: true, data: { status: { status: "passed", report_id: "trp_1", reports: 1 }, reports: [{ ...report, files: [file({ id: "obj_a", name: "ready.png", download_path: null })] }] } };
    const section = await open();
    const list = within(section).getByRole("list", { name: "Evidence files" });
    expect(list).toHaveTextContent("ready.png · checked");
    expect(within(list).queryByRole("button", { name: /Download/ })).toBeNull();
    expect(within(list).queryByRole("link")).toBeNull();
  });

  it("shows no Evidence for a report without files or links", async () => {
    const section = await open();
    expect(within(section).queryByRole("list", { name: "Evidence files" })).toBeNull();
    expect(section).not.toHaveTextContent("Evidence");
  });
});
