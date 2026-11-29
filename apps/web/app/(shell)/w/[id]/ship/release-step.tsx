"use client";

import { useRef } from "react";
import { plainName } from "@/components/agent-content/text";
import { CommandNotice, useCommands } from "../team/commands";
import { WHAT_AN_APP_IS } from "../settings/release-model";
import { explainPreviewRefusal, explainPublishRefusal, PREVIEW_DIFFERENCES, shortBuild, shortCommit, STORAGE_WARNING } from "./preview-model";
import { explainRollbackRefusal, type ReleasePlan, type ShipTask } from "./ship-model";
import { ShipConfirm } from "./ship-confirm";
import type { TaskRelease } from "../tasks/release-stage";

export const RELEASE_UNAVAILABLE_HERE = "Release isn't available on this Podster deployment, so nothing goes to customers from here.";
export const PRIVATE_CANT_RELEASE = "Only a public workroom can release. This workroom is private, so nothing in it goes live, and Ship offers no release. Its owner can make it public under Settings.";
export const RELEASE_NEEDS_GRANT = "Asking for a release needs your own live deployment grant on this workroom's repository, and Podster's grants read doesn't list one for you. The owner or an admin gives grants under Settings.";
export const VISIBILITY_UNKNOWN = "Releasing needs a public workroom, and only the owner and admins can see whether this one is public, so Ship offers no release here. The owner or an admin releases from this page.";
const SAME_BUILD = "Customers get exactly the build the preview shows, so you release what you tried.";

/**
 * Step 3, Release to customers (decision 266). What it says comes from `releasePlan`, worked out from the server's reads,
 * and every control shows only where a read says this viewer may use it: `mayRelease` is the grants read listing their own
 * live deployment grant, and `managesPreview` the release configuration answering them as the owner or an admin. Rust
 * decides each command again, and its refusal is said here, beside the control. Nothing is shown as done before the answer.
 */
