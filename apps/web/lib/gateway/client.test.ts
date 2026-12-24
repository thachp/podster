import { afterEach, describe, expect, it, vi } from "vitest";
import { clientQuery } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("clientQuery", () => {
  it("skips the browser's HTTP cache, so an unanswered read can't hold a later read of the same address", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "obj_1" }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    const read = await clientQuery<{ id: string }>("/api/v1/workspaces/ws_1/files/obj_1", { signal });
    expect(read).toEqual({ ok: true, data: { id: "obj_1" } });
    expect(fetch).toHaveBeenCalledWith("/api/v1/workspaces/ws_1/files/obj_1", { signal, cache: "no-store", headers: { accept: "application/json" } });
  });
});
