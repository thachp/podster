import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CACHED_NODES, MAX_STOPPING_WORKERS, PARSE_TIME_LIMIT_MS, WORKER_RETRY_AFTER_MS, WORKER_START_LIMIT_MS, WORKER_STOP_GRACE_MS } from "./limits";
import { cachedParse, prioritizeParse, requestParse, resetParseClient } from "./parse-client";
import { FakeWorker } from "./test-worker";

beforeEach(() => {
  FakeWorker.reset();
  resetParseClient();
  vi.stubGlobal("Worker", FakeWorker);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("parsing in a worker", () => {
  it("sends one body at a time, once the worker is ready", () => {
    const [first, second] = [vi.fn(), vi.fn()];
    requestParse("one", first);
    requestParse("two", second);
    expect(FakeWorker.last.asked).toEqual([]);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["one"]);
    FakeWorker.last.answer();
    expect(first).toHaveBeenCalledOnce();
    expect(first.mock.calls[0][0].tree.children).toHaveLength(1);
    expect(FakeWorker.last.asked).toEqual(["one", "two"]);
  });

  it("ends the worker past the time limit, reports failure, and goes on with a new one", () => {
    const [slow, next] = [vi.fn(), vi.fn()];
    requestParse("slow", slow);
    requestParse("next", next);
    const worker = FakeWorker.last;
    worker.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS - 1);
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(true);
    expect(slow).toHaveBeenCalledWith(null);
    expect(FakeWorker.last).not.toBe(worker);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["next"]);
  });

  it("doesn't count the worker's start against the limit", () => {
    const listener = vi.fn();
    requestParse("text", listener);
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS * 10);
    expect(listener).not.toHaveBeenCalled();
    FakeWorker.last.ready();
    FakeWorker.last.answer();
    expect(listener).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS * 2);
    expect(FakeWorker.last.terminated).toBe(false);
  });

  it("parses nothing twice, including what failed", async () => {
    requestParse("text", vi.fn());
    FakeWorker.last.ready();
    FakeWorker.last.answer();
    const again = vi.fn();
    requestParse("text", again);
    await vi.advanceTimersByTimeAsync(0);
    expect(again).toHaveBeenCalledOnce();
    expect(FakeWorker.last.asked).toEqual(["text"]);

    requestParse("slow", vi.fn());
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    const retried = vi.fn();
    requestParse("slow", retried);
    await vi.advanceTimersByTimeAsync(0);
    expect(retried).toHaveBeenCalledWith(null);
    expect(FakeWorker.all.flatMap((worker) => worker.asked).filter((text) => text === "slow")).toHaveLength(1);
  });

  it("shares one parse between everyone waiting for the same text", () => {
    const [first, second] = [vi.fn(), vi.fn()];
    requestParse("same", first);
    requestParse("same", second);
    FakeWorker.last.ready();
    FakeWorker.last.answer();
    expect(FakeWorker.last.asked).toEqual(["same"]);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it("does what's near the view first", () => {
    requestParse("running", vi.fn());
    requestParse("far", vi.fn());
    requestParse("near", vi.fn());
    FakeWorker.last.ready();
    prioritizeParse("near");
    FakeWorker.last.answer();
    expect(FakeWorker.last.asked).toEqual(["running", "near"]);
  });

  it("drops what nobody's waiting for", () => {
    requestParse("running", vi.fn());
    const stop = requestParse("gone", vi.fn());
    requestParse("kept", vi.fn());
    FakeWorker.last.ready();
    stop();
    FakeWorker.last.answer();
    expect(FakeWorker.last.asked).toEqual(["running", "kept"]);
  });

  it("gives plain text, and never parses here, when workers are refused", async () => {
    FakeWorker.refuse = true;
    const listener = vi.fn();
    requestParse("text", listener);
    expect(listener).toHaveBeenCalledWith(null);
    const later = vi.fn();
    requestParse("later", later);
    await vi.advanceTimersByTimeAsync(0);
    expect(later).toHaveBeenCalledWith(null);
  });

  it("tries a worker that can't load once more, then gives plain text", () => {
    const listener = vi.fn();
    requestParse("text", listener);
    FakeWorker.last.onerror?.();
    expect(listener).not.toHaveBeenCalled();
    expect(FakeWorker.all).toHaveLength(2);
    FakeWorker.last.onerror?.();
    expect(listener).toHaveBeenCalledWith(null);
    expect(FakeWorker.all).toHaveLength(2);
  });

  it("recovers on the second try", () => {
    const listener = vi.fn();
    requestParse("text", listener);
    FakeWorker.last.onerror?.();
    FakeWorker.last.ready();
    FakeWorker.last.answer();
    expect(listener.mock.calls[0][0]).not.toBeNull();
  });

  it("doesn't wait for ever on a worker that never says it's ready", () => {
    const listener = vi.fn();
    requestParse("text", listener);
    const hung = FakeWorker.last;
    vi.advanceTimersByTime(WORKER_START_LIMIT_MS);
    expect(hung.terminated).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WORKER_START_LIMIT_MS);
    expect(FakeWorker.last.terminated).toBe(true);
    expect(listener).toHaveBeenCalledWith(null);
  });

  it("tries again for later text after a while, and hasn't blamed the text that was waiting", async () => {
    FakeWorker.refuse = true;
    requestParse("text", vi.fn());
    FakeWorker.refuse = false;
    const soon = vi.fn();
    requestParse("soon", soon);
    await vi.advanceTimersByTimeAsync(0);
    expect(soon).toHaveBeenCalledWith(null);
    expect(FakeWorker.all).toHaveLength(0);
    vi.advanceTimersByTime(WORKER_RETRY_AFTER_MS);
    const listener = vi.fn();
    requestParse("text", listener);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["text"]);
    FakeWorker.last.answer();
    expect(listener.mock.calls[0][0]).not.toBeNull();
  });

  it("forgets the oldest results once they add up, whatever their count", () => {
    // Only the size matters here, so nothing is really parsed.
    const large = { tree: { type: "root" as const, children: [] }, nodes: 9_000 };
    const count = Math.ceil(MAX_CACHED_NODES / large.nodes) + 1;
    requestParse("0", vi.fn());
    FakeWorker.last.ready();
    FakeWorker.last.answer("0", large);
    for (let index = 1; index < count; index++) {
      requestParse(`${index}`, vi.fn());
      FakeWorker.last.answer(`${index}`, large);
    }
    const fits = Math.floor(MAX_CACHED_NODES / large.nodes);
    expect(cachedParse(`${count - 1}`)).toBe(large);
    expect(cachedParse(`${count - fits}`)).toBe(large);
    expect(cachedParse(`${count - fits - 1}`)).toBeUndefined();
  });

  it("goes on after one body breaks a worker", () => {
    const [broken, next] = [vi.fn(), vi.fn()];
    requestParse("broken", broken);
    requestParse("next", next);
    const worker = FakeWorker.last;
    worker.ready();
    worker.onerror?.();
    expect(broken).toHaveBeenCalledWith(null);
    expect(FakeWorker.last).not.toBe(worker);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["next"]);
  });
});

