"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GatewayResult } from "@/lib/gateway/result";
import { AgentContent } from "@/components/agent-content/agent-content";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Toast } from "@/components/design-system/bits";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import type { SheetApi } from "@/components/sheet/target-sheet";
import type { RoomFile } from "@/components/files/model";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { explainRefusal } from "../team/model";
import {
  draftProblem,
  CLEARS_ITSELF,
  explainReportFiles,
  explainTesting,
  filedLine,
  filesWithReport,
  followUpTemplate,
  notifiedLine,
  isLink,
  MAX_LINKED,
  MAX_LINKS,
  MAX_TESTERS,
  newDraft,
  OVERALL_LABELS,
  reportBody,
  RESULT_LABELS,
  splitCriteria,
  statusMeaning,
  statusText,
  targetLabel,
  toldLine,
  type ItemResult,
  type Overall,
  type EvidenceFile,
  type KnownVersion,
  type ReportDraft,
  type TestingSettings,
  type TestingSummary,
  type TestReport,
  type TaskTestVersions,
  type TestReportList,
  versionsFromRead,
} from "../testing/model";
import { isArchivedRoom, keyOf, kindOf, nameOf, roleOf, textNameOf, type Names, type Room, type Submission, type Task } from "./task-model";
import type { PullRequestChange } from "./task-change";
import { EvidenceFiles, removeUnfiled, ReportFiles } from "./report-evidence";

type Loaded = { task: Task; submissions: Submission[]; change?: PullRequestChange | null; testing?: TestingSummary; workspace: string; room: Room };

const explain = (code: string, status: number) => explainTesting(code) ?? explainRefusal(code, status);
/** Filing a report: what's wrong with its evidence files first, since those codes mean something else elsewhere. */
const explainReport = (code: string, status: number) => explainReportFiles(code) ?? explain(code, status);

/** One send, frozen: its path, body, method and idempotency key. Sending it again is the same request under the same key. */
type Attempt = { path: string; body: Record<string, unknown>; method?: "POST" | "PUT"; key: string };

/**
 * Whether a send's outcome can't be told, so it may have committed: no answer (a lost response or a send that threw) or a
 * server error. `idempotency_mismatch` counts too: the API stores an answer only when a command commits, so it says an
 * earlier attempt under this key did commit. Any other refusal is definite about this attempt only: some (the gateway's
 * per-person `rate_limited`, a 401 from an expired session, a 403 or 404 before the replay check) come before the API looks
 * at the key, so they say nothing about an earlier attempt under it. `useSender` decides from this what a key still holds.
 */
export const outcomeUnknown = (result: GatewayResult<unknown> | null) => result === null || (!result.ok && (result.status === 0 || result.status >= 500 || result.code === "idempotency_mismatch"));

/**
 * One intent's key. `latest` is what was last sent under it. `unsettled`: an attempt under it had an unknown outcome, so it
 * may have committed; once set, only a success (a new commit, or the stored answer replayed) releases the key. `maybe` lists
 * those attempts, oldest first, less any that got `idempotency_mismatch`: the API stores an answer only on commit, so a
 * mismatch proves that attempt isn't the stored one. Try again sends the first one left.
 */
type Held = { key: string; latest: Attempt; maybe: Attempt[]; unsettled: boolean };

const sameAttempt = (a: Attempt, b: Attempt) => a.path === b.path && a.method === b.method && JSON.stringify(a.body) === JSON.stringify(b.body);

/**
 * Report a test, link a bug, create a follow-up and erase, sent through the Sheet's `run`. Each intent takes one idempotency
 * key, made when it's first sent. Without an unknown outcome under it, a success or any refusal releases it. After an
 * unknown outcome it's kept until a success: a later refusal under it never releases it, since it may have come before the
 * replay check. Try again resends the oldest attempt that may still have committed, under the same key, as `useCommands`' Try again
 * does; sending the intent again, edited or not, goes under that key too. The API answers a committed attempt from what it
 * stored, so nothing is filed twice. Only one send is out at a time, and the buttons are disabled meanwhile.
 */
export type Sender = {
  busy: boolean;
  /** The intent whose outcome is unknown, for its Try again. */
  unknown: string | null;
  /**
   * Whether an attempt of this intent is out, or one under its key had an unknown outcome and no success has come since, so
   * it may have committed. Until then nothing may act as though it didn't.
   */
  held: (intent: string) => boolean;
  send: <R>(intent: string, path: string, body: Record<string, unknown>, method?: "POST" | "PUT") => Promise<GatewayResult<R> | null>;
  retry: (intent: string) => Promise<GatewayResult<unknown> | null>;
  /** The body this intent was last sent with, so an answer, from Submit or Try again, can be matched to what was sent. */
  lastBody: (intent: string) => Record<string, unknown> | null;
};

