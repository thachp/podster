import { describe, expect, it } from "vitest";
// vinext's own matcher, so this runs what the Worker runs to decide whether middleware sees a path.
import { matchesMiddleware } from "../node_modules/vinext/dist/server/middleware-matcher.js";
import { config } from "../middleware";

const runs = (path: string) => matchesMiddleware(path, config.matcher);

describe("middleware's matcher", () => {
  it("leaves out exactly GitHub's return path, so its code and state are never copied into a header", () => {
    expect(runs("/github/upstream/callback")).toBe(false);
  });

  it.each(["/github/upstream/callbackx", "/github/upstream/callback/x", "/github/upstream/callback-elsewhere", "/github/upstream/callback.rsc"])("still runs for %s, which only starts like it", (path) => expect(runs(path)).toBe(true));

  it.each(["/", "/workrooms/new", "/w/ws_1/settings"])("runs for the app's pages, such as %s", (path) => expect(runs(path)).toBe(true));

  it.each(["/api/v1/me", "/_next/static/x.js"])("leaves out %s", (path) => expect(runs(path)).toBe(false));
});
