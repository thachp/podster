"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useId, useState } from "react";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { clientQuery } from "@/lib/gateway/client";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { Timestamp } from "./task-bits";
import { nameOf, type Names } from "./task-model";
import {
  checksLine,
  editBody,
  excerptsOf,
  explainWorkLog,
  hiddenNote,
  isEdited,
  itemCount,
  itemProblem,
  LISTS,
  logPath,
  lostControl,
  MAX_ITEM_CHARS,
  observedRows,
  offers,
  overseenLogPath,
  OPTIONAL_NOTE,
  plainExcerpt,
  SOURCE_TEXT,
  summaryOf,
  withItem,
  withoutExcerpt,
  withoutItem,
  type ListKey,
  type ObservedPart,
  type Reported,
  type WorkLog,
  type WorkLogBrief,
} from "./work-log-model";

const explain = (code: string, status: number) => explainWorkLog(code) ?? explainRefusal(code, status);

/** The task's reviewer, by name, and whether that's the viewer, so sentences say "you see" rather than "You sees". */
export type Reviewer = { name: string; isMe: boolean };
const sees = (reviewer: Reviewer) => (reviewer.isMe ? "you see" : `${reviewer.name} sees`);
const knows = (reviewer: Reviewer) => (reviewer.isMe ? "you don't know" : `${reviewer.name} doesn't know`);

type Agent = { name: string; organization?: string; external: boolean };

type Props = {
  workspace: string;
  task: string;
  submission: number;
  brief: WorkLogBrief;
  me: string;
  names: Names;
  /** The viewer's role in the room. Who may move a log comes from the read's `you`, which the room computes. */
  role: string | undefined;
  archived: boolean;
  /** Set when an organization admin reads through this agent's access (decision 7): the log reads through
   * `getOverseenWorkLog`, and nothing is offered. */
  overseenAgent?: string;
  /** The agent that made the submission, for the author line on what it says. */
  agent: Agent;
  reviewer: Reviewer;
};

/** The controller's "Review work log" page for a task's latest submission (the demo's `#k-wlog`). */
export const reviewHref = (workspace: string, task: string) => `/w/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}/work-log`;

/**
 * A submission's Agent work log on the task (issue 980): the demo's "Agent work log" block on the review panel, read-only.
 * Its parts stay labelled and apart: Podster's record, what Runner reported, and what the agent says, which is the agent's
 * text, shown as plain lines and never as markup or a link. "Not provided" when there's no log. The room's owner or a human
 * admin may remove a shared log here; the person who controls the agent is pointed to its review page.
 */
export function SubmissionWorkLog(props: Props) {
  const { brief } = props;
  if (brief.state === "none") {
    return (
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Agent work log</span> · Not provided
      </p>
    );
  }
  return <LoadedWorkLog {...props} />;
}

/** Reads a log, and reads it again after a move. `gone` is a 404: no log, or none this viewer may read now. */
function useWorkLog(path: string | null) {
  const [log, setLog] = useState<WorkLog | null>(null);
  const [failed, setFailed] = useState(false);
  const [gone, setGone] = useState(false);
  const load = useCallback(async () => {
    if (!path) return;
    const read = await clientQuery<WorkLog>(path);
    if (read.ok) {
      setLog(read.data);
      setFailed(false);
      setGone(false);
    } else {
      setLog(null);
      setGone(read.status === 404);
      setFailed(read.status !== 404);
    }
  }, [path]);
  return { log, failed, gone, load };
}

