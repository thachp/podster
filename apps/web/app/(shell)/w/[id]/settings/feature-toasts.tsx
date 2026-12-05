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

/** What a refused or conflicting change says, naming the feature and the state it was asked for. */
export function failureText(label: string, next: boolean, kind: "refused" | "conflict", text: string) {
  const turning = `turn ${label} ${next ? "on" : "off"}`;
  if (kind === "conflict") return `Couldn't ${turning}. This workroom changed while you were working, so the switch now shows where it stands.`;
  return `Couldn't ${turning}. ${text}`;
}

/**
 * Inside `FeatureToasts`, sends a switch's settled outcome to the toast instead of a notice under the switch: a save (the page
 * has already refreshed), a refusal (the switch keeps its saved state) and a conflict (refreshed, so the switch shows the
 * saved state). An unknown outcome and a signed-out person stay in the switch's notice, with its own words and its **Try
 * again** or **Sign in**, since a toast can't hold either. Each notice is handled once, StrictMode's second run included.
 * Outside `FeatureToasts`, returns false and the switch keeps its notice for everything.
 */
export function useFeatureToast(commands: Commands, label: string, next: boolean): boolean {
  const show = useContext(FeatureToast);
  const latest = useRef({ commands, label, next });
  const handled = useRef<Commands["notice"]>(null);
  useEffect(() => {
    latest.current = { commands, label, next };
  });
  const { notice } = commands;
  useEffect(() => {
    if (!show || !notice || handled.current === notice) return;
    const { kind, text } = notice;
    if (kind !== "ok" && kind !== "refused" && kind !== "conflict") return;
    handled.current = notice;
    const { commands: current, label: name, next: asked } = latest.current;
    if (kind === "ok") show(text, false);
    else show(failureText(name, asked, kind, text), true);
    if (kind === "conflict") current.review();
    else current.hush();
  }, [show, notice]);
  return show !== null;
}

/**
 * Inside Features, focus comes back to the switch once it's enabled again: `focus()` on a disabled button does nothing,
 * and Ship's confirm button that had focus is gone. Ask for it with the returned function before the change; it moves
 * after the render that ends `busy`.
 */
export function useRefocus(target: React.RefObject<HTMLElement | null>, busy: boolean, enabled: boolean) {
  const wanted = useRef(false);
  useEffect(() => {
    if (busy || !wanted.current) return;
    wanted.current = false;
    if (enabled) target.current?.focus();
  });
  return () => {
    wanted.current = true;
  };
}
