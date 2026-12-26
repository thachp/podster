import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import type { Cycle, CyclesOn } from "./cycles-model";
import type { Room, Task } from "./task-model";
import { TasksScreen, type TasksRead } from "./tasks-screen";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const task = (id: string, cycle_id: string | null, over: Partial<Task> = {}): Task => ({ id, title: `Title ${id}`, instructions: "I", acceptance_criteria: null, requester: "per_me", assignee: null, reviewer: "per_me", status: "open", version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, cycle_id, can_set_cycle: true, ...over });
const room = (role = "member"): Room => ({ id: "ws_1", name: "Billing", owner: "per_o", cycles_enabled: true, members: [{ principal_id: "per_me", kind: "person", org_id: "org_a", role }] });
const cycle = (id: string, start: string, end: string, over: Partial<Cycle> = {}): Cycle => ({ id, name: `Cycle ${id}`, goal: "", start_date: start, end_date: end, state: "upcoming", ended_at: null, unsettled: false, version: 2, counts: { tasks: 0, completed: 0, unfinished: 0 }, ...over });
const past = cycle("c1", "2026-11-16", "2026-11-20", { state: "past" });
const running = cycle("c2", "2026-11-23", "2026-12-04", { state: "current", goal: "Ship <b>billing</b>", counts: { tasks: 3, completed: 1, unfinished: 2 } });
const next = cycle("c3", "2026-12-07", "2026-12-11");
const cyclesRead = (over: Partial<CyclesOn> = {}): CyclesOn => ({ enabled: true, today: "2026-11-30", timezone: "UTC", complete: true, can: { manage: true, switch: true }, cycles: [past, running, next], ...over });
const tasks = [task("a", "c2"), task("b", "c2", { status: "completed" }), task("c", null), task("d", "c1")];
const read = (over: Partial<TasksRead> = {}): TasksRead => ({ room: room(), tasks, cursor: null, me: "per_me", names: {}, cycles: cyclesRead(), ...over });
const show = (over: Partial<TasksRead> = {}) => render(<main id="main-content" tabIndex={-1}><TasksScreen {...read(over)} /></main>);
const titles = () => screen.queryAllByRole("link", { name: /^Title / }).map((link) => link.textContent);
const cycleFilter = () => screen.getByRole("combobox", { name: "Cycle" });

let sent: { url: string; method: string; body: unknown }[] = [];
const urls: string[] = [];
let reply: (url: string, init?: RequestInit) => Response | undefined = () => undefined;

beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  sent = [];
  urls.length = 0;
  reply = () => undefined;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    urls.push(url);
    if (init?.method && init.method !== "GET") sent.push({ url, method: init.method, body: JSON.parse(String(init.body ?? "null")) });
    const answer = reply(url, init);
    if (answer) return answer;
    if (url.includes("/tasks?")) return new Response(JSON.stringify({ tasks: [], next_cursor: null }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  });
});

describe("while the room's cycles are off", () => {
  it("shows no cycle UI anywhere: no filter, no strip, no grouping and no Cycle on New task", async () => {
    const user = userEvent.setup();
    show({ cycles: { enabled: false }, room: { ...room(), cycles_enabled: false } });
    expect(screen.queryByRole("combobox", { name: "Cycle" })).toBeNull();
    expect(screen.queryByText(/cycle/i)).toBeNull();
    expect(titles()).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "New task" }));
    expect(screen.queryByLabelText("Cycle")).toBeNull();
  });
});

