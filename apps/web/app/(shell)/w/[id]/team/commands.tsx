"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { goToSignIn } from "../tasks/go-to-sign-in";
import { explainRefusal } from "./model";
import { Notice } from "@/components/design-system/layout";

type Method = "POST" | "PUT" | "DELETE";

/** One intent, frozen. Sending it again is the same request under the same key, which the API answers from its stored result. */
export type Attempt = { path: string; body: Record<string, unknown>; method: Method; key: string };

export const newAttempt = (path: string, body: Record<string, unknown>, method: Method = "POST"): Attempt => ({ path, body, method, key: crypto.randomUUID() });

/** An unknown outcome keeps the server's code where it gave one, for a page that knows a 5xx of its own wrote nothing. */
export type Outcome<T> = { kind: "ok"; data: T } | { kind: "unknown"; code?: string } | { kind: "conflict" } | { kind: "refused"; code: string; status: number; details?: Record<string, unknown> };

/** Only a refusal means nothing happened. A lost response or a server error may have come after the commit. */
export async function sendAttempt<T>(attempt: Attempt): Promise<Outcome<T>> {
  try {
    const result = await clientCommand<T>(attempt.path, attempt.body, { method: attempt.method, idempotencyKey: attempt.key });
    if (result.ok) return { kind: "ok", data: result.data };
    if (result.status >= 500) return result.code ? { kind: "unknown", code: result.code } : { kind: "unknown" };
    if (result.code === "version_conflict") return { kind: "conflict" };
    return result.details ? { kind: "refused", code: result.code, status: result.status, details: result.details } : { kind: "refused", code: result.code, status: result.status };
  } catch {
    return { kind: "unknown" };
  }
}

type Notice = { kind: "ok" | "refused" | "conflict" | "unknown" | "signed-out"; text: string } | null;

type Success<T> = string | ((data: T) => string | null);

/** `refresh: false` where `onOk` renders the page again itself, such as after a delete, so the page isn't asked for twice. */
type Options<T> = { method?: Method; focus?: boolean; onOk?: (data: T) => void; refresh?: boolean; onDone?: (outcome: Outcome<T>) => void; explain?: (code: string, status: number) => string; conflict?: string };

type Pending<T> = { attempt: Attempt; success: Success<T>; options: Options<T> };

/** The same change, whatever version the page has read since. The body's own version stays frozen in the attempt. */
function sameIntent(attempt: Attempt, path: string, method: Method, body: Record<string, unknown>) {
  const intent = ({ policy_version: _version, ...rest }: Record<string, unknown>) => JSON.stringify(rest);
  return attempt.path === path && attempt.method === method && intent(attempt.body) === intent(body);
}

/**
 * The room's policy version for the next command, shared by every form on a page. A change of ours that went through moves the
 * version on the server, and the page's own copy stays behind until its refresh lands. A second dialog sent before then would
 * be refused as stale although nobody else changed anything (docs/887-staging-check.md, "Notes for the architect"). So after
 * our own success the next command reads the room again first, unless the answer named the new version itself. Nothing is
 * guessed or counted up here, and a conflict, an unknown outcome or a refusal never makes the next command re-read: a change
 * by someone else that the page hasn't seen still answers `version_conflict`. The server decides either way.
 */
export type RoomVersion = { current: () => Promise<number | null>; spent: (data: unknown) => void };

export function useRoomVersion(roomPath: string, version: number | null): RoomVersion {
  const known = useRef<{ version: number | null; stale: boolean }>({ version, stale: false });
  // A new read from the page is the server's word, and supersedes anything learned here.
  useEffect(() => {
    known.current = { version, stale: false };
  }, [version]);
  return {
    current: async () => {
      if (version === null || !known.current.stale) return known.current.version;
      try {
        const read = await clientQuery<{ policy_version?: number | null }>(roomPath);
        if (read.ok && typeof read.data.policy_version === "number") known.current = { version: read.data.policy_version, stale: false };
      } catch {
        // A failed read changes nothing: the old version goes, and the server answers whether it still holds.
      }
      return known.current.version;
    },
    spent: (data) => {
      const named = data !== null && typeof data === "object" ? (data as { policy_version?: unknown }).policy_version : undefined;
      known.current = typeof named === "number" ? { version: named, stale: false } : { ...known.current, stale: true };
    },
  };
}

/**
 * Sends a room's commands and reports what the server said. Never optimistic: the page changes only on the refresh. After an
 * unknown outcome, **Try again** or sending the same change again repeats the frozen attempt, so a change that did commit gets
 * its first answer and doesn't happen twice. A different command replaces it.
 */
