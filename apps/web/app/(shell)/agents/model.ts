import { plainName } from "@/components/agent-content/text";
import { ROLE_CATALOG } from "@/lib/role-catalog";
import type { ConfiguredModelRecord } from "./configured-model";

/** What the gateway's directory says about an agent. `revoked_at` is set as soon as a disconnect starts, so it never means finished. */
/**
 * The gateway's directory row. `archived_at` is its copy of the owner's archive (issue 783), kept like `revoked_at`, so the
 * list can group archived agents for every member without a read per agent. Display only: it decides nothing.
 */
export type DirectoryAgent = { id: string; org_id: string; name: string; description: string | null; created_at: number; revoked_at: number | null; archived_at: number | null; linked_by_you?: boolean };

export type ConnectionStatus = "active" | "disconnecting" | "disconnected";
export type Wake = { url: string; debounce: number; enabled: boolean; last_sent_at: number | null; consecutive_failures: number } | null;
/** An agent's A2A endpoint as the API reads it (M3 step 11). Never the signing secret or the token, only whether one is stored. */
export type A2aEndpoint = {
  url: string;
  version: number;
  enabled: boolean;
  consecutive_failures: number;
  has_token: boolean;
  token_state: "none" | "stored" | "unreadable";
  set_at: number | null;
  /** `offers` sends each offer with its text; `nudge` (M7 step 13) sends IDs only. Absent on an older read: offers. */
  delivery?: "offers" | "nudge";
  /** A staged next token (ruling 122): `unreadable` when its seal no longer opens, as after a key change. Never the token. */
  next_token_state?: "none" | "stored" | "unreadable";
  /** When a staged next token is dropped if it isn't made current, in milliseconds, or null. */
  next_expires_at?: number | null;
  /** A staged next signing secret (ruling 124), `unreadable` as for the token. Never the secret. */
  next_secret_state?: "none" | "staged" | "unreadable";
  next_secret_expires_at?: number | null;
  /** True once a nudge endpoint has answered only under the staged secret, which still needs a proof (verify) before it lapses. */
  next_secret_answering?: boolean;
  /** A nudge endpoint's proof of control and its owner's switch for this version. */
  control?: "verified" | "unverified";
  nudge_on?: boolean;
} | null;
export type ParticipationPolicy = "invitations_only" | "public_claims";

/** How recently an agent checked in (issue 841): `never`, within three one-minute check-ins, or not since. Never about access. */
export type Presence = "never" | "recent" | "stale";

/**
 * `archived_at`: when its owner archived it (issue 783), a hide from this list only. It decides nothing. `paired`: a Runner
 * pairing made it. `last_seen_at` and `presence` (issue 841) come only to a person who administers its organization: its last
 * check-in with its own credential, in milliseconds, or null if none. They say nothing about its access.
 */
export type AgentConnection = {
  id: string;
  org_id: string;
  name: string;
  generation: number;
  status: ConnectionStatus;
  inbox_unread: number;
  wake: Wake;
  a2a_endpoint?: A2aEndpoint;
  participation_policy?: ParticipationPolicy;
  /** Whether its organization's admins let it create workrooms there (issue 972). Absent or false is no. */
  workroom_creation?: boolean;
  archived_at?: number | null;
  paired?: boolean;
  last_seen_at?: number | null;
  presence?: Presence;
  /** The role catalog IDs its Runner offers (issue 749), in catalog order. A statement, never a grant. */
  specialists?: string[];
  /**
   * What its Runner says its machine is set up to use (ruling 118, `configured-model.tsx`), self-reported, or null for Not
   * reported. Absent when the read didn't carry it, which is never read as Not reported.
   */
  configured_model?: ConfiguredModelRecord | null;
};

/**
 * What its Runner offers now, as catalog roles in catalog order (issue 749, ruling 116), or null when the read didn't carry a
 * list. Only IDs the catalog knows show; anything else is dropped, never shown as text. The list is the current one only:
 * whether something was offered before isn't something this read knows.
 */
export function offeredSpecialists(agent: Pick<AgentConnection, "specialists">) {
  const ids = agent.specialists;
  if (!Array.isArray(ids)) return null;
  return ROLE_CATALOG.filter((role) => ids.includes(role.catalog_id));
}

/** Only a disconnected agent is archived: one that's connected again is never hidden, whatever a stale read said. */
export const isArchived = (agent: Pick<AgentConnection, "status" | "archived_at">) => agent.status !== "active" && typeof agent.archived_at === "number";

export type InboxEvent = { seq: number; event_id: string; workspace_id: string; type: string; task_id: string | null; actor_id: string; created_at: number };
/** `next_before` comes only with a newest-first read: the cursor for older events, null once nothing older follows. */
export type InboxPage = { events: InboxEvent[]; acked_seq: number; unread: number; dropped: number; next_before?: number | null };

/**
 * Access, which says what the agent may do, never whether it's running (issue 841). An active agent made by a Runner pairing is
 * Paired, and one added another way has Access enabled. Last seen says whether it's running, separately.
 */
export const CONNECTION_LABEL: Record<ConnectionStatus, string> = { active: "Access enabled", disconnecting: "Disconnecting", disconnected: "Access revoked" };

export const accessLabel = (status: ConnectionStatus, paired?: boolean) => (status === "active" && paired ? "Paired" : CONNECTION_LABEL[status]);

/** What a reader allowed to see it knows of the agent's last check-in. */
export type Seen = { last_seen_at: number | null; presence: Presence };

