"use client";

import { clientQuery } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";
import type { RoomRepository } from "./repository-model";

/**
 * The room's repository read, shared in the browser for a minute (slice 6's follow-up): the review popover asks for it each
 * time it opens, and Ship hands over the one it already read on the server, so neither spends the person's gateway budget
 * twice. Only a successful answer is kept, and only as display: nothing here decides anything, and Rust decides every
 * command again. A caller's abort stops only its own wait, never the shared read.
 */
const KEEP_MS = 60_000;
const kept = new Map<string, { at: number; read: Promise<GatewayResult<RoomRepository>> }>();

export function readRoomRepository(workspace: string, signal?: AbortSignal): Promise<GatewayResult<RoomRepository>> {
  const now = Date.now();
  const held = kept.get(workspace);
  let read = held && now - held.at < KEEP_MS ? held.read : null;
  if (read === null) {
    read = clientQuery<RoomRepository>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/repository`).then((result) => {
      if (!result.ok) kept.delete(workspace);
      return result;
    });
    read.catch(() => kept.delete(workspace));
    kept.set(workspace, { at: now, read });
  }
  if (!signal) return read;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    read.then(resolve, reject);
  });
}

/** Ship's server read, handed to the browser's shared copy. */
export function shareRoomRepository(workspace: string, repository: RoomRepository) {
  kept.set(workspace, { at: Date.now(), read: Promise.resolve({ ok: true, data: repository }) });
}

/** Tests start from nothing kept. */
export const forgetRoomRepositories = () => kept.clear();
