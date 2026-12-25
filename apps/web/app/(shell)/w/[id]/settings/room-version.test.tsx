import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { RoomVersionScope, useRoomVersion } from "@/lib/room-version";
import { GoalEditor } from "../overview/brief-editor";
import { TagsEditor } from "../overview/tags-editor";
import { PlanningSwitch } from "./planning-switch";
import { WhenDone } from "./when-done";

// PR 1376 fixed Team; Settings and Overview have the same shape. Every switch and editor there sends the room's one
// `policy_version`, and each command moves it (Rust's audit). The page's refresh after a change lands later, so a second change
// sent before it, from the same control or another one, must send the version the server now holds, read again, never a guess.
// A change by someone else must still be refused as stale, also one landing between two of ours (the re-read is taken only
// when it's exactly one more than what our command was accepted at), and nothing retries by itself.

const ROOM = "/api/v1/workspaces/ws_1";
const IDEAS = `${ROOM}/ideas/settings`;

const sent: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
/** The room's version on the server, which every accepted command moves, as Rust does. */
let serverVersion: number;
/** Someone else's change, landing on the server just before our next command. */
let otherChange = false;

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  serverVersion = 4;
  otherChange = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    sent.push({ method, url, body });
    if (method === "GET" && (url === ROOM || url === IDEAS)) return Response.json({ policy_version: serverVersion });
    if (method === "PUT" || method === "POST") {
      if (otherChange) {
        otherChange = false;
        serverVersion += 1;
      }
      if (body?.policy_version !== serverVersion) return Response.json({ error: { code: "version_conflict" } }, { status: 409 });
      serverVersion += 1;
      return Response.json({});
    }
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  });
});

afterEach(() => vi.unstubAllGlobals());

/** Every command sent, switches (PUT) and Archive (POST) alike. */
const puts = () => sent.filter((request) => request.method !== "GET");
const reads = () => sent.filter((request) => request.method === "GET");
const STALE = /This workroom changed while you were working/;

/** Cycles reads its version from the room, Ideas from its own settings read: one counter, read twice. */
const Switches = ({ version = 4 }: { version?: number }) => (
  <RoomVersionScope>
    <PlanningSwitch roomId="ws_1" on={false} policyVersion={version} manages archived={false} />
    <PlanningSwitch setting="ideas" roomId="ws_1" on={false} policyVersion={version} manages archived={false} />
  </RoomVersionScope>
);

const flip = async (label: "Cycles" | "Ideas") => {
  await userEvent.click(screen.getByRole("switch", { name: label }));
  await vi.waitFor(() => expect(screen.getByRole("switch", { name: label })).toBeEnabled());
};

describe("a second Settings change before the page's refresh lands", () => {
  it("reads again after the first and sends the version it left, so another switch isn't refused as stale", async () => {
    render(<Switches />);
    await flip("Cycles");
    await flip("Ideas");
    expect(screen.queryByText(STALE)).toBeNull();
    expect(puts().map((request) => request.body)).toEqual([
      { policy_version: 4, cycles: true },
      { policy_version: 5, enabled: true },
    ]);
    // Ideas' version comes from the Ideas settings read, so that's what it reads again.
    expect(reads().map((request) => request.url)).toEqual([IDEAS]);
  });

  it("does the same for the same switch sent twice", async () => {
    render(<Switches />);
    await flip("Cycles");
    await flip("Cycles");
    expect(screen.queryByText(STALE)).toBeNull();
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 5]);
    expect(reads().map((request) => request.url)).toEqual([ROOM]);
  });

  it("still refuses a change someone else made first, with no read and no retry", async () => {
    render(<Switches />);
    otherChange = true;
    await flip("Cycles");
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    // A conflict isn't ours going through, so the next switch sends the page's version too and is refused as well.
    await flip("Ideas");
    expect(screen.getAllByText(STALE)).toHaveLength(2);
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 4]);
    expect(reads()).toHaveLength(0);
  });

  it("uses the page's own version once its refresh has landed, with no extra read", async () => {
    const { rerender } = render(<Switches />);
    await flip("Cycles");
    rerender(<Switches version={serverVersion} />);
    await flip("Ideas");
    expect(screen.queryByText(STALE)).toBeNull();
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 5]);
    expect(reads()).toHaveLength(0);
  });
});

describe("someone else's change between two of ours", () => {
  const WithArchive = () => (
    <RoomVersionScope>
      <PlanningSwitch roomId="ws_1" on={false} policyVersion={4} manages archived={false} />
      <WhenDone base={ROOM} room="Launch room" archived={false} policyVersion={4} />
    </RoomVersionScope>
  );
  const archive = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
  };

  it("is refused as stale for a low-risk switch: the read isn't one more than ours, so the page's version goes", async () => {
    render(<Switches />);
    await flip("Cycles");
    serverVersion += 1;
    await flip("Ideas");
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 4]);
    expect(reads()).toHaveLength(1);
  });

  it("is refused as stale for an authority command such as Archive", async () => {
    render(<WithArchive />);
    await flip("Cycles");
    serverVersion += 1;
    await archive();
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(screen.queryByText("Archived. Everything stays readable.")).toBeNull();
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 4]);
  });

  it("isn't there when the read is exactly one more, so Archive goes through at it", async () => {
    render(<WithArchive />);
    await flip("Cycles");
    await archive();
    expect(await screen.findByText("Archived. Everything stays readable.")).toBeInTheDocument();
    expect(screen.queryByText(STALE)).toBeNull();
    expect(puts().map((request) => request.body?.policy_version)).toEqual([4, 5]);
    expect(reads().map((request) => request.url)).toEqual([ROOM]);
  });
});