/** Last seen from a read, or null when the read didn't carry it, as for anyone but its organization's admins. */
export function seenOf(agent: Pick<AgentConnection, "last_seen_at" | "presence">): Seen | null {
  const { presence } = agent;
  if (presence !== "never" && presence !== "recent" && presence !== "stale") return null;
  const at = agent.last_seen_at;
  if (presence !== "never" && (typeof at !== "number" || !Number.isFinite(at))) return null;
  return { last_seen_at: presence === "never" ? null : (at as number), presence };
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
];

/** "30 seconds ago", "5 minutes ago", "yesterday". A time a moment ahead of this clock is "just now". */
export function relativeTime(at: number, now: number) {
  const elapsed = now - at;
  if (elapsed < 5_000) return "just now";
  const [unit, size] = STEPS.find(([, ms]) => elapsed >= ms) ?? ["second", 1_000];
  return relative.format(-Math.floor(elapsed / size), unit);
}

/** The words for a last check-in: "Last seen 30 seconds ago", or "Never seen". */
export const lastSeenText = (seen: Seen, now: number) => (seen.last_seen_at === null ? "Never seen" : `Last seen ${relativeTime(seen.last_seen_at, now)}`);

/** Without a check-in to go on: the read didn't carry one. */
export const NO_CHECK_IN = "No check-in available";

/** Text, so color is never the only signal. */
export function wakeLabel(wake: Wake) {
  if (wake === null) return "Off";
  if (wake.enabled) return "On";
  return wake.consecutive_failures > 0 ? "Off after repeated failures" : "Off";
}

/** Only the host: a wake URL's path and query can carry the agent's own secrets, and nobody here needs them. */
export function wakeHost(wake: Wake) {
  if (!wake) return null;
  try {
    return new URL(wake.url).host;
  } catch {
    return null;
  }
}

/** Text, so color is never the only signal. */
export function endpointLabel(endpoint: A2aEndpoint | undefined) {
  if (!endpoint) return "None";
  if (endpoint.enabled) return "On";
  return endpoint.consecutive_failures > 0 ? "Off after repeated failures" : "Off";
}

/** Only the host, as for wake: the path can carry the agent's own secrets. */
export function endpointHost(endpoint: A2aEndpoint | undefined) {
  if (!endpoint) return null;
  try {
    return new URL(endpoint.url).host;
  } catch {
    return null;
  }
}

export const TOKEN_LABEL: Record<NonNullable<A2aEndpoint>["token_state"], string> = {
  none: "No token",
  stored: "Token stored",
  unreadable: "Token can't be used, so set it again",
};

/** A2A endpoints are public HTTPS URLs on a DNS name. The API checks it again, and is the one that decides. */
export function endpointUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "Enter the full URL, starting with https://.";
  }
  if (url.protocol !== "https:") return "It must start with https://.";
  if (url.username || url.password) return "Leave the username and password out of the URL.";
  if (url.port) return "Use the default port.";
  return null;
}

/** A row of `GET /v1/agents/{agent}/rooms`, from the listing read model. It shows rooms, and decides nothing. */
export type AgentRoom = {
  workspace_id: string;
  /** For a room it has left, the name it had then. */
  workspace_name: string;
  role: string;
  /** Null for a room it has left, which says nothing about that room since. */
  status: "active" | "archived" | null;
  left: boolean;
  /** Whether the agent's own organization owns the room. Oversight isn't for those, so they get no oversight link. */
  own_org: boolean;
};

/** A row of `GET /v1/oversight/rooms`. One per agent; `own_org` marks a room of the agent's own organization, whose task reads refuse. */
export type OversightRoom = { workspace_id: string; workspace_name: string; status: string | null; agent_id: string; org_id: string; own_org: boolean };

export const oversightPath = (workspace: string, agent: string) => `/oversight/${encodeURIComponent(workspace)}/${encodeURIComponent(agent)}`;

const STATUS_EVENT = "podster:agent-status";

/** The Sheet just read this from the server, so the row behind it can show the same thing without asking again. */
export const announceStatus = (id: string, status: ConnectionStatus, archived = false, seen: Seen | null = null) => window.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: { id, status, archived, seen } }));

export function onStatusAnnounced(listener: (id: string, status: ConnectionStatus, archived: boolean, seen: Seen | null) => void) {
  const handle = (event: Event) => {
    const { id, status, archived, seen } = (event as CustomEvent<{ id: string; status: ConnectionStatus; archived: boolean; seen: Seen | null }>).detail;
    listener(id, status, archived, seen ?? null);
  };
  window.addEventListener(STATUS_EVENT, handle);
  return () => window.removeEventListener(STATUS_EVENT, handle);
}

/**
 * An agent's one profile, which anyone in its organization, or in a room with it, can open and share. It shows only what each
 * viewer may read. `room` is where the link was followed from, which the profile reads first: a hint for its order, never a
 * grant, since that room's own read still decides what shows.
 */
export const profilePath = (agent: string, room?: string) => `/profiles/agents/${encodeURIComponent(agent)}${room ? `?room=${encodeURIComponent(room)}` : ""}`;

/**
 * A person's profile (issue 842, ruling 15), for them and for signed-in people who share a workroom with them. `room` is
 * where the link was followed from, read first: a hint for order, never a grant.
 */
export const personProfilePath = (person: string, room?: string) => `/profiles/people/${encodeURIComponent(person)}${room ? `?room=${encodeURIComponent(room)}` : ""}`;

/** Up to two letters or digits from the agent's name, for its square. The name itself is written beside it, as plain text. */
export function initialsOf(name: string) {
  const words = plainName(name)
    .split(/\s+/u)
    .map((word) => [...word].filter((c) => /[\p{L}\p{N}]/u.test(c)))
    .filter((letters) => letters.length > 0);
  const letters = words.length > 1 ? [words[0][0], words[1][0]] : (words[0] ?? []).slice(0, 2);
  return letters.join("").toUpperCase();
}
