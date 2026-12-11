"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Status } from "@/components/design-system/status";
import { type SheetApi } from "@/components/sheet/target-sheet";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { DEMO_NOT_APP, demoUrl, explainDemoRefusal, failureText, revisionChips, revisionFrom, serves, shortBuild, shortCommit, shortRevision, type Demo, type DemoRevision } from "../design/model";
import { useIntentKey } from "./task-actions";
import { isArchivedRoom, roleOf } from "./task-model";
import type { LoadedTask } from "./task-sheet";

/**
 * A task's Demo and Design reference sections (issue 979, DESIGN-DEMO.md sections 4, 5 and 7; the demo's `demoTaskSection()`
 * and `demoRefSection()`). They read the room's Demo through the gateway, as the Design page does, and say only what that
 * read and the task read give. Rust decides every request again. A Demo opens only on its own host, in a new tab: nothing
 * here frames or fetches one, and a task's or mockup's words are shown as plain text.
 */

/** A task's design references, as the task read names them: no host, which only `getDemo` gives to a viewer who may have it. */
export type DesignRef = { revision_id: string; commit_sha: string; build_id: string | null; path: "mockup/" };

/** Where a reference can be at most, as the server holds it. */
export const REFS_MAX = 5;

type DemoRead = { state: "loading" } | { state: "absent" } | { state: "failed" } | { state: "ok"; demo: Demo };

