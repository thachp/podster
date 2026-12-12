import type { GatewayResult } from "@/lib/gateway/result";

/**
 * The room's managed databases, as `getAppServices` gives them (issue 892, decision 279; docs/spec/MANAGED-SERVICES.md):
 * binding names, kinds, states and where each environment's database stands. **Never a database's name or ID, its tables
 * or rows** (decision 267): there is nothing else here to show. Rust decides who reads it and every change.
 */
export type DatabaseState = "none" | "creating" | "made" | "failed";
export type DatabaseFailure = "service_quota_exceeded" | "service_create_failed";
/** A database's size as D1's own metadata last said it (ruling 88), people only; `null` until a read answered. */
export type DatabaseStorage = { bytes: number; read_at: number; full: boolean };
export type ServiceDatabase = { state: DatabaseState; failure: DatabaseFailure | null; storage?: DatabaseStorage | null };
export type AppService = {
  id: string;
  binding: string;
  kind: "d1";
  state: "connected" | "disconnected";
  added_by: string;
  added_at: number;
  updated_at: number;
  preview: ServiceDatabase;
  production: ServiceDatabase;
};
export type ServiceDeletion = { service_id: string; environment: "preview" | "production"; state: "deleting" | "deleted" };
export type Environment = "production" | "preview";
/** An environment's kept cleanup window (`startStorageCleanup`, PR 1107; ruling 99): its times, never a label or who started it. */
export type StorageCleanup = { started_at: number; ends_at: number; open: boolean; next_start_at: number | null };
export type PerEnvironment<T> = { production: T; preview: T };
/**
 * `store` and `cleanup` are people's only, and absent from an older answer: then null. `databaseBytes` is each database's
 * storage cap (`limits.database_bytes`, 500 MB).
 */
export type AppServices = { version: number; services: AppService[]; deletions: ServiceDeletion[]; limit: number; store: PerEnvironment<DatabaseStorage | null> | null; cleanup: PerEnvironment<StorageCleanup | null> | null; databaseBytes: number };

/** What the read said: the set; nothing for this viewer; not on this deployment; or a read that failed. */
export type AppServicesRead = { kind: "read"; services: AppServices } | { kind: "hidden" } | { kind: "off" } | { kind: "failed" };