export function ReleaseStep({ roomId, plan, mayRelease, managesPreview }: { roomId: string; plan: ReleasePlan; mayRelease: boolean; managesPreview: boolean }) {
  const commands = useCommands(null);
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}`;
  const titleOf = (task: ShipTask) => plainName(task.title);

  const askPreview = (task: ShipTask & { mergeSha: string }) =>
    send(`${base}/tasks/${encodeURIComponent(task.id)}/preview`, { commit_sha: task.mergeSha }, "Asked. The preview keeps serving its current build, if it has one, until the new one answers.", { explain: explainPreviewRefusal });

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
    case "visibility-unknown":
      body = <p className="text-muted-foreground">{VISIBILITY_UNKNOWN}</p>;
      break;
    case "archived":
      body = <p className="text-muted-foreground">This workroom is archived, so nothing new can be released from it.</p>;
      break;
    case "nothing-new":
      body = <p className="text-muted-foreground">Nothing new to release. Customers have everything approved so far.</p>;
      break;
    case "unchecked":
      body = <p className="text-muted-foreground">Ship couldn&apos;t check every finished task&apos;s release just now, so it offers no release. Reload to try again.</p>;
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
          {managesPreview && task?.mergeSha ? (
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
          ) : null}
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
      break;
    case "going-live":
      body = (
        <p>
          A release of commit <code className="font-mono">{shortCommit(plan.release.commit_sha)}</code> is going out to customers. <span className="text-muted-foreground">It&apos;s live only once Podster has seen it served.</span>
        </p>
      );
      break;
    case "from-preview": {
      const { serving } = plan;
      const build = serving.build_id;
      body = (
        <>
          <p className="text-muted-foreground">
            Customers get build{" "}
            <code className="font-mono text-foreground" title={build}>
              {shortBuild(build)}
            </code>
            , exactly what the preview shows{plan.included > 0 ? `: ${plan.included === 1 ? "1 approved change" : `${plan.included} approved changes`}` : ""}.
          </p>
          {mayRelease ? (
            <div>
              <ShipConfirm
                kind="ink"
                size="lg"
                label="Release to customers"
                disabled={retrying}
                title={`Release build ${shortBuild(build)} to customers?`}
                description={
                  <>
                    <p>
                      Once the owner or an admin approves it, Podster puts exactly build <code className="font-mono break-all text-foreground">{build}</code>, commit <code className="font-mono">{shortCommit(serving.commit_sha)}</code>, live. Replacing the preview afterwards doesn&apos;t change what is approved.
                    </p>
                    <p>{PREVIEW_DIFFERENCES}</p>
                    {plan.storage ? <p className="text-foreground">{STORAGE_WARNING}</p> : null}
                    <p>{WHAT_AN_APP_IS}</p>
                  </>
                }
                confirm="Ask to release"
                action={() =>
                  send(`${base}/releases`, { task_id: serving.task_id, commit_sha: serving.commit_sha, from_preview: serving.id }, `Asked. Build ${shortBuild(build)} waits for the owner or an admin to approve it.`, { explain: explainPublishRefusal })
                }
                focusAfter={after}
              />
            </div>
          ) : (
            <p className="text-muted-foreground">{RELEASE_NEEDS_GRANT}</p>
          )}
        </>
      );
      break;
    }
    case "direct": {
      const { task } = plan;
      body = (
        <>
          <p className="text-muted-foreground">
            Previews are switched off on this Podster deployment, so a release goes out without one. Customers get merged commit <code className="font-mono text-foreground">{shortCommit(task.mergeSha)}</code>: <span className="text-foreground">{titleOf(task)}</span>.
          </p>
          {mayRelease ? (
            <div>
              <ShipConfirm
                kind="ink"
                size="lg"
                label="Release to customers"
                disabled={retrying}
                title={`Release commit ${shortCommit(task.mergeSha)} to customers?`}
                description={
                  <>
                    <p>
                      Once the owner or an admin approves it, Podster uploads exactly commit <code className="font-mono">{shortCommit(task.mergeSha)}</code> from the workroom&apos;s repository and serves it as the workroom&apos;s app. Nobody tried it in a preview first.
                    </p>
                    <p>{WHAT_AN_APP_IS}</p>
                  </>
                }
                confirm="Ask to release"
                action={() => send(`${base}/releases`, { task_id: task.id, commit_sha: task.mergeSha }, `Asked. Commit ${shortCommit(task.mergeSha)} waits for the owner or an admin to approve it.`, { explain: explainPublishRefusal })}
                focusAfter={after}
              />
            </div>
          ) : (
            <p className="text-muted-foreground">{RELEASE_NEEDS_GRANT}</p>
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
      {body}
    </div>
  );
}

/**
 * Earlier releases a person may go back to (`rollbackRelease`): each finished task whose latest release was served and has
 * since left. Going back is a new release that needs approval, as any release does, and the dialog says so first.
 */
export function GoBack({ roomId, targets, mayRelease }: { roomId: string; targets: { task: ShipTask; release: TaskRelease }[]; mayRelease: boolean }) {
  const commands = useCommands(null);
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  if (targets.length === 0) return null;
  return (
    <section aria-labelledby="ship-earlier" className="space-y-2">
      <h3 id="ship-earlier" className="text-[13px] font-medium">
        Earlier releases
      </h3>
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {targets.map(({ task, release }) => {
          const commit = shortCommit(release.commit_sha);
          return (
            <li key={release.release_id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
              <span className="min-w-0 flex-1 break-words">
                <code className="font-mono">{commit}</code> · {plainName(task.title)} <span className="text-muted-foreground">· {release.state === "replaced" ? "Replaced by a later release" : "Taken off when release was switched off"}</span>
              </span>
              {mayRelease ? (
                <ShipConfirm
                  kind="ghost"
                  size="sm"
                  label="Go back to this release"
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
                    send(`${`/api/v1/workspaces/${encodeURIComponent(roomId)}`}/releases/${encodeURIComponent(release.release_id)}/rollback`, {}, `Asked. Going back to commit ${commit} waits for the owner or an admin to approve it.`, {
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
    </section>
  );
}
