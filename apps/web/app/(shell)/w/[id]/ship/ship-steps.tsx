import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { Status } from "@/components/design-system/status";
import { visibleText } from "@/lib/public/visible-text";
import { CommitRef } from "./preview-section";
import { approvedWork, confirmingMerges, MAX_TASK_CHECKS, previewPlace, releaseStand, servingMergedAt, type LiveNow, type PreviewPlace, type ReleaseStand, type ShipTask } from "./ship-model";
import type { PreviewRead } from "./preview-model";
import type { TaskRelease } from "../tasks/release-stage";
import { ReadFailure } from "@/components/shell/read-failure";
import { AppDiagram } from "./app-diagram";
import type { RoomAppRead } from "./room-app";
import { SERVICES_LEAD } from "./services-model";

/** A numbered step of Releases: its number is decoration, and its heading names the region. */
export function Step({ n, id, title, chip, children }: { n: number; id: string; title: string; chip?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} data-slot="panel" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-[18px]">
      <div className="flex flex-wrap items-center gap-2.5">
        <span aria-hidden className="grid size-6 place-items-center rounded-full bg-sunk text-xs font-semibold text-muted-foreground">
          {n}
        </span>
        <h2 id={id} className="flex-1 text-[15px] font-semibold">
          {title}
        </h2>
        {chip}
      </div>
      {children}
    </section>
  );
}

const PLACE: Record<PreviewPlace, { word: string; meaning: "done" | "planned" | "neutral" }> = {
  "in-preview": { word: "In the preview", meaning: "done" },
  "not-in": { word: "Not in the preview yet", meaning: "planned" },
  "not-known": { word: "Not known to be in the preview", meaning: "neutral" },
};

const STAND: Partial<Record<ReleaseStand, { word: string; meaning: "building" | "neutral" }>> = {
  waiting: { word: "Release waiting for approval", meaning: "neutral" },
  "going-live": { word: "Going live", meaning: "building" },
  unknown: { word: "Release not shown", meaning: "neutral" },
};

/** Said under approved work whose merge Podster hasn't confirmed yet (issue 951). */
export const CONFIRMING_MERGE = "Podster is still reading these merges back from GitHub. Each can be released once Podster has confirmed it. Reload to check again.";

/**
 * Step 1: approved work that isn't live yet, each merged task with whether the preview includes it (decision 266's
 * "in the preview"), by `previewPlace`. Work already in what customers have (`inLive`) isn't listed, even where its own
 * release was replaced by a later one. Neutral throughout: no answer here says this viewer must act, so nothing is orange.
 * Titles are agent- or person-written and shown as plain text.
 */
