"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { settingsHref } from "../settings/settings-model";
import { plainName } from "@/components/agent-content/text";
import { CommandNotice, useCommands } from "../team/commands";
import { WHAT_AN_APP_IS } from "../settings/release-model";
import { explainPreviewRefusal, explainPublishRefusal, PREVIEW_DIFFERENCES, shortBuild, shortCommit, STORAGE_WARNING } from "./preview-model";
import { explainRollbackRefusal, type ReleasePlan, type ShipTask } from "./ship-model";
import { ShipConfirm } from "./ship-confirm";
import { Status } from "@/components/design-system/status";
import { Button } from "@/components/ui/button";
import { ReadFailure } from "@/components/shell/read-failure";
import { CommitRef } from "./preview-section";
import type { EnvPending } from "./env-model";
import { includesLine, isNotPublished, notPublished, staleReason, type Candidate, type NotPublishedCode, type StaleReason } from "./candidate-model";
import { canGoBack, HISTORY_WORDS, historyAt, historyTime, releaseName, type HistoryRead } from "./release-history";

export const RELEASE_UNAVAILABLE_HERE = "Release isn't available on this Podster deployment, so nothing goes to customers from here.";
export const PRIVATE_CANT_RELEASE = "Only a public workroom can release. This workroom is private, so nothing in it goes live, and Ship offers no release. Its owner can make it public on Brief.";
export const RELEASE_NEEDS_GRANT = "Asking for a release needs your own live deployment grant on this workroom's repository, and Podster's grants read doesn't list one for you.";
export const OTHERS_GIVE_GRANT = "The owner or an admin gives one in Settings → Code and releases.";
export const GIVE_YOURSELF_GRANT = "Give yourself a deployment grant in Settings → Code and releases";

/**
 * Why no release is offered, and where the grant is given: Settings' Code and releases. The owner or an admin, as the
 * release configuration answered them, may give one to themselves; anyone else is told who gives it. Rust decides again.
 */
function NeedsGrant({ roomId, manages }: { roomId: string; manages: boolean }) {
  return (
    <p className="text-muted-foreground">
      {RELEASE_NEEDS_GRANT}{" "}
      {manages ? (
        <>
          <Link href={settingsHref(roomId, "code")} prefetch={false} className="text-primary underline">
            {GIVE_YOURSELF_GRANT}
          </Link>
          .
        </>
      ) : (
        OTHERS_GIVE_GRANT
      )}
    </p>
  );
}
const SAME_BUILD = "Customers get exactly the build the preview shows, so you release what you tried.";
export const ENV_ONLY = "This release carries only changes to the app's variables. The code customers have stays the same.";
export const ENV_UNLISTED = "The app's variables changed since the live release. Ship can't list which, so the approval names them.";
export const RELEASE_STATUS_HIDDEN = "Podster doesn't show you the release status of this workroom's finished tasks, so Ship offers no release here.";
export const STATIC_ENV = "The app's variables changed, but a static site gets none, so there's nothing new to release.";

/**
 * The app's variables a release would change against what's live (decision 277), by name only, never a value: added,
 * changed and removed, as `getAppEnv` compared them. Names are a person's, shown as plain text.
 */
export function EnvChanges({ env }: { env: EnvPending }) {
  if (env === "unlisted") return <p className="text-muted-foreground">{ENV_UNLISTED}</p>;
  const groups = [
    ["Added", env.added],
    ["Changed", env.changed],
    ["Removed", env.removed],
  ] as const;
  return (
    <ul aria-label="Variable changes" className="flex flex-col gap-1">
      {groups
        .filter(([, names]) => names.length > 0)
        .map(([word, names]) => (
          <li key={word}>
            <span className="text-muted-foreground">{word}: </span>
            {names.map((name, i) => (
              <span key={name}>
                {i > 0 ? ", " : null}
                <code className="font-mono">{name}</code>
              </span>
            ))}
          </li>
        ))}
    </ul>
  );
}

/**
 * Where a release comes from (issue 835, slice R3; the demo's source line): "From `main` at a1b2c3d · includes 2 tasks since
 * release 12 (Spanish, Khmer)", only when the room's release candidate is the commit this step would release. The branch
 * name is the room's own setting and the titles agent content, both plain text.
 */
