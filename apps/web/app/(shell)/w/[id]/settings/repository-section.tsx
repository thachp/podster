"use client";

import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { FIELD } from "../team/field";
import { StateBadge } from "./state-badge";
import { dayOf, describe, explainRepositoryRefusal, isUpstream, minuteOf, nameProblem, publicWarning, repositoryUrl, REQUESTS_CLOSED, retryOffered, type RoomRepository } from "./repository-model";
import { Notice } from "@/components/design-system/layout";
import { Button } from "@/components/design-system/button";
import { UpstreamPicker } from "../../../workrooms/new/upstream-picker";
import { explainLinkRefusal, keepReturn, type CallbackOutcome, type UpstreamOffer, type UpstreamPick } from "../../../workrooms/new/upstream-model";

/**
 * Linking the person's own repository to this room again (issue 741, EXISTING-REPO.md section 3: "Try again" and "Use a
 * new repository instead"), offered after Start a workroom's link was refused once the room existed. `offer` is the
 * installations read, which alone says the choice is on; `outcome` is GitHub's word when the person comes back here.
 */
export type Relink = { offer: Exclude<UpstreamOffer, { kind: "hidden" }>; outcome: CallbackOutcome | null };

function Warning({ name, organization }: { name?: string; organization: string | null | undefined }) {
  return (
    <span className="block space-y-2">
      {name ? (
        <span className="block">
          Name: <span className="break-all font-mono">{name}</span>
        </span>
      ) : null}
      {publicWarning(organization).map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </span>
  );
}

/**
 * The room's managed repository in Workroom Settings (M5 step 9(a), ADR 0009). Shown only while the server answers the
 * repository read, so with managed repositories switched off nothing here renders. Everything is the server's state; the
 * owner's and admins' controls are offered from it as a hint, and Rust decides every request.
 */
export function RepositorySection({ roomId, state, runsRepository, archived, relink = null }: { roomId: string; state: RoomRepository; runsRepository: boolean; archived: boolean; relink?: Relink | null }) {
  // `authority: true` on these commands is a no-op today: they send no policy version. Kept so they can't take an unchecked one if they ever gain one.
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  const { send, clear, retrying } = commands;
  const ids = { name: useId(), problem: useId(), hint: useId() };
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const after = useRef<HTMLDivElement>(null);
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/repository`;
  const shown = describe(state);
  const { request, repository } = state;
  const problem = nameProblem(name);
  const busy = retrying;
  // Display only: present for the owner and admins when the API could read it. The request command checks the delegation again.
  const delegated = state.delegated;
  // Display only: the API says this owner or admin isn't someone the deployment lets ask. The commands refuse it themselves.
  const closed = runsRepository && state.may_request === false;
  const mayAsk = runsRepository && !closed && !archived && !request && !repository;
  // A link that failed (issue 741, EXISTING-REPO.md section 3): another repository, or a new one, replaces it. Display only:
  // the room refuses it while the failed request still holds a working copy awaiting its delete, and counts it again.
  const replaceable = runsRepository && !closed && !archived && !repository && request?.state === "failed" && request.source === "upstream";
  const fullName = repository ? visibleText(repository.full_name) : null;
  const url = repository ? repositoryUrl(repository.full_name) : null;
  // A working copy of the person's own repository (issue 741): its name and visibility are GitHub's last report, display only.
  const upstream = isUpstream(state);
  const upstreamName = repository?.upstream_full_name ? visibleText(repository.upstream_full_name) : null;
  const upstreamUrl = repository?.upstream_full_name ? repositoryUrl(repository.upstream_full_name) : null;

  const create = () => send(base, { name, visibility: "public" }, "Asked for the repository. Setup runs now; reload to see the result.", { authority: true, explain: explainRepositoryRefusal, onOk: () => setName("") });
  const retry = () => send(`${base}/retry`, {}, "Setup is running again. Reload to see the result.", { authority: true, explain: explainRepositoryRefusal });

  // Try again, or a new repository instead. Back from GitHub, the person is already trying again.
  const [relinking, setRelinking] = useState<"choose" | "link" | "new">(relink?.outcome ? "link" : "choose");
  const [pick, setPick] = useState<UpstreamPick | null>(null);
  const [linking, setLinking] = useState(false);
  const offersRelink = delegated !== false && ((relink !== null && mayAsk) || replaceable);
  const mayCreate = (mayAsk || replaceable) && delegated !== false;
  // The gateway's own link route, which reads both IDs again with the person's GitHub token. A new intent gets a new key; after
  // an unknown outcome, sending the same pick again repeats it under the same one.
  const link = async () => {
    if (!pick || linking || busy) return;
    setLinking(true);
    try {
      await send(`/api/workspaces/${encodeURIComponent(roomId)}/repository/link`, { upstream_repo_id: pick.repository.id, installation_id: pick.installation_id }, "Asked to link your repository. Setting up the working copy runs now; reload to see the result.", {
        explain: explainLinkRefusal,
        focus: true,
      });
    } finally {
      setLinking(false);
    }
  };

  return (
    <div className="space-y-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label={shown.label} meaning={shown.meaning} />
        <span className="text-sm">{shown.text}</span>
      </div>

      {repository ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Source</dt>
          <dd>{upstream ? "Your GitHub repository, through a working copy" : "A new repository Podster set up"}</dd>
          {upstream ? (
            <>
              <dt className="text-muted-foreground">Your repository</dt>
              <dd className="min-w-0 break-all font-mono">
                {upstreamName && upstreamUrl ? (
                  <a href={upstreamUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline">
                    {upstreamName}
                  </a>
                ) : (
                  (upstreamName ?? <span className="font-sans text-muted-foreground">Not read yet</span>)
                )}
              </dd>
              <dt className="text-muted-foreground">Its visibility</dt>
              <dd>{repository.upstream_visibility === "public" ? "Public on GitHub" : repository.upstream_visibility === "private" ? "Private on GitHub" : "Not read yet"}</dd>
              <dt className="text-muted-foreground">Last synced</dt>
              <dd>{repository.synced_at ? minuteOf(repository.synced_at) : "Not yet"}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{upstream ? "Working copy" : "Repository"}</dt>
          <dd className="min-w-0 break-all font-mono">
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline">
                {fullName}
              </a>
            ) : (
              fullName
            )}
          </dd>
          <dt className="text-muted-foreground">Visibility</dt>
          <dd>{repository.visibility === "public" ? "Public on GitHub" : "Private on GitHub"}</dd>
          <dt className="text-muted-foreground">Default branch</dt>
          <dd className="min-w-0 break-all font-mono">{visibleText(repository.default_branch)}</dd>
          <dt className="text-muted-foreground">Last checked</dt>
          <dd>{repository.verified_at === null ? "Not yet" : dayOf(repository.verified_at)}</dd>
          {repository.status_reason ? (
            <>
              <dt className="text-muted-foreground">Reason</dt>
              <dd className="break-all font-mono">{visibleText(repository.status_reason)}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {request && !repository ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          {upstream ? (
            <>
              <dt className="text-muted-foreground">Source</dt>
              <dd>Your GitHub repository, through a working copy</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{upstream ? "Working copy's name" : "Name asked for"}</dt>
          <dd className="min-w-0 break-all font-mono">{visibleText(request.name)}</dd>
          <dt className="text-muted-foreground">Asked on</dt>
          <dd>{dayOf(request.requested_at)}</dd>
          {request.state === "failed" || request.state === "uncertain" ? (
            <>
              <dt className="text-muted-foreground">Attempts left</dt>
              <dd>{request.attempts_left}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {closed && !archived && !repository && (!request || retryOffered(state)) ? (
        <Notice tone="warning" role="note" className="text-sm">
          {REQUESTS_CLOSED}
        </Notice>
      ) : null}
      {runsRepository && !closed && retryOffered(state) && !archived ? (
        <div className="space-y-1">
          <p id={ids.hint} className="text-sm text-muted-foreground">
            {request?.attempts_left === 1 ? "1 attempt left." : `${request?.attempts_left} attempts left.`} A retry may be refused as too soon: setup waits a minute after a run, doubling up to an hour.
          </p>
          <ConfirmAction label="Retry setup" describedBy={ids.hint} disabled={busy} title="Retry setting up this workroom's repository?" description={<Warning organization={state.organization} />} confirm="Retry setup" action={retry} focusAfter={after} />
        </div>
      ) : null}
      {runsRepository && request && !repository && (request.state === "failed" || request.state === "uncertain") && request.attempts_left === 0 ? (
        <p className="text-sm text-muted-foreground">Setup has run as many times as a workroom is allowed, and it can&apos;t be reset yet.</p>
      ) : null}

      {mayAsk && delegated === false ? (
        <Notice tone="warning" role="note" className="text-sm">
          A Podster operator has taken managed repositories away from this workroom&apos;s organization, so a repository can&apos;t be created here. Only an operator can restore it.
        </Notice>
      ) : null}
      {offersRelink && relinking !== "new" ? (
        <div className="space-y-3">
          {relinking === "choose" ? (
            replaceable ? (
              <p className="text-sm text-muted-foreground">
                Or start over: try again with another repository, or use a new repository instead. Either replaces this failed request and counts toward today&apos;s limit of repository requests.
              </p>
            ) : (
              <Notice tone="warning" role="note" className="text-sm">
                Your repository wasn&apos;t linked, so this workroom has no repository yet. Nothing was recorded for it.
              </Notice>
            )
          ) : relink ? (
            <UpstreamPicker offer={relink.offer} outcome={relink.outcome} pick={pick} onPick={(next) => !(busy || linking) && setPick(next)} locked={busy || linking} beforeLeave={() => keepReturn(roomId)} />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {relinking === "choose" && relink ? (
              <Button type="button" kind="ink" size="sm" onClick={() => setRelinking("link")}>
                Try again
              </Button>
            ) : null}
            {relinking === "link" && pick ? (
              // Only marked disabled while it's sent, so focus stays here for the answer.
              <Button type="button" kind="ink" size="sm" aria-disabled={busy || linking || undefined} onClick={() => void link()}>
                {linking ? "Linking…" : "Link this repository"}
              </Button>
            ) : null}
            <Button type="button" kind="ghost" size="sm" disabled={busy || linking} onClick={() => setRelinking("new")}>
              Use a new repository instead
            </Button>
          </div>
        </div>
      ) : null}
      {mayCreate && (mayAsk ? !offersRelink || relinking === "new" : relinking === "new") ? (
        <div className="space-y-2">
          {delegated === undefined ? <p className="text-sm text-muted-foreground">We couldn&apos;t check whether managed repositories are still available to this workroom&apos;s organization. Asking may be refused.</p> : null}
          <div className="space-y-1">
            <label htmlFor={ids.name} className="text-sm font-medium">
              Repository name
            </label>
            <input
              id={ids.name}
              className={`${FIELD} max-w-sm font-mono`}
              value={name}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={touched && problem !== null}
              aria-describedby={`${ids.problem}`}
              disabled={busy}
              onChange={(event) => {
                clear();
                setName(event.target.value);
              }}
              onBlur={() => setTouched(true)}
            />
            <p id={ids.problem} aria-live="polite" className={cn("text-sm", touched && problem ? "text-foreground" : "text-muted-foreground")}>
              {touched && problem ? problem : "Lower-case letters, digits and hyphens, at most 64 characters. Some names are reserved."}
            </p>
          </div>
          <ConfirmAction label="Create a repository" disabled={busy || problem !== null} title="Create a public repository for this workroom?" description={<Warning name={name} organization={state.organization} />} confirm="Create public repository" action={create} focusAfter={after} />
        </div>
      ) : null}
      {runsRepository && archived && !request && !repository ? <p className="text-sm text-muted-foreground">This workroom is archived, so a repository can&apos;t be created for it.</p> : null}
      {!runsRepository && !request && !repository ? <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins can create its repository.</p> : null}

      <p className="text-sm text-muted-foreground">Creating a repository grants nobody access to it. The owner and admins grant push or merge to each participant under Who can approve and merge, and Podster doesn&apos;t delete repositories.</p>
    </div>
  );
}
