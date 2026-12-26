"use client";

import { useState } from "react";
import type { Chosen } from "@/lib/room-version";

/**
 * A room value as our own last change left it, held until the page's read catches up (architect ruling on issue 1386).
 *
 * A form that sends a whole value composed from what the page read (the room's tag list, its Runner rules, a switch flipped
 * from what it shows) must compose it from our latest known state. Since PR 1379 a second change sent before the page's
 * refresh lands carries the version our first change left, which the server accepts, so a value composed from the page's
 * stale read would quietly undo our own first change. So after our own success the form holds the value the server answered
 * (or, where the answer names none, the value we sent), and composes from it until the page reads a version newer than the
 * one that change was accepted at: a read above it was taken after our change, and holds it or someone else's later one.
 *
 * Only a change sent at a version this tab can vouch for is held (`Chosen.trusted`), so the value is ours alone. Nothing here
 * guesses a version or absorbs someone else's change: theirs moves the server past what we send, and it's refused as stale.
 */
export type Held<T> = { room: string; value: T; sentAt: number };

/** Only ever forward: a later change of ours replaces the one held, and an earlier answer arriving late never moves it back. */
export const forwardHeld = <T,>(held: Held<T> | null, next: Held<T> | null): Held<T> | null => (next === null || (held !== null && held.room === next.room && held.sentAt > next.sentAt) ? held : next);

/** What a form shows and composes from: our held value while the page's read is no newer than the change that left it, else the read. */
export const latestOf = <T,>(room: string, read: T, readVersion: number | null, held: Held<T> | null): T =>
  held !== null && held.room === room && readVersion !== null && readVersion <= held.sentAt ? held.value : read;

/** The value to hold after a success, or null when the change wasn't sent at a version we can vouch for. */
export const heldAfter = <T,>(room: string, value: T, sent: Chosen): Held<T> | null => (sent.version !== null && sent.trusted ? { room, value, sentAt: sent.version } : null);

/**
 * `value` is what the form shows and composes from. `keep(value, sent)` goes in a command's `onOk`, with what the server
 * answered for the value (or what was sent, where the answer names nothing), and the version it was sent at.
 */
export function useOwnLatest<T>(room: string, read: T, readVersion: number | null) {
  const [held, setHeld] = useState<Held<T> | null>(null);
  return {
    value: latestOf(room, read, readVersion, held),
    keep: (value: T, sent: Chosen) => setHeld((current) => forwardHeld(current, heldAfter(room, value, sent))),
  };
}
