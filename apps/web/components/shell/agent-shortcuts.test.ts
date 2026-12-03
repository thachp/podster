import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceStatus, type DirectoryAgent } from "@/app/(shell)/agents/model";
import { DIRECTORY_PATH, SHORTCUT_LIMIT, shortcutsOf, useAgentShortcuts } from "./agent-shortcuts";

const agent = (id: string, over: Partial<DirectoryAgent> = {}): DirectoryAgent => ({ id, org_id: "org_1", name: `Agent ${id}`, description: null, created_at: 1, revoked_at: null, archived_at: null, ...over });
const ok = (agents: DirectoryAgent[]) => ({ ok: true as const, data: { agents } });

describe("shortcutsOf (issue 893, ruling 19)", () => {
  it("keeps the acting organization's agents that aren't archived or revoked, in the directory's order, first five", () => {
    const agents = [agent("a1"), agent("b1", { org_id: "org_2" }), agent("a2", { revoked_at: 9 }), agent("a3", { archived_at: 9, revoked_at: 8 }), agent("a4"), agent("a5"), agent("a6"), agent("a7"), agent("a8")];
    expect(shortcutsOf(ok(agents), "org_1").map((s) => s.id)).toEqual(["a1", "a4", "a5", "a6", "a7"]);
    expect(SHORTCUT_LIMIT).toBe(5);
    expect(shortcutsOf(ok(agents), "org_2")).toEqual([{ id: "b1", name: "Agent b1", href: "/profiles/agents/b1" }]);
  });

  it("archived alone is enough to leave an agent out, whatever its access", () => {
    expect(shortcutsOf(ok([agent("a1", { archived_at: 3 })]), "org_1")).toEqual([]);
  });

  it("links each to its profile, its ID encoded", () => {
    expect(shortcutsOf(ok([agent("agt/1")]), "org_1")[0].href).toBe("/profiles/agents/agt%2F1");
  });

  it("is empty with no acting organization, a failed read or an answer it can't use", () => {
    expect(shortcutsOf(ok([agent("a1")]), null)).toEqual([]);
    expect(shortcutsOf({ ok: false, status: 503, code: "unavailable" }, "org_1")).toEqual([]);
    expect(shortcutsOf({ ok: true, data: null as unknown as { agents: DirectoryAgent[] } }, "org_1")).toEqual([]);
  });
});

describe("useAgentShortcuts", () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ agents: [agent("a1"), agent("b1", { org_id: "org_2" })], truncated: false }), { headers: { "content-type": "application/json" } }));
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads the directory once, again on an organization switch, and again when a Sheet announces an agent's change", async () => {
    const { result, rerender } = renderHook(({ org }) => useAgentShortcuts(org), { initialProps: { org: "org_1" as string | null } });
    await waitFor(() => expect(result.current.map((s) => s.id)).toEqual(["a1"]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(DIRECTORY_PATH);

    rerender({ org: "org_2" });
    await waitFor(() => expect(result.current.map((s) => s.id)).toEqual(["b1"]));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    act(() => announceStatus("b1", "disconnected"));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reads nothing and shows nothing without an acting organization", async () => {
    const { result } = renderHook(() => useAgentShortcuts(null));
    await act(async () => undefined);
    expect(result.current).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows nothing when the read throws", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("offline");
    });
    const { result } = renderHook(() => useAgentShortcuts("org_1"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(result.current).toEqual([]);
  });
});