export function useSender(api: SheetApi<Loaded>): Sender {
  const keys = useRef(new Map<string, Held>());
  const flying = useRef(false);
  const fired = useRef(new Map<string, Record<string, unknown>>());
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState<string | null>(null);
  async function fire<R>(intent: string, attempt: Attempt): Promise<GatewayResult<R> | null> {
    if (flying.current) return null;
    flying.current = true;
    setBusy(true);
    const prior = keys.current.get(intent);
    const maybe = prior?.maybe ?? [];
    const unsettled = prior?.unsettled ?? false;
    keys.current.set(intent, { key: attempt.key, latest: attempt, maybe, unsettled });
    fired.current.set(intent, attempt.body);
    try {
      const result = await api.run(() => clientCommand<R>(attempt.path, attempt.body, { method: attempt.method, idempotencyKey: attempt.key }), intent === "report" ? explainReport : explain);
      if (result?.ok || (!outcomeUnknown(result) && !unsettled)) {
        keys.current.delete(intent);
        setUnknown((current) => (current === intent ? null : current));
      } else {
        // Kept until a success. A mismatch rules this attempt out as the stored one; a lost answer or a 5xx rules it in. A
        // refusal that may have come before the replay check says nothing, so the list stays as it was.
        const mismatch = result !== null && !result.ok && result.code === "idempotency_mismatch";
        const list = mismatch ? maybe.filter((m) => !sameAttempt(m, attempt)) : outcomeUnknown(result) && !maybe.some((m) => sameAttempt(m, attempt)) ? [...maybe, attempt] : maybe;
        keys.current.set(intent, { key: attempt.key, latest: attempt, maybe: list, unsettled: true });
        setUnknown(intent);
      }
      return result;
    } finally {
      flying.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    unknown,
    held: (intent) => flying.current || Boolean(keys.current.get(intent)?.unsettled),
    send: (intent, path, body, method) => fire(intent, { path, body, method, key: keys.current.get(intent)?.key ?? crypto.randomUUID() }),
    retry: (intent) => {
      const held = keys.current.get(intent);
      const attempt = held?.maybe[0] ?? held?.latest;
      return attempt ? fire(intent, attempt) : Promise.resolve(null);
    },
    lastBody: (intent) => fired.current.get(intent) ?? null,
  };
}

/**
 * Try again after an unknown outcome: the same attempt, under the same key. `onAnswer` gets its answer as the first send's
 * does, so a success closes the form: left open with the key spent, sending it again would file a second time.
 */
function TryAgain({ sender, intent, onAnswer }: { sender: Sender; intent: string; onAnswer: (result: GatewayResult<unknown> | null) => void }) {
  if (sender.unknown !== intent) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
      We can&apos;t tell whether this saved. Try again: if it did, you&apos;ll get that answer and it won&apos;t happen twice.
      <Button kind="plain" size="sm" disabled={sender.busy} onClick={() => void sender.retry(intent).then(onAnswer)}>
        Try again
      </Button>
    </p>
  );
}

/**
 * Whether the room read lists the whole room to this viewer: crates/policy's `sees_whole_room`, a role whose effective task
 * scope sees every task, as the read's own `access` says. Otherwise it lists only the viewer. Display only.
 */
const seesWholeRoom = (room: Room) => Boolean(room.access?.tasks) && !["own", "own_create"].includes(room.access?.tasks ?? "");

/** Whether the viewer reports on any task they read: the owner, admins, and members who see the whole room. Display only. */
const reportsBroadly = (room: Room, role: string | undefined) => role === "owner" || role === "admin" || (role === "member" && ["all", "all_create", "coordinate"].includes(room.access?.tasks ?? ""));