/** Workers that may still be running: never told to stop, or told less than the grace ago. A fake never finishes on its own. */
const liveWorkers = () => FakeWorker.all.filter((worker) => worker.terminatedAt === null || performance.now() - worker.terminatedAt < WORKER_STOP_GRACE_MS).length;

describe("text made to time out", () => {
  /** Runs hostile bodies through workers that never answer, noting the most running at once. */
  function flood(count: number) {
    const listeners = Array.from({ length: count }, (_, index) => {
      const listener = vi.fn();
      requestParse(`hostile ${index}`, listener);
      return listener;
    });
    let most = 0;
    // A worker says it's ready once, like a real one; saying it again would clear the time limit.
    const started = new Set<FakeWorker>();
    for (let step = 0; step < 3_000 && listeners.some((listener) => listener.mock.calls.length === 0); step++) {
      for (const worker of FakeWorker.all.filter((worker) => !started.has(worker))) {
        started.add(worker);
        worker.ready();
      }
      most = Math.max(most, liveWorkers());
      vi.advanceTimersByTime(10);
      most = Math.max(most, liveWorkers());
    }
    return { listeners, most };
  }

  it("never has more workers running than one parsing plus the few still stopping", () => {
    const { most } = flood(8);
    expect(most).toBe(MAX_STOPPING_WORKERS + 1);
    expect(FakeWorker.all).toHaveLength(8);
  });

  it("still gives every timed-out body its plain fallback, once", () => {
    const { listeners } = flood(8);
    for (const listener of listeners) {
      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith(null);
    }
  });

  it("waits for a stopped worker to be surely gone before starting another, then goes on", () => {
    const listeners = ["a", "b", "c"].map((text) => {
      const listener = vi.fn();
      requestParse(text, listener);
      return listener;
    });
    FakeWorker.last.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    // The first is stopping, and a second starts beside it.
    expect(FakeWorker.all).toHaveLength(2);
    FakeWorker.last.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    // Both are stopping: nothing new starts, and "c" waits rather than failing.
    expect(FakeWorker.all).toHaveLength(2);
    expect(listeners[2]).not.toHaveBeenCalled();
    // Until the first is surely gone.
    vi.advanceTimersByTime(WORKER_STOP_GRACE_MS - PARSE_TIME_LIMIT_MS - 1);
    expect(FakeWorker.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(3);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["c"]);
    FakeWorker.last.answer();
    expect(listeners[2].mock.calls[0][0]).not.toBeNull();
    expect(listeners[0]).toHaveBeenCalledWith(null);
    expect(listeners[1]).toHaveBeenCalledWith(null);
  });

  it("waits out stopping workers before trying again after a worker breaks while starting", () => {
    const [a, b] = [vi.fn(), vi.fn()];
    requestParse("a", a);
    requestParse("b", b);
    FakeWorker.last.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    // The first is stopping, and the second breaks before it's ready: two stopping, so the retry waits.
    vi.advanceTimersByTime(100);
    FakeWorker.last.onerror?.();
    expect(FakeWorker.all).toHaveLength(2);
    expect(b).not.toHaveBeenCalled();
    // Until the first is surely gone.
    vi.advanceTimersByTime(WORKER_STOP_GRACE_MS - 100 - 1);
    expect(FakeWorker.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(3);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["b"]);
  });

  it("detaches a stopped worker, so a late answer or error can't act on the next one", () => {
    const [a, b] = [vi.fn(), vi.fn()];
    requestParse("a", a);
    requestParse("b", b);
    const old = FakeWorker.last;
    old.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    expect(old.onmessage).toBeNull();
    expect(old.onerror).toBeNull();
    const next = FakeWorker.last;
    next.ready();
    expect(next.asked).toEqual(["b"]);
    // Late events from the stopped worker change nothing.
    old.answer("b");
    old.onerror?.();
    expect(b).not.toHaveBeenCalled();
    expect(next.terminated).toBe(false);
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS - 1);
    expect(next.terminated).toBe(false);
    next.answer();
    expect(b.mock.calls[0][0]).not.toBeNull();
  });
});