describe("the Cycle filter", () => {
  it("defaults to Current and narrows the List to the running cycle's tasks", () => {
    show();
    expect(cycleFilter()).toHaveValue("current");
    expect(within(cycleFilter()).getAllByRole("option").map((option) => option.textContent)).toEqual(["Current · Cycle c2", "Cycle c1 (ended)", "Cycle c3", "No cycle", "All"]);
    expect(titles().sort()).toEqual(["Title a", "Title b"]);
  });

  it("lives in the URL, and No cycle and a past cycle narrow the same way", async () => {
    const user = userEvent.setup();
    show();
    await user.selectOptions(cycleFilter(), "No cycle");
    expect(currentUrl()).toBe("/w/ws_1/tasks?cycle=none");
    expect(titles()).toEqual(["Title c"]);
    expect(screen.getByText("Tasks that aren't in a cycle.")).toBeInTheDocument();
    await user.selectOptions(cycleFilter(), "Cycle c1 (ended)");
    expect(titles()).toEqual(["Title d"]);
    await user.selectOptions(cycleFilter(), "Current · Cycle c2");
    expect(currentUrl()).toBe("/w/ws_1/tasks");
  });

  it("groups the List by cycle under All, with No cycle last", () => {
    setUrl("/w/ws_1/tasks?cycle=all");
    show();
    expect(screen.getAllByRole("rowheader").filter((cell) => cell.getAttribute("scope") === "rowgroup").map((cell) => cell.textContent)).toEqual(["Cycle c1 (ended) · Mon 16 – Fri 20 Nov", "Cycle c2 · Mon 23 Nov – Fri 4 Dec", "No cycle"]);
    expect(screen.getByText("Every task in every cycle. Grouped by cycle.")).toBeInTheDocument();
  });

  it("narrows the Board too", () => {
    setUrl("/w/ws_1/tasks?view=board&cycle=none");
    show();
    expect(titles()).toEqual(["Title c"]);
  });

  it("asks the server for the cycle's tasks in a room past one page", async () => {
    show({ cursor: "a" });
    // The page reads the cycle's first page from the server, narrowed the same way.
    await waitFor(() => expect(urls).toContain("/api/v1/workspaces/ws_1/tasks?cursor=&order=newest&archived=exclude&cycle=c2"));
  });

  it("holds nothing under Current while no cycle is running, and says when the next one starts", () => {
    show({ cycles: cyclesRead({ cycles: [past, next] }) });
    expect(titles()).toEqual([]);
    expect(screen.getByText("No cycle is running")).toBeInTheDocument();
    expect(screen.getByText("Cycle c3 starts Mon 7 Dec.")).toBeInTheDocument();
    expect(screen.getByText(/No cycle is running, so Current holds no tasks/)).toBeInTheDocument();
  });
});

