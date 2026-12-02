import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import type { Room, Task } from "./task-model";
import { TasksScreen, type TasksRead } from "./tasks-screen";

// The Board's Archived filter (issue 833): the Board reads without archived tasks, and Show, Archived asks the server for only
// them, wherever they are. What may be archived, and by whom, is the server's; this only arranges what it answered.

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: `Title ${id}`, instructions: "I", acceptance_criteria: null, requester: "per_me", assignee: null, reviewer: "per_me", status: "completed", version: 3, due_at: null, follow_up_of: null, submission_no: 1, needs_attention: false, archived_at: null, ...over });
const room: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [] };
const read = (over: Partial<TasksRead> = {}): TasksRead => ({ room, tasks: [task("a"), task("b", { status: "open" })], cursor: null, me: "per_me", names: {}, ...over });
const show = (over: Partial<TasksRead> = {}) => render(<main id="main-content" tabIndex={-1}><TasksScreen {...read(over)} /></main>);
const titles = () => screen.queryAllByRole("link", { name: /^Title / }).map((link) => link.textContent);

const urls: string[] = [];
let archived: Task[] = [];

beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  urls.length = 0;
  archived = [task("z", { archived_at: 50, version: 4 })];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    if (url.includes("archived=only")) return new Response(JSON.stringify({ tasks: archived, next_cursor: null }), { status: 200 });
    if (url.includes("/tasks?")) return new Response(JSON.stringify({ tasks: [], next_cursor: null }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  });
});

describe("the Archived filter", () => {
  it("is a Show choice that asks the server for only archived tasks, even in a room that fits on one page, and lives in the URL", async () => {
    const user = userEvent.setup();
    show();
    expect(titles().sort()).toEqual(["Title a", "Title b"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "Archived");
    expect(currentUrl()).toBe("/w/ws_1/tasks?archived=show");
    await waitFor(() => expect(titles()).toEqual(["Title z"]));
    expect(urls).toContain("/api/v1/workspaces/ws_1/tasks?cursor=&order=newest&archived=only");
    expect(screen.getByText("Completed tasks taken off the Board. Open one to restore it.")).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "All but canceled");
    expect(currentUrl()).toBe("/w/ws_1/tasks");
    expect(titles().sort()).toEqual(["Title a", "Title b"]);
  });

  it("says when nothing is archived", async () => {
    archived = [];
    setUrl("/w/ws_1/tasks?archived=show");
    show();
    expect(await screen.findByText(/No archived tasks you can see in this workroom\./)).toBeInTheDocument();
    expect(screen.queryByText(/No tasks yet/)).toBeNull();
  });

  it("keeps a task the Board was handed as archived off every other view", () => {
    show({ tasks: [task("a", { archived_at: 9 }), task("b", { status: "open" })] });
    expect(titles()).toEqual(["Title b"]);
  });
});
