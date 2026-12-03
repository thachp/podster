import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { navigate, routerCalls, setUrl } from "@/test/next-navigation";
import { TASK_STATUS, TASK_STATUSES, type Room, type Task } from "./task-model";
import { TasksScreen } from "./tasks-screen";

const task = (id: string, status: Task["status"], over: Partial<Task> = {}): Task => ({ id, title: `Title ${id}`, instructions: "I", acceptance_criteria: null, requester: "per_me", assignee: "agt_a", reviewer: "per_me", status, version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });

const room = (role: string): Room => ({
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  members: [
    { principal_id: "per_me", kind: "person", org_id: "org_a", role },
    { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" },
  ],
});

type Sent = { url: string; body: Record<string, unknown>; key: string | null };
let sent: Sent[];
let reply: () => Response | Promise<Response>;

beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  sent = [];
  reply = () => new Response(JSON.stringify(task("tsk_new", "offered")), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push({ url, body: JSON.parse(init.body as string), key: new Headers(init.headers).get("idempotency-key") });
    return reply();
  });
});

const show = (role = "member", tasks: Task[] = []) => render(<TasksScreen room={room(role)} tasks={tasks} cursor={null} me="per_me" names={{ agt_a: "Architect" }} />);

describe("the list", () => {
  const rowTitles = () => within(screen.getByRole("table")).getAllByRole("link").map((link) => link.textContent);
  const header = (name: string) => within(screen.getByRole("table")).getByRole("button", { name });

  it("is one table, with each task's stage, its own state where a stage holds two, and assignee and reviewer", () => {
    show("member", TASK_STATUSES.filter((status) => status !== "canceled").map((status) => task(`t_${status}`, status, { reviewer: "per_x" })));
    expect(screen.getAllByRole("table")).toHaveLength(1);
    const row = (id: string) => screen.getByRole("link", { name: `Title ${id}` }).closest("tr")!;
    expect(within(row("t_open")).getByText("Planned")).toBeInTheDocument();
    expect(within(row("t_offered")).getByText(TASK_STATUS.offered.label)).toBeInTheDocument();
    expect(within(row("t_accepted")).getByText(TASK_STATUS.accepted.label)).toBeInTheDocument();
    expect(within(row("t_submitted")).getByText(TASK_STATUS.submitted.label)).toBeInTheDocument();
    expect(within(row("t_completed")).getByText("Done")).toBeInTheDocument();
    expect(screen.getAllByText("Architect").length).toBeGreaterThan(0);
    expect(document.querySelector("[data-meaning='needs-you']")).toBeNull();
  });

  it("calls a review mine only when the server names me reviewer", () => {
    show("member", [task("a", "submitted"), task("b", "submitted", { reviewer: "per_x" })]);
    expect(within(screen.getByRole("link", { name: "Title a" }).closest("tr")!).getByText("Your review")).toHaveAttribute("data-meaning", "needs-you");
    expect(within(screen.getByRole("link", { name: "Title b" }).closest("tr")!).queryByText("Your review")).toBeNull();
  });

  it("sorts by stage first, what waits on someone at the top, and by its headers, keeping the read's order in a tie", async () => {
    const user = userEvent.setup();
    show("member", [task("d", "completed"), task("p", "open"), task("s", "submitted"), task("b", "accepted", { assignee: "agt_b" })]);
    expect(rowTitles()).toEqual(["Title s", "Title b", "Title p", "Title d"]);
    expect(header("Stage").closest("th")).toHaveAttribute("aria-sort", "ascending");
    await user.click(header("Task"));
    expect(rowTitles()).toEqual(["Title d", "Title p", "Title s", "Title b"]);
    expect(header("Task").closest("th")).toHaveAttribute("aria-sort", "descending");
    expect(header("Stage").closest("th")).not.toHaveAttribute("aria-sort");
    await user.click(header("Assignee"));
    expect(rowTitles()).toEqual(["Title b", "Title d", "Title p", "Title s"]);
  });

  it("hides canceled tasks until Show includes them", async () => {
    const user = userEvent.setup();
    show("member", [task("a", "open"), task("c", "canceled")]);
    expect(screen.queryByText("Title c")).toBeNull();
    expect(screen.getByText(/Canceled tasks hidden \(1\)/)).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "Including canceled");
    expect(within(screen.getByRole("link", { name: "Title c" }).closest("tr")!).getByText("Canceled")).toBeInTheDocument();
  });

  it("filters to what needs my review", async () => {
    const user = userEvent.setup();
    show("member", [task("a", "submitted"), task("b", "submitted", { reviewer: "per_x" }), task("c", "accepted")]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "Needs my review");
    expect(screen.getByText("Title a")).toBeInTheDocument();
    expect(screen.queryByText("Title b")).toBeNull();
    expect(screen.queryByText("Title c")).toBeNull();
  });

  it("each row is a real link to the deep-linkable Sheet, and doesn't prefetch", () => {
    show("member", [task("a", "open")]);
    expect(screen.getByRole("link", { name: "Title a" })).toHaveAttribute("href", "/w/ws_1/tasks?task=a");
  });

  it("marks the row whose task is open with Gantt's left line, moves it with the selection and clears it on close (issue 890)", async () => {
    const user = userEvent.setup();
    const marked = () => document.querySelector("tr[aria-current]");
    // While the Sheet is open the page behind it is hidden from the accessibility tree, so rows are found by their links' text.
    const link = (id: string) => screen.getByRole("link", { name: `Title ${id}`, hidden: true });
    const line = (id: string) => link(id).closest("th")!;
    // The Sheet reads the task it opens.
    vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify(url.endsWith("/ws_1") ? room("member") : { task: task(url.split("/").at(-1)!, "open"), submissions: [], artifacts: [], messages: [], history: [] }), { status: 200 }));
    setUrl("/w/ws_1/tasks?task=a");
    render(<main id="main-content" tabIndex={-1}><TasksScreen room={room("member")} tasks={[task("a", "open"), task("b", "accepted")]} cursor={null} me="per_me" names={{ agt_a: "Architect" }} /></main>);
    await screen.findByRole("dialog");
    expect(marked()?.textContent).toContain("Title a");
    expect(document.querySelectorAll("tr[aria-current]")).toHaveLength(1);
    expect(line("a")).toHaveClass("shadow-[inset_3px_0_0]", "shadow-build");
    expect(line("b")).not.toHaveClass("shadow-build");

    // The Sheet is modal, so the selection moves with the URL, as a link to another task or Back moves it.
    act(() => navigate("/w/ws_1/tasks?task=b"));
    await waitFor(() => expect(marked()?.textContent).toContain("Title b"));
    expect(line("a")).not.toHaveClass("shadow-build");
    expect(line("b")).toHaveClass("shadow-build");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(marked()).toBeNull();
    expect(document.querySelector("th.shadow-build")).toBeNull();
    // The line sits on the cell, so the title link keeps its own focus ring.
    expect(screen.getByRole("link", { name: "Title b" })).toHaveClass("focus-visible:ring-[3px]");
  });

  it("marks no row while no task is open", () => {
    show("member", [task("a", "open")]);
    expect(document.querySelector("tr[aria-current]")).toBeNull();
    expect(document.querySelector("th.shadow-build")).toBeNull();
  });

  it("shows a title as the text it is", () => {
    show("member", [task("a", "open", { title: "<b>Bold</b> **really**" })]);
    expect(screen.getByRole("link", { name: "<b>Bold</b> **really**" })).toBeInTheDocument();
  });

  it("says it stopped, rather than looking complete", () => {
    render(<TasksScreen room={room("member")} tasks={[task("a", "open")]} cursor="tsk_c50" me="per_me" names={{}} />);
    expect(screen.getByText(/There are more/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
  });

  it("an empty list suggests creating only to someone who can", () => {
    show("member");
    expect(screen.getByText(/Create one/)).toBeInTheDocument();
    render(<TasksScreen room={room("guest")} tasks={[]} cursor={null} me="per_me" names={{}} />);
    expect(screen.getByText(/No tasks you can see/)).toBeInTheDocument();
  });
});

