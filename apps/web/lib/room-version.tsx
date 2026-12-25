"use client";

import { createContext, useContext, useRef, type ReactNode, type RefObject } from "react";
import { clientQuery } from "@/lib/gateway/client";

/**
 * What this tab has learned of the room's policy version from its own commands since the page last read it. Every form in a
 * room shares one, through `RoomVersionScope`, because one counter guards them all: Settings' switches, Overview's editors and
 * Team's dialogs, and the Ideas, Testing and Deliverables settings reads, which report that same counter.
 */
type Learned = {
  /** The highest version the server has named to us, from an answer or a read. Null until it names one. */
  known: number | null;
  /** A command of ours went through and its answer didn't name the new version, so the next command reads first. */
  stale: boolean;
  /** The version that command was accepted at. A page read past it already includes our change. Null for one sent without. */
  sentAt: number | null;
};

/** The room read, which reports `policy_version` to those who manage the room. */
export const roomPath = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}`;

const fresh = (): Learned => ({ known: null, stale: false, sentAt: null });

const Scope = createContext<RefObject<Learned> | null>(null);

/** One room's shared version, for every form under it. The room layout puts it round the room's pages, keyed by the room. */
export function RoomVersionScope({ children }: { children: ReactNode }) {
  const learned = useRef<Learned>(fresh());
  return <Scope.Provider value={learned}>{children}</Scope.Provider>;
}

/**
 * The room's policy version for a form's next command. A change of ours that went through moves the version on the server,
 * and the page's own copy stays behind until its refresh lands, so a second change sent before then, from this form or any
 * other in the room, would be refused as stale although nobody else changed anything (docs/887-staging-check.md, "Notes for
 * the architect"). So after our own success the next command reads again first (`readPath`, a read that reports the room's
 * `policy_version` to this viewer), unless the answer named the new version itself. Nothing is guessed or counted up here,
 * and a conflict, an unknown outcome or a refusal never makes the next command re-read: a change by someone else that the page
 * hasn't seen still answers `version_conflict`. The server decides either way.
 *
 * The version only ever rises, and every number used here is one the server gave, so the higher of the page's read and what
 * we learned is never ahead of the server. A command of ours accepted at version N means the server stood at exactly N then,
 * so a page read above N was taken after it and needs no extra read.
 */
export type RoomVersion = { current: () => Promise<number | null>; spent: (data: unknown, sentAt: number | null) => void };

export function useRoomVersion(readPath: string, version: number | null): RoomVersion {
  const shared = useContext(Scope);
  // Outside a room's scope, such as a component rendered on its own, the form keeps its own.
  const local = useRef<Learned>(fresh());
  const learned = shared ?? local;
  return {
    current: async () => {
      // Null is a viewer the read gave no version to: the command goes without one, and the server answers.
      if (version === null) return null;
      const state = learned.current;
      const caughtUp = state.sentAt !== null && version > state.sentAt;
      if (state.stale && !caughtUp) {
        try {
          const answer = await clientQuery<{ policy_version?: number | null }>(readPath);
          if (answer.ok && typeof answer.data.policy_version === "number") {
            state.known = Math.max(state.known ?? answer.data.policy_version, answer.data.policy_version);
            state.stale = false;
          }
        } catch {
          // A failed read changes nothing: the old version goes, and the server answers whether it still holds.
        }
      }
      return state.known !== null && state.known > version ? state.known : version;
    },
    spent: (data, sentAt) => {
      const state = learned.current;
      const named = data !== null && typeof data === "object" ? (data as { policy_version?: unknown }).policy_version : undefined;
      if (typeof named === "number") {
        state.known = Math.max(state.known ?? named, named);
        state.stale = false;
      } else {
        // A command sent without a version can still move it, such as a visibility change; with nothing to compare a page
        // read against, the next command reads first.
        state.stale = true;
        state.sentAt = sentAt;
      }
    },
  };
}
