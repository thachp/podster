"use client";

import { Component, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { AgentContent } from "@/components/agent-content/agent-content";
import { ButtonGroup } from "@/components/design-system/controls";
import { Button } from "@/components/ui/button";
import { loadRich, type Rich } from "./rich-loader";
import type { FieldHandle } from "./rich-editor";

export type { FieldHandle };

const FIELD = "aria-invalid:border-foreground aria-invalid:ring-foreground/20 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 md:text-sm dark:bg-input/30";

/** What the field says when it's showing plain Markdown and not by the person's choice. */
export const NOTES = {
  unavailable: "Formatting isn't available right now. You can still write Markdown here.",
  wouldChange: "This text uses Markdown the formatting view could change, or is too long for it, so it stays as plain Markdown. What you see is exactly what's saved.",
  largePaste: "That paste was too large for the formatting view, so it went in here, at the end, as plain Markdown.",
  unfaithful: "The formatting view can't show this exactly as it would read, so it's here as plain Markdown. What you see is exactly what's saved.",
} as const;

/** Diagrams in Preview wait for typing to pause, so each keystroke doesn't draw again (docs/spec/MERMAID.md D1). */
export const PREVIEW_PAUSE_MS = 600;

function usePaused(value: string, active: boolean) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!active) return setShown(value);
    const timer = setTimeout(() => setShown(value), PREVIEW_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value, active]);
  return active ? shown : value;
}

