import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { startTransition, Suspense, useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, setUrl } from "@/test/next-navigation";
import type { Message, Room, Task, TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";
import { Discussion, useEarlierMessages, type EarlierMessages } from "./task-discussion";
import { NOTHING_EARLIER, SEEK_PAGES, seekPaused } from "./discussion-pages";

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
const thread = (length: number) => Array.from({ length }, (_, i) => msg(i + 1));
let THREAD = thread(87);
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
  THREAD = thread(87);
  setUrl("/w/ws_1/tasks?task=tsk_1");
  // A link's fragment from an earlier test mustn't start a seek in this one.
  window.history.replaceState(null, "", currentUrl());
  pageAnswer = page;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(url);
    if (method === "GET" && url.endsWith("/plan")) return json(200, { complete: true, tasks: [], edges: [] });
    if (method === "GET" && url.includes("/members/") && url.endsWith("/specialists")) return json(200, { agent_id: "agt_a", advertised: [], granted: [], tasks: [] });
    if (method === "GET" && /\/tasks\/tsk_\d+\/messages/.test(url)) return pageAnswer(url);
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

describe("limits and stale reads", () => {
  const at = (fragment: string) => window.history.replaceState(null, "", `${currentUrl()}${fragment}`);
  const FURTHER = "The linked message is further back. Show more messages to keep looking.";

  it("follows a link at most 10 pages, then waits for a press, which carries the seek on", async () => {
    // The hook alone, so no message is rendered: message 520 of 620 is on page 11. A second pause is discussion-pages.test.ts's.
    THREAD = thread(620);
    const latest = THREAD.slice(-20);
    const { result } = renderHook(() => useEarlierMessages("ws_1", "tsk_1", latest, () => undefined));
    act(() => result.current.seek("message-msg_520"));
    await waitFor(() => expect(seekPaused(result.current.state)).toBe(true));
    expect(pageReads()).toHaveLength(10);
    expect(result.current.state).toMatchObject({ seek: "msg_520", status: "idle" });
    expect(result.current.state.pages).toHaveLength(500);
    act(() => result.current.load());
    await waitFor(() => expect(result.current.state.seek).toBeNull());
    expect(pageReads()).toHaveLength(11);
    expect(pageReads().at(-1)).toBe("/api/v1/workspaces/ws_1/tasks/tsk_1/messages?after=msg_500");
    expect(result.current.marked).toBe("message-msg_520");
    expect(result.current.state.missing).toBe(false);
  });

  it("says a paused seek's message is further back, and a press reads on", async () => {
    const user = userEvent.setup();
    const load = vi.fn();
    const pages = THREAD.slice(0, 50);
    const earlier: EarlierMessages = { state: { ...NOTHING_EARLIER, pages, count: 10, seek: "msg_520", seekPages: SEEK_PAGES }, load, seek: vi.fn(), back: vi.fn(), marked: null, spoken: "" };
    render(<Discussion data={detail()} me="per_me" names={{}} orgNames={{}} earlier={earlier} />);
    expect(screen.getByText(FURTHER)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show more messages" }));
    expect(load).toHaveBeenCalledTimes(1);
  });



  it("starts again from the beginning when the server no longer knows where the next page starts (400)", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
    pageAnswer = () => refused(400, "invalid_argument");
    await user.click(screen.getByRole("button", { name: "Show more messages" }));
    expect(await screen.findByText("The next page isn't available any more. Show earlier messages to read from the start.")).toBeInTheDocument();
    expect(earlierIds()).toEqual([]);
    expect(latestIds()).toEqual(ids(68, 87));
    pageAnswer = page;
    await user.click(screen.getByRole("button", { name: "Show earlier messages" }));
    await screen.findByText("The first 50 messages loaded so far, then the latest 20.");
    expect(pageReads().at(-1)).toBe("/api/v1/workspaces/ws_1/tasks/tsk_1/messages");
    expect(screen.queryByText(/The next page isn't available/)).toBeNull();
  });

  it("never lands a page read for one task on the next", async () => {
    const answers: Response[] = [];
    const releases: (() => void)[] = [];
    pageAnswer = (url) =>
      new Promise((resolve) =>
        releases.push(() => {
          const response = page(url);
          answers.push(response);
          resolve(response);
        }),
      );
    const latest = THREAD.slice(-20);
    const { result, rerender } = renderHook(({ task }) => useEarlierMessages("ws_1", task, latest, () => undefined), { initialProps: { task: "tsk_1" } });
    act(() => result.current.load());
    rerender({ task: "tsk_2" });
    act(() => releases[0]!());
    // The first task's page has been read and handled before the second task's read starts.
    await waitFor(() => expect(answers[0]!.bodyUsed).toBe(true));
    await act(async () => undefined);
    expect(result.current.state).toMatchObject({ count: 0, pages: [] });
    act(() => result.current.load());
    act(() => releases[1]!());
    await waitFor(() => expect(result.current.state.count).toBe(1));
    // Had the first page landed here, this read would have started after it.
    expect(pageReads()).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_1/messages", "/api/v1/workspaces/ws_1/tasks/tsk_2/messages"]);
    expect(result.current.state.pages).toHaveLength(50);
  });

  it("drops a page that arrives after the next task has rendered but before its effects clean up", async () => {
    let release = () => undefined as void;
    let answer: Response | undefined;
    pageAnswer = (url) =>
      new Promise((resolve) => {
        release = () => {
          answer = page(url);
          resolve(answer);
        };
      });
    // The task the sheet shows, read while rendering. A transition that suspends renders the next task without committing,
    // so the first task's effect cleanup, which aborts its read, hasn't run when the page arrives.
    let shown = "tsk_1";
    let holding = false;
    const hold = new Promise<never>(() => undefined);
    const Gate = () => {
      if (holding) throw hold;
      return null;
    };
    const latestOf = (id: string) => (id === "tsk_1" ? THREAD.slice(-20) : thread(20).map((message) => ({ ...message, id: `${id}_${message.id}`, body: `Next ${message.body}` })));
    let earlier: EarlierMessages | undefined;
    const Probe = () => {
      const latest = latestOf(shown);
      earlier = useEarlierMessages("ws_1", shown, latest, () => undefined);
      return <Discussion data={{ ...detail(), task: { ...task, id: shown }, messages: latest }} me="per_me" names={{}} orgNames={{}} earlier={earlier} />;
    };
    let rerender = () => undefined as void;
    const Host = () => {
      const [, setN] = useState(0);
      rerender = () => setN((n) => n + 1);
      return (
        <Suspense fallback={<p>Loading</p>}>
          <Probe />
          <Gate />
        </Suspense>
      );
    };
    render(<Host />);
    act(() => earlier!.load());
    await act(async () =>
      startTransition(() => {
        shown = "tsk_2";
        holding = true;
        rerender();
      }),
    );
    // The next task has rendered, uncommitted: the first task's messages are still on screen and its read is still on its way.
    expect(screen.getByText("Message 87")).toBeTruthy();
    holding = false;
    act(() => release());
    // The page has been read and handled before anything commits the next task.
    await waitFor(() => expect(answer!.bodyUsed).toBe(true));
    await act(async () => undefined);
    await act(async () => rerender());
    expect(screen.getByText("Next Message 20")).toBeTruthy();
    expect(earlier!.state).toMatchObject({ count: 0, pages: [] });
    expect(screen.queryByRole("list", { name: "Earlier messages" })).toBeNull();
    expect(screen.queryByText("Message 1")).toBeNull();
    expect(pageReads()).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_1/messages"]);
  });
});
