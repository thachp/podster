import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_HELLO, type ParseReply, type ParseRequest, type RenderRequest } from "./protocol";
import { DRAW_LIMIT_MS, FRAME_PATH, PARSE_LIMIT_MS, requestDiagram, resetRenderer, RETRY_AFTER_MS, START_LIMIT_MS, type Outcome } from "./renderer";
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

/** Plays the frame: says hello when it appears, takes the port, and answers each request with `draw`, or never when it returns null. */
function frameDriver(draw: (request: RenderRequest) => object | null = (request) => ({ id: request.id, svg: SVG }), hello = true) {
  const requests: RenderRequest[] = [];
  const observer = new MutationObserver(() => {
    const frame = document.querySelector<HTMLIFrameElement>(`iframe[src="${FRAME_PATH}"]`);
    if (!frame || frame.dataset.driven || !hello) return;
    frame.dataset.driven = "1";
    const target = frame.contentWindow!;
    vi.spyOn(target, "postMessage").mockImplementation(((message: unknown, _origin: string, transfer?: Transferable[]) => {
      if (message !== FRAME_HELLO || !transfer?.[0]) return;
      const port = transfer[0] as MessagePort;
      port.onmessage = ({ data }: MessageEvent<RenderRequest>) => {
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
