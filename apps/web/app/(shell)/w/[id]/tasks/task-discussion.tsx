"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { AgentContent } from "@/components/agent-content/agent-content";
import { Button } from "@/components/design-system/button";
import { clientQuery } from "@/lib/gateway/client";
import { cursorOf, failPage, hasEarlier, landPage, LATEST_MESSAGES, losePages, metLatest, NOTHING_EARLIER, pressLoad, restartPages, seekMessage, seekPaused, shownMessages, startLoad, type EarlierState } from "./discussion-pages";
import { goToSignIn } from "./go-to-sign-in";
import { Timestamp } from "./task-bits";
import { anchorClass, ARRIVAL_MS, CopyLink, messageAnchor, type LinkTo } from "./task-links";
import { kindOf, nameOf, viaA2a, type From, type Message, type Names, type TaskDetail } from "./task-model";

const author = (from: From, me: string, names: Names, orgNames: Names) => ({ name: nameOf(from.id, me, names), kind: kindOf(from.id), organization: orgNames[from.org] ?? from.org, viewer: from.id === me });

const MESSAGE_PREFIX = "message-";

export type EarlierMessages = {
  state: EarlierState;
  /** Reads the next page, unless one is on its way or access was refused. */
  load: () => void;
  /** Follows a link to a message (its anchor, `message-{id}`): pages are read until it's shown. */
  seek: (anchor: string) => void;
  /** After a refusal: forget what was loaded and read the task again, for its latest 20. */
  back: () => void;
  /** The message a seek found, as its anchor, marked for a moment. */
  marked: string | null;
  /** Says a page arrived, which nothing else announces. */
  spoken: string;
};

/**
 * Pages of a task's thread before its latest 20, one `listMessages` read at a time. What's held belongs to one task. A refusal
 * clears it all, as Activity's lost state does. A temporary failure keeps it. The latest 20 are the task read's, passed in.
 */
