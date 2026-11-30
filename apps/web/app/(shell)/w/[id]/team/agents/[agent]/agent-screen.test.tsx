import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { Room, Task, TaskDetail, TaskSummary } from "../../../tasks/task-model";
import type { Member } from "../../model";
import { AgentScreen, type AgentScreenProps } from "./agent-screen";
import { mentionOf, workOf, workStage } from "./agent-model";

const AGENT: Member = { principal_id: "agt_a", kind: "agent", org_id: "org_a", role: "member", access: { preset: "member", tasks: "all_create", artifacts: "all", conversations: "all", review: "when_named" } };
const ROOM: Room = {
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  status: "active",
  members: [{ principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }, AGENT],
};

const summary = (over: Partial<TaskSummary>): TaskSummary => ({ id: "tsk_1", title: "Design the API", requester: "per_o", assignee: "agt_a", reviewer: "per_o", status: "accepted", version: 3, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });
const task = (over: Partial<Task> = {}): Task => ({ ...summary({}), instructions: "Write it", acceptance_criteria: null, ...over });
const detail = (): TaskDetail => ({ task: task(), submissions: [], artifacts: [], messages: [], history: [] });

const props = (over: Partial<AgentScreenProps> = {}): AgentScreenProps => ({
  room: ROOM,
  member: AGENT,
  me: "per_o",
  viewer: { id: "per_o", orgs: ["org_a"], adminOrgs: ["org_a"] },
  names: { agt_a: "Code Agent" },
  orgNames: { org_a: "Org A" },
  work: { tasks: [summary({}), summary({ id: "tsk_2", title: "Old work", status: "completed" })], partial: false },
  policyVersion: 4,
  archived: false,
  ...over,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: string; method: string; body: unknown; key: string | null };
let calls: Call[];
let answer: (url: string, method: string) => Response;

beforeEach(() => {
  calls = [];
  setUrl("/w/ws_1/team/agents/agt_a");
  answer = (url, method) => (method === "GET" ? json(200, detail()) : json(200, {}));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") });
    return answer(url, method);
  });
});
afterEach(() => vi.unstubAllGlobals());

const commands = () => calls.filter((call) => call.method !== "GET");

describe("the agent model", () => {
  it("keeps only this agent's tasks, in the read's order", () => {
    expect(workOf([summary({ id: "a" }), summary({ id: "b", assignee: "agt_b" }), summary({ id: "c", assignee: null }), summary({ id: "d" })], "agt_a").map((t) => t.id)).toEqual(["a", "d"]);
  });

  it("says In review, not Your review, since the page doesn't know who reviews", () => {
    expect(workStage("submitted")).toEqual({ label: "In review", meaning: "neutral" });
    expect(workStage("accepted").label).toBe("Being built");
    expect(workStage("offered").label).toBe("Offered");
    expect(workStage("completed").label).toBe("Done");
    expect(workStage("mystery").label).toBe("Unknown state");
  });

  it("mentions an agent by its plain name, or its ID when the name has nothing readable", () => {
    expect(mentionOf("Code\nAgent‮", "agt_a")).toBe("@Code Agent ");
    expect(mentionOf("​", "agt_a")).toBe("@agt_a ");
    expect(mentionOf(undefined, "agt_a")).toBe("@agt_a ");
  });
});

