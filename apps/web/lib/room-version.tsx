"use client";

import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { clientQuery } from "@/lib/gateway/client";

/**
 * What this tab has learned of the room's policy version from its own commands since the page last read it. Every form in a
 * room shares one, through `RoomVersionScope`, because one counter guards them all: Settings' switches, Overview's editors and
 * Team's dialogs, and the Ideas, Testing and Deliverables settings reads, which report that same counter.
 */
type Learned = {
  /** The version the server holds after our own changes alone, checked against the page's read. Null until there's one. */
  known: number | null;
  /** A version read after a change of ours that can't be checked (sent without a version). Only low-risk edits use it. */
  loose: number | null;
  /** A command of ours went through and its answer didn't name the new version, so the next command reads first. */
  stale: boolean;
  /** The version that command was accepted at. Null for one sent without a version. */
  sentAt: number | null;
  /** Whether that version was the page's own or one checked here, so the version after it is ours alone. */
  sentTrusted: boolean;
  /** The highest version a page in this room has read and shown, for a sheet that reads the room itself. */
  page: number | null;
  /**
   * Each form's own latest whole value (lib/own-latest), by form, kept here beside `known` so a form that remounts before the
   * page's refresh lands (another Settings section, the same form drawn in two places) still composes from it.
   */
  held: Map<string, unknown>;
};

/** The room read, which reports `policy_version` to those who manage the room. */
export const roomPath = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}`;

const fresh = (): Learned => ({ known: null, loose: null, stale: false, sentAt: null, sentTrusted: false, page: null, held: new Map() });

const Scope = createContext<RefObject<Learned> | null>(null);

/** One room's shared version, for every form under it. The room layout puts it round the room's pages, keyed by the room. */
export function RoomVersionScope({ children }: { children: ReactNode }) {
  const learned = useRef<Learned>(fresh());
  return <Scope.Provider value={learned}>{children}</Scope.Provider>;
}

const higher = (a: number, b: number | null) => (b !== null && b > a ? b : a);

/** The version to send, and whether it holds only our own changes since the page's read. */
export type Chosen = { version: number | null; trusted: boolean };

/**
 * The room's policy version for a form's next command. A change of ours that went through moves the version on the server,
 * and the page's own copy stays behind until its refresh lands, so a second change sent before then, from this form or any
 * other in the room, would be refused as stale although nobody else changed anything (docs/887-staging-check.md, "Notes for
 * the architect").
 *
 * So after our own success the next command reads again first (`readPath`, a read that reports the room's `policy_version`
 * to this viewer), unless the answer named the new version itself. The read is taken only if it is exactly one more than the
 * version our command was accepted at: Rust moves the version by one per accepted change (`audit_as`), so anything else means
 * someone else changed the room in between, and the page's version goes instead, so the server answers `version_conflict` and
 * the person reviews the latest rather than acting over a change they haven't seen (architect, PR 1379 review). Nothing is
 * guessed or counted up here, and a conflict, an unknown outcome or a refusal never makes the next command re-read.
 *
 * A change of ours sent without a version (visibility, auto-accept, blocked organizations, applications, a repository
 * request) moves the version too, but there's nothing to check a read against. After one, a low-risk edit (goal, brief, a
 * name or topic, a number someone picks) still reads again and takes it; an `authority` command (ownership, archive, delete,
 * grants, members' access and roles) sends the version it can vouch for, and a change it can't see is refused. So does a
 * command that sends a whole value composed from what the page read (the tag list, Runner rules, a switch flipped from what it
 * shows): taking an unchecked version would let it replace someone else's change unseen, so it's `whole` and goes as
 * `authority` does, and the form composes the value from our own last answer until the page catches up (lib/own-latest).
 *
 * A command of ours accepted at version N means the server stood at exactly N then, so a page read above N was taken after it
 * and needs no extra read.
 */
export type RoomVersion = {
  /** `pageOnly` sends the page's own version, for a form that can't tell what our last change left (lib/own-latest). */
  current: (authority?: boolean, pageOnly?: boolean) => Promise<Chosen>;
  spent: (data: unknown, sent: Chosen) => void;
  /**
   * For a sheet that reads the room itself and sends what it read (Team's access and role-opening sheets): its success is
   * ours too, so the next command here knows. What it sent counts as checked only if it's the version this room's pages can
   * vouch for; one that saw someone else's change the page hasn't shown stays unchecked, so an authority command still conflicts.
   */
  spentFresh: (data: unknown, sentVersion: number | null) => void;
};

/** The room's store of held whole values (lib/own-latest): the scope's, or the form's own outside one. */
export function useHeldStore(): Map<string, unknown> {
  const shared = useContext(Scope);
  const local = useRef<Learned>(fresh());
  return (shared ?? local).current.held;
}

export function useRoomVersion(readPath: string, version: number | null): RoomVersion {
  const shared = useContext(Scope);
  // Outside a room's scope, such as a component rendered on its own, the form keeps its own.
  const local = useRef<Learned>(fresh());
  const learned = shared ?? local;
  useEffect(() => {
    if (version !== null) learned.current.page = higher(version, learned.current.page);
  }, [learned, version]);
  const spent = (data: unknown, sent: Chosen) => {
    const state = learned.current;
    const named = data !== null && typeof data === "object" ? (data as { policy_version?: unknown }).policy_version : undefined;
    if (typeof named === "number") {
      // The server's version right after our change: ours alone if what we sent was.
      if (sent.version !== null && sent.trusted) state.known = higher(named, state.known);
      else state.loose = higher(named, state.loose);
      state.stale = false;
    } else {
      state.stale = true;
      state.sentAt = sent.version;
      state.sentTrusted = sent.version !== null && sent.trusted;
    }
  };
  const read = async () => {
    try {
      const answer = await clientQuery<{ policy_version?: number | null }>(readPath);
      return answer.ok && typeof answer.data.policy_version === "number" ? answer.data.policy_version : null;
    } catch {
      return null;
    }
  };
  return {
    current: async (authority = false, pageOnly = false) => {
      // Null is a viewer the read gave no version to: the command goes without one, and the server answers.
      if (version === null) return { version: null, trusted: false };
      // It can be accepted only if nothing moved since the page's read; else the person reviews the latest.
      if (pageOnly) return { version, trusted: true };
      const state = learned.current;
      const caughtUp = state.sentAt !== null && version > state.sentAt;
      if (state.stale && !caughtUp) {
        if (state.sentAt !== null && state.sentTrusted) {
          // Exactly one more is our change alone. Anything else, or a failed read, leaves the version we can vouch for.
          const now = await read();
          if (now === state.sentAt + 1) state.known = higher(now, state.known);
          state.stale = false;
        } else if (!authority) {
          const now = await read();
          if (now !== null) {
            state.loose = higher(now, state.loose);
            state.stale = false;
          }
        }
      }
      const vouched = higher(version, state.known);
      if (authority) return { version: vouched, trusted: true };
      const best = higher(vouched, state.loose);
      return { version: best, trusted: best === vouched };
    },
    spent,
    spentFresh: (data, sentVersion) => {
      const state = learned.current;
      const vouched = state.page === null ? null : higher(state.page, state.known);
      spent(data, { version: sentVersion, trusted: sentVersion !== null && sentVersion === vouched });
    },
  };
}
