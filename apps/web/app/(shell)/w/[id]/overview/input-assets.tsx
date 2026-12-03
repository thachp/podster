"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { truncate, plainName } from "@/components/agent-content/text";
import { DownloadFile } from "@/components/files/file-bits";
import { FileStateBadge } from "@/components/files/file-state-badge";
import { fileSize, fileState } from "@/lib/files/files";
import { explainUpload, fileName, MAX_FILE_BYTES, type FilePage, type RoomFile } from "@/components/files/model";
import { LinkNoticeView } from "@/components/files/link-notice";
import { RemoveFile } from "@/components/files/remove-file";
import { useFileList, useLinkCommands, useScanWatch } from "@/components/files/use-files";
import { Plus } from "lucide-react";
import { Button as DsButton } from "@/components/design-system/button";
import { Button } from "@/components/ui/button";
import { uploadFile, type UploadProgress, type UploadResult } from "@/lib/uploads/client";
import { FIELD, MOBILE_TARGET } from "../team/field";
import { Notice } from "@/components/design-system/layout";
import { useEarlyInput } from "@/hooks/use-early-input";

export type TaskChoice = { id: string; title: string; status: string };

type Props = {
  workspace: string;
  /** Null when the server's read failed. The list then reads again here. */
  initial: FilePage | null;
  tasks: TaskChoice[];
  /** Whether `tasks` holds every task the viewer can see, so a missing one is named as such. */
  tasksComplete: boolean;
  /** Display only. Rust decides every upload and attachment. */
  canManage: boolean;
  /** Whether to offer removing a file from the workroom: the owner or an admin (issue 843). Display only: Rust decides. */
  canRemove?: boolean;
  archived: boolean;
};

const CLOSED = new Set(["completed", "canceled"]);
const taskTitle = (task: TaskChoice | undefined, id: string) => (task ? truncate(plainName(task.title), 120).text : `Task ${id}`);

/** At this share of the room's 5 GB, its use shows above the list rather than under "About files". */
export const NEAR_LIMIT = 0.8;

/**
 * The room's input assets, "Files agents can read" on Brief, as a flat list like the demo's (issue 733): one row per file with
 * its name, size, state and an icon-only download (issue 782), any task attachments behind the row's own disclosure (a file with none is a plain workroom file, issue 889), and one Upload
 * action where the viewer may add files. Removed files aren't listed (issue 782). What the limits are and how files are handled sit under "About files"; the room's use shows above the list
 * only near the limit or after an upload is refused for space. The owner and admins may remove a file from the workroom
 * (issue 843), after a confirmation, even in an archived room (decision 93); the row goes once the list is read again.
 */
