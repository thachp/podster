"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { MarkdownField, type FieldHandle } from "@/components/markdown-editor/markdown-field";
import { useEarlyInput } from "@/hooks/use-early-input";
import { CommandNotice, useCommands } from "../team/commands";
import { FIELD } from "../team/field";
import { explainRefusal } from "../team/model";
import { TEXTAREA } from "../overview/brief-editor";
import { CATEGORIES, CATEGORY_HINTS, CATEGORY_LABELS, DECISION_REFUSALS, NEEDED_TO_ACCEPT, decisionHref, labelOf, linesOf, templateOf, type BodyField, type Category, type Decision } from "./model";

const LABEL = "text-sm font-medium";
const HINT = "text-xs text-faint";
const ERROR = "text-xs font-medium text-foreground";

export type TaskChoice = { id: string; title: string };

type Draft = { title: string; category: Category; bodies: Partial<Record<BodyField, string>>; deciders: string; references: string; taskIds: string[] };

const draftOf = (record: Decision | null, category: Category): Draft => ({
  title: record?.title ?? "",
  category: record?.category ?? category,
  bodies: record ? { context: record.context, drivers: record.drivers, options: record.options, outcome: record.outcome, rationale: record.rationale, consequences: record.consequences } : {},
  deciders: record?.deciders.join("\n") ?? "",
  references: record?.references.join("\n") ?? "",
  taskIds: record?.tasks.map((task) => task.id) ?? [],
});

/** What saving sends: only the template's fields, each list from its box, one entry a line. */
export function bodyOf(draft: Draft, creating: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { title: draft.title.trim(), deciders: linesOf(draft.deciders), references: linesOf(draft.references), task_ids: draft.taskIds };
  if (creating) body.category = draft.category;
  for (const { field } of templateOf(draft.category)) body[field] = (draft.bodies[field] ?? "").trim();
  return body;
}

const explain = (code: string, status: number) => DECISION_REFUSALS[code] ?? explainRefusal(code, status);

/** What a new proposal needs before it's sent: a title and its context (issue 832). An existing record is never held to this. */
export function problemsOf(draft: Pick<Draft, "title" | "bodies">, creating: boolean): { title?: string; context?: string } {
  const title = draft.title.trim();
  const problems: { title?: string; context?: string } = {};
  if (title === "") problems.title = "Write a title.";
  else if ([...title].length > 120) problems.title = "Keep the title to 120 characters.";
  if (creating && (draft.bodies.context ?? "").trim() === "") problems.context = "Write the context: what's the situation, and what must be decided?";
  return problems;
}

/** The fields always shown, above More details: the context, then the outcome (issue 978). Every template has both. */
const UPFRONT: BodyField[] = ["context", "outcome"];

/** Whether any field the More details section holds has something in it, so an edit opens it rather than hiding what's there. */
const hasDetails = (draft: Draft) => templateOf(draft.category).some(({ field }) => !UPFRONT.includes(field) && (draft.bodies[field] ?? "").trim() !== "") || draft.deciders.trim() !== "" || draft.references.trim() !== "" || draft.taskIds.length > 0;

/**
 * Proposing a decision, or editing a proposed one (issue 832). The common path is short: its title, its category when it's new
 * (fixed after), its context and its outcome, which a proposal may leave blank (issue 978). Everything else the template holds, with deciders, related tasks and references, is in a
 * More details section that keeps its values when it's closed. Each Markdown field uses the existing editor (ruling 1).
 *
 * `accepting` lists the fields accepting still needs: the record view opens the editor this way when someone who may decide
 * presses Accept on an incomplete record, so those fields show as missing and the first one takes focus. Never optimistic: the
 * page changes only once the server answers, and the server decides whether the caller may.
 */
