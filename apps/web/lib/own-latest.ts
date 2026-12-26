"use client";

import { useState } from "react";
import { useHeldStore, type Chosen } from "@/lib/room-version";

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
 *
 * The held value lives in the room's version scope beside the version it goes with, by form, so a form drawn again before the
 * refresh lands (another Settings section and back, or the same form in two places) still composes from it. Where a success's
 * answer can't be read as the value, the form holds that it can't tell (`unknown`): until the page catches up it composes from
 * the read and sends the page's own version, so the server refuses it as stale rather than accepting a stale value.
 */
export type Held<T> = { room: string; value: T; sentAt: number; unknown?: false } | { room: string; sentAt: number; unknown: true };

/** Only ever forward: a later change of ours replaces the one held, and an earlier answer arriving late never moves it back. */
export const forwardHeld = <T,>(held: Held<T> | null, next: Held<T> | null): Held<T> | null => (next === null || (held !== null && held.room === next.room && held.sentAt > next.sentAt) ? held : next);

/** Whether the held value still stands: the page's read is no newer than the change that left it. */
const standing = <T,>(room: string, readVersion: number | null, held: Held<T> | null): held is Held<T> => held !== null && held.room === room && readVersion !== null && readVersion <= held.sentAt;

/** What a form shows and composes from: our held value while the page's read is no newer than the change that left it, else the read. */
export const latestOf = <T,>(room: string, read: T, readVersion: number | null, held: Held<T> | null): T => (standing(room, readVersion, held) && !held.unknown ? held.value : read);

/** Whether the form must send the page's own version: our last change's value can't be told and the page hasn't caught up. */
export const pageOnlyOf = <T,>(room: string, readVersion: number | null, held: Held<T> | null): boolean => standing(room, readVersion, held) && held.unknown === true;

/** The value to hold after a success, or null when the change wasn't sent at a version we can vouch for. */
export const heldAfter = <T,>(room: string, value: T, sent: Chosen): Held<T> | null => (sent.version !== null && sent.trusted ? { room, value, sentAt: sent.version } : null);

/** That a success's value can't be told, from the version it was sent at. */
export const unknownAfter = <T,>(room: string, sent: Chosen): Held<T> | null => (sent.version !== null ? { room, sentAt: sent.version, unknown: true } : null);

/**
 * `form` names the form within the room, such as "tags". `value` is what it shows and composes from; `pageOnly` is passed to
 * the command (`useCommands`' option of that name). `keep(value, sent)` goes in a command's `onOk`, with what the server
 * answered for the value (or what was sent, where the answer names nothing); `unknown(sent)` where the answer can't be read.
 */
export function useOwnLatest<T>(room: string, form: string, read: T, readVersion: number | null) {
  const store = useHeldStore();
  const key = `${room}\u0000${form}`;
  const [, redraw] = useState(0);
  const held = (store.get(key) as Held<T> | undefined) ?? null;
  const put = (next: Held<T> | null) => {
    store.set(key, forwardHeld((store.get(key) as Held<T> | undefined) ?? null, next));
    redraw((count) => count + 1);
  };
  return {
    value: latestOf(room, read, readVersion, held),
    pageOnly: pageOnlyOf(room, readVersion, held),
    keep: (value: T, sent: Chosen) => put(heldAfter(room, value, sent)),
    unknown: (sent: Chosen) => put(unknownAfter<T>(room, sent)),
  };
}