function Source({ candidate, commit, titles, liveName }: { candidate: Candidate; commit: string; titles: Record<string, string>; liveName: string | null }) {
  if (candidate.sha !== commit) return null;
  const named = Object.fromEntries(Object.entries(titles).map(([id, title]) => [id, plainName(title)]));
  return (
    <p className="text-muted-foreground">
      From <code className="font-mono text-foreground">{candidate.branch}</code> at <code className="font-mono text-foreground">{shortCommit(commit)}</code> · {includesLine(candidate, named, liveName)}
    </p>
  );
}

/**
 * The demo's "Not published" panel (`refusedBlock`) after a request the server refused for the release branch (slice R3):
 * what happened, that customers keep what they have, and the way on: the newest build, going back in History, or
 * nothing but waiting for operators. Orange only for a head Podster didn't leave, which needs someone.
 */
function NotPublished({ code, reason = "newer_build", branch, liveName, liveCommit, onNewest, onRetry, onReload, retrying = false, onDismiss }: { code: NotPublishedCode; reason?: StaleReason; branch: string | null; liveName: string | null; liveCommit: string | null; onNewest: () => void; onRetry?: () => void; onReload?: () => void; retrying?: boolean; onDismiss: () => void }) {
  const said = notPublished(code, branch, liveName, liveCommit, reason);
  return (
    <div role="status" data-slot="panel" className="flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface px-5 py-4">
      <span>{said.needs ? <Status meaning="needs-you" needsYou>Not published</Status> : <Status meaning="neutral">Not published</Status>}</span>
      <span className="font-semibold">{said.title}</span>
      <span className="text-muted-foreground">{said.detail}</span>
      <div className="flex flex-wrap gap-2">
        {code === "release_candidate_stale" && reason === "newer_build" ? (
          <Button type="button" size="sm" onClick={onNewest}>
            Release the newest instead
          </Button>
        ) : null}
        {code === "release_would_discard_live" ? (
          <Button asChild size="sm" variant="outline">
            <a href="#ship-history">Roll back…</a>
          </Button>
        ) : null}
        {code === "release_branch_unverified" && onRetry ? (
          <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
            {retrying ? "Trying…" : "Try again"}
          </Button>
        ) : null}
        {code === "merge_not_confirmed" && onReload ? (
          <Button type="button" size="sm" variant="outline" onClick={onReload}>
            Try again
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/**
 * Step 3, Release to customers (decision 266). What it says comes from `releasePlan`, worked out from the server's reads,
 * and every control shows only where a read says this viewer may use it: `mayRelease` is the grants read listing their own
 * live deployment grant, and `managesPreview` the release configuration answering them as the owner or an admin. Rust
 * decides each command again, and its refusal is said here, beside the control. Nothing is shown as done before the answer.
 */
export function ReleaseStep({
  roomId,
  plan,
  mayRelease,
  managesPreview,
  candidate = null,
  titles = {},
  liveName = null,
  liveCommit = null,
}: {
  roomId: string;
  plan: ReleasePlan;
  mayRelease: boolean;
  managesPreview: boolean;
  /** The room's release candidate, where `getReleaseCandidate` answered this viewer (slice R3). */
  candidate?: Candidate | null;
  titles?: Record<string, string>;
  /** The live release's name in History ("r12"), where this viewer is shown one, and its commit. */
  liveName?: string | null;
  liveCommit?: string | null;
}) {
  const commands = useCommands(null);
  const router = useRouter();
  // A request the server refused for the release branch, said as the demo's Not published panel instead of a notice line.
  const [refused, setRefused] = useState<{ code: NotPublishedCode; reason: StaleReason } | null>(null);
  const asked = (path: string, body: Record<string, unknown>, success: string) => {
    setRefused(null);
    return send(path, body, success, {
      explain: explainPublishRefusal,
      onDone: (outcome) => {
        if (outcome.kind === "refused" && isNotPublished(outcome.code)) {
          commands.clear();
          setRefused({ code: outcome.code, reason: staleReason(outcome.details) });
        } else if (outcome.kind === "unknown" && outcome.code === "release_branch_unverified") {
          // GitHub couldn't be read, and the server wrote nothing (slice R3): the demo's panel with Try again, which
          // repeats the same attempt under its key, rather than the "can't tell whether this saved" notice.
          commands.hush();
          setRefused({ code: outcome.code, reason: "newer_build" });
        } else {
          // Anything else, a retry's answer included, is said by the notice line.
          setRefused(null);
        }
      },
    });
  };
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}`;
  const titleOf = (task: ShipTask) => plainName(task.title);

  const askPreview = (task: ShipTask & { mergeSha: string }) =>
    send(`${base}/tasks/${encodeURIComponent(task.id)}/preview`, { commit_sha: task.mergeSha }, "Asked. The preview keeps serving its current build, if it has one, until the new one answers.", { explain: explainPreviewRefusal });

  // Update preview, to the owner and admins only (the release configuration's answer). Rust decides the request again.
  const updatePreview = (task: ShipTask) =>
    managesPreview && task.mergeSha ? (
      <div>
        <ShipConfirm
          kind="ink"
          label="Update preview"
          disabled={retrying}
          title={`Update the preview to commit ${shortCommit(task.mergeSha)}?`}
          description={
            <>
              <p>
                Podster builds merged commit <code className="font-mono">{shortCommit(task.mergeSha)}</code> with the preview&apos;s own store, apart from production&apos;s. The preview keeps showing its current build until the new one answers.
              </p>
              <p>Customers aren&apos;t affected, and nothing is released.</p>
            </>
          }
          confirm="Update preview"
          action={() => askPreview(task as ShipTask & { mergeSha: string })}
          focusAfter={after}
        />
      </div>
    ) : null;
  // The preview doesn't hold the newest merge: said, with Update preview, beside a release already asked for or going live,
  // as the demo's preview panel keeps offering it whenever the preview is behind.
  const behindLine = (task: ShipTask | undefined) =>
    task ? (
      <>
        <p className="text-muted-foreground">
          The preview doesn&apos;t include the newest approved work yet: <span className="text-foreground">{titleOf(task)}</span>, merged as <code className="font-mono">{task.mergeSha ? shortCommit(task.mergeSha) : ""}</code>.
        </p>
        {updatePreview(task)}
      </>
    ) : null;

  let body: React.ReactNode;
  switch (plan.kind) {
    case "unavailable":
      body = <p className="text-muted-foreground">{RELEASE_UNAVAILABLE_HERE}</p>;
      break;
    case "unknown":
      body = <p className="text-muted-foreground">Ship can&apos;t tell whether this workroom has a preview to release from, so it offers no release. Reload to try again.</p>;
      break;
    case "private":
      body = <p className="text-muted-foreground">{PRIVATE_CANT_RELEASE}</p>;
      break;
    case "archived":
      body = <p className="text-muted-foreground">This workroom is archived, so nothing new can be released from it.</p>;
      break;
    case "nothing-new":
      body = <p className="text-muted-foreground">{plan.staticEnv ? STATIC_ENV : "Nothing new to release. Customers have everything approved so far."}</p>;
      break;
    case "unchecked":
      body = (
        <>
          <p className="text-muted-foreground">{plan.hidden ? RELEASE_STATUS_HIDDEN : "Ship couldn't check every finished task's release just now, so it offers no release. Reload to try again."}</p>
          {behindLine(plan.behind)}
        </>
      );
      break;
    case "wait-preview":
      body = <p className="text-muted-foreground">Wait for the preview to finish. {SAME_BUILD}</p>;
      break;
    case "make-preview":
    case "update-preview": {
      const task = plan.kind === "update-preview" ? plan.task : null;
      body = (
        <>
          <p className="text-muted-foreground">
            {task ? (
              <>
                Update the preview first, so it includes the newest approved work: <span className="text-foreground">{titleOf(task)}</span>, merged as <code className="font-mono">{task.mergeSha ? shortCommit(task.mergeSha) : ""}</code>.{" "}
              </>
            ) : (
              <>Make a preview of the approved work first. </>
            )}
            {SAME_BUILD}
          </p>
          {task ? updatePreview(task) : null}
        </>
      );
      break;
    }
    case "waiting":
      body = (
        <p>
          {plan.build ? (
            <>
              A release of build{" "}
              <code className="font-mono" title={plan.build}>
                {shortBuild(plan.build)}
              </code>{" "}
              waits for the owner or an admin to approve it.
            </>
          ) : (
            <>
              A release of commit <code className="font-mono">{shortCommit(plan.release.commit_sha)}</code> waits for the owner or an admin to approve it.
            </>
          )}{" "}
          <span className="text-muted-foreground">Nothing is asked for twice.</span>
        </p>
      );
      body = (
        <>
          {body}
          {behindLine(plan.behind)}
        </>
      );
      break;
    case "going-live":
      body = (
        <p>
          A release of commit <code className="font-mono">{shortCommit(plan.release.commit_sha)}</code> is going out to customers. <span className="text-muted-foreground">It&apos;s live only once Podster has seen it served.</span>
        </p>
      );
      body = (
        <>
          {body}
          {behindLine(plan.behind)}
        </>
      );
      break;
    case "from-preview": {
      const { serving, env, envOnly } = plan;
      const build = serving.build_id;
      body = (
        <>
          {envOnly ? (
            <p className="text-muted-foreground">
              {ENV_ONLY} Customers get build{" "}
              <code className="font-mono text-foreground" title={build}>
                {shortBuild(build)}
              </code>{" "}
              again, with the app&apos;s variables as they are now.
            </p>
          ) : (
            <p className="text-muted-foreground">
              Customers get build{" "}
              <code className="font-mono text-foreground" title={build}>
                {shortBuild(build)}
              </code>
              , exactly what the preview shows{plan.included > 0 ? `: ${plan.included === 1 ? "1 approved change" : `${plan.included} approved changes`}` : ""}.{env ? " It also carries changes to the app's variables." : ""}
            </p>
          )}
          {candidate ? <Source candidate={candidate} commit={serving.commit_sha} titles={titles} liveName={liveName} /> : null}
          {env ? <EnvChanges env={env} /> : null}
          {mayRelease ? (
            <div>
              <ShipConfirm
                kind="ink"
                size="lg"
                label="Release to customers"
                disabled={retrying}
                title={envOnly ? `Release the app's variable changes to customers?` : `Release build ${shortBuild(build)} to customers?`}
                description={
                  <>
                    <p>
                      Once the owner or an admin approves it, Podster puts exactly build <code className="font-mono break-all text-foreground">{build}</code>, commit <code className="font-mono">{shortCommit(serving.commit_sha)}</code>, live{env ? ", with the app's variables as they are then" : ""}. Replacing the preview afterwards doesn&apos;t change what is approved.
                    </p>
                    {envOnly ? <p>{ENV_ONLY}</p> : null}
                    {env ? <p>Changing a variable after you ask ends the release, so you ask again.</p> : null}
                    <p>{PREVIEW_DIFFERENCES}</p>
                    {plan.storage ? <p className="text-foreground">{STORAGE_WARNING}</p> : null}
                    <p>{WHAT_AN_APP_IS}</p>
                  </>
                }
                confirm="Ask to release"
                action={() => asked(`${base}/releases`, { task_id: serving.task_id, commit_sha: serving.commit_sha, from_preview: serving.id }, `Asked. Build ${shortBuild(build)} waits for the owner or an admin to approve it.`)}
                focusAfter={after}
              />
            </div>
          ) : (
            <NeedsGrant roomId={roomId} manages={managesPreview} />
          )}
        </>
      );
      break;
    }
    case "promote-first":
      body = <p className="text-muted-foreground">Nothing new on {candidate ? <code className="font-mono text-foreground">{candidate.branch}</code> : "the release branch"}{liveName ? ` since ${liveName}` : ""}. Customers get only what&apos;s on it, so promote it from the preview above first.</p>;
      break;
    case "candidate": {
      // A separate Release branch (issue 835, slice R5; the demo's separate-branch release card): its head, the candidate.
      const { sha, preview, previewsOn } = plan;
      const branch = candidate?.branch ?? "the release branch";
      body = (
        <>
          {candidate ? <Source candidate={candidate} commit={sha} titles={titles} liveName={liveName} /> : null}
          <p className="text-muted-foreground">{preview ? "The preview shows this build." : "Not previewed yet. A promotion makes a new build, so the preview of the preview branch isn't it."}</p>
          <div className="flex flex-wrap gap-2">
            {!preview && previewsOn && managesPreview ? (
              <ShipConfirm
                kind="plain"
                label="Preview the release candidate"
                disabled={retrying}
                title={`Preview ${branch} at ${shortCommit(sha)}?`}
                description={
                  <>
                    <p>Podster builds the release candidate with the preview&apos;s own store, apart from production&apos;s, and shows it on the preview instead of what it shows now.</p>
                    <p>Customers aren&apos;t affected, and nothing is released.</p>
                  </>
                }
                confirm="Make preview"
                action={() => send(`${base}/release-candidate/preview`, { expected_sha: sha }, "Asked. The preview keeps serving its current build, if it has one, until the release candidate answers.", { explain: explainPreviewRefusal })}
                focusAfter={after}
              />
            ) : null}
            {mayRelease ? (
              <ShipConfirm
                kind="ink"
                size="lg"
                label="Release to customers"
                disabled={retrying}
                title={preview ? `Release build ${shortBuild(preview.build_id)} to customers?` : `Release ${branch} at ${shortCommit(sha)} to customers?`}
                description={
                  <>
                    <p>
                      Once the owner or an admin approves it, Podster puts exactly {preview ? <>build <code className="font-mono break-all text-foreground">{preview.build_id}</code>, </> : null}commit <code className="font-mono">{shortCommit(sha)}</code> on {branch}, live.
                    </p>
                    {preview ? <p>{PREVIEW_DIFFERENCES}</p> : <p className="text-foreground">This build wasn&apos;t previewed. A promotion makes a new build, so no preview has shown it.</p>}
                    {preview?.storage_warning ? <p className="text-foreground">{STORAGE_WARNING}</p> : null}
                    <p>{WHAT_AN_APP_IS}</p>
                  </>
                }
                confirm="Ask to release"
                action={() => asked(`${base}/releases`, { candidate: "release_branch_head", expected_sha: sha, ...(preview ? { from_preview: preview.id } : {}) }, `Asked. ${branch} at ${shortCommit(sha)} waits for the owner or an admin to approve it.`)}
                focusAfter={after}
              />
            ) : null}
          </div>
          {mayRelease ? null : <NeedsGrant roomId={roomId} manages={managesPreview} />}
        </>
      );
      break;
    }
    case "direct": {
      const { task, env, envOnly, previewsOn } = plan;
      body = (
        <>
          <p className="text-muted-foreground">
            {previewsOn ? "Customers already have everything approved so far, so there's no new code to try in a preview." : "Previews are switched off on this Podster deployment, so a release goes out without one."}{" "}
            {envOnly ? (
              <>
                {ENV_ONLY} Customers get merged commit <code className="font-mono text-foreground">{shortCommit(task.mergeSha)}</code> again, with the app&apos;s variables as they are now.
              </>
            ) : (
              <>
                Customers get merged commit <code className="font-mono text-foreground">{shortCommit(task.mergeSha)}</code>: <span className="text-foreground">{titleOf(task)}</span>.{env ? " It also carries changes to the app's variables." : ""}
              </>
            )}
          </p>
          {candidate ? <Source candidate={candidate} commit={task.mergeSha} titles={titles} liveName={liveName} /> : null}
          {env ? <EnvChanges env={env} /> : null}
          {mayRelease ? (
            <div>
              <ShipConfirm
                kind="ink"
                size="lg"
                label="Release to customers"
                disabled={retrying}
                title={envOnly ? `Release the app's variable changes to customers?` : `Release commit ${shortCommit(task.mergeSha)} to customers?`}
                description={
                  <>
                    <p>
                      Once the owner or an admin approves it, Podster uploads exactly commit <code className="font-mono">{shortCommit(task.mergeSha)}</code> from the workroom&apos;s repository and serves it as the workroom&apos;s app{env ? ", with the app's variables as they are then" : ""}. {previewsOn ? "It's the code customers already have." : "Nobody tried it in a preview first."}
                    </p>
                    {envOnly ? <p>{ENV_ONLY}</p> : null}
                    {env ? <p>Changing a variable after you ask ends the release, so you ask again.</p> : null}
                    <p>{WHAT_AN_APP_IS}</p>
                  </>
                }
                confirm="Ask to release"
                action={() => asked(`${base}/releases`, { task_id: task.id, commit_sha: task.mergeSha }, `Asked. Commit ${shortCommit(task.mergeSha)} waits for the owner or an admin to approve it.`)}
                focusAfter={after}
              />
            </div>
          ) : (
            <NeedsGrant roomId={roomId} manages={managesPreview} />
          )}
        </>
      );
      break;
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {refused ? (
        <NotPublished
          code={refused.code}
          reason={refused.reason}
          branch={candidate?.branch ?? null}
          liveName={liveName}
          liveCommit={liveCommit}
          onNewest={() => {
            setRefused(null);
            router.refresh();
          }}
          onRetry={() => void commands.tryAgain()}
          onReload={() => {
            // Nothing was written, so Ship is read again: once the merge is confirmed, it offers the release afresh.
            setRefused(null);
            router.refresh();
          }}
          retrying={retrying}
          onDismiss={() => setRefused(null)}
        />
      ) : null}
      {body}
    </div>
  );
}

