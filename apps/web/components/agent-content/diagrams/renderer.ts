import { FRAME_SCRIPT, PARSE_WORKER } from "virtual:podster-mermaid";
import { FRAME_HELLO, type DiagramTheme, type ErrorCode, type ParseReply, type RenderReply } from "./protocol";
import { sanitizeSvg, svgDataUrl } from "./sanitize";
import { LIMITS } from "./screen";

/**
 * The page's side of drawing (docs/spec/MERMAID.md D2.3, D3d, D3f, D4). One diagram at a time: Mermaid parses it in a worker
 * under 1 second, then draws it in one sandboxed frame under 3 seconds, and the page cleans the SVG and keeps an image of it.
 * A parse or a drawing that runs over is ended, its worker or frame removed, and after two of those no more diagrams are
 * drawn on this page until it reloads. When the worker or frame won't start, every diagram shows as code, and drawing is
 * tried again after 60 seconds.
 */

export const PARSE_LIMIT_MS = 1_000;
export const DRAW_LIMIT_MS = 3_000;
export const START_LIMIT_MS = 5_000;
export const RETRY_AFTER_MS = 60_000;
export const IDLE_REMOVE_MS = 60_000;
export const TIMEOUTS_TO_PAUSE = 2;
export const MAX_CACHED = 100;
export const MAX_CACHED_BYTES = 20 * 1024 * 1024;
export const FRAME_PATH = "/frames/mermaid";

export type Drawn = { src: string; width: number; height: number };
export type Outcome = { drawn: Drawn } | { error: ErrorCode | "paused" | "per_page"; line?: number };
type Listener = (outcome: Outcome) => void;
type Job = { key: string; source: string; theme: DiagramTheme; listeners: Set<Listener> };

const cache = new Map<string, Outcome>();
let cachedBytes = 0;
const queue: Job[] = [];
let busy = false;
let timeouts = 0;
let unavailableUntil = 0;
let drawnKeys = new Set<string>();
let page = "";

let worker: Worker | null = null;
let workerReady: Promise<boolean> | null = null;
let frame: HTMLIFrameElement | null = null;
let port: MessagePort | null = null;
let frameReady: Promise<boolean> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;

