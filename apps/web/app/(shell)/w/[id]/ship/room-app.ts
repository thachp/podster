import type { GatewayResult } from "@/lib/gateway/result";

/**
 * What Podster bound to the room's live release, as `getRoomApp` answers the room's owner and admins (2026-11-29): whether
 * something is live, whether its script was recorded static or with code, whether Podster bound it to the app's store and
 * where that store stands, and the app's hosts. Never the repository's Worker configuration (decision 220), and never a
 * store's name, a provider or a row count (decision 267): there is nothing else here to show. Rust decides who reads it.
 */
export type RoomApp = {
  live: boolean;
  releaseId: string | null;
  kind: "static" | "code" | null;
  store: { exists: boolean; state: StoreState | null };
  hosts: { host: string; kind: "default" | "custom" }[];
};

export type StoreState = "ready" | "deleting" | "deleted";

/** What Ship drew from the read: the app, a refusal (anyone but the owner and admins), or a read that failed. */
export type RoomAppRead = { kind: "app"; app: RoomApp } | { kind: "not-shown" } | { kind: "failed" };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const STORE_STATES = new Set<StoreState>(["ready", "deleting", "deleted"]);

/** The answer for shape. Anything odd is a failed read, never "nothing live". */
export function parseRoomApp(data: unknown): RoomApp | null {
  if (!isObject(data) || typeof data.live !== "boolean" || !isObject(data.store) || typeof data.store.exists !== "boolean" || !Array.isArray(data.hosts)) return null;
  const kind = data.kind === "static" || data.kind === "code" ? data.kind : data.kind === null ? null : undefined;
  const releaseId = typeof data.release_id === "string" ? data.release_id : data.release_id === null ? null : undefined;
  const state = data.store.state === null ? null : STORE_STATES.has(data.store.state as StoreState) ? (data.store.state as StoreState) : undefined;
  if (kind === undefined || releaseId === undefined || state === undefined) return null;
  if (data.live !== (kind !== null) || data.live !== (releaseId !== null)) return null;
  const hosts: RoomApp["hosts"] = [];
  for (const host of data.hosts) {
    if (!isObject(host) || typeof host.host !== "string" || (host.kind !== "default" && host.kind !== "custom")) return null;
    hosts.push({ host: host.host, kind: host.kind });
  }
  return { live: data.live, releaseId, kind, store: { exists: data.store.exists, state: data.store.exists ? state : null }, hosts };
}

/** The read, for Infrastructure. `null` when it wasn't asked: release isn't on for the room, or the viewer doesn't manage it. */
export function roomAppRead(result: GatewayResult<unknown> | null): RoomAppRead | null {
  if (result === null) return null;
  if (!result.ok) return result.status === 403 ? { kind: "not-shown" } : { kind: "failed" };
  const app = parseRoomApp(result.data);
  return app ? { kind: "app", app } : { kind: "failed" };
}

/** Ship's words for each box. Never a server's text, apart from a hostname, which is shown as plain text. */
export const APP_KIND_WORDS: Record<"static" | "code", string> = { static: "Static site", code: "Worker with code" };
export const STORE_WORDS: Record<StoreState, string> = { ready: "Bound", deleting: "Being deleted", deleted: "Deleted" };
/** A bound store whose state the room's record can't name. */
export const STORE_UNKNOWN = "Bound · state not known";
export const storeWord = (state: StoreState | null) => (state ? STORE_WORDS[state] : STORE_UNKNOWN);
export const HOST_WORDS: Record<"default" | "custom", string> = { default: "Podster address", custom: "Custom domain" };

/** The diagram's text alternative, from the same answer. */
export function appDiagramLabel(app: RoomApp, databases: string[] = []): string {
  const hosts = app.hosts.map((host) => `${HOST_WORDS[host.kind].toLowerCase()} ${host.host}`).join(", ");
  const what = app.kind ? `The live app, a ${APP_KIND_WORDS[app.kind].toLowerCase()}` : "Nothing is live";
  const reached = hosts ? `, reached at ${hosts}` : "";
  const store = app.store.exists ? `, bound to its store (${storeWord(app.store.state).toLowerCase()})` : app.live ? ", with no store" : "";
  const connected = databases.length ? ` Connected for the next release: ${databases.map((binding) => `the database ${binding}`).join(", ")}.` : "";
  return `${what}${reached}${store}.${connected}`;
}