describe("a worker that doesn't start in time while another is stopping", () => {
  // With the real figures a start can't time out within the grace of an earlier stop, so the start limit is shortened here.
  beforeEach(() => {
    vi.resetModules();
    vi.doMock("./limits", async (original) => ({ ...(await original<typeof import("./limits")>()), WORKER_START_LIMIT_MS: 1_000 }));
  });
  afterEach(() => {
    vi.doUnmock("./limits");
    vi.resetModules();
  });

  it("waits out stopping workers before trying again", async () => {
    const client = await import("./parse-client");
    client.resetParseClient();
    const [a, b] = [vi.fn(), vi.fn()];
    client.requestParse("a", a);
    client.requestParse("b", b);
    FakeWorker.last.ready();
    vi.advanceTimersByTime(PARSE_TIME_LIMIT_MS);
    expect(FakeWorker.all).toHaveLength(2);
    // The second never says it's ready, and is stopped while the first still counts as running.
    vi.advanceTimersByTime(1_000);
    expect(FakeWorker.last.terminated).toBe(true);
    expect(FakeWorker.all).toHaveLength(2);
    expect(b).not.toHaveBeenCalled();
    // The first is surely gone at its grace: then the retry starts.
    vi.advanceTimersByTime(WORKER_STOP_GRACE_MS - 1_000 - 1);
    expect(FakeWorker.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(3);
    FakeWorker.last.ready();
    expect(FakeWorker.last.asked).toEqual(["b"]);
    client.resetParseClient();
  });
});
