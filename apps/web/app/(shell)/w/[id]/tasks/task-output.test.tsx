import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { eventVerb, auditAction } from "../activity/model";
import type { Room, Task, TaskDetail } from "./task-model";
import { verbFor } from "./task-model";
import { TaskSheet } from "./task-sheet";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ROOM: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [{ principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }] };

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Design the API", instructions: "Write it", acceptance_criteria: null, requester: "per_me", assignee: "agt_a", reviewer: "per_me", status: "accepted", version: 3, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });
// The read still carries the task's expected output. The web doesn't show it (owner, 2026-11-29: "no longer a thing").
const detail = (): TaskDetail & { expected_output: unknown } => ({ task: task(), expected_output: { id: "out_1", title: "Design doc", removed: false }, submissions: [], artifacts: [], files: [], messages: [], history: [] });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let urls: string[];

beforeEach(() => {
  urls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return json(200, detail());
  });
});

describe("a task's expected output", () => {
  it("isn't shown or offered on the task, even to its requester and the room's owner, and its list isn't read", async () => {
    render(
      <>
        <main id="main-content" tabIndex={-1}>
          <SheetLink param="task" target="tsk_1">
            Open
          </SheetLink>
        </main>
        <TaskSheet me="per_me" names={{}} room={ROOM} resolve={(target) => ({ workspace: ROOM.id, task: target })} />
      </>,
    );
    await screen.findByRole("heading", { name: "Design the API" });
    expect(screen.queryByText(/Expected output/i)).toBeNull();
    expect(screen.queryByText("Design doc")).toBeNull();
    expect(urls.some((url) => url.endsWith("/outputs"))).toBe(false);
  });
});

describe("output words", () => {
  it("labels the four output events in the room's activity, the audit log and the task's history", () => {
    expect(["output.defined", "output.updated", "output.removed", "task.output_changed"].map(eventVerb)).toEqual(["defined an expected output", "renamed an expected output", "removed an expected output", "changed a task's expected output"]);
    for (const type of ["output.defined", "output.updated", "output.removed", "task.output_changed"]) expect(auditAction(type)).not.toBe(type);
    expect(verbFor({ type: "task.output_changed", prior_status: null })).toBe("changed the expected output");
  });
});
