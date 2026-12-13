// The local stack's request log for a failed heavy keyboard path (run-a11y.mjs). Two kinds of line count, and nothing else
// is written:
// - wrangler's own line for each request the dashboard's Worker answered, written once the answer's headers are back, and
// - the Workers' `podster-request` lines, which they print only when REQUEST_LOG is "1" (only run-a11y.mjs sets it): the web
//   Worker's forward and render reads, the gateway's whole request and each of its API calls, each with a start and an end.
// Each is reduced to its layer, method, path template, status and time. A path keeps route words and IDs and loses anything
// else, and no query, body, header or token is ever in one, so the file follows the logging rule (CLAUDE.md).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// A route word: lowercase letters in hyphenated parts, up to 40 characters, or a short one with digits (`v1`, `a2a`). A
// lowercase token or code with a digit in it is never one, and becomes `:x`.
const WORD = /^(?:(?=.{1,40}$)[a-z]+(?:-[a-z]+)*|[a-z][a-z0-9]{0,3})$/;
const ID = /^[a-z]{2,8}_[A-Za-z0-9_-]{1,128}$/;

/** A path with its route words and IDs, and `:x` for any other segment. The same rule as the Workers' copies. */
export function pathTemplate(pathname) {
  return pathname
    .split("/")
    .map((segment) => (segment === "" || WORD.test(segment) || ID.test(segment) ? segment : ":x"))
    .join("/");
}

const ANSI = /\u001b\[[0-9;]*m/g;
const OURS = /\bpodster-request ((?:web|render|gateway|api)#\d+ (?:start [A-Z]{1,10} \/[A-Za-z0-9_:/-]*|end \d{3} \d+ms|threw [A-Za-z]{1,40} \d+ms))\s*$/;
const WRANGLERS = /\b([A-Z]{3,7}) (\/\S*) (\d{3})\b[^(\n]*\((\d+)ms\)\s*$/;

/** A log line as the request log writes it, or null for any line that isn't one of the two kinds. */
export function requestLine(raw) {
  const line = raw.replace(ANSI, "");
  const ours = OURS.exec(line);
  if (ours) return ours[1];
  const wranglers = WRANGLERS.exec(line);
  if (wranglers) return `edge ${wranglers[1]} ${pathTemplate(wranglers[2].split("?")[0])} ${wranglers[3]} ${wranglers[4]}ms`;
  return null;
}

/** Whether a log line is a request line, so the end of a log printed after a failure can leave them out. */
export const isRequestLine = (raw) => requestLine(raw) !== null;

/** A Worker's log as whole lines, each with when it arrived. A line split across two pieces takes the second's time. */
function stampedLines(worker) {
  const lines = [];
  let pending = "";
  worker.log.forEach((piece, index) => {
    const parts = (pending + piece).split("\n");
    pending = parts.pop();
    for (const line of parts) lines.push([worker.times[index], line]);
  });
  if (pending) lines.push([worker.times.at(-1), pending]);
  return lines;
}

/**
 * Writes the request lines of `workers` ({ name, worker } each, worker as startWrangler returns it) that arrived between
 * `from` and `to`, in order of arrival. Returns how many it wrote.
 */
export function writeRequestLog(file, { label, from, to }, workers) {
  const lines = [];
  for (const { name, worker } of workers) {
    for (const [at, raw] of stampedLines(worker)) {
      if (at < from || at > to) continue;
      const line = requestLine(raw);
      if (line) lines.push([at, `${new Date(at).toISOString()} ${name} ${line}`]);
    }
  }
  lines.sort((a, b) => a[0] - b[0]);
  mkdirSync(dirname(file), { recursive: true });
  const head = [
    `# Request log for "${label}", ${new Date(from).toISOString()} to ${new Date(to).toISOString()}.`,
    "# Times are when this machine read each line. `edge` is wrangler's line for an answer the dashboard's Worker sent (headers back).",
    "# `web#N`/`render#N` are the web Worker's forward and render reads to the gateway, `gateway#N` the gateway's whole request,",
    "# `api#N` each gateway call to the API (and its Durable Object). Each layer numbers its own requests; start and end share N.",
  ];
  writeFileSync(file, `${[...head, ...lines.map(([, line]) => line)].join("\n")}\n`);
  return lines.length;
}