export function DecisionEditor({ roomId, record, category: initial = "architecture", tasks, onDone, accepting = [] }: { roomId: string; record: Decision | null; category?: Category; tasks: TaskChoice[]; onDone?: (saved?: Decision) => void; accepting?: BodyField[] }) {
  const router = useRouter();
  const commands = useCommands(null);
  // What someone types or picks before the page hydrates is handed to React, not lost.
  const early = useEarlyInput();
  const [draft, setDraft] = useState<Draft>(() => draftOf(record, initial));
  const [pending, setPending] = useState(false);
  const [checked, setChecked] = useState(false);
  const [open, setOpen] = useState(() => accepting.some((field) => !UPFRONT.includes(field)) || hasDetails(draftOf(record, initial)));
  const ids = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const fieldRefs = useRef<Partial<Record<BodyField, FieldHandle | null>>>({});
  const creating = record === null;
  const busy = pending || commands.retrying;
  const problems = problemsOf(draft, creating);
  const shown = checked ? problems : {};
  const stillNeeded = accepting.filter((field) => (draft.bodies[field] ?? "").trim() === "");
  // Linked tasks the page couldn't list, such as ones beyond its pages, are kept as they are.
  const choices: TaskChoice[] = [...tasks, ...(record?.tasks ?? []).filter((task) => !tasks.some((t) => t.id === task.id))];
  const template = templateOf(draft.category);
  const details = template.filter(({ field }) => !UPFRONT.includes(field));

  // Opened to accept: the first field accepting needs takes focus, once its section is open.
  useEffect(() => {
    const first = NEEDED_TO_ACCEPT.find((field) => accepting.includes(field));
    if (first) fieldRefs.current[first]?.focus();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (change: Partial<Draft>) => {
    commands.clear();
    setDraft((current) => ({ ...current, ...change }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (problems.title || problems.context) {
      setChecked(true);
      if (problems.title) titleRef.current?.focus();
      else fieldRefs.current.context?.focus();
      return;
    }
    setPending(true);
    const path = record === null ? `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions` : `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(record.id)}/update`;
    const body = record === null ? bodyOf(draft, true) : { version: record.version, ...bodyOf(draft, false) };
    await commands.send<Decision>(path, body, creating ? (made) => `Proposed ${made.key}.` : "Saved. It's still proposed.", {
      focus: true,
      explain,
      conflict: "Someone changed this decision while you were editing. Your changes aren't saved.",
      refresh: !creating,
      onOk: (made) => (creating ? router.push(decisionHref(roomId, made.id)) : onDone?.(made)),
    });
    setPending(false);
  };

  const markdown = (field: BodyField, label: string, hint: string, error?: string) => {
    const missing = stillNeeded.includes(field);
    const errorText = error ?? (missing ? "Accepting needs this." : undefined);
    return (
      <div key={field} className="flex flex-col gap-1.5">
        <MarkdownField
          preview
          id={`${ids}-${field}`}
          header={
            <span id={`${ids}-${field}-label`} className={LABEL}>
              {label}
            </span>
          }
          labelledBy={`${ids}-${field}-label`}
          describedBy={[`${ids}-${field}-hint`, errorText ? `${ids}-${field}-error` : null].filter(Boolean).join(" ")}
          rows={4}
          readOnly={busy}
          invalid={errorText !== undefined}
          required={field === "context" && creating}
          handle={(handle) => {
            fieldRefs.current[field] = handle;
          }}
          value={draft.bodies[field] ?? ""}
          onChange={(value) => set({ bodies: { ...draft.bodies, [field]: value } })}
        />
        {errorText ? (
          <p id={`${ids}-${field}-error`} className={ERROR}>
            {errorText}
          </p>
        ) : null}
        <p id={`${ids}-${field}-hint`} className={HINT}>
          {hint}
        </p>
      </div>
    );
  };

  const context = template.find(({ field }) => field === "context")!;
  const outcome = template.find(({ field }) => field === "outcome")!;
  return (
    <form ref={early} aria-label={creating ? "Propose a decision" : "Edit decision"} onSubmit={save} noValidate className="flex min-w-0 flex-col gap-5">
      <CommandNotice commands={commands} />
      {stillNeeded.length > 0 ? (
        <p className="rounded-lg bg-sunk p-3 text-sm">
          To accept it, write {stillNeeded.map((field) => labelOf(draft.category, field)).join(", ")}. Save, then accept it.
        </p>
      ) : null}
      <div className={creating ? "grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "flex flex-col"}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${ids}-title`} className={LABEL}>
            Title
          </label>
          <input
            ref={titleRef}
            id={`${ids}-title`}
            className={FIELD}
            value={draft.title}
            maxLength={120}
            readOnly={busy}
            required
            aria-invalid={shown.title ? true : undefined}
            aria-describedby={[shown.title ? `${ids}-title-error` : null, `${ids}-title-hint`].filter(Boolean).join(" ")}
            onChange={(event) => set({ title: event.target.value })}
          />
          {shown.title ? (
            <p id={`${ids}-title-error`} className={ERROR}>
              {shown.title}
            </p>
          ) : null}
          <p id={`${ids}-title-hint`} className={HINT}>
            One line, up to 120 characters.
          </p>
        </div>
        {creating ? (
          <fieldset className="flex min-w-0 flex-col gap-1.5" aria-describedby={`${ids}-category-hint`}>
            <legend className={`${LABEL} mb-1.5`}>Category</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {CATEGORIES.map((category) => (
                <label key={category} className="flex min-h-9 items-center gap-2 text-sm">
                  <input type="radio" name={`${ids}-category`} value={category} checked={draft.category === category} disabled={busy} onChange={() => set({ category })} />
                  {CATEGORY_LABELS[category]}
                </label>
              ))}
            </div>
            <p id={`${ids}-category-hint`} className={HINT}>
              {CATEGORY_HINTS[draft.category]} It can&apos;t change later, since it gives the decision its number.
            </p>
          </fieldset>
        ) : null}
      </div>
      {markdown("context", context.label, context.hint, shown.context)}
      {markdown("outcome", outcome.label, outcome.hint)}
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="rounded-[14px] border border-border">
        <summary className="cursor-pointer rounded-[14px] px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">More details</summary>
        <div className="flex flex-col gap-5 border-t border-border px-4 py-4">
          {details.map(({ field, label, hint }) => markdown(field, label, hint))}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-deciders`} className={LABEL}>
              Deciders
            </label>
            <textarea id={`${ids}-deciders`} className={TEXTAREA} rows={3} value={draft.deciders} readOnly={busy} aria-describedby={`${ids}-deciders-hint`} onChange={(event) => set({ deciders: event.target.value })} />
            <p id={`${ids}-deciders-hint`} className={HINT}>
              The people, agents or roles involved, one a line. This is a record of who took part: it gives no one permission to accept.
            </p>
          </div>
          {choices.length > 0 ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className={`${LABEL} mb-1.5`}>Related tasks</legend>
              <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
                {choices.map((task) => (
                  <label key={task.id} className="flex min-w-0 items-center gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.taskIds.includes(task.id)}
                      disabled={busy || (!draft.taskIds.includes(task.id) && draft.taskIds.length >= 20)}
                      onChange={(event) => set({ taskIds: event.target.checked ? [...draft.taskIds, task.id] : draft.taskIds.filter((id) => id !== task.id) })}
                    />
                    <span className="min-w-0 truncate">{task.title}</span>
                  </label>
                ))}
              </div>
              <p className={HINT}>Up to 20 of this workroom&apos;s tasks.</p>
            </fieldset>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-references`} className={LABEL}>
              References
            </label>
            <textarea id={`${ids}-references`} className={TEXTAREA} rows={3} value={draft.references} readOnly={busy} placeholder="https://github.com/…/pull/12" aria-describedby={`${ids}-references-hint`} onChange={(event) => set({ references: event.target.value })} />
            <p id={`${ids}-references-hint`} className={HINT}>
              Pull requests, repository ADRs or documents, one https:// link a line, up to 10. Podster doesn&apos;t import or change them.
            </p>
          </div>
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        {onDone ? (
          <Button type="button" kind="ghost" disabled={busy} onClick={() => onDone()}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" disabled={busy}>
          {pending ? "Saving…" : creating ? "Propose" : "Save"}
        </Button>
      </div>
    </form>
  );
}