describe("Overview's editors", () => {
  it("send the goal after a tag with the version the tag left", async () => {
    render(
      <RoomVersionScope>
        <GoalEditor roomId="ws_1" policyVersion={4} canEdit goal="Ship it" />
        <TagsEditor roomId="ws_1" policyVersion={4} canEdit tags={["rust"]} />
      </RoomVersionScope>,
    );
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "api{Enter}");
    expect(await screen.findByText(/Saved the tags/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    const field = screen.getByRole("textbox", { name: "Goal" });
    await userEvent.clear(field);
    await userEvent.type(field, "Ship it today{Enter}");
    expect(await screen.findByText(/Saved the goal/)).toBeInTheDocument();
    expect(screen.queryByText(STALE)).toBeNull();
    expect(puts().map((request) => request.body)).toEqual([
      { policy_version: 4, tags: ["rust", "api"] },
      { policy_version: 5, goal: "Ship it today" },
    ]);
    expect(reads().map((request) => request.url)).toEqual([ROOM]);
  });
});

describe("the shared version", () => {
  const scope = ({ children }: { children: ReactNode }) => <RoomVersionScope>{children}</RoomVersionScope>;
  const unversioned = { version: null, trusted: false };

  it("after a change of ours sent without a version, reads again for a low-risk edit but not for an authority command", async () => {
    const { result } = renderHook(() => ({ visibility: useRoomVersion(ROOM, null), form: useRoomVersion(ROOM, 4) }), { wrapper: scope });
    await act(async () => {
      expect(await result.current.visibility.current()).toEqual(unversioned);
    });
    serverVersion = 5;
    result.current.visibility.spent({}, unversioned);
    await act(async () => {
      // Nothing to check the read against, so the authority command sends the page's version and the server decides.
      expect(await result.current.form.current(true)).toEqual({ version: 4, trusted: true });
    });
    expect(reads()).toHaveLength(0);
    await act(async () => {
      expect(await result.current.form.current()).toEqual({ version: 5, trusted: false });
      // A low-risk edit took the read; an authority command still doesn't.
      expect(await result.current.form.current(true)).toEqual({ version: 4, trusted: true });
    });
    expect(reads()).toHaveLength(1);
  });

  it("keeps an authority command to the page's version after an unchecked low-risk success", async () => {
    const { result } = renderHook(() => ({ visibility: useRoomVersion(ROOM, null), form: useRoomVersion(ROOM, 4) }), { wrapper: scope });
    serverVersion = 5;
    result.current.visibility.spent({}, unversioned);
    let tags: Awaited<ReturnType<typeof result.current.form.current>> = unversioned;
    await act(async () => {
      tags = await result.current.form.current();
    });
    expect(tags).toEqual({ version: 5, trusted: false });
    // The tags went through at that unchecked 5; the next read is one more, but the chain started unchecked.
    serverVersion = 6;
    result.current.form.spent({}, tags);
    await act(async () => {
      expect(await result.current.form.current(true)).toEqual({ version: 4, trusted: true });
    });
  });

  it("keeps a version named in the answer to an unchecked send unchecked for an authority command", async () => {
    const { result } = renderHook(() => useRoomVersion(ROOM, 4), { wrapper: scope });
    result.current.spent({ policy_version: 6 }, { version: 5, trusted: false });
    await act(async () => {
      expect(await result.current.current(true)).toEqual({ version: 4, trusted: true });
      expect(await result.current.current()).toEqual({ version: 6, trusted: false });
    });
    expect(reads()).toHaveLength(0);
  });

  it("counts a sheet's own send as checked only at the version the page can vouch for", async () => {
    const { result } = renderHook(() => ({ sheet: useRoomVersion(ROOM, null), form: useRoomVersion(ROOM, 4) }), { wrapper: scope });
    // The sheet read 4, as the page did, and its change took the room to 5.
    result.current.sheet.spentFresh({}, 4);
    serverVersion = 5;
    await act(async () => {
      expect(await result.current.form.current(true)).toEqual({ version: 5, trusted: true });
    });
    // Its next change was sent at 6, past anything the page has shown, so the version after it stays unchecked.
    result.current.sheet.spentFresh({}, 6);
    serverVersion = 7;
    await act(async () => {
      expect(await result.current.form.current(true)).toEqual({ version: 5, trusted: true });
    });
  });

  it("takes a version the answer named without a read, and never goes below the page's", async () => {
    const { result } = renderHook(() => ({ first: useRoomVersion(ROOM, 4), second: useRoomVersion(ROOM, 9) }), { wrapper: scope });
    result.current.first.spent({ policy_version: 5 }, { version: 4, trusted: true });
    await act(async () => {
      expect(await result.current.first.current(true)).toEqual({ version: 5, trusted: true });
      expect(await result.current.second.current()).toEqual({ version: 9, trusted: true });
    });
    expect(reads()).toHaveLength(0);
  });
});
