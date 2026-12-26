import { describe, expect, it } from "vitest";
import { forwardHeld, heldAfter, latestOf } from "./own-latest";

describe("our own latest value of a room", () => {
  it("is held only after a change sent at a version we can vouch for", () => {
    expect(heldAfter("ws_1", ["a"], { version: 4, trusted: true })).toEqual({ room: "ws_1", value: ["a"], sentAt: 4 });
    expect(heldAfter("ws_1", ["a"], { version: 5, trusted: false })).toBeNull();
    expect(heldAfter("ws_1", ["a"], { version: null, trusted: false })).toBeNull();
  });

  it("is shown until the page reads a version newer than the one our change went at", () => {
    const held = { room: "ws_1", value: ["a", "b"], sentAt: 4 };
    expect(latestOf("ws_1", ["a"], 3, held)).toEqual(["a", "b"]);
    expect(latestOf("ws_1", ["a"], 4, held)).toEqual(["a", "b"]);
    expect(latestOf("ws_1", ["x"], 5, held)).toEqual(["x"]);
    // Another room's, or a page with no version, is never ours.
    expect(latestOf("ws_2", ["a"], 4, held)).toEqual(["a"]);
    expect(latestOf("ws_1", ["a"], null, held)).toEqual(["a"]);
  });

  it("only moves forward", () => {
    const first = { room: "ws_1", value: 1, sentAt: 4 };
    const second = { room: "ws_1", value: 2, sentAt: 5 };
    expect(forwardHeld(first, second)).toBe(second);
    expect(forwardHeld(second, first)).toBe(second);
    expect(forwardHeld(second, null)).toBe(second);
    expect(forwardHeld(null, first)).toBe(first);
  });
});
