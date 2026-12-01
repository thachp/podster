import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import type { Room, Task, TaskDetail } from "./task-model";
import { TaskPage, TaskSheet } from "./task-sheet";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ROOM: Room = {
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  members: [
    { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "per_x", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" },
  ],
};

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Design the API", instructions: "Write it", acceptance_criteria: "It works", requester: "per_me", assignee: null, reviewer: "per_o", status: "open", version: 5, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });
const detail = (over: Partial<Task> = {}): TaskDetail => ({ task: task(over), submissions: [], artifacts: [], messages: [], history: [] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

type Call = { url: string; method: string; body: unknown; key: string | null };
let calls: Call[];
let answer: (url: string, method: string) => Response | Promise<Response>;
const posts = () => calls.filter((call) => call.method === "POST");

beforeEach(() => {
  calls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  answer = () => json(200, detail());
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    return answer(url, method);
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
      <TaskSheet me={me} names={{ agt_a: "Architect" }} room={ROOM} resolve={(target) => ({ workspace: ROOM.id, task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Design the API" });
};

describe("editing the title in place (735)", () => {
  it("opens from a click on the title, in the header, and saves only the title against the version read", async () => {
    const user = userEvent.setup();
    answer = (_, method) => (method === "POST" ? json(200, task({ title: "Design the v2 API", version: 6 })) : json(200, detail()));
    await open();
    await user.click(screen.getByRole("heading", { name: "Design the API" }));
    const field = screen.getByRole("textbox", { name: "Title" });
    expect(field.closest('[data-slot="sheet-title-editor"]')).not.toBeNull();
    expect(field).toBeRequired();
    expect(field).toHaveFocus();
    // The dialog keeps its name while the title is being edited.
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Design the API");
    await user.clear(field);
    await user.type(field, "Design the v2 API{Enter}");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/update", body: { version: 5, title: "Design the v2 API" } });
    expect(Object.keys(posts()[0].body as object).sort()).toEqual(["title", "version"]);
    expect(await screen.findByText("Saved the title.")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Edit title" })).toBeNull();
  });

  it("opens by keyboard from the pencil, and Esc cancels without sending, giving focus back", async () => {
    const user = userEvent.setup();
    await open();
    const pencil = screen.getByRole("button", { name: "Edit title" });
    pencil.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "Edit title" })).toBeNull();
    // The Sheet stays open.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit title" })).toHaveFocus();
    expect(posts()).toHaveLength(0);
  });

  it("won't save an empty title, and says why", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit title" }));
    await user.clear(screen.getByRole("textbox", { name: "Title" }));
    expect(screen.getByText("A title can't be empty.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("keeps what was typed through a refusal, and shows the refusal under the field", async () => {
    const user = userEvent.setup();
    answer = (_, method) => (method === "POST" ? refused(403, "not_allowed") : json(200, detail()));
    await open();
    await user.click(screen.getByRole("button", { name: "Edit title" }));
    const field = screen.getByRole("textbox", { name: "Title" });
    await user.clear(field);
    await user.type(field, "Mine{Enter}");
    const form = screen.getByRole("form", { name: "Edit title" });
    await waitFor(() => expect(within(form).getAllByRole("alert").some((alert) => alert.textContent?.includes("Only this task's requester"))).toBe(true));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Mine");
  });

  it("after a lost answer keeps the words and retries with the same key", async () => {
    const user = userEvent.setup();
    answer = (_, method) => (method === "POST" ? json(502, {}) : json(200, detail()));
    await open();
    await user.click(screen.getByRole("button", { name: "Edit title" }));
    const field = screen.getByRole("textbox", { name: "Title" });
    await user.clear(field);
    await user.type(field, "Mine{Enter}");
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Mine");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].key).toBe(posts()[0].key);
  });

  it("asks before closing the Sheet with an unsaved title", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit title" }));
    await user.type(screen.getByRole("textbox", { name: "Title" }), "!");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });
});

describe("editing the instructions in place (735)", () => {
  it("opens from the pencil, saves only the instructions with ⌘↵, and shows them again", async () => {
    const user = userEvent.setup();
    answer = (_, method) => (method === "POST" ? json(200, task({ instructions: "Write it well", version: 6 })) : json(200, detail()));
    await open();
    await user.click(screen.getByRole("button", { name: "Edit instructions" }));
    const field = screen.getByRole("textbox", { name: "Instructions" });
    expect(field).toHaveFocus();
    expect(field).toBeRequired();
    await user.type(field, " well");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ version: 5, instructions: "Write it well" });
    expect(await screen.findByText("Saved the instructions.")).toBeInTheDocument();
  });

  it("warns that saving sends accepted work back, and says what the server did", async () => {
    const user = userEvent.setup();
    answer = (_, method) => (method === "POST" ? json(200, task({ status: "offered", assignee: "agt_a", instructions: "Write it again", version: 6 })) : json(200, detail({ status: "accepted", assignee: "agt_a" })));
    await open();
    await user.click(screen.getByText("Write it"));
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), " again");
    expect(screen.getByText(/sends the task back to Awaiting acceptance/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Architect has to accept this task again/)).toBeInTheDocument();
  });

  it("asks before discarding typed instructions, and keeps them on Keep editing", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit instructions" }));
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), " more");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Instructions" })).toHaveValue("Write it more");
    expect(posts()).toHaveLength(0);
  });
});

describe("who can edit in place", () => {
  it("someone who can't edit sees plain text: no pencils, and a click on the title or instructions does nothing", async () => {
    const user = userEvent.setup();
    await open("per_x");
    expect(screen.queryByRole("button", { name: "Edit title" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit instructions" })).toBeNull();
    await user.click(screen.getByRole("heading", { name: "Design the API" }));
    await user.click(screen.getByText("Write it"));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Instructions" })).toBeNull();
    expect(screen.queryByRole("form", { name: /^Edit/ })).toBeNull();
  });

  it("submitted work can't be edited in place either", async () => {
    answer = () => json(200, detail({ status: "submitted", assignee: "agt_a", submission_no: 1 }));
    await open();
    expect(screen.queryByRole("button", { name: "Edit title" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit instructions" })).toBeNull();
  });

  it("works the same on the task's own page", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/tasks/tsk_1");
    answer = (_, method) => (method === "POST" ? json(200, task({ title: "Renamed", version: 6 })) : json(200, detail()));
    render(<TaskPage me="per_me" names={{}} room={ROOM} task="tsk_1" />);
    await user.click(await screen.findByRole("heading", { level: 1, name: "Design the API" }));
    const field = screen.getByRole("textbox", { name: "Title" });
    expect(field.closest("header")).not.toBeNull();
    await user.clear(field);
    await user.type(field, "Renamed{Enter}");
    await waitFor(() => expect(posts()[0]?.body).toEqual({ version: 5, title: "Renamed" }));
  });
});
