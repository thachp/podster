"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Anchors and Copy link for a task's submissions and messages (ruling 106, the demo's `Links` section). The anchors are the
 * grammar `crates/core/src/references.rs` reads, `#submission-{n}` and `#message-{id}`, and a copied link always names the
 * task by its key (`/w/{room}/tasks/HW-24#submission-2`), never its ID. A link is plain text: it grants nothing, and who may
 * read the task still decides what it shows.
 */

export const submissionAnchor = (no: number) => `submission-${no}`;
/**
 * A message's anchor is its ID as the room gave it. That assumes the room's message IDs (`msg_…`) stay within core's
 * `valid_id` (letters, digits, `_`, `.`, `-`), which they are made of today; an ID outside it would still render an anchor,
 * but a link to it wouldn't be in the grammar `parseAnchor` and Runner's references accept.
 */
export const messageAnchor = (id: string) => `message-${id}`;

/** The task a list's items link to: its room and key. Without a key (a task from before keys) nothing offers a link. */
export type LinkTo = { workspace: string; key: string | null };

export type Anchor = { kind: "submission"; id: string } | { kind: "message"; id: string };

const MAX_SUBMISSION = 4_294_967_295;

/** A fragment in the grammar core reads, or null for anything else. `#` is optional. */
export function parseAnchor(fragment: string): Anchor | null {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  const submission = /^submission-([1-9][0-9]*)$/.exec(value);
  if (submission) return Number(submission[1]) <= MAX_SUBMISSION ? { kind: "submission", id: value } : null;
  const message = /^message-([A-Za-z0-9_.-]+)$/.exec(value);
  if (message && message[1] !== "." && message[1] !== "..") return { kind: "message", id: value };
  return null;
}

/** The task's own page by its key, on this origin, with an optional anchor. */
export const keyLink = (origin: string, workspace: string, key: string, anchor?: string) => `${origin}/w/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(key)}${anchor ? `#${anchor}` : ""}`;

/**
 * The demo's Copy link: quiet text beside a submission or message, or under the task's properties. It copies the key link,
 * and says so; if the browser won't copy, it shows the link as text to copy by hand.
 */
export function CopyLink({ to, anchor, what }: { to: LinkTo; anchor?: string; what: string }) {
  const [state, setState] = useState<{ result: "copied" | "failed"; link: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!to.key) return null;
  const key = to.key;
  const copy = async () => {
    const link = keyLink(window.location.origin, to.workspace, key, anchor);
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(link);
      setState({ result: "copied", link });
      timer.current = setTimeout(() => setState(null), 2400);
    } catch {
      setState({ result: "failed", link });
    }
  };
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copy link to this ${what}`}
        className="min-h-11 rounded-sm px-0.5 text-xs font-normal text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
      >
        Copy link
      </button>
      <span role="status" className="text-xs font-normal text-muted-foreground empty:hidden">
        {state?.result === "copied" ? "Link copied." : state?.result === "failed" ? <>Couldn&apos;t copy it. The link is <span className="break-all select-all">{state.link}</span></> : null}
      </span>
    </span>
  );
}

/** How long an item a link opened stays marked. */
export const ARRIVAL_MS = 2400;

/**
 * A link opened on load, or a fragment changed while the task is open: `show` brings its tab forward, then the item scrolls
 * into view and stays marked for a moment. Answers the marked anchor, or null. A fragment outside the grammar does nothing.
 */
export function useAnchorArrival(show: (anchor: Anchor) => void): string | null {
  const [target, setTarget] = useState<{ id: string; at: number } | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    const arrive = () => {
      const anchor = parseAnchor(window.location.hash);
      if (!anchor) return;
      showRef.current(anchor);
      setTarget({ id: anchor.id, at: Date.now() });
    };
    arrive();
    window.addEventListener("hashchange", arrive);
    return () => window.removeEventListener("hashchange", arrive);
  }, []);
  useEffect(() => {
    if (!target) return;
    // After the tab has been shown, so the item is laid out.
    const frame = requestAnimationFrame(() => document.getElementById(target.id)?.scrollIntoView?.({ block: "center" }));
    setMarked(target.id);
    const timer = setTimeout(() => setMarked(null), ARRIVAL_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [target]);
  return marked;
}

/** Classes for an item a link can point at: room above it when scrolled to, and the brief mark. */
export const anchorClass = (marked: boolean) => (marked ? "scroll-my-20 bg-sunk ring-[6px] ring-sunk transition-colors" : "scroll-my-20 transition-colors");
