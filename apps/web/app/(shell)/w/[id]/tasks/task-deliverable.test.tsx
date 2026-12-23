import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import { forgetRoomRepositories } from "../settings/repository-read";
import { ROLE_CATALOG } from "@/lib/role-catalog";
import { createFields, DELIVERABLE_ROLE_ORDER, DELIVERABLE_ROLES, deliverableChanged, deliverableNote, deliverableProblem, draftFromRole, mismatchHint, pickRole, sortTypes, toggleType, updateFields } from "./deliverable-model";
import type { Room, Task, TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";

// A task's deliverable (issue 977), following apps/demo: the Deliverable section between the instructions and the acceptance
// criteria, editable while the task is Planned; the side panel's Deliverable row after Work, with the mismatch hint; and its
// text shown inert. Rust decides who may change it and checks every rule again.

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ROOM: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [{ principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" }, { principal_id: "per_m", kind: "person", org_id: "org_a", role: "member" }] };
const MEMBER_ROOM: Room = { ...ROOM, owner: "per_o", members: [...ROOM.members!, { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }] };
const TEXT = "Propose an Architecture decision and link a design note. Start from [the template](https://example.com/t.md).";

const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: "Choose a queue", instructions: "Weigh them", acceptance_criteria: "- Both weighed", requester: "per_me", assignee: null, reviewer: "per_me", status: "open", version: 4, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, no_code: false, deliverable_types: ["decision", "document"], deliverable_text: TEXT, ...over });
const detail = (over: Partial<Task> = {}): TaskDetail => ({ task: task(over), submissions: [], artifacts: [], messages: [], history: [] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { url: string; method: string; body: Record<string, unknown> | undefined; key: string | null };
let calls: Call[];
let answer: (url: string, method: string) => Response;
let repository: object | null;
let required: boolean;

beforeEach(() => {
  calls = [];
  repository = { status: "ready" };
  required = false;
  forgetRoomRepositories();
  setUrl("/w/ws_1/tasks?task=tsk_1");
  answer = () => json(200, detail());
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    if (method === "GET" && url.endsWith("/plan")) return json(200, { complete: true, tasks: [], edges: [] });
    if (method === "GET" && url.endsWith("/repository")) return json(200, { request: null, repository });
    if (method === "GET" && url.endsWith("/deliverables/settings")) return json(200, { enabled: required, can: { change: false } });
    return answer(url, method);
  });
});

const updates = () => calls.filter((call) => call.method === "POST" && call.url.endsWith("/update"));
const open = async (room: Room = ROOM) => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me="per_me" names={{ agt_a: "Architect" }} room={room} resolve={(target) => ({ workspace: room.id, task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Choose a queue" });
};
const section = () => document.getElementById("task-deliverable") as HTMLElement;
const properties = () => screen.getByRole("complementary", { name: "Task properties" });

describe("the model", () => {
  it("keeps codes in the list's order, at most four, and a role fills only an untouched draft", () => {
    expect(sortTypes(["document", "decision", "merge"])).toEqual(["decision", "document"]);
    let draft = draftFromRole("architect");
    expect(draft.types).toEqual(["decision", "document"]);
    draft = toggleType(draft, "document");
    expect(pickRole(draft, "qa").types).toEqual(["decision"]);
    let full = draftFromRole("");
    for (const code of ["pull_request", "mockup", "decision", "document", "note"] as const) full = toggleType(full, code);
    expect(full.types).toEqual(["pull_request", "mockup", "decision", "document"]);
  });

  it("takes role suggestions from the generated role catalog, in the demo's order and with its values", () => {
    // Data from roles.yaml's default_deliverable; the order is the demo's DLV_ROLES, kept in the web.
    expect(DELIVERABLE_ROLES.map((role) => [role.id, role.label, role.types, role.text])).toEqual([
      ["frontend_engineer", "Frontend engineer", ["pull_request"], "A pull request with the page change, its tests and a screenshot at phone width."],
      ["backend_engineer", "Backend engineer", ["pull_request"], "A pull request with the change, its tests and any migration."],
      ["full_stack_engineer", "Full-stack engineer", ["pull_request"], "A pull request against `main` with the change and its tests."],
      ["architect", "Architect", ["decision", "document"], "Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request."],
      ["product_manager", "Product manager", ["decision", "document"], "A short PRD linked from the Brief, and a proposed decision for anything it settles."],
      ["ui_ux_designer", "UI/UX designer", ["mockup"], "A mockup of each screen that changes, linked here."],
      ["qa", "QA", ["test_report"], "A test report on the preview build you tested."],
      ["code_reviewer", "Code reviewer", ["code_review"], "A review of the named pull request at the named commit."],
    ]);
    // A catalog role with no default deliverable offers none.
    expect(draftFromRole("technical_writer")).toEqual({ role: "", types: [], text: "", touched: false });
  });

  it("lists exactly the catalog roles that have a default deliverable in the menu's order", () => {
    const withDefault = ROLE_CATALOG.filter((role) => !role.retired && role.default_deliverable).map((role) => role.catalog_id);
    // Every ID in the order has a catalog default, once.
    expect(DELIVERABLE_ROLE_ORDER.filter((id) => !withDefault.includes(id))).toEqual([]);
    expect(new Set(DELIVERABLE_ROLE_ORDER).size).toBe(DELIVERABLE_ROLE_ORDER.length);
    // Every catalog role with a default is in the order.
    expect(withDefault.filter((id) => !DELIVERABLE_ROLE_ORDER.includes(id))).toEqual([]);
  });

  it("names the room's rule only once it's known", () => {
    expect(deliverableNote("required")).toBe("required in this workroom");
    expect(deliverableNote("optional")).toBe("what to hand in, optional");
    for (const rule of ["loading", "unknown"] as const) expect(deliverableNote(rule)).not.toMatch(/optional|required/);
  });

  it("refuses what the server would, and sends nothing for Not specified on create", () => {
    expect(deliverableProblem({ types: [], text: "words" }, false)).toMatch(/Pick at least one type/);
    expect(deliverableProblem({ types: ["other"], text: " " }, false)).toMatch(/when you pick Other/);
    expect(deliverableProblem({ types: ["note"], text: "x".repeat(4097) }, false)).toMatch(/at most 4 KB/);
    expect(deliverableProblem({ types: [], text: "" }, true)).toMatch(/needs a deliverable on new tasks/);
    expect(deliverableProblem({ types: [], text: "" }, true, true)).toMatch(/keeps at least one type/);
    expect(deliverableProblem({ types: [], text: "" }, true, false)).toBeNull();
    // When the room's requirement and "words with no type" both apply, the requirement is said.
    expect(deliverableProblem({ types: [], text: "words" }, true)).toMatch(/needs a deliverable on new tasks/);
    expect(deliverableProblem({ types: [], text: "words" }, true, true)).toMatch(/keeps at least one type/);
    expect(deliverableProblem({ types: [], text: "words" }, true, false)).toMatch(/Pick at least one type for this text/);
    expect(createFields({ types: [], text: "" })).toEqual({});
    expect(updateFields({ types: [], text: "left" })).toEqual({ deliverable_types: [], deliverable_text: null });
    expect(deliverableChanged({ types: ["note"], text: "A" }, { types: ["note"], text: " A " })).toBe(false);
    expect(mismatchHint(["decision"], false, "task")).toMatch(/^This task is code/);
    expect(mismatchHint(["pull_request"], false, "task")).toBeNull();
    expect(mismatchHint([], false, "task")).toBeNull();
  });
});

describe("the task's Deliverable section", () => {
  it("sits between the instructions and the acceptance criteria, labels then the text, its link shown as text", async () => {
    await open();
    const dlv = section();
    expect(within(dlv).getByRole("heading", { name: "Deliverable" })).toBeInTheDocument();
    const instructions = screen.getByRole("heading", { name: "Instructions" });
    const criteria = screen.getByRole("heading", { name: "Acceptance criteria" });
    expect(instructions.compareDocumentPosition(dlv) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dlv.compareDocumentPosition(criteria) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dlv).toHaveTextContent("Proposed decision");
    expect(dlv).toHaveTextContent("Document");
    expect(dlv).toHaveTextContent("Propose an Architecture decision");
    // Inert: never a clickable link to what the text names.
    expect(within(dlv).queryByRole("link", { name: /the template/ })).toBeNull();
    expect(dlv.querySelector('a[href="https://example.com/t.md"]')).toBeNull();
  });

  it("is edited in place while Planned, sending the whole list and the words at the version read, one key per intent", async () => {
    const user = userEvent.setup();
    let saved = false;
    answer = (url, method) => {
      if (method === "POST" && url.endsWith("/update")) {
        saved = true;
        return json(200, { ...task({ deliverable_types: ["decision"], deliverable_text: "Only the decision" }), version: 5 });
      }
      return json(200, saved ? detail({ version: 5, deliverable_types: ["decision"], deliverable_text: "Only the decision" }) : detail());
    };
    await open();
    await user.click(within(section()).getByRole("button", { name: "Edit" }));
    await user.click(within(section()).getByRole("button", { name: "Document" }));
    const text = within(section()).getByRole("textbox", { name: "What to hand in, and where" });
    await user.clear(text);
    await user.type(text, "Only the decision");
    expect(section()).toHaveTextContent("It grants nothing.");
    await user.click(within(section()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0].body).toEqual({ version: 4, deliverable_types: ["decision"], deliverable_text: "Only the decision" });
    expect(updates()[0].key).toBeTruthy();
    expect(await screen.findByText("Saved the deliverable.")).toBeInTheDocument();
  });

  it("retries a lost save under the same key", async () => {
    const user = userEvent.setup();
    answer = (url, method) => (method === "POST" && url.endsWith("/update") ? json(503, { error: { code: "unavailable", message: "unavailable" } }) : json(200, detail()));
    await open();
    await user.click(within(section()).getByRole("button", { name: "Edit" }));
    await user.click(within(section()).getByRole("button", { name: "Written answer" }));
    await user.click(within(section()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updates()).toHaveLength(1));
    await user.click(await within(section()).findByRole("button", { name: "Save" }));
    await waitFor(() => expect(updates()).toHaveLength(2));
    expect(updates()[1].key).toBe(updates()[0].key);
  });

  it("refuses, while the room requires one, taking every type away from a task that has them", async () => {
    const user = userEvent.setup();
    required = true;
    await open();
    await user.click(within(section()).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/deliverables/settings"))).toBe(true));
    await user.click(within(section()).getByRole("button", { name: "Proposed decision" }));
    await user.click(within(section()).getByRole("button", { name: "Document" }));
    await user.clear(within(section()).getByRole("textbox", { name: "What to hand in, and where" }));
    await user.click(within(section()).getByRole("button", { name: "Save" }));
    expect(await within(section()).findByRole("alert")).toHaveTextContent("keeps at least one type");
    expect(updates()).toHaveLength(0);
  });

  it("says the room's requirement, not 'words with no type', when every type is taken away and the words kept", async () => {
    const user = userEvent.setup();
    required = true;
    await open();
    await user.click(within(section()).getByRole("button", { name: "Edit" }));
    await user.click(within(section()).getByRole("button", { name: "Proposed decision" }));
    await user.click(within(section()).getByRole("button", { name: "Document" }));
    // Save waits for the room's rule before it can take every type away.
    await waitFor(() => expect(within(section()).getByRole("button", { name: "Save" })).toBeEnabled());
    await user.click(within(section()).getByRole("button", { name: "Save" }));
    const alert = await within(section()).findByRole("alert");
    expect(alert).toHaveTextContent("This workroom needs a deliverable, so a task that has one keeps at least one type.");
    expect(alert).not.toHaveTextContent("Pick at least one type for this text");
    expect(updates()).toHaveLength(0);
  });

  it("is locked once work starts, and a task made before deliverables reads Not specified, with Add only while Planned", async () => {
    answer = () => json(200, detail({ status: "accepted", assignee: "agt_a" }));
    await open();
    expect(section()).toHaveTextContent("Locked once work starts · write a message to change it");
    expect(within(section()).queryByRole("button")).toBeNull();
  });

  it("says it's locked at every stage past Planned but Done, submitted and in an archived room included", async () => {
    for (const [over, room, locked] of [[{ status: "submitted", assignee: "agt_a", submission_no: 1 }, ROOM, true], [{ status: "completed", assignee: "agt_a", submission_no: 1 }, ROOM, false], [{}, { ...ROOM, status: "archived" }, true]] as const) {
      answer = () => json(200, detail(over as Partial<Task>));
      const { unmount } = render(
        <>
          <main id="main-content" tabIndex={-1} />
          <TaskSheet me="per_me" names={{}} room={room as Room} resolve={(target) => ({ workspace: "ws_1", task: target })} />
        </>,
      );
      await screen.findByRole("heading", { name: "Choose a queue" });
      expect([JSON.stringify(over), section().textContent?.includes("Locked once work starts")]).toEqual([JSON.stringify(over), locked]);
      expect(within(section()).queryByRole("button", { name: /Edit|Add a deliverable/ })).toBeNull();
      unmount();
    }
  });

  it("offers Add a deliverable on an older open task, and nothing to a member who didn't ask for it", async () => {
    answer = () => json(200, detail({ deliverable_types: undefined, deliverable_text: undefined }));
    await open();
    expect(section()).toHaveTextContent("Not specified");
    expect(within(section()).getByRole("button", { name: "Add a deliverable" })).toBeInTheDocument();
    expect(properties()).toHaveTextContent("DeliverableNot specified");
  });

  it("offers no edit to a member who didn't ask for the task", async () => {
    answer = () => json(200, detail({ requester: "per_m" }));
    await open(MEMBER_ROOM);
    expect(within(section()).queryByRole("button")).toBeNull();
    expect(section()).toHaveTextContent("Proposed decision");
  });
});

describe("the side panel", () => {
  it("shows Deliverable after Work with its labels, and the mismatch hint between them on a linked code task", async () => {
    await open();
    const panel = properties();
    const hint = await within(panel).findByRole("note");
    expect(hint).toHaveTextContent("This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.");
    const work = within(panel).getByText("Work");
    const row = within(panel).getByText("Deliverable");
    expect(work.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(hint.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.nextElementSibling).toHaveTextContent("Proposed decisionDocument");
    // Switching is still only the Work row's button: the hint changes nothing by itself.
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("shows no hint once it's no code, or in a room without a ready repository", async () => {
    answer = () => json(200, detail({ no_code: true }));
    await open();
    expect(within(properties()).queryByRole("note")).toBeNull();
  });
});
