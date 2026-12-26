"use client";

import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand } from "@/lib/gateway/client";
import { goToSignIn } from "./go-to-sign-in";
import { forwardRecord, newerRecord } from "@/lib/answered-record";
import { checkDraft, cycleGoal, cycleName, cycleOf, cycleRefusal, GOAL_MAX, NAME_MAX, newDraft, nextAfter, nextUpcoming, dayText, rangeText, tasksText, whenText, type Cycle, type CycleDraft, type CycleSelection, type CyclesOn } from "./cycles-model";
import type { TaskView } from "./task-views";

const UNKNOWN = "We can't tell whether this saved. Try again: if it did, you'll get that answer and it won't happen twice.";
const BUTTON = "min-h-11 sm:min-h-8";

type Sent<T> = { ok: true; data: T } | { ok: false; text: string };

/**
 * Sends one cycle command and words what the server said. Never optimistic: the page changes only on the refresh after a
 * success. The same intent sent again after an unknown outcome goes under the same key, so it can't happen twice.
 */
function useCycleCommand(cycles: Cycle[]) {
  const router = useRouter();
  const keys = useRef(new Map<string, string>());
  const [pending, setPending] = useState(false);
  const send = async <T,>(path: string, body: Record<string, unknown>): Promise<Sent<T>> => {
    const intent = `${path} ${JSON.stringify(body)}`;
    const key = keys.current.get(intent) ?? crypto.randomUUID();
    setPending(true);
    try {
      const result = await clientCommand<T>(path, body, { idempotencyKey: key });
      if (result.ok) {
        keys.current.delete(intent);
        router.refresh();
        return { ok: true, data: result.data };
      }
      if (result.status >= 500) {
        keys.current.set(intent, key);
        return { ok: false, text: UNKNOWN };
      }
      if (result.status === 401) {
        goToSignIn();
        return { ok: false, text: "You've been signed out, so this didn't save." };
      }
      keys.current.delete(intent);
      return { ok: false, text: cycleRefusal(result.code, result.status, cycles, result.details) };
    } catch {
      keys.current.set(intent, key);
      return { ok: false, text: UNKNOWN };
    } finally {
      setPending(false);
    }
  };
  return { send, pending };
}

type Editing = { mode: "new"; draft: CycleDraft } | { mode: "edit"; cycle: Cycle } | null;

/**
 * The strip above Board, List and Timeline while cycles are on (the demo's `cycleStrip()`): the shown cycle's name, dates,
 * goal, working days left and done of total, with Edit, End cycle and New cycle for whoever the server says may manage
 * cycles. Ending offers its three choices whenever there are unfinished tasks, and nothing moves unless someone chooses.
 */