/** The room's Demo, read once per Sheet and again after a publish. A deployment without Design answers 404: then nothing shows. */
export function useRoomDemo(workspace: string) {
  const [read, setRead] = useState<DemoRead>({ state: "loading" });
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void clientQuery<Demo>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/demo`, { signal: abort.signal }).then(
      (result) => {
        if (abort.signal.aborted) return;
        // Only a read shaped like the Demo counts; anything else shows nothing rather than guessing.
        if (result.ok) setRead(result.data && typeof result.data === "object" && Array.isArray(result.data.revisions) ? { state: "ok", demo: result.data } : { state: "failed" });
        else setRead(result.status === 404 || result.status === 403 ? { state: "absent" } : { state: "failed" });
      },
      () => undefined,
    );
    return () => abort.abort();
  }, [workspace, seq]);
  const reload = useCallback(() => setSeq((n) => n + 1), []);
  return { read, reload };
}

function OpenDemo({ host, primary = false }: { host: string | null | undefined; primary?: boolean }) {
  const url = demoUrl(host);
  if (!url) return null;
  return (
    <Button asChild kind={primary ? "ink" : "plain"} size="sm">
      <a href={url} target="_blank" rel="noopener noreferrer">
        Open demo
      </a>
    </Button>
  );
}

const live = (revision: DemoRevision) => revision.state !== "failed" && revision.state !== "retired";

/** The commit this task's latest submission names, if the viewer's read shows it. */
export function latestCommit(data: Pick<LoadedTask, "task" | "submissions">) {
  const latest = data.submissions.find((submission) => submission.submission_no === data.task.submission_no);
  const sha = latest?.commit_sha;
  return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * Who may publish a draft from this task's commit, as far as the reads say (section 5): the owner and human admins; the
 * task's reviewer for the submission waiting on them; its accepted assignee, who also needs a Demo grant that no read shows
 * yet, so the server decides that part.
 */
export function mayPublishDraft(data: Pick<LoadedTask, "task" | "room">, me: string) {
  const role = roleOf(data.room, me);
  if (role === "owner" || role === "admin") return true;
  if (data.task.reviewer === me && data.task.status === "submitted") return true;
  return data.task.assignee === me && (data.task.status === "accepted" || data.task.status === "submitted");
}

const PUBLISH_WHO = "The owner, a human admin, this task's reviewer, or its assignee with a Demo grant can publish it";

/**
 * On a task's Sheet: the Demo revision from its latest submission's commit, or publishing a draft from it, and what
 * approving the review does. Shown while Design is on, or while this task has revisions; never in a locked room.
 */
export function TaskDemoSection({ api, me, demoRead, onPublished }: { api: SheetApi<LoadedTask>; me: string; demoRead: DemoRead; onPublished: () => void }) {
  const { data } = api;
  const { task } = data;
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const commit = latestCommit(data);
  const key = useIntentKey(`demo-draft:${task.id}:${commit ?? ""}`);
  if (demoRead.state !== "ok") return null;
  const demo = demoRead.demo;
  if (demo.locked) return null;
  const mine = demo.revisions.filter((revision) => revision.task_id === task.id);
  if (!demo.enabled && mine.length === 0) return null;
  if (!commit && mine.length === 0) return null;
  const off = !demo.enabled;
  const archived = isArchivedRoom(data.room);
  const atHead = commit ? mine.find((revision) => revision.commit_sha === commit && live(revision)) : undefined;
  const failed = commit ? mine.find((revision) => revision.commit_sha === commit && revision.state === "failed") : undefined;
  const may = mayPublishDraft(data, me) && !off && !archived;
  const why = off ? "Design is off. Turn it on in Settings to publish." : archived ? "This workroom is archived." : PUBLISH_WHO;

  const publish = async () => {
    if (!commit || pending) return;
    setPending(true);
    setNotice(null);
    const result = await clientCommand<{ revision_id: string; state: string }>(`/api/v1/workspaces/${encodeURIComponent(data.workspace)}/demo/revisions`, { task_id: task.id, commit_sha: commit }, { idempotencyKey: key });
    setPending(false);
    if (result.ok) {
      setNotice(`Asked to publish a draft from ${shortCommit(commit)}. It gets its own address once it's uploaded, Room only.`);
      onPublished();
    } else setNotice(result.status === 0 || result.status >= 500 ? "We can't tell whether that went through. Publish again: the same request can't make a second draft." : explainDemoRefusal(result.code, result.status));
  };

  return (
    <section aria-label="Demo" className="space-y-3">
      <h2 className="text-sm font-semibold">Demo</h2>
      <p role="note" className="text-[13.5px] text-muted-foreground">
        {DEMO_NOT_APP}
      </p>
      {atHead ? (
        <div className="flex flex-col gap-2.5 rounded-[11px] border bg-surface p-4">
          <span className="text-[14.5px]">
            Demo revision{" "}
            <span className="font-mono" title={atHead.id}>
              {shortRevision(atHead.id)}
            </span>{" "}
            from this commit, <span className="font-mono">{shortCommit(atHead.commit_sha)}</span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            {revisionChips(atHead, demo.current_revision_id).map((chip) => (
              <Status key={chip.text} meaning={chip.meaning}>
                {chip.text}
              </Status>
            ))}
            {atHead.build_id ? (
              <span className="font-mono text-[12.5px] text-faint" title={atHead.build_id}>
                {shortBuild(atHead.build_id)}
              </span>
            ) : null}
          </span>
          {serves(atHead) && demoUrl(atHead.host) ? (
            <>
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[12.5px] text-faint">{atHead.host}</span>
                <OpenDemo host={atHead.host} primary={task.status === "submitted" && task.reviewer === me} />
              </span>
              <span className="text-[12.5px] text-faint">{atHead.state === "approved" ? "Approved. Its address keeps serving until someone retires it." : "A draft is always Room only, whatever the Demo's access setting."}</span>
            </>
          ) : null}
        </div>
      ) : commit ? (
        <div className="flex flex-col gap-2.5 rounded-[11px] border bg-surface p-4">
          <span className="text-[14.5px]">
            No Demo revision from this commit, <span className="font-mono">{shortCommit(commit)}</span>, yet.
          </span>
          {failed ? (
            <div role="alert" className="flex flex-col gap-1 rounded-lg border border-border bg-sunk p-3">
              <b className="font-semibold">
                Not published: <span className="font-mono">{failed.failure_code}</span>
              </b>
              <span className="text-[13.5px] text-muted-foreground">{failureText(failed.failure_code)}</span>
            </div>
          ) : null}
          <span>
            <Button kind="plain" size="sm" disabled={!may || pending} title={may ? undefined : why} onClick={() => void publish()}>
              {pending ? "Publishing…" : `Publish a draft from ${shortCommit(commit)}`}
            </Button>
          </span>
          <span className="text-[12.5px] text-faint">Who can publish a draft: the owner, human admins, this task&apos;s assignee while it holds a Demo grant, and this task&apos;s reviewer for the submission they review. Only mockup/ is read, and the commit may change nothing outside it.</span>
        </div>
      ) : null}
      {task.status === "submitted" ? (
        <p className="rounded-[11px] border bg-surface p-3 text-[13.5px]">
          {atHead ? `Approving this review approves ${shortRevision(atHead.id)}. Approving a Demo revision merges, releases and deploys nothing.` : "This submission's commit has no Demo revision, so approving it approves none. Publish a draft first to review it as a Demo."}
        </p>
      ) : null}
      {off ? (
        <p className="rounded-lg border border-border bg-sunk p-3 text-[13.5px]">
          <b className="font-semibold">Design is off.</b> <span className="text-muted-foreground">Publishing is refused. Revisions already served keep their addresses.</span>
        </p>
      ) : null}
      <p role="status" className="text-sm empty:hidden">
        {notice}
      </p>
    </section>
  );
}