function LoadedWorkLog({ workspace, task, submission, brief, me, names, archived, agent, reviewer, overseenAgent }: Props) {
  const path = overseenAgent ? overseenLogPath(workspace, overseenAgent, task, submission) : logPath(workspace, task, submission);
  const { log, failed, gone, load } = useWorkLog(path);
  useEffect(() => {
    void load();
  }, [load, brief.state]);
  return (
    <details className="rounded-md border p-3 text-sm" open={brief.state === "draft" || brief.state === "shared"}>
      <summary className="cursor-pointer font-medium">
        Agent work log <span className="font-normal text-muted-foreground">· {summaryOf(log ? { state: log.state, source: log.source } : gone ? { state: "none", source: null } : brief)}</span>
      </summary>
      <div className="mt-3 space-y-3">
        {failed ? <Notice tone="error">We couldn&apos;t read this work log. Refresh to try again.</Notice> : null}
        {gone ? <p className="text-muted-foreground">Not provided. There&apos;s no work log here for you to read now.</p> : null}
        {log ? <TaskBlock log={log} me={me} names={names} archived={archived || Boolean(overseenAgent)} agent={agent} reviewer={reviewer} path={path} pageHref={reviewHref(workspace, task)} onMoved={load} /> : failed || gone ? null : <p className="text-muted-foreground">Loading…</p>}
      </div>
    </details>
  );
}

/** A command on a log, through `useCommands`: after an unknown outcome Try again resends the same key. */
function useLogCommands(path: string, version: number, onMoved: () => Promise<void>) {
  const commands = useCommands(null);
  const after = {
    explain,
    onDone: (outcome: { kind: string }) => {
      if (outcome.kind === "conflict") void onMoved();
    },
    focus: true,
  };
  const move = (verb: "share" | "omit" | "withdraw" | "remove", success: string, done?: () => void) =>
    commands.send(`${path}/${verb}`, { version }, success, {
      ...after,
      conflict: "This work log changed while you were looking. Nothing was saved; it's shown again as it is now.",
      onOk: () => {
        done?.();
        void onMoved();
      },
    });
  // An edit replaces the whole log, excerpts included (ruling 115), so it always carries the excerpts that stay.
  const save = (reported: Reported, excerpts: string[], success: string, done?: () => void) =>
    commands.send(path, editBody(version, reported, excerpts), success, {
      ...after,
      method: "PUT",
      conflict: "This work log changed while you were looking. Your change isn't saved; it's shown again as it is now.",
      onOk: () => {
        done?.();
        void onMoved();
      },
    });
  return { commands, move, save };
}

type BlockProps = { log: WorkLog; me: string; names: Names; archived: boolean; agent: Agent; reviewer: Reviewer; path: string; pageHref: string; onMoved: () => Promise<void> };

/**
 * On the task: the log, read-only, with Remove for the room's owner or a human admin, a link for its controller, and
 * Withdraw for an admin of the agent's organization once someone else controls the agent (ruling 75). The read's `you`
 * says which; the room decides again on every send.
 */
