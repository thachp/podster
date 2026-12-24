"use client";

import { toResult, type GatewayResult } from "./result";

/**
 * A read from browser code. It goes to this host's `/api`, which forwards to the gateway, never to the Rust API.
 * `no-store` skips the browser's HTTP cache, which keeps nothing from `/api` anyway (every answer says `no-store`). Without
 * it, Chromium holds a read behind an unanswered read of the same address for about 20 s, so one lost answer delays every
 * later poll of that file.
 */
export async function clientQuery<T>(path: string, init: { signal?: AbortSignal } = {}): Promise<GatewayResult<T>> {
  return toResult<T>(await fetch(path, { signal: init.signal, cache: "no-store", headers: { accept: "application/json" } }));
}

/**
 * A command from browser code. The key is made once per intent, so pass the same one when retrying the same intent.
 * Show the server's result, not a guess: lifecycle and access changes are never optimistic. `signal` gives up waiting for the
 * answer, which never takes back a command the server may already have received: the outcome is then unknown.
 */
export async function clientCommand<T>(path: string, body: unknown, init: { method?: "POST" | "PUT" | "DELETE"; idempotencyKey?: string; signal?: AbortSignal } = {}): Promise<GatewayResult<T>> {
  const response = await fetch(path, {
    method: init.method ?? "POST",
    signal: init.signal,
    headers: { "content-type": "application/json", "idempotency-key": init.idempotencyKey ?? crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return toResult<T>(response);
}
