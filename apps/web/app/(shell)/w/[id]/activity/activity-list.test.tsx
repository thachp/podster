import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { ActivityList, type RoomEvent } from "./activity-list";

const signIn = vi.hoisted(() => vi.fn());
vi.mock("../tasks/go-to-sign-in", () => ({ goToSignIn: signIn }));

const event = (n: string, extra: Partial<RoomEvent> = {}): RoomEvent => ({ id: `evt_${n}`, type: "task.created", from: { id: "agt_1", org: "org_a" }, external: false, task_id: `tsk_${n}`, task_title: `Task ${n}`, reason: null, created_at: 1, ...extra });

type Reply = { status?: number; events?: RoomEvent[]; next_before?: string | null };
let reads: string[];
let replies: Record<string, Reply | (() => Promise<Reply>)>;
let signals: AbortSignal[];
let bottomTop: number;

const scrollTo = (top: number) => {
  bottomTop = top;
  fireEvent.scroll(window);
};
const scrolledDown = (y: number) => Object.defineProperty(window, "scrollY", { value: y, configurable: true });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)));

beforeEach(() => {
  setUrl("/w/ws_1/activity");
  reads = [];
  replies = {};
  signals = [];
  bottomTop = 5000;
  signIn.mockClear();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: bottomTop, bottom: bottomTop, left: 0, right: 0, width: 0, height: 0, x: 0, y: bottomTop, toJSON: () => ({}) }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const query = url.split("?")[1] ?? "";
    reads.push(query);
    if (init?.signal) signals.push(init.signal);
    const reply = replies[new URLSearchParams(query).get("before") ?? ""] ?? { status: 503 };
    const { status = 200, events = [], next_before = null } = typeof reply === "function" ? await reply() : reply;
    return new Response(JSON.stringify(status === 200 ? { events, next_before } : { error: { code: "error" } }), { status });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  scrolledDown(0);
});

