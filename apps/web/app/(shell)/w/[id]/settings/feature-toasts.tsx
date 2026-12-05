"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Toast } from "@/components/design-system/bits";
import type { useCommands } from "../team/commands";

type Commands = ReturnType<typeof useCommands>;
type Shown = { text: string; ms: number; stamp: number };
type Show = (text: string, failed: boolean) => void;

const FeatureToast = createContext<Show | null>(null);

/**
 * Settings → General → Features (issue 958; the demo's `featuresSection()`): one shared toast for the room's feature switches.
 * Each change says so here once it saves, naming the feature and its new state, and never in a message under its switch. A
 * failure says so here too, a little longer, and the switch keeps the state the server last gave.
 */
export function FeatureToasts({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const show = useCallback<Show>((text, failed) => setShown((last) => ({ text, ms: failed ? 7000 : 4000, stamp: (last?.stamp ?? 0) + 1 })), []);
  const done = useCallback(() => setShown(null), []);
  return (
    <FeatureToast.Provider value={show}>
      {children}
      <Toast message={shown?.text ?? null} ms={shown?.ms} stamp={shown?.stamp} onDone={done} />
    </FeatureToast.Provider>
  );
}

/** What a failed change says, by what the server answered, naming the feature and the state it was asked for. */
export function failureText(label: string, next: boolean, notice: NonNullable<Commands["notice"]>) {
  const turning = `turn ${label} ${next ? "on" : "off"}`;
  if (notice.kind === "unknown") return `We can't tell whether ${label} turned ${next ? "on" : "off"}. Switch it again to retry: if it did save, it won't happen twice.`;
  if (notice.kind === "conflict") return `Couldn't ${turning}. This workroom changed while you were working, so the switch now shows where it stands.`;
  return `Couldn't ${turning}. ${notice.text}`;
}

/**
 * Inside `FeatureToasts`, sends a switch's outcome to the toast instead of a notice under the switch. Success has already
 * refreshed the page. A conflict refreshes it, so the switch shows the saved state; any other failure leaves the switch as
 * it was, and switching again repeats a change whose outcome is unknown, under the same key. Outside it, returns false and
 * the switch keeps its notice.
 */
export function useFeatureToast(commands: Commands, label: string, next: boolean): boolean {
  const show = useContext(FeatureToast);
  const latest = useRef({ commands, label, next });
  latest.current = { commands, label, next };
  const { notice } = commands;
  useEffect(() => {
    if (!show || !notice) return;
    const { commands: current, label: name, next: asked } = latest.current;
    if (notice.kind === "ok") {
      show(notice.text, false);
      current.hush();
    } else {
      show(failureText(name, asked, notice), true);
      if (notice.kind === "conflict") current.review();
      else current.hush();
    }
  }, [show, notice]);
  return show !== null;
}