/**
 * Any task's Design reference (section 7): up to five approved revisions. Whoever may edit the task links and unlinks them,
 * sending the task's version, which a change raises. Linking needs Design on; unlinking doesn't. References the viewer
 * can't see aren't listed, and the server keeps them. Shown while Design is on, or
 * while the task has references. A host shows only where the Demo read gave this viewer one.
 */
export function TaskDesignRefs({ api, refs, demoRead, mayEdit }: { api: SheetApi<LoadedTask>; refs: DesignRef[]; demoRead: DemoRead; mayEdit: boolean }) {
  const { data } = api;
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState("");
  const field = useId();
  const key = useIntentKey(`design-refs:${data.task.version}:${refs.map((ref) => ref.revision_id).join(",")}:${pick}`);
  if (demoRead.state !== "ok" || demoRead.demo.locked) return null;
  const demo = demoRead.demo;
  if (!demo.enabled && refs.length === 0) return null;
  const byId = new Map(demo.revisions.map((revision) => [revision.id, revision]));
  const pickable = demo.revisions.filter((revision) => revision.state === "approved" && !refs.some((ref) => ref.revision_id === revision.id));
  const chosen = pickable.find((revision) => revision.id === pick) ?? pickable[0];
  const archived = isArchivedRoom(data.room);
  const edit = mayEdit && !archived;

  const save = async (ids: string[]) => {
    const result = await api.run((binding) => clientCommand(`/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(data.task.id)}/design-refs`, { version: binding.version, revision_ids: ids }, { method: "PUT", idempotencyKey: key }), explainDemoRefusal);
    if (result?.ok) setPicking(false);
  };

  return (
    <section aria-label="Design reference" className="space-y-2">
      <h2 className="text-sm font-semibold">
        Design reference{" "}
        <span className="font-normal text-faint">
          {refs.length} of {REFS_MAX}
        </span>
      </h2>
      {refs.length > 0 ? (
        <ul aria-label="Design references" className="rounded-[11px] border bg-surface px-4">
          {refs.map((ref) => {
            const revision = byId.get(ref.revision_id);
            const host = revision?.host ?? null;
            return (
              <li key={ref.revision_id} className="flex flex-wrap items-center gap-2 border-b border-border py-2.5 last:border-b-0">
                <span className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                  <span>
                    <span className="font-mono" title={ref.revision_id}>
                      {shortRevision(ref.revision_id)}
                    </span>
                    {revision ? <span className="text-faint"> · {revisionFrom(revision, plainName)}</span> : null}
                  </span>
                  <span className="font-mono text-[12.5px] text-faint">
                    {ref.path} · {shortCommit(ref.commit_sha)}
                    {ref.build_id ? ` · ${shortBuild(ref.build_id)}` : ""}
                  </span>
                  {demoUrl(host) ? null : <span className="text-[12.5px] text-faint">Read the source from the repository at {shortCommit(ref.commit_sha)}, in mockup/.</span>}
                </span>
                <OpenDemo host={host} />
                {edit ? (
                  <Button kind="ghost" size="sm" disabled={api.saving} onClick={() => void save(refs.filter((other) => other.revision_id !== ref.revision_id).map((other) => other.revision_id))}>
                    Unlink
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[13.5px] text-muted-foreground">No approved design linked.</p>
      )}
      {edit && demo.enabled && refs.length < REFS_MAX && pickable.length > 0 ? (
        picking ? (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={field} className="sr-only">
              Approved revision
            </label>
            <select id={field} value={chosen?.id ?? ""} onChange={(event) => setPick(event.target.value)} className="h-[34px] min-w-[180px] flex-1 rounded-md border border-control bg-surface px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              {pickable.map((revision) => (
                <option key={revision.id} value={revision.id}>
                  {shortRevision(revision.id)} · {revisionFrom(revision, plainName)}
                </option>
              ))}
            </select>
            <Button kind="plain" size="sm" disabled={api.saving || !chosen} onClick={() => chosen && void save([...refs.map((ref) => ref.revision_id), chosen.id])}>
              Link
            </Button>
            <Button kind="ghost" size="sm" disabled={api.saving} onClick={() => setPicking(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button kind="ghost" size="sm" onClick={() => setPicking(true)}>
            Link an approved revision
          </Button>
        )
      ) : refs.length >= REFS_MAX ? (
        <p className="text-[12.5px] text-faint">5 is the most a task can reference.</p>
      ) : null}
      <p className="text-[12.5px] text-faint">Linking one doesn&apos;t change what this task asks for. A later approved revision doesn&apos;t move it.</p>
    </section>
  );
}
