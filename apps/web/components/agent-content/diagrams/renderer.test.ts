import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_HELLO, type ParseReply, type ParseRequest, type RenderRequest } from "./protocol";
import { DRAW_BUDGET_MS, DRAW_LIMIT_MS, FRAME_PATH, PARSE_LIMIT_MS, PROBE_SPIN_MS, requestDiagram, resetRenderer, RETRY_AFTER_MS, START_LIMIT_MS, type Outcome } from "./renderer";
import { LIMITS } from "./screen";

/** The parse worker, faked at its messages. `answer` decides each reply; returning null never replies. */
class FakeWorker {
  static all: FakeWorker[] = [];
  static answer: (request: ParseRequest) => ParseReply | null = (request) => ({ id: request.id, ok: true });
  onmessage: ((event: { data: ParseReply }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: ParseRequest[] = [];
  terminated = false;
  constructor(public url: string) {
    FakeWorker.all.push(this);
    queueMicrotask(() => this.onmessage?.({ data: { ready: true } }));
  }
  postMessage(request: ParseRequest) {
    this.sent.push(request);
    const reply = FakeWorker.answer(request);
    if (reply) queueMicrotask(() => this.onmessage?.({ data: reply }));
  }
  terminate() {
    this.terminated = true;
  }
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" id="d1" viewBox="0 0 120 40"><rect width="10" height="10"/><text>ok</text></svg>';

/**
 * Plays the frame: says hello when it appears, takes the port, and answers each request with `draw`, or never when it returns
 * null. Its probe answers at once, as a frame on its own thread does, unless `sharesThread`, when it blocks this thread for
 * the whole spin, as WebKit's frame blocks the page.
 */
function frameDriver(draw: (request: RenderRequest) => object | null = (request) => ({ id: request.id, svg: SVG }), hello = true, sharesThread: boolean | "never answers" = false) {
  const requests: RenderRequest[] = [];
  const observer = new MutationObserver(() => {
    const frame = document.querySelector<HTMLIFrameElement>(`iframe[src="${FRAME_PATH}"]`);
    if (!frame || frame.dataset.driven || !hello) return;
    frame.dataset.driven = "1";
    const target = frame.contentWindow!;
    vi.spyOn(target, "postMessage").mockImplementation(((message: unknown, _origin: string, transfer?: Transferable[]) => {
      if (message !== FRAME_HELLO || !transfer?.[0]) return;
      const port = transfer[0] as MessagePort;
      port.onmessage = ({ data }: MessageEvent<RenderRequest | { id: number; spin: number }>) => {
        if ("spin" in data) {
          if (sharesThread === "never answers") return;
          const until = performance.now() + (sharesThread === true ? data.spin : 0);
          while (performance.now() < until) {
            // Blocking this thread, on purpose.
          }
          port.postMessage({ id: data.id, spun: true });
          return;
        }
        requests.push(data);
        const reply = draw(data);
        if (reply) port.postMessage(reply);
      };
      port.postMessage({ ready: true });
    }) as typeof target.postMessage);
    window.dispatchEvent(new MessageEvent("message", { data: FRAME_HELLO, source: target }));
  });
  observer.observe(document.body, { childList: true });
  return { requests, stop: () => observer.disconnect() };
}

const ask = (source: string, theme: "light" | "dark" = "light") => new Promise<Outcome>((resolve) => requestDiagram(source, theme, resolve));
const settle = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  resetRenderer();
  FakeWorker.all = [];
  FakeWorker.answer = (request) => ({ id: request.id, ok: true });
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  resetRenderer();
  document.body.innerHTML = "";
});

describe("the diagram renderer, with the worker and frame faked at their messages (MERMAID.md D3d, D3f, D4)", () => {
  it("parses in the worker, draws in a sandboxed frame, and hands back a cleaned image", async () => {
    const driver = frameDriver();
    const outcome = await ask("flowchart LR\n A --> B", "dark");
    driver.stop();
    expect(outcome).toMatchObject({ drawn: { width: 120, height: 40 } });
    expect("drawn" in outcome && outcome.drawn.src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(FakeWorker.all[0].sent).toEqual([{ id: 1, source: "flowchart LR\n A --> B" }]);
    expect(driver.requests).toEqual([{ id: 1, source: "flowchart LR\n A --> B", theme: "dark" }]);
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("stops at a syntax error in the parse step, and never makes the frame", async () => {
    FakeWorker.answer = (request) => ({ id: request.id, ok: false, error: "syntax", line: 7 });
    expect(await ask("erDiagram\n bad")).toEqual({ error: "syntax", line: 7 });
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("keeps a finished image by source and theme, and draws again for the other theme", async () => {
    const driver = frameDriver();
    await ask("flowchart LR\n A --> B");
    await ask("flowchart LR\n A --> B");
    expect(driver.requests).toHaveLength(1);
    await ask("flowchart LR\n A --> B", "dark");
    expect(driver.requests).toHaveLength(2);
    driver.stop();
  });

  it("ends a parse after 1 s and a drawing after 3 s, then pauses the page after two (MM-16)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    FakeWorker.answer = (request) => (request.source.includes("hang") ? null : { id: request.id, ok: true });
    const driver = frameDriver((request) => (request.source.includes("slow") ? null : { id: request.id, svg: SVG }));
    const parse = ask("flowchart LR\n hang");
    await settle(PARSE_LIMIT_MS + 10);
    expect(await parse).toEqual({ error: "timeout" });
    expect(FakeWorker.all[0].terminated).toBe(true);

    const draw = ask("flowchart LR\n slow");
    await settle(200);
    await settle(DRAW_LIMIT_MS + 10);
    expect(await draw).toEqual({ error: "timeout" });
    // The frame that ran over is gone.
    expect(document.querySelector("iframe")).toBeNull();

    expect(await ask("flowchart LR\n A --> B")).toEqual({ error: "paused" });
    driver.stop();
  });

  it("shows code when the frame won't start, and tries again after 60 s (MM-24)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = frameDriver(undefined, false);
    const first = ask("flowchart LR\n A --> B");
    await settle(START_LIMIT_MS + 10);
    expect(await first).toEqual({ error: "unavailable" });
    expect(await ask("flowchart LR\n C --> D")).toEqual({ error: "unavailable" });
    silent.stop();

    await settle(RETRY_AFTER_MS);
    const driver = frameDriver();
    const again = ask("flowchart LR\n C --> D");
    await settle(100);
    expect(await again).toMatchObject({ drawn: { width: 120 } });
    driver.stop();
  });

  it("shows code when the worker can't be made", async () => {
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("refused");
        }
      },
    );
    expect(await ask("flowchart LR\n A --> B")).toEqual({ error: "unavailable" });
  });

  it("draws at most 30 different diagrams on a page", async () => {
    const driver = frameDriver();
    for (let index = 0; index < LIMITS.perPage; index += 1) expect(await ask(`flowchart LR\n A${index} --> B`)).toHaveProperty("drawn");
    expect(await ask("flowchart LR\n one --> more")).toEqual({ error: "per_page" });
    // One already drawn still shows.
    expect(await ask("flowchart LR\n A0 --> B")).toHaveProperty("drawn");
    driver.stop();
  });

  it("refuses an answer that isn't a clean, sized SVG", async () => {
    const driver = frameDriver((request) => ({ id: request.id, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20000 10"/>' }));
    expect(await ask("flowchart LR\n A --> B")).toEqual({ error: "too_large" });
    driver.stop();
  });
});

describe("the page's thread, the security review's M1", () => {
  /** A clock the fake frame moves on, as a slow drawing on the page's thread would. */
  let clock = 0;
  const slowFrame = (costs: Record<string, number>) => {
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    return frameDriver((request) => {
      clock += Object.entries(costs).find(([word]) => request.source.includes(word))?.[1] ?? 0;
      return { id: request.id, svg: SVG };
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it("counts a drawing over 3 s as a timeout even when its answer beats the timer, and pauses after two", async () => {
    const driver = slowFrame({ slow: DRAW_LIMIT_MS + 500 });
    // The answer arrives first, so the picture is kept, but the time it took still counts.
    expect(await ask("flowchart LR\n slow1 --> B")).toHaveProperty("drawn");
    expect(await ask("flowchart LR\n slow2 --> B")).toHaveProperty("drawn");
    expect(await ask("flowchart LR\n A --> B")).toEqual({ error: "paused" });
    driver.stop();
  });

  it("pauses once the page has spent its drawing budget, each drawing under the limit", async () => {
    const each = DRAW_LIMIT_MS - 500;
    const driver = slowFrame({ step: each });
    const allowed = Math.ceil(DRAW_BUDGET_MS / each);
    for (let index = 0; index < allowed; index += 1) expect(await ask(`flowchart LR\n step${index} --> B`)).toHaveProperty("drawn");
    expect(await ask("flowchart LR\n step-more --> B")).toEqual({ error: "paused" });
    // The reader can still ask for one: the budget bounds only drawing nobody asked for.
    expect(await new Promise<Outcome>((resolve) => requestDiagram("flowchart LR\n step-asked --> B", "light", resolve, { asked: true }))).toHaveProperty("drawn");
    driver.stop();
  });

  it("asks the reader before drawing where the frame shares the page's thread, and draws when asked", async () => {
    const driver = frameDriver(undefined, true, true);
    expect(await ask("flowchart LR\n A --> B")).toEqual({ error: "ask" });
    // Known now: the next diagram asks at once, without parsing.
    const parses = FakeWorker.all[0].sent.length;
    expect(await ask("flowchart LR\n C --> D")).toEqual({ error: "ask" });
    expect(FakeWorker.all[0].sent).toHaveLength(parses);
    expect(driver.requests).toEqual([]);
    const asked = await new Promise<Outcome>((resolve) => requestDiagram("flowchart LR\n A --> B", "light", resolve, { asked: true }));
    expect(asked).toHaveProperty("drawn");
    expect(driver.requests).toHaveLength(1);
    expect(PROBE_SPIN_MS).toBeLessThanOrEqual(100);
    driver.stop();
  });

  it("draws without asking where the frame has its own thread", async () => {
    const driver = frameDriver();
    expect(await ask("flowchart LR\n A --> B")).toHaveProperty("drawn");
    driver.stop();
  });

  it("refuses settings that Mermaid itself found, and takes a line only as a whole number from 1 to 9999 (L2, L4)", async () => {
    FakeWorker.answer = (request) => (request.source.includes("config") ? { id: request.id, ok: false, error: "config" } : { id: request.id, ok: false, error: "syntax", line: request.source.includes("zero") ? 0 : request.source.includes("big") ? 10_000 : 2.5 });
    expect(await ask("flowchart LR\n config --> B")).toEqual({ error: "config" });
    for (const word of ["zero", "big", "half"]) expect(await ask(`flowchart LR\n ${word} --> B`)).toEqual({ error: "syntax", line: undefined });
  });

  it("tears the worker and frame down on a new page, and an answer from before doesn't count there (L1)", async () => {
    const driver = frameDriver();
    await ask("flowchart LR\n A --> B");
    expect(document.querySelector("iframe")).not.toBeNull();
    window.history.pushState({}, "", "/w/ws_other/overview");
    await ask("flowchart LR\n C --> D");
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(FakeWorker.all).toHaveLength(2);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    window.history.pushState({}, "", "/");
    driver.stop();
  });

  it("probes again in a fresh frame when a new page cuts the probe off, rather than staying in one mode", async () => {
    const stuck = frameDriver(undefined, true, "never answers");
    const first = ask("flowchart LR\n A --> B");
    await vi.waitFor(() => expect(document.querySelector("iframe")?.dataset.driven).toBe("1"));
    stuck.stop();
    const driver = frameDriver();
    window.history.pushState({}, "", "/w/ws_next/overview");
    const second = await ask("flowchart LR\n C --> D");
    expect(await first).toEqual({ error: "unavailable" });
    // Measured again on the new page's frame, which has its own thread, so it draws without asking.
    expect(second).toHaveProperty("drawn");
    window.history.pushState({}, "", "/");
    driver.stop();
  });
});
