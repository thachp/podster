import { explainRefusal } from "./model";

/**
 * A row of the room read's `removed` list (`apps/api/src/workspace.rs`, the room read), which the API sends only to those
 * who manage the room's access: its owner and human admins. IDs, times and the reason only. It carries no actor, so nothing
 * here says who removed anyone. Display only: the API decides whether a removal can be cleared.
 */
export type RemovedRow = { principal_id: string; kind: "person" | "agent"; org_id: string; revoked_at: number; revocation_reason: string | null };

/**
 * What a removed agent's row says and offers (apps/demo, `// == feature: Removed agents ==`):
 * - `removed`: the room removed it, so the owner or a human admin may clear that, and only then can an invitation bring it back.
 * - `cleared`: the removal was cleared; the agent's organization brings it back by accepting an invitation and choosing it.
 * - `withdrawn`, `disconnected`, `left`: the agent's own organization or the agent ended it. It isn't the room's to clear.
 * - `claim_ended`: the room ended its public claim. Not a removal, so there's nothing to clear either.
 * - `other`: a reason this page doesn't know, said neutrally and with no control.
 */
export type RemovedState = "removed" | "cleared" | "withdrawn" | "disconnected" | "left" | "claim_ended" | "other";

export type RemovedAgent = { id: string; orgId: string; at: number; state: RemovedState };

export function removedStateOf(reason: string | null): RemovedState {
  switch (reason) {
    case "room_removed":
      return "removed";
    case "removal_cleared":
      return "cleared";
    case "owner_withdrawn":
      return "withdrawn";
    case "global_disconnect":
      return "disconnected";
    case "public_claims_ended":
      return "claim_ended";
    case "left":
      return "left";
    default:
      return "other";
  }
}

const isRow = (row: unknown): row is RemovedRow => {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  return typeof r.principal_id === "string" && typeof r.org_id === "string" && typeof r.revoked_at === "number" && (r.kind === "agent" || r.kind === "person") && (r.revocation_reason === null || r.revocation_reason === undefined || typeof r.revocation_reason === "string");
};

/**
 * The agents who left, from the room read, newest first as the API sends them; people are left out (the demo lists agents
 * only). Null when the read has no `removed` list, as it hasn't for anyone who doesn't manage the room's access: then the
 * page shows nothing at all. A malformed row is dropped rather than guessed at.
 */
export function removedAgentsOf(room: { removed?: unknown }): RemovedAgent[] | null {
  if (!Array.isArray(room.removed)) return null;
  return room.removed.filter(isRow).filter((row) => row.kind === "agent").map((row) => ({ id: row.principal_id, orgId: row.org_id, at: row.revoked_at, state: removedStateOf(row.revocation_reason ?? null) }));
}

const FORMAT = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
/** The same text on the server and in the browser. */
export const removedWhen = (at: number) => `${FORMAT.format(new Date(at))} UTC`;

export const STATE_LABELS: Record<RemovedState, string> = { removed: "Removed", cleared: "Let back", withdrawn: "Withdrawn", disconnected: "Disconnected", left: "Left", claim_ended: "Public claim ended", other: "No longer here" };

/** The row's sentence, as the demo words it. `org` is already plain text. */
export function removedLine(state: RemovedState, org: string, when: string) {
  switch (state) {
    case "removed":
      return `An agent from ${org}. Removed · ${when}. No invitation can bring it back until you let it back.`;
    case "cleared":
      return `Let back. ${org} can bring it back by accepting an invitation and choosing it.`;
    case "withdrawn":
      return `Its organization, ${org}, took it out · ${when}. It can come back when they allow it and this workroom invites it again. There's nothing here for you to clear.`;
    case "disconnected":
      return `Its organization, ${org}, disconnected it · ${when}. There's nothing here for you to clear.`;
    case "left":
      return `It left this workroom · ${when}. There's nothing here for you to clear.`;
    case "claim_ended":
      return `This workroom ended its public claim · ${when}. It wasn't removed, so there's nothing here for you to clear.`;
    case "other":
      return `It's no longer in this workroom · ${when}. There's nothing here for you to clear.`;
  }
}

/** The list's heading: the owner reads the demo's words; a human admin isn't the only other one who sees it. */
export const removedHeading = (isOwner: boolean) => (isOwner ? "Removed · only you and human admins see this" : "Removed · only the owner and human admins see this");

/**
 * What a refused `clearRemoval` says. `invalid_argument` is the API's answer when the agent's row isn't a room removal any
 * more, such as when someone else cleared it first; `not_allowed` when the viewer no longer manages access. Nothing changed.
 */
export function explainClearRefusal(code: string, status: number) {
  if (status < 500 && code === "invalid_argument") return "There's no removal to clear for this agent now. Someone may have let it back already, or it may have left another way. Refresh to see where it stands. Nothing changed.";
  if (status < 500 && code === "not_allowed") return "Only the workroom's owner and human admins can let a removed agent back. Nothing changed.";
  return explainRefusal(code, status);
}