/** The most databases an app may have, its `STORE` included, as core holds it; the read's own `limits` wins. */
export const DATABASES_PER_APP = 3;
/** Each database's storage cap, its store's too (decision 279, question 2); the read's own `limits` wins. */
export const DATABASE_BYTES = 500_000_000;
export const BINDING_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED = ["STORE", "ASSETS"];
const RESERVED_PREFIXES = ["PODSTER_", "CF_", "CLOUDFLARE_", "WORKERS_", "__"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const STATES = new Set(["none", "creating", "made", "failed"]);
const FAILURES = new Set(["service_quota_exceeded", "service_create_failed"]);

const isStorage = (value: unknown): value is DatabaseStorage | null =>
  value === null || (isObject(value) && typeof value.bytes === "number" && value.bytes >= 0 && typeof value.read_at === "number" && typeof value.full === "boolean");

const isDatabase = (value: unknown): value is ServiceDatabase =>
  isObject(value) &&
  typeof value.state === "string" &&
  STATES.has(value.state) &&
  (value.failure === null || (typeof value.failure === "string" && FAILURES.has(value.failure))) &&
  (value.state === "failed") === (value.failure !== null) &&
  (value.storage === undefined || isStorage(value.storage));

const isCleanup = (value: unknown): value is StorageCleanup | null =>
  value === null ||
  (isObject(value) && typeof value.started_at === "number" && typeof value.ends_at === "number" && typeof value.open === "boolean" && (value.next_start_at === null || typeof value.next_start_at === "number"));

/** Both environments' values, each checked; absent is null, anything odd is undefined (a failed read). */
function perEnvironment<T>(value: unknown, check: (side: unknown) => side is T): PerEnvironment<T> | null | undefined {
  if (value === undefined) return null;
  if (!isObject(value) || !check(value.production) || !check(value.preview)) return undefined;
  return { production: value.production, preview: value.preview };
}

const storageOf = (storage: DatabaseStorage | null | undefined): DatabaseStorage | null => (storage ? { bytes: storage.bytes, read_at: storage.read_at, full: storage.full } : null);
const cleanupOf = (cleanup: StorageCleanup | null): StorageCleanup | null => (cleanup ? { started_at: cleanup.started_at, ends_at: cleanup.ends_at, open: cleanup.open, next_start_at: cleanup.next_start_at } : null);

const isService = (value: unknown): value is AppService =>
  isObject(value) &&
  typeof value.id === "string" &&
  /^svc_[0-9a-f]{32}$/.test(value.id) &&
  typeof value.binding === "string" &&
  BINDING_PATTERN.test(value.binding) &&
  value.kind === "d1" &&
  (value.state === "connected" || value.state === "disconnected") &&
  typeof value.added_by === "string" &&
  typeof value.added_at === "number" &&
  typeof value.updated_at === "number" &&
  isDatabase(value.preview) &&
  isDatabase(value.production);

const isDeletion = (value: unknown): value is ServiceDeletion =>
  isObject(value) && typeof value.service_id === "string" && (value.environment === "preview" || value.environment === "production") && (value.state === "deleting" || value.state === "deleted");

/** The set, checked for shape, as the read and each command give it. Anything else is null. */
export function appServicesOf(data: unknown): AppServices | null {
  if (!isObject(data) || typeof data.version !== "number" || !Array.isArray(data.services) || !data.services.every(isService) || !Array.isArray(data.deletions) || !data.deletions.every(isDeletion)) return null;
  const limits = isObject(data.limits) ? data.limits : null;
  const limit = limits && typeof limits.databases_per_app === "number" ? limits.databases_per_app : DATABASES_PER_APP;
  // Absent in an answer from before the storage cap (as `databases_per_app`'s fallback allows); present, it must be a size.
  const bytes = limits?.database_bytes;
  if (bytes !== undefined && !(typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0)) return null;
  const databaseBytes = typeof bytes === "number" ? bytes : DATABASE_BYTES;
  const store = perEnvironment(data.store, isStorage);
  const cleanup = perEnvironment(data.cleanup, isCleanup);
  if (store === undefined || cleanup === undefined) return null;
  const database = (d: ServiceDatabase): ServiceDatabase => (d.storage === undefined ? { state: d.state, failure: d.failure } : { state: d.state, failure: d.failure, storage: storageOf(d.storage) });
  return {
    version: data.version,
    services: data.services.map((s) => ({ ...s, preview: database(s.preview), production: database(s.production) })),
    deletions: data.deletions.map((d) => ({ service_id: d.service_id, environment: d.environment, state: d.state })),
    limit,
    store: store && { production: storageOf(store.production), preview: storageOf(store.preview) },
    cleanup: cleanup && { production: cleanupOf(cleanup.production), preview: cleanupOf(cleanup.preview) },
    databaseBytes,
  };
}

/**
 * The read, checked for shape. A missing route is "off": while `RELEASES` or `APP_SERVICES` is off the room answers it as
 * one it doesn't know. Refused is "hidden". Anything odd is a failed read, never "no databases" (review standard 3).
 */
export function appServicesRead(result: GatewayResult<unknown> | null): AppServicesRead {
  if (result === null) return { kind: "off" };
  if (!result.ok) return result.status === 404 ? { kind: "off" } : result.status === 403 ? { kind: "hidden" } : { kind: "failed" };
  const services = appServicesOf(result.data);
  return services ? { kind: "read", services } : { kind: "failed" };
}

/** The page's read, or a command's answer it hasn't caught up with yet: the version rises on every change. */
export const newerServices = (read: AppServices, answered: AppServices | null): AppServices => (answered !== null && answered.version > read.version ? answered : read);

/** How many databases count toward the app's limit: every service has one place, and the app's store one more. */
export const atLimit = (services: AppServices) => services.services.length + 1 >= services.limit;

/** How many owed databases are still being deleted. The read names a deleted service only by its ID, so the page counts. */
export const deletingCount = (services: AppServices) => services.deletions.filter((d) => d.state === "deleting").length;

/** The demo's words for each state (apps/demo `DB_WORDS`, `SVC_WORDS`). */
export function databaseWord(database: ServiceDatabase): string {
  if (database.state === "failed") return database.failure === "service_quota_exceeded" ? "Failed · over the limit" : "Failed · Cloudflare refused it";
  return { none: "Not made yet", creating: "Being made", made: "Ready" }[database.state];
}
export const STATE_WORDS: Record<AppService["state"], string> = { connected: "Connected", disconnected: "Disconnected · data kept" };

/** Why a binding name can't be used, in words, or null. Display only: the room decides again. */
export function bindingProblem(raw: string, taken: string[] = []): string | null {
  const name = raw.trim();
  if (!BINDING_PATTERN.test(name)) return "Use capital letters, digits and underscores, starting with a letter.";
  if (name === "STORE") return "STORE is the app's own store. Pick another name.";
  if (RESERVED.includes(name) || RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))) return "Podster keeps this name for itself. Pick another name.";
  if (taken.includes(name)) return `This app already has a database called ${name}. Pick another name.`;
  return null;
}

