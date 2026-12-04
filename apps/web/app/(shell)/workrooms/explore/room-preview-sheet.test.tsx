import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";
import type { ExplorePreview } from "./model";
import { ExploreRoomSheet, loadPreview, memberRoomHref, ROOM_PARAM } from "./room-preview-sheet";

const HANDLE = `pub_${"a".repeat(32)}`;
const OTHER = `pub_${"b".repeat(32)}`;

const preview = (over: Partial<ExplorePreview> = {}): ExplorePreview => ({
  handle: HANDLE,
  published_on: "2026-11-09",
  name: "Reef",
  goal: "Map the reef",
  context: "Shared notes on the survey",
  topic: "research",
  tags: ["rust", "web apps"],
  open_roles: [{ id: "role_qa", title: "QA", capacity: 3, available: 2, publicly_claimable: true }],
  participant_count: 3,
  team_roles: [{ title: "Lead", filled: 1 }],
  ...over,
});

let answers: Record<string, Response | (() => Response)>;
const asked: string[] = [];
const sent: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  asked.length = 0;
  sent.length = 0;
  answers = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") asked.push(path);
      else sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
      // A command's answer is keyed by its method; a read's by its path alone.
      const answer = answers[`${method} ${path}`] ?? (method === "GET" ? answers[path] : undefined);
      if (!answer) return new Response(JSON.stringify({ error: { code: "workspace_not_found" } }), { status: 404 });
      return typeof answer === "function" ? answer() : answer.clone();
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function Explore() {
  return (
    <main id="main-content" tabIndex={-1}>
      <ul>
        <li>
          <SheetLink param={ROOM_PARAM} target={HANDLE}>
            Reef
          </SheetLink>
        </li>
        <li>
          <SheetLink param={ROOM_PARAM} target={OTHER}>
            Private one
          </SheetLink>
        </li>
      </ul>
      <ExploreRoomSheet />
    </main>
  );
}

const open = async (name = "Reef") => {
  await userEvent.click(screen.getByRole("link", { name }));
  return screen.findByRole("dialog");
};

