// What qa07-logs-staging.mjs looks for in a `wrangler tail --format json` event, kept apart so it can be tried with no
// network. A hit is told by the Worker's name, the event's place and time, and the kind of field that held a marker,
// never by the marker or the text around it.
//
// Request headers are left out of the scan: a tail event carries the request's headers (cookies and the bearer token
// among them, which the tail itself redacts), and this run's markers are never sent in a header. So a marker in a
// header would go unseen, and the report says so.

/** The parts of an event a marker can hide in, each as text, by kind. */
export function eventParts(event) {
  const parts = [];
  for (const line of Array.isArray(event?.logs) ? event.logs : []) parts.push(["log", JSON.stringify(line?.message ?? line)]);
  for (const thrown of Array.isArray(event?.exceptions) ? event.exceptions : []) parts.push(["exception", JSON.stringify(thrown)]);
  for (const note of Array.isArray(event?.diagnosticsChannelEvents) ? event.diagnosticsChannelEvents : []) parts.push(["diagnostic", JSON.stringify(note)]);
  const url = event?.event?.request?.url;
  if (typeof url === "string") parts.push(["url", url]);
  // Everything else of the event: its outcome, its queue or alarm details, a response status. Headers are taken out.
  const { logs: _l, exceptions: _e, diagnosticsChannelEvents: _d, event: inner, ...top } = event ?? {};
  let rest = inner;
  if (inner?.request) {
    const { headers: _h, url: _u, ...request } = inner.request;
    rest = { ...inner, request };
  }
  parts.push(["other", JSON.stringify({ ...top, event: rest ?? null })]);
  return parts;
}

/**
 * Every hit in one tail's events: `{ worker, at, time, kind, count }`, where `at` is the event's place in the tail and
 * `count` how many of the markers that part held. Never the marker.
 */
export function markerHits(events, markers, worker) {
  const hits = [];
  events.forEach((event, at) => {
    for (const [kind, text] of eventParts(event)) {
      const count = markers.filter((marker) => marker && text.includes(marker)).length;
      if (count > 0) hits.push({ worker: event?.scriptName ?? worker, at, time: typeof event?.eventTimestamp === "number" ? new Date(event.eventTimestamp).toISOString() : "?", kind, count });
    }
  });
  return hits;
}

/** One hit as a line to print: the Worker, the event and the kind. */
export const hitLine = (hit) => `${hit.worker} event #${hit.at} at ${hit.time}: ${hit.kind} (${hit.count} marker${hit.count === 1 ? "" : "s"})`;

/**
 * What a tail held, in counts: events, log lines, exceptions, the events whose request path holds `pathNeedle` (the
 * run's room), and the names of the log lines' `at` fields that are plain codes, so a report can say which lines were
 * written without quoting one.
 */
export function tailSummary(events, pathNeedle) {
  let logs = 0;
  let exceptions = 0;
  let runRequests = 0;
  const outcomes = {};
  const codes = new Set();
  for (const event of events) {
    const lines = Array.isArray(event?.logs) ? event.logs : [];
    logs += lines.length;
    exceptions += Array.isArray(event?.exceptions) ? event.exceptions.length : 0;
    outcomes[event?.outcome ?? "?"] = (outcomes[event?.outcome ?? "?"] ?? 0) + 1;
    const url = event?.event?.request?.url;
    if (pathNeedle && typeof url === "string") {
      try {
        if (new URL(url).pathname.includes(pathNeedle)) runRequests += 1;
      } catch {}
    }
    for (const line of lines) {
      for (const piece of Array.isArray(line?.message) ? line.message : [line?.message]) {
        let value = piece;
        if (typeof piece === "string") {
          try {
            value = JSON.parse(piece);
          } catch {}
        }
        const at = value && typeof value === "object" ? value.at : null;
        if (typeof at === "string" && /^[a-z0-9_.]{1,64}$/.test(at)) codes.add(at);
      }
    }
  }
  return { events: events.length, logs, exceptions, runRequests, outcomes, codes: [...codes].sort() };
}
