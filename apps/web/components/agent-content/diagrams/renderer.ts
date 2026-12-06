import { FRAME_SCRIPT, PARSE_WORKER } from "virtual:podster-mermaid";
import { FRAME_HELLO, validLine, type DiagramTheme, type ErrorCode, type ParseReply, type RenderReply } from "./protocol";
import { sanitizeSvg, svgDataUrl } from "./sanitize";
import { LIMITS } from "./screen";

/**
 * The page's side of drawing (docs/spec/MERMAID.md D2.3, D3d, D3f, D4). One diagram at a time: Mermaid parses it in a worker
 * under 1 second, then draws it in one sandboxed frame under 3 seconds, and the page cleans the SVG and keeps an image of it.
 * A parse or a drawing that runs over is ended, its worker or frame removed, and after two of those no more diagrams are
 * drawn on this page until it reloads. When the worker or frame won't start, every diagram shows as code, and drawing is
 * tried again after 60 seconds.
 *
 * WebKit keeps the sandboxed frame on the page's own thread, so a slow drawing there blocks the page until it ends, and the
 * page's own timer can't fire to stop it (S0, security review M1). So each step's time is measured when its answer arrives,
 * and a step over its limit counts as a timeout even when the answer beat the timer. The page also has a budget for all its
 * drawing time, and past it diagrams pause. And when a probe shows the frame shares the page's thread, diagrams are drawn
 * only when the reader asks, one click per diagram ("ask"), so no diagram can block the page unasked.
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
/** All the parse and draw time one page may spend before the rest pause (M1). */
export const DRAW_BUDGET_MS = 6_000;
/** The probe keeps the frame busy this long and watches whether the page's timers still run. */
export const PROBE_SPIN_MS = 80;
const PROBE_TICK_MS = 10;

export type Drawn = { src: string; width: number; height: number };
/** `ask`: this browser draws on the page's own thread, so this diagram waits for the reader to ask. `config`: settings refused. */
export type Outcome = { drawn: Drawn } | { error: ErrorCode | "paused" | "per_page" | "ask" | "config"; line?: number };
type Listener = (outcome: Outcome) => void;
type Job = { key: string; source: string; theme: DiagramTheme; asked: boolean; listeners: Set<Listener> };

const cache = new Map<string, Outcome>();
let cachedBytes = 0;
const queue: Job[] = [];
let busy = false;
let timeouts = 0;
let unavailableUntil = 0;
let drawnKeys = new Set<string>();
let page = "";
/** Parse and draw time spent on this page, measured from send to answer. */
let spentMs = 0;
/** Whether the renderer frame shares the page's thread, once measured. Null until then. */
let sharesThread: boolean | null = null;
/** Raised whenever the worker and frame are torn down, so an answer from before can't count afterwards. */
let generation = 0;
/** Ends whatever step is waiting, as when the page changes. */
let abortWait: (() => void) | null = null;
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

/**
 * Counts that last until reload are per page: a client navigation to another path starts again, with a new worker and frame,
 * so nothing a room's diagrams did carries into the next room (security review L1).
 */
function samePage() {
  const here = typeof location === "undefined" ? "" : location.pathname;
  if (here === page) return;
  const first = page === "";
  page = here;
  timeouts = 0;
  spentMs = 0;
  drawnKeys = new Set();
  if (!first) tearDown();
}

function tearDown() {
  generation += 1;
  abortWait?.();
  endWorker();
  endFrame();
}

function remember(key: string, outcome: Outcome) {
  // Only finished images and the source's own faults are kept. A timeout or an outage is about this moment, not the text.
  if (!("drawn" in outcome) && outcome.error !== "syntax" && outcome.error !== "unsupported" && outcome.error !== "too_large" && outcome.error !== "config") return;
  cache.set(key, outcome);
  cachedBytes += "drawn" in outcome ? outcome.drawn.src.length : 0;
  while (cache.size > MAX_CACHED || cachedBytes > MAX_CACHED_BYTES) {
    const [oldest, value] = cache.entries().next().value as [string, Outcome];
    cachedBytes -= "drawn" in value ? value.drawn.src.length : 0;
    cache.delete(oldest);
  }
}

/** A diagram the reader asks for isn't held back by the budget, which only bounds drawing nobody asked for. */
const pausedFor = (asked: boolean) => timeouts >= TIMEOUTS_TO_PAUSE || (!asked && spentMs >= DRAW_BUDGET_MS);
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

const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

/**
 * Resolves with the reply and how long it took, "timeout" after `limit`, or "aborted" if the page changes. The time is measured
 * when the answer arrives, because a frame on the page's thread can hold the page's timer back until it's done.
 */
function withLimit<T>(send: (done: (reply: T) => void) => void, limit: number): Promise<{ reply: T | "timeout" | "aborted"; ms: number }> {
  return new Promise((resolve) => {
    const started = now();
    const finish = (reply: T | "timeout" | "aborted") => {
      clearTimeout(timer);
      abortWait = null;
      resolve({ reply, ms: now() - started });
    };
    const timer = setTimeout(() => finish("timeout"), limit);
    abortWait = () => finish("aborted");
    send(finish);
  });
}

/**
 * Counts a step over its limit as a timeout, whoever won the race, and its time toward the page's budget. A drawing the reader
 * asked for is their own choice of time, so it doesn't use up the budget, though it still counts as a timeout if it runs over.
 */
function charge(ms: number, limit: number, timedOut: boolean, asked: boolean) {
  if (!asked) spentMs += Math.max(ms, timedOut ? limit : 0);
  if (timedOut || ms > limit) timeouts += 1;
}

