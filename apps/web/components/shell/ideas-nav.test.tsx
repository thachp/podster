import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askIdeasNav, forgetIdeasNav, seedIdeasNav, useIdeasNav } from "./ideas-nav";

const asked: string[] = [];
let replies: Record<string, unknown>;

beforeEach(() => {
  asked.length = 0;
  forgetIdeasNav();
  replies = {};
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const body = replies[url];
    return body === undefined ? new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const SETTINGS = "/api/v1/workspaces/ws_1/ideas/settings";

function Probe({ room, seen = "a" }: { room: string | null; seen?: string }) {
  return <p>{useIdeasNav(room, seen) ? "shown" : "hidden"}</p>;
}

describe("the Sidebar's Ideas (issue 919)", () => {
  it("shows while it's on, from one read", async () => {
    replies[SETTINGS] = { enabled: true, can: { triage: false } };
    expect(await askIdeasNav("ws_1")).toBe(true);
    expect(asked).toEqual([SETTINGS]);
  });

  it("while it's off, shows only to someone with ideas there to see: the inbox for a triager, their own otherwise", async () => {
    replies[SETTINGS] = { enabled: false, can: { triage: true } };
    replies["/api/v1/workspaces/ws_1/ideas?view=inbox&limit=1"] = { ideas: [{ id: "idea_1" }] };
    expect(await askIdeasNav("ws_1")).toBe(true);
    replies[SETTINGS] = { enabled: false, can: { triage: false } };
    replies["/api/v1/workspaces/ws_1/ideas?view=mine&limit=1"] = { ideas: [] };
    expect(await askIdeasNav("ws_1")).toBe(false);
  });

  it("leaves it out on any refusal or failure", async () => {
    expect(await askIdeasNav("ws_1")).toBe(false);
  });

  it("asks once a room and keeps the answer, which a page's own reads and the owner's switch replace", async () => {
    replies[SETTINGS] = { enabled: true, can: { triage: false } };
    const { rerender } = render(<Probe room="ws_1" />);
    expect(await screen.findByText("shown")).toBeInTheDocument();
    rerender(<Probe room="ws_1" seen="b" />);
    expect(asked).toEqual([SETTINGS]);
    act(() => seedIdeasNav("ws_1", false));
    expect(screen.getByText("hidden")).toBeInTheDocument();
    act(() => forgetIdeasNav("ws_1"));
    rerender(<Probe room="ws_1" seen="c" />);
    await waitFor(() => expect(screen.getByText("shown")).toBeInTheDocument());
    expect(asked).toEqual([SETTINGS, SETTINGS]);
  });

  it("asks nothing outside a room", () => {
    render(<Probe room={null} />);
    expect(screen.getByText("hidden")).toBeInTheDocument();
    expect(asked).toEqual([]);
  });
});