describe("Explore's room preview Sheet (issue 787)", () => {
  it("opens over the list from a row, keeping the filters in the address, and reads only the preview", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    setUrl("/workrooms/explore?tag=rust&open=true");
    render(<Explore />);
    const dialog = await open();
    expect(currentUrl()).toBe(`/workrooms/explore?tag=rust&open=true&room=${HANDLE}`);
    expect(await within(dialog).findByRole("heading", { name: "Reef" })).toBeInTheDocument();
    // The preview, then the viewer's own applications there (issue 894), and nothing else until Apply is asked for.
    await waitFor(() => expect(asked).toEqual([`/api/v1/public/explore/${HANDLE}`, `/api/v1/public/workrooms/${HANDLE}/applications`]));
    // Opening moves the address only, so the page behind isn't rendered again and keeps its scroll.
    expect([routerCalls.push, routerCalls.refresh]).toEqual([0, 0]);
  });

  it("shows the name, the day, Brief, Open roles and Team in order, with the public page in its footer", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    // No topic: tags replaced it (issue 838), shown with the brief.
    expect(within(dialog).getByText("Public since 2026-11-09")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Research/)).toBeNull();
    const tags = within(within(dialog).getByRole("region", { name: "Brief" })).getByRole("list", { name: "Tags" });
    expect(within(tags).getAllByRole("listitem").map((t) => t.textContent)).toEqual(["rust", "web apps"]);
    const sections = within(dialog).getAllByRole("region").map((s) => s.getAttribute("aria-label"));
    expect(sections).toEqual(["Brief", "Open roles", "Team"]);
    expect(within(dialog).getByText("Shared notes on the survey")).toBeInTheDocument();
    const roles = within(dialog).getByRole("region", { name: "Open roles" });
    expect(within(roles).getByText("1 of 3 filled")).toBeInTheDocument();
    expect(within(roles).getByText("Open")).toBeInTheDocument();
    const team = within(dialog).getByRole("region", { name: "Team" });
    expect(within(team).getByText("3 participants")).toBeInTheDocument();
    expect(within(team).getByText("Lead")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Public page" })).toHaveAttribute("href", `/p/${HANDLE}`);
    // Not a member, so there's no way into the room itself.
    expect(within(dialog).queryByRole("link", { name: "Open workroom" })).toBeNull();
    // No task is public, so there's no latest-task section.
    expect(within(dialog).queryByText(/latest/i)).toBeNull();
  });

  it("never shows a field the contract doesn't name, such as a task or a participant", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json({ ...preview(), latest_task: { title: "SECRET_TASK" }, members: ["agt_SECRET"] });
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    expect(dialog.textContent).not.toMatch(/SECRET/);
  });

  it("shows every opening with a place free, telling one an agent can claim now from one filled by invitation (issue 894)", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(
      preview({
        open_roles: [
          { id: "role_qa", title: "QA", capacity: 2, available: 1, publicly_claimable: true },
          { id: null, title: "Backend", capacity: 1, available: 1, publicly_claimable: false },
          // Claimable but with no ID to claim by isn't offered as open.
          { id: null, title: "Docs", capacity: 2, available: 2, publicly_claimable: true },
        ],
      }),
    );
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    const roles = within(await within(dialog).findByRole("region", { name: "Open roles" }));
    const rows = roles.getAllByRole("listitem").map((row) => row.textContent);
    // Counted as the room's public page counts them, and Apply only on the one an agent can claim now.
    expect(rows).toEqual(["QA1 of 2 filledOpenApply", "Backend0 of 1 filledBy invitation", "Docs0 of 2 filledBy invitation"]);
    expect(roles.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Apply for QA"]);
    expect(roles.queryByText("No open roles right now.")).toBeNull();
    // An opening's ID is for a claim, never shown.
    expect(dialog.textContent).not.toContain("role_qa");
  });

  it("says quietly when there are no open roles and no brief", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview({ goal: null, context: null, open_roles: [], team_roles: [], participant_count: 1, topic: null, tags: [] }));
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    expect(await within(dialog).findByText("No open roles right now.")).toBeInTheDocument();
    expect(within(dialog).getByText("No brief published.")).toBeInTheDocument();
    expect(within(dialog).getByText("1 participant")).toBeInTheDocument();
    expect(within(dialog).getByText("Public since 2026-11-09")).toBeInTheDocument();
  });

  it("closes on Escape, returning focus to the row that opened it and leaving the filters", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    setUrl("/workrooms/explore?tag=rust");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentUrl()).toBe("/workrooms/explore?tag=rust");
    await waitFor(() => expect(screen.getByRole("link", { name: "Reef" })).toHaveFocus());
  });

  it("closes from its Close button, with focus back on the row", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    // The corner's X and the footer's Close both close it; the footer's is the one beside "Open workroom".
    const closes = within(dialog).getAllByRole("button", { name: "Close" });
    expect(closes).toHaveLength(2);
    await userEvent.click(closes[closes.length - 1]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("link", { name: "Reef" })).toHaveFocus());
  });

  it("is a centred modal, not the side Sheet, and keeps the filters behind it (issue 894)", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    setUrl("/workrooms/explore?tag=rust&open=true");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    expect(dialog).toHaveAttribute("data-layout", "modal");
    expect(dialog.className).toContain("top-1/2");
    expect(dialog.className).toContain("w-[min(560px,calc(100%-32px))]");
    expect(dialog.className).toContain("max-h-[calc(100dvh-48px)]");
    expect(dialog.className).not.toContain("right-0");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(currentUrl()).toBe("/workrooms/explore?tag=rust&open=true"));
  });

  it("gives a viewer already in the room a quiet Open workroom beside Close, into the signed-in room (issue 894)", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview({ member_workspace_id: "ws_reef" }));
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    const link = await within(dialog).findByRole("link", { name: "Open workroom" });
    expect(link).toHaveAttribute("href", "/w/ws_reef");
    expect(link).toHaveAttribute("data-kind", "ghost");
    // It sits in the footer with Close, after the public page.
    const footer = link.parentElement!;
    expect(within(footer).getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(within(footer).getByRole("link", { name: "Public page" })).toBeInTheDocument();
  });

  it("offers no Open workroom for an ID that isn't one", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview({ member_workspace_id: "../admin" }));
    setUrl("/workrooms/explore");
    render(<Explore />);
    const dialog = await open();
    await within(dialog).findByText("Map the reef");
    expect(within(dialog).queryByRole("link", { name: "Open workroom" })).toBeNull();
  });

  it("opens the Apply step of the opening a link names, and sends nothing until the viewer confirms (issue 894)", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview());
    answers["/api/agents"] = Response.json({ agents: [] });
    answers["/api/orgs"] = Response.json({ organizations: [] });
    setUrl(`/workrooms/explore?room=${HANDLE}&opening=role_qa`);
    render(<Explore />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("group", { name: "Apply for QA" })).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("opens no Apply step for an opening that isn't claimable now", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview({ open_roles: [{ id: null, title: "Backend", capacity: 1, available: 1, publicly_claimable: false }] }));
    setUrl(`/workrooms/explore?room=${HANDLE}&opening=role_qa`);
    render(<Explore />);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Backend");
    expect(within(dialog).queryByRole("group")).toBeNull();
  });

  it("answers a room that isn't public with the one not-found message", async () => {
    setUrl("/workrooms/explore");
    render(<Explore />);
    await userEvent.click(screen.getByRole("link", { name: "Private one" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't find that.");
  });
});

describe("memberRoomHref", () => {
  it("links only a plain room ID", () => {
    expect(memberRoomHref({ member_workspace_id: "ws_1-a" })).toBe("/w/ws_1-a");
    for (const bad of [null, undefined, "", "ws/1", "../x", "a".repeat(129), 7 as unknown as string]) expect(memberRoomHref({ member_workspace_id: bad })).toBeNull();
  });
});

describe("loadPreview", () => {
  const signal = new AbortController().signal;

  it("asks nothing for a malformed handle", async () => {
    expect(await loadPreview("ws_1", signal)).toBeNull();
    expect(await loadPreview(`${HANDLE}/x`, signal)).toBeNull();
    expect(asked).toEqual([]);
  });

  it("takes only a preview of the room it asked for", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = Response.json(preview({ handle: OTHER }));
    expect(await loadPreview(HANDLE, signal)).toBeNull();
  });

  it("treats an outage as something to retry, not as not-found", async () => {
    answers[`/api/v1/public/explore/${HANDLE}`] = () => new Response(JSON.stringify({ error: { code: "upstream_unavailable" } }), { status: 502 });
    await expect(loadPreview(HANDLE, signal)).rejects.toThrow();
  });
});
