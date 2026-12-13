"use client";

import { Component, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ButtonGroup } from "@/components/design-system/controls";
import { Button } from "@/components/design-system/button";
import type { DiagramTheme, ErrorCode } from "./protocol";
import { altText, NOTES, screen, syntaxNote, type Kind } from "./screen";
import type { Drawn, Outcome } from "./renderer";

/** Why a panel shows its source and not a picture, when it's decided before drawing. */
export type Held = "per_body";

/** The renderer stays out of the dashboard's chunks until a diagram is near the view (D2.3). Loaded once, and again after a failure. */
let renderer: ReturnType<typeof importRenderer> | null = null;
const importRenderer = () => import("./renderer");
const loadRenderer = () =>
  (renderer ??= importRenderer().catch((error: unknown) => {
    renderer = null;
    throw error;
  }));

function currentTheme(): DiagramTheme {
  if (typeof document === "undefined") return "light";
  const saved = document.documentElement.dataset.theme;
  if (saved === "dark" || saved === "light") return saved;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** The page's theme, as the root layout's `data-theme` or the system's setting says, kept current. */
export function useDiagramTheme(): DiagramTheme {
  const [theme, setTheme] = useState<DiagramTheme>("light");
  useEffect(() => {
    const update = () => setTheme(currentTheme());
    update();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", update);
    return () => {
      observer?.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, []);
  return theme;
}

/** A fixed note for each reason, never Mermaid's own words. */
export function noteFor(error: ErrorCode | "paused" | "per_page" | "config", line?: number): string {
  switch (error) {
    case "config":
      return NOTES.settings;
    case "syntax":
      return line ? syntaxNote(line) : NOTES.syntaxNoLine;
    case "unsupported":
      return NOTES.unsupported;
    case "too_large":
      return NOTES.tooLarge;
    case "timeout":
      return NOTES.timeout;
    case "paused":
      return NOTES.paused;
    case "per_page":
      return NOTES.perPage;
    default:
      return NOTES.unavailable;
  }
}

/** Wide diagrams scroll here and never the page. It takes focus only when it scrolls (D5), as TableScroller does. */
function DiagramScroller({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setScrolls(element.scrollWidth > element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} role="group" aria-label="Diagram. It may scroll sideways." tabIndex={scrolls ? 0 : undefined} data-slot="diagram-scroller" className="max-w-full overflow-x-auto p-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      {children}
    </div>
  );
}

/** `late` marks a note that came from drawing, which is announced; one decided before drawing is just shown. */
type Status = { kind: "waiting" } | { kind: "drawing" } | { kind: "ask" } | { kind: "drawn"; drawn: Drawn } | { kind: "note"; note: string; late?: boolean };

/** Shown where the frame shares the page's thread (security review M1): drawing waits for the reader's click. */
export const ASK_NOTE = "This browser draws diagrams on the page itself, which can make the page stop for a moment, so each one is drawn when you ask.";

/**
 * A ```mermaid fence, where the surface draws diagrams (docs/spec/MERMAID.md D4, D5, D6; the demo's `mmPanel`): its kind,
 * Diagram | Source, Copy source, and the picture as an image or the source as code. The saved Markdown is never changed.
 */
export function DiagramPanel({ source, held }: { source: string; held?: Held }) {
  const screened = screen(source);
  const theme = useDiagramTheme();
  const [view, setView] = useState<"diagram" | "source">("diagram");
  const [status, setStatus] = useState<Status>(() => (held === "per_body" ? { kind: "note", note: NOTES.perBody } : !screened.ok ? { kind: "note", note: screened.note } : { kind: "waiting" }));
  const [near, setNear] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const drawable = screened.ok && !held;
  const kind: Kind | null = screened.kind;

  // Only once it's within a screen of the view (D3f), and drawn again when the theme changes.
  useEffect(() => {
    if (!drawable || near) return;
    const element = panel.current;
    if (!element || typeof IntersectionObserver === "undefined") return setNear(true);
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { rootMargin: "100% 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [drawable, near]);

  useEffect(() => {
    if (!drawable || !near) return;
    let stop: (() => void) | null = null;
    let live = true;
    // The old picture stays until the new one arrives.
    setStatus((now) => (now.kind === "drawn" ? now : { kind: "drawing" }));
    loadRenderer().then(
      ({ requestDiagram }) => {
        if (!live) return;
        stop = requestDiagram(
          source,
          theme,
          (outcome: Outcome) => setStatus("drawn" in outcome ? { kind: "drawn", drawn: outcome.drawn } : outcome.error === "ask" ? { kind: "ask" } : { kind: "note", note: noteFor(outcome.error, outcome.line && screened.ok ? outcome.line + screened.offset : outcome.line), late: true }),
          { asked },
        );
      },
      () => live && setStatus({ kind: "note", note: NOTES.unavailable, late: true }),
    );
    return () => {
      live = false;
      stop?.();
    };
  }, [drawable, near, source, theme, asked, screened.ok, screened.ok && screened.offset]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    // The person's own action, and it sends nothing anywhere.
    navigator.clipboard?.writeText(source).then(
      () => setCopied(true),
      () => undefined,
    );
  };

  const note = status.kind === "note" ? status.note : null;
  const drawn = status.kind === "drawn" ? status.drawn : null;
  const showImage = drawn !== null && view === "diagram";
  const label = note ? "Can’t draw this diagram" : (kind ?? "Diagram");
  const describedBy = screened.ok && screened.description ? `${id}-description` : undefined;
  const announce = copied ? "Copied" : status.kind === "drawing" ? "Drawing…" : status.kind === "note" && status.late ? `Can’t draw this diagram. ${status.note}` : "";

  return (
    <div ref={panel} role="group" aria-label={kind ?? "Diagram"} data-slot="diagram-panel" className="my-2 max-w-full min-w-0 rounded-[10px] border bg-surface">
      <div className="flex flex-wrap items-center gap-2 border-b py-1.5 pr-2 pl-3">
        <b className="min-w-[150px] flex-1 text-[13px] font-semibold">
          {label}
          {status.kind === "drawing" ? <span className="ml-2 font-normal text-muted-foreground">Drawing…</span> : null}
        </b>
        {status.kind === "ask" ? (
          <Button type="button" kind="plain" size="sm" className="min-h-11 text-[12.5px] sm:h-7 sm:min-h-7" onClick={() => setAsked(true)}>
            Draw diagram
          </Button>
        ) : null}
        {drawn ? <ButtonGroup label="Diagram or source" items={[{ value: "diagram", label: "Diagram" }, { value: "source", label: "Source" }]} value={view} onChange={setView} size="touch" /> : null}
        <Button type="button" kind="ghost" size="sm" className="min-h-11 text-[12.5px] sm:h-7 sm:min-h-7" onClick={copy}>
          {copied ? "Copied" : "Copy source"}
        </Button>
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      {note ? <p className="m-0 border-b px-3 py-2 text-[13px] text-muted-foreground">{note}</p> : null}
      {status.kind === "ask" ? <p className="m-0 border-b px-3 py-2 text-[13px] text-muted-foreground">{ASK_NOTE}</p> : null}
      {showImage && kind ? (
        <>
          <DiagramScroller>
            {/* Only ever an image: an SVG shown this way runs no script, follows no link and loads nothing (D3b). */}
            <img src={drawn.src} width={drawn.width} height={drawn.height} alt={altText(kind, screened.ok ? screened.title : null)} aria-describedby={describedBy} className="block h-auto max-w-none" />
          </DiagramScroller>
          {describedBy && screened.ok ? (
            <p id={describedBy} className="m-0 px-3 pb-2.5 text-[13px] text-muted-foreground">
              {screened.description}
            </p>
          ) : null}
        </>
      ) : (
        <pre className="m-0 max-h-[360px] overflow-auto rounded-t-none rounded-b-[9px]">
          <code className="language-mermaid">{source}</code>
        </pre>
      )}
    </div>
  );
}

/** One diagram that breaks the page's rendering shows as its code, and the rest stay (D4). */
export class DiagramBoundary extends Component<{ source: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <pre>
        <code className="language-mermaid">{this.props.source}</code>
      </pre>
    ) : (
      this.props.children
    );
  }
}
