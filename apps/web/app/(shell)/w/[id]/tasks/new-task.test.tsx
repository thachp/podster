import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { roundTrips, throughEditor } from "@/components/markdown-editor/markdown";
import { NewTask } from "./new-task";
import type { Room, Task } from "./task-model";

const room: Room = {
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  members: [
    { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" },
  ],
};
const created: Task = { id: "tsk_new", title: "Write it", instructions: "I", acceptance_criteria: null, requester: "per_me", assignee: null, reviewer: "per_me", status: "open", version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false };

let sent: Record<string, unknown>[];
beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  sent = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(init.body as string));
    return new Response(JSON.stringify(created), { status: 200 });
  });
});

const open = async () => {
  const user = userEvent.setup();
  render(<NewTask room={room} me="per_me" names={{ agt_a: "Architect" }} />);
  await user.click(screen.getByRole("button", { name: "New task" }));
  return user;
};
const INSTRUCTIONS = "## Goal\n\nUse **bold**, *italic*, `code` and a [link](https://example.com).\n\n- one\n- two\n\n1. first\n2. second";
const criteria = () => within(screen.getByRole("group", { name: "Acceptance criteria (optional)" })).getAllByRole("textbox");
const row = (n: number) => screen.getByRole("textbox", { name: `Criterion ${n}` });

describe("the new task's instructions (issue 788)", () => {
  it("are the Markdown field, sent as the Markdown written, and ⌘↵ there creates the task", async () => {
    const user = await open();
    const field = screen.getByRole("textbox", { name: "Instructions" });
    expect(field.closest('[data-slot="markdown-field"]')).not.toBeNull();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.click(field);
    await user.paste(INSTRUCTIONS);
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: "Write it", instructions: INSTRUCTIONS });
    expect(sent[0]).not.toHaveProperty("acceptance_criteria");
  });

  it("survive the formatting editor's round trip unchanged", () => {
    expect(roundTrips(INSTRUCTIONS)).toBe(true);
    expect(throughEditor(INSTRUCTIONS)?.markdown).toBe(INSTRUCTIONS);
  });

  it("over 64 KB say so and can't be sent", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.click(screen.getByRole("textbox", { name: "Instructions" }));
    await user.paste("x".repeat(64 * 1024 + 1));
    expect(screen.getByText(/Instructions can be at most 64 KB/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
  });
});

describe("the new task's acceptance criteria (issue 788)", () => {
  it("start as one row with nothing to remove", async () => {
    await open();
    expect(criteria()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Remove criterion/ })).toBeNull();
  });

  it("go out as a Markdown list in row order, empty rows left out", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Please");
    await user.type(row(1), "Tests pass");
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    expect(row(2)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    await user.type(row(3), "Docs say how");
    expect(criteria()).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].acceptance_criteria).toBe("- Tests pass\n- Docs say how");
  });

  it("work from the keyboard: Enter adds a row after this one, Backspace in an empty one removes it", async () => {
    const user = await open();
    await user.click(row(1));
    await user.keyboard("First{Enter}Third");
    expect(row(2)).toHaveFocus();
    await user.click(row(1));
    await user.keyboard("{Enter}Second");
    expect(criteria().map((field) => (field as HTMLInputElement).value)).toEqual(["First", "Second", "Third"]);
    // Enter in a row never submits the form.
    expect(sent).toHaveLength(0);
    await user.click(row(3));
    await user.keyboard("{Enter}");
    expect(criteria()).toHaveLength(4);
    await user.keyboard("{Backspace}");
    expect(criteria()).toHaveLength(3);
    expect(row(3)).toHaveFocus();
  });

  it("remove a row with its button, keeping the order and moving focus to the row in its place", async () => {
    const user = await open();
    await user.click(row(1));
    await user.keyboard("A{Enter}B{Enter}C");
    await user.click(screen.getByRole("button", { name: "Remove criterion 2" }));
    expect(criteria().map((field) => (field as HTMLInputElement).value)).toEqual(["A", "C"]);
    expect(row(2)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Remove criterion 2" }));
    expect(row(1)).toHaveFocus();
    expect(screen.queryByRole("button", { name: /Remove criterion/ })).toBeNull();
  });

  it("over 16 KB in all say so and can't be sent", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Please");
    await user.click(row(1));
    await user.paste("x".repeat(9000));
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    await user.paste("y".repeat(9000));
    expect(screen.getByText(/Acceptance criteria can be at most 16 KB in all/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
  });
});
