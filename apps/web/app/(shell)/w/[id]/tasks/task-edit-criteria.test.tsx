import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { Room, Task, TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";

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

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Design the API", instructions: "Write it", acceptance_criteria: null, requester: "per_me", assignee: "agt_a", reviewer: "per_me", status: "open", version: 5, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });
const detail = (over: Partial<Task> = {}): TaskDetail => ({ task: task(over), submissions: [], artifacts: [], messages: [], history: [] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let posted: Record<string, unknown>[];
let criteria: string | null;
beforeEach(() => {
  posted = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posted.push(JSON.parse(init.body as string));
      return json(200, task({ version: 6 }));
    }
    return json(200, detail({ acceptance_criteria: criteria }));
  });
});

const openEdit = async (stored: string | null) => {
  criteria = stored;
  const user = userEvent.setup();
  render(<TaskSheet me="per_me" names={{ agt_a: "Architect" }} room={ROOM} resolve={(target) => ({ workspace: ROOM.id, task: target })} />);
  await screen.findByRole("heading", { name: "Design the API" });
  await user.click(screen.getByRole("button", { name: "Edit task" }));
  return user;
};
const rows = () => within(screen.getByRole("group", { name: "Acceptance criteria (optional)" })).getAllByRole("textbox") as (HTMLInputElement | HTMLTextAreaElement)[];
const row = (n: number) => screen.getByRole("textbox", { name: `Criterion ${n}` });

describe("editing a task's criteria as rows (issue 788)", () => {
  it("loads a Markdown list as its rows, in order", async () => {
    await openEdit("- Tests pass\n- Docs say how");
    expect(rows().map((field) => field.value)).toEqual(["Tests pass", "Docs say how"]);
  });

  it("loads free text from before rows as one row, every line kept, and sends no change while it's untouched", async () => {
    const user = await openEdit("It builds.\nTests pass, and\n* the docs are updated");
    expect(rows()).toHaveLength(1);
    expect(row(1).tagName).toBe("TEXTAREA");
    expect(row(1)).toHaveValue("It builds.\nTests pass, and\n* the docs are updated");
    await user.type(screen.getByLabelText("Title"), " now");
    await user.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ version: 5, title: "Design the API now" });
  });

  it("keeps the same box, and focus in it, when an older row's last line break is deleted", async () => {
    const user = await openEdit("It builds.\nTests pass");
    const box = row(1);
    await user.click(box);
    await user.keyboard("{Control>}{End}{/Control}");
    (box as HTMLTextAreaElement).setSelectionRange(10, 11);
    await user.keyboard("{Backspace}");
    expect(row(1)).toHaveValue("It builds.Tests pass");
    expect(row(1)).toBe(box);
    expect(box.tagName).toBe("TEXTAREA");
    expect(box).toHaveFocus();
  });

  it("saves free text with a row added as a list, the old text whole in its first item", async () => {
    const user = await openEdit("It builds.\nTests pass");
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    expect(row(2)).toHaveFocus();
    await user.keyboard("Docs say how");
    await user.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ version: 5, acceptance_criteria: "- It builds.\n  Tests pass\n- Docs say how" });
  });

  it("saves added and removed rows as one list, in order", async () => {
    const user = await openEdit("- A\n- B");
    await user.click(row(2));
    await user.keyboard("{Enter}C");
    await user.click(screen.getByRole("button", { name: "Remove criterion 1" }));
    await user.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ version: 5, acceptance_criteria: "- B\n- C" });
  });

  it("has nothing to save when the rows say what the task says", async () => {
    const user = await openEdit("- A");
    await user.click(row(1));
    await user.keyboard("{Enter}");
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Save edit" })).toBeDisabled();
  });

  it("clears the criteria when every row is emptied", async () => {
    const user = await openEdit("- A");
    await user.clear(row(1));
    await user.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ version: 5, acceptance_criteria: "" });
  });

  it("starts with one empty row when there are none, puts the Instructions in the Markdown field, and ⌘↵ there saves once", async () => {
    const user = await openEdit(null);
    expect(rows()).toHaveLength(1);
    const field = screen.getByRole("textbox", { name: "Instructions" });
    expect(field.closest('[data-slot="markdown-field"]')).not.toBeNull();
    await user.type(field, " **well**");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ version: 5, instructions: "Write it **well**" });
  });
});
