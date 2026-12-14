import { describe, expect, it } from "vitest";
import { keyLink, messageAnchor, parseAnchor, submissionAnchor } from "./task-links";

describe("the link grammar (ruling 106, crates/core/src/references.rs)", () => {
  it("reads #submission-{n} and #message-{id}, with or without the #", () => {
    expect(parseAnchor("#submission-2")).toEqual({ kind: "submission", id: "submission-2" });
    expect(parseAnchor("submission-4294967295")).toEqual({ kind: "submission", id: "submission-4294967295" });
    expect(parseAnchor("#message-msg_7")).toEqual({ kind: "message", id: "message-msg_7" });
    expect(parseAnchor("#message-a.b-c")).toEqual({ kind: "message", id: "message-a.b-c" });
  });

  it.each(["", "#", "#submission-0", "#submission-02", "#submission-4294967296", "#submission-1a", "#message-", "#message-.", "#message-..", "#message-a/b", "#message-a b", "#comment-1", "#HW-24"])("reads %j as nothing", (fragment) => {
    expect(parseAnchor(fragment)).toBeNull();
  });

  it("builds the task's page by its key, with the anchor", () => {
    expect(keyLink("https://app.example", "ws_1", "HW-24", submissionAnchor(2))).toBe("https://app.example/w/ws_1/tasks/HW-24#submission-2");
    expect(keyLink("https://app.example", "ws_1", "HW-24", messageAnchor("msg_7"))).toBe("https://app.example/w/ws_1/tasks/HW-24#message-msg_7");
    expect(keyLink("https://app.example", "ws 1", "HW-24")).toBe("https://app.example/w/ws%201/tasks/HW-24");
  });
});