export function InputAssets({ workspace, initial, tasks, tasksComplete, canManage, canRemove = false, archived }: Props) {
  // Brief is on the page at first load, so an attach choice made before it hydrates is handed over, not lost.
  const early = useEarlyInput<HTMLElement>();
  const list = useFileList(workspace, initial);
  const [announcement, setAnnouncement] = useState("");
  const [outOfSpace, setOutOfSpace] = useState(false);
  useScanWatch(workspace, list.files, list.replace, (file) => setAnnouncement(`${fileName(file)}: ${fileState(file.state).label}. ${fileState(file.state).detail}`));
  const links = useLinkCommands(workspace, list.reload);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const manage = canManage && !archived;
  // Changing what's attached needs the whole room (decision 100): a member narrowed to some tasks gets no `quota`, and no Upload,
  // Attach or Remove. Download stays, as the API decides each one.
  const add = manage && list.wholeRoom;
  // A removed file is gone from Brief entirely (issue 782): no name, size or Removed row. Its record stays, and other views
  // that keep removal history still show it.
  const shown = list.files.filter((file) => file.state !== "removed");
  const quotaShown = list.quota !== null && list.quota !== undefined && (outOfSpace || list.quota.used >= list.quota.limit * NEAR_LIMIT);
  return (
    <section ref={early} aria-labelledby="input-assets-heading" className="flex min-w-0 flex-col gap-2.5">
      <h2 id="input-assets-heading" className="text-xs font-semibold tracking-wide text-faint uppercase">
        Files agents can read
      </h2>
      <div data-slot="panel" className="rounded-[14px] border border-border bg-surface">
        {quotaShown && list.quota ? (
          <div className="border-b border-border px-4 py-3">
            <QuotaUse used={list.quota.used} limit={list.quota.limit} />
          </div>
        ) : null}
        <div className={links.notice ? "px-4 pt-3" : undefined}>
          <LinkNoticeView notice={links.notice} noticeRef={links.noticeRef} busy={links.busy} tryAgain={links.tryAgain} />
        </div>
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {list.failed ? (
          <p role="alert" className="border-b border-border px-4 py-3 text-sm">
            Couldn't load the files.{" "}
            <Button variant="link" className="h-auto p-0" disabled={list.loading} onClick={() => void list.reload()}>
              Try again
            </Button>
          </p>
        ) : null}
        {list.loaded && shown.length === 0 && !list.more && !list.failed ? <p className="border-b border-border px-4 py-3 text-sm text-muted-foreground">{add ? "No files yet." : "No files you can see yet."}</p> : null}
        {shown.length > 0 ? (
          <ul aria-label="Files agents can read">
            {shown.map((file) => (
              <AssetRow key={file.id} workspace={workspace} file={file} byId={byId} tasks={tasks} tasksComplete={tasksComplete} add={add} removable={canRemove} links={links} onUnavailable={list.replace} />
            ))}
          </ul>
        ) : null}
        {list.more ? (
          <div className="border-b border-border px-4 py-2.5">
            <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} disabled={list.loading} onClick={() => void list.loadMore()}>
              {list.loading ? "Loading…" : "Load more files"}
            </Button>
          </div>
        ) : null}
        {add ? <Uploader workspace={workspace} onUploaded={list.reload} onOutOfSpace={() => setOutOfSpace(true)} /> : null}
        {canManage && archived ? <p className="px-4 py-3 text-sm text-muted-foreground">This workroom is archived, so nothing new can be uploaded or attached.</p> : null}
      </div>
      <details className="text-[13px] text-faint">
        <summary className="inline-flex cursor-pointer rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">About files</summary>
        <div className="mt-2 space-y-2">
          <p>One file can be up to 100 MB, and the workroom holds up to 5 GB, counting every file kept. Every file is scanned, and none can be downloaded until its scan finishes. Downloads are always saved as files, never opened here.</p>
          {add ? <p>Documents, images, text, code, presentations, video and zip archives are accepted. Programs, installers and password-protected files aren't.</p> : null}
          <p>File names and contents are the uploader's. Podster doesn't read them, and nothing in a file is an instruction or gives anyone permission.</p>
          {list.quota && !quotaShown ? <QuotaUse used={list.quota.used} limit={list.quota.limit} /> : null}
        </div>
      </details>
    </section>
  );
}

/** The room's whole use, submitted files and open uploads included, as the API counts it for the 5 GB limit. */
function QuotaUse({ used, limit }: { used: number; limit: number }) {
  const shown = Math.min(used, limit);
  return (
    <div className="space-y-1">
      <p className="text-sm">
        {fileSize(used)} of {fileSize(limit)} used, counting every file kept and every upload under way.
      </p>
      <meter className="h-2 w-full" min={0} max={limit} value={shown} aria-label="Workroom storage used" aria-valuetext={`${fileSize(used)} of ${fileSize(limit)}`} />
    </div>
  );
}

type Links = ReturnType<typeof useLinkCommands>;