/** What a refusal of a change means, in words. Each changes nothing, and says so. */
export function explainServiceRefusal(code: string, status = 400): string {
  if (status >= 500 && code !== "standing_unknown") return "We can't tell whether this saved. Reload to see the databases as they are.";
  switch (code) {
    case "not_allowed":
    case "not_a_participant":
      return "Only the workroom's owner and admins change the app's databases, as people. Nothing changed.";
    case "service_name_invalid":
      return "Use capital letters, digits and underscores, starting with a letter. Nothing changed.";
    case "service_name_reserved":
      return "Podster keeps that name for itself. Pick another name. Nothing changed.";
    case "service_name_taken":
    case "env_name_taken":
      return "The app already has a database or a variable with that name. Pick another name. Nothing changed.";
    case "service_limit":
      return "An app has at most 3 databases, its store included. Delete one to add another. Nothing changed.";
    case "service_kind_unavailable":
      return "Only databases can be added. Nothing changed.";
    case "service_rate_limited":
      return "This workroom has made 20 changes to its databases in the last day. Try again later. Nothing changed.";
    case "service_still_bound":
      return "A release or preview still uses this database. Disconnect it, release without it, then delete it. Nothing changed.";
    case "invalid_argument":
      return "That isn't the binding name exactly, so nothing was deleted. Type it as it's shown.";
    case "ship_off":
      return "Ship is off in this workroom, so its databases can't change. Nothing changed.";
    case "not_found":
      return "That database is already gone. Reload to see the databases as they are.";
    case "workspace_archived":
      return "This workroom is archived, so its databases can only be deleted. Nothing changed.";
    case "standing_unknown":
      return "Podster couldn't check your place in your organization just now. Nothing changed. Try again in a minute.";
    default:
      return "Podster didn't save this change. Nothing changed.";
  }
}

export const SERVICES_LEAD = "Services are added by the room's owner or admins here. Changes reach customers with the next release.";
export const SERVICES_FOOTNOTE = "No database is made until a release or preview needs one. An app has at most 3 databases, its store included, and a workroom can make 20 changes a day.";
export const SERVICES_OFF = "Databases aren't available on this Podster deployment yet.";
export const SERVICES_HIDDEN = "Only people in this workroom, and its member agents, see the app's databases.";
export const SERVICES_MEMBER = "Only this workroom's owner and admins change them.";
export const SERVICES_EMPTY = "No databases yet. The app has only its store.";
