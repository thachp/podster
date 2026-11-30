import type { GatewayResult } from "@/lib/gateway/result";

/**
 * The room's app environment variables, as `getAppEnv` gives them (docs/spec/APP-ENV.md, decision 277; stage 1, plain
 * variables only). `value` and `preview.value` are there only for someone who may read values; the room decides who.
 */
export type AppEnvVariable = {
  name: string;
  kind: "plain";
  value?: string;
  preview: { mode: "same" | "different"; value?: string };
  set_by: string | null;
  updated_at: number;
};
/** Names only: what a release now would carry that the live one doesn't, as the server compared them. */
export type EnvChanges = { added: string[]; changed: string[]; removed: string[] };
/**
 * The live production release's part of `getAppEnv` (decision 277), only while one is live: the variables' version it
 * was asked under, whether it's static (which is given none), and what differs by name, or null where the server couldn't
 * read its record.
 */
export type AppEnvLive = { env_version: number; static: boolean | null; changes: EnvChanges | null };
export type AppEnv = { version: number; variables: AppEnvVariable[]; live?: AppEnvLive };

/** What the read said: the set; nothing for this viewer; not on this deployment; or a read that failed. */
export type AppEnvRead =
  | { kind: "read"; env: AppEnv }
  | { kind: "hidden" }
  | { kind: "off" }
  | { kind: "failed" };

/** The most variables, the longest value in bytes, and every value together, as the room holds them (core's limits). */
export const MAX_VARIABLES = 32;
export const MAX_VALUE_BYTES = 4096;
export const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED = ["STORE", "ASSETS"];
const RESERVED_PREFIXES = ["PODSTER_", "CF_", "CLOUDFLARE_", "WORKERS_", "__"];

const isVariable = (value: unknown): value is AppEnvVariable => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const preview = v.preview as Record<string, unknown> | null | undefined;
  return (
    typeof v.name === "string" &&
    NAME_PATTERN.test(v.name) &&
    v.kind === "plain" &&
    (v.value === undefined || typeof v.value === "string") &&
    typeof preview === "object" &&
    preview !== null &&
    (preview.mode === "same" || preview.mode === "different") &&
    (preview.value === undefined || typeof preview.value === "string") &&
    (v.set_by === null || typeof v.set_by === "string") &&
    typeof v.updated_at === "number"
  );
};

const isNames = (value: unknown) => Array.isArray(value) && value.every((name) => typeof name === "string" && NAME_PATTERN.test(name));
const isChanges = (value: unknown): value is EnvChanges => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isNames(v.added) && isNames(v.changed) && isNames(v.removed);
};
const isLive = (value: unknown): value is AppEnvLive => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.env_version === "number" && (v.static === null || typeof v.static === "boolean") && (v.changes === null || isChanges(v.changes));
};

/**
 * The set, checked for shape, as the read and each command give it: `setAppEnvVar` and `removeAppEnvVar` answer the set as
 * changed. The read may add `live`, also checked for shape. Anything else is null.
 */
export function appEnvOf(data: unknown): AppEnv | null {
  const body = data as { version?: unknown; variables?: unknown; live?: unknown } | null;
  if (
    !body ||
    typeof body.version !== "number" ||
    !Array.isArray(body.variables) ||
    !body.variables.every(isVariable) ||
    (body.live !== undefined && !isLive(body.live))
  )
    return null;
  return { version: body.version, variables: body.variables, ...(body.live !== undefined ? { live: body.live as AppEnvLive } : {}) };
}

/** The read, checked for shape. Anything else is a failed read, never "no variables" (review standard 3). */
export function appEnvRead(result: GatewayResult<unknown> | null): AppEnvRead {
  if (result === null) return { kind: "off" };
  if (!result.ok)
    return result.status === 404
      ? { kind: "off" }
      : result.status === 403
        ? { kind: "hidden" }
        : { kind: "failed" };
  const env = appEnvOf(result.data);
  return env ? { kind: "read", env } : { kind: "failed" };
}

