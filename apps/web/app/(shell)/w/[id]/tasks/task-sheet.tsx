"use client";

import { useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { AgentContent, AuthorLine } from "@/components/agent-content/agent-content";
import { destinationHost, plainName, safeLinkUrl, truncate } from "@/components/agent-content/text";
import { SheetFailureSlot, SheetHeaderSlot, TargetPage, TargetSheet, type SheetApi } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { goToSignIn } from "./go-to-sign-in";
import { EditTask, TaskActions, TaskMenu, useArchiveTask, type SavedEdit } from "./task-actions";
import { InlineTaskEdit, type InlineField } from "./task-inline-edit";
import { PencilIcon } from "lucide-react";
import { NextNeedingYou, ReviewPopover, TaskNextStep } from "./task-review";
import { TaskComposer } from "./task-composer";
import { SubmissionFiles } from "./task-files";
import { PEOPLE_FAILURE_SLOT, PeopleRows } from "./task-people";
import { TaskPlan } from "./task-plan";
import { TaskAssets } from "./task-assets";
import { TaskChangePanel } from "./task-change";
import { CYCLE_FAILURE_SLOT, TaskCycleRow } from "./task-cycle";
import type { CyclesOn } from "./cycles-model";
import { MergeControl } from "./task-merge";
import { TaskReleasePanel } from "./upstream-pr";
import { DeploymentStageRow } from "./task-release-stage";
import { mayBudget, PaymentRow, TaskPaymentPanel, useTaskPayment } from "./task-payment";
import { TaskTesting, TestersRow } from "./task-testing";
import { mayManageAssets } from "@/components/files/model";
import { ApprovedMark, TaskStatusBadge, Timestamp } from "./task-bits";
import { NoCodeRow } from "./task-no-code";
import { DeliverableRows, DeliverableSection, DeliverableView } from "./deliverable-field";
import { SubmissionWorkLog } from "./task-work-log";
import { anchorClass, CopyLink, messageAnchor, submissionAnchor, useAnchorArrival, type LinkTo } from "./task-links";
import { TaskDemoSection, TaskDesignRefs, useRoomDemo } from "./task-demo";
import { briefAuthor, flagText, isTesterOnlyRead, isArchivedRoom, isArchivedTask, isSelfReviewedMerge, mayArchiveTasks, kindOf, nameOf, roleOf, verbFor, viaA2a, viewerActions, type Artifact, type From, type Names, type Room, type Submission, type TaskDetail, type TaskSummary } from "./task-model";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { SheetColumns } from "@/components/design-system/sheet-columns";
import { UnderlineTabs } from "@/components/design-system/controls";

/** A task's own page, the same body as its Sheet: something to link to and to read a long review on. */
export const taskPageHref = (workspace: string, task: string) => `/w/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}`;

export type LoadedTask = TaskDetail & { workspace: string; room: Room };

/** How a Sheet's target maps to a task. A workroom's own page passes the room, and anywhere else names it in the target. */
export type TaskSheetProps = {
  me: string;
  names: Names;
  /** Organizations the viewer can name. Any other shows as its ID. */
  orgNames?: Names;
  resolve: (target: string) => { workspace: string; task: string } | null;
  room?: Room;
  /** Whether a task the viewer can read is filtered off the screen behind this Sheet. */
  outsideFilter?: (task: string) => boolean;
  /** Called with each read of the open task and each command's result, so a list past its first page can show what a person just did to it. */
  onTaskRead?: (task: TaskSummary) => void;
  /** Tasks that need this viewer, by the server's answer, for "Next that needs you" and `J`. */
  needsYou?: readonly string[];
  /**
   * Text the message box starts with, such as an agent page's "@Name " for Discuss. The person reads it and posts it
   * themselves: nothing is sent until they do, and it's plain text the caller made from a name.
   */
  mention?: string;
  /** The room's cycles while they're on, from the Board's read. Without it, or while a task read has no `cycle_id`, there's no Cycle property. */
  cycles?: CyclesOn | null;
};

async function read<T>(path: string, signal: AbortSignal) {
  const result = await clientQuery<T>(path, { signal });
  if (result.ok) return result.data;
  // A lapsed session says nothing about the task, so it signs in again, as a page would. This view is going away, so it never settles.
  if (result.status === 401) {
    goToSignIn();
    return new Promise<never>(() => undefined);
  }
  // An outage isn't "gone". Anything else is one message, whether it's missing or hidden.
  if (result.status >= 500 || result.status === 429) throw new Error(result.code);
  return null;
}

export function TaskSheet({ me, names, orgNames = {}, resolve, room, outsideFilter, onTaskRead, needsYou, mention, cycles = null }: TaskSheetProps) {
  return (
    <TargetSheet<LoadedTask>
      param="task"
      size="task"
      noun="task"
      load={async (target, { signal }) => {
        const where = resolve(target);
        if (!where) return null;
        const base = `/api/v1/workspaces/${encodeURIComponent(where.workspace)}`;
        const [detail, loadedRoom] = await Promise.all([read<TaskDetail>(`${base}/tasks/${encodeURIComponent(where.task)}`, signal), room ? room : read<Room>(base, signal)]);
        if (detail) onTaskRead?.(detail.task);
        return detail && loadedRoom ? { ...detail, workspace: where.workspace, room: loadedRoom } : null;
      }}
      title={(data) => plainName(data.task.title)}
      description={(data) => `Workroom: ${plainName(data.room.name)}`}
      version={(data) => data.task.version}
    >
      {(api) => <TaskBody api={api} me={me} names={names} orgNames={orgNames} outside={outsideFilter?.(api.data.task.id) ?? false} onTaskRead={onTaskRead} pageHref={taskPageHref(api.data.workspace, api.data.task.id)} needsYou={needsYou} mention={mention} cycles={cycles} />}
    </TargetSheet>
  );
}

/**
 * The same task as its own page, at `/w/{room}/tasks/{task}`: the Sheet's body and data, for linking to and for reading a
 * long review. Its breadcrumb leads back to the Board.
 */
export function TaskPage({ me, names, orgNames = {}, room, task }: { me: string; names: Names; orgNames?: Names; room: Room; task: string }) {
  return (
    <TargetPage<LoadedTask>
      target={task}
      back={{ href: `/w/${encodeURIComponent(room.id)}/tasks`, label: "Board" }}
      noun="task"
      load={async (target, { signal }) => {
        const detail = await read<TaskDetail>(`/api/v1/workspaces/${encodeURIComponent(room.id)}/tasks/${encodeURIComponent(target)}`, signal);
        return detail ? { ...detail, workspace: room.id, room } : null;
      }}
      title={(data) => plainName(data.task.title)}
      description={(data) => `Workroom: ${plainName(data.room.name)}`}
      version={(data) => data.task.version}
    >
      {(api) => <TaskBody api={api} me={me} names={names} orgNames={orgNames} outside={false} onPage />}
    </TargetPage>
  );
}

const isThisTask = (value: unknown, id: string): value is TaskSummary => typeof value === "object" && value !== null && (value as TaskSummary).id === id && typeof (value as TaskSummary).version === "number";

/** The task's tabs, in the issue's order (735), with Discussion first. Submissions are a section of the page, as the demo has them. */
export const TASK_TABS = [
  { value: "discussion", label: "Discussion" },
  { value: "activity", label: "Activity" },
  { value: "release", label: "Release" },
] as const;
export type TaskTab = (typeof TASK_TABS)[number]["value"];

/**
 * The task's body, in the Sheet and on its own page alike: the brief, its files and what the viewer can do on the left, then
 * its Submissions section, then tabs for Discussion, Activity and Release. On the right (SheetColumns) a rail that stays in view on desktop:
 * properties, the Plan, then a next-step card that says what's next and who acts. Rarely used actions are in the header's
 * overflow menu. `onPage` is the task's own page, where the window scrolls rather than the Sheet.
 */
export function TaskBody({ api, me, names, orgNames, outside, onTaskRead, pageHref, needsYou, mention, cycles = null, onPage = false }: { api: SheetApi<LoadedTask>; me: string; names: Names; orgNames: Names; outside: boolean; onTaskRead?: (task: TaskSummary) => void; pageHref?: string; needsYou?: readonly string[]; mention?: string; cycles?: CyclesOn | null; onPage?: boolean }) {
  const { data } = api;
  const { task } = data;
  // Outlives the action controls, which start fresh for each version, so the result stays on screen.
  const [notice, setNotice] = useState<string | null>(null);
  // Outlives each version's read, so a reload after a command doesn't move the person to another tab.
  const [tab, setTab] = useState<TaskTab>("discussion");
  // A link to a submission or a message (ruling 106) scrolls to it and marks it for a moment. A message's tab comes forward
  // first; submissions are a section of the page, always shown.
  const marked = useAnchorArrival((anchor) => {
    if (anchor.kind === "message") setTab("discussion");
  });
  // Copy link names the task by its key, never its ID, so a task from before keys offers none.
  const linkTo: LinkTo = { workspace: data.workspace, key: task.key ?? null };
  const header = useContext(SheetHeaderSlot);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  // A person's edit answers to what they read. Posting a message reloads the task, and that mustn't move a draft underneath them, so the controls hold this until the draft is done.
  const held = useRef(data);
  if (!api.dirty) held.current = data;
  // Survives the controls starting fresh, because "Review latest" keeps the person's input (DESIGN.md, "Saving and conflicts").
  const savedEdit = useRef<SavedEdit | null>(null);
  // The same for a submission's note, whose form also starts afresh for each version.
  const savedNote = useRef("");
  const returnFocus = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const role = roleOf(held.current.room, me);
  const archived = isArchivedRoom(held.current.room);
  const can = viewerActions(held.current.task, me, role, archived);
  // Paid tasks (issue 846, P9): absent from a public room's read, so nothing about payment shows there.
  const payment = useTaskPayment(data.workspace, task, data.payment, mayBudget(task, me, role, archived));
  // Design and the Demo (issue 979): the room's Demo, read once for this Sheet, for its Demo and Design reference sections.
  const roomDemo = useRoomDemo(data.workspace);
  const [editing, setEditing] = useState(() => savedEdit.current !== null && can.edit);
  const showEdit = editing && can.edit;
  // One field edited in place (issue 735): the title in the header, or the instructions where they're shown.
  const [inline, setInline] = useState<InlineField | null>(null);
  const showInline = can.edit && !showEdit ? inline : null;
  const mayInline = can.edit && !showEdit && showInline === null && !api.saving;
  const inlineButtons = useRef(new Map<InlineField, HTMLButtonElement>());
  const returnInline = useRef<InlineField | null>(null);
  const startInline = (field: InlineField) => {
    setNotice(null);
    setInline(field);
  };
  const startInlineRef = useRef(startInline);
  startInlineRef.current = startInline;
  // A click on the title edits it, for whoever may. The pencil beside it is the keyboard's way in.
  useEffect(() => {
    header?.setTitleClick(mayInline ? () => startInlineRef.current("title") : null);
    return () => header?.setTitleClick(null);
  }, [header, mayInline]);
  useEffect(() => {
    header?.setTitleHidden(showInline === "title");
    return () => header?.setTitleHidden(false);
  }, [header, showInline]);
  // The editor has gone, so focus goes back to its pencil, unless a notice has taken it.
  useEffect(() => {
    const field = returnInline.current;
    returnInline.current = null;
    if (showInline === null && field && document.activeElement === document.body) inlineButtons.current.get(field)?.focus();
  }, [showInline]);
  // Called while rendering below, once `actionsApi` is set.
  const inlineEditor = (field: InlineField) => (
    <InlineTaskEdit
      api={actionsApi}
      field={field}
      me={me}
      names={names}
      onNotice={setNotice}
      onDone={() => {
        returnInline.current = field;
        setInline(null);
      }}
    />
  );
  const pencil = (field: InlineField, label: string) => (
    <Button
      ref={(button) => void (button ? inlineButtons.current.set(field, button) : inlineButtons.current.delete(field))}
      kind="ghost"
      size="sm"
      aria-label={label}
      title={label}
      className="min-h-11 min-w-11 px-2 sm:min-h-8 sm:min-w-8"
      onClick={() => startInline(field)}
    >
      <PencilIcon aria-hidden className="size-4" />
    </Button>
  );
  // A decision removes the button that made it, and focus shouldn't vanish with it. This also lands on the result.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);
  // The form has gone, and focus shouldn't go with it. If this task can't be edited any more, the notice is the nearest place.
  useEffect(() => {
    if (!editing && returnFocus.current) (editButton.current ?? noticeRef.current)?.focus();
    returnFocus.current = false;
  }, [editing]);
  // A person can close the Sheet before the read after a command finishes, so the list takes the command's own answer.
  const actionsApi: SheetApi<LoadedTask> = {
    ...api,
    data: held.current,
    run: (command, explain, at) =>
      api.run(
        async (binding) => {
          const result = await command(binding);
          if (result.ok && isThisTask(result.data, task.id)) onTaskRead?.(result.data);
          return result;
        },
        explain,
        at,
      ),
  };
  const version = `${held.current.task.version}:${held.current.task.submission_no}`;
  // Archive task and Restore to Board (issue 833): completed tasks only, for the owner, admins and coordinators.
  const canArchive = !archived && !showEdit && showInline === null && held.current.task.status === "completed" && mayArchiveTasks(held.current.room, role);
  const brief = briefAuthor(held.current);
  const briefBy = brief ? { name: nameOf(brief.id, me, names), kind: kindOf(brief.id), organization: brief.org ? (orgNames[brief.org] ?? brief.org) : undefined, viewer: brief.id === me } : null;
  const startEdit = () => {
    setNotice(null);
    setEditing(true);
  };

  const properties = (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-[11px] border bg-surface p-4 text-sm">
        <dt className="text-muted-foreground">Status</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <TaskStatusBadge status={task.status} />
        </dd>
        {/* Code or no code, and the one-way switch (issue 974). Fresh for each version, like the people rows. */}
        <NoCodeRow key={`no-code:${version}`} api={actionsApi} me={me} names={names} role={role} live={!archived && !showEdit && showInline === null} onNotice={setNotice} />
        {/* Issue 977: the mismatch hint beside Work, then the Deliverable row, as the demo's task page has them. */}
        <DeliverableRows workspace={data.workspace} task={held.current.task} />
        {/* Fresh for each version, like the actions, so a choice can't go out against an older read. */}
        <PeopleRows key={version} api={actionsApi} me={me} names={names} role={role} live={!archived && !showEdit} onNotice={setNotice} />
        <PaymentRow payment={payment} />
        {/* Testing (issue 976): the task's named testers, once the room has switched Testing on. */}
        <TestersRow key={`testers:${version}`} api={actionsApi} me={me} names={names} />
        {task.due_at !== null ? (
          <>
            <dt className="text-muted-foreground">Due</dt>
            <dd>
              <Timestamp at={task.due_at} />
            </dd>
          </>
        ) : null}
        {/* Only while cycles are on: the task read leaves `cycle_id` out while they're off. */}
        {cycles && "cycle_id" in task ? <TaskCycleRow key={`${version}:${task.cycle_id ?? ""}`} api={actionsApi} cycles={cycles} archived={archived} onNotice={setNotice} /> : null}
        {task.key ? (
          <>
            <dt className="text-muted-foreground">Key</dt>
            <dd className="truncate font-mono text-xs leading-5">{task.key}</dd>
          </>
        ) : null}
        {/* Issue 919: the ideas accepted into it, by ID only. Only the idea's sender and those who triage can open one. */}
        {task.from_ideas && task.from_ideas.length > 0 ? <FromIdeas workspace={data.workspace} ideas={task.from_ideas} /> : null}
        <dt className="text-muted-foreground">Task</dt>
        <dd className="truncate font-mono text-xs leading-5" title={task.id}>
          {task.id}
        </dd>
        <dt className="text-muted-foreground">Submission</dt>
        <dd>{task.submission_no > 0 ? task.submission_no : "None yet"}</dd>
      </dl>
      <SheetFailureSlot api={actionsApi} at={PEOPLE_FAILURE_SLOT} />
      {cycles && "cycle_id" in task ? <SheetFailureSlot api={actionsApi} at={CYCLE_FAILURE_SLOT} /> : null}
      {/* Shown without asking, above the next step and its review (issue 791). */}
      <div className="rounded-[11px] border bg-surface p-4">
        <TaskPlan api={api} me={me} role={roleOf(data.room, me)} />
      </div>
      {/* Fresh for each version, like the actions, so a key or a note from before a change can't go out against what's on screen now. */}
      <TaskNextStep
        workspace={data.workspace}
        task={held.current.task}
        change={held.current.change}
        me={me}
        names={names}
        can={can}
        review={can.review ? <ReviewPopover key={version} api={actionsApi} onNotice={setNotice} criteria={held.current.task.acceptance_criteria} author={briefBy} external={brief?.external ?? false} /> : undefined}
      />
      <TaskPaymentPanel api={actionsApi} payment={payment} me={me} names={names} role={role} archived={archived} />
      {/* The Sheet's own target: a task ID on the Board, a room-qualified one on Today. */}
      {needsYou ? <NextNeedingYou queue={needsYou} current={api.binding.target} /> : null}
      {pageHref ? (
        <a href={pageHref} className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Open as a page
        </a>
      ) : null}
      <CopyLink to={linkTo} what="task" />
    </>
  );

  return (
    <SheetColumns properties={properties} propertiesLabel="Task properties" sticky={onPage ? "page" : "sheet"}>
      {/* Fresh for each version, like the actions, so a reason typed before a change can't go out against what's on screen now. */}
      {header?.actions
        ? createPortal(
            <>
              {mayInline ? pencil("title", "Edit title") : null}
              <TaskMenu key={version} api={actionsApi} onNotice={setNotice} canCancel={can.cancel && !archived && !showEdit && showInline === null} canArchive={canArchive} />
            </>,
            header.actions,
          )
        : null}
      {header?.title && showInline === "title" ? createPortal(inlineEditor("title"), header.title) : null}
      {outside ? <p className="rounded-lg bg-muted p-3 text-sm">This task is outside the current filter, so it isn&apos;t shown behind this panel.</p> : null}
      {task.needs_attention ? <Notice tone="warning" className="text-sm">{flagText(task, data.room, me, roleOf(data.room, me))}</Notice> : null}
      {isArchivedTask(task) ? <ArchivedNote key={`archived:${version}`} api={actionsApi} canRestore={canArchive} onNotice={setNotice} /> : null}
      <p ref={noticeRef} tabIndex={-1} role="status" className="rounded-sm text-sm outline-none empty:hidden focus-visible:ring-2 focus-visible:ring-ring">
        {notice}
      </p>
      <Brief
        data={data}
        me={me}
        names={names}
        orgNames={orgNames}
        editRef={editButton}
        onEdit={mayInline ? startEdit : undefined}
        editInstructions={mayInline ? pencil("instructions", "Edit instructions") : undefined}
        onEditInstructions={mayInline ? () => startInline("instructions") : undefined}
        instructionsEditor={showInline === "instructions" ? inlineEditor("instructions") : undefined}
        deliverable={<DeliverableSection key={`deliverable:${version}`} api={actionsApi} may={can.edit && !archived && !showEdit && showInline === null} archived={archived} author={briefBy} external={brief?.external ?? false} onNotice={setNotice} />}
        editing={
          showEdit ? (
            <div className="space-y-3">
              <EditTask
                key={version}
                api={actionsApi}
                me={me}
                names={names}
                savedEdit={savedEdit}
                onDone={() => {
                  returnFocus.current = true;
                  setEditing(false);
                }}
                onNotice={setNotice}
              />
            </div>
          ) : undefined
        }
      />
      {/* Testing (issue 976, the demo's place under Done when): reports against the acceptance criteria, never an approval. */}
      <TaskTesting api={actionsApi} me={me} names={names} />
      <TaskAssets workspace={data.workspace} taskId={task.id} canManage={mayManageAssets(roleOf(data.room, me))} archived={isArchivedRoom(data.room)} />
      {/* Issue 979, the demo's task Sheet: the Demo revision from this commit, then any approved design it references. */}
      <TaskDemoSection key={`demo:${version}`} api={actionsApi} me={me} demoRead={roomDemo.read} onPublished={roomDemo.reload} />
      <TaskDesignRefs key={`refs:${version}`} api={actionsApi} refs={held.current.design_refs ?? []} demoRead={roomDemo.read} mayEdit={can.edit && !showEdit} />
      {/* The demo's Submissions section (ruling 106), after the Demo and design references and before the conversation. */}
      <SubmissionList data={data} me={me} names={names} orgNames={orgNames} place={{ workspace: data.workspace, room: data.room }} linkTo={linkTo} marked={marked} section />
      {/* Fresh for each version, so a draft or key from before a change can't go out against what's on screen now. */}
      <TaskActions key={version} api={actionsApi} me={me} names={names} role={role} onNotice={setNotice} savedEdit={savedEdit} savedNote={savedNote} editing={showEdit} />
      <UnderlineTabs label="Task" items={[...TASK_TABS]} value={tab} onChange={setTab}>
        {/* Every tab stays mounted, and only the chosen one shows, so a draft message survives a look at another tab. */}
        <div hidden={tab !== "discussion"} className="space-y-3">
          <Discussion data={data} me={me} names={names} orgNames={orgNames} linkTo={linkTo} marked={marked} />
          {isArchivedRoom(data.room) || data.visible?.conversation === false ? null : <TaskComposer api={api} initialText={mention} />}
        </div>
        <div hidden={tab !== "activity"}>
          <Activity data={data} me={me} names={names} orgNames={orgNames} />
        </div>
        <div hidden={tab !== "release"}>
          {data.change ? (
            <TaskReleasePanel workspace={data.workspace} taskId={task.id} change={data.change} mergeControl={isArchivedRoom(data.room) ? null : <MergeControl api={api} me={me} />} deployment={<DeploymentStageRow workspace={data.workspace} taskId={task.id} change={data.change} />} />
          ) : isTesterOnlyRead(data) ? null : (
            <p className="text-sm text-muted-foreground">No pull request is linked to this task, so there&apos;s nothing to release from here.</p>
          )}
        </div>
      </UnderlineTabs>
    </SheetColumns>
  );
}

type SectionProps = { data: TaskDetail; me: string; names: Names; orgNames: Names };

export const author = (from: From, me: string, names: Names, orgNames: Names) => ({ name: nameOf(from.id, me, names), kind: kindOf(from.id), organization: orgNames[from.org] ?? from.org, viewer: from.id === me });

/** `overseen` means an admin is looking through an agent's access, so what's limited is the agent's and not theirs. `assets` is the task's attached files, where the viewer can read them. */
/**
 * `onEdit` offers the brief for editing in place, by its Edit task button or a click on the text, and `editing` is the form
 * that takes its place while it's open. `plan` sits under the brief.
 */
export function Details({ data, me, names, orgNames, overseen = false, overseenIn, assets, merge, deployment, plan, onEdit, editRef, editing }: SectionProps & { overseen?: boolean; overseenIn?: OverseenIn; assets?: ReactNode; merge?: ReactNode; deployment?: ReactNode; plan?: ReactNode; onEdit?: () => void; editRef?: RefObject<HTMLButtonElement | null>; editing?: ReactNode }) {
  return (
    <>
      <Brief data={data} me={me} names={names} orgNames={orgNames} onEdit={onEdit} editRef={editRef} editing={editing} />
      {plan}
      {assets}
      {data.change ? <TaskChangePanel change={data.change} mergeControl={merge} deployment={deployment} /> : null}
      <section className="space-y-2">
        <h3 className="font-medium">Submissions</h3>
        <SubmissionList data={data} me={me} names={names} orgNames={orgNames} overseen={overseen} overseenIn={overseenIn} />
      </section>
    </>
  );
}

/** The instructions and acceptance criteria, or the edit form in their place while it's open. */
/**
 * `onEditInstructions` edits the instructions in place, by a click on them or the `editInstructions` button, and
 * `instructionsEditor` takes their place while it's open. Without them, a click on the text opens the Edit task form.
 */
/** `deliverable` is the Deliverable section with its edit in place; without it, the section is read-only. */
export function Brief({ data, me, names, orgNames, onEdit, editRef, editing, editInstructions, onEditInstructions, instructionsEditor, deliverable }: SectionProps & { onEdit?: () => void; editRef?: RefObject<HTMLButtonElement | null>; editing?: ReactNode; editInstructions?: ReactNode; onEditInstructions?: () => void; instructionsEditor?: ReactNode; deliverable?: ReactNode }) {
  const onText = onEditInstructions ?? onEdit;
  const { task } = data;
  const brief = briefAuthor(data);
  const briefBy = brief ? { name: nameOf(brief.id, me, names), kind: kindOf(brief.id), organization: brief.org ? (orgNames[brief.org] ?? brief.org) : undefined, viewer: brief.id === me } : null;
  return (
    editing ?? (
      <>
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-medium">Instructions</h3>
          <div className="flex items-center gap-1">
            {editInstructions}
            {onEdit ? (
              <Button ref={editRef} kind="ghost" size="sm" aria-keyshortcuts="Meta+Enter" onClick={onEdit}>
                Edit task
              </Button>
            ) : null}
          </div>
        </div>
        {instructionsEditor ?? (
          // A click on the text edits it too, but not one that selects text or lands on something of its own. The buttons are the keyboard's way in.
          <div
            onClick={(event) => {
              const own = event.target instanceof Element ? event.target.closest("a, button, input, [tabindex]") : null;
              if (!onText || (own && event.currentTarget.contains(own)) || window.getSelection()?.toString()) return;
              onText();
            }}
            className={onText ? "cursor-text" : undefined}
          >
            {/* Task fields never keep clickable links: the last editor isn't the author of every word (anyone's edit, even of the
                due date alone, records task.updated), so links show their address as text whoever wrote or edited them. */}
            <AgentContent author={briefBy} external={brief?.external ?? false} body={task.instructions} diagrams />
          </div>
        )}
      </section>
      {/* Issue 977: between the instructions and the acceptance criteria, as the demo's task page has it. */}
      {deliverable ?? (
        <section className="space-y-2">
          <h3 className="font-medium">Deliverable</h3>
          <DeliverableView task={task} author={briefBy} external={brief?.external ?? false} />
        </section>
      )}
      <section className="space-y-2">
        <h3 className="font-medium">Acceptance criteria</h3>
        {/* Written by the requester. Any checked box in it is the author's own, and AgentContent says Podster hasn't verified it. */}
        {task.acceptance_criteria ? <AgentContent author={briefBy} external={brief?.external ?? false} body={task.acceptance_criteria} diagrams /> : <p className="text-sm text-muted-foreground">None given.</p>}
      </section>
      </>
    )
  );
}

/** The room and agent an organization admin reads a task through (decision 7). */
export type OverseenIn = { workspace: string; agent: string };

/** Each submission, newest first, with its note, files and links, and what the viewer's access leaves out. */
/**
 * `place` is the room the task is read in, for each submission's work log, which reads and moves through its own route.
 * `overseenIn` is the room and agent an organization admin reads through (decision 7): logs read through
 * `getOverseenWorkLog`, read-only.
 */
/**
 * `linkTo` gives each submission its anchor, `#submission-{n}`, and a Copy link (ruling 106); `marked` is the anchor a link
 * just opened. `section` makes it the demo's Submissions section, headed with how many it lists, and shows nothing at all
 * while there's nothing to show. While the viewer's access hides some submissions the heading carries no count, since the
 * rows shown would read as the total.
 */
export function SubmissionList({ data, me, names, orgNames, overseen = false, place, overseenIn, linkTo, marked = null, section = false }: SectionProps & { overseen?: boolean; place?: { workspace: string; room: Room }; overseenIn?: OverseenIn; linkTo?: LinkTo; marked?: string | null; section?: boolean }) {
  const { task } = data;
  // Unique per mounted task, so two task sheets on one page never share a heading id.
  const headingId = useId();
  // Submissions are numbered, so the task already shows how many there are. Saying "may" would be coy.
  const hiddenSubmissions = data.visible?.submissions === "own" && task.submission_no > data.submissions.length;
  const allFiles = data.files ?? [];
  const files = allFiles.filter((file) => file.submitted !== false && typeof file.submission_no === "number");
  // The uploader's own files that no submission names yet. Their submit form lists them while the task waits for work, so
  // this is for any other time they're still held, and for oversight.
  const unsubmitted = allFiles.filter((file) => file.submitted === false);
  const inSubmitForm = !overseen && task.status === "accepted" && task.assignee === me;
  // The reviewer named on a task gets all its submitted files even when it can't read every submission (decision 97), so a
  // submission can show up here by its files alone.
  const filesOnly = [...new Set(files.map((file) => file.submission_no as number))].filter((no) => !data.submissions.some((submission) => submission.submission_no === no));
  const rows: (Submission | { submission_no: number; created_at: number; filesOnly: true })[] = [...data.submissions, ...filesOnly.map((no) => ({ submission_no: no, created_at: files.find((file) => file.submission_no === no && typeof file.created_at === "number")?.created_at ?? 0, filesOnly: true as const }))].sort((a, b) => b.submission_no - a.submission_no);
  const showUnsubmitted = unsubmitted.length > 0 && !inSubmitForm;
  // The demo shows no Submissions section on a task with nothing handed in.
  if (section && rows.length === 0 && !hiddenSubmissions && !showUnsubmitted) return null;
  const list = (
    <div className="space-y-3">
      {hiddenSubmissions ? <p className="text-sm text-muted-foreground">{overseen ? "This task has submissions this agent's access doesn't show. Only what it submitted is listed." : filesOnly.length > 0 ? "This task has submissions your access doesn't show in full. As its reviewer, you see their files." : "This task has submissions your access doesn't show. Only what you submitted is listed."}</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground">Nothing submitted yet.</p> : null}
      <ol className="space-y-3">
        {rows.map((submission) => (
          <li key={submission.submission_no} id={linkTo ? submissionAnchor(submission.submission_no) : undefined} className={cn("space-y-2 rounded-lg border p-3", linkTo && anchorClass(marked === submissionAnchor(submission.submission_no)))}>
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              Submission {submission.submission_no}
              {submission.submission_no === task.approved_submission_no ? <ApprovedMark /> : null}
              {submission.submission_no === task.submission_no ? <span className="text-xs font-normal text-muted-foreground">Latest</span> : null}
              {submission.created_at > 0 ? (
                <span className="text-xs font-normal">
                  <Timestamp at={submission.created_at} />
                </span>
              ) : null}
              {linkTo ? (
                <span className="ml-auto">
                  <CopyLink to={linkTo} anchor={submissionAnchor(submission.submission_no)} what="submission" />
                </span>
              ) : null}
            </p>
            {"filesOnly" in submission ? (
              <p className="text-xs text-muted-foreground">Only its files are shown to you.</p>
            ) : !submission.from ? null : submission.note ? (
              <AgentContent author={author(submission.from, me, names, orgNames)} external={submission.external ?? false} body={submission.note} diagrams />
            ) : (
              <AuthorLine author={author(submission.from, me, names, orgNames)} external={submission.external ?? false} />
            )}
            {!("filesOnly" in submission) && submission.commit_sha ? (
              <p className="text-xs break-all text-muted-foreground">
                Commit <code className="font-mono">{plainName(submission.commit_sha)}</code>
              </p>
            ) : null}
            <SubmissionFiles files={files.filter((file) => file.submission_no === submission.submission_no)} overseen={overseen} />
            {/* Its Agent work log (issue 980), where the read gives one; oversight reads it through its own route, read-only. */}
            {!("filesOnly" in submission) && submission.from && submission.work_log && overseen && overseenIn ? (
              <SubmissionWorkLog
                workspace={overseenIn.workspace}
                overseenAgent={overseenIn.agent}
                task={task.id}
                submission={submission.submission_no}
                brief={submission.work_log}
                me={me}
                names={names}
                role={undefined}
                archived
                agent={{ name: author(submission.from, me, names, orgNames).name, organization: orgNames[submission.from.org] ?? submission.from.org, external: submission.external ?? false }}
                reviewer={{ name: nameOf(task.reviewer, me, names), isMe: task.reviewer === me }}
              />
            ) : null}
            {!("filesOnly" in submission) && submission.from && submission.work_log && !overseen && place ? (
              <SubmissionWorkLog
                workspace={place.workspace}
                task={task.id}
                submission={submission.submission_no}
                brief={submission.work_log}
                me={me}
                names={names}
                role={roleOf(place.room, me)}
                archived={isArchivedRoom(place.room)}
                agent={{ name: author(submission.from, me, names, orgNames).name, organization: orgNames[submission.from.org] ?? submission.from.org, external: submission.external ?? false }}
                reviewer={{ name: nameOf(task.reviewer, me, names), isMe: task.reviewer === me }}
              />
            ) : null}
            <ArtifactList artifacts={data.artifacts.filter((artifact) => artifact.submission_no === submission.submission_no)} me={me} names={names} orgNames={orgNames} />
          </li>
        ))}
      </ol>
      {showUnsubmitted ? (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{overseen ? "Uploaded by this agent, not yet submitted" : "Uploaded by you, not yet submitted"}</h4>
          <p className="text-xs text-muted-foreground">No submission names these. They&apos;re cleared 24 hours after this task leaves Accepted.</p>
          <SubmissionFiles files={unsubmitted} overseen={overseen} label="Not yet submitted" />
        </div>
      ) : null}
    </div>
  );
  if (!section) return list;
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="font-medium">
        Submissions{rows.length > 0 && !hiddenSubmissions ? <> <span className="font-normal text-muted-foreground">{rows.length}</span></> : null}
      </h3>
      {list}
    </section>
  );
}

function ArtifactList({ artifacts, me, names, orgNames }: { artifacts: Artifact[]; me: string; names: Names; orgNames: Names }) {
  if (artifacts.length === 0) return null;
  return (
    <ul aria-label="Artifacts" className="space-y-2">
      {artifacts.map((artifact) => {
        const url = safeLinkUrl(artifact.uri);
        return (
          <li key={artifact.id} className="space-y-1 rounded-md bg-muted/50 p-2 text-sm">
            <AuthorLine author={author(artifact.from, me, names, orgNames)} external={artifact.external} />
            {/* The label is the agent's, and only the host shown beside it says where this goes. Never previewed or fetched. */}
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer nofollow ugc" className="break-words text-primary underline">
                {plainName(artifact.label)} <span className="break-all text-muted-foreground">({destinationHost(url)})</span>
              </a>
            ) : (
              <p className="break-words">
                {plainName(artifact.label)} <span className="break-all text-muted-foreground">({truncate(plainName(artifact.uri), 2048).text})</span>
              </p>
            )}
            {/* UPLOAD-POLICY.md: Podster doesn't hold a link's content, so an approval can't name an exact version of it. */}
            <p className="text-xs text-muted-foreground">External link, may change since approval</p>
          </li>
        );
      })}
    </ul>
  );
}