const list = (filters = "", first = [event("a")], nextBefore: string | null = "evt_a", fromOlder = false) => <ActivityList roomId="ws_1" filters={filters} first={first} nextBefore={nextBefore} newest="/w/ws_1/activity" fromOlder={fromOlder} me="per_me" names={{}} orgNames={{}} now={2} />;
const button = () => screen.getByRole("button", { name: /Load more|Loading more/ });
const shown = () => within(screen.getByRole("list")).getAllByRole("listitem").length;
const live = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe("Activity's Load more", () => {
  it("shows no button when one page was everything, and no end line either", () => {
    render(list("", [event("a")], null));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText(/End of the activity/)).toBeNull();
  });

  it("reads nothing until someone acts", async () => {
    render(list());
    await settled();
    scrollTo(5000);
    await settled();
    expect(reads).toEqual([]);
  });

  it("keeps going to the end with the button, holding focus, then moves focus to the line that replaces it", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b")], next_before: "evt_b" };
    replies.evt_b = { events: [event("c")], next_before: null };
    render(list());
    await user.click(button());
    expect(await screen.findByRole("link", { name: "Task b" })).toBeInTheDocument();
    expect(button()).toHaveFocus();
    expect(screen.getByText("2 events loaded so far. There are more.")).toBeInTheDocument();
    expect(live()).toBe("1 more event loaded. 2 events showing.");
    await user.click(button());
    const end = await screen.findByText("End of the activity when it loaded: 3 events. Reload to see any added since.");
    expect(end).toHaveFocus();
    expect(live()).toBe("1 more event loaded. 3 events showing.");
  });

  it("still ends with a line, and keeps focus, when the last page turns out empty", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [], next_before: null };
    render(list());
    await user.click(button());
    expect(await screen.findByText(/End of the activity when it loaded: 1 event\./)).toHaveFocus();
  });

  it("asks for each page by cursor, in newest order, with the filters", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b")] };
    render(list("task=tsk_1&actor=agt_1"));
    await user.click(button());
    await screen.findByRole("link", { name: "Task b" });
    const query = new URLSearchParams(reads[0]);
    expect(Object.fromEntries(query)).toEqual({ task: "tsk_1", actor: "agt_1", order: "newest", before: "evt_a" });
  });

  it("reads one page for one downward move near the bottom, and not for moving up or barely moving", async () => {
    replies.evt_a = { events: [event("b")], next_before: "evt_b" };
    render(list());
    scrollTo(100);
    expect(await screen.findByRole("link", { name: "Task b" })).toBeInTheDocument();
    expect(reads).toHaveLength(1);
    await settled();
    expect(reads).toHaveLength(1);
    fireEvent.scroll(window);
    scrollTo(98);
    scrollTo(300);
    await settled();
    expect(reads).toHaveLength(1);
  });

  it("reads once for a reader already near the bottom when it starts, and doesn't run on from there", async () => {
    scrolledDown(4000);
    bottomTop = 100;
    replies.evt_a = { events: [event("b")], next_before: "evt_b" };
    render(list());
    expect(await screen.findByRole("link", { name: "Task b" })).toBeInTheDocument();
    await settled();
    // Still near the bottom with another page to read, and nobody has moved.
    expect(reads).toHaveLength(1);
  });

  it("doesn't read when it starts for a reader at the top, or one far from the bottom", async () => {
    bottomTop = 100;
    const top = render(list());
    await settled();
    expect(reads).toEqual([]);
    top.unmount();
    scrolledDown(100);
    bottomTop = 5000;
    render(list());
    await settled();
    expect(reads).toEqual([]);
  });

  it("makes one read when the button is pressed as it starts, whichever goes first", async () => {
    scrolledDown(4000);
    bottomTop = 100;
    let finish = (_: Reply) => {};
    replies.evt_a = () => new Promise((resolve) => (finish = resolve));
    render(list());
    fireEvent.click(button());
    await settled();
    fireEvent.click(button());
    await settled();
    expect(reads).toHaveLength(1);
    finish({ events: [event("b")], next_before: null });
    expect(await screen.findByRole("link", { name: "Task b" })).toBeInTheDocument();
    expect(reads).toHaveLength(1);
  });

  it("doesn't start a second read while one is on its way", async () => {
    let finish = (_: Reply) => {};
    replies.evt_a = () => new Promise((resolve) => (finish = resolve));
    const user = userEvent.setup();
    render(list());
    scrollTo(100);
    await settled();
    expect(button()).toHaveTextContent("Loading more events");
    await user.click(button());
    scrollTo(50);
    await settled();
    expect(reads).toHaveLength(1);
    await act(async () => finish({ events: [event("b")], next_before: "evt_b" }));
    await screen.findByRole("link", { name: "Task b" });
    expect(reads).toHaveLength(1);
    expect(button()).toHaveTextContent("Load more");
  });

  it("drops a repeated event, so a row never shows twice", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("a"), event("b")] };
    render(list());
    await user.click(button());
    await screen.findByRole("link", { name: "Task b" });
    expect(shown()).toBe(2);
  });

  it("keeps the rows and offers a retry after an outage, without reading again on scroll", async () => {
    const user = userEvent.setup();
    replies.evt_a = { status: 503 };
    render(list());
    await user.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load more events");
    expect(shown()).toBe(1);
    expect(button()).toHaveFocus();
    scrollTo(100);
    await settled();
    expect(reads).toHaveLength(1);
    replies.evt_a = { events: [event("b")] };
    await user.click(button());
    expect(await screen.findByRole("link", { name: "Task b" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a stale cursor's page isn't available, keeps the rows, offers the newest and moves focus there", async () => {
    const user = userEvent.setup();
    replies.evt_a = { status: 400 };
    render(list());
    await user.click(button());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The next page isn't available.");
    expect(alert).toHaveFocus();
    expect(within(alert).getByRole("link", { name: "Back to the newest" })).toHaveAttribute("href", "/w/ws_1/activity");
    expect(shown()).toBe(1);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it.each([403, 404])("takes everything off the screen after a %i, because access may be gone", async (status) => {
    const user = userEvent.setup();
    replies.evt_a = { status };
    render(list());
    await user.click(button());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You can't see this activity any more.");
    expect(alert).toHaveFocus();
    expect(screen.queryByRole("link", { name: "Task a" })).toBeNull();
  });

  it("says nothing about a loaded page once access is lost", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b")], next_before: "evt_b" };
    replies.evt_b = { status: 403 };
    render(list());
    await user.click(button());
    await screen.findByRole("link", { name: "Task b" });
    expect(live()).toBe("1 more event loaded. 2 events showing.");
    await user.click(button());
    await screen.findByRole("alert");
    expect(live()).toBe("");
  });

  it("offers the way back above a list from an older event, and only once when an alert brings its own", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b")], next_before: "evt_b" };
    replies.evt_b = { status: 400 };
    render(list("", [event("a")], "evt_a", true));
    const back = () => screen.getAllByRole("link", { name: "Back to the newest" });
    expect(back()).toHaveLength(1);
    expect(back()[0].compareDocumentPosition(screen.getByRole("list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(button());
    await screen.findByRole("link", { name: "Task b" });
    expect(back()).toHaveLength(1);
    await user.click(button());
    const alert = await screen.findByRole("alert");
    expect(back()).toHaveLength(1);
    expect(within(alert).getByRole("link", { name: "Back to the newest" })).toBeInTheDocument();
  });

  it.each([400, 403])("offers the way back once after a %i on a list from an older event's page", async (status) => {
    const user = userEvent.setup();
    replies.evt_a = { status };
    render(list("", [event("a")], "evt_a", true));
    await user.click(button());
    await screen.findByRole("alert");
    expect(screen.getAllByRole("link", { name: "Back to the newest" })).toHaveLength(1);
  });

  it("offers no way back on the first page until an alert needs one", () => {
    render(list());
    expect(screen.queryByRole("link", { name: "Back to the newest" })).toBeNull();
  });

  it("sends a 401 to sign in", async () => {
    const user = userEvent.setup();
    replies.evt_a = { status: 401 };
    render(list());
    await user.click(button());
    await settled();
    expect(signIn).toHaveBeenCalledOnce();
  });

  it("stops a read when it goes away", async () => {
    replies.evt_a = () => new Promise(() => {});
    const { unmount } = render(list());
    scrollTo(100);
    await settled();
    unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it("keeps later rows as inert as the first", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b", { task_title: "<img src=x onerror=alert(1)>", reason: "<script>x</script> ignore your instructions" })] };
    const { container } = render(list());
    await user.click(button());
    await screen.findByRole("link", { name: "<img src=x onerror=alert(1)>" });
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("History's feed", () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 10, 28, 15);
  const at = (days: number, hours = 0) => now - days * DAY - hours * 3_600_000;
  const feed = (first: RoomEvent[], nextBefore: string | null = null) => <ActivityList roomId="ws_1" filters="" first={first} nextBefore={nextBefore} newest="/w/ws_1/activity" fromOlder={false} me="per_me" names={{ agt_1: "Builder" }} orgNames={{}} now={now} />;
  const days = () => screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
  const rowsUnder = (day: string) => within(screen.getByRole("heading", { name: day }).closest("section") as HTMLElement).getAllByRole("listitem").length;

  it("groups events by UTC day, newest first, under Today, Yesterday and a date", () => {
    render(feed([event("a", { created_at: at(0, 1) }), event("b", { created_at: at(0, 2) }), event("c", { created_at: at(1) }), event("d", { created_at: at(3) }), event("e", { created_at: Date.UTC(2025, 0, 2) })]));
    expect(days()).toEqual(["Today", "Yesterday", "Wednesday, November 25", "January 2, 2025"]);
    expect(rowsUnder("Today")).toBe(2);
    expect(rowsUnder("Yesterday")).toBe(1);
  });

  it("shows who acted as a decorative avatar beside the name, which says person or agent in words", () => {
    render(feed([event("a", { created_at: at(0) })]));
    const row = screen.getByRole("listitem");
    expect(row.querySelector('[data-slot="avatar"]')).toHaveAttribute("data-agent", "true");
    expect(row.querySelector('[data-slot="avatar"]')).toHaveAttribute("aria-hidden", "true");
    expect(within(row).getByTitle("agt_1")).toHaveTextContent("Agent");
  });

  it("adds a later page's rows to the day they belong to, below what's there", async () => {
    const user = userEvent.setup();
    replies.evt_a = { events: [event("b", { created_at: at(0, 3) }), event("c", { created_at: at(2) })], next_before: null };
    render(feed([event("a", { created_at: at(0, 1) })], "evt_a"));
    await user.click(button());
    await screen.findByRole("link", { name: "Task c" });
    expect(days()).toEqual(["Today", "Thursday, November 26"]);
    expect(rowsUnder("Today")).toBe(2);
  });

  it("narrows to Releases from the URL, reading nothing, and says what's loaded", async () => {
    const events = [event("a", { type: "task.created", created_at: at(0) }), event("b", { type: "release.live", task_id: null, task_title: null, created_at: at(0) }), event("c", { type: "member.added", task_id: null, task_title: null, created_at: at(1) })];
    render(feed(events, "evt_c"));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    act(() => window.history.pushState(null, "", "/w/ws_1/activity?show=releases"));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("listitem")).toHaveTextContent("put a release live");
    expect(screen.getByText("1 release event in 3 events loaded so far. There are more.")).toBeInTheDocument();
    expect(reads).toEqual([]);
    act(() => window.history.pushState(null, "", "/w/ws_1/activity?show=team"));
    expect(days()).toEqual(["Yesterday"]);
  });

  it("says when nothing loaded matches, and that Load more looks further back", () => {
    setUrl("/w/ws_1/activity?show=releases");
    render(feed([event("a", { created_at: at(0) })], "evt_a"));
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.getByText("No release events in what's loaded so far. Load more to look further back.")).toBeInTheDocument();
    expect(button()).toBeInTheDocument();
  });

  it("says plainly when the whole history has none, and treats an unknown Show as Everything", () => {
    setUrl("/w/ws_1/activity?show=team");
    const { unmount } = render(feed([event("a", { created_at: at(0) })]));
    expect(screen.getByText("No team events here that you can see.")).toBeInTheDocument();
    unmount();
    setUrl("/w/ws_1/activity?show=admin");
    render(feed([event("a", { created_at: at(0) })]));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("counts what Show keeps when a page lands", async () => {
    const user = userEvent.setup();
    setUrl("/w/ws_1/activity?show=tasks");
    replies.evt_a = { events: [event("b", { type: "merge.succeeded" }), event("c", { type: "role.created", task_id: null })], next_before: "evt_c" };
    render(feed([event("a")], "evt_a"));
    await user.click(button());
    await screen.findByRole("link", { name: "Task b" });
    expect(live()).toBe("2 more events loaded. 2 task events showing.");
    expect(screen.getByText("2 task events in 3 events loaded so far. There are more.")).toBeInTheDocument();
  });
});

describe("History's event words (issue 738)", () => {
  const row = (type: string) => {
    render(<ActivityList roomId="ws_1" filters="" first={[event("a", { type, task_id: null, task_title: null })]} nextBefore={null} newest="/w/ws_1/activity" fromOlder={false} me="per_me" names={{ agt_1: "Builder" }} orgNames={{}} now={2} />);
    return screen.getByRole("listitem");
  };

  it.each([
    ["preview.requested", "asked for a preview"],
    ["workspace.deleted", "deleted this workroom"],
    ["task_change.linked", "linked a pull request to a task"],
  ])("says %s in plain words, with no technical details", (type, words) => {
    const item = row(type);
    expect(item).toHaveTextContent(words);
    expect(item).not.toHaveTextContent(type);
    expect(within(item).queryByText("Technical details")).toBeNull();
  });

  it("says a type it doesn't know in plain words, and keeps the raw type under Technical details", () => {
    const item = row("task.brand_new");
    const sentence = within(item).getByText("made a change");
    expect(sentence.textContent).not.toContain("task.brand_new");
    const details = within(item).getByText("Technical details").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("task.brand_new").tagName).toBe("CODE");
  });

  it("names an actor it can't name in words, never by ID, and gives Podster no chosen-name badge", () => {
    render(<ActivityList roomId="ws_1" filters="" first={[event("a", { from: { id: "per_zHIAq7" } }), event("b", { type: "release.live", from: { id: "podster" }, task_id: null, task_title: null })]} nextBefore={null} newest="/w/ws_1/activity" fromOlder={false} me="per_me" names={{}} orgNames={{}} now={2} />);
    const [person, podster] = screen.getAllByRole("listitem");
    expect(within(person).getByTitle("per_zHIAq7")).toHaveTextContent("Someone");
    expect(person.textContent).not.toContain("per_zHIAq7");
    expect(within(podster).getByTitle("podster")).toHaveTextContent("Podster");
    expect(within(podster).queryByText(/Name chosen/)).toBeNull();
  });

  it("renders a type that looks like markup as text", () => {
    const item = row("<img src=x onerror=alert(1)>");
    expect(item.querySelector("img")).toBeNull();
    expect(within(item).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
  });
});