/**
 * Whether the frame runs on the page's thread: the frame busies itself for PROBE_SPIN_MS while the page's timer ticks. On a
 * thread of its own the ticks keep coming; on the page's they stop for the whole spin. A busy page reads as shared, which
 * only means asking before drawing.
 */
async function probeThread(): Promise<boolean | null> {
  const id = ++nextId;
  const ticks: number[] = [];
  const timer = setInterval(() => ticks.push(now()), PROBE_TICK_MS);
  const started = now();
  const { reply } = await withLimit<Exclude<RenderReply, { ready: true }>>((done) => {
    pendingDraw = (answer) => answer.id === id && done(answer);
    port!.postMessage({ id, spin: PROBE_SPIN_MS });
  }, START_LIMIT_MS);
  pendingDraw = null;
  clearInterval(timer);
  // Cut off by a new page: nothing was measured, so the next frame probes again rather than staying in one mode.
  if (reply === "aborted") return null;
  if (reply === "timeout" || !("spun" in reply)) return true;
  const marks = [started, ...ticks, now()];
  let gap = 0;
  for (let index = 1; index < marks.length; index += 1) gap = Math.max(gap, marks[index] - marks[index - 1]);
  return gap >= PROBE_SPIN_MS * 0.75;
}

function outage(): Outcome {
  unavailableUntil = Date.now() + RETRY_AFTER_MS;
  endWorker();
  endFrame();
  return { error: "unavailable" };
}

const UNAVAILABLE: Outcome = { error: "unavailable" };

async function run(job: Job): Promise<Outcome> {
  if (pausedFor(job.asked)) return { error: "paused" };
  if (unavailable()) return UNAVAILABLE;
  if (sharesThread === true && !job.asked) return { error: "ask" };
  const at = generation;
  if (!(await startWorker())) return at === generation ? outage() : UNAVAILABLE;
  const id = ++nextId;
  const parse = await withLimit<Exclude<ParseReply, { ready: true }>>((done) => {
    pendingParse = (reply) => reply.id === id && done(reply);
    worker!.onmessage = ({ data }: MessageEvent<ParseReply>) => {
      if (!("ready" in data)) pendingParse?.(data);
    };
    worker!.postMessage({ id, source: job.source });
  }, PARSE_LIMIT_MS);
  pendingParse = null;
  if (parse.reply === "aborted" || at !== generation) return UNAVAILABLE;
  charge(parse.ms, PARSE_LIMIT_MS, parse.reply === "timeout", job.asked);
  if (parse.reply === "timeout") {
    endWorker();
    return { error: "timeout" };
  }
  if (!parse.reply.ok) return parse.reply.error === "syntax" ? { error: "syntax", line: validLine(parse.reply.line) } : { error: parse.reply.error === "config" ? "config" : "unsupported" };

  if (!(await startFrame())) return at === generation ? outage() : UNAVAILABLE;
  if (sharesThread === null) {
    const measured = await probeThread();
    // An answer from before a new page doesn't decide the mode either.
    if (at !== generation) return UNAVAILABLE;
    sharesThread = measured;
  }
  if (sharesThread !== false && !job.asked) return sharesThread === null ? UNAVAILABLE : { error: "ask" };
  const draw = await withLimit<Exclude<RenderReply, { ready: true }>>((done) => {
    pendingDraw = (reply) => reply.id === id && done(reply);
    port!.postMessage({ id, source: job.source, theme: job.theme });
  }, DRAW_LIMIT_MS);
  pendingDraw = null;
  if (draw.reply === "aborted" || at !== generation) return UNAVAILABLE;
  charge(draw.ms, DRAW_LIMIT_MS, draw.reply === "timeout", job.asked);
  if (draw.reply === "timeout") {
    endFrame();
    return { error: "timeout" };
  }
  const drawn = draw.reply;
  if ("spun" in drawn) return UNAVAILABLE;
  if ("error" in drawn) return { error: drawn.error, line: validLine(drawn.line) };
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
  // Waiting for the reader isn't drawing, so it doesn't use up one of the page's 30.
  if (!("drawn" in outcome) && outcome.error === "ask") drawnKeys.delete(job.key);
  job.listeners.forEach((listener) => listener(outcome));
  busy = false;
  void pump();
}

/**
 * Calls back once, never during this call. Returns how to stop waiting. `asked` is the reader's own click, which is what draws
 * a diagram where the frame shares the page's thread.
 */
export function requestDiagram(source: string, theme: DiagramTheme, listener: Listener, { asked = false }: { asked?: boolean } = {}): () => void {
  samePage();
  const key = cacheKey(source, theme);
  let live = true;
  const answer = (outcome: Outcome) => queueMicrotask(() => live && listener(outcome));
  const cached = cache.get(key);
  if (cached) {
    answer(cached);
    return () => void (live = false);
  }
  if (pausedFor(asked)) answer({ error: "paused" });
  else if (unavailable()) answer({ error: "unavailable" });
  else if (sharesThread === true && !asked) answer({ error: "ask" });
  else if (!drawnKeys.has(key) && drawnKeys.size >= LIMITS.perPage) answer({ error: "per_page" });
  else {
    drawnKeys.add(key);
    const queued = queue.find((job) => job.key === key);
    const wrapped: Listener = (outcome) => live && listener(outcome);
    if (queued) {
      queued.listeners.add(wrapped);
      queued.asked ||= asked;
    } else queue.push({ key, source, theme, asked, listeners: new Set([wrapped]) });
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
  spentMs = 0;
  sharesThread = null;
  generation = 0;
  abortWait = null;
  pendingDraw = null;
  pendingParse = null;
}