describe("the cycle strip", () => {
  it("shows the name, dates, goal as plain text, working days left and done of total", () => {
    show();
    const strip = screen.getByRole("region", { name: "Cycle Cycle c2" });
    expect(within(strip).getByText("Cycle c2")).toBeInTheDocument();
    expect(within(strip).getByText("· Mon 23 Nov – Fri 4 Dec")).toBeInTheDocument();
    // A goal is someone's words: markup in it stays text.
    expect(within(strip).getByText("Ship <b>billing</b>")).toBeInTheDocument();
    expect(strip.querySelector("b")).toBeNull();
    expect(within(strip).getByText("5 working days left")).toBeInTheDocument();
    expect(within(strip).getByRole("progressbar")).toHaveAttribute("aria-valuetext", "1 of 3 done");
    expect(within(strip).getAllByRole("button").map((button) => button.textContent)).toEqual(["Edit", "End cycle", "New cycle"]);
  });

  it("says the counts are partial for someone who sees only some tasks", () => {
    show({ cycles: cyclesRead({ complete: false }) });
    expect(screen.getByRole("progressbar", { name: "Done in Cycle c2" })).toHaveAttribute("aria-valuetext", "1 of 3 done of the tasks you can see");
  });

  it("offers no Edit, End cycle or New cycle to someone the server says can't manage cycles", () => {
    show({ cycles: cyclesRead({ can: { manage: false, switch: false } }) });
    expect(within(screen.getByRole("region", { name: "Cycle Cycle c2" })).queryAllByRole("button")).toEqual([]);
    expect(screen.getByText("You can't change cycles here.")).toBeInTheDocument();
  });

  it("End cycle offers three choices and moves nothing until one is chosen", async () => {
    const user = userEvent.setup();
    reply = (url) => (url.endsWith("/cycles/c2/end") ? new Response(JSON.stringify({ cycle: { ...running, state: "past" }, moved: 2 }), { status: 200 }) : undefined);
    show();
    await user.click(screen.getByRole("button", { name: "End cycle" }));
    const offer = screen.getByRole("group", { name: "End Cycle c2 today?" });
    expect(within(offer).getAllByRole("button").map((button) => button.textContent)).toEqual(["Move 2 to Cycle c3", "Move 2 to No cycle", "End it, leave them here", "Cancel"]);
    expect(within(offer).getByText(/Nothing moves unless you choose/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.click(within(offer).getByRole("button", { name: "Move 2 to Cycle c3" }));
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/cycles/c2/end", method: "POST", body: { version: 2, unfinished: "move", to_cycle_id: "c3" } }]);
    await waitFor(() => expect(screen.getByText("Cycle c2 ended. Moved 2 tasks to Cycle c3.")).toBeInTheDocument());
  });

  it("Cancel closes the offer and sends nothing", async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "End cycle" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: /End Cycle c2/ })).toBeNull();
    expect(screen.getByRole("button", { name: "End cycle" })).toHaveFocus();
    expect(sent).toEqual([]);
  });

  it("shows a past cycle's unsettled offer by itself, with Leave them here", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/tasks?cycle=c1");
    show({ cycles: cyclesRead({ cycles: [{ ...past, unsettled: true, counts: { tasks: 1, completed: 0, unfinished: 1 } }, running, next] }) });
    const offer = screen.getByRole("group", { name: "Cycle c1 ended with 1 unfinished task" });
    expect(within(offer).getAllByRole("button").map((button) => button.textContent)).toEqual(["Move 1 to Cycle c2", "Move 1 to No cycle", "Leave them here"]);
    await user.click(within(offer).getByRole("button", { name: "Leave them here" }));
    expect(sent[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/cycles/c1/end", body: { version: 2, unfinished: "leave" } });
  });
});

describe("the New and Edit cycle sheet", () => {
  it("refuses an overlap in plain words before sending, and says dates are for planning only", async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "New cycle" }));
    const dialog = screen.getByRole("dialog", { name: "New cycle" });
    expect(within(dialog).getByText("Dates are for planning only. They never start, stop or reassign an agent's work.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Starts")).toHaveValue("2026-12-14");
    await user.type(within(dialog).getByLabelText("Name"), "Busy Saturdays");
    await user.clear(within(dialog).getByLabelText("Starts"));
    await user.type(within(dialog).getByLabelText("Starts"), "2026-12-10");
    await user.click(within(dialog).getByRole("button", { name: "Create cycle" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Cycles can't overlap. Cycle c3 runs Mon 7 – Fri 11 Dec.");
    expect(sent).toEqual([]);
  });

  it("creates the cycle, then shows it", async () => {
    const user = userEvent.setup();
    reply = (url, init) => (url.endsWith("/cycles") && init?.method === "POST" ? new Response(JSON.stringify({ ...next, id: "c4", name: "Busy Saturdays", start_date: "2026-12-14", end_date: "2026-12-18", version: 1 }), { status: 200 }) : undefined);
    show();
    await user.click(screen.getByRole("button", { name: "New cycle" }));
    const dialog = screen.getByRole("dialog", { name: "New cycle" });
    await user.type(within(dialog).getByLabelText("Name"), "Busy Saturdays");
    await user.type(within(dialog).getByLabelText(/Goal/), "Weekend orders");
    await user.click(within(dialog).getByRole("button", { name: "Create cycle" }));
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/cycles", method: "POST", body: { name: "Busy Saturdays", goal: "Weekend orders", start_date: "2026-12-14", end_date: "2026-12-18" } }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Busy Saturdays created. Add tasks from each task's Cycle.")).toBeInTheDocument();
    expect(currentUrl()).toBe("/w/ws_1/tasks?cycle=c4");
  });

  it("names the clash from the server's refusal", async () => {
    const user = userEvent.setup();
    reply = (url) => (url.endsWith("/cycles/c2/update") ? new Response(JSON.stringify({ error: { code: "cycle_overlap", message: "cycle_overlap", details: { cycle_id: "c3", start_date: "2026-12-07", end_date: "2026-12-11" } } }), { status: 409 }) : undefined);
    show();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit cycle" });
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), "Renamed");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    // Only what changed goes, with the cycle's version.
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/cycles/c2/update", method: "POST", body: { version: 2, name: "Renamed" } }]);
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Cycles can't overlap. Cycle c3 runs Mon 7 – Fri 11 Dec."));
  });
});