function TaskBlock({ log, me, names, archived, agent, reviewer, path, pageHref, onMoved }: BlockProps) {
  const { commands, move } = useLogCommands(path, log.version, onMoved);
  const [asking, setAsking] = useState<"remove" | "withdraw" | null>(null);
  const offered = offers(log, archived);
  // Whoever shared it withdraws on the review page; anyone else offered Withdraw is the agent's organization admin.
  const sharedByMe = log.shared_by === me;
  if (log.state !== "draft" && log.state !== "shared") {
    return (
      <div className="space-y-2">
        <EndedLine log={log} me={me} names={names} reviewer={reviewer} />
        <CommandNotice commands={commands} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {offered.review || (offered.withdraw && sharedByMe) ? (
        <p>
          <Link href={pageHref} className="font-medium text-primary underline">
            {offered.review ? "Review work log" : "Open the work log page"}
          </Link>{" "}
          <span className="text-muted-foreground">{offered.review ? "Only you and the agent can see this draft." : "You shared it, and can withdraw it there."}</span>
        </p>
      ) : null}
      {lostControl(log) ? <p className="text-muted-foreground">You no longer control {agent.name}, so you can&apos;t change, share or leave out this draft. Nobody else can see it.</p> : null}
      <LogParts log={log} reported={log.reported} me={me} names={names} agent={agent} />
      {asking === "remove" ? (
        <Confirm title="Remove this work log?" text="What it says is erased now, for everyone. A line saying you removed it stays. The submission and your review don't change." confirm="Remove" onConfirm={() => void move("remove", "Removed. What it said is erased.", () => setAsking(null))} onCancel={() => setAsking(null)} />
      ) : asking === "withdraw" ? (
        <Confirm title="Withdraw this work log?" text={`What it says is erased now, for everyone who reads the submission. A line saying you withdrew it stays. ${log.shared_by ? nameOf(log.shared_by, me, names) : "Its owner"} and the reviewer are told. The submission doesn't change.`} confirm="Withdraw and erase" onConfirm={() => void move("withdraw", "Withdrawn. What it said is erased.", () => setAsking(null))} onCancel={() => setAsking(null)} />
      ) : offered.remove || (offered.withdraw && !sharedByMe) ? (
        <div className="space-y-2">
          {offered.withdraw && !sharedByMe ? <p className="text-muted-foreground">{log.shared_by ? nameOf(log.shared_by, me, names) : "Its owner"} no longer controls {agent.name}. As an admin of its organization, you can take its shared log back.</p> : null}
          <div className="flex flex-wrap gap-2">
            {offered.withdraw && !sharedByMe ? (
              <Button kind="ghost" size="sm" onClick={() => setAsking("withdraw")}>
                Withdraw…
              </Button>
            ) : null}
            {offered.remove ? (
              <Button kind="ghost" size="sm" onClick={() => setAsking("remove")}>
                Remove…
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {log.state === "shared" ? <p className="text-xs text-muted-foreground">{OPTIONAL_NOTE}</p> : null}
      <CommandNotice commands={commands} />
    </div>
  );
}

/** Who ended a log and when, for one that holds nothing any more. */
function EndedLine({ log, me, names, reviewer }: { log: WorkLog; me: string; names: Names; reviewer: Reviewer }) {
  const who = log.ended_by ? nameOf(log.ended_by, me, names) : "Someone";
  const line =
    log.state === "withdrawn"
      ? // Its controller shared it; anyone else who withdrew it is an admin of the agent's organization (ruling 75).
        log.ended_by && log.shared_by && log.ended_by !== log.shared_by
        ? `Withdrawn by ${who}, an admin of the agent's organization. What it said is erased.`
        : `Withdrawn by its owner, ${who}. What it said is erased.`
      : log.state === "removed"
        ? `Removed by ${who}. What it said is erased.`
        : `Not shared: ${who === "You" ? "you" : who} left it out. ${reviewer.isMe ? "You see" : `${reviewer.name} sees`} "Not provided", and the submission is unchanged.`;
  return (
    <p className="text-muted-foreground">
      {line} {log.ended_at ? <Timestamp at={log.ended_at} /> : null}
    </p>
  );
}

/** The demo's `wlogView`: the source's fixed words and the three labelled parts, never merged. Read-only. */
function LogParts({ log, reported, me, names, agent, edited = log.edited, excerpts = excerptsOf(log) }: { log: WorkLog; reported: Reported | null; me: string; names: Names; agent: Agent; edited?: WorkLog["edited"]; excerpts?: string[] }) {
  const lists = reported ?? { instructions: [], choices: [], checked: [], unverified: [] };
  // Only the controller edits, and only the controller shares: a shared log's editor is who shared it, a draft's is the
  // viewer, its controller. Named as others will see it, as the demo's "· edited by Sam".
  const editorId = log.shared_by ?? me;
  const editor = names[editorId] ? plainName(names[editorId]) : "its owner";
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">{SOURCE_TEXT[log.source]}</p>
      <RecordedPart log={log} me={me} names={names} />
      <Part title={log.source === "runner" ? "Reported by Runner on its owner's machine" : "Reported by Runner"} sub={log.source === "runner" ? "What Runner says it saw. Podster knows the agent is paired through Runner, but can't prove what Runner wrote." : "Only for agents paired through Runner."}>
        {log.observed ? <ObservedRows observed={log.observed} /> : <p className="text-muted-foreground">None. This agent isn&apos;t paired through Runner.</p>}
      </Part>
      <Part title="The agent says" sub="Its own account, not checked by Podster.">
        <AuthorLine author={{ name: agent.name, kind: "agent", organization: agent.organization }} external={agent.external} />
        {LISTS.map((list) => (
          <div key={list.key} className="space-y-1">
            <p className="text-xs text-muted-foreground">{list.label}</p>
            {lists[list.key].length === 0 ? (
              <p className="text-muted-foreground">Nothing given.</p>
            ) : (
              <ul className="space-y-1">
                {lists[list.key].map((item, index) => (
                  // The agent's words: one plain line, never markup, never a link.
                  <li key={index} className="break-words">
                    {plainLine(item)}
                    {isEdited(edited, list.key, index) ? <span className="text-xs text-muted-foreground"> · edited by {editor}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </Part>
      {excerpts.length > 0 ? (
        // The editor named here is always the agent's controller: only the controller shares a log with excerpts, since
        // share without review never applies to one, so an agent can't share it itself. A draft isn't shared yet, so it
        // doesn't say it was reviewed.
        <Part title="Prompt excerpts" sub={log.state === "draft" ? `What ${editor} told the agent.` : `What ${editor} told the agent. Each was reviewed before sharing.`}>
          <ul className="list-disc space-y-1 pl-5">
            {excerpts.map((excerpt, index) => (
              // A person's words, quoted by the agent: plain text with its line breaks, never markup, never a link.
              <li key={index} className="whitespace-pre-wrap break-words">
                {plainExcerpt(excerpt)}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </div>
  );
}

/**
 * Runner's part (ruling 104), as the demo lays it out. What Runner reported from its owner's machine: every value is plain
 * text, never markup or a link, and hosts off the allow-list are only counted.
 */
function ObservedRows({ observed }: { observed: ObservedPart }) {
  return (
    <dl className="grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
      <dt className="text-muted-foreground">Run</dt>
      <dd>
        <Timestamp at={observed.run_started_at} /> to <Timestamp at={observed.run_ended_at} />
      </dd>
      {observedRows(observed).map(([label, text]) => (
        <Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words [overflow-wrap:anywhere]">{plainLine(text)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** Podster's own record of the submission, from the log's read, which derives it; never anything a client sent. */
function RecordedPart({ log, me, names }: { log: WorkLog; me: string; names: Names }) {
  const { recorded } = log;
  return (
    <Part title="Recorded by Podster" sub="From Podster's own records. No one sends this part.">
      <dl className="grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Submission</dt>
        <dd>{recorded.submission_no}</dd>
        <dt className="text-muted-foreground">Submitted by</dt>
        <dd className="break-words">{nameOf(recorded.submitted_by.id, me, names)}</dd>
        <dt className="text-muted-foreground">Submitted</dt>
        <dd>
          <Timestamp at={recorded.submitted_at} />
        </dd>
        <dt className="text-muted-foreground">Commit</dt>
        <dd className="break-all">{recorded.commit_sha ? <code className="font-mono">{plainName(recorded.commit_sha.slice(0, 12))}</code> : recorded.no_code ? "None: a notes task" : "None"}</dd>
        {/* As Podster last observed them for this commit, from the read; never asked of GitHub here. */}
        <dt className="text-muted-foreground">Checks</dt>
        <dd>
          {checksLine(recorded.no_code, recorded.checks)}
          {!recorded.no_code && recorded.checks ? (
            <span className="text-muted-foreground">
              {" "}
              · <Timestamp at={recorded.checks.observed_at} />
            </span>
          ) : null}
        </dd>
        <dt className="text-muted-foreground">Connected</dt>
        <dd>{recorded.connection === "runner" ? "Paired through Podster Runner" : "An MCP client"}</dd>
      </dl>
    </Part>
  );
}

function Part({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded-md border p-3">
      <div>
        <h4 className="text-sm font-semibold">{title}</h4>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
      {children}
    </section>
  );
}

function ItemEditor({ text, onChange, onSave, onCancel }: { text: string; onChange: (text: string) => void; onSave: () => void; onCancel: () => void }) {
  const id = useId();
  const problem = itemProblem(text);
  return (
    <div className="space-y-1">
      <label htmlFor={`${id}-item`} className="text-xs text-muted-foreground">
        Edit this item · up to {MAX_ITEM_CHARS} characters
      </label>
      <textarea id={`${id}-item`} className="w-full rounded-md border p-2" rows={2} maxLength={MAX_ITEM_CHARS} value={text} onChange={(event) => onChange(event.target.value)} aria-invalid={problem !== null} aria-describedby={problem ? `${id}-problem` : undefined} />
      {problem ? (
        <p id={`${id}-problem`} className="text-xs">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={problem !== null} onClick={onSave}>
          Save
        </Button>
        <Button kind="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The demo's `.confirm` box: its button is the orange "needs you" one, as the demo draws it. */
function Confirm({ title, text, confirm, onConfirm, onCancel }: { title: string; text: string; confirm: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="group" aria-label={title} className="space-y-2 rounded-md border p-3">
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground">{text}</p>
      <div className="flex gap-2">
        <Button kind="need" needsYou size="sm" onClick={onConfirm}>
          {confirm}
        </Button>
        <Button kind="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

type ReviewPageProps = { workspace: string; roomName: string; task: string; me: string; names: Names; role: string | undefined; archived: boolean };
type TaskRead = { task: { id: string; title: string; reviewer: string; submission_no: number }; submissions: { submission_no: number; /** Absent from a named tester's narrow read, as `external` is. */ from?: { id: string; org: string }; external?: boolean; work_log?: WorkLogBrief }[] };

/**
 * The demo's "Review work log" page (`#k-wlog`), which the controller's notification and Today's card open: the task's
 * latest submission's log, checked here before anyone else sees it, beside a live preview of what the reviewer will see;
 * once it isn't a draft, one box saying where it stands. The room decides who may read or move it.
 */
export function WorkLogReviewPage({ workspace, roomName, task, me, names, role, archived }: ReviewPageProps) {
  const [read, setRead] = useState<TaskRead | null>(null);
  const [taskGone, setTaskGone] = useState(false);
  const [taskFailed, setTaskFailed] = useState(false);
  const latest = read?.submissions.find((submission) => submission.submission_no === read.task.submission_no) ?? null;
  const path = latest ? logPath(workspace, task, latest.submission_no) : null;
  const { log, failed, gone, load } = useWorkLog(path);
  useEffect(() => {
    void (async () => {
      const answer = await clientQuery<TaskRead>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}`);
      if (answer.ok) setRead(answer.data);
      else if (answer.status === 404) setTaskGone(true);
      else setTaskFailed(true);
    })();
  }, [workspace, task]);
  useEffect(() => {
    void load();
  }, [load]);
  const title = read ? plainLine(read.task.title) || "A task" : null;
  const reviewer: Reviewer = read ? { name: nameOf(read.task.reviewer, me, names), isMe: read.task.reviewer === me } : { name: "the reviewer", isMe: false };
  const agent: Agent = { name: latest?.from ? nameOf(latest.from.id, me, names) : "The agent", organization: latest?.from?.org, external: latest?.external ?? false };
  // Nothing here for this viewer: no task they can read, no latest submission, or no log of it they may read.
  const nothing = taskGone || (read !== null && latest === null) || gone;
  return (
    <div className="flex flex-col gap-5">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">
          <Link href="/attention" className="underline">
            Today
          </Link>{" "}
          / {agent.name}
        </p>
        <h1 className="text-2xl font-semibold">Review work log</h1>
        {title ? (
          <p className="text-muted-foreground">
            {title} · {plainName(roomName)} · for {reviewer.isMe ? "you" : reviewer.name}
          </p>
        ) : null}
      </header>
      {taskFailed || failed ? <Notice tone="error">We couldn&apos;t read this. Refresh to try again.</Notice> : null}
      {nothing ? (
        <StandBox title="The draft was erased" text={`There's nothing here for you to review. A draft is erased once the submission is reviewed or after 7 days unshared, and only the person who controls the agent sees one. ${reviewer.isMe ? "You see" : `${reviewer.name === "the reviewer" ? "The reviewer" : reviewer.name} sees`} "Not provided".`} />
      ) : null}
      {log && path ? (
        log.state === "draft" ? (
          <DraftReview log={log} me={me} names={names} archived={archived} agent={agent} reviewer={reviewer} path={path} onMoved={load} />
        ) : (
          <Standing log={log} me={me} names={names} archived={archived} reviewer={reviewer} path={path} onMoved={load} />
        )
      ) : null}
    </div>
  );
}

/** The demo's single box for a log that isn't a draft any more, with Back to Today. */
function StandBox({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-md border p-4">
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground">{text}</p>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Button kind="plain" asChild>
          <Link href="/attention">Back to Today</Link>
        </Button>
      </div>
    </div>
  );
}

function Standing({ log, me, names, archived, reviewer, path, onMoved }: { log: WorkLog; me: string; names: Names; archived: boolean; reviewer: Reviewer; path: string; onMoved: () => Promise<void> }) {
  const { commands, move } = useLogCommands(path, log.version, onMoved);
  const [asking, setAsking] = useState(false);
  const offered = offers(log, archived);
  const who = reviewer.isMe ? "You" : reviewer.name;
  const words: Record<Exclude<WorkLog["state"], "draft">, [string, string]> = {
    shared: ["Shared with the submission", `${who} and others who can read the submission see it now. Nobody can change it after sharing. You can withdraw it at any time, which erases it.`],
    omitted: ["Not shared", `You left it out. ${reviewer.isMe ? "You see" : `${reviewer.name} sees`} “Not provided”, and the submission is unchanged.`],
    withdrawn: ["Withdrawn", `It's erased. ${reviewer.isMe ? "You see" : `${reviewer.name} sees`} a line saying you withdrew it, and nothing of what it said.`],
    removed: ["Removed", `It was removed${log.ended_by ? ` by ${nameOf(log.ended_by, me, names)}` : ""}. What it said is erased.`],
  };
  const [title, text] = words[log.state as Exclude<WorkLog["state"], "draft">];
  return (
    <div className="space-y-2">
      <StandBox title={title} text={text}>
        {offered.withdraw ? (
          asking ? (
            <>
              <Button kind="need" needsYou onClick={() => void move("withdraw", "Withdrawn. What it said is erased.", () => setAsking(false))}>
                Withdraw and erase
              </Button>
              <Button kind="ghost" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button kind="ghost" onClick={() => setAsking(true)}>
              Withdraw…
            </Button>
          )
        ) : null}
      </StandBox>
      <CommandNotice commands={commands} />
    </div>
  );
}

/** The demo's draft review: what the agent wrote, to edit, on the left; what the reviewer will see, live, on the right. */
function DraftReview({ log, me, names, archived, agent, reviewer, path, onMoved }: { log: WorkLog; me: string; names: Names; archived: boolean; agent: Agent; reviewer: Reviewer; path: string; onMoved: () => Promise<void> }) {
  const { commands, move, save } = useLogCommands(path, log.version, onMoved);
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState<{ key: ListKey; index: number; text: string } | null>(null);
  const offered = offers(log, archived);
  const lost = lostControl(log);
  const reported = log.reported ?? { instructions: [], choices: [], checked: [], unverified: [] };
  const excerpts = excerptsOf(log);
  return (
    <div className="space-y-4">
      {lost ? (
        // The demo's lost-control box: the draft is still theirs to read, not to move.
        <Notice tone="info">
          <span className="font-medium">You no longer control {agent.name}.</span> Its latest command in this workroom came with someone else&apos;s account, so you can&apos;t edit, share or leave out this draft. Nobody else can see it. It&apos;s erased within 7 days, or once {reviewer.isMe ? "you review" : `${reviewer.name} reviews`} the submission, and {reviewer.isMe ? "you see" : `${reviewer.name} sees`} “Not provided”.
        </Notice>
      ) : (
        <Notice tone="warning">
          <span className="font-medium">Check it before {sees(reviewer)} it.</span> {agent.name} sent this log with its submission. Only you and {agent.name} can see this draft; {knows(reviewer)} it exists. It&apos;s erased if you don&apos;t share it within 7 days, or once the submission is reviewed. The submission went to {reviewer.isMe ? "you" : reviewer.name} either way.
        </Notice>
      )}
      <div className="grid items-start gap-6 min-[901px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="min-w-0 space-y-3">
          <h2 className="text-lg font-semibold">What {agent.name} wrote</h2>
          <p className="text-sm text-muted-foreground">{lost ? `What it wrote, as it stands. Only the person who controls ${agent.name} now can change it.` : "Edit or remove anything it wrote. Podster's part isn't editable: it comes from Podster's own records."}</p>
          {LISTS.map((list) => (
            <div key={list.key} className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">{list.label}</p>
              {reported[list.key].length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing left here.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {reported[list.key].map((item, index) =>
                    editing && editing.key === list.key && editing.index === index ? (
                      <li key={index}>
                        <ItemEditor text={editing.text} onChange={(text) => setEditing({ ...editing, text })} onSave={() => void save(withItem(reported, list.key, index, editing.text.trim()), excerpts, "Saved. Only you and the agent see the draft.", () => setEditing(null))} onCancel={() => setEditing(null)} />
                      </li>
                    ) : (
                      <li key={index} className="flex items-start gap-2">
                        {/* The agent's words: one plain line, never markup, never a link. */}
                        <span className="min-w-0 flex-1 break-words">
                          {plainLine(item)}
                          {isEdited(log.edited, list.key, index) ? <span className="text-xs text-muted-foreground"> · edited by you</span> : null}
                        </span>
                        {offered.review ? (
                          <>
                            <Button kind="ghost" size="sm" onClick={() => setEditing({ key: list.key, index, text: item })}>
                              Edit
                            </Button>
                            <Button kind="ghost" size="sm" aria-label="Remove this item" disabled={itemCount(reported) <= 1} onClick={() => void save(withoutItem(reported, list.key, index), excerpts, "Removed. Only you and the agent see the draft.")}>
                              Remove
                            </Button>
                          </>
                        ) : null}
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>
          ))}
          {excerpts.length > 0 ? (
            <section className="space-y-1" aria-label="Prompt excerpts">
              <p className="text-xs font-medium text-muted-foreground">Prompt excerpts</p>
              <p className="text-xs text-muted-foreground">What you told {agent.name}, quoted by it. Always reviewed by you, even with share without review on. Up to 3, 1 KB each.</p>
              <ul className="space-y-1 text-sm">
                {excerpts.map((excerpt, index) => (
                  <li key={index} className="flex items-start gap-2">
                    {/* Your words as the agent quoted them: plain text with its line breaks, never markup, never a link. */}
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {plainExcerpt(excerpt)}
                      {/* Hidden characters are left out of the display, not the stored text: readers get them once it's shared. */}
                      {hiddenNote(excerpt) ? <span className="block text-xs text-muted-foreground">{hiddenNote(excerpt)}. They aren&apos;t shown here, but stay in the excerpt if you share it.</span> : null}
                    </span>
                    {offered.review ? (
                      <Button kind="ghost" size="sm" aria-label="Remove this excerpt" onClick={() => void save(reported, withoutExcerpt(excerpts, index), "Excerpt removed from the draft.")}>
                        Remove
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <RecordedPart log={log} me={me} names={names} />
          {offered.review ? (
            asking ? (
              <Confirm title="Leave the work log out?" text={`The draft is erased. ${reviewer.isMe ? "You see" : `${reviewer.name} sees`} “Not provided”, and the submission is unchanged.`} confirm="Leave it out" onConfirm={() => void move("omit", "Left out. The draft is erased.", () => setAsking(false))} onCancel={() => setAsking(false)} />
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button kind="need" needsYou onClick={() => void move("share", `Shared. ${reviewer.isMe ? "You" : reviewer.name} and others who can read the submission see it now.`)}>
                  Share with the submission
                </Button>
                <Button kind="plain" onClick={() => setAsking(true)}>
                  Leave it out…
                </Button>
              </div>
            )
          ) : null}
          <CommandNotice commands={commands} />
        </section>
        <aside className="min-w-0 space-y-2">
          <h2 className="text-sm font-semibold">What {reviewer.isMe ? "you" : reviewer.name} will see</h2>
          <div className="rounded-md border p-3 text-sm">
            <LogParts log={log} reported={reported} excerpts={excerpts} me={me} names={names} agent={agent} />
          </div>
          <p className="text-xs text-muted-foreground">Shared logs can&apos;t be edited. Only people who can read the submission see it, never anyone outside the workroom, even if it&apos;s public.</p>
        </aside>
      </div>
    </div>
  );
}