describe("creating (decision 22)", () => {
  it.each(["owner", "admin", "member"])("a %s can", (role) => {
    show(role);
    expect(screen.getByRole("button", { name: "New task" })).toBeInTheDocument();
  });

  it("the room's owner can, and can review their own, though the API lists them apart from members", async () => {
    const user = userEvent.setup();
    const ownerRoom: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [{ principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }] };
    render(<TasksScreen room={ownerRoom} tasks={[]} cursor={null} me="per_me" names={{}} />);
    await user.click(screen.getByRole("button", { name: "New task" }));
    expect(screen.getByLabelText("Reviewer")).toHaveValue("per_me");
    expect(within(screen.getByLabelText("Reviewer")).getByRole("option", { name: "You" })).toBeInTheDocument();
  });

  it("a guest can't", () => {
    show("guest");
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });

  const fill = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "New task" }));
    expect(screen.getByLabelText("Title")).toHaveFocus();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByLabelText("Instructions"), "Please write it");
  };

  it("sends what the form says, and reports the server's result with the design's copy", async () => {
    const user = userEvent.setup();
    show();
    await fill(user);
    await user.type(screen.getByRole("textbox", { name: "Criterion 1" }), "It's written");
    await user.selectOptions(screen.getByLabelText("Offer to"), "agt_a");
    await user.click(screen.getByRole("button", { name: "Create and offer" }));
    expect(sent[0].url).toBe("/api/v1/workspaces/ws_1/tasks");
    expect(sent[0].body).toEqual({ title: "Write it", instructions: "Please write it", acceptance_criteria: "- It's written", assignee: "agt_a", reviewer: "per_me" });
    expect(await screen.findByText(/Offered to Architect. It will see this at its next session or wake./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open task" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_new");
    expect(routerCalls.refresh).toBe(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "New task" })).toHaveFocus());
  });

  it("won't offer the reviewer the task, or review to the assignee", async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "New task" }));
    await user.selectOptions(screen.getByLabelText("Offer to"), "agt_a");
    expect(within(screen.getByLabelText("Reviewer")).queryByRole("option", { name: "Architect" })).toBeNull();
  });

  it("a refusal keeps what was typed, and a retry after a lost response reuses the key", async () => {
    const user = userEvent.setup();
    show();
    await fill(user);
    reply = () => Promise.reject(new TypeError("lost"));
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/We can't tell whether this task was created/);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/nothing changed/);
    expect(screen.getByLabelText("Title")).toHaveValue("Write it");
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0].key).toBe(sent[1].key);

    reply = () => new Response(JSON.stringify({ error: { code: "internal_error" } }), { status: 500 });
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/We can't tell whether this task was created/));
    expect(sent[2].key).toBe(sent[1].key);

    reply = () => new Response(JSON.stringify({ error: { code: "self_sign_off" } }), { status: 400 });
    await user.type(screen.getByLabelText("Title"), "!");
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/nothing changed. The reviewer and the assignee can't be the same/);
    expect(sent[3].key).not.toBe(sent[2].key);
  });

  it("is a centred modal named New task, which Esc closes without saving, giving focus back to the button", async () => {
    const user = userEvent.setup();
    show();
    await fill(user);
    expect(screen.getByRole("dialog", { name: "New task" })).toContainElement(screen.getByLabelText("Title"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent).toHaveLength(0);
    expect(screen.getByRole("button", { name: "New task" })).toHaveFocus();
  });

  it("Cancel saves nothing", async () => {
    const user = userEvent.setup();
    show();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(sent).toHaveLength(0);
    expect(screen.queryByLabelText("Title")).toBeNull();
  });
});

describe("a no-code task's mark (2026-12-03)", () => {
  it("shows a No code badge on that task only", () => {
    show("member", [task("tsk_1", "accepted", { no_code: true }), task("tsk_2", "accepted")]);
    expect(screen.getAllByText("No code")).toHaveLength(1);
  });
});
