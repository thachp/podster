import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { forgetRoomRepositories } from "../settings/repository-read";
import { maySwitchToNoCode, type Room, type Task, type TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";

// Switching a code task to no code (issue 974), following apps/demo's task page: a Work row that says Code or No code, and for a
// linked code task never handed in, "Switch to no code…" for its requester, an owner or an admin, behind a confirmation that
// says it's one way. Who and when are Rust's; this offers it from the read and sends the version on screen.

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const OWNED: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [{ principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }, { principal_id: "per_m", kind: "person", org_id: "org_a", role: "member" }] };
const MEMBER_ROOM: Room = { ...OWNED, owner: "per_o", members: [...OWNED.members!, { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }] };

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Architecture note", instructions: "Write it in the discussion", acceptance_criteria: null, requester: "per_r", assignee: "agt_a", reviewer: "per_me", status: "accepted", version: 4, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, no_code: false, ...over });
const detail = (over: Partial<Task> = {}): TaskDetail => ({ task: task(over), submissions: [], artifacts: [], messages: [], history: [] });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

type Call = { url: string; method: string; body: unknown; key: string | null };
let calls: Call[];
let answer: (url: string, method: string) => Response;
let repository: object | null;

beforeEach(() => {
  calls = [];
  repository = { status: "ready" };
  forgetRoomRepositories();
  setUrl("/w/ws_1/tasks?task=tsk_1");
  answer = () => json(200, detail());
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    if (method === "GET" && url.endsWith("/plan")) return json(200, { complete: true, tasks: [], edges: [] });
    if (method === "GET" && url.endsWith("/repository")) return json(200, { request: null, repository });
    return answer(url, method);
  });
});

const commands = () => calls.filter((call) => call.method !== "GET");

const open = async (room: Room = OWNED) => {
  const shown = render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me="per_me" names={{ agt_a: "Architect" }} room={room} resolve={(target) => ({ workspace: room.id, task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Architecture note" });
  return shown;
};
const offer = () => screen.queryByRole("button", { name: "Switch to no code…" });

describe("the Work row", () => {
  it("lets the owner switch an accepted task with no submission, after a confirmation that says it's one way, at the version on screen", async () => {
    const user = userEvent.setup();
    let switched = false;
    answer = (url, method) => {
      if (method === "POST" && url.endsWith("/no-code")) {
        switched = true;
        return json(200, { ...task(), version: 5, no_code: true });
      }
      return json(200, switched ? detail({ version: 5, no_code: true }) : detail());
    };
    await open();
    expect(screen.getByText("Code")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Switch to no code…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Switch “Architecture note” to no code?")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Architect stays on it.");
    expect(dialog).toHaveTextContent("The discussion, files and history stay.");
    expect(dialog).toHaveTextContent("You can't switch it back.");
    expect(commands()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Switch to no code" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]).toMatchObject({ method: "POST", body: { version: 4 } });
    expect(commands()[0].url).toMatch(/\/api\/v1\/workspaces\/ws_1\/tasks\/tsk_1\/no-code$/);
    expect(commands()[0].key).toBeTruthy();
    expect(await screen.findByText(/Switched this task to no code\. Architect hands in notes or a design/)).toBeInTheDocument();
    expect(await screen.findByText("Notes or design only")).toBeInTheDocument();
    expect(offer()).toBeNull();
  });

  it("sends nothing when the person keeps it as code", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByRole("button", { name: "Switch to no code…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep it as code" }));
    expect(commands()).toEqual([]);
  });

  it("says why when Rust refuses it, such as work handed in meanwhile", async () => {
    const user = userEvent.setup();
    answer = (url, method) => (method === "POST" && url.endsWith("/no-code") ? refused(409, "already_submitted") : json(200, detail()));
    await open();
    await user.click(await screen.findByRole("button", { name: "Switch to no code…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Switch to no code" }));
    expect(await screen.findByText(/Work was already handed in on this task, so it stays a code task\./)).toBeInTheDocument();
  });

  it("isn't offered once work was handed in, on a finished or no-code task, in a room without a ready repository, or to a member who didn't ask for it", async () => {
    for (const [over, room, repo] of [
      [{ submission_no: 1 }, OWNED, { status: "ready" }],
      [{ status: "completed" as const }, OWNED, { status: "ready" }],
      [{ no_code: true }, OWNED, { status: "ready" }],
      [{}, OWNED, null],
      [{}, MEMBER_ROOM, { status: "ready" }],
    ] as const) {
      repository = repo;
      forgetRoomRepositories();
      calls = [];
      answer = () => json(200, detail(over));
      const shown = await open(room);
      expect(screen.getByText("Work")).toBeInTheDocument();
      // A task that could be offered it reads the room's repository first: its answer has its turn before the check.
      if (calls.some((call) => call.url.endsWith("/repository"))) await act(async () => undefined);
      expect(offer(), JSON.stringify(over)).toBeNull();
      shown.unmount();
    }
  });

  it("offers it to a member who asked for the task", async () => {
    answer = () => json(200, detail({ requester: "per_me" }));
    await open(MEMBER_ROOM);
    expect(await screen.findByRole("button", { name: "Switch to no code…" })).toBeInTheDocument();
  });
});

describe("maySwitchToNoCode", () => {
  it("is the requester's, an owner's or an admin's, on a linked, open, offered or accepted code task never handed in", () => {
    expect(maySwitchToNoCode(task(), "per_r", "member", true)).toBe(true);
    expect(maySwitchToNoCode(task(), "per_x", "owner", true)).toBe(true);
    expect(maySwitchToNoCode(task(), "per_x", "admin", true)).toBe(true);
    expect(maySwitchToNoCode(task({ status: "open", assignee: null }), "per_r", "member", true)).toBe(true);
    expect(maySwitchToNoCode(task({ status: "offered" }), "per_r", "member", true)).toBe(true);
    expect(maySwitchToNoCode(task(), "per_x", "member", true)).toBe(false);
    expect(maySwitchToNoCode(task({ requester: "per_me", assignee: "per_me" }), "per_me", "owner", true)).toBe(false);
    expect(maySwitchToNoCode(task(), "per_r", "member", false)).toBe(false);
    expect(maySwitchToNoCode(task(), "per_r", "member", true, true)).toBe(false);
    expect(maySwitchToNoCode(task({ submission_no: 1 }), "per_r", "member", true)).toBe(false);
    expect(maySwitchToNoCode(task({ no_code: true }), "per_r", "member", true)).toBe(false);
    for (const status of ["submitted", "completed", "canceled"] as const) expect(maySwitchToNoCode(task({ status }), "per_r", "owner", true)).toBe(false);
  });
});
