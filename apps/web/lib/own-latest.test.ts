import { describe, expect, it } from "vitest";
import { forwardHeld, heldAfter, latestOf, pageOnlyOf, unknownAfter } from "./own-latest";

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

  it("sends the page's version, composing from the read, while our last change's value can't be told", () => {
    const unknown = unknownAfter<string[]>("ws_1", { version: 4, trusted: true });
    expect(unknown).toEqual({ room: "ws_1", sentAt: 4, unknown: true });
    expect(latestOf("ws_1", ["a"], 4, unknown)).toEqual(["a"]);
    expect(pageOnlyOf("ws_1", 4, unknown)).toBe(true);
    // Once the page reads past it, the read is ours or newer, and the usual choice applies.
    expect(pageOnlyOf("ws_1", 5, unknown)).toBe(false);
    expect(pageOnlyOf("ws_1", 4, heldAfter("ws_1", ["a"], { version: 4, trusted: true }))).toBe(false);
  });
});
