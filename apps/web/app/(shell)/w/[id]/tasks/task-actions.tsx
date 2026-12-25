"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { plainName } from "@/components/agent-content/text";
import { type SheetApi } from "@/components/sheet/target-sheet";
import { returnFocusIfFree } from "@/components/shell/return-focus";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { EllipsisIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { clientCommand } from "@/lib/gateway/client";
import { FIELD_CLASS } from "./task-bits";
import { RespondToOffer } from "./task-acceptance";
import { CriteriaField, criterionRow, type CriterionRow } from "./criteria-field";
import { criteriaMarkdown, criteriaRows } from "./criteria-rows";
import { SubmitWork } from "./task-files";
import { asConflict, changedSince, changeProblem, draftOf, isArchivedRoom, isArchivedTask, LIMITS, ownWords, rebaseDraft, reoffers, taskPatch, textNameOf, tooLong, viewerActions, type Names, type Task, type TaskDraft } from "./task-model";
import type { LoadedTask } from "./task-sheet";
import { Notice } from "@/components/design-system/layout";

type Props = { api: SheetApi<LoadedTask>; me: string; names: Names; role: string | undefined; onNotice: (notice: string | null) => void };

/** An edit in progress, and the task it was started from. */
export type SavedEdit = { readAt: Task; draft: TaskDraft };

const PRIMARY = "min-h-11 sm:min-h-9";

/**
 * Only what this viewer may do now. It's rebuilt for each task version, so nothing here can outlive what it was read against.
 * Review is the next-step card's Review button (task-review.tsx), editing the brief happens in place (task-sheet.tsx), and
 * offering the task or changing its requester or reviewer is the people rows' menus (task-people.tsx), so none is here. While
 * the brief is being edited, nothing else is offered. Cancel task is in the header's overflow menu (`TaskMenu`).
 */
export function TaskActions({ api, me, role, onNotice, savedEdit, savedNote, editing = false }: Props & { savedEdit: RefObject<SavedEdit | null>; savedNote?: RefObject<string>; editing?: boolean }) {
  const { task, room } = api.data;
  const archived = isArchivedRoom(room);
  const can = viewerActions(task, me, role, archived);

  if (archived) {
    return (
      <>
        {savedEdit.current ? <UnsavableEdit savedEdit={savedEdit} /> : null}
        <p className="border-t pt-4 text-sm text-muted-foreground">This workroom is archived, so nothing new can happen on this task. Its owner or an admin can bring the workroom back.</p>
      </>
    );
  }
  if (editing) return null;
  const unsavable = savedEdit.current && !can.edit ? <UnsavableEdit savedEdit={savedEdit} /> : null;
  const submitted = task.status === "submitted" && (task.requester === me || role === "owner" || role === "admin");
  if (!can.submit && !can.respond && !submitted) return unsavable;
  return (
    <section aria-label="Actions" className="space-y-3 border-t pt-4">
      {unsavable}
      {can.respond ? <RespondToOffer api={api} onNotice={onNotice} taskPath={taskPath} /> : can.submit ? <SubmitWork api={api} onNotice={onNotice} taskPath={taskPath} savedNote={savedNote} /> : null}
      {submitted ? <p className="text-sm text-muted-foreground">Submitted work can't be edited. Request changes first.</p> : null}
    </section>
  );
}

/** The task moved to a state that can't be edited, so all that's left is to give the person their words back. */
function UnsavableEdit({ savedEdit }: { savedEdit: RefObject<SavedEdit | null> }) {
  const [, setDismissed] = useState(false);
  const words = savedEdit.current ? ownWords(savedEdit.current) : [];
  if (words.length === 0) return null;
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="text-foreground">This task can't be edited now, so your edit wasn't saved. Here's what you wrote, to copy.</p>
      {words.map(({ label, text }) => (
        <div key={label} className="space-y-1">
          <p className="font-medium">{label}</p>
          <p className="break-words whitespace-pre-wrap">{text}</p>
        </div>
      ))}
      <Button
        variant="outline"
        className={PRIMARY}
        onClick={() => {
          savedEdit.current = null;
          setDismissed(true);
        }}
      >
        Dismiss
      </Button>
    </div>
  );
}

/**
 * Edits go out as only what changed, against the version the person read. The warning about re-acceptance shows from the
 * start, so it's not a surprise, and the button repeats it once this edit would actually do that.
 */
export function EditTask({ api, me, names, savedEdit, onDone, onNotice }: Pick<Props, "api" | "me" | "names" | "onNotice"> & { savedEdit: RefObject<SavedEdit | null>; onDone: () => void }) {
  const { data, run, saving, setDirty } = api;
  const { task } = data;
  const earlier = useRef(savedEdit.current);
  const [discarding, setDiscarding] = useState(false);
  const [draft, setDraftState] = useState<TaskDraft>(() => (earlier.current ? rebaseDraft(earlier.current.draft, earlier.current.readAt, task) : draftOf(task)));
  const titleRef = useRef<HTMLInputElement>(null);
  // Criteria as rows (issue 788). Free text from before rows is one row, and rows that still say what the task says send no change.
  const [criteria, setCriteria] = useState<CriterionRow[]>(() => criteriaRows(draft.criteria).map((text) => criterionRow(text)));
  const patch = taskPatch(task, draft);
  const changed = Object.keys(patch).length > 0;
  const body = JSON.stringify(patch);
  const key = useIntentKey(`update:${task.version}:${body}`);
  const backToOffered = reoffers(task, patch);
  const assignee = task.assignee ? textNameOf(task.assignee, me, names) : "the assignee";
  const invalid = draft.title.trim() === "" || draft.instructions.trim() === "" || tooLong(draft.title, LIMITS.title) || tooLong(draft.instructions, LIMITS.instructions) || tooLong(draft.criteria, LIMITS.criteria);
  const movedOn = earlier.current ? changedSince(earlier.current.readAt, task) : [];

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    setDirty(changed);
    // Only when that answer changes. `setDirty` is new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);

  // Read-only while a command or its re-read is out: a draft typed then would answer to a version this form hasn't shown,
  // and could replace someone's edit unseen. Not disabled, which would drop focus.
  const setField = (name: keyof TaskDraft, value: string) => {
    if (saving) return;
    const next = { ...draft, [name]: value };
    setDraftState(next);
    savedEdit.current = { readAt: task, draft: next };
  };

  const setRows = (rows: CriterionRow[]) => {
    if (saving) return;
    setCriteria(rows);
    const stored = task.acceptance_criteria ?? "";
    const written = criteriaMarkdown(rows.map((row) => row.text));
    setField("criteria", written === criteriaMarkdown(criteriaRows(stored)) ? stored : written);
  };

  const finish = () => {
    savedEdit.current = null;
    setDirty(false);
    onDone();
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!changed || invalid) return;
    onNotice(null);
    const result = await run(async (binding) => asConflict(await clientCommand<Task>(taskPath(data, "update"), { version: binding.version, ...patch }, { idempotencyKey: key })), (code, status) => changeProblem("edit", code, status));
    if (!result?.ok) return;
    // Says what the server did, not what this form expected.
    onNotice(task.status === "accepted" && result.data.status === "offered" ? `Saved. ${assignee} has to accept this task again before working on it.` : "Saved your edit.");
    finish();
  };

  const formRef = useRef<HTMLFormElement>(null);
  const cancel = () => (changed ? setDiscarding(true) : finish());
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  // Esc cancels the edit, not the Sheet around it. Radix listens for Escape on the document, so this listens on the window,
  // which a key reaches first, and only for a key from inside this form. A confirmation above it keeps its own Esc.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Node) || !formRef.current?.contains(event.target)) return;
      event.stopPropagation();
      event.preventDefault();
      if (!savingRef.current) cancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const savingRef = useRef(saving);
  savingRef.current = saving;

  return (
    // early-input: not needed, the task Sheet's and page's body renders only after the task loads on the client, so it's never on the page before hydration.
    <form
      ref={formRef}
      onSubmit={save}
      aria-label="Edit task"
      className="space-y-3"
      onKeyDown={(event) => {
        // ⌘↵ or Ctrl+↵ saves, from any field, against the version the edit started from. The Instructions field saves on its own.
        if (event.defaultPrevented) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          formRef.current?.requestSubmit();
        }
      }}
    >
      <h3 className="font-medium">Edit task</h3>
      {movedOn.length > 0 ? (
        <Notice tone="warning" className="text-sm">
          Your text is still here, on top of the latest version. Since you started, this changed: {movedOn.join(", ")}. Check it above before saving.
        </Notice>
      ) : null}
      {task.status === "accepted" ? (
        <Notice tone="warning" className="text-sm">
          {backToOffered ? `This edit sends the task back to Awaiting acceptance. ${assignee} has to accept it again before working on it.` : `Changing the instructions or criteria sends this task back to Awaiting acceptance, and ${assignee} has to accept it again. The title and due date don't.`}
        </Notice>
      ) : null}
      <div className="space-y-1">
        <Label htmlFor="edit-title">Title</Label>
        <Input ref={titleRef} id="edit-title" required readOnly={saving} value={draft.title} onChange={(event) => setField("title", event.target.value)} />
      </div>
      <div className="space-y-1">
        <Label id="edit-instructions-label" htmlFor="edit-instructions">
          Instructions
        </Label>
        {/* Markdown, with formatting: what's saved is the Markdown, exactly as written. */}
        <MarkdownField id="edit-instructions" preview labelledBy="edit-instructions-label" required rows={6} readOnly={saving} value={draft.instructions} onChange={(next) => setField("instructions", next)} onSubmit={() => formRef.current?.requestSubmit()} />
      </div>
      <CriteriaField id="edit-criteria" rows={criteria} onChange={setRows} readOnly={saving} invalid={tooLong(draft.criteria, LIMITS.criteria)} />
      <div className="space-y-1">
        <Label htmlFor="edit-due">Due (informational)</Label>
        <Input id="edit-due" type="datetime-local" readOnly={saving} value={draft.due} onChange={(event) => setField("due", event.target.value)} aria-describedby={task.due_at !== null ? "edit-due-hint" : undefined} />
        {task.due_at !== null ? (
          <p id="edit-due-hint" className="text-xs text-muted-foreground">
            A due date can be changed but not removed yet. Leaving this empty keeps it.
          </p>
        ) : null}
      </div>
      {tooLong(draft.title, LIMITS.title) || tooLong(draft.instructions, LIMITS.instructions) || tooLong(draft.criteria, LIMITS.criteria) ? <p className="text-sm text-foreground">That's too long. Titles can be 500 bytes, instructions 64 KB and criteria 16 KB.</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={PRIMARY} disabled={saving || !changed || invalid}>
          {saving ? "Saving…" : backToOffered ? "Save and ask for acceptance again" : "Save edit"}
        </Button>
        <Button type="button" variant="outline" className={PRIMARY} disabled={saving} onClick={cancel}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">⌘↵ or Ctrl+↵ saves, and Esc cancels.</p>
      <ConfirmDiscard open={discarding} what={`your edit to “${plainName(task.title)}”`} onKeep={() => setDiscarding(false)} onDiscard={finish} />
    </form>
  );
}