/** Source, theme and Mermaid's build, which the frame script's content-hashed name stands for. */
export function cacheKey(source: string, theme: DiagramTheme) {
  let hash = 0x811c9dc5;
  const text = `${FRAME_SCRIPT}\u0000${theme}\u0000${source}`;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${theme}:${source.length}:${(hash >>> 0).toString(36)}:${source}`;
}

/** Counts that last until reload are per page: a client navigation to another path starts again. */
function samePage() {
  const here = typeof location === "undefined" ? "" : location.pathname;
  if (here === page) return;
  page = here;
  timeouts = 0;
  drawnKeys = new Set();
}

function remember(key: string, outcome: Outcome) {
  // Only finished images and the source's own faults are kept. A timeout or an outage is about this moment, not the text.
  if (!("drawn" in outcome) && outcome.error !== "syntax" && outcome.error !== "unsupported" && outcome.error !== "too_large") return;
  cache.set(key, outcome);
  cachedBytes += "drawn" in outcome ? outcome.drawn.src.length : 0;
  while (cache.size > MAX_CACHED || cachedBytes > MAX_CACHED_BYTES) {
    const [oldest, value] = cache.entries().next().value as [string, Outcome];
    cachedBytes -= "drawn" in value ? value.drawn.src.length : 0;
    cache.delete(oldest);
  }
}

const paused = () => timeouts >= TIMEOUTS_TO_PAUSE;
const unavailable = () => Date.now() < unavailableUntil;

function endWorker() {
  worker?.terminate();
  worker = null;
  workerReady = null;
}

function endFrame() {
  frame?.remove();
  frame = null;
  port?.close();
  port = null;
  frameReady = null;
}

/** Nothing drawn for a while: the frame goes, and comes back with the next diagram. */
function scheduleIdle() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (!busy && queue.length === 0) {
      endFrame();
      endWorker();
    }
  }, IDLE_REMOVE_MS);
}

function startWorker(): Promise<boolean> {
  if (workerReady) return workerReady;
  workerReady = new Promise<boolean>((resolve) => {
    let started: Worker;
    try {
      started = new Worker(PARSE_WORKER);
    } catch {
      return resolve(false);
    }
    worker = started;
    const timer = setTimeout(() => resolve(false), START_LIMIT_MS);
    started.onmessage = ({ data }: MessageEvent<ParseReply>) => {
      if ("ready" in data) {
        clearTimeout(timer);
        resolve(true);
      }
    };
    started.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
  return workerReady;
}

function startFrame(): Promise<boolean> {
  if (frameReady) return frameReady;
  frameReady = new Promise<boolean>((resolve) => {
    if (typeof MessageChannel === "undefined") return resolve(false);
    const made = document.createElement("iframe");
    made.setAttribute("sandbox", "allow-scripts");
    made.setAttribute("referrerpolicy", "no-referrer");
    made.setAttribute("aria-hidden", "true");
    made.setAttribute("tabindex", "-1");
    made.title = "Diagram renderer";
    made.src = FRAME_PATH;
    // Laid out, so Mermaid can measure text, but out of sight and out of the way.
    made.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:800px;border:0;visibility:hidden;pointer-events:none";
    const timer = setTimeout(() => finish(false), START_LIMIT_MS);
    function finish(ok: boolean) {
      clearTimeout(timer);
      window.removeEventListener("message", hello);
      resolve(ok);
    }
    function hello(event: MessageEvent) {
      // Only this frame's own first word. Its origin is opaque, so it's known by its window, not its origin.
      if (event.source !== made.contentWindow || event.data !== FRAME_HELLO || port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }: MessageEvent<RenderReply>) => {
        if ("ready" in data) finish(true);
        else pendingDraw?.(data);
      };
      made.contentWindow?.postMessage(FRAME_HELLO, "*", [channel.port2]);
    }
    window.addEventListener("message", hello);
    frame = made;
    document.body.appendChild(made);
  });
  return frameReady;
}

let pendingParse: ((reply: Exclude<ParseReply, { ready: true }>) => void) | null = null;
let pendingDraw: ((reply: Exclude<RenderReply, { ready: true }>) => void) | null = null;

/** Resolves with the reply, or "timeout" after `limit`. */
function withLimit<T>(send: (done: (reply: T) => void) => void, limit: number): Promise<T | "timeout"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), limit);
    send((reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
}

function outage(): Outcome {
  unavailableUntil = Date.now() + RETRY_AFTER_MS;
  endWorker();
  endFrame();
  return { error: "unavailable" };
}

async function run(job: Job): Promise<Outcome> {
  if (paused()) return { error: "paused" };
  if (unavailable()) return { error: "unavailable" };
  if (!(await startWorker())) return outage();
  const id = ++nextId;
  const parsed = await withLimit<Exclude<ParseReply, { ready: true }>>((done) => {
    pendingParse = (reply) => reply.id === id && done(reply);
    worker!.onmessage = ({ data }: MessageEvent<ParseReply>) => {
      if (!("ready" in data)) pendingParse?.(data);
    };
    worker!.postMessage({ id, source: job.source });
  }, PARSE_LIMIT_MS);
  pendingParse = null;
  if (parsed === "timeout") {
    endWorker();
    timeouts += 1;
    return { error: "timeout" };
  }
  if (!parsed.ok) return parsed.error === "syntax" ? { error: "syntax", line: parsed.line } : { error: "unsupported" };

  if (!(await startFrame())) return outage();
  const drawn = await withLimit<Exclude<RenderReply, { ready: true }>>((done) => {
    pendingDraw = (reply) => reply.id === id && done(reply);
    port!.postMessage({ id, source: job.source, theme: job.theme });
  }, DRAW_LIMIT_MS);
  pendingDraw = null;
  if (drawn === "timeout") {
    endFrame();
    timeouts += 1;
    return { error: "timeout" };
  }
  if ("error" in drawn) return { error: drawn.error, line: drawn.line };
  const clean = sanitizeSvg(drawn.svg);
  if ("error" in clean) return { error: clean.error };
  return { drawn: { src: svgDataUrl(clean.svg), width: clean.width, height: clean.height } };
}

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return scheduleIdle();
  busy = true;
  clearTimeout(idle);
  let outcome: Outcome;
  try {
    outcome = await run(job);
  } catch {
    outcome = outage();
  }
  remember(job.key, outcome);
  job.listeners.forEach((listener) => listener(outcome));
  busy = false;
  void pump();
}

/** Calls back once, never during this call. Returns how to stop waiting. */
export function requestDiagram(source: string, theme: DiagramTheme, listener: Listener): () => void {
  samePage();
  const key = cacheKey(source, theme);
  let live = true;
  const answer = (outcome: Outcome) => queueMicrotask(() => live && listener(outcome));
  const cached = cache.get(key);
  if (cached) {
    answer(cached);
    return () => void (live = false);
  }
  if (paused()) answer({ error: "paused" });
  else if (unavailable()) answer({ error: "unavailable" });
  else if (!drawnKeys.has(key) && drawnKeys.size >= LIMITS.perPage) answer({ error: "per_page" });
  else {
    drawnKeys.add(key);
    const queued = queue.find((job) => job.key === key);
    const wrapped: Listener = (outcome) => live && listener(outcome);
    if (queued) queued.listeners.add(wrapped);
    else queue.push({ key, source, theme, listeners: new Set([wrapped]) });
    void pump();
    return () => {
      live = false;
      const waiting = queue.find((job) => job.key === key);
      if (waiting) {
        waiting.listeners.delete(wrapped);
        if (waiting.listeners.size === 0) queue.splice(queue.indexOf(waiting), 1);
      }
    };
  }
  return () => void (live = false);
}

/** For tests: a fresh page. */
export function resetRenderer() {
  endWorker();
  endFrame();
  clearTimeout(idle);
  cache.clear();
  cachedBytes = 0;
  queue.length = 0;
  busy = false;
  timeouts = 0;
  unavailableUntil = 0;
  drawnKeys = new Set();
  page = "";
  pendingDraw = null;
  pendingParse = null;
}