export function useCommands(version: number | null | RoomVersion) {
  // Null is a command with no version to send, such as recovery, whose caller can't read one. A RoomVersion is shared by a
  // page's forms, so one form's success is known to the next.
  const source = version !== null && typeof version === "object" ? version : null;
  const router = useRouter();
  const [notice, setNotice] = useState<Notice>(null);
  const [retrying, setRetrying] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending<never> | null>(null);

  async function run<T>(unfinished: Pending<T>, retried: boolean) {
    const { attempt, success, options } = unfinished;
    const outcome = await sendAttempt<T>(attempt);
    // A refused or signed-out retry says nothing about the first attempt, so it stays unfinished. A conflict comes after the
    // replay lookup, so it means the first attempt never committed.
    const stillUnknown = outcome.kind === "unknown" || (retried && outcome.kind === "refused");
    pending.current = stillUnknown ? (unfinished as Pending<never>) : null;
    if (outcome.kind === "ok") {
      source?.spent(outcome.data);
      const text = typeof success === "function" ? success(outcome.data) : success;
      setNotice(text === null ? null : { kind: "ok", text });
      options.onOk?.(outcome.data);
      if (options.refresh !== false) router.refresh();
    } else if (outcome.kind === "conflict") {
      setNotice({ kind: "conflict", text: options.conflict ?? "This workroom changed while you were working. Your change isn't saved." });
    } else if (outcome.kind === "unknown") {
      setNotice({ kind: "unknown", text: "We can't tell whether this saved. Try again: if it did, you'll get that answer and it won't happen twice." });
    } else if (outcome.status === 401) {
      // Not a decision about the change: the person's session has gone, and a first attempt may already have committed.
      setNotice({ kind: "signed-out", text: retried ? "You've been signed out, so we still can't tell whether this saved. Sign in and check." : "You've been signed out, so this didn't save." });
    } else if (retried) {
      // Authority and rate limits come before the replay lookup, so this says nothing about the first attempt.
      setNotice({ kind: "unknown", text: outcome.status === 429 ? "Too many requests, so we still can't tell whether this saved. Wait a minute and try again." : "We still can't tell whether this saved. Refresh to see where things stand." });
    } else {
      setNotice({ kind: "refused", text: (options.explain ?? explainRefusal)(outcome.code, outcome.status) });
    }
    options.onDone?.(outcome);
    if (options.focus) noticeRef.current?.focus();
    return outcome;
  }

  const send = async <T,>(path: string, body: Record<string, unknown>, success: Success<T>, options: Options<T> = {}) => {
    const method = options.method ?? "POST";
    const unfinished = pending.current as Pending<T> | null;
    // The frozen attempt keeps the version it was first sent with, so a change that did commit gets its stored answer.
    if (unfinished && sameIntent(unfinished.attempt, path, method, body)) return run<T>({ ...unfinished, success, options }, true);
    const current = source ? await source.current() : (version as number | null);
    const full = current === null ? body : { policy_version: current, ...body };
    return run<T>({ attempt: newAttempt(path, full, method), success, options }, false);
  };

  const tryAgain = async () => {
    const unfinished = pending.current;
    if (!unfinished) return;
    setRetrying(true);
    await run(unfinished, true);
    setRetrying(false);
    noticeRef.current?.focus();
  };

  const review = () => {
    setNotice(null);
    router.refresh();
  };

  const clear = () => {
    pending.current = null;
    setNotice(null);
  };

  /** Hides the notice and keeps an unfinished attempt, for a page that says the outcome its own way and offers Try again. */
  const hush = () => setNotice(null);

  return { notice, noticeRef, send, tryAgain, retrying, review, clear, hush };
}

export type Send = ReturnType<typeof useCommands>["send"];

/** Always there, because focus moves here when a result removes the control that asked. */
export function CommandNotice({ commands }: { commands: Pick<ReturnType<typeof useCommands>, "notice" | "noticeRef" | "tryAgain" | "retrying" | "review"> }) {
  const { notice, noticeRef, tryAgain, retrying, review } = commands;
  return (
    <div ref={noticeRef} tabIndex={-1} role="status" className="rounded-lg outline-none">
      {notice?.kind === "ok" ? <Notice tone="success">{notice.text}</Notice> : null}
      {notice?.kind === "refused" ? (
        <Notice tone="error" role="alert">
          {notice.text}
        </Notice>
      ) : null}
      {notice?.kind === "signed-out" ? (
        <Notice tone="warning" role="alert">
          {notice.text}{" "}
          <Button variant="link" className="h-auto p-0 text-foreground underline" onClick={goToSignIn}>
            Sign in
          </Button>
        </Notice>
      ) : null}
      {notice?.kind === "conflict" ? (
        <Notice tone="warning" role="alert">
          {notice.text}{" "}
          <Button variant="link" className="h-auto p-0 text-foreground underline" onClick={review}>
            Review latest
          </Button>
        </Notice>
      ) : null}
      {notice?.kind === "unknown" ? (
        <Notice tone="warning" role="alert">
          {notice.text}{" "}
          <Button variant="link" className="h-auto p-0 text-foreground underline" disabled={retrying} onClick={() => void tryAgain()}>
            {retrying ? "Trying…" : "Try again"}
          </Button>
        </Notice>
      ) : null}
    </div>
  );
}
