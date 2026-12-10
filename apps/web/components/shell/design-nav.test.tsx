import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askDesignNav, forgetDesignNav, seedDesignNav, useDesignNav } from "./design-nav";
import { visibleRoomPages } from "./nav";

const asked: string[] = [];
let replies: Record<string, unknown>;

beforeEach(() => {
  asked.length = 0;
  forgetDesignNav();
  replies = {};
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const body = replies[url];
    return body === undefined ? new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const SETTINGS = "/api/v1/workspaces/ws_1/design/settings";

function Probe({ room, seen = "a" }: { room: string | null; seen?: string }) {
  return <p>{useDesignNav(room, seen) ? "shown" : "hidden"}</p>;
}

describe("the Sidebar's Design (issue 979)", () => {
  it("shows while it's on, from one read", async () => {
    replies[SETTINGS] = { enabled: true, locked: false, can: { switch: false } };
    expect(await askDesignNav("ws_1")).toBe(true);
    expect(asked).toEqual([SETTINGS]);
  });

  it("leaves it out while it's off, locked, or where the deployment has no Design (404)", async () => {
    replies[SETTINGS] = { enabled: false, locked: true, can: { switch: false } };
    expect(await askDesignNav("ws_1")).toBe(false);
    delete replies[SETTINGS];
    expect(await askDesignNav("ws_1")).toBe(false);
  });

  it("asks once a room, and follows the switch once it saves", async () => {
    replies[SETTINGS] = { enabled: true, locked: false, can: { switch: true } };
    const { rerender } = render(<Probe room="ws_1" />);
    await waitFor(() => expect(screen.getByText("shown")).toBeInTheDocument());
    rerender(<Probe room="ws_1" seen="b" />);
    expect(asked).toEqual([SETTINGS]);
    act(() => seedDesignNav("ws_1", false));
    expect(screen.getByText("hidden")).toBeInTheDocument();
  });

  it("puts Design after Ship, and only while it's on", () => {
    const segments = (designOn: boolean) => visibleRoomPages(true, true, true, false, false, designOn).map((page) => page.segment);
    expect(segments(false)).not.toContain("design");
    expect(segments(true).indexOf("design")).toBe(segments(true).indexOf("ship") + 1);
  });
});