/** The task's Testing property (the demo's `testersProp`): its named testers, named by whoever may set its reviewer. */
export function TestersRow({ api, me, names }: { api: SheetApi<Loaded>; me: string; names: Names }) {
  const { task, room, testing, workspace } = api.data;
  const [picking, setPicking] = useState(false);
  if (!testing) return null;
  const testers = testing.tester_ids ?? [];
  const role = roleOf(room, me);
  // Whoever may set the reviewer names testers: the requester or an admin. Rust decides again.
  const may = !isArchivedRoom(room) && task.status !== "canceled" && (task.requester === me || role === "owner" || role === "admin");
  const people = [...new Set([room.owner, ...(room.members ?? []).map((m) => m.principal_id)])].filter((id) => !testers.includes(id));
  const save = (list: string[]) =>
    void api.run(() => clientCommand(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task.id)}/testers`, { version: task.version, testers: list }, { method: "PUT", idempotencyKey: crypto.randomUUID() }), explain);
  return (
    <>
      <dt className="text-muted-foreground">Testers</dt>
      <dd className="flex flex-col gap-1.5">
        {testers.length === 0 ? <span className="text-muted-foreground">None</span> : null}
        <ul className="flex flex-wrap gap-1.5" aria-label="Testers">
          {testers.map((id) => (
            <li key={id} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[13px]">
              {nameOf(id, me, names)}
              {may ? (
                <button type="button" className="rounded px-1 text-muted-foreground hover:text-foreground" aria-label={`Remove ${nameOf(id, me, names)} as tester`} onClick={() => save(testers.filter((t) => t !== id))}>
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {may && testers.length < MAX_TESTERS && people.length > 0 ? (
          picking ? (
            <span className="flex flex-col gap-1">
              {people.map((id) => (
                <Button key={id} kind="ghost" size="sm" className="justify-start" onClick={() => { setPicking(false); save([...testers, id]); }}>
                  {nameOf(id, me, names)}
                </Button>
              ))}
              <span className="text-[11.5px] text-faint">Up to 5. They can read this task and report on it, nothing else.</span>
            </span>
          ) : (
            <Button kind="ghost" size="sm" className="self-start" onClick={() => setPicking(true)}>
              Name a tester
            </Button>
          )
        ) : null}
      </dd>
    </>
  );
}

/**
 * A task's Testing section (TESTING.md sections 4 to 7; the demo's `testingSection`): its status, worked out by the server
 * and never carried to another version, its reports newest first, and Report a test. Shown once the room has switched
 * Testing on. A report is information: it never approves, merges, releases or moves the task. Everything someone wrote in
 * one is shown inert, with links as text.
 */
export function TaskTesting({ api, me, names }: { api: SheetApi<Loaded>; me: string; names: Names }) {
  const { task, room, testing, workspace } = api.data;
  const base = `/api/v1/workspaces/${encodeURIComponent(workspace)}`;
  const [list, setList] = useState<TestReportList | null>(null);
  const [failed, setFailed] = useState(false);
  const [settings, setSettings] = useState<TestingSettings | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<ReportDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [removeHeld, setRemoveHeld] = useState(false);
  const [leftNote, setLeftNote] = useState<string | null>(null);
  // What the server lists this viewer may name; null until read, "failed" when the read failed. Never built here.
  const [versions, setVersions] = useState<KnownVersion[] | null | "failed">(null);
  const reports = testing?.reports ?? 0;
  const updateFiles = useCallback((change: (files: EvidenceFile[]) => EvidenceFile[]) => setForm((now) => (now ? { ...now, files: change(now.files) } : now)), []);
  const sender = useSender(api);
  // What happened after a command succeeded, as the demo's toast says it. Polite, and gone after a while.
  const [said, setSaid] = useState<{ text: string; stamp: number } | null>(null);
  const say = useCallback((text: string) => setSaid((now) => ({ text, stamp: (now?.stamp ?? 0) + 1 })), []);
  const unsay = useCallback(() => setSaid(null), []);
  // How many attached files each sent body left out, keyed by the body, so Try again's answer says the same as Submit's.
  const leftOut = useRef(new Map<string, number>());
  /**
   * Reads the versions again after the server refused one as `version_unknown`, so the dead row goes from the picker, an open
   * form's and the next one's alike. A failed read keeps the list the server gave last; the server checks the target again.
   */
  const rereadVersions = useCallback(() => {
    void clientQuery<TaskTestVersions>(`${base}/tasks/${encodeURIComponent(task.id)}/test-versions`).then((named) => {
      if (named.ok) setVersions(versionsFromRead(named.data));
    });
  }, [base, task.id]);
  useEffect(() => {
    if (!testing) return;
    const controller = new AbortController();
    const at = `${base}/tasks/${encodeURIComponent(task.id)}`;
    void Promise.all([clientQuery<TestReportList>(`${at}/test-reports?limit=50`, { signal: controller.signal }), clientQuery<TestingSettings>(`${base}/testing/settings`, { signal: controller.signal }), clientQuery<TaskTestVersions>(`${at}/test-versions`, { signal: controller.signal })]).then(([read, switched, named]) => {
      if (controller.signal.aborted) return;
      setFailed(!read.ok);
      if (read.ok) setList(read.data);
      if (switched.ok) setSettings(switched.data);
      // A failed read again keeps the list the server gave last, so an open form keeps its picker; the server checks the target.
      setVersions((now) => (named.ok ? versionsFromRead(named.data) : Array.isArray(now) ? now : "failed"));
    });
    return () => controller.abort();
  }, [base, task.id, task.version, reports, testing]);
  if (!testing) return null;

  const role = roleOf(room, me);
  const archived = isArchivedRoom(room);
  const on = settings?.enabled === true;
  const items = splitCriteria(task.acceptance_criteria);
  const offered = Array.isArray(versions) ? versions : [];
  const may = reportsBroadly(room, role) || task.assignee === me || (testing.tester_ids ?? []).includes(me);
  const latest = list?.reports.find((r) => r.id === testing.report_id) ?? null;
  const send = () => {
    if (!form) return;
    const missing = draftProblem(form, offered);
    setProblem(missing);
    if (missing) return;
    const body = reportBody(form, task.version, offered);
    leftOut.current.set(JSON.stringify(body), form.files.length - filesWithReport(form.files).length);
    void sender.send<TestReport>("report", `${base}/tasks/${encodeURIComponent(task.id)}/test-reports`, body).then(afterReport);
  };
  /** A report send's answer, from Submit or Try again, also Try again after the form was cancelled. */
  const afterReport = (result: GatewayResult<unknown> | null) => {
    if (result?.ok) {
      const filed = result.data as TestReport;
      const sent = sender.lastBody("report");
      const left = sent ? (leftOut.current.get(JSON.stringify(sent)) ?? 0) : 0;
      leftOut.current.clear();
      setForm(null);
      setOpen(filed.id);
      // Names only from what the page already has; anyone it has no name for is called by their role on the task.
      const nameFor = (id: string) => (Object.hasOwn(names, id) ? textNameOf(id, me, names) : null);
      // Someone who left isn't told, as the API's `participant` says. Only a viewer who sees the whole room has a room read
      // listing everyone (a guest's lists only themselves, and a public participant's names no owner), so only then is it
      // checked; anyone else's line names the task's parties as they are.
      const inRoom = seesWholeRoom(room) ? (id: string) => (id === room.owner ? !room.owner_left_at : (room.members ?? []).some((m) => m.principal_id === id)) : undefined;
      const told = toldLine(task, me, nameFor, inRoom);
      if (filed.target) say(filedLine(filed.target, keyOf(task), told, left, notifiedLine(task.requester, me, keyOf(task), nameFor, inRoom)));
      return;
    }
    // A definite refusal released the key, so that body is never answered later: forget its count.
    if (!sender.held("report")) leftOut.current.clear();
    if (result && !result.ok && result.code === "version_unknown") {
      rereadVersions();
    } else if (form && result && (result.code === "file_not_available" || result.code === "file_not_found")) {
      // Say what each file is now, so the one to remove shows which it is.
      for (const file of form.files) {
        void clientQuery<RoomFile>(`${base}/files/${encodeURIComponent(file.id)}`).then((read) => {
          if (read.ok) updateFiles((all) => all.map((f) => (f.id === file.id ? { ...f, state: read.data.state } : f)));
          else if (read.status === 404) updateFiles((all) => all.map((f) => (f.id === file.id ? { ...f, state: "removed" } : f)));
        });
      }
    }
  };
  /**
   * Cancel removes the form's files only when no report can hold them. After a definite refusal nothing was filed, so they go
   * as usual. A report sent without a definite answer may have been filed with them, and an owner or admin may remove a filed
   * file, so then nothing is removed, and Remove and Attach a file are off too (`held`): `getFile` doesn't say
   * whether a report holds a file, so this can't be checked file by file. The API's sweep clears unfiled ones.
   */
  const cancel = () => {
    if (!form) return;
    const files = form.files;
    setForm(null);
    if (files.length === 0) return;
    if (sender.held("report")) {
      setLeftNote(`The files you attached weren't removed, because the report may already have been filed with them. ${CLEARS_ITSELF}`);
      return;
    }
    void removeUnfiled(workspace, files).then(({ failed, kept, unknown }) => {
      const said = [
        failed === 0 ? "" : failed === 1 ? "A file you attached couldn't be removed." : `${failed} files you attached couldn't be removed.`,
        // Read again after a lost answer: the lost remove may still land, so this is only how things stand now.
        kept === 0 ? "" : kept === 1 ? "A file you attached is still there for now." : `${kept} files you attached are still there for now.`,
        unknown === 0 ? "" : unknown === 1 ? "We can't tell whether a file you attached was removed." : `We can't tell whether ${unknown} files you attached were removed.`,
      ].filter(Boolean);
      if (said.length) setLeftNote(`${said.join(" ")} ${CLEARS_ITSELF}`);
    });
  };

  const button = !on ? (
    <p className="text-sm text-muted-foreground">{settings ? "Testing is off, so new reports are refused. Every report stays readable." : ""}</p>
  ) : archived ? null : !may ? (
    <p className="text-sm text-muted-foreground">You can&apos;t report on this task.</p>
  ) : items.length > 50 ? (
    <p className="text-sm text-muted-foreground">This task&apos;s acceptance criteria have more than 50 items, so it can&apos;t be reported on.</p>
  ) : form ? null : versions === null ? null : versions === "failed" ? (
    <p className="text-sm">Couldn&apos;t load the versions you can report on. Reload to try again.</p>
  ) : versions.length === 0 ? (
    <p className="text-sm text-muted-foreground">Nothing to test yet. Podster knows no version of this task you can name until it&apos;s submitted.</p>
  ) : sender.held("report") ? (
    // A new draft would go under the held key and could be answered with the earlier report, so it waits for the outcome.
    // A reload or closing the Sheet starts afresh, which is safe: no file was removed, and the list shows the report if filed.
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
      We can&apos;t tell whether your last report was filed, so you can&apos;t start another yet. Try again: if it was, you&apos;ll get that answer and it won&apos;t happen twice. Or reload: the list shows it if it was filed.
      <Button kind="plain" size="sm" disabled={sender.busy} onClick={() => void sender.retry("report").then(afterReport)}>
        Try again
      </Button>
    </p>
  ) : (
    <Button kind="plain" size="sm" className="self-start" onClick={() => { setProblem(null); setLeftNote(null); setForm(newDraft(items.length, offered)); }}>
      Report a test
    </Button>
  );

  return (
    <section id="t-testing" aria-labelledby="t-testing-h" className="flex flex-col gap-2.5">
      <h3 id="t-testing-h" className="flex flex-wrap items-center gap-2.5 font-medium">
        Testing{" "}
        <span className="font-normal text-faint">
          {reports} report{reports === 1 ? "" : "s"}
        </span>
        <span className="ml-auto">
          <Status meaning={statusMeaning(testing.status)}>{statusText(testing, latest)}</Status>
        </span>
      </h3>
      {button}
      {form ? <ReportForm task={task} items={items} versions={offered} draft={form} setDraft={(change) => setForm((now) => (now ? change(now) : now))} problem={problem} saving={api.saving || sender.busy} uploading={uploading} removeHeld={removeHeld} onSend={send} onCancel={cancel} me={me} evidence={<EvidenceFiles workspace={workspace} taskId={task.id} files={form.files} update={updateFiles} onBusy={setUploading} onRemoveHeld={setRemoveHeld} disabled={api.saving || sender.busy || sender.held("report")} />} /> : null}
      {form ? <TryAgain sender={sender} intent="report" onAnswer={afterReport} /> : null}
      {leftNote ? (
        <p role="status" className="text-sm">
          {leftNote}
        </p>
      ) : null}
      {failed ? <p className="text-sm">Couldn&apos;t load the reports.</p> : null}
      {list && list.reports.length > 0 ? (
        <ul aria-label="Test reports" className="flex flex-col rounded-[11px] border">
          {list.reports.map((report) => (
            <ReportRow key={report.id} api={api} sender={sender} say={say} report={report} me={me} names={names} open={open === report.id} onToggle={() => setOpen(open === report.id ? null : report.id)} on={on && !archived} criteria={items} />
          ))}
        </ul>
      ) : null}
      <Toast message={said?.text ?? null} stamp={said?.stamp} ms={8000} onDone={unsay} />
    </section>
  );
}

