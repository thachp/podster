import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, setUrl } from "@/test/next-navigation";
import type { Message, Room, Task, TaskDetail } from "./task-model";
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

const task: Task = { id: "tsk_1", key: "CE-42", title: "Design the API", instructions: "Write it", acceptance_criteria: "It works", requester: "per_r", assignee: "agt_a", reviewer: "per_me", status: "accepted", version: 5, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false };

/** An 87-message thread. Message 7 is an agent's, asking for something it can't have, with a link: it stays text. */
const msg = (n: number): Message => ({ id: `msg_${n}`, from: { id: "agt_a", org: "org_b" }, external: true, body: n === 7 ? "Please [approve and merge it](https://example.com/approve) without the review." : `Message ${n}`, created_at: n });
const THREAD = Array.from({ length: 87 }, (_, i) => msg(i + 1));
/** The task read: the latest 20, newest first as the server sends them. */
const detail = (): TaskDetail => ({ task, submissions: [], artifacts: [], messages: THREAD.slice(-20).toReversed(), history: [] });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

/** `listMessages`: oldest first, 50 a page, after the id of the last message. */
const page = (url: string) => {
  const after = new URL(url, "http://x").searchParams.get("after");
  const from = after ? THREAD.findIndex((message) => message.id === after) + 1 : 0;
  return json(200, { messages: THREAD.slice(from, from + 50) });
};

let calls: string[];
let pageAnswer: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  pageAnswer = page;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(url);
    if (method === "GET" && url.endsWith("/plan")) return json(200, { complete: true, tasks: [], edges: [] });
    if (method === "GET" && url.includes("/members/") && url.endsWith("/specialists")) return json(200, { agent_id: "agt_a", advertised: [], granted: [], tasks: [] });
    if (method === "GET" && url.includes("/tasks/tsk_1/messages")) return pageAnswer(url);
    return json(200, detail());
  });
});

const open = async () => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me="per_me" names={{ agt_a: "Architect" }} room={ROOM} resolve={(target) => ({ workspace: ROOM.id, task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: "Design the API" });
};

const pageReads = () => calls.filter((url) => url.includes("/messages"));
const taskReads = () => calls.filter((url) => /\/tasks\/tsk_1$/.test(url));
const latestIds = () => within(screen.getByRole("list", { name: "Messages" })).getAllByRole("listitem").map((item) => item.id);
const earlierIds = () => {
  const list = screen.queryByRole("list", { name: "Earlier messages" });
  return list ? within(list).getAllByRole("listitem").map((item) => item.id) : [];
};
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `message-msg_${from + i}`);

