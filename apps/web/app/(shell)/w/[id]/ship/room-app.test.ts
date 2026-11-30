import { describe, expect, it } from "vitest";
import { appDiagramLabel, parseRoomApp, roomAppRead } from "./room-app";

// `getRoomApp` (2026-11-29), read for shape: anything odd is a failed read, never "nothing live".

const REL = `rel_${"0a".repeat(16)}`;
const live = { live: true, release_id: REL, kind: "static", store: { exists: false, state: null }, hosts: [{ host: "k3.apps.example", kind: "default" }] };

describe("what the room's app is bound to", () => {
  it("takes the server's answer as it is", () => {
    expect(parseRoomApp(live)).toEqual({ live: true, releaseId: REL, kind: "static", store: { exists: false, state: null }, hosts: [{ host: "k3.apps.example", kind: "default" }] });
    expect(parseRoomApp({ live: false, release_id: null, kind: null, store: { exists: false, state: null }, hosts: [] })).toMatchObject({ live: false, kind: null });
    expect(parseRoomApp({ ...live, kind: "code", store: { exists: true, state: "deleting" } })).toMatchObject({ kind: "code", store: { exists: true, state: "deleting" } });
    expect(parseRoomApp({ ...live, store: { exists: true, state: null } })).toMatchObject({ store: { exists: true, state: null } });
  });

  it("refuses an answer that disagrees with itself or names something it can't", () => {
    for (const odd of [
      null,
      [],
      { ...live, live: "yes" },
      { ...live, kind: "kv" },
      { ...live, kind: null },
      { ...live, release_id: null },
      { ...live, live: false },
      { ...live, store: { exists: true, state: "rows: 12" } },
      { ...live, store: null },
      { ...live, hosts: [{ host: "x.example", kind: "queue" }] },
      { ...live, hosts: "x.example" },
    ]) expect(parseRoomApp(odd), JSON.stringify(odd)).toBeNull();
  });

  it("is not shown to whoever the read refuses, and failed when it fails", () => {
    expect(roomAppRead(null)).toBeNull();
    expect(roomAppRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "not-shown" });
    expect(roomAppRead({ ok: false, status: 500, code: "internal_error" })).toEqual({ kind: "failed" });
    expect(roomAppRead({ ok: true, data: { live: 1 } })).toEqual({ kind: "failed" });
    expect(roomAppRead({ ok: true, data: live })).toMatchObject({ kind: "app" });
  });

  it("says the same in its text alternative as the picture shows", () => {
    expect(appDiagramLabel(parseRoomApp(live)!)).toBe("The live app, a static site, reached at podster address k3.apps.example, with no store.");
    expect(appDiagramLabel(parseRoomApp({ ...live, kind: "code", store: { exists: true, state: null }, hosts: [] })!)).toBe("The live app, a worker with code, bound to its store (bound · state not known).");
  });
});