class Boundary extends Component<{ onFailed: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFailed();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export type MarkdownFieldProps = {
  id: string;
  value: string;
  onChange: (markdown: string) => void;
  readOnly?: boolean;
  /** One of these names the field: the ID of a visible label, or a label of its own. */
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  rows?: number;
  /** Focus it on mount, and load the editor at once rather than on first focus. */
  autoFocus?: boolean;
  /** ⌘↵ or Ctrl+↵, in either view. */
  onSubmit?: () => void;
  invalid?: boolean;
  required?: boolean;
  handle?: Ref<FieldHandle>;
  /**
   * Shown in a row above the field, with the Markdown toggle at its right, such as the field's label. Without it the toggle sits
   * below the field, as before.
   */
  header?: ReactNode;
  /**
   * The demo's Write | Preview (docs/spec/MERMAID.md D1): Preview shows the draft as saving would, diagrams included. Only where
   * the demo has it, on the brief, a task's fields and a decision's: a thread's box formats as you write (issue 735).
   */
  preview?: boolean;
};

/**
 * A Markdown field with formatting (issue 735): GitHub Markdown is the value, always, and the formatting editor is a view
 * of it that writes it back exactly (markdown.ts). It's a plain textarea until it's focused, and only then loads the
 * editor's chunk, so a page nobody writes on doesn't pay for it. The textarea is also where it falls back to: when the
 * editor can't load, when the text wouldn't come back exactly, and when the person picks Markdown to see and edit what's
 * saved. A note says which, when it wasn't their choice.
 */
export function MarkdownField({ id, value, onChange, readOnly = false, labelledBy, label, describedBy, rows = 3, autoFocus = false, onSubmit, invalid, required, handle, header, preview = false }: MarkdownFieldProps) {
  const [rich, setRich] = useState<Rich | null>(null);
  const [mode, setMode] = useState<"plain" | "rich">("plain");
  const [note, setNote] = useState<keyof typeof NOTES | null>(null);
  // How the editor takes focus when it appears: "free" only while nothing else has it (it replaced the focused box, or the
  // field asked for focus), and "always" when the person chose it with the Markdown toggle, which keeps focus as it's clicked.
  const [focusRich, setFocusRich] = useState<"none" | "free" | "always">("none");
  const loading = useRef(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<FieldHandle>(null);
  const latest = useRef(value);
  latest.current = value;
  const noteId = `${id}-note`;
  // The demo's Write | Preview: Preview shows the draft as saving would, diagrams included, through the same inert renderer.
  const [view, setView] = useState<"write" | "preview">("write");
  const previewed = usePaused(value, view === "preview");

  useImperativeHandle(handle, () => ({ focus: () => (mode === "rich" ? editor.current : textarea.current)?.focus() }), [mode]);

  const load = () => {
    if (loading.current) return;
    loading.current = true;
    loadRich().then(
      (loaded) => {
        setRich(loaded);
        // The person may have started typing. Move across only if every character comes back.
        if (!loaded.roundTrips(latest.current)) return setNote("wouldChange");
        setFocusRich(autoFocus || document.activeElement === textarea.current ? "free" : "none");
        setMode("rich");
      },
      () => {
        // Try again the next time it's focused.
        loading.current = false;
        setNote("unavailable");
      },
    );
  };

  useEffect(() => {
    if (!autoFocus) return;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(value.length, value.length);
    load();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = () => {
    if (mode === "rich") {
      setMode("plain");
      setNote(null);
      requestAnimationFrame(() => textarea.current?.focus());
      return;
    }
    if (!rich?.roundTrips(value)) return setNote("wouldChange");
    setNote(null);
    setFocusRich("always");
    setMode("rich");
  };

  const fellBack = () => {
    setMode("plain");
    setNote("unavailable");
  };

  const described = [describedBy, note ? noteId : null].filter(Boolean).join(" ") || undefined;
  // Shows exactly what's saved, and lets it be edited as such.
  const markdownToggle = (
    <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-8" aria-pressed={mode === "plain"} aria-controls={id} onClick={toggle}>
      Markdown
    </Button>
  );
  const writeOrPreview = !preview ? null : <ButtonGroup label="Write or preview" items={[{ value: "write", label: "Write" }, { value: "preview", label: "Preview" }]} value={view} onChange={setView} size="touch" />;
  return (
    <div className="space-y-1" data-slot="markdown-field" data-mode={mode} data-view={view}>
      {header !== undefined ? (
        <div className="flex min-h-8 flex-wrap items-end justify-between gap-x-2">
          {header}
          {rich && view === "write" ? markdownToggle : null}
        </div>
      ) : null}
      {writeOrPreview}
      {view === "preview" ? (
        <div id={`${id}-preview`} data-slot="markdown-preview" className="min-h-[120px] rounded-lg border border-dashed px-3 py-2.5">
          {previewed.trim() ? <AgentContent author={{ name: "You", kind: "person", viewer: true }} body={previewed} bare diagrams /> : <span className="text-sm text-faint">Nothing to preview.</span>}
        </div>
      ) : mode === "rich" && rich ? (
        <Boundary onFailed={fellBack}>
          <rich.RichEditor
            id={id}
            value={value}
            onChange={onChange}
            readOnly={readOnly}
            labelledBy={labelledBy}
            label={label}
            describedBy={described}
            required={required}
            autoFocus={focusRich}
            className={cn(rows > 4 ? "min-h-40" : "min-h-20", invalid && "border-foreground ring-foreground/20")}
            onSubmit={onSubmit}
            onFailed={fellBack}
            onUnfaithful={() => {
              setMode("plain");
              setNote("unfaithful");
              requestAnimationFrame(() => textarea.current?.focus());
            }}
            onLargePaste={(pasted) => {
              onChange(latest.current + pasted);
              setMode("plain");
              setNote("largePaste");
              requestAnimationFrame(() => textarea.current?.focus());
            }}
            handle={editor}
          />
        </Boundary>
      ) : (
        <textarea
          ref={textarea}
          id={id}
          rows={rows}
          readOnly={readOnly}
          aria-labelledby={labelledBy}
          aria-label={labelledBy ? undefined : label}
          aria-describedby={described}
          aria-invalid={invalid || undefined}
          required={required}
          className={FIELD}
          value={value}
          onFocus={load}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (onSubmit && event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSubmit();
            }
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {rich && header === undefined && view === "write" ? markdownToggle : null}
        {note ? (
          <p id={noteId} className="text-xs text-muted-foreground">
            {NOTES[note]}
          </p>
        ) : null}
      </div>
    </div>
  );
}