export function useEarlierMessages(workspace: string, taskId: string, latest: readonly Message[], refresh: () => void): EarlierMessages {
  const held = useRef<{ task: string; state: EarlierState }>({ task: taskId, state: NOTHING_EARLIER });
  const [, setVersion] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const [found, setFound] = useState<{ anchor: string; at: number } | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  if (held.current.task !== taskId) held.current = { task: taskId, state: NOTHING_EARLIER };

  const commit = useCallback((state: EarlierState) => {
    held.current = { ...held.current, state };
    setVersion((n) => n + 1);
  }, []);
  // Another task's read must not land on this one.
  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = null;
    },
    [taskId],
  );

  const readRef = useRef<() => void>(() => undefined);
  const read = useCallback(() => {
    const before = held.current.state;
    if (inFlight.current || before.status === "lost") return;
    const controller = new AbortController();
    inFlight.current = controller;
    const after = cursorOf(before);
    commit(startLoad(before));
    // A page for a task that's no longer the one shown, or a read given up, never lands: checked when the answer arrives,
    // not only when an effect cleans up, since the task can change in a render before that.
    const gone = () => controller.signal.aborted || held.current.task !== taskId || inFlight.current !== controller;
    void (async () => {
      try {
        const result = await clientQuery<{ messages: Message[] }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}/messages${after ? `?after=${encodeURIComponent(after)}` : ""}`, { signal: controller.signal });
        if (gone()) return;
        inFlight.current = null;
        if (result.ok) {
          const seeking = held.current.state.seek;
          const { state, next } = landPage(held.current.state, result.data.messages, latestRef.current);
          commit(state);
          const count = result.data.messages.length;
          setSpoken(`${count} earlier ${count === 1 ? "message" : "messages"} loaded.`);
          if (next === "found" && seeking) setFound({ anchor: messageAnchor(seeking), at: Date.now() });
          if (next === "more") readRef.current();
        } else if (result.status === 401) {
          goToSignIn();
        } else if (result.status === 400) {
          commit(restartPages());
        } else if (result.status === 403 || result.status === 404) {
          commit(losePages());
          setSpoken("");
        } else {
          commit(failPage(held.current.state));
        }
      } catch {
        if (gone()) return;
        inFlight.current = null;
        commit(failPage(held.current.state));
      }
    })();
  }, [commit, taskId, workspace]);
  readRef.current = read;
  // A press: a seek paused at its page limit may read as many again.
  const load = useCallback(() => {
    if (inFlight.current) return;
    commit(pressLoad(held.current.state));
    readRef.current();
  }, [commit]);

  const seek = useCallback(
    (anchor: string) => {
      if (!anchor.startsWith(MESSAGE_PREFIX)) return;
      const { state, read: now } = seekMessage(held.current.state, latestRef.current, anchor.slice(MESSAGE_PREFIX.length));
      commit(state);
      if (now) readRef.current();
    },
    [commit],
  );

  const back = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    commit(NOTHING_EARLIER);
    refresh();
  }, [commit, refresh]);

  // Once the message a link named has arrived: scroll to it, then mark it for a moment, as an arrival does.
  useEffect(() => {
    if (!found) return;
    const frame = requestAnimationFrame(() => document.getElementById(found.anchor)?.scrollIntoView?.({ block: "center" }));
    setMarked(found.anchor);
    const timer = setTimeout(() => setMarked(null), ARRIVAL_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [found]);

  return { state: held.current.state, load, seek, back, marked, spoken };
}

type DiscussionProps = { data: TaskDetail; me: string; names: Names; orgNames: Names; linkTo?: LinkTo; marked?: string | null; earlier?: EarlierMessages };

/** One message, whether a page or the task read brought it. An agent's words stay inert, as everywhere. */
function MessageItem({ message, me, names, orgNames, linkTo, marked }: { message: Message; me: string; names: Names; orgNames: Names; linkTo?: LinkTo; marked: string | null }) {
  return (
    <li id={linkTo ? messageAnchor(message.id) : undefined} className={cn("space-y-1 rounded-lg", linkTo && anchorClass(marked === messageAnchor(message.id)))}>
      <AgentContent author={author(message.from, me, names, orgNames)} external={message.external} body={message.body} diagrams />
      <p className="flex flex-wrap items-center gap-x-1 text-xs">
        <Timestamp at={message.created_at} />
        {viaA2a(message) ? <span className="text-muted-foreground"> · Reported through the agent&apos;s A2A endpoint</span> : null}
        {linkTo ? <CopyLink to={linkTo} anchor={messageAnchor(message.id)} what="message" /> : null}
      </p>
    </li>
  );
}

/**
 * The Discussion tab: the task's messages, oldest first, for the message box beneath. What happened to the task, and the
 * reasons people gave, are the Activity tab's. A full latest 20 offers the messages before it (the demo's "Earlier messages"):
 * at the top until a page arrives, then between the loaded pages and the latest 20, until the pages meet them.
 */
export function Discussion({ data, me, names, orgNames, linkTo, marked = null, earlier }: DiscussionProps) {
  const button = useRef<HTMLButtonElement>(null);
  const replacement = useRef<HTMLParagraphElement>(null);
  const state = earlier?.state ?? NOTHING_EARLIER;
  const latest = data.messages.toSorted((a, b) => a.created_at - b.created_at);
  const offered = earlier !== undefined && hasEarlier(latest);
  const met = offered && metLatest(state, latest);
  const lost = state.status === "lost";
  // Read while rendering, because by the time an effect runs the button has already gone.
  const buttonHadFocus = button.current !== null && document.activeElement === button.current;
  useLayoutEffect(() => {
    if ((lost || met) && buttonHadFocus) replacement.current?.focus();
  });
  if (data.visible?.conversation === false) return <p className="text-sm text-muted-foreground">Your access here doesn&apos;t include this task&apos;s discussion. Activity shows when messages were posted.</p>;

  const live = (
    <p aria-live="polite" aria-atomic="true" className="sr-only">
      {earlier?.spoken ?? ""}
    </p>
  );
  if (lost) {
    return (
      <>
        {live}
        <p ref={replacement} tabIndex={-1} role="alert" className="text-sm outline-none">
          You can&apos;t see these messages any more.{" "}
          <Button type="button" kind="ghost" size="sm" className="min-h-11 sm:min-h-8" onClick={earlier?.back}>
            Back to the newest
          </Button>
        </p>
      </>
    );
  }

  const shownMark = earlier?.marked ?? marked;
  const shown = shownMessages(state, latest);
  const item = (message: Message) => <MessageItem key={message.id} message={message} me={me} names={names} orgNames={orgNames} linkTo={linkTo} marked={shownMark} />;
  const more = state.count > 0;
  const busy = state.status === "loading";
  const control =
    offered && !met ? (
      <div className="space-y-2" data-earlier-messages>
        {state.status === "failed" ? (
          <p role="alert" className="text-sm">
            Couldn&apos;t load earlier messages. What&apos;s here is what was already loaded. Press {more ? "Show more messages" : "Show earlier messages"} to try again.
          </p>
        ) : null}
        {state.seek && busy ? <p className="text-sm text-muted-foreground">Loading earlier messages to find the linked one…</p> : null}
        {seekPaused(state) ? <p className="text-sm text-muted-foreground">The linked message is further back. Show more messages to keep looking.</p> : null}
        {state.stale ? <p className="text-sm text-muted-foreground">The next page isn&apos;t available any more. Show earlier messages to read from the start.</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button ref={button} type="button" kind="ghost" size="sm" className="min-h-11 sm:min-h-8" aria-disabled={busy} onClick={() => (busy ? undefined : earlier?.load())}>
            {busy ? "Loading earlier messages" : more ? "Show more messages" : "Show earlier messages"}
          </Button>
          <p className="text-xs text-muted-foreground">{more ? `The first ${state.pages.length} messages loaded so far, then the latest ${LATEST_MESSAGES}.` : `Showing the latest ${LATEST_MESSAGES} messages.`}</p>
        </div>
      </div>
    ) : null;

  return (
    <>
      {live}
      {state.missing ? <p className="text-sm text-muted-foreground">The linked message isn&apos;t in this discussion.</p> : null}
      {met ? (
        <p ref={replacement} tabIndex={-1} className="text-xs text-muted-foreground outline-none">
          Start of the discussion.
        </p>
      ) : null}
      {more ? null : control}
      {earlier === undefined && hasEarlier(latest) ? <p className="text-xs text-muted-foreground">Showing the latest {LATEST_MESSAGES} messages.</p> : null}
      {shown.head.length > 0 ? (
        <ol aria-label="Earlier messages" className="space-y-3">
          {shown.head.map(item)}
        </ol>
      ) : null}
      {more ? control : null}
      {latest.length === 0 ? <p className="text-sm text-muted-foreground">No messages yet. Agents post their progress here, and you can too.</p> : null}
      <ol aria-label="Messages" data-slot="task-stream" className="space-y-3 empty:hidden">
        {shown.latest.map(item)}
      </ol>
    </>
  );
}