/** Names what's being thrown away, and goes nowhere until the person says so (DESIGN.md, "Sheets"). */
export function ConfirmDiscard({ open, what, onKeep, onDiscard }: { open: boolean; what: string; onKeep: () => void; onDiscard: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onKeep()}>
      <AlertDialogContent onCloseAutoFocus={(event) => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Discard {what}?</AlertDialogTitle>
          <AlertDialogDescription>What you wrote won't be saved, and this can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={onDiscard}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A command's path, from the task this Sheet instance loaded, never from what's selected by the time it runs. */
export const taskPath = (data: LoadedTask, action: string) => `/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(data.task.id)}/${action}`;

/** One key per intent, so retrying after a lost response can't act twice. Changing what's being asked starts a new intent. */
export function useIntentKey(intent: string) {
  const key = useRef({ intent, value: crypto.randomUUID() });
  if (key.current.intent !== intent) key.current = { intent, value: crypto.randomUUID() };
  return key.current.value;
}

/**
 * Archives a completed task, or restores an archived one to the Board as completed (issue 833), against the version on screen.
 * Neither deletes anything or changes the task's status, so neither asks to confirm. The server decides who may, again.
 */
export function useArchiveTask({ api, onNotice }: Pick<Props, "api" | "onNotice">) {
  const { data, run } = api;
  const restoring = isArchivedTask(data.task);
  const verb = restoring ? "restore" : "archive";
  const key = useIntentKey(`${verb}:${data.task.version}`);
  return {
    restoring,
    act: async () => {
      onNotice(null);
      const result = await run(async (binding) => asConflict(await clientCommand<Task>(taskPath(data, verb), { version: binding.version }, { idempotencyKey: key })), (code, status) => changeProblem(verb, code, status));
      if (result?.ok) onNotice(restoring ? "Restored this task to the Board. It's still completed." : "Archived this task. It's off the Board and kept with its history. Choose Archived in Show to find it.");
    },
  };
}

/**
 * The header's overflow menu, for what a person rarely does: Cancel task, with its confirmation, and Archive task or Restore
 * to Board (issue 833). The caller offers each only when the viewer may (`viewerActions`, `mayArchiveTasks`), and the server
 * still decides. Nothing is drawn without an item.
 */
export function TaskMenu({ api, onNotice, canCancel, canArchive = false }: Pick<Props, "api" | "onNotice"> & { canCancel: boolean; canArchive?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  const archive = useArchiveTask({ api, onNotice });
  if (!canCancel && !canArchive) return null;
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="icon" aria-label="More task actions" title="More task actions" className="size-11 sm:size-8" disabled={api.saving}>
            <EllipsisIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canArchive ? (
            <DropdownMenuItem className="min-h-11 sm:min-h-8" onSelect={() => void archive.act()}>
              {archive.restoring ? "Restore to Board" : "Archive task"}
            </DropdownMenuItem>
          ) : null}
          {canCancel ? (
            <DropdownMenuItem variant="destructive" className="min-h-11 sm:min-h-8" onSelect={() => setConfirming(true)}>
              Cancel task
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {canCancel ? <CancelTask api={api} onNotice={onNotice} open={confirming} onOpenChange={setConfirming} returnFocus={trigger} /> : null}
    </>
  );
}

/**
 * The confirmation names the task and its room and needs a reason. A refusal shows at the top of the Sheet or page, beside
 * the header the menu is in.
 */
function CancelTask({ api, onNotice, open, onOpenChange, returnFocus }: Pick<Props, "api" | "onNotice"> & { open: boolean; onOpenChange: (open: boolean) => void; returnFocus: RefObject<HTMLButtonElement | null> }) {
  const { data, run } = api;
  const [reason, setReason] = useState("");
  const key = useIntentKey(`cancel:${data.task.version}:${reason}`);
  const trimmed = reason.trim();

  const cancel = async () => {
    onNotice(null);
    const result = await run(async (binding) => asConflict(await clientCommand(taskPath(data, "cancel"), { version: binding.version, reason: trimmed }, { idempotencyKey: key })));
    if (result?.ok) onNotice("Canceled this task.");
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        // The menu that opened it has closed, so focus goes back to its button while it's still there, unless the menu has been
        // opened again.
        onCloseAutoFocus={(event) => {
          if (!returnFocus.current?.isConnected) return;
          event.preventDefault();
          returnFocusIfFree(returnFocus.current);
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Cancel “{plainName(data.task.title)}” in “{plainName(data.room.name)}”?</AlertDialogTitle>
          <AlertDialogDescription>The task stops here for good, and the reason goes on its history. Its submissions stay. This can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1">
          <Label htmlFor="cancel-reason">Reason</Label>
          <textarea id="cancel-reason" rows={3} className={FIELD_CLASS} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep task</AlertDialogCancel>
          <AlertDialogAction disabled={!trimmed} onClick={cancel}>
            Cancel task
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
