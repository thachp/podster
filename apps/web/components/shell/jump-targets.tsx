"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { plainLine } from "@/components/agent-content/text";

/**
 * What ⌘K can jump to beyond the screens and the room list: things a page has already read, such as the Board's tasks.
 * A page hands them over; the palette never reads them itself, so it spends nothing of the person's gateway rate limit.
 */
export type JumpTarget = {
  id: string;
  label: string;
  /** What kind of thing it is, shown beside it, such as "Task". */
  kind: string;
  href: string;
  /**
   * The server's answer that this viewer decides it, such as being the task's named reviewer. Then ⌘K's "approve" offers a
   * link to the review, which is where the decision is made. It never approves.
   */
  review?: boolean;
};

type Setter = (key: string, targets: JumpTarget[] | null) => void;

// Two contexts, so a page handing its list over isn't rendered again because the list it handed over changed.
const SetContext = createContext<Setter>(() => undefined);
const TargetsContext = createContext<JumpTarget[]>([]);

export function JumpTargetsProvider({ children }: { children: React.ReactNode }) {
  const [byKey, setByKey] = useState<Record<string, JumpTarget[]>>({});
  const set = useCallback((key: string, targets: JumpTarget[] | null) => {
    setByKey((held) => {
      if (targets === null) {
        if (!(key in held)) return held;
        const { [key]: _gone, ...rest } = held;
        return rest;
      }
      return held[key] === targets ? held : { ...held, [key]: targets };
    });
  }, []);
  const targets = useMemo(() => Object.values(byKey).flat(), [byKey]);
  return (
    <SetContext.Provider value={set}>
      <TargetsContext.Provider value={targets}>{children}</TargetsContext.Provider>
    </SetContext.Provider>
  );
}

export const useJumpTargetList = () => useContext(TargetsContext);

/** Hands what a page has read to ⌘K while the page is showing. Pass a memoized list, so it isn't handed over every render. */
export function useJumpTargets(key: string, targets: JumpTarget[]) {
  const set = useContext(SetContext);
  useEffect(() => {
    set(key, targets);
  }, [key, targets, set]);
  useEffect(() => () => set(key, null), [key, set]);
}

/** A room's tasks as ⌘K targets, from the list the Board already has. Titles are agent or person content: plain text only. */
export function taskTargets(room: string, tasks: { id: string; title: string; status: string; reviewer?: string | null }[], me: string): JumpTarget[] {
  return tasks.map((task) => ({
    id: `task:${task.id}`,
    label: plainLine(task.title) || "Untitled task",
    kind: "Task",
    href: `/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(task.id)}`,
    review: task.status === "submitted" && task.reviewer === me,
  }));
}