describe("New task", () => {
  it("offers a Cycle that starts on the cycle shown, and sends it", async () => {
    const user = userEvent.setup();
    reply = (url, init) => (url.endsWith("/tasks") && init?.method === "POST" ? new Response(JSON.stringify(task("e", "c2")), { status: 200 }) : undefined);
    show();
    await user.click(screen.getByRole("button", { name: "New task" }));
    const dialog = screen.getByRole("dialog", { name: "New task" });
    expect(within(dialog).getByLabelText("Cycle")).toHaveValue("c2");
    await user.type(within(dialog).getByLabelText("Title"), "T");
    await user.type(within(dialog).getByLabelText("Instructions"), "I");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(sent[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks", body: { title: "T", cycle_id: "c2" } });
  });

  it("starts on No cycle under All, and sends none", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/tasks?cycle=all");
    show();
    await user.click(screen.getByRole("button", { name: "New task" }));
    expect(within(screen.getByRole("dialog", { name: "New task" })).getByLabelText("Cycle")).toHaveValue("");
  });
});

describe("the task Sheet's Cycle", () => {
  const detail = (over: Partial<Task> = {}) => ({ task: task("a", "c2", over), submissions: [], artifacts: [], messages: [], history: [] });

  it("is a select for whoever may set it, and sends the choice, never optimistically", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/tasks?task=a");
    reply = (url, init) => (url.endsWith("/tasks/a") && !init?.method ? new Response(JSON.stringify(detail()), { status: 200 }) : url.endsWith("/tasks/a/cycle") ? new Response(JSON.stringify({ task_id: "a", cycle_id: "c3" }), { status: 200 }) : undefined);
    show();
    const field = await waitFor(() => {
      const found = document.getElementById("task-cycle");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(field).toHaveAccessibleName("Cycle");
    expect(field).toHaveValue("c2");
    await user.selectOptions(field, "c3");
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/tasks/a/cycle", method: "PUT", body: { cycle_id: "c3" } }]);
    await waitFor(() => expect(screen.getByText("Moved to Cycle c3.")).toBeInTheDocument());
  });

  it("is the cycle's name for someone who can't set it, and absent from a task read without cycle_id", async () => {
    setUrl("/w/ws_1/tasks?task=a");
    reply = (url, init) => (url.endsWith("/tasks/a") && !init?.method ? new Response(JSON.stringify(detail({ can_set_cycle: false })), { status: 200 }) : undefined);
    const { unmount } = show();
    await waitFor(() => expect(screen.getByText("Cycle", { selector: "dt" })).toBeInTheDocument());
    expect(screen.getByText("Cycle", { selector: "dt" }).nextElementSibling).toHaveTextContent("Cycle c2");
    expect(document.getElementById("task-cycle")).toBeNull();
    unmount();
    reply = (url, init) => {
      if (url.endsWith("/tasks/a") && !init?.method) {
        const { cycle_id: _gone, can_set_cycle: _also, ...rest } = task("a", null);
        return new Response(JSON.stringify({ ...detail(), task: rest }), { status: 200 });
      }
      return undefined;
    };
    show();
    await screen.findByText("Status", { selector: "dt" });
    expect(screen.queryByText("Cycle", { selector: "dt" })).toBeNull();
  });
});

describe("review fixes", () => {
  it("words a create refused for cycles in plain words that suggest No cycle", async () => {
    const { createProblem } = await import("./task-model");
    expect(createProblem(409, "cycles_off")).toBe("That didn't save, and nothing changed. Cycles are off in this workroom now, so choose No cycle and create it again.");
    expect(createProblem(404, "cycle_not_found")).toBe("That didn't save, and nothing changed. That cycle isn't in this workroom any more, so choose another, or No cycle.");
    const user = userEvent.setup();
    reply = (url, init) => (url.endsWith("/tasks") && init?.method === "POST" ? new Response(JSON.stringify({ error: { code: "cycles_off", message: "cycles_off" } }), { status: 409 }) : undefined);
    show();
    await user.click(screen.getByRole("button", { name: "New task" }));
    const dialog = screen.getByRole("dialog", { name: "New task" });
    await user.type(within(dialog).getByLabelText("Title"), "T");
    await user.type(within(dialog).getByLabelText("Instructions"), "I");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Cycles are off in this workroom now, so choose No cycle");
  });

  it("offers End cycle on a running cycle with every task done, and it just ends, with no offer", async () => {
    const user = userEvent.setup();
    const allDone = { ...running, counts: { tasks: 2, completed: 2, unfinished: 0 } };
    reply = (url) => (url.endsWith("/cycles/c2/end") ? new Response(JSON.stringify({ cycle: { ...allDone, state: "past" }, moved: 0 }), { status: 200 }) : undefined);
    show({ cycles: cyclesRead({ cycles: [past, allDone, next] }) });
    await user.click(screen.getByRole("button", { name: "End cycle" }));
    expect(screen.queryByRole("group", { name: /End Cycle c2/ })).toBeNull();
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/cycles/c2/end", method: "POST", body: { version: 2, unfinished: "leave" } }]);
    await waitFor(() => expect(screen.getByText("Cycle c2 ended.")).toBeInTheDocument());
  });

  it("while off, never asks for cycles or narrows by one, even with ?cycle= in the URL and more than one page", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/tasks?cycle=c2");
    reply = (url) => (url.includes("/tasks?") ? new Response(JSON.stringify({ tasks: [task("z", null)], next_cursor: "z" }), { status: 200 }) : undefined);
    show({ cycles: { enabled: false }, room: { ...room(), cycles_enabled: false }, cursor: "d" });
    expect(titles()).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(urls.some((url) => url.includes("/tasks?"))).toBe(true));
    expect(urls.filter((url) => url.includes("/cycles") || url.includes("cycle="))).toEqual([]);
  });

  it("loadCycles skips getCycles while off, and reads it while on", async () => {
    const { loadCycles } = await import("./load-tasks");
    const query = vi.fn(async () => ({ ok: true as const, data: cyclesRead() }));
    expect(await loadCycles(query as never, "ws_1", false)).toEqual({ enabled: false });
    expect(await loadCycles(query as never, "ws_1", undefined)).toEqual({ enabled: false });
    expect(query).not.toHaveBeenCalled();
    expect(await loadCycles(query as never, "ws_1", true)).toMatchObject({ enabled: true });
    expect(query).toHaveBeenCalledWith("/api/v1/workspaces/ws_1/cycles");
  });

  it("drops a filter's kept pages and cursor when the Cycle filter changes", async () => {
    const { renderHook, act } = await import("@testing-library/react");
    const { useTaskPages } = await import("./task-pages");
    reply = (url) => (url.includes("/tasks?") ? new Response(JSON.stringify({ tasks: [task(url.includes("cycle=c2") ? "p" : "q", "c2")], next_cursor: url.includes("cycle=c2") ? "p" : "q" }), { status: 200 }) : undefined);
    const firstRead = {};
    const { result, rerender } = renderHook(({ filter }) => useTaskPages("ws_1", filter, "", 0, firstRead), { initialProps: { filter: "&order=newest&cycle=c2" } });
    act(() => result.current.load());
    await waitFor(() => expect(result.current.cursor).toBe("p"));
    expect(result.current.tasks.map((t) => t.id)).toEqual(["p"]);
    rerender({ filter: "&order=newest&cycle=c3" });
    // Nothing from c2 carries over: no rows, and the next read starts at the beginning, not at c2's cursor.
    expect(result.current.tasks).toEqual([]);
    expect(result.current.cursor).toBe("");
    urls.length = 0;
    act(() => result.current.load());
    await waitFor(() => expect(result.current.cursor).toBe("q"));
    expect(urls).toEqual(["/api/v1/workspaces/ws_1/tasks?cursor=&order=newest&cycle=c3"]);
  });
});

