// Checks what a failed heavy keyboard path keeps beside its trace: the Workers' request log (request-log.mjs) holds only
// request lines, in the window, with no query value; the NetLog's part (netlog.mjs) holds only the window's events, with
// header lists down to their status line and no query value, and an unfinished log is still read.
//
//   node request-log-selftest.mjs (bounded-selftest.mjs, which CI runs, runs it too)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepNetLogWindows, netLogArgs } from "./netlog.mjs";
import { isRequestLine, pathTemplate, requestLine, writeRequestLog } from "./request-log.mjs";

let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};
const dir = mkdtempSync(join(tmpdir(), "request-log-selftest-"));
try {
  // The request log.
  check(pathTemplate("/api/v1/workspaces/ws_1/tasks/tsk_2") === "/api/v1/workspaces/ws_1/tasks/tsk_2", "a path keeps its route words and IDs");
  check(pathTemplate("/p/Some%20Name/a@b.test") === "/p/:x/:x", "and hides any other segment");
  check(pathTemplate("/api/v1/invitations/inv_ws1.abc.s3cretT0ken") === "/api/v1/invitations/:x", "an invitation's token, ID-prefixed with dots, is hidden");
  check(pathTemplate("/pairing/a3f9c2e1d0/a2a/get-session") === "/pairing/:x/a2a/get-session", "a lowercase code with digits is hidden, and short route words with digits are kept");
  check(requestLine("podster-request gateway#3 start GET /api/v1/me") === "gateway#3 start GET /api/v1/me", "a Worker's start line is kept");
  check(requestLine("\u001b[2mpodster-request api#4 end 200 12ms\u001b[0m") === "api#4 end 200 12ms", "and its end line, without colour");
  check(requestLine("podster-request web#1 start GET /api/v1/me?token=abc") === null, "a Worker line with anything after its path isn't kept");
  check(requestLine("[wrangler:info] \u001b[1mGET\u001b[0m /api/v1/workspaces/ws_1/tasks/tsk_2 \u001b[32m200 OK\u001b[0m (35ms)") === "edge GET /api/v1/workspaces/ws_1/tasks/tsk_2 200 35ms", "wrangler's line for an answer is kept as its parts");
  check(requestLine("[wrangler:info] GET /api/x?secret=1 200 OK (3ms)") === "edge GET /api/x 200 3ms", "without a query");
  check(requestLine("Error: something with a body in it") === null && !isRequestLine("✘ [ERROR] gateway_unavailable"), "any other line isn't kept");
  const worker = {
    log: ["podster-request web#1 start GET /api/v1/me\npodster-request web#1 en", "d 200 5ms\nsome other line\n", "podster-request web#2 start GET /api/v1/late\n"],
    times: [1_000, 2_000, 9_000],
  };
  const file = join(dir, "request-log.txt");
  const written = writeRequestLog(file, { label: "the Task Sheet", from: 500, to: 5_000 }, [{ name: "dashboard", worker }]);
  const text = readFileSync(file, "utf8");
  check(written === 2 && text.includes("dashboard web#1 start GET /api/v1/me") && text.includes("dashboard web#1 end 200 5ms"), "a line split across two pieces is joined, and the window's request lines are written");
  check(!text.includes("some other line") && !text.includes("/api/v1/late"), "other lines, and lines outside the window, aren't");

  // The NetLog.
  check(netLogArgs("/x/n.json").join(" ") === "--log-net-log=/x/n.json --net-log-capture-mode=Default", "the browser writes the NetLog in the default capture mode, which strips cookies and credentials");
  const offset = 1_000_000;
  const constants = { timeTickOffset: offset, logEventTypes: { REQUEST_ALIVE: 1 } };
  const event = (time, params) => JSON.stringify({ params, phase: 1, source: { id: 7, start_time: String(time), type: 1 }, time: String(time), type: 1 });
  const lines = [
    `{"constants":${JSON.stringify(constants)},`,
    '"events": [',
    `${event(100, { url: "http://app.localhost:1/api/v1/me?token=abc&x=1" })},`,
    `${event(5_000, { line: "GET /api/v1/workspaces/ws_1/tasks/tsk_2?q=hello HTTP/1.1\r\n", headers: ["Host: app.localhost:1", "Cookie: [21 bytes were stripped]"] })},`,
    `${event(5_050, { url: "http://app.localhost:1/api/v1/invitations/inv_ws1.abc.s3cretT0ken#frag", original_url: "https://app.localhost:1/invite/inv_ws1.abc.s3cretT0ken?next=%2Fw" })},`,
    `${event(5_100, { headers: ["HTTP/1.1 200 OK", "set-cookie: [stripped]", "content-type: application/json"] })},`,
    `${event(5_900, { url: "http://app.localhost:1/last-in-window" })}],`,
  ];
  const closed = join(dir, "netlog-closed.json");
  // As Chromium closes a log: the last event shares its line with the end of the events.
  writeFileSync(closed, `${lines.join("\n")}\n"polledData": {"socketPoolInfo": [], "later": "http://app.localhost:1/later"}}\n`);
  const [kept] = await keepNetLogWindows(closed, [{ label: "the Task Sheet", from: offset + 4_000, to: offset + 6_000 }], () => join(dir, "out.json"));
  const out = JSON.parse(readFileSync(kept.file, "utf8"));
  check(kept.events === 4 && out.events.length === 4 && out.constants.timeTickOffset === offset, "only the window's events are kept, the last one too, with the constants a viewer needs");
  const outText = JSON.stringify(out);
  check(!outText.includes("hello") && outText.includes("GET /api/v1/workspaces/ws_1/tasks/tsk_2?:q HTTP/1.1"), "a request line keeps its method and path template, and no query");
  check(!outText.includes("s3cret") && !outText.includes("frag") && !outText.includes("next") && outText.includes("http://app.localhost:1/api/v1/invitations/:x") && outText.includes("https://app.localhost:1/invite/:x?:q"), "a URL keeps its host and path template, and no token, query or fragment");
  check(!outText.includes("Host:") && !outText.includes("Cookie") && !outText.includes("content-type") && outText.includes("HTTP/1.1 200 OK"), "header lists keep only their status line");
  check(!outText.includes("token") && !outText.includes("/later") && !outText.includes("polledData"), "events outside the window, and the state at close, aren't kept");
  const unfinished = join(dir, "netlog-unfinished.json");
  writeFileSync(unfinished, `${lines.slice(0, 5).join("\n")}\n{"params":{"url":"http://app.lo`);
  const [partial] = await keepNetLogWindows(unfinished, [{ label: "stalled", from: offset, to: offset + 10_000 }], () => join(dir, "out-partial.json"));
  check(partial.events === 3, "a log whose browser never closed is read as far as it goes");
  check((await keepNetLogWindows(closed, [], () => join(dir, "none.json"))).length === 0, "no failed path, nothing is written");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
