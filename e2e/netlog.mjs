// Chromium's NetLog for the accessibility run's keyboard part: the network stack's own record of each request, which says
// whether it waited for a socket (a full pool shows as SOCKET_POOL_STALLED_MAX_SOCKETS_PER_GROUP), was sent on one, and got
// its headers back. A performance trace can't: Playwright's Chromium puts no network-stack events in one. The browser writes
// the whole run's log to a file (--log-net-log, default capture mode, which strips cookies and credentials) and only a failed
// heavy path keeps a part of it: the events in that path's window, with each header list down to its status line and every
// query value emptied, as a file that Chrome's NetLog viewer (netlog-viewer.appspot.com) opens. The whole file is deleted either way.
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

/** Chromium's switches for writing the log to `file`. */
export const netLogArgs = (file) => [`--log-net-log=${file}`, "--net-log-capture-mode=Default"];

/** Every query value in a string emptied, its names kept: `/a?b=1&c=2` is `/a?b=&c=`. */
const withoutQueryValues = (text) => text.replace(/([?&][^=&#\s"]*)=[^&#\s"]*/g, "$1=");

/** A header list down to its status line (`HTTP/1.1 200 OK`), if it has one: no header's name or value is kept. */
const statusOnly = (headers) => (Array.isArray(headers) ? headers.filter((line) => typeof line === "string" && /^HTTP\/[\d.]+ \d{3}\b/.test(line)).map((line) => line.slice(0, 40)) : []);

/** An event's params with header lists down to their status line and no query values, however deep. */
function scrubbed(value) {
  if (typeof value === "string") return withoutQueryValues(value);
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