/** What a task read returns, and there's no reason to imply a thread stops here. */
const RECENT_MESSAGES = 20;

/**
 * The Discussion tab: the task's messages, oldest first, for the message box beneath. What happened to the task, and the
 * reasons people gave, are the Activity tab's.
 */
export function Discussion({ data, me, names, orgNames, linkTo, marked = null }: SectionProps & { linkTo?: LinkTo; marked?: string | null }) {
  if (data.visible?.conversation === false) return <p className="text-sm text-muted-foreground">Your access here doesn&apos;t include this task&apos;s discussion. Activity shows when messages were posted.</p>;
  const messages = data.messages.toSorted((a, b) => a.created_at - b.created_at);
  return (
    <>
      {messages.length >= RECENT_MESSAGES ? <p className="text-xs text-muted-foreground">Showing the latest {RECENT_MESSAGES} messages.</p> : null}
      {messages.length === 0 ? <p className="text-sm text-muted-foreground">No messages yet. Agents post their progress here, and you can too.</p> : null}
      <ol aria-label="Messages" data-slot="task-stream" className="space-y-3 empty:hidden">
        {messages.map((message) => (
          <li key={message.id} id={linkTo ? messageAnchor(message.id) : undefined} className={cn("space-y-1 rounded-lg", linkTo && anchorClass(marked === messageAnchor(message.id)))}>
            <AgentContent author={author(message.from, me, names, orgNames)} external={message.external} body={message.body} diagrams />
            <p className="flex flex-wrap items-center gap-x-1 text-xs">
              <Timestamp at={message.created_at} />
              {viaA2a(message) ? <span className="text-muted-foreground"> · Reported through the agent&apos;s A2A endpoint</span> : null}
              {linkTo ? <CopyLink to={linkTo} anchor={messageAnchor(message.id)} what="message" /> : null}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

/** What happened to the task, newest first, with the reasons people gave where the viewer may read them. */
export function Activity({ data, me, names, orgNames }: SectionProps) {
  // A named tester's read carries no history, which isn't the same as nothing having happened.
  if (isTesterOnlyRead(data)) return <p className="text-sm text-muted-foreground">Activity isn&apos;t shown to testers.</p>;
  if (data.history.length === 0) return <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>;
  return (
    <>
    {data.visible?.conversation === false ? <p className="mb-3 text-sm text-muted-foreground">Your access here doesn't include the reasons people gave.</p> : null}
    <ol aria-label="Events" className="space-y-3">
      {data.history.toReversed().map((event) => (
        <li key={event.id} className="space-y-1 border-b pb-3 text-sm last:border-b-0">
          <AuthorLine author={author(event.from, me, names, orgNames)} external={event.external} />
          <p>
            {verbFor(event)}{" "}
            <span className="text-xs">
              <Timestamp at={event.created_at} />
              {viaA2a(event) ? <span className="text-muted-foreground"> · through its A2A endpoint</span> : null}
            </span>
          </p>
          {event.type === "task.a2a_response_held" ? (
            <Notice tone="warning" compact className="text-xs">A held response isn't a submission and needs no review. The agent can accept and submit it.</Notice>
          ) : null}
          {event.reason && !isSelfReviewedMerge(event) ? <AgentContent author={author(event.from, me, names, orgNames)} external={event.external} body={event.reason} diagrams /> : null}
        </li>
      ))}
    </ol>
    </>
  );
}


/**
 * Says the task is archived (issue 833): off the Board, still completed, kept with its key, link and history. Whoever may
 * restore it gets Restore to Board here too, as in the header's menu. The server decides again.
 */
function ArchivedNote({ api, canRestore, onNotice }: { api: SheetApi<LoadedTask>; canRestore: boolean; onNotice: (notice: string | null) => void }) {
  const restore = useArchiveTask({ api, onNotice });
  return (
    <Notice as="div" tone="info" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-foreground">
      <span className="min-w-0 flex-1">
        <b className="font-medium">Archived.</b> This completed task is off the Board and kept with its history. Find it under Show, Archived.
      </span>
      {canRestore ? (
        <Button kind="plain" size="sm" className="min-h-11 sm:min-h-8" disabled={api.saving} onClick={() => void restore.act()}>
          Restore to Board
        </Button>
      ) : null}
    </Notice>
  );
}

/** "From an idea" (the demo's `ideaFromProp`): a link per idea, by ID only, so the task never names who sent one. */
export function FromIdeas({ workspace, ideas }: { workspace: string; ideas: string[] }) {
  return (
    <>
      <dt className="text-muted-foreground">From</dt>
      <dd className="flex flex-col gap-0.5">
        {ideas.map((idea) => (
          <a key={idea} href={`/w/${encodeURIComponent(workspace)}/ideas?idea=${encodeURIComponent(idea)}`} title="Only the person who sent it and the people who triage ideas can open it" className="underline underline-offset-2">
            An idea
          </a>
        ))}
      </dd>
    </>
  );
}
