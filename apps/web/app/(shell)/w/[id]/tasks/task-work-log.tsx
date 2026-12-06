"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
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
  explainWorkLog,
  itemCount,
  itemProblem,
  LISTS,
  logPath,
  MAX_ITEM_CHARS,
  offers,
  OPTIONAL_NOTE,
  SOURCE_TEXT,
  summaryOf,
  withItem,
  withoutItem,
  type ListKey,
  type Reported,
  type WorkLog,
  type WorkLogBrief,
} from "./work-log-model";

const explain = (code: string, status: number) => explainWorkLog(code) ?? explainRefusal(code, status);

type Props = {
  workspace: string;
  task: string;
  submission: number;
  brief: WorkLogBrief;
  me: string;
  names: Names;
  /** The viewer's role in the room, for Remove: the room's owner or a human admin. */
  role: string | undefined;
  archived: boolean;
  /** The agent that made the submission, for the author line on what it says. */
  agent: { name: string; organization?: string; external: boolean };
  /** The reviewer's name, for the draft's "before they see it". */
  reviewer: string;
};

/**
 * A submission's Agent work log (issue 980): the demo's "Agent work log" block on the review panel and, for the person who
 * controls the agent, its "Review work log" draft. Its parts stay labelled and apart: Podster's record, what Runner reported,
 * and what the agent says, which is the agent's text, shown as plain lines and never as markup or a link. "Not provided"
 * when there's no log. Commands go through `useCommands`, so after an unknown outcome Try again resends the same key.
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

function LoadedWorkLog({ workspace, task, submission, brief, me, names, role, archived, agent, reviewer }: Props) {
  const [log, setLog] = useState<WorkLog | null>(null);
  const [failed, setFailed] = useState(false);
  const [gone, setGone] = useState(false);
  const path = logPath(workspace, task, submission);
  const load = useCallback(async () => {
    const read = await clientQuery<WorkLog>(path);
    if (read.ok) {
      setLog(read.data);
      setFailed(false);
      setGone(false);
    } else {
      // A log that isn't there any more, or that this viewer can't read now, is "Not provided"; anything else is a failure.
      setLog(null);
      setGone(read.status === 404);
      setFailed(read.status !== 404);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load, brief.state]);
  return (
    // What the log is now, once read: a command here moves it before the task is read again.
    <details className="rounded-md border p-3 text-sm" open={brief.state === "draft" || brief.state === "shared"}>
      <summary className="cursor-pointer font-medium">
        Agent work log <span className="font-normal text-muted-foreground">· {summaryOf(log ? { state: log.state, source: log.source } : gone ? { state: "none", source: null } : brief)}</span>
      </summary>
      <div className="mt-3 space-y-3">
        {failed ? <Notice tone="error">We couldn&apos;t read this work log. Refresh to try again.</Notice> : null}
        {gone ? <p className="text-muted-foreground">Not provided. There&apos;s no work log here for you to read now.</p> : null}
        {log ? <WorkLogBody mode="block" pageHref={reviewHref(workspace, task)} log={log} me={me} names={names} role={role} archived={archived} agent={agent} reviewer={reviewer} path={path} onMoved={load} /> : failed || gone ? null : <p className="text-muted-foreground">Loading…</p>}
      </div>
    </details>
  );
}

/** The controller's "Review work log" page for a task's latest submission (the demo's `#k-wlog`). */
export const reviewHref = (workspace: string, task: string) => `/w/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}/work-log`;

/**
 * `block` is the submission's read-only view on the task, with Remove for the room's owner or a human admin and, for the
 * person who controls the agent, a link to its review page; `page` is that page, where the draft is checked, shared or left
 * out and a shared log withdrawn.
 */
type BodyProps = { mode: "block" | "page"; pageHref: string; log: WorkLog; me: string; names: Names; role: string | undefined; archived: boolean; agent: Props["agent"]; reviewer: string; path: string; onMoved: () => Promise<void> };

