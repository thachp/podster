"use client";

import { CheckIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "cn";
import { AgentContent, type AgentAuthor } from "@/components/agent-content/agent-content";
import { SheetFailureSlot, type SheetApi } from "@/components/sheet/target-sheet";
import { Button } from "@/components/ui/button";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { FIELD_CLASS } from "./task-bits";
import { taskPath, useIntentKey } from "./task-actions";
import { useLinkedRepository } from "./linked-repository";
import { asConflict, changeProblem, type Task } from "./task-model";
import type { LoadedTask } from "./task-sheet";
import {
  DELIVERABLE_MAX,
  DELIVERABLE_ROLES,
  DELIVERABLE_TYPES,
  deliverableChanged,
  deliverableLabel,
  deliverableProblem,
  deliverableRefusal,
  emptyDraft,
  mismatchHint,
  pickRole,
  roleSuggestion,
  sortTypes,
  toggleType,
  updateFields,
  type DeliverableDraft,
  type DeliverableRule,
  type DeliverableSettings,
} from "./deliverable-model";

/** A task's saved labels and words. A read from before deliverables has neither, and reads as Not specified. */
export const savedDeliverable = (task: Pick<Task, "deliverable_types" | "deliverable_text">) => ({ types: sortTypes(task.deliverable_types ?? []), text: task.deliverable_text ?? null });

/** How long the rule's read may take before the form stops waiting for it and lets the server decide. */
export const DELIVERABLE_RULE_WAIT_MS = 8000;

/**
 * The room's rule for deliverables on new tasks, from its switch's read: "loading" until it answers, then "required" or
 * "optional", or "unknown" when it can't be read or takes too long. Never "optional" before the read says so. The server
 * refuses a task without one anyway, with its rule, which the form then says.
 */
export function useDeliverableRule(workspace: string, active = true): DeliverableRule {
  const [rule, setRule] = useState<DeliverableRule>("loading");
  useEffect(() => {
    if (!active) return;
    setRule("loading");
    const controller = new AbortController();
    // A late answer still wins over giving up on it.
    const timer = setTimeout(() => setRule((now) => (now === "loading" ? "unknown" : now)), DELIVERABLE_RULE_WAIT_MS);
    const settle = (next: DeliverableRule) => {
      clearTimeout(timer);
      if (!controller.signal.aborted) setRule(next);
    };
    void clientQuery<DeliverableSettings>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/deliverables/settings`, { signal: controller.signal })
      .then((result) => settle(!result.ok ? "unknown" : result.data.enabled === true ? "required" : "optional"))
      .catch(() => settle("unknown"));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [workspace, active]);
  return rule;
}

/** The compact labels, in the list's order. */
export function DeliverableTags({ types, start = false }: { types: readonly string[]; start?: boolean }) {
  return (
    <span className={cn("inline-flex flex-wrap gap-1.5", start ? "justify-start" : "justify-end min-[560px]:justify-start")}>
      {sortTypes(types).map((code) => (
        <span key={code} className="rounded-md border border-border px-[7px] py-px text-xs whitespace-nowrap text-foreground">
          {deliverableLabel(code)}
        </span>
      ))}
    </span>
  );
}

/** The mismatch hint's box, the demo's `.dlv-hint`. It only says so. */
export function DeliverableHint({ text, id }: { text: string; id?: string }) {
  return (
    <div id={id} role="note" className="rounded-lg border border-border bg-sunk px-3 py-2.5 text-[12.5px] leading-[1.45] text-muted-foreground">
      {text}
    </div>
  );
}

/**
 * Start from a role, the type chips and the words (the demo's `dlvFields`), shared by New task and an edit in place. Nothing
 * here saves: the caller sends what the person ends with. A role fills the labels and words only while they're untouched.
 */
export function DeliverableFields({ id, draft, onChange, readOnly = false, saveWord, problem }: { id: string; draft: DeliverableDraft; onChange: (draft: DeliverableDraft) => void; readOnly?: boolean; saveWord: string; problem?: string | null }) {
  const full = draft.types.length >= DELIVERABLE_MAX;
  const role = roleSuggestion(draft.role);
  const problemId = `${id}-problem`;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${id}-role`} className="text-[12.5px] text-muted-foreground">
        Start from a role
      </label>
      <select id={`${id}-role`} className={FIELD_CLASS} value={draft.role} disabled={readOnly} onChange={(event) => onChange(pickRole(draft, event.target.value))}>
        <option value="">No role</option>
        {DELIVERABLE_ROLES.map((known) => (
          <option key={known.id} value={known.id}>
            {known.label}
          </option>
        ))}
      </select>
      {draft.touched && draft.role ? (
        <p className="text-[12.5px] text-muted-foreground">
          You&apos;ve changed it, so picking a role doesn&apos;t replace what&apos;s here.{" "}
          <button type="button" className="underline underline-offset-2" disabled={readOnly} onClick={() => onChange(emptyDraft())}>
            Clear it
          </button>{" "}
          to start from a role again.
        </p>
      ) : role ? (
        <p className="text-[12.5px] text-muted-foreground">
          Suggested for {role.label}. Change anything; nothing is saved until you {saveWord}.
        </p>
      ) : null}
      <div role="group" aria-label="What to hand in" className="flex flex-wrap gap-1.5">
        {DELIVERABLE_TYPES.map((type) => {
          const on = draft.types.includes(type.code);
          return (
            <button
              key={type.code}
              type="button"
              aria-pressed={on}
              title={type.meaning}
              disabled={readOnly || (!on && full)}
              onClick={() => onChange(toggleType(draft, type.code))}
              className={cn(
                "inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-45 sm:min-h-8",
                on ? "border-foreground font-medium" : "border-border",
              )}
            >
              {on ? <CheckIcon aria-hidden className="size-3.5" /> : <PlusIcon aria-hidden className="size-3.5" />}
              {type.label}
            </button>
          );
        })}
      </div>
      {full ? <p className="text-[12.5px] text-muted-foreground">Up to {DELIVERABLE_MAX} types.</p> : null}
      <textarea
        id={`${id}-text`}
        rows={2}
        className={FIELD_CLASS}
        aria-label="What to hand in, and where"
        aria-describedby={problem ? problemId : undefined}
        aria-invalid={problem ? true : undefined}
        placeholder={draft.types.includes("other") ? "Say what to hand in, and where. Needed with Other." : "What to hand in, and where · optional"}
        readOnly={readOnly}
        value={draft.text}
        onChange={(event) => !readOnly && onChange({ ...draft, text: event.target.value, touched: true })}
      />
      {problem ? (
        <p id={problemId} role="alert" className="text-sm text-foreground">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** The saved deliverable, read-only: labels, then the words through the inert path, or Not specified. */
export function DeliverableView({ task, author, external }: { task: Pick<Task, "deliverable_types" | "deliverable_text">; author: AgentAuthor | null; external: boolean }) {
  const saved = savedDeliverable(task);
  if (!saved.types.length) return <p className="text-sm text-muted-foreground">Not specified</p>;
  return (
    <div className="flex flex-col gap-2">
      <DeliverableTags types={saved.types} start />
      {/* Task content: links show their address as text and are never followed, whoever wrote it. */}
      {saved.text ? <AgentContent author={author} external={external} body={saved.text} /> : null}
    </div>
  );
}

const FAILURE_SLOT = "deliverable";

/** A refusal's rule, carried as its code so the explanation can word it. */
function withRule<T>(result: Awaited<ReturnType<typeof clientCommand<T>>>) {
  if (!result.ok && result.code === "invalid_argument" && deliverableRefusal(result.details)) return { ...result, code: `deliverable:${String(result.details?.rule)}:${String(result.details?.field ?? "")}` };
  return result;
}

const explain = (code: string, status: number) => {
  if (code.startsWith("deliverable:")) {
    const [, rule, field] = code.split(":");
    return `That didn't save, and nothing changed. ${deliverableRefusal({ rule, field }) ?? ""}`.trim();
  }
  return changeProblem("edit", code, status);
};

/**
 * The task body's Deliverable section (the demo's `dlvSection`): between the instructions and the acceptance criteria. Edited in
 * place while the task is Planned (open), by whoever may edit it, and locked once work starts, as the demo has it; the server's
 * rule is the update's, and it decides again. Saving sends the whole list and the words at the version read, under one key per
 * intent, so a retry can't apply it twice.
 */
export function DeliverableSection({ api, may, archived = false, author, external, onNotice }: { api: SheetApi<LoadedTask> | null; may: boolean; archived?: boolean; author: AgentAuthor | null; external: boolean; onNotice?: (notice: string | null) => void }) {
  const task = (api?.data.task ?? null) as Task | null;
  const [draft, setDraft] = useState<DeliverableDraft | null>(null);
  const editing = api && may && draft !== null ? draft : null;
  const rule = useDeliverableRule(api?.data.workspace ?? "", editing !== null);
  if (!api || !task) return null;
  const saved = savedDeliverable(task);
  const had = saved.types.length > 0;
  // The demo's lock: anything past Planned, or an archived room; said at every stage but Done.
  const locked = task.status !== "open" || archived;
  const showLock = locked && task.status !== "completed";

  return (
    <section id="task-deliverable" className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">Deliverable</h3>
        {showLock && !editing ? <span className="text-xs text-muted-foreground">Locked once work starts · write a message to change it</span> : null}
        {may && !locked && !editing && had ? (
          <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" disabled={api.saving} onClick={() => setDraft({ role: "", types: [...saved.types], text: saved.text ?? "", touched: true })}>
            Edit
          </Button>
        ) : null}
      </div>
      {editing ? (
        <DeliverableEditor api={api} draft={editing} setDraft={setDraft} rule={rule} had={had} saved={saved} onNotice={onNotice} onDone={() => setDraft(null)} />
      ) : had ? (
        <DeliverableView task={task} author={author} external={external} />
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-sm text-muted-foreground">Not specified</span>
          {may && !locked ? (
            <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={api.saving} onClick={() => setDraft(emptyDraft())}>
              Add a deliverable
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

function DeliverableEditor({ api, draft, setDraft, rule, had, saved, onNotice, onDone }: { api: SheetApi<LoadedTask>; draft: DeliverableDraft; setDraft: (draft: DeliverableDraft) => void; rule: DeliverableRule; had: boolean; saved: { types: string[]; text: string | null }; onNotice?: (notice: string | null) => void; onDone: () => void }) {
  const { data, run, saving, setDirty } = api;
  const fields = updateFields(draft);
  const changed = deliverableChanged(saved, draft);
  const [problem, setProblem] = useState<string | null>(null);
  const key = useIntentKey(`deliverable:${data.task.version}:${JSON.stringify(fields)}`);
  // Taking every type away from a task that has them waits for the room's rule: a required room would refuse it.
  const waiting = rule === "loading" && had && !draft.types.length;

  useEffect(() => {
    setDirty(changed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => setDirty(false), []);

  const finish = () => {
    setDirty(false);
    onDone();
  };

  const save = async () => {
    if (saving || waiting) return;
    const refused = deliverableProblem(draft, rule === "required", had);
    if (refused) {
      setProblem(refused);
      return;
    }
    if (!changed) return finish();
    onNotice?.(null);
    const result = await run(async (binding) => withRule(asConflict(await clientCommand<Task>(taskPath(data, "update"), { version: binding.version, ...fields }, { idempotencyKey: key }))), explain, FAILURE_SLOT);
    if (!result?.ok) return;
    onNotice?.(fields.deliverable_types.length ? "Saved the deliverable." : "Removed the deliverable. This task reads Not specified.");
    finish();
  };

  return (
    <div className="space-y-2 rounded-lg border border-border p-3" data-slot="deliverable-edit">
      <DeliverableFields
        id="deliverable-edit"
        draft={draft}
        readOnly={saving}
        saveWord="save"
        problem={problem}
        onChange={(next) => {
          setProblem(null);
          setDraft(next);
        }}
      />
      <SheetFailureSlot api={api} at={FAILURE_SLOT} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">It grants nothing. Whoever does it is told when it changes.</span>
        <span className="flex-1" />
        <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={saving} onClick={finish}>
          Cancel
        </Button>
        <Button type="button" size="sm" className="min-h-11 sm:min-h-8" disabled={saving || waiting} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

/**
 * The side panel's rows (the demo's task page): the mismatch hint beside Work while the task is Planned or Being built, in a
 * room with a linked repository, then Deliverable with its compact labels, or Not specified.
 */
export function DeliverableRows({ workspace, task }: { workspace: string; task: Pick<Task, "status" | "no_code" | "deliverable_types" | "deliverable_text"> }) {
  const saved = savedDeliverable(task);
  const live = task.status === "open" || task.status === "offered" || task.status === "accepted";
  // The repository is read only for a task whose labels could disagree with how it's handed in.
  const hint = live ? mismatchHint(saved.types, task.no_code === true, "task") : null;
  return (
    <>
      {hint ? <LinkedHint workspace={workspace} text={hint} /> : null}
      <dt className="text-muted-foreground">Deliverable</dt>
      <dd>{saved.types.length ? <DeliverableTags types={saved.types} start /> : <span className="text-muted-foreground">Not specified</span>}</dd>
    </>
  );
}

/** The hint, once the room's repository reads linked and ready: only there does a code task's hand-in need a commit. */
function LinkedHint({ workspace, text }: { workspace: string; text: string }) {
  const linked = useLinkedRepository(workspace);
  return linked ? (
    <dd className="col-span-2">
      <DeliverableHint text={text} />
    </dd>
  ) : null;
}

/** Review's "Asked to hand in" (the demo's `dlvReview`): the deliverable beside the submission, which the reviewer judges. */
/** `handedIn` says what the submission holds, in Podster's words, such as "pull request #4 at commit a1b2c3d" or "a note, no commit". */
export function AskedToHandIn({ task, author, external, handedIn }: { task: Pick<Task, "deliverable_types" | "deliverable_text">; author: AgentAuthor | null; external: boolean; handedIn: string }) {
  const saved = savedDeliverable(task);
  return (
    <section aria-label="Deliverable" className="space-y-1">
      <h3 className="text-sm font-medium">Asked to hand in</h3>
      {saved.types.length ? (
        <div className="flex flex-col gap-2">
          <DeliverableTags types={saved.types} start />
          {saved.text ? <AgentContent author={author} external={external} body={saved.text} maxLength={4000} /> : null}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Not specified. Judge it against Done when.</p>
      )}
      <p className="text-xs text-muted-foreground">Handed in: {handedIn}. Podster doesn&apos;t check it against the deliverable; you do.</p>
    </section>
  );
}
