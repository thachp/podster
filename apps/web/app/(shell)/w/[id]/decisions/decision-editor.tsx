"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { useEarlyInput } from "@/hooks/use-early-input";
import { CommandNotice, useCommands } from "../team/commands";
import { FIELD } from "../team/field";
import { explainRefusal } from "../team/model";
import { TEXTAREA } from "../overview/brief-editor";
import { CATEGORIES, CATEGORY_HINTS, CATEGORY_LABELS, DECISION_REFUSALS, decisionHref, linesOf, templateOf, type BodyField, type Category, type Decision } from "./model";

const LABEL = "text-sm font-medium";
const HINT = "text-xs text-faint";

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

/**
 * Proposing a decision, or editing a proposed one: its title, its category when it's new (fixed after), the fields of its
 * template in the existing Markdown field (ruling 1), deciders and references one a line, and the tasks it relates to. Never
 * optimistic: the page changes only once the server answers. The server decides whether the caller may.
 */
export function DecisionEditor({ roomId, record, category: initial = "architecture", tasks, onDone }: { roomId: string; record: Decision | null; category?: Category; tasks: TaskChoice[]; onDone?: () => void }) {
  const router = useRouter();
  const commands = useCommands(null);
  // What someone types or picks before the page hydrates is handed to React, not lost.
  const early = useEarlyInput();
  const [draft, setDraft] = useState<Draft>(() => draftOf(record, initial));
  const [pending, setPending] = useState(false);
  const ids = useId();
  const creating = record === null;
  const busy = pending || commands.retrying;
  const titleOk = draft.title.trim() !== "" && [...draft.title.trim()].length <= 120;
  // Linked tasks the page couldn't list, such as ones beyond its pages, are kept as they are.
  const choices: TaskChoice[] = [...tasks, ...(record?.tasks ?? []).filter((task) => !tasks.some((t) => t.id === task.id))];

  const set = (change: Partial<Draft>) => {
    commands.clear();
    setDraft((current) => ({ ...current, ...change }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !titleOk) return;
    setPending(true);
    const path = record === null ? `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions` : `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(record.id)}/update`;
    const body = record === null ? bodyOf(draft, true) : { version: record.version, ...bodyOf(draft, false) };
    await commands.send<Decision>(path, body, creating ? (made) => `Proposed ${made.key}.` : "Saved. It's still proposed.", {
      focus: true,
      explain,
      conflict: "Someone changed this decision while you were editing. Your changes aren't saved.",
      refresh: !creating,
      onOk: (made) => (creating ? router.push(decisionHref(roomId, made.id)) : onDone?.()),
    });
    setPending(false);
  };

  return (
    <form ref={early} aria-label={creating ? "Propose a decision" : "Edit decision"} onSubmit={save} className="flex flex-col gap-5">
      <CommandNotice commands={commands} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-title`} className={LABEL}>
          Title
        </label>
        <input id={`${ids}-title`} className={FIELD} value={draft.title} maxLength={120} readOnly={busy} required onChange={(event) => set({ title: event.target.value })} />
        <p className={HINT}>One line, up to 120 characters.</p>
      </div>
      {creating ? (
        <fieldset className="flex flex-col gap-2">
          <legend className={`${LABEL} mb-1.5`}>Category</legend>
          {CATEGORIES.map((category) => (
            <label key={category} className="flex items-start gap-2.5">
              <input type="radio" name={`${ids}-category`} className="mt-1" value={category} checked={draft.category === category} disabled={busy} onChange={() => set({ category })} />
              <span>
                <span className="font-medium">{CATEGORY_LABELS[category]}</span>
                <span className="block text-sm text-muted-foreground">{CATEGORY_HINTS[category]}</span>
              </span>
            </label>
          ))}
          <p className={HINT}>The category can&apos;t change later, since it gives the decision its number.</p>
        </fieldset>
      ) : null}
      {templateOf(draft.category).map(({ field, label, hint }) => (
        <div key={field} className="flex flex-col gap-1.5">
          <span id={`${ids}-${field}-label`} className={LABEL}>
            {label}
          </span>
          <MarkdownField id={`${ids}-${field}`} labelledBy={`${ids}-${field}-label`} describedBy={`${ids}-${field}-hint`} rows={4} readOnly={busy} value={draft.bodies[field] ?? ""} onChange={(markdown) => set({ bodies: { ...draft.bodies, [field]: markdown } })} />
          <p id={`${ids}-${field}-hint`} className={HINT}>
            {hint}
          </p>
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-deciders`} className={LABEL}>
          Deciders
        </label>
        <textarea id={`${ids}-deciders`} className={TEXTAREA} rows={3} value={draft.deciders} readOnly={busy} onChange={(event) => set({ deciders: event.target.value })} />
        <p className={HINT}>The people, agents or roles involved, one a line. This is a record of who took part: it gives no one permission to accept.</p>
      </div>
      {choices.length > 0 ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className={`${LABEL} mb-1.5`}>Related tasks</legend>
          <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
            {choices.map((task) => (
              <label key={task.id} className="flex items-center gap-2.5 text-sm">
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
        <textarea id={`${ids}-references`} className={TEXTAREA} rows={3} value={draft.references} readOnly={busy} placeholder="https://github.com/…/pull/12" onChange={(event) => set({ references: event.target.value })} />
        <p className={HINT}>Pull requests, repository ADRs or documents, one https:// link a line, up to 10. Podster doesn&apos;t import or change them.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        {onDone ? (
          <Button type="button" kind="ghost" disabled={busy} onClick={onDone}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || !titleOk}>
          {pending ? "Saving…" : creating ? "Propose" : "Save"}
        </Button>
      </div>
    </form>
  );
}
