"use client";

import { useEffect, useRef, useState } from "react";
import { SheetFailureSlot, type SheetApi } from "@/components/sheet/target-sheet";
import { Notice } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { clientCommand } from "@/lib/gateway/client";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { ConfirmDiscard, taskPath, useIntentKey } from "./task-actions";
import { asConflict, changeProblem, draftOf, LIMITS, reoffers, taskPatch, textNameOf, tooLong, type Names, type Task } from "./task-model";
import type { LoadedTask } from "./task-sheet";

/** The fields a person can edit in place (issue 735). The rest are the Edit task form's. */
export type InlineField = "title" | "instructions";

const COPY: Record<InlineField, { label: string; empty: string; tooLong: string; saved: string }> = {
  title: { label: "Title", empty: "A title can't be empty.", tooLong: "That's too long. A title can be 500 bytes.", saved: "Saved the title." },
  instructions: { label: "Instructions", empty: "Instructions can't be empty.", tooLong: "That's too long. Instructions can be 64 KB.", saved: "Saved the instructions." },
};

/** Where an inline save's refusal shows: under its own field, not only at the Sheet's top. */
export const inlineFailureSlot = (field: InlineField) => `inline-${field}`;

/**
 * One field of the task edited where it's shown, with Save and Cancel. It sends the existing update command with only that
 * field, against the version the person read, so the server decides as it does for the Edit task form. A refusal or a lost
 * answer shows under the field and keeps what was typed. Enter (the title) or ⌘↵ / Ctrl+↵ (the instructions) saves, and
 * Esc cancels, asking first when there's something to lose.
 *
 * The caller offers it only to someone `viewerActions` lets edit, and passes the Sheet API that holds what they read while
 * this is dirty, so a reload under it doesn't move the version it answers to.
 */
export function InlineTaskEdit({ api, field, me, names, onDone, onNotice }: { api: SheetApi<LoadedTask>; field: InlineField; me: string; names: Names; onDone: () => void; onNotice: (notice: string | null) => void }) {
  const { data, run, saving, setDirty } = api;
  const { task } = data;
  const copy = COPY[field];
  const [value, setValue] = useState(() => draftOf(task)[field]);
  const [discarding, setDiscarding] = useState(false);
  const patch = taskPatch(task, { ...draftOf(task), [field]: value });
  const changed = Object.keys(patch).length > 0;
  const empty = value.trim() === "";
  const long = tooLong(value, field === "title" ? LIMITS.title : LIMITS.instructions);
  const key = useIntentKey(`update:${task.version}:${JSON.stringify(patch)}`);
  const backToOffered = reoffers(task, patch);
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const at = inlineFailureSlot(field);
  const id = `inline-${field}`;

  useEffect(() => {
    // The title's text is selected, to type over. The instructions' field focuses itself, at the end.
    fieldRef.current?.focus();
    fieldRef.current?.select();
  }, []);
  useEffect(() => {
    setDirty(changed);
    // Only when that answer changes. `setDirty` is new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => setDirty(false), []);

  const finish = () => {
    setDirty(false);
    onDone();
  };
  const cancel = () => (changed ? setDiscarding(true) : finish());
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  // Esc cancels the edit, not the Sheet around it: Radix listens on the document, so this listens on the window, which a key
  // reaches first, and only for a key from inside this form. A confirmation above it keeps its own Esc.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Element) || !formRef.current?.contains(event.target)) return;
      // A form inside this one, such as the editor's link address, has its own Esc.
      if (event.target.closest("[data-own-escape]")) return;
      event.stopPropagation();
      event.preventDefault();
      if (!savingRef.current) cancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!changed || empty || long || saving) return;
    onNotice(null);
    const result = await run(async (binding) => asConflict(await clientCommand<Task>(taskPath(data, "update"), { version: binding.version, ...patch }, { idempotencyKey: key })), (code, status) => changeProblem("edit", code, status), at);
    if (!result?.ok) return;
    const assignee = task.assignee ? textNameOf(task.assignee, me, names) : "the assignee";
    // Says what the server did, not what this form expected.
    onNotice(task.status === "accepted" && result.data.status === "offered" ? `Saved. ${assignee} has to accept this task again before working on it.` : copy.saved);
    finish();
  };

  const problem = empty ? copy.empty : long ? copy.tooLong : null;
  const hint = field === "title" ? "Enter saves, and Esc cancels." : "⌘↵ or Ctrl+↵ saves, and Esc cancels.";
  return (
    // early-input: not needed, the task Sheet's and page's body renders only after the task loads on the client, so it's never on the page before hydration.
    <form
      ref={formRef}
      onSubmit={save}
      aria-label={`Edit ${copy.label.toLowerCase()}`}
      data-slot="inline-edit"
      className="space-y-2"
    >
      {field === "instructions" && backToOffered ? (
        <Notice tone="warning" className="text-sm">
          Saving this sends the task back to Awaiting acceptance. {task.assignee ? textNameOf(task.assignee, me, names) : "The assignee"} has to accept it again before working on it.
        </Notice>
      ) : null}
      {field === "title" ? (
        <Input ref={fieldRef} id={id} aria-label={copy.label} aria-describedby={`${id}-hint`} aria-invalid={problem ? true : undefined} required readOnly={saving} value={value} onChange={(event) => !saving && setValue(event.target.value)} className="h-auto py-1.5 text-lg font-semibold" />
      ) : (
        // Markdown, with formatting: what's saved is the Markdown, exactly as written.
        <MarkdownField id={id} preview label={copy.label} required describedBy={`${id}-hint`} invalid={problem !== null} rows={8} readOnly={saving} autoFocus value={value} onChange={(next) => !saving && setValue(next)} onSubmit={() => formRef.current?.requestSubmit()} />
      )}
      {problem ? <p className="text-sm text-foreground">{problem}</p> : null}
      <SheetFailureSlot api={api} at={at} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" className="min-h-11 sm:min-h-8" disabled={saving || !changed || problem !== null}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={saving} onClick={cancel}>
          Cancel
        </Button>
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </span>
      </div>
      <ConfirmDiscard open={discarding} what={`your edit to the ${copy.label.toLowerCase()}`} onKeep={() => setDiscarding(false)} onDiscard={finish} />
    </form>
  );
}