// Issue 1380: the Board's read stays behind until its refresh lands (here it never does), so a second change sends the version
// our own change answered, and the strip shows that answer.
describe("a second cycle change before the page's refresh lands", () => {
  const rename = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit cycle" });
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), name);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  const answering = (versions: number[]) => {
    let at = 0;
    reply = (url, init) => {
      if (init?.method !== "POST" || !url.includes("/cycles/c2/")) return undefined;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const answered = { ...running, ...body, version: versions[at++] };
      return new Response(JSON.stringify(url.endsWith("/end") ? { cycle: { ...answered, state: "past", ended_at: 1 }, moved: 0 } : answered), { status: 200 });
    };
  };

  it("sends the version our own edit answered, and shows the answer", async () => {
    const user = userEvent.setup();
    answering([3, 4]);
    show();
    await rename(user, "Renamed");
    expect(screen.getByRole("region", { name: "Cycle Renamed" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(screen.getByRole("dialog", { name: "Edit cycle" })).getByLabelText("Name")).toHaveValue("Renamed");
    await user.click(within(screen.getByRole("dialog", { name: "Edit cycle" })).getByRole("button", { name: "Cancel" }));
    await rename(user, "Renamed again");
    expect(sent.map((one) => one.body)).toEqual([
      { version: 2, name: "Renamed" },
      { version: 3, name: "Renamed again" },
    ]);
  });

  it("ends at the version our own edit answered", async () => {
    const user = userEvent.setup();
    answering([3, 4]);
    show();
    await rename(user, "Renamed");
    await user.click(screen.getByRole("button", { name: "End cycle" }));
    await user.click(screen.getByRole("button", { name: "End it, leave them here" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ url: "/api/v1/workspaces/ws_1/cycles/c2/end", body: { version: 3, unfinished: "leave" } });
  });

  it("a newer read, after someone else's change, replaces our answer", async () => {
    const user = userEvent.setup();
    answering([3, 6]);
    const { rerender } = show();
    await rename(user, "Renamed");
    // Someone else renamed it, and the Board's refresh lands at version 5.
    const theirs = cyclesRead({ cycles: [past, { ...running, name: "Theirs", version: 5 }, next] });
    rerender(<main id="main-content" tabIndex={-1}><TasksScreen {...read({ cycles: theirs })} /></main>);
    expect(screen.getByRole("region", { name: "Cycle Theirs" })).toBeInTheDocument();
    await rename(user, "Mine");
    expect(sent[1].body).toEqual({ version: 5, name: "Mine" });
  });

  it("still shows someone else's change as a conflict", async () => {
    const user = userEvent.setup();
    answering([3]);
    show();
    await rename(user, "Renamed");
    reply = (url) => (url.endsWith("/cycles/c2/update") ? new Response(JSON.stringify({ error: { code: "version_conflict", message: "x" } }), { status: 409 }) : undefined);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit cycle" });
    await user.type(within(dialog).getByLabelText(/Goal/), " now");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(sent[1].body).toMatchObject({ version: 3 });
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Someone changed this cycle while you were working."));
  });
});