function Segments<V extends string>({ label, value, items, onChange }: { label: string; value: V | ""; items: [V, string, string?][]; onChange: (value: V) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex self-start rounded-md border">
      {items.map(([v, text, disabled]) => (
        <button key={v} type="button" aria-pressed={value === v} disabled={Boolean(disabled)} title={disabled} onClick={() => onChange(v)} className="px-2.5 py-1 text-[13px] first:rounded-l-md last:rounded-r-md aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-45">
          {text}
        </button>
      ))}
    </div>
  );
}

/** Report a test (the demo's `tstForm`): a result for every item, how, the overall result, the version tested, notes and links. */
function ReportForm({ task, items, versions, draft, setDraft, problem, saving, uploading, removeHeld, onSend, onCancel, me, evidence }: { task: Task; items: string[]; versions: KnownVersion[]; draft: ReportDraft; setDraft: (change: (draft: ReportDraft) => ReportDraft) => void; problem: string | null; saving: boolean; uploading: boolean; removeHeld: boolean; onSend: () => void; onCancel: () => void; me: string; evidence: React.ReactNode }) {
  const [link, setLink] = useState("");
  // From the draft as it is when the change lands, so an upload or a scan answering meanwhile isn't undone by typing.
  const set = (patch: Partial<ReportDraft>) => setDraft((now) => ({ ...now, ...patch }));
  const anyFail = draft.results.includes("failed");
  return (
    // early-input: not needed, it opens only from Report a test, a click on a component that loads its reports after hydration.
    <form
      aria-label="Report a test"
      className="flex flex-col gap-3.5 rounded-[11px] border bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving || uploading || removeHeld) return;
        onSend();
      }}
    >
      <p className="text-[13px] text-muted-foreground">
        Reporting as you{task.assignee === me ? ", the assignee. Your report says “by the assignee”." : "."} A test report isn&apos;t an approval: it doesn&apos;t move the task, approve, merge or release anything.
      </p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-[13.5px] font-semibold">Version you tested</legend>
        {versions.map((v) => (
          <label key={v.key} className="flex items-start gap-2 text-sm">
            <input type="radio" name="tst-version" checked={draft.version === v.key} onChange={() => set({ version: v.key })} />
            <span>
              <span className="font-mono">{v.label}</span>
              {v.current ? <span className="text-faint"> · current</span> : null}
              <br />
              <span className="text-[12.5px] text-faint">{v.sub}</span>
            </span>
          </label>
        ))}
        <span className="text-xs text-faint">Only versions this workroom knows for this task. You can&apos;t type one in.</span>
      </fieldset>
      {items.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          <span className="text-[13.5px] font-semibold">
            Acceptance criteria, as you see them now <span className="font-normal text-faint">· a result for every item</span>
          </span>
          <ol className="flex flex-col">
            {items.map((item, i) => (
              <li key={i} className="flex flex-col gap-1.5 border-t py-2">
                <span className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-faint">{i + 1}</span>
                  <span className="min-w-[160px] flex-1 break-words">{plainLine(item)}</span>
                  <Segments<ItemResult>
                    label={`Result for item ${i + 1}`}
                    value={draft.results[i] ?? ""}
                    items={[["passed", "Passed"], ["failed", "Failed"], ["not_tested", "Not tested"]]}
                    onChange={(value) => {
                      const results = [...draft.results];
                      results[i] = value;
                      set({ results, overall: value === "failed" && draft.overall === "pass" ? "" : draft.overall });
                    }}
                  />
                </span>
                <input className="h-[30px] rounded-md border px-2 text-[13px]" maxLength={1024} value={draft.notes[i] ?? ""} placeholder="Note (optional)" aria-label={`Note for item ${i + 1}`} onChange={(event) => { const notes = [...draft.notes]; notes[i] = event.target.value; set({ notes }); }} />
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">This task has no acceptance criteria, so the report has only an overall result.</p>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-semibold">How you tested</span>
        <Segments label="Method" value={draft.method} items={[["manual", "Manual"], ["automated", "Automated"]]} onChange={(method) => set({ method })} />
        {draft.method === "automated" ? (
          <>
            <input className="h-9 rounded-md border px-2 text-sm" maxLength={64} value={draft.tool} placeholder="Tool, for example vitest" aria-label="Tool" onChange={(event) => set({ tool: event.target.value })} />
            <input className="h-9 rounded-md border px-2 font-mono text-sm" value={draft.run} placeholder="https:// link to the run (optional)" aria-label="Link to the run" onChange={(event) => set({ run: event.target.value })} />
          </>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-semibold">Overall</span>
        <Segments<Overall> label="Overall" value={draft.overall} items={[["pass", "Pass", anyFail ? "Can't pass while an item failed" : undefined], ["fail", "Fail"], ["blocked", "Blocked"]]} onChange={(overall) => set({ overall })} />
        {draft.overall === "blocked" ? <span className="text-[12.5px] text-faint">Say what blocked you in the notes.</span> : null}
      </div>
      <label className="flex flex-col gap-1.5 text-[13.5px] font-semibold">
        <span>
          Notes <span className="font-normal text-faint">· Markdown, optional</span>
        </span>
        <textarea className="min-h-[72px] rounded-md border p-2 text-sm font-normal" maxLength={4096} value={draft.text} onChange={(event) => set({ text: event.target.value })} />
      </label>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-semibold">
          Evidence <span className="font-normal text-faint">· up to 5 files and 10 links</span>
        </span>
        {evidence}
        {draft.links.length ? (
          <ul className="flex flex-col gap-0.5">
            {draft.links.map((l) => (
              <li key={l} className="font-mono text-[12.5px] break-all text-faint">
                {l}
              </li>
            ))}
          </ul>
        ) : null}
        <span className="flex flex-wrap gap-2">
          <input className="h-8 min-w-[180px] flex-1 rounded-md border px-2 font-mono text-sm" value={link} placeholder="https:// a link, shown as text" aria-label="Add a link" onChange={(event) => setLink(event.target.value)} />
          <Button
            type="button"
            kind="ghost"
            size="sm"
            disabled={draft.links.length >= MAX_LINKS}
            onClick={() => {
              const l = link.trim();
              if (!isLink(l) || draft.links.includes(l)) return;
              set({ links: [...draft.links, l] });
              setLink("");
            }}
          >
            Add link
          </Button>
        </span>
      </div>
      {problem ? <Notice tone="warning">{problem}</Notice> : null}
      <div className="flex gap-2">
        {/* Not while a Remove is out or its outcome is unknown: a late remove could land after filing and take a filed file. */}
        <Button type="submit" disabled={saving || uploading || removeHeld}>
          {saving ? "Submitting…" : uploading ? "Uploading…" : "Submit report"}
        </Button>
        {/* Not while a file is uploading: its ID isn't known yet, so Cancel couldn't remove it. */}
        <Button type="button" kind="ghost" disabled={uploading} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One report (the demo's `tstReportRow`): who, how, the version and the result; open, each item and what was written. */
function ReportRow({ api, sender, say, report, me, names, open, onToggle, on, criteria }: { api: SheetApi<Loaded>; sender: Sender; say: (text: string) => void; report: TestReport; me: string; names: Names; open: boolean; onToggle: () => void; on: boolean; criteria: string[] }) {
  const [step, setStep] = useState<"link" | "follow" | "erase" | null>(null);
  const { workspace, task, room } = api.data;
  const tested = splitCriteria(report.criteria);
  const who = nameOf(report.reporter_id, me, names);
  const author = { name: who, kind: kindOf(report.reporter_id), viewer: report.reporter_id === me };
  const mine = report.reporter_id === me;
  const role = roleOf(room, me);
  // Erasure: the reporter, the owner or a human admin, as people. The web's viewer is always a person. Rust decides again.
  const mayErase = !report.erased && !isArchivedRoom(room) && (mine || role === "owner" || role === "admin");
  const fails = report.overall !== "pass";
  const path = `/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task.id)}/test-reports/${encodeURIComponent(report.id)}`;
  const afterErase = (result: GatewayResult<unknown> | null) => {
    if (!result?.ok) return;
    setStep(null);
    say("Erased. The results stay in the history.");
  };
  return (
    <li className="border-b last:border-b-0">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full flex-wrap items-center gap-2.5 px-3 py-2.5 text-left hover:bg-sunk">
        <span className="min-w-[180px] flex-1">
          <span className="font-semibold">{who}</span> <span className="text-faint">· {kindOf(report.reporter_id) === "agent" ? "agent" : "person"}</span>
          {report.by_assignee ? <span className="ml-1.5 rounded-md border px-1.5 text-xs">by the assignee</span> : null}
          <br />
          <span className="text-[12.5px] text-faint">
            {report.method === "automated" ? `Automated${report.tool_label ? ` · ${plainLine(report.tool_label)}` : ""}` : "Manual"} · {targetLabel(report.target)} · {new Date(report.created_at).toISOString().slice(0, 10)}
          </span>
        </span>
        <Status meaning={report.overall === "pass" ? "done" : report.overall === "fail" ? "failed" : "planned"}>{OVERALL_LABELS[report.overall]}</Status>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 pr-3 pb-4 pl-8">
          {report.criteria_changed || !sameItems(tested, criteria) ? <span className="text-[12.5px] text-faint">The acceptance criteria changed since this report. It shows the items as they were tested.</span> : null}
          {report.results.length > 0 ? (
            <ol className="flex list-decimal flex-col gap-1.5 pl-5">
              {report.results.map((item) => (
                <li key={item.item_no}>
                  <span className="flex flex-wrap items-baseline gap-2.5">
                    <span className="min-w-[160px] flex-1 break-words">{plainLine(tested[item.item_no - 1] ?? `Item ${item.item_no}`)}</span>
                    <Status meaning={item.result === "passed" ? "done" : item.result === "failed" ? "failed" : "neutral"}>{RESULT_LABELS[item.result]}</Status>
                  </span>
                  {item.note ? <span className="text-[13px] break-words whitespace-pre-wrap text-muted-foreground">{plainLine(item.note)}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
          {report.erased ? (
            <span className="text-[12.5px] text-faint">What this report said was erased. Its results, version and reporter are kept.</span>
          ) : (
            <>
              {report.notes ? <AgentContent author={author} external={report.external} body={report.notes} /> : null}
              {report.run_link ? <span className="font-mono text-xs break-all text-faint">Run: {report.run_link}</span> : null}
              {report.links.length || report.files?.length ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground">Evidence</span>
                  <ReportFiles workspace={workspace} files={report.files ?? []} />
                  {report.links.map((l) => (
                    <span key={l} className="font-mono text-[12.5px] break-all text-faint">
                      {l}
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          )}
          {report.linked_tasks.length ? (
            <p className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
              <span className="text-faint">Linked</span>
              {report.linked_tasks.map((l) => (
                <span key={l.task_id} className="rounded-md border px-1.5 font-mono">
                  {l.task_id} <span className="font-sans text-faint">{l.relation === "bug" ? "bug" : "follow-up"}</span>
                </span>
              ))}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {mine && fails && on && !report.erased && report.linked_tasks.length < MAX_LINKED ? (
              <>
                <Button kind="ghost" size="sm" onClick={() => setStep("link")}>
                  Link a bug…
                </Button>
                <Button kind="ghost" size="sm" onClick={() => setStep("follow")}>
                  Create a follow-up…
                </Button>
              </>
            ) : null}
            {mayErase ? (
              <Button kind="ghost" size="sm" onClick={() => setStep("erase")}>
                Erase what it says…
              </Button>
            ) : null}
          </div>
          {step === "link" ? <LinkBug api={api} sender={sender} say={say} path={path} report={report} onDone={() => setStep(null)} /> : null}
          {step === "follow" ? <FollowUp api={api} sender={sender} say={say} report={report} onDone={() => setStep(null)} /> : null}
          {step === "erase" ? (
            <div className="flex flex-col gap-2 rounded-[11px] border bg-surface p-3">
              <b>Erase what this report says?</b>
              <span className="text-sm text-muted-foreground">Its notes, item notes, tool, links and files are deleted, and can&apos;t be brought back. The results, the version and who reported stay, so the history and counts stay right.</span>
              <div className="flex gap-2">
                <Button kind="danger" size="sm" disabled={sender.busy} onClick={() => void sender.send(`erase:${report.id}`, `${path}/erase`, {}).then(afterErase)}>
                  Erase
                </Button>
                <Button kind="ghost" size="sm" onClick={() => setStep(null)}>
                  Cancel
                </Button>
              </div>
              <TryAgain sender={sender} intent={`erase:${report.id}`} onAnswer={afterErase} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

const sameItems = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

type TaskRow = { id: string; title: string; key?: string | null };

/** Link a bug (the demo's link step): another task in this room the reporter can read. Only people who can read both see it. */
function LinkBug({ api, sender, say, path, report, onDone }: { api: SheetApi<Loaded>; sender: Sender; say: (text: string) => void; path: string; report: TestReport; onDone: () => void }) {
  const { workspace, task } = api.data;
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [chosen, setChosen] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void clientQuery<{ tasks: TaskRow[] }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks?limit=100`, { signal: controller.signal }).then((read) => {
      if (!controller.signal.aborted) setTasks(read.ok ? read.data.tasks.filter((t) => t.id !== task.id && !report.linked_tasks.some((l) => l.task_id === t.id)) : []);
    });
    return () => controller.abort();
  }, [workspace, task.id, report.linked_tasks]);
  const pick = chosen || tasks?.[0]?.id || "";
  const afterLink = (result: GatewayResult<unknown> | null) => {
    if (!result?.ok) return;
    // The task last sent, as Try again resends it, never whatever the picker shows now.
    const linked = String(sender.lastBody(`link:${report.id}`)?.task_id ?? pick);
    const row = tasks?.find((t) => t.id === linked);
    onDone();
    say(`Linked ${row ? keyOf(row) : linked} as a bug. ${keyOf(task)} didn't move.`);
  };
  return (
    <div className="flex flex-col gap-2 rounded-[11px] border bg-surface p-3">
      <b>Link a bug to this report</b>
      <span className="text-sm text-muted-foreground">Pick a task in this workroom. Only people who can read both see the link. Up to 10.</span>
      <select className="h-9 rounded-md border px-2 text-sm" aria-label="Task to link" value={pick} onChange={(event) => setChosen(event.target.value)}>
        {(tasks ?? []).map((t) => (
          <option key={t.id} value={t.id}>
            {t.key ?? t.id} {plainName(t.title)}
          </option>
        ))}
      </select>
      <div className="flex gap-2">
        <Button size="sm" disabled={!pick || sender.busy} onClick={() => void sender.send(`link:${report.id}`, `${path}/tasks`, { task_id: pick }).then(afterLink)}>
          Link
        </Button>
        <Button kind="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <TryAgain sender={sender} intent={`link:${report.id}`} onAnswer={afterLink} />
    </div>
  );
}

/** Create a follow-up (the demo's follow-up step): an ordinary task, linked to this report. Nothing is copied unless kept here. */
function FollowUp({ api, sender, say, report, onDone }: { api: SheetApi<Loaded>; sender: Sender; say: (text: string) => void; report: TestReport; onDone: () => void }) {
  const { workspace, task } = api.data;
  const template = followUpTemplate(report, task.title);
  const [title, setTitle] = useState(template.title);
  const [body, setBody] = useState(template.body);
  const afterCreate = (result: GatewayResult<unknown> | null) => {
    if (!result?.ok) return;
    const created = result.data as Partial<Task> | null;
    onDone();
    say(created?.id ? `Created ${keyOf({ id: created.id, key: created.key })}, a follow-up to ${keyOf(task)}. ${keyOf(task)} didn't move.` : `Created a follow-up to ${keyOf(task)}. ${keyOf(task)} didn't move.`);
  };
  return (
    <div className="flex flex-col gap-2 rounded-[11px] border bg-surface p-3">
      <b>Create a follow-up to {keyOf(task)}</b>
      <span className="text-sm text-muted-foreground">An ordinary task, linked to this report. Nothing from the report is copied unless you keep it here.</span>
      <label className="flex flex-col gap-1 text-sm">
        Title
        <input className="h-9 rounded-md border px-2" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        What to do
        <textarea className="min-h-[140px] rounded-md border p-2" value={body} onChange={(event) => setBody(event.target.value)} />
      </label>
      <div className="flex gap-2">
        <Button size="sm" disabled={!title.trim() || !body.trim() || sender.busy} onClick={() => void sender.send(`follow:${report.id}`, `/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks`, { title: title.trim(), instructions: body, follow_up_of: task.id, from_report: report.id }).then(afterCreate)}>
          Create task
        </Button>
        <Button kind="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <TryAgain sender={sender} intent={`follow:${report.id}`} onAnswer={afterCreate} />
    </div>
  );
}