export function CycleStrip({ workspace, read: pageRead, selection: pageSelection, view, archived, onCreated }: { workspace: string; read: CyclesOn; selection: CycleSelection; view: TaskView; archived: boolean; onCreated?: (id: string) => void }) {
  const base = `/api/v1/workspaces/${encodeURIComponent(workspace)}/cycles`;
  // Editing and ending answer the cycle as our change left it. The Board's read stays behind until its refresh lands, so the
  // strip shows, and sends the version of, that answer until then: a second change isn't refused as stale (issue 1380).
  // Someone else's change still moves the server past it and is refused as a conflict. Held per cycle, for this room only.
  const [answered, setAnswered] = useState<{ room: string; cycles: Record<string, Cycle> }>({ room: workspace, cycles: {} });
  const ours = answered.room === workspace ? answered.cycles : {};
  const take = (data: unknown) => {
    const cycle = cycleOf(data);
    if (cycle) setAnswered((held) => {
      const kept = held.room === workspace ? held.cycles : {};
      return { room: workspace, cycles: { ...kept, [cycle.id]: forwardRecord(kept[cycle.id] ?? null, cycle) ?? cycle } };
    });
  };
  const read: CyclesOn = { ...pageRead, cycles: pageRead.cycles.map((cycle) => newerRecord(cycle, ours[cycle.id])) };
  const selection: CycleSelection = pageSelection.kind === "cycle" ? { ...pageSelection, cycle: newerRecord(pageSelection.cycle, ours[pageSelection.cycle.id]) } : pageSelection;
  const manage = read.can.manage && !archived;
  const [editing, setEditing] = useState<Editing>(null);
  const [offering, setOffering] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const { send, pending } = useCycleCommand(read.cycles);
  const viewerZone = useViewerZone();

  const refocusEnd = useRef(false);
  // The control that asked can go with the result, so focus goes to what the server said.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);
  // Cancel takes the offer away, and focus goes back to the button that opened it.
  useEffect(() => {
    if (offering === null && refocusEnd.current) endButton.current?.focus();
    refocusEnd.current = false;
  }, [offering]);
  const say = (tone: "ok" | "error", text: string) => setNotice({ tone, text });

  const newCycle = manage ? (
    <Button kind="ghost" size="sm" className={BUTTON} onClick={() => setEditing({ mode: "new", draft: newDraft(read.cycles, read.today) })}>
      New cycle
    </Button>
  ) : null;

  const end = async (cycle: Cycle, choice: "move" | "no_cycle" | "leave", to?: Cycle) => {
    const sent = await send<{ moved: number }>(`${base}/${encodeURIComponent(cycle.id)}/end`, { version: cycle.version, unfinished: choice, ...(to ? { to_cycle_id: to.id } : {}) });
    if (!sent.ok) return say("error", sent.text);
    take(sent.data);
    setOffering(null);
    const moved = sent.data.moved;
    say("ok", choice === "leave" ? (cycle.counts.unfinished > 0 ? `${cycleName(cycle)} ended. Its unfinished tasks stay in it.` : `${cycleName(cycle)} ended.`) : `${cycleName(cycle)} ended. Moved ${tasksText(moved)} to ${to ? cycleName(to) : "No cycle"}.`);
  };

  let body: React.ReactNode;
  if (selection.kind === "all" || selection.kind === "none") {
    body = (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground">{selection.kind === "all" ? `Every task in every cycle.${view === "list" ? " Grouped by cycle." : ""}` : "Tasks that aren't in a cycle."}</p>
        {newCycle}
      </div>
    );
  } else if (selection.kind === "no-current") {
    const next = nextUpcoming(read.cycles);
    body = (
      <div className="flex flex-wrap items-center gap-3.5 rounded-[14px] border border-border bg-surface px-4 py-3 text-sm">
        <p className="min-w-56 flex-1">
          <span className="font-semibold">No cycle is running</span>
          <span className="block text-muted-foreground">{next ? `${cycleName(next)} starts ${dayText(next.start_date)}.` : "Start one to give the next week or two a goal."}</span>
        </p>
        {newCycle}
      </div>
    );
  } else {
    const { cycle } = selection;
    const { tasks, completed, unfinished } = cycle.counts;
    const goal = cycleGoal(cycle);
    const next = nextAfter(cycle, read.cycles);
    const offer = manage && unfinished > 0 && (offering === cycle.id || cycle.unsettled);
    const early = cycle.state === "current";
    const percent = tasks === 0 ? 0 : Math.round((completed / tasks) * 100);
    const done = `${completed} of ${tasks} done${read.complete ? "" : " of the tasks you can see"}`;
    body = (
      <section aria-label={`Cycle ${cycleName(cycle)}`} className="flex flex-wrap items-center gap-3.5 rounded-[14px] border border-border bg-surface px-4 py-3 text-sm">
        <div className="min-w-60 flex-1">
          {/* A name and goal are whoever wrote them's words, shown as text and nothing more. */}
          <p className="break-words">
            <span className="font-semibold">{cycleName(cycle)}</span> <span className="text-faint">· {rangeText(cycle.start_date, cycle.end_date)}</span>
            {viewerZone && viewerZone !== read.timezone ? <span className="text-faint"> · dates in {read.timezone}</span> : null}
          </p>
          {goal ? <p className="break-words text-muted-foreground">{goal}</p> : null}
        </div>
        <Status meaning={cycle.state === "current" ? "building" : cycle.state === "upcoming" ? "planned" : "neutral"}>{whenText(cycle, read.today)}</Status>
        <div className="inline-flex items-center gap-2">
          <div role="progressbar" aria-label={`Done in ${cycleName(cycle)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={done} className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
          <span className="text-faint">{done}</span>
        </div>
        {manage ? (
          <div className="flex flex-wrap gap-1.5">
            <Button kind="ghost" size="sm" className={BUTTON} onClick={() => setEditing({ mode: "edit", cycle })}>
              Edit
            </Button>
            {/* Any running cycle can end early (ruling, 2026-11-29). With nothing unfinished there's nothing to choose, so it just ends. */}
            {early && offering !== cycle.id ? (
              <Button ref={endButton} kind="ghost" size="sm" className={BUTTON} disabled={pending} onClick={() => (unfinished > 0 ? setOffering(cycle.id) : void end(cycle, "leave"))}>
                End cycle
              </Button>
            ) : null}
            {newCycle}
          </div>
        ) : null}
        {offer ? (
          <EndOffer
            cycle={cycle}
            next={next}
            early={early}
            pending={pending}
            onChoose={(choice, to) => void end(cycle, choice, to)}
            onCancel={
              early
                ? () => {
                    refocusEnd.current = true;
                    setOffering(null);
                  }
                : undefined
            }
          />
        ) : null}
      </section>
    );
  }

  return (
    <div className="space-y-2">
      {body}
      {read.can.manage ? null : <p className="text-xs text-muted-foreground">You can&apos;t change cycles here.</p>}
      {read.can.manage && archived ? <p className="text-xs text-muted-foreground">This workroom is archived, so its cycles can&apos;t change.</p> : null}
      <p ref={noticeRef} tabIndex={-1} role="status" className="rounded-sm text-sm outline-none empty:hidden focus-visible:ring-2 focus-visible:ring-ring">
        {notice ? notice.tone === "error" ? <Notice tone="error" as="span" className="block text-sm">{notice.text}</Notice> : notice.text : null}
      </p>
      {editing ? (
        <CycleSheet
          key={editing.mode === "edit" ? `edit:${editing.cycle.id}:${editing.cycle.version}` : "new"}
          base={base}
          editing={editing}
          cycles={read.cycles}
          onClose={() => setEditing(null)}
          onSaved={(text, id, saved) => {
            if (saved) take(saved);
            setEditing(null);
            say("ok", text);
            if (id) onCreated?.(id);
          }}
        />
      ) : null}
    </div>
  );
}

/** The ending's offer, as the demo words it. Nothing moves unless the person picks one, and agents keep working wherever a task sits. */
function EndOffer({ cycle, next, early, pending, onChoose, onCancel }: { cycle: Cycle; next: Cycle | null; early: boolean; pending: boolean; onChoose: (choice: "move" | "no_cycle" | "leave", to?: Cycle) => void; onCancel?: () => void }) {
  const count = cycle.counts.unfinished;
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (early) first.current?.focus();
  }, [early]);
  const heading = early ? `End ${cycleName(cycle)} today?` : `${cycleName(cycle)} ended with ${count} unfinished ${count === 1 ? "task" : "tasks"}`;
  return (
    <div role="group" aria-label={heading} className="basis-full space-y-2 rounded-[11px] border border-border bg-sunk p-3">
      <p className="font-semibold break-words">{heading}</p>
      <p className="text-muted-foreground">Nothing moves unless you choose. Agents keep working on the tasks they hold, wherever the task sits.{early ? " Ending it today makes yesterday its last day." : ""}</p>
      <div className="flex flex-wrap gap-2">
        {next ? (
          <Button ref={first} size="sm" className={BUTTON} disabled={pending} onClick={() => onChoose("move", next)}>
            Move {count} to {cycleName(next)}
          </Button>
        ) : null}
        <Button ref={next ? undefined : first} kind="plain" size="sm" className={BUTTON} disabled={pending} onClick={() => onChoose("no_cycle")}>
          Move {count} to No cycle
        </Button>
        <Button kind="ghost" size="sm" className={BUTTON} disabled={pending} onClick={() => onChoose("leave")}>
          {early ? "End it, leave them here" : "Leave them here"}
        </Button>
        {onCancel ? (
          <Button kind="ghost" size="sm" className={BUTTON} disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The viewer's own timezone, read after the page hydrates so the server's render and the browser's agree. */
function useViewerZone() {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      setZone(null);
    }
  }, []);
  return zone;
}

/** New and Edit cycle (the demo's cycle modal). It refuses an overlap and a backwards range before sending, and the server checks again. */
function CycleSheet({ base, editing, cycles, onClose, onSaved }: { base: string; editing: NonNullable<Editing>; cycles: Cycle[]; onClose: () => void; onSaved: (text: string, created: string | null, saved?: Cycle) => void }) {
  const editingCycle = editing.mode === "edit" ? editing.cycle : null;
  const start = editingCycle ? { name: editingCycle.name, goal: editingCycle.goal, start_date: editingCycle.start_date, end_date: editingCycle.end_date } : (editing as { draft: CycleDraft }).draft;
  const [draft, setDraft] = useState<CycleDraft>(start);
  const [problem, setProblem] = useState<string | null>(null);
  const { send, pending } = useCycleCommand(cycles);
  const ended = editingCycle?.ended_at !== null && editingCycle?.ended_at !== undefined;
  const title = editingCycle ? "Edit cycle" : "New cycle";
  const set = (field: keyof CycleDraft) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setProblem(null);
    setDraft((now) => ({ ...now, [field]: event.target.value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const wrong = checkDraft(draft, cycles, editingCycle?.id ?? null);
    if (wrong) return setProblem(wrong);
    const fields = { name: draft.name.trim(), goal: draft.goal.trim(), start_date: draft.start_date, end_date: draft.end_date };
    if (!editingCycle) {
      const sent = await send<Cycle>(base, fields);
      if (!sent.ok) return setProblem(sent.text);
      return onSaved(`${cycleName(sent.data)} created. Add tasks from each task's Cycle.`, sent.data.id);
    }
    // Only what changed goes, and an ended cycle's dates never do, which the server refuses.
    const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== editingCycle[key as keyof CycleDraft] && !(ended && key.endsWith("_date"))));
    if (Object.keys(changed).length === 0) return onClose();
    const sent = await send<Cycle>(`${base}/${encodeURIComponent(editingCycle.id)}/update`, { version: editingCycle.version, ...changed });
    if (!sent.ok) return setProblem(sent.text);
    onSaved("Saved.", null, sent.data);
  };

  return (
    <Dialog.Root open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-64px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[14px] border border-border bg-popover p-6 text-popover-foreground shadow-raised outline-none"
        >
          <div className="mb-4 flex items-center justify-between gap-4">
            <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
            <Dialog.Close aria-label="Close" disabled={pending} className="grid size-8 place-items-center rounded-md text-muted-foreground outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <XIcon className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          {/* early-input: not needed, it's in a dialog opened by a click, whose portal mounts only after hydration. */}
          <form onSubmit={submit} aria-label={title} noValidate className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="cycle-name">Name</Label>
              <Input id="cycle-name" maxLength={NAME_MAX} placeholder="Busy Saturdays" value={draft.name} onChange={set("name")} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cycle-goal">
                Goal <span className="font-normal text-faint">· one line</span>
              </Label>
              <Input id="cycle-goal" maxLength={GOAL_MAX} placeholder="What this cycle should get done" value={draft.goal} onChange={set("goal")} />
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="min-w-36 flex-1 space-y-1">
                <Label htmlFor="cycle-start">Starts</Label>
                <Input id="cycle-start" type="date" value={draft.start_date} disabled={ended} onChange={set("start_date")} />
              </div>
              <div className="min-w-36 flex-1 space-y-1">
                <Label htmlFor="cycle-end">Ends</Label>
                <Input id="cycle-end" type="date" value={draft.end_date} disabled={ended} onChange={set("end_date")} />
              </div>
            </div>
            {ended ? <p className="text-sm text-muted-foreground">This cycle has ended, so its dates stay as they are.</p> : null}
            <p className="text-sm text-faint">Dates are for planning only. They never start, stop or reassign an agent&apos;s work.</p>
            {problem ? (
              <Notice tone="error" role="alert" className="text-sm">
                {problem}
              </Notice>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" kind="ghost" className="min-h-11 sm:min-h-9" disabled={pending} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11 sm:min-h-9" disabled={pending}>
                {pending ? "Saving…" : editingCycle ? "Save" : "Create cycle"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
