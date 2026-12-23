"use client";

import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { SheetLink } from "@/components/sheet/target-sheet";
import { Button } from "@/components/design-system/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { clientCommand } from "@/lib/gateway/client";
import { FIELD_CLASS } from "./task-bits";
import { createProblem, LIMITS, textNameOf, tooLong, UNKNOWN_CREATE, reviewerChoices, type Names, type Room, type Task, type TaskSummary } from "./task-model";
import { CriteriaField, criterionRow } from "./criteria-field";
import { criteriaMarkdown } from "./criteria-rows";
import { Notice } from "@/components/design-system/layout";
import { optionLabel, type CyclesOn } from "./cycles-model";
import { useLinkedRepository } from "./linked-repository";
import { DeliverableFields, DeliverableHint, useDeliverableRule } from "./deliverable-field";
import { createFields, deliverableNote, deliverableProblem, deliverableRefusal, draftFromRole, emptyDraft, mismatchHint, roleSuggestion, type DeliverableDraft } from "./deliverable-model";
import { clientQuery } from "@/lib/gateway/client";
import { specialistsPath } from "../team/specialists-panel";
import { asSpecialists, usableSpecialists } from "../team/specialists-model";

const PRIMARY = "min-h-11 sm:min-h-9";

export type Created = { id: string; message: string };

/**
 * The demo's centred modal, opened from the page's main button. Cancel and Esc save nothing, and focus goes back to the
 * button. What the server did is said on the page, by `onCreated`, after the modal has closed.
 */