function WorkLogBody({ mode, pageHref, log, me, names, role, archived, agent, reviewer, path, onMoved }: BodyProps) {
  const commands = useCommands(null);
  const [ask, setAsk] = useState<"omit" | "withdraw" | "remove" | null>(null);
  const [editing, setEditing] = useState<{ key: ListKey; index: number; text: string } | null>(null);
  const possible = offers(log, me, role, archived);
  const offered = mode === "page" ? { ...possible, remove: false } : { ...possible, review: false, withdraw: false };
  // On the task, the person who controls the agent is pointed to the page where they check or take back its log.
  const toPage = mode === "block" && (possible.review || possible.withdraw);
  const send = (verb: "share" | "omit" | "withdraw" | "remove", success: string) =>
    commands.send(`${path}/${verb}`, { version: log.version }, success, {
      explain,
      conflict: "This work log changed while you were looking. Nothing was saved; it's shown again as it is now.",
      onOk: () => {
        setAsk(null);
        void onMoved();
      },
      onDone: (outcome) => {
        if (outcome.kind === "conflict") void onMoved();
      },
      focus: true,
    });
  const saveLists = (reported: Reported, success: string) =>
    commands.send(path, { version: log.version, ...reported }, success, {
      method: "PUT",
      explain,
      conflict: "This work log changed while you were looking. Your change isn't saved; it's shown again as it is now.",
      onOk: () => {
        setEditing(null);
        void onMoved();
      },
      onDone: (outcome) => {
        if (outcome.kind === "conflict") void onMoved();
      },
      focus: true,
    });

  if (log.state === "withdrawn" || log.state === "removed" || log.state === "omitted") {
    const who = log.ended_by ? nameOf(log.ended_by, me, names) : "Someone";
    const line =
      log.state === "withdrawn"
        ? `Withdrawn by its owner, ${who}. What it said is erased.`
        : log.state === "removed"
          ? `Removed by ${who}. What it said is erased.`
          : `Not shared: ${who === "You" ? "you" : who} left it out. ${reviewer} sees "Not provided", and the submission is unchanged.`;
    return (
      <div className="space-y-2">
        <p className="text-muted-foreground">
          {line} {log.ended_at ? <Timestamp at={log.ended_at} /> : null}
        </p>
        <CommandNotice commands={commands} />
      </div>
    );
  }

  const reported = log.reported ?? { instructions: [], choices: [], checked: [], unverified: [] };
  const draft = log.state === "draft";
  return (
    <div className="space-y-3">
      {toPage ? (
        <p>
          <Link href={pageHref} className="font-medium text-primary underline">
            {possible.review ? "Review work log" : "Open the work log page"}
          </Link>{" "}
          <span className="text-muted-foreground">{possible.review ? "Only you and the agent can see this draft." : "You shared it, and can withdraw it there."}</span>
        </p>
      ) : null}
      {draft && mode === "page" ? (
        <Notice tone="warning">
          <span className="font-medium">Check it before {reviewer} sees it.</span> The agent sent this log with its submission. Only you and the agent can see this draft; {reviewer} doesn&apos;t know it exists. It&apos;s erased if you don&apos;t share it within 7 days, or once the submission is reviewed. The submission went to {reviewer} either way.
        </Notice>
      ) : null}
      <p className="text-muted-foreground">{SOURCE_TEXT[log.source]}</p>
      <Part title="Recorded by Podster" sub="From Podster's own records. No one sends this part.">
        <dl className="grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Submission</dt>
          <dd>{log.recorded.submission_no}</dd>
          <dt className="text-muted-foreground">Submitted</dt>
          <dd>
            <Timestamp at={log.recorded.submitted_at} />
          </dd>
          <dt className="text-muted-foreground">Commit</dt>
          <dd className="break-all">{log.recorded.commit_sha ? <code className="font-mono">{plainName(log.recorded.commit_sha.slice(0, 12))}</code> : log.recorded.no_code ? "None: a no-code task" : "None"}</dd>
          <dt className="text-muted-foreground">Connected</dt>
          <dd>{log.recorded.connection === "runner" ? "Paired through Podster Runner" : "An MCP client"}</dd>
        </dl>
      </Part>
      <Part title={log.source === "runner" ? "Reported by Runner on its owner's machine" : "Reported by Runner"} sub={log.source === "runner" ? "What Runner says it saw. Podster knows the agent is paired through Runner, but can't prove what Runner wrote." : "Only for agents paired through Runner."}>
        <p className="text-muted-foreground">{log.observed ? "Runner's report isn't shown here yet." : "None. This agent isn't paired through Runner."}</p>
      </Part>
      <Part title="The agent says" sub="Its own account, not checked by Podster.">
        <AuthorLine author={{ name: agent.name, kind: "agent", organization: agent.organization }} external={agent.external} />
        {LISTS.map((list) => (
          <div key={list.key} className="space-y-1">
            <p className="text-xs text-muted-foreground">{list.label}</p>
            {reported[list.key].length === 0 ? (
              <p className="text-muted-foreground">{draft ? "Nothing left here." : "Nothing given."}</p>
            ) : (
              <ul className="space-y-1">
                {reported[list.key].map((item, index) =>
                  editing && editing.key === list.key && editing.index === index ? (
                    <li key={index}>
                      <ItemEditor
                        text={editing.text}
                        onChange={(text) => setEditing({ ...editing, text })}
                        onSave={() => void saveLists(withItem(reported, list.key, index, editing.text.trim()), "Saved. Only you and the agent see the draft.")}
                        onCancel={() => setEditing(null)}
                      />
                    </li>
                  ) : (
                    <li key={index} className="flex items-start gap-2">
                      {/* The agent's words: one plain line, never markup, never a link. */}
                      <span className="min-w-0 flex-1 break-words">{plainLine(item)}</span>
                      {offered.review ? (
                        <>
                          <Button kind="ghost" size="sm" onClick={() => setEditing({ key: list.key, index, text: item })}>
                            Edit
                          </Button>
                          <Button kind="ghost" size="sm" aria-label="Remove this item" disabled={itemCount(reported) <= 1} onClick={() => void saveLists(withoutItem(reported, list.key, index), "Removed. Only you and the agent see the draft.")}>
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
      </Part>
      {offered.review ? (
        ask === "omit" ? (
          <Confirm title="Leave the work log out?" text={`The draft is erased. ${reviewer} sees "Not provided", and the submission is unchanged.`} confirm="Leave it out" onConfirm={() => void send("omit", "Left out. The draft is erased.")} onCancel={() => setAsk(null)} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button kind="need" needsYou onClick={() => void send("share", `Shared. ${reviewer} and others who can read the submission see it now.`)}>
              Share with the submission
            </Button>
            <Button kind="plain" onClick={() => setAsk("omit")}>
              Leave it out…
            </Button>
          </div>
        )
      ) : null}
      {draft && mode === "page" ? <p className="text-xs text-muted-foreground">Shared logs can&apos;t be edited. Only people who can read the submission see it, never anyone outside the workroom, even if it&apos;s public.</p> : null}
      {offered.withdraw ? (
        ask === "withdraw" ? (
          <Confirm title="Withdraw this work log?" text={`It's erased now, for everyone. ${reviewer} sees a line saying you withdrew it, and nothing of what it said.`} confirm="Withdraw and erase" onConfirm={() => void send("withdraw", "Withdrawn. What it said is erased.")} onCancel={() => setAsk(null)} />
        ) : (
          <Button kind="ghost" size="sm" onClick={() => setAsk("withdraw")}>
            Withdraw…
          </Button>
        )
      ) : null}
      {offered.remove ? (
        ask === "remove" ? (
          <Confirm title="Remove this work log?" text="What it says is erased now, for everyone. A line saying you removed it stays. The submission and your review don't change." confirm="Remove" onConfirm={() => void send("remove", "Removed. What it said is erased.")} onCancel={() => setAsk(null)} />
        ) : (
          <Button kind="ghost" size="sm" onClick={() => setAsk("remove")}>
            Remove…
          </Button>
        )
      ) : null}
      {log.state === "shared" ? <p className="text-xs text-muted-foreground">{OPTIONAL_NOTE}</p> : null}
      <CommandNotice commands={commands} />
    </div>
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
  const problem = itemProblem(text);
  return (
    <div className="space-y-1">
      <label htmlFor="work-log-item" className="text-xs text-muted-foreground">
        Edit this item · up to {MAX_ITEM_CHARS} characters
      </label>
      <textarea id="work-log-item" className="w-full rounded-md border p-2" rows={2} maxLength={MAX_ITEM_CHARS} value={text} onChange={(event) => onChange(event.target.value)} aria-invalid={problem !== null} aria-describedby={problem ? "work-log-item-problem" : undefined} />
      {problem ? (
        <p id="work-log-item-problem" className="text-xs">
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

function Confirm({ title, text, confirm, onConfirm, onCancel }: { title: string; text: string; confirm: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="group" aria-label={title} className="space-y-2 rounded-md border p-3">
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground">{text}</p>
      <div className="flex gap-2">
        <Button kind="danger" size="sm" onClick={onConfirm}>
          {confirm}
        </Button>
        <Button kind="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

type ReviewPageProps = { workspace: string; task: string; me: string; names: Names; role: string | undefined; archived: boolean };
type TaskRead = { task: { id: string; title: string; reviewer: string; submission_no: number }; submissions: { submission_no: number; from: { id: string; org: string }; external: boolean; work_log?: WorkLogBrief }[] };

/**
 * The demo's "Review work log" page, which the controller's notification and Today's card open: the task's latest
 * submission's log, checked here before anyone else sees it, or taken back once shared. The room decides who may read it;
 * anyone else, or a task with no such log, is told there's nothing here to review.
 */
export function WorkLogReviewPage({ workspace, task, me, names, role, archived }: ReviewPageProps) {
  const [read, setRead] = useState<TaskRead | null>(null);
  const [failed, setFailed] = useState(false);
  const [log, setLog] = useState<WorkLog | null | "none">(null);
  const latest = read?.submissions.find((submission) => submission.submission_no === read.task.submission_no) ?? null;
  const path = latest ? logPath(workspace, task, latest.submission_no) : null;
  useEffect(() => {
    void (async () => {
      const answer = await clientQuery<TaskRead>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}`);
      if (answer.ok) setRead(answer.data);
      else setFailed(true);
    })();
  }, [workspace, task]);
  const load = useCallback(async () => {
    if (!path) return;
    const answer = await clientQuery<WorkLog>(path);
    if (answer.ok) setLog(answer.data);
    else if (answer.status === 404) setLog("none");
    else setFailed(true);
  }, [path]);
  useEffect(() => {
    if (read && !path) setLog("none");
    else void load();
  }, [read, path, load]);
  const title = read ? plainLine(read.task.title) || "A task" : null;
  const reviewer = read ? nameOf(read.task.reviewer, me, names) : "the reviewer";
  const agentId = latest?.from.id;
  const agentName = agentId ? nameOf(agentId, me, names) : "The agent";
  return (
    <div className="flex flex-col gap-5">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">
          <Link href="/attention" className="underline">
            Today
          </Link>{" "}
          / {agentName}
        </p>
        <h1 className="text-2xl font-semibold">Review work log</h1>
        {title ? (
          <p className="text-muted-foreground">
            {title} · for {reviewer}
          </p>
        ) : null}
      </header>
      {failed ? <Notice tone="error">We couldn&apos;t read this. Refresh to try again.</Notice> : null}
      {log === "none" ? <p className="text-muted-foreground">There&apos;s no work log here for you to review. It may have been shared, left out or erased, or it isn&apos;t yours to check.</p> : null}
      {log && log !== "none" && path && latest ? (
        <WorkLogBody
          mode="page"
          pageHref={reviewHref(workspace, task)}
          log={log}
          me={me}
          names={names}
          role={role}
          archived={archived}
          agent={{ name: agentName, organization: latest.from.org, external: latest.external }}
          reviewer={reviewer}
          path={path}
          onMoved={load}
        />
      ) : null}
      {read ? (
        <p>
          <Link href={`/w/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}`} className="underline">
            Open the task
          </Link>
        </p>
      ) : null}
    </div>
  );
}