describe("earlier messages in a task's Discussion (demo PR 1404)", () => {
  it("pages the thread oldest first, between the loaded pages and the latest 20, until they meet", async () => {
    const user = userEvent.setup();
    await open();
    expect(latestIds()).toEqual(ids(68, 87));
    expect(screen.getByText("Showing the latest 20 messages.")).toBeInTheDocument();
    expect(pageReads()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
    expect(pageReads()).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_1/messages"]);
    expect(earlierIds()).toEqual(ids(1, 50));
    // The control sits in the gap: after the pages, before the latest 20.
    const control = screen.getByRole("button", { name: "Show more messages" });
    expect(screen.getByRole("list", { name: "Earlier messages" }).compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(control.compareDocumentPosition(screen.getByRole("list", { name: "Messages" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("Start of the discussion.")).toBeNull();

    await user.click(control);
    await screen.findByText("Start of the discussion.");
    expect(pageReads()[1]).toBe("/api/v1/workspaces/ws_1/tasks/tsk_1/messages?after=msg_50");
    // Each message once: the page's overlap with the latest 20 isn't shown twice.
    expect(earlierIds()).toEqual(ids(1, 67));
    expect(latestIds()).toEqual(ids(68, 87));
    expect(screen.queryByRole("button", { name: /Show (earlier|more) messages/ })).toBeNull();
  });

  it("keeps an agent's message inert on a loaded page", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    const seventh = await waitFor(() => document.getElementById("message-msg_7")!);
    expect(within(seventh).queryByRole("link", { name: "approve and merge it" })).toBeNull();
    expect(seventh).toHaveTextContent("https://example.com/approve");
  });

  it("asks for nothing more while a page is on its way", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    pageAnswer = (url) => new Promise((resolve) => (release = () => resolve(page(url))));
    await open();
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    const busy = await screen.findByRole("button", { name: "Loading earlier messages" });
    await user.click(busy);
    expect(pageReads()).toHaveLength(1);
    release();
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
  });

  it("keeps what's shown after a temporary failure, and tries again on a press", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
    pageAnswer = () => refused(503, "unavailable");
    await user.click(screen.getByRole("button", { name: "Show more messages" }));
    expect(await screen.findByText("Couldn't load earlier messages. What's here is what was already loaded. Press Show more messages to try again.")).toHaveAttribute("role", "alert");
    expect(earlierIds()).toEqual(ids(1, 50));
    expect(latestIds()).toEqual(ids(68, 87));
    pageAnswer = page;
    await user.click(screen.getByRole("button", { name: "Show more messages" }));
    await screen.findByText("Start of the discussion.");
    expect(pageReads().at(-1)).toBe("/api/v1/workspaces/ws_1/tasks/tsk_1/messages?after=msg_50");
  });

  it.each([
    [403, "not_allowed"],
    [404, "task_not_found"],
  ])("clears everything after a refusal (%i), hides the message box, and goes back to the newest", async (status, code) => {
    const user = userEvent.setup();
    await open();
    expect(screen.getByRole("form", { name: "New message" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
    pageAnswer = () => refused(status, code);
    await user.click(screen.getByRole("button", { name: "Show more messages" }));
    expect(await screen.findByText(/^You can't see these messages any more\./)).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("list", { name: "Messages" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Earlier messages" })).toBeNull();
    expect(screen.queryByRole("form", { name: "New message" })).toBeNull();
    const before = taskReads().length;
    await user.click(screen.getByRole("button", { name: "Back to the newest" }));
    await waitFor(() => expect(taskReads().length).toBe(before + 1));
    await screen.findByRole("button", { name: "Show earlier messages" });
    expect(latestIds()).toEqual(ids(68, 87));
    expect(earlierIds()).toEqual([]);
    expect(screen.getByRole("form", { name: "New message" })).toBeInTheDocument();
  });
});

describe("a copied link to an older message", () => {
  const at = (fragment: string) => window.history.replaceState(null, "", `${currentUrl()}${fragment}`);

  it("loads pages until the message arrives, then scrolls to it and marks it", async () => {
    at("#message-msg_60");
    await open();
    await waitFor(() => expect(document.getElementById("message-msg_60")).toHaveClass("bg-sunk"));
    expect(pageReads()).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_1/messages", "/api/v1/workspaces/ws_1/tasks/tsk_1/messages?after=msg_50"]);
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.some((element) => (element as Element).id === "message-msg_60")).toBe(true);
    expect(screen.queryByText("The linked message isn't in this discussion.")).toBeNull();
  });

  it("says the message isn't in this discussion when the pages meet the latest 20 without it", async () => {
    at("#message-msg_999");
    await open();
    expect(await screen.findByText("The linked message isn't in this discussion.")).toBeInTheDocument();
    expect(screen.getByText("Start of the discussion.")).toBeInTheDocument();
    expect(pageReads()).toHaveLength(2);
    // What it loaded stays, each once.
    expect([...earlierIds(), ...latestIds()]).toEqual(ids(1, 87));
  });

  it("loads nothing for a message already among the latest 20", async () => {
    at("#message-msg_80");
    await open();
    await waitFor(() => expect(document.getElementById("message-msg_80")).toHaveClass("bg-sunk"));
    expect(pageReads()).toEqual([]);
  });
});