export function NewTask({ room, me, names, onTask, onCreated, cycles = null, defaultCycle = "" }: { room: Room; me: string; names: Names; onTask?: (task: TaskSummary) => void; onCreated?: (created: Created | null) => void; /** While the room's cycles are on and the viewer sees the whole room. */ cycles?: CyclesOn | null; /** The cycle being shown, which the Cycle field starts on. */ defaultCycle?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) onCreated?.(null);
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <Button className={PRIMARY}>New task</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          // The title field takes focus itself, once the form is there.
          onOpenAutoFocus={(event) => event.preventDefault()}
          // A stray click outside shouldn't throw away what was typed. Esc, Close and Cancel still do, and save nothing.
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-64px)] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[14px] border border-border bg-popover p-6 text-popover-foreground shadow-raised outline-none"
        >
          <div className="mb-4 flex items-center justify-between gap-4">
            <Dialog.Title className="text-[15px] font-semibold">New task</Dialog.Title>
            <Dialog.Close aria-label="Close" className="grid size-8 place-items-center rounded-md text-muted-foreground outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <XIcon className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <NewTaskForm
            room={room}
            me={me}
            names={names}
            cycles={cycles}
            defaultCycle={defaultCycle}
            onCancel={() => setOpen(false)}
            onTask={onTask}
            onCreated={(result) => {
              onCreated?.(result);
              setOpen(false);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What a created task's line says, under the page's heading. It's a status, so it's announced. */
export function CreatedNote({ created }: { created: Created | null }) {
  return (
    <p role="status" className="text-sm empty:hidden">
      {created ? (
        <>
          {created.message}{" "}
          <SheetLink param="task" target={created.id} className="text-foreground underline">
            Open task
          </SheetLink>
        </>
      ) : null}
    </p>
  );
}

function NewTaskForm({ room, me, names, cycles, defaultCycle, onCancel, onTask, onCreated }: { room: Room; me: string; names: Names; cycles: CyclesOn | null; defaultCycle: string; onCancel: () => void; onTask?: (task: TaskSummary) => void; onCreated: (result: Created) => void }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [criteria, setCriteria] = useState(() => [criterionRow()]);
  const [assignee, setAssignee] = useState("");
  const [reviewer, setReviewer] = useState(me);
  const [cycle, setCycle] = useState(() => (cycles?.cycles.some((known) => known.id === defaultCycle) ? defaultCycle : ""));
  const linked = useLinkedRepository(room.id);
  const [noCode, setNoCode] = useState(false);
  // Issue 977: the Deliverable step. Start from a role is preselected, as the demo does, from the chosen agent's specialist.
  const [deliverable, setDeliverable] = useState<DeliverableDraft>(emptyDraft);
  const touched = useRef(false);
  touched.current = deliverable.touched;
  const [deliverableRefused, setDeliverableRefused] = useState<string | null>(null);
  // Until the room's rule is read, the step says neither optional nor required, and a task with no type waits for it.
  const rule = useDeliverableRule(room.id);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => titleRef.current?.focus(), []);

  // The demo's `nt-who`: choosing an agent preselects Start from a role from the first specialist it offers and this room
  // allows that has a suggestion; nobody chosen leaves it empty. Only while the person hasn't changed the deliverable, and a
  // failed read is no suggestion. A suggestion only: nothing is saved until Create task.
  useEffect(() => {
    if (touched.current) return;
    if (!assignee) {
      setDeliverable(emptyDraft());
      return;
    }
    const controller = new AbortController();
    void clientQuery<unknown>(specialistsPath(room.id, assignee), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted || touched.current) return;
        const read = result.ok ? asSpecialists(result.data) : null;
        const role = read ? usableSpecialists(read).find((id) => roleSuggestion(id) !== null) : undefined;
        setDeliverable(role ? draftFromRole(role) : emptyDraft());
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [assignee, room.id]);

  // The same form sent twice is one intent, so a retry after a lost response can't make a second task.
  // Instructions are Markdown, exactly as written. Criteria rows go out as one Markdown list, in their order, empty rows left out.
  const criteriaText = criteriaMarkdown(criteria.map((row) => row.text));
  const body = JSON.stringify({ title: title.trim(), instructions: instructions.trim(), acceptance_criteria: criteriaText || undefined, assignee: assignee || undefined, reviewer, cycle_id: cycles && cycle ? cycle : undefined, no_code: linked && noCode ? true : undefined, ...createFields(deliverable) });
  const intent = useRef({ body, key: crypto.randomUUID() });
  if (intent.current.body !== body) intent.current = { body, key: crypto.randomUUID() };

  const members = room.members ?? [];
  const agents = members.filter((member) => member.kind === "agent" && member.principal_id !== reviewer);
  // Never the assignee: the server refuses a self sign-off, so it isn't offered.
  const reviewers = reviewerChoices(room, assignee);
  const instructionsTooLong = tooLong(instructions, LIMITS.instructions);
  const criteriaTooLong = tooLong(criteriaText, LIMITS.criteria);
  const ready = title.trim() !== "" && instructions.trim() !== "" && !instructionsTooLong && !criteriaTooLong && !(rule === "loading" && !deliverable.types.length);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    // What the server would refuse, said where it's fixed, before anything is sent.
    const refused = deliverableProblem(deliverable, rule === "required");
    if (refused) {
      setDeliverableRefused(refused);
      return;
    }
    setSaving(true);
    setFailure(null);
    try {
      const result = await clientCommand<Task>(`/api/v1/workspaces/${encodeURIComponent(room.id)}/tasks`, JSON.parse(body), { idempotencyKey: intent.current.key });
      if (!result.ok) {
        const rule = result.code === "invalid_argument" ? deliverableRefusal(result.details) : null;
        if (rule) setDeliverableRefused(rule);
        setFailure(rule ? `That didn't save, and nothing changed. ${rule}` : createProblem(result.status, result.code));
        return;
      }
      // Says what the server did, which is what the list behind this now shows too.
      const task = result.data;
      onTask?.(task);
      onCreated({
        id: task.id,
        message: task.assignee ? `Offered to ${textNameOf(task.assignee, me, names)}. It will see this at its next session or wake.` : `Created “${plainName(task.title)}”. It's open until you offer it to an agent.`,
      });
      router.refresh();
    } catch {
      setFailure(UNKNOWN_CREATE);
    } finally {
      setSaving(false);
    }
  };

  return (
    // early-input: not needed, it's in the New task dialog opened by a click, whose portal mounts only after hydration.
    <form ref={formRef} onSubmit={submit} aria-label="New task" className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="task-title">Title</Label>
        <Input ref={titleRef} id="task-title" required maxLength={500} value={title} onChange={(event) => setTitle(event.target.value)} />
      </div>
      <div className="space-y-1">
        <Label id="task-instructions-label" htmlFor="task-instructions">
          Instructions
        </Label>
        {/* Markdown, with formatting, as in the task's own Instructions: what's saved is the Markdown, exactly as written. */}
        <MarkdownField
          id="task-instructions"
          labelledBy="task-instructions-label"
          describedBy={instructionsTooLong ? "task-instructions-long" : undefined}
          required
          rows={5}
          readOnly={saving}
          invalid={instructionsTooLong}
          value={instructions}
          onChange={setInstructions}
          onSubmit={() => formRef.current?.requestSubmit()}
        />
        {instructionsTooLong ? (
          <p id="task-instructions-long" className="text-sm text-foreground">
            That's too long. Instructions can be at most 64 KB.
          </p>
        ) : null}
      </div>
      {/* Issue 977, the demo's Deliverable step: above the acceptance criteria, with role suggestions the person edits. */}
      <div role="group" aria-labelledby="task-deliverable-label" className="space-y-1">
        <p id="task-deliverable-label" className="text-sm font-medium">
          Deliverable <span className="font-normal text-muted-foreground">· {deliverableNote(rule)}</span>
        </p>
        <DeliverableFields
          id="task-deliverable"
          draft={deliverable}
          readOnly={saving}
          saveWord="create the task"
          problem={deliverableRefused}
          onChange={(next) => {
            setDeliverableRefused(null);
            setDeliverable(next);
          }}
        />
      </div>
      {linked ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={noCode} disabled={saving} aria-describedby="task-no-code-help" onChange={(event) => setNoCode(event.target.checked)} />
          <span>
            No code (notes or design only)
            <span id="task-no-code-help" className="block text-xs text-muted-foreground">
              It's submitted without a commit or pull request and is never merged or released. A no-code task can't be switched back to code.
            </span>
          </span>
        </label>
      ) : null}
      {linked && mismatchHint(deliverable.types, noCode, "form") ? <DeliverableHint text={mismatchHint(deliverable.types, noCode, "form") as string} /> : null}
      <div className="space-y-1">
        <CriteriaField id="task-criteria" rows={criteria} onChange={setCriteria} readOnly={saving} invalid={criteriaTooLong} describedBy={criteriaTooLong ? "task-criteria-long" : undefined} />
        {criteriaTooLong ? (
          <p id="task-criteria-long" className="text-sm text-foreground">
            That's too long. Acceptance criteria can be at most 16 KB in all, so shorten or remove a criterion.
          </p>
        ) : null}
      </div>
      {cycles ? (
        <div className="space-y-1 sm:max-w-[50%] sm:pr-1.5">
          <Label htmlFor="task-cycle-new">Cycle</Label>
          <select id="task-cycle-new" className={FIELD_CLASS} value={cycle} onChange={(event) => setCycle(event.target.value)}>
            <option value="">No cycle</option>
            {cycles.cycles.map((known) => (
              <option key={known.id} value={known.id}>
                {optionLabel(known)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="task-assignee">Offer to</Label>
          <select id="task-assignee" className={FIELD_CLASS} value={assignee} onChange={(event) => setAssignee(event.target.value)}>
            <option value="">Nobody yet</option>
            {agents.map((agent) => (
              <option key={agent.principal_id} value={agent.principal_id}>
                {textNameOf(agent.principal_id, me, names)}
              </option>
            ))}
          </select>
          {members.every((member) => member.kind !== "agent") ? <p className="text-xs text-muted-foreground">No agents are in this workroom yet, so this stays open for now.</p> : null}
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor="task-reviewer">Reviewer</Label>
          <select id="task-reviewer" className={FIELD_CLASS} value={reviewer} onChange={(event) => setReviewer(event.target.value)}>
            {reviewers.map((id) => (
              <option key={id} value={id}>
                {textNameOf(id, me, names)}
              </option>
            ))}
          </select>
          {room.require_person_review ? <p className="text-xs text-muted-foreground">This workroom requires a person to review, so only people are listed.</p> : null}
        </div>
      </div>
      {failure ? (
        <Notice tone="error" role="alert" className="text-sm">
          {failure}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={PRIMARY} disabled={saving || !ready}>
          {saving ? "Creating…" : assignee ? "Create and offer" : "Create task"}
        </Button>
        <Button type="button" kind="plain" className={PRIMARY} disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
