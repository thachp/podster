// Chromium's NetLog for the accessibility run's keyboard part: the network stack's own record of each request, which says
// whether it waited for a socket (a full pool shows as SOCKET_POOL_STALLED_MAX_SOCKETS_PER_GROUP), was sent on one, and got
// its headers back. A performance trace can't: Playwright's Chromium puts no network-stack events in one. The browser writes
// the whole run's log to a file (--log-net-log, default capture mode, which strips cookies and credentials) and only a failed
// heavy path keeps a part of it: the events in that path's window, with each header list down to its status line and each
// URL and request line down to its path template (route words and IDs, no query), as a file that Chrome's NetLog viewer
// (netlog-viewer.appspot.com) opens. The whole file is deleted either way.
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { pathTemplate } from "./request-log.mjs";

/** Chromium's switches for writing the log to `file`. */
export const netLogArgs = (file) => [`--log-net-log=${file}`, "--net-log-capture-mode=Default"];

// Every URL keeps its scheme, host and path template (route words and IDs only, as the request log's), and loses its query
// and fragment; every request line (`GET /path?query HTTP/1.1`) keeps its method and path template. A path segment that
// isn't a route word or an ID, such as an invitation's token, is `:x`.
const URL_IN_TEXT = /\b(https?|wss?):\/\/([^/\s"?#]+)([^\s"?#]*)(\?[^\s"#]*)?(#[^\s"]*)?/g;
const REQUEST_IN_TEXT = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT) (\/[^\s"?#]*)(\?[^\s"#]*)?(#[^\s"]*)?/g;
const templated = (path, query) => `${pathTemplate(path || "/")}${query ? "?:q" : ""}`;
export const scrubText = (text) =>
  text.replace(URL_IN_TEXT, (_, scheme, host, path, query) => `${scheme}://${host}${templated(path, query)}`).replace(REQUEST_IN_TEXT, (_, method, path, query) => `${method} ${templated(path, query)}`);

/** A header list down to its status line (`HTTP/1.1 200 OK`), if it has one: no header's name or value is kept. */
const statusOnly = (headers) => (Array.isArray(headers) ? headers.filter((line) => typeof line === "string" && /^HTTP\/[\d.]+ \d{3}\b/.test(line)).map((line) => line.slice(0, 40)) : []);

/** An event's params with header lists down to their status line and every URL and request line templated, however deep. */
function scrubbed(value) {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map(scrubbed);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, name === "headers" ? statusOnly(inner) : scrubbed(inner)]));
  return value;
}

/**
 * Reads the log at `file` a line at a time (it can be large, and unfinished when the browser was never closed) and writes
 * each window's events to `outFor(window)`. A window is { label, from, to } in this machine's milliseconds. Returns each
 * written file with its event count.
 */
export async function keepNetLogWindows(file, windows, outFor) {
  if (!windows.length) return [];
  let constants = null;
  const kept = windows.map(() => []);
  let inEvents = false;
  const lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const raw of lines) {
    const line = raw.trim();
    if (constants === null) {
      if (line.startsWith('{"constants":')) constants = JSON.parse(`${line.replace(/,$/, "").slice('{"constants":'.length)}`);
      continue;
    }
    if (!inEvents) {
      inEvents = line.startsWith('"events"');
      continue;
    }
    // The events end with `]`, and what follows is the state at close, not a record of the window.
    if (line.startsWith("]")) break;
    // A closed log's last event shares its line with the `]` that ends the events (`...}],`).
    let text = line.replace(/,$/, "");
    const last = text.endsWith("}]");
    if (last) text = text.slice(0, -1);
    let event;
    try {
      event = JSON.parse(text);
    } catch {
      // The last line of a log whose browser never closed can be cut short.
      continue;
    }
    const at = Number(event.time) + Number(constants.timeTickOffset);
    windows.forEach(({ from, to }, index) => {
      if (at >= from && at <= to) kept[index].push(event.params ? { ...event, params: scrubbed(event.params) } : event);
    });
    if (last) break;
  }
  if (constants === null) return [];
  return windows.map((window, index) => {
    const out = outFor(window);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `{"constants":${JSON.stringify(constants)},\n"events":[\n${kept[index].map((event) => JSON.stringify(event)).join(",\n")}\n]}\n`);
    return { file: out, events: kept[index].length };
  });
}