/**
 * What the section shows: the page's read, or a command's answer the read hasn't caught up with yet. The set's version rises
 * on every change, so the higher one is the newer, and a refresh that lands later, at the same version or past it, wins.
 */
export const newerEnv = (read: AppEnv, answered: AppEnv | null): AppEnv =>
  answered !== null && answered.version > read.version ? answered : read;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Why a name can't be used, in words, or null. Display only: the room decides again. */
export function nameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === "") return "Give it a name, such as SHOP_TIMEZONE.";
  if (!NAME_PATTERN.test(name))
    return "Use capital letters, digits and underscores, starting with a letter, at most 64 characters.";
  if (
    RESERVED.includes(name) ||
    RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))
  )
    return "Podster keeps this name for itself. Choose another.";
  return null;
}

/** Why a value can't be used, in words, or null. */
export function valueProblem(value: string): string | null {
  if (value.includes("\u0000")) return "A value can't hold a NUL character.";
  if (bytes(value) > MAX_VALUE_BYTES) return "A value can be at most 4 KB.";
  return null;
}

/** What a refusal of a change means, in words. Each changes nothing, and says so. */
export function explainEnvRefusal(code: string, status = 400): string {
  if (status >= 500 && code !== "standing_unknown")
    return "We can't tell whether this saved. Reload to see the variables as they are.";
  switch (code) {
    case "not_allowed":
    case "not_a_participant":
      return "Only the workroom's owner and admins can change the app's variables, as people. Nothing changed.";
    case "env_name_invalid":
      return "That name can't be used: capital letters, digits and underscores, starting with a letter. Nothing changed.";
    case "env_name_reserved":
      return "Podster keeps that name for itself. Choose another. Nothing changed.";
    case "env_value_too_large":
      return "A value can be at most 4 KB. Nothing changed.";
    case "env_limit":
      return "The app has as many variables as it can: 32, and 64 KB in all. Remove one first. Nothing changed.";
    case "env_rate_limited":
      return "This workroom has changed its variables 60 times in the last hour. Try again later. Nothing changed.";
    case "env_secrets_not_available":
      return "Secrets aren't available yet. Nothing changed.";
    case "not_found":
      return "That variable is already gone. Reload to see the variables as they are.";
    case "workspace_archived":
      return "This workroom is archived, so nothing in it can change. Nothing changed.";
    case "standing_unknown":
      return "Podster couldn't check your place in your organization just now. Nothing changed. Try again in a minute.";
    default:
      return "Podster didn't save this change. Nothing changed.";
  }
}

export const ENV_FOOTNOTE =
  "The app reads these by name when it runs. Changes reach the live site with the next release, which is asked for and approved like any release. A static site gets none.";
export const ENV_OFF =
  "App variables aren't available on this Podster deployment yet.";
export const ENV_HIDDEN =
  "Only people in this workroom, and its member agents, see the app's variables.";

/**
 * What a release asked for now would change in the app's variables, against what's live (decision 277), from `getAppEnv`'s
 * `live`: the names, or "unlisted" where the server couldn't compare them. Null where nothing would change: no read, nothing
 * live, a live release that is static (given no variables) or not known to carry code (`static: null`, which Ship
 * doesn't guess at), a version no newer than the live release's, or no name that differs. Display only: the room decides the release, and its approval names the version again.
 */
export type EnvPending = EnvChanges | "unlisted";

export function envPending(read: AppEnvRead | null | undefined): EnvPending | null {
  if (!read || read.kind !== "read" || !read.env.live) return null;
  const { live } = read.env;
  if (live.static !== false || read.env.version <= live.env_version) return null;
  if (live.changes === null) return "unlisted";
  const { added, changed, removed } = live.changes;
  return added.length + changed.length + removed.length > 0 ? live.changes : null;
}