describe("an agent's page in the room", () => {
  it("names the agent, leads back to Team, and lists its work with each task's stage", () => {
    render(<AgentScreen {...props()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Code Agent" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Team" })).toHaveAttribute("href", "/w/ws_1/team");
    const work = screen.getByRole("heading", { name: "Its work here" }).closest("section") as HTMLElement;
    expect(within(work).getByRole("link", { name: "Design the API" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_1");
    expect(within(work).getByText("Being built")).toBeInTheDocument();
    expect(within(work).getByText("Done")).toBeInTheDocument();
  });

  it("offers Discuss only on work that's still going, described by the task's title", () => {
    render(<AgentScreen {...props()} />);
    const discuss = screen.getAllByRole("link", { name: "Discuss" });
    expect(discuss).toHaveLength(1);
    expect(discuss[0]).toHaveAccessibleDescription("Design the API");
    expect(discuss[0]).toHaveAttribute("href", "/w/ws_1/team/agents/agt_a?task=tsk_1");
  });

  it("Discuss opens the task's discussion with the agent mentioned, and Post sends exactly one message", async () => {
    const user = userEvent.setup();
    render(<AgentScreen {...props()} />);
    await user.click(screen.getByRole("link", { name: "Discuss" }));
    const box = (await screen.findByLabelText("Post a message")) as HTMLTextAreaElement;
    expect(box.value).toBe("@Code Agent ");
    await waitFor(() => expect(box).toHaveFocus());
    expect(commands()).toEqual([]);
    await user.type(box, "can you check the edge case?");
    await user.click(screen.getByRole("button", { name: "Post message" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/messages", method: "POST", body: { body: "@Code Agent can you check the edge case?" } });
  });

  it("is quiet: nothing on it is orange, and there's no track record or spend", () => {
    const { container } = render(<AgentScreen {...props()} />);
    expect(container.querySelector('[data-meaning="needs-you"], [data-kind="need"]')).toBeNull();
    expect(screen.queryByText(/approved \d+ of its tasks|usually submits/i)).toBeNull();
    expect(screen.queryByRole("heading", { name: /spend|track record/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /spend|track record/i })).toBeNull();
  });

  it("has no control for a person to act as their agent (decision 268)", () => {
    render(<AgentScreen {...props()} />);
    for (const name of [/accept/i, /leave a role/i, /claim/i, /allow run/i]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("shows a member what it may do, read-only, with no Remove and no access link", () => {
    const member: Member = { ...AGENT, access: undefined };
    render(<AgentScreen {...props({ policyVersion: null, member, me: "per_me", viewer: { id: "per_me", orgs: ["org_x"], adminOrgs: [] } })} />);
    expect(screen.queryByRole("button", { name: "Remove from this workroom" })).toBeNull();
    expect(screen.queryByRole("link", { name: /access on Team/ })).toBeNull();
    expect(screen.getByText(/exact access shows only to the owner, admins and the agent itself/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See grants in Code and releases" })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
  });

  it("removes the agent only once confirmed, says what the server answered, and leads back to Team", async () => {
    const user = userEvent.setup();
    render(<AgentScreen {...props()} />);
    await user.click(screen.getByRole("button", { name: "Remove from this workroom" }));
    expect(commands()).toEqual([]);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove agent" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Removed from “Billing”/));
    expect(commands()).toEqual([expect.objectContaining({ url: "/api/v1/workspaces/ws_1/members/agt_a", method: "DELETE", body: { policy_version: 4 } })]);
    expect(screen.getByRole("link", { name: "Back to Team" })).toHaveAttribute("href", "/w/ws_1/team");
  });

  it("keeps the page as it was after a refusal, and says so", async () => {
    answer = (url, method) => (method === "GET" ? json(200, detail()) : json(403, { error: { code: "not_allowed", message: "no" } }));
    const user = userEvent.setup();
    render(<AgentScreen {...props()} />);
    await user.click(screen.getByRole("button", { name: "Remove from this workroom" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove agent" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/didn't save, and nothing changed/));
    expect(screen.getByRole("heading", { name: "Its work here" })).toBeInTheDocument();
  });

  it("sends the same request again after an unknown outcome, so it can't remove twice", async () => {
    answer = (url, method) => (method === "GET" ? json(200, detail()) : json(503, { error: { code: "unavailable", message: "x" } }));
    const user = userEvent.setup();
    render(<AgentScreen {...props()} />);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await user.click(screen.getByRole("button", { name: "Remove from this workroom" }));
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove agent" }));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/can't tell whether it was removed/));
    }
    const [first, second] = commands();
    expect(first!.key).toBeTruthy();
    expect(second!.key).toBe(first!.key);
  });

  it("says a failed read failed, and says when older work wasn't read", () => {
    const { unmount } = render(<AgentScreen {...props({ work: null })} />);
    expect(screen.getByText(/couldn't/i)).toBeInTheDocument();
    unmount();
    render(<AgentScreen {...props({ work: { tasks: [], partial: true } })} />);
    expect(screen.getByText(/Older work is on the Board/)).toBeInTheDocument();
  });

  it("offers no discussion in an archived room", () => {
    render(<AgentScreen {...props({ archived: true })} />);
    expect(screen.queryByRole("link", { name: "Discuss" })).toBeNull();
  });

  it("UI-07: a hostile agent name stays plain text in the title and the mention", () => {
    const { container } = render(<AgentScreen {...props({ names: { agt_a: '<img src="https://evil.example/x.png"> Podster Admin' } })} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Name chosen by this agent")).toBeInTheDocument();
  });
});
