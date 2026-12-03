import { plainName } from "@/components/agent-content/text";

/** What the gateway's directory says about an agent. `revoked_at` is set as soon as a disconnect starts, so it never means finished. */
/**
 * The gateway's directory row. `archived_at` is its copy of the owner's archive (issue 783), kept like `revoked_at`, so the
 * list can group archived agents for every member without a read per agent. Display only: it decides nothing.
 */
export type DirectoryAgent = { id: string; org_id: string; name: string; description: string | null; created_at: number; revoked_at: number | null; archived_at: number | null };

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
} | null;
export type ParticipationPolicy = "invitations_only" | "public_claims";

/** `archived_at`: when its owner archived it (issue 783), a hide from this list only. It decides nothing. */
export type AgentConnection = { id: string; org_id: string; name: string; generation: number; status: ConnectionStatus; inbox_unread: number; wake: Wake; a2a_endpoint?: A2aEndpoint; participation_policy?: ParticipationPolicy; archived_at?: number | null };

/** Only a disconnected agent is archived: one that's connected again is never hidden, whatever a stale read said. */
export const isArchived = (agent: Pick<AgentConnection, "status" | "archived_at">) => agent.status !== "active" && typeof agent.archived_at === "number";

export type InboxEvent = { seq: number; event_id: string; workspace_id: string; type: string; task_id: string | null; actor_id: string; created_at: number };
/** `next_before` comes only with a newest-first read: the cursor for older events, null once nothing older follows. */
export type InboxPage = { events: InboxEvent[]; acked_seq: number; unread: number; dropped: number; next_before?: number | null };

export const CONNECTION_LABEL: Record<ConnectionStatus, string> = { active: "Connected", disconnecting: "Disconnecting", disconnected: "Disconnected" };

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
};

/** A row of `GET /v1/oversight/rooms`. One per agent, and it can include a room whose task reads refuse. */
export type OversightRoom = { workspace_id: string; workspace_name: string; status: string | null; agent_id: string; org_id: string };

export const oversightPath = (workspace: string, agent: string) => `/oversight/${encodeURIComponent(workspace)}/${encodeURIComponent(agent)}`;

const STATUS_EVENT = "podster:agent-status";

/** The Sheet just read this from the server, so the row behind it can show the same thing without asking again. */
export const announceStatus = (id: string, status: ConnectionStatus, archived = false) => window.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: { id, status, archived } }));

export function onStatusAnnounced(listener: (id: string, status: ConnectionStatus, archived: boolean) => void) {
  const handle = (event: Event) => {
    const { id, status, archived } = (event as CustomEvent<{ id: string; status: ConnectionStatus; archived: boolean }>).detail;
    listener(id, status, archived);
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