export function ApprovedWork({ tasks, read, repository, failedChecks, unchecked, live = null }: { tasks: ShipTask[]; read: PreviewRead; repository: string | null; failedChecks: number; unchecked: number; live?: LiveNow }) {
  const work = approvedWork(tasks, live);
  const confirming = confirmingMerges(tasks);
  const serving = read.kind === "read" ? (read.preview?.serving ?? null) : null;
  const servedAt = servingMergedAt(tasks, serving);
  const previews = read.kind === "read";
  return (
    <>
      {work.length === 0 && confirming.length === 0 ? <p className="text-sm text-muted-foreground">Nothing approved and merged waits to go live. Work you approve shows up here once Podster has merged it.</p> : null}
      {work.length > 0 ? (
        <ul aria-label="Approved, not live yet" className="flex flex-col divide-y divide-border">
          {work.map((task) => {
            const place = PLACE[previewPlace(task, serving, servedAt)];
            const stand = STAND[releaseStand(task)];
            return (
              <li key={task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                <span className="min-w-40 flex-1 break-words">
                  {plainName(task.title)} {task.mergeSha ? <span className="text-faint">· merged as <CommitRef sha={task.mergeSha} repository={repository} /></span> : null}
                </span>
                {previews ? <Status meaning={place.meaning}>{place.word}</Status> : null}
                {stand ? <Status meaning={stand.meaning}>{stand.word}</Status> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {confirming.length > 0 ? (
        <>
          <ul aria-label="Approved, merge not confirmed yet" className="flex flex-col divide-y divide-border">
            {confirming.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                <span className="min-w-40 flex-1 break-words">{plainName(task.title)}</span>
                <Status meaning="building">Confirming merge</Status>
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">{CONFIRMING_MERGE}</p>
        </>
      ) : null}
      {failedChecks > 0 ? <p className="text-sm text-foreground">Ship couldn&apos;t read the release of {failedChecks === 1 ? "1 finished task" : `${failedChecks} finished tasks`}, so this list may be missing some.</p> : null}
      {unchecked > 0 ? <p className="text-sm text-muted-foreground">Ship checked the {MAX_TASK_CHECKS} newest finished tasks. {unchecked === 1 ? "1 older one wasn't" : `${unchecked} older ones weren't`} checked; each task&apos;s Sheet shows where it stands.</p> : null}
    </>
  );
}

/** A server-given address as a link only when it is an https URL, and its text exactly as the server returned it. */
export function ServerLink({ url, children }: { url: string; children: React.ReactNode }) {
  let safe: string | null = null;
  try {
    safe = new URL(url).protocol === "https:" ? url : null;
  } catch {
    safe = null;
  }
  return safe ? (
    <a href={safe} target="_blank" rel="noopener noreferrer" className="text-primary underline">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

/**
 * Infrastructure: only what Podster knows today (decision 267): the app's address, whether release is on, and what is live,
 * by the server's own `served` and address. For the owner and admins, `getRoomApp` (2026-11-29) also draws how the app runs:
 * its hosts, whether its release is static or has code, and the store Podster bound to it. Podster never reads an app's
 * database or the repository's Worker settings, so no table, row count or other binding is shown. Managed databases
 * (issue 892, slice 4) follow in their own section, `services`, by binding name only, with the lead line the design gives;
 * a full database's note and its cleanup window (`cleanup`, rulings 93 and 99) come first, as the demo's `svcFullNote()` does.
 */
export function Infrastructure({ defaultHost, releaseOn, live, repository, settingsHref = null, app = null, databases = [], services = null, cleanup = null }: { cleanup?: React.ReactNode; defaultHost: string | null | undefined; releaseOn: boolean | null; live: { task: ShipTask; release: TaskRelease } | null; repository: string | null; settingsHref?: string | null; app?: RoomAppRead | null; databases?: string[]; services?: React.ReactNode }) {
  return (
    <>
    {cleanup}
    {services ? <p data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-3.5 text-sm text-muted-foreground">{SERVICES_LEAD}</p> : null}
    <section aria-labelledby="ship-infrastructure" data-slot="panel" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-[18px]">
      <h2 id="ship-infrastructure" className="text-[15px] font-semibold">
        What Podster runs for this workroom
      </h2>
      {app?.kind === "app" ? <AppDiagram app={app.app} databases={databases} /> : null}
      {app?.kind === "failed" ? <ReadFailure /> : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Release</dt>
        <dd>
          {releaseOn === null ? "Shown only to the owner and admins" : releaseOn ? "On" : "Off"}
          {settingsHref ? (
            <>
              {" "}
              ·{" "}
              <Link href={settingsHref} prefetch={false} className="text-primary underline">
                Switched in Settings → Code and releases
              </Link>
            </>
          ) : null}
        </dd>
        <dt className="text-muted-foreground">App address</dt>
        <dd className="min-w-0 break-all">{defaultHost === undefined ? "Shown only to the owner and admins" : defaultHost === null ? "None yet. Podster gives the app its address." : <code className="font-mono">{visibleText(defaultHost)}</code>}</dd>
        <dt className="text-muted-foreground">Live now</dt>
        <dd className="min-w-0 break-words">
          {live ? (
            <>
              Commit <CommitRef sha={live.release.commit_sha} repository={repository} /> · {plainName(live.task.title)}
              {live.release.result_url ? (
                <>
                  {" "}
                  · <ServerLink url={live.release.result_url}>Open live app</ServerLink>
                </>
              ) : null}
            </>
          ) : (
            "Nothing Ship read is live."
          )}
        </dd>
      </dl>
      <p className="text-sm text-muted-foreground">Podster doesn&apos;t read an app&apos;s database, so what&apos;s in it isn&apos;t shown.</p>
    </section>
    {services ? (
      <section aria-labelledby="ship-databases" data-slot="panel" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-[18px]">
        <h2 id="ship-databases" className="text-[15px] font-semibold">
          Databases
        </h2>
        {services}
      </section>
    ) : null}
    </>
  );
}
