import { afterEach, describe, expect, it, vi } from "vitest";
import { logged, pathTemplate } from "../src/request-log";

// The accessibility run's request log (e2e/run-a11y.mjs), as the gateway logs it. Lines carry IDs, the method, the path's route words, the status
// and the time, and nothing at all is logged unless REQUEST_LOG is "1".
describe("the request log", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  afterEach(() => log.mockClear());

  it("keeps route words and IDs and hides any other path segment", () => {
    expect(pathTemplate("/api/v1/workspaces/ws_1aB-2/tasks/tsk_9")).toBe("/api/v1/workspaces/ws_1aB-2/tasks/tsk_9");
    expect(pathTemplate("/api/auth/get-session")).toBe("/api/auth/get-session");
    expect(pathTemplate("/api/v1/people/someone@example.test/Secret%20Name")).toBe("/api/v1/people/:x/:x");
    expect(pathTemplate("/api/v1/invitations/inv_ws1.abc.s3cretT0ken")).toBe("/api/v1/invitations/:x");
    expect(pathTemplate("/api/pairing/a3f9c2e1d0/a2a")).toBe("/api/pairing/:x/a2a");
  });

  it("logs nothing when REQUEST_LOG isn't 1", async () => {
    for (const env of [{}, { REQUEST_LOG: "0" }, { REQUEST_LOG: "true" }]) {
      const response = await logged(env, "gateway", "GET", "https://app.test/api/v1/me", async () => new Response("{}", { status: 200 }));
      expect(response.status).toBe(200);
    }
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a start and an end without the query, and passes the answer through", async () => {
    const answer = new Response("{}", { status: 404 });
    const response = await logged({ REQUEST_LOG: "1" }, "gateway", "GET", "https://app.test/api/v1/workspaces/ws_1/tasks/tsk_2?token=hidden&q=words", async () => answer);
    expect(response).toBe(answer);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^podster-request gateway#\d+ start GET \/api\/v1\/workspaces\/ws_1\/tasks\/tsk_2$/);
    expect(lines[1]).toMatch(/^podster-request gateway#\d+ end 404 \d+ms$/);
    expect(lines[0]!.split(" ")[1]).toBe(lines[1]!.split(" ")[1]);
    expect(lines.join("\n")).not.toMatch(/hidden|words|token/);
  });

  it("logs a refusal to answer by its error's name and passes it on", async () => {
    await expect(logged({ REQUEST_LOG: "1" }, "api", "GET", "https://app.test/api/v1/me", async () => Promise.reject(new TypeError("a message with details")))).rejects.toThrow(TypeError);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines[1]).toMatch(/^podster-request api#\d+ threw TypeError \d+ms$/);
    expect(lines.join("\n")).not.toContain("details");
  });

  it("names an unusual method OTHER", async () => {
    await logged({ REQUEST_LOG: "1" }, "gateway", "get me", "https://app.test/", async () => new Response(null, { status: 204 }));
    expect(String(log.mock.calls[0]![0])).toMatch(/start OTHER \/$/);
  });
});