/**
 * Releases' History (owner, 2026-11-29; the demo's History under the release step): the room's releases that went live,
 * left, failed or were declined, from `listReleases`, by `releaseHistory`. The server lists each release only to whoever is
 * shown its task's change and numbers them only for whoever sees the whole room, so a row is named r1, r2… only when the
 * server said so. Going back is offered on a release that was live and has been replaced or taken off, only to someone with
 * their own live deployment grant where release controls show at all; it's a new release that needs approval, as any
 * release does, and the dialog says so first. Rust decides it again. Task titles are agent content, shown as plain text.
 * Where the list isn't answered (a guest), it shows each checked task's latest release instead (`taskHistory`).
 */
export function ReleaseHistory({ roomId, history, titles, mayGoBack, repository }: { roomId: string; history: HistoryRead; titles: Record<string, string>; mayGoBack: boolean; repository: string | null }) {
  const commands = useCommands(null);
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const failed = history.kind === "failed" || (history.kind === "tasks" && history.failed);
  const rows = history.kind === "failed" ? [] : history.rows;
  const names = Object.fromEntries(rows.map((row) => [row.release.id, releaseName(row.release)]));
  return (
    <section aria-labelledby="ship-history" className="flex flex-col gap-2.5">
      <h2 id="ship-history" className="text-xs font-semibold tracking-wide text-faint uppercase">
        History
      </h2>
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      <div data-slot="panel" className="rounded-[14px] border border-border bg-surface">
        {failed ? (
          <div className="px-4 py-[13px] text-sm">
            <ReadFailure />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-4 py-[13px] text-sm text-muted-foreground">{history.kind === "tasks" ? "Nothing to show from the tasks Ship read." : "No release has gone live, left or ended yet."}</p>
        ) : (
          <ul aria-label="Release history" className="flex flex-col">
            {rows.map((row) => {
              const commit = shortCommit(row.release.commitSha);
              const words = row.kind === "going" ? null : HISTORY_WORDS[row.kind];
              const name = names[row.release.id];
              const at = historyAt(row.release);
              const title = row.release.taskId ? titles[row.release.taskId] : undefined;
              const back = row.release.rollbackTo ? names[row.release.rollbackTo] : null;
              return (
                <li key={row.release.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-border px-4 py-[13px] text-sm last:border-b-0">
                  {name ? <span className="w-[4ch] shrink-0 font-mono font-medium">{name}</span> : null}
                  <span className="w-[7ch] shrink-0">
                    <CommitRef sha={row.release.commitSha} repository={repository} />
                  </span>
                  <span className="min-w-40 flex-1 break-words">
                    <time dateTime={new Date(at).toISOString()}>{historyTime(at)}</time>
                    {title ? <span className="text-muted-foreground"> · {plainName(title)}</span> : null}
                    {row.release.rollbackTo ? <span className="text-muted-foreground"> · went back to {back ?? "an earlier release"}</span> : null}
                  </span>
                  {words ? <Status meaning={words.meaning}>{words.word}</Status> : null}
                  {mayGoBack && canGoBack(row) ? (
                    <ShipConfirm
                      kind="ghost"
                      size="sm"
                      label="Go back to this"
                      ariaLabel={`Go back to the release of commit ${commit}`}
                      disabled={retrying}
                      title={`Go back to the release of commit ${commit}?`}
                      description={
                        <>
                          <p>
                            This asks for a new release of commit <code className="font-mono">{commit}</code>, which customers had before. It needs approval by the owner or an admin, as any release does, and nothing changes for customers until then.
                          </p>
                          <p>What was released since stays in your code. It&apos;s only taken off the live app.</p>
                        </>
                      }
                      confirm="Ask to go back"
                      action={() =>
                        send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/releases/${encodeURIComponent(row.release.id)}/rollback`, {}, `Asked. Going back to commit ${commit} waits for the owner or an admin to approve it.`, {
                          explain: (code, status) => explainRollbackRefusal(code, explainPublishRefusal, status),
                        })
                      }
                      focusAfter={after}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {history.kind === "rows" && history.more ? <p className="text-[13px] text-muted-foreground">Showing the newest 50 releases.</p> : null}
      {history.kind === "rows" && !history.numbered && rows.length > 0 ? <p className="text-[13px] text-muted-foreground">Only releases of tasks you can see are listed.</p> : null}
      {history.kind === "tasks" && !history.failed && history.checked > 0 ? <p className="text-[13px] text-muted-foreground">Each finished task&apos;s latest release, for the {history.checked === 1 ? "1 task" : `${history.checked} tasks`} Ship read.</p> : null}
    </section>
  );
}