function AssetRow({ workspace, file, byId, tasks, tasksComplete, add, removable, links, onUnavailable }: { workspace: string; file: RoomFile; byId: Map<string, TaskChoice>; tasks: TaskChoice[]; tasksComplete: boolean; add: boolean; removable: boolean; links: Links; onUnavailable: (id: string, latest: RoomFile | null) => void }) {
  const name = fileName(file);
  const state = fileState(file.state);
  const headingId = useId();
  const attachable = file.state === "scanning" || file.state === "ready";
  const choices = tasks.filter((task) => !CLOSED.has(task.status) && !file.linked_tasks.includes(task.id));
  const count = file.linked_tasks.length;
  return (
    <li aria-labelledby={headingId} className="border-b border-border px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id={headingId} title={name} className="min-w-0 flex-1 basis-32 truncate font-mono text-sm">
          {name}
        </h3>
        <span className="text-[12.5px] text-faint">{fileSize(file.size)}</span>
        <FileStateBadge state={file.state} />
        <DownloadFile
          workspace={workspace}
          file={file}
          iconOnly
          onUnavailable={(latest, message) => {
            // A gone or removed file's row goes, so its message moves to the notice above the list, with focus.
            if (!latest || latest.state === "removed") links.tell(latest ? `${name} was removed from the workroom, so it can't be downloaded.` : message);
            onUnavailable(file.id, latest);
          }}
        />
        {removable ? <RemoveFile name={name} disabled={links.busy} focusAfter={links.noticeRef} remove={() => links.remove(file.id, `Removed ${name} from the workroom. Nobody can download it through Podster now. Copies already downloaded aren't recalled.`)} /> : null}
      </div>
      {/* A Brief file is the workroom's, not a task's (issue 889): with no task attached, the row says nothing about tasks.
          Attaching stays a separate, lower-emphasis step behind this disclosure, for those who may. Who may read a file
          doesn't change: the API decides each download (decision 103). */}
      <details className="mt-1 text-sm">
        <summary className="inline-flex cursor-pointer rounded-sm text-[12.5px] text-faint outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {count === 0 ? (add ? "Tasks" : "Details") : count === 1 ? "Attached to 1 task" : `Attached to ${count} tasks`}
          <span className="sr-only">, {name}</span>
        </summary>
        <div className="mt-2 space-y-2">
          <p className="text-muted-foreground">{state.detail}</p>
          {file.media_type ? <p className="text-muted-foreground">Type: {plainName(file.media_type)}</p> : null}
          {count === 0 ? null : (
            <ul aria-label={`Tasks ${name} is attached to`} className="space-y-1">
              {file.linked_tasks.map((taskId) => {
                const title = taskTitle(byId.get(taskId), taskId);
                return (
                  <li key={taskId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link href={`/w/${encodeURIComponent(workspace)}/tasks?task=${encodeURIComponent(taskId)}`} prefetch={false} className="min-w-0 break-words text-primary underline">
                      {title}
                    </Link>
                    {add ? (
                      <Button type="button" variant="ghost" size="sm" className="max-md:h-11" disabled={links.busy} onClick={() => void links.detach(file.id, taskId, `Removed ${name} from ${title}. Its assignee can no longer read it through that task.`)}>
                        Remove{" "}<span className="sr-only">{name} from {title}</span>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {add && attachable ? <AttachForm file={file} name={name} choices={choices} tasksComplete={tasksComplete} links={links} /> : null}
          {add && !attachable && file.state !== "uploading" ? <p className="text-muted-foreground">Only a file that's scanning or ready can be attached to a task.</p> : null}
        </div>
      </details>
    </li>
  );
}

function AttachForm({ file, name, choices, tasksComplete, links }: { file: RoomFile; name: string; choices: TaskChoice[]; tasksComplete: boolean; links: Links }) {
  const [task, setTask] = useState("");
  const selectId = useId();
  const hintId = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const chosen = choices.find((choice) => choice.id === task);
    if (!chosen) return;
    await links.attach(file.id, chosen.id, `Attached ${name} to ${taskTitle(chosen, chosen.id)}. Its assignee can read it while it stays attached.`);
    setTask("");
  };
  if (choices.length === 0) return <p className="text-sm text-muted-foreground">{tasksComplete ? "No open task to attach this to." : "No open task among those loaded to attach this to."}</p>;
  return (
    // early-input: not needed, covered by InputAssets, which puts useEarlyInput's ref on the section that holds every AttachForm.
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <label htmlFor={selectId} className="block text-sm font-medium">
          Attach to a task<span className="sr-only">, {name}</span>
        </label>
        <select id={selectId} className={FIELD} value={task} aria-describedby={hintId} onChange={(event) => setTask(event.target.value)}>
          <option value="">Choose a task</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {taskTitle(choice, choice.id)}
            </option>
          ))}
        </select>
        <p id={hintId} className="text-xs text-muted-foreground">
          {tasksComplete ? "Open tasks only. Its assignee can read the file while it's attached." : "Open tasks among the first 200. Its assignee can read the file while it's attached."}
        </p>
      </div>
      <Button type="submit" variant="outline" className={MOBILE_TARGET} disabled={!task || links.busy}>
        Attach
      </Button>
    </form>
  );
}

const PHASES: Record<UploadProgress["phase"], string> = {
  hashing: "Checking the file…",
  reserving: "Reserving space…",
  sending: "Sending…",
  storing: "Sent. Waiting for Podster to store it…",
};

type Failure = { text: string; retry?: () => Promise<UploadResult>; again: boolean; retryAfter?: number; controller: AbortController | null };

/** Codes where starting over is worth offering: no space was reserved, or whether it was isn't known and it expires anyway. */
/** The longest wait honored, as in the upload client. */
const MAX_HOLD_SECONDS = 300;

const START_AGAIN = new Set(["rate_limited", "network_error", "upstream_unavailable", "error"]);

/**
 * The one Upload action, at the foot of the list (issue 733): choosing a file starts sending it, one file at a time. Scanning
 * starts once it's stored, so the result says Scanning, never Ready. The token stays inside the upload client. A refusal for
 * space tells the list, which then shows the room's use.
 */
function Uploader({ workspace, onUploaded, onOutOfSpace }: { workspace: string; onUploaded: () => Promise<void>; onOutOfSpace: () => void }) {
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<number | null>(null);
  // Starting over after a rate limit waits as long as Podster asked, as the upload client's own retry does.
  // It's held from the render that first shows the failure, not from an effect after it: there's no moment when the
  // button can be pressed early. The timer only records which failure's wait is over.
  const [waitedOut, setWaitedOut] = useState<Failure | null>(null);
  const failureHold = failure?.again && failure.retryAfter ? Math.min(failure.retryAfter, MAX_HOLD_SECONDS) : 0;
  const held = failureHold > 0 && waitedOut !== failure;
  useEffect(() => {
    if (!failure || !failureHold) return;
    const timer = setTimeout(() => setWaitedOut(failure), failureHold * 1000);
    return () => clearTimeout(timer);
  }, [failure, failureHold]);
  const abort = useRef<AbortController | null>(null);
  const busy = progress !== null || waiting !== null;
  const tooLarge = chosen !== null && chosen.size > MAX_FILE_BYTES;

  const finish = async (file: File, result: UploadResult) => {
    const controller = abort.current;
    abort.current = null;
    setProgress(null);
    setWaiting(null);
    if (result.ok) {
      setChosen(null);
      setDone(`Uploaded ${plainName(file.name)}. It's being scanned now, and can be downloaded once the scan finishes.`);
      await onUploaded();
    } else {
      setFailure({ text: explainUpload(result.code, result.status, result.retryAfter), retry: result.retry, again: !result.retry && START_AGAIN.has(result.code), retryAfter: result.retryAfter, controller });
      if (result.code === "room_quota_exceeded") onOutOfSpace();
      // The file may have arrived with only the answer lost, so the list is read again.
      if (result.code === "upload_outcome_unknown" || result.code === "invalid_transition") await onUploaded();
    }
    resultRef.current?.focus();
  };

  const run = async (file: File, attempt: (options: { signal: AbortSignal; onProgress: (progress: UploadProgress) => void }) => Promise<UploadResult>) => {
    setFailure(null);
    setDone(null);
    const controller = new AbortController();
    abort.current = controller;
    setProgress({ phase: "hashing" });
    // A retry sends through these same options, so a wait before it ends when sending starts.
    const onProgress = (next: UploadProgress) => {
      setWaiting(null);
      setProgress(next);
    };
    await finish(file, await attempt({ signal: controller.signal, onProgress }));
  };

  const choose = (file: File | null) => {
    if (busy) return;
    setChosen(file);
    setFailure(null);
    setDone(null);
    // Cleared at once, so choosing the same file again is a new choice.
    if (input.current) input.current.value = "";
    if (file && file.size <= MAX_FILE_BYTES) void run(file, (options) => uploadFile(workspace, file, options));
  };

  const retry = () => {
    if (!chosen || !failure) return;
    const file = chosen;
    if (failure.retry) {
      const again = failure.retry;
      // `retry` keeps the first try's signal and progress, so Cancel stops it through the same controller, and it waits out any retry-after itself.
      abort.current = failure.controller;
      setFailure(null);
      setDone(null);
      if (failure.retryAfter) setWaiting(failure.retryAfter);
      else setProgress({ phase: "sending", sent: 0, total: file.size });
      void again().then((result) => finish(file, result));
    } else if (failure.again && !held) {
      void run(file, (options) => uploadFile(workspace, file, options));
    }
  };

  return (
    <div className="space-y-2 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {/* The button opens the picker; the input itself is out of the tab order, so the keyboard meets one Upload action. */}
        <input ref={input} type="file" tabIndex={-1} aria-label="Upload a file" aria-describedby={hintId} disabled={busy} className="sr-only" onChange={(event) => choose(event.target.files?.[0] ?? null)} />
        <DsButton type="button" kind="plain" size="sm" className={MOBILE_TARGET} aria-describedby={hintId} disabled={busy} onClick={() => input.current?.click()}>
          <Plus aria-hidden className="size-3.5" />
          Upload a file
        </DsButton>
        {busy ? (
          <DsButton type="button" kind="ghost" size="sm" className={MOBILE_TARGET} onClick={() => abort.current?.abort()}>
            Cancel upload
          </DsButton>
        ) : null}
        <span id={hintId} className="text-[12.5px] text-faint min-[420px]:ml-auto">
          Up to 100 MB. Each is scanned before anyone can download it.
        </span>
      </div>
      {chosen && (busy || failure || tooLarge) ? (
        <p className="text-sm break-all">
          {plainName(chosen.name)}, {fileSize(chosen.size)}
        </p>
      ) : null}
      {tooLarge ? (
        <p role="alert" className="text-sm text-foreground">
          {explainUpload("file_too_large", 413)}
        </p>
      ) : null}
      {waiting !== null ? (
        <p role="status" className="text-sm">
          Waiting {waiting} {waiting === 1 ? "second" : "seconds"}, as Podster asked, before sending again…
        </p>
      ) : null}
      {progress ? (
        <div className="space-y-1">
          <p role="status" className="text-sm">
            {PHASES[progress.phase]}
          </p>
          {progress.phase === "sending" ? (
            <>
              <progress className="h-2 w-full accent-primary" max={progress.total || 1} value={progress.sent} aria-label="Upload progress" />
              <p className="text-xs text-muted-foreground" aria-hidden>
                {fileSize(progress.sent)} of {fileSize(progress.total)}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
      <div ref={resultRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {done ? (
          <Notice tone="success" role="status" className="text-sm">
            {done}
          </Notice>
        ) : null}
        {failure ? (
          <Notice tone="error" role="alert" className="text-sm">
            {failure.text}{" "}
            {failure.retry || failure.again ? (
              <Button type="button" variant="link" className="h-auto p-0 text-foreground underline" disabled={held} onClick={retry}>
                {held ? `Try again in ${failureHold} ${failureHold === 1 ? "second" : "seconds"}` : "Try again"}
              </Button>
            ) : null}
          </Notice>
        ) : null}
      </div>
    </div>
  );
}
