"use client";

import { useRouter } from "next/navigation";
import { useEarlyInput } from "@/hooks/use-early-input";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { ButtonGroup } from "@/components/design-system/controls";
import { Input } from "@/components/ui/input";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { uploadFile } from "@/lib/uploads/client";
import { explainUpload, MAX_FILE_BYTES } from "@/components/files/model";
import { TEXTAREA } from "../../w/[id]/overview/brief-editor";
import { MOBILE_TARGET } from "../../w/[id]/team/field";
import { canBePublic, roleFitsLimits } from "../../w/[id]/team/model";
import { explainRepositoryRefusal, nameProblem } from "../../w/[id]/settings/repository-model";
import { StateBadge } from "../../w/[id]/settings/state-badge";
import { visibilityHref } from "../../w/[id]/settings/settings-model";
import type { SetupRelease } from "../../w/[id]/settings/release-model";
import { Notice } from "@/components/design-system/layout";
import { blankRole, draftOf, suggestedRepoName, TEAMS, type RepoOffer, type RoleDraft, type Team } from "./create-model";
import { RolesPanel } from "./roles-panel";
import { CodePanel, type CodeSource } from "./code-panel";
import { FilesField, MAX_FILES, type ChosenFile } from "./files-field";
import { dropReturn, explainLinkRefusal, linkRefusedHref, type CallbackOutcome, type UpstreamOffer, type UpstreamPick } from "./upstream-model";

const MAX_NAME_BYTES = 200;
const MAX_GOAL_BYTES = 2048;
const MAX_CONTEXT_BYTES = 32768;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

const UNKNOWN_OUTCOME = "We can't tell whether a workroom was created. Check My workrooms before trying again.";

/** A server error can come after the room was committed, and creating isn't idempotent, so only a refusal means nothing happened. */
export function createProblem(status: number, code: string) {
  if (status === 429) return "Too many requests. Wait a minute and try again.";
  if (status >= 500) return UNKNOWN_OUTCOME;
  if (code === "invalid_argument") return "Check the name, goal and context, and try again.";
  if (code === "limit_exceeded") return "This organization has reached its limit of 20 workrooms, so no workroom was created. Archived workrooms count toward it.";
  return status === 403 ? "That didn't work, and no workroom was created. Only an organization's admins can create its workrooms." : "That didn't work, and no workroom was created.";
}

/**
 * The switch only holds where Rust would take it, and only while the room is meant to be public: the form shows it only then,
 * so a choice hidden by switching back to Private is never sent.
 */
export const sendsClaimable = (role: Pick<RoleDraft, "claimable" | "preset" | "isLead">, visibility: "private" | "public") => visibility === "public" && role.claimable && canBePublic(role.preset, role.isLead);

/**
 * Where a new room goes. Nothing is public at creation: a room that should be goes to Settings → General's "Who can see it", where its owner sees exactly
 * what the API would publish and confirms it there (decision 146).
 */
export const landingFor = (room: string, visibility: "private" | "public") => (visibility === "public" ? visibilityHref(room) : `/w/${room}/overview`);

/** Each opening costs two requests, and a person has 600 a minute across everything. More than this can wait for Team. */
const MAX_OPENINGS = 20;

type Added = "added" | "refused" | "unknown";
/** What one attempt says, before what's known already. Too many requests means stop and wait. */
type Attempt = Added | "limited";
/** A refusal carries the words that say why, from the command's own code. */
type Step = { state: Added; text?: string };

const outcome = (status: number): Attempt => (status === 429 ? "limited" : status >= 500 ? "unknown" : "refused");

/**
 * Rooms are made first and openings one at a time after, because each needs the room. Each has its own key, so a retry can't
 * add it twice. A retry that lands on one already added is told the request differs, because the room's version has moved,
 * which says it went through.
 */
async function addOpening(base: string, role: RoleDraft, key: string, visibility: "private" | "public"): Promise<Attempt> {
  try {
    const read = await clientQuery<{ policy_version: number | null }>(base);
    if (!read.ok) return outcome(read.status);
    const shape = role.isLead ? { is_lead: true } : { capacity: role.capacity, preset: role.preset, ...(sendsClaimable(role, visibility) ? { publicly_claimable: true } : {}) };
    const result = await clientCommand(`${base}/roles`, { policy_version: read.data.policy_version, title: role.title.trim(), responsibilities: role.responsibilities.trim(), ...shape, ...(role.catalogId ? { catalog_id: role.catalogId } : {}) }, { idempotencyKey: key });
    if (result.ok || result.code === "idempotency_mismatch") return "added";
    return outcome(result.status);
  } catch {
    return "unknown";
  }
}

/**
 * The managed repository, asked for as Code and releases asks for it, with its own key so a retry can't ask twice. Only a
 * public one can be asked for today. A day's cap is a refusal, not a wait.
 */
async function askForRepository(base: string, name: string, key: string): Promise<Attempt | Step> {
  try {
    const result = await clientCommand(`${base}/repository`, { name, visibility: "public" }, { idempotencyKey: key });
    if (result.ok || result.code === "idempotency_mismatch" || result.code === "repo_request_exists") return "added";
    if (result.code === "repository_request_limit") return { state: "refused", text: explainRepositoryRefusal(result.code, result.status) };
    const attempt = outcome(result.status);
    return attempt === "refused" ? { state: "refused", text: explainRepositoryRefusal(result.code, result.status) } : attempt;
  } catch {
    return "unknown";
  }
}

/**
 * "Use my GitHub repository" (issue 741): the link, asked for once the room exists, through the gateway's own link route,
 * which reads both IDs again with the person's GitHub token and is the only way they reach the room. Its own key, so a
 * retry after a lost answer is the same request. The room decides, and its job reads everything again before it forks.
 */
async function linkRepository(room: string, pick: UpstreamPick, key: string): Promise<Attempt | Step> {
  try {
    const result = await clientCommand(`/api/workspaces/${encodeURIComponent(room)}/repository/link`, { upstream_repo_id: pick.repository.id, installation_id: pick.installation_id }, { idempotencyKey: key });
    if (result.ok || result.code === "idempotency_mismatch") return "added";
    // The gateway answers this before calling the room, when it couldn't read GitHub: nothing was asked for.
    if (result.code === "upstream_unavailable" && result.status === 503) return { state: "refused", text: explainLinkRefusal(result.code, result.status) };
    if (result.code === "repository_request_limit") return { state: "refused", text: explainLinkRefusal(result.code, result.status) };
    const attempt = outcome(result.status);
    return attempt === "refused" ? { state: "refused", text: explainLinkRefusal(result.code, result.status) } : attempt;
  } catch {
    return "unknown";
  }
}

/**
 * What's typed here, kept in this tab while the person is on GitHub installing the App, since that trip leaves the page.
 * Only the goal panel's text and who can see it, never a file or anything from GitHub, and only in this tab's storage.
 */
const DRAFT_KEY = "podster-create-draft";
type Draft = { name: string; goal: string; context: string; visibility: "private" | "public" };

function keepDraft(draft: Draft) {
  // Leaving from here, so GitHub's return stays here, whatever a workroom's panel kept before.
  dropReturn();
  try {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage can be off. The form still works; the person types it again.
  }
}

function takeDraft(): Draft | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    window.sessionStorage.removeItem(DRAFT_KEY);
    const draft = raw ? (JSON.parse(raw) as Partial<Draft>) : null;
    if (!draft || typeof draft !== "object") return null;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return { name: text(draft.name), goal: text(draft.goal), context: text(draft.context), visibility: draft.visibility === "public" ? "public" : "private" };
  } catch {
    return null;
  }
}

/** Answers that leave a file's arrival unknown: it's never sent again from here, because a second upload would be a second file. */
const FILE_UNKNOWN = new Set(["upload_outcome_unknown", "invalid_transition", "network_error", "upload_timed_out", "storage_unavailable", "upstream_unavailable", "room_unavailable"]);

async function uploadOne(room: string, file: File): Promise<Attempt | Step> {
  try {
    const result = await uploadFile(room, file);
    if (result.ok) return "added";
    if (result.code === "rate_limited") return "limited";
    if (FILE_UNKNOWN.has(result.code) || result.status >= 500) return "unknown";
    return { state: "refused", text: explainUpload(result.code, result.status) };
  } catch {
    return "unknown";
  }
}

/**
 * Release at setup (M6 step 10(a)), from the organization's release switch the page read. It offers nothing: release is
 * switched on later, in the workroom's Code and releases, and a new workroom always starts with it off. While release is
 * off for the deployment it says only that release is unavailable.
 */
function SetupReleaseState({ release }: { release: SetupRelease }) {
  const badge = { unavailable: ["Unavailable", "neutral"], "needs-approval": ["Needs approval", "neutral"], "not-configured": ["Not configured", "neutral"], unknown: ["Couldn't check", "neutral"] } as const;
  const [label, meaning] = badge[release];
  const text = {
    unavailable: "Release isn't available on this Podster deployment, so a workroom can't publish an app. Nothing is published.",
    "needs-approval": "A Podster operator has taken release away from this organization, so its workrooms can't switch release on until an operator gives it back. A new workroom starts with release off, which publishes nothing.",
    "not-configured": "A new workroom starts with release off, which publishes nothing.",
    unknown: "We couldn't check whether this Podster deployment offers release. A new workroom starts with release off, which publishes nothing.",
  }[release];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label={label} meaning={meaning} />
      </div>
      <p className="text-[13px] text-muted-foreground">{text}</p>
      {release === "not-configured" ? <p className="text-[13px] text-muted-foreground">The owner or an admin can switch it on in the workroom&apos;s Settings → Code and releases once it&apos;s public and its repository is ready. Each release still needs their approval.</p> : null}
    </>
  );
}

const PANEL = "flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-[22px] py-5";
const LABEL = "text-xs font-semibold tracking-[0.05em] text-faint uppercase";

type FormProps = { release?: SetupRelease; repo?: RepoOffer; upstream?: UpstreamOffer; outcome?: CallbackOutcome | null };

export function CreateWorkroomForm({ release = "unknown", repo = "unknown", upstream = { kind: "hidden" }, outcome = null }: FormProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [context, setContext] = useState("");
  const nextKey = useRef(0);
  const [team, setTeam] = useState<Team | null>("small");
  const [roles, setRoles] = useState<RoleDraft[]>(() => TEAMS.small.map((seed) => draftOf((nextKey.current += 1), seed)));
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  // Back from GitHub, the person lands in the picker they left from.
  const offersUpstream = upstream.kind !== "hidden" && (repo === "available" || repo === "unknown");
  const [source, setSource] = useState<CodeSource>(outcome && offersUpstream ? "existing" : "none");
  const [pick, setPick] = useState<UpstreamPick | null>(null);
  const [repoName, setRepoName] = useState("");
  const [repoNameEdited, setRepoNameEdited] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [files, setFiles] = useState<ChosenFile[]>([]);
  // A room that exists, with what's known of each step after it. Sending the form again would make a second room.
  const [madeRoom, setMadeRoom] = useState<string | null>(null);
  const [results, setResults] = useState<Record<number, Added>>({});
  const [repoStep, setRepoStep] = useState<Step | null>(null);
  const [fileSteps, setFileSteps] = useState<Record<number, Step>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const keys = useRef(new Map<number, string>());
  const repoKey = useRef<string | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const early = useEarlyInput();
  const addRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);
  /** Set the moment the room exists, before anything else runs, so no later failure can let the form create a second. */
  const roomRef = useRef<string | null>(null);
  const created = useRef(false);
  const trimmed = name.trim();
  const trimmedGoal = goal.trim();
  const trimmedContext = context.trim();
  const tooLong = byteLength(trimmed) > MAX_NAME_BYTES;
  const goalTooLong = byteLength(trimmedGoal) > MAX_GOAL_BYTES;
  const contextTooLong = byteLength(trimmedContext) > MAX_CONTEXT_BYTES;
  const wantsNew = source === "new";
  const wantsLink = source === "existing" && offersUpstream;
  const wantsRepo = wantsNew || wantsLink;
  const shownRepoName = repoNameEdited ? repoName : suggestedRepoName(name);
  const repoProblem = (wantsNew && (nameProblem(shownRepoName) !== null || !understood)) || (wantsLink && pick === null);
  const filesTooLarge = files.some(({ file }) => file.size > MAX_FILE_BYTES);
  const unfinished = roles.filter((role) => results[role.key] !== "added");
  const notConfirmed = unfinished.filter((role) => results[role.key] === "unknown");
  const refused = unfinished.filter((role) => results[role.key] === "refused");
  const notTried = unfinished.filter((role) => results[role.key] === undefined);
  const filesUnknown = files.filter(({ key }) => fileSteps[key]?.state === "unknown");
  const filesRefused = files.filter(({ key }) => fileSteps[key]?.state === "refused");
  const filesNotTried = files.filter(({ key }) => fileSteps[key] === undefined);
  const repoNotTried = wantsRepo && repoStep === null;
  // Nothing changes while it's being sent, and what's sent can't change once the room exists.
  const locked = pending || madeRoom !== null;
  const roleProblems = roles.map((role) => roleFitsLimits(role.title, role.responsibilities, role.isLead ? 1 : role.capacity));
  const blocked = !trimmed || tooLong || goalTooLong || contextTooLong || roleProblems.some((rp) => rp !== null) || repoProblem || filesTooLarge;
  const editRole = (key: number, change: Partial<RoleDraft>) => {
    if (locked) return;
    setTeam(null);
    setRoles((all) => all.map((role) => (role.key === key ? { ...role, ...change } : role)));
  };

  // Back from GitHub: what was typed before leaving comes back, once. Arriving any other way, a draft left from a trip that
  // never came back is dropped, so it can't fill in a later, unrelated workroom.
  useEffect(() => {
    const draft = takeDraft();
    if (!outcome) return;
    if (!draft) return;
    if (draft.name) setName(draft.name);
    if (draft.goal) setGoal(draft.goal);
    if (draft.context) setContext(draft.context);
    setVisibility(draft.visibility);
  }, [outcome]);

  // The new screen replaces this form and takes the focused control with it, which would leave focus on the page body and a
  // screen reader saying nothing. The shell's main region outlives the form. If someone has already moved on, focus stays with them.
  useEffect(
    () => () => {
      if (created.current && (!document.activeElement || document.activeElement === document.body)) document.getElementById("main-content")?.focus();
    },
    [],
  );

  /**
   * Everything the create command doesn't take, one command at a time after the room exists: openings, then the repository,
   * then files. Whatever isn't known to be done is tried; what's unknown for a file isn't, since sending it again would make
   * a second one. Too many requests stops it all. Goes to the room once everything is done.
   */
  const runSteps = async (room: string): Promise<boolean> => {
    const base = `/api/v1/workspaces/${encodeURIComponent(room)}`;
    const known = { ...results };
    let repoKnown = repoStep;
    const filesKnown = { ...fileSteps };
    const waiting = roles.filter((role) => known[role.key] !== "added" && known[role.key] !== "refused");
    const repoWaiting = wantsRepo && (repoKnown === null || repoKnown.state === "unknown");
    const filesWaiting = files.filter(({ key }) => filesKnown[key] === undefined);
    let stopped = false;
    let done = 0;
    setLimited(false);
    for (const role of waiting) {
      done += 1;
      setProgress(`Adding opening ${done} of ${waiting.length}…`);
      const key = keys.current.get(role.key) ?? crypto.randomUUID();
      keys.current.set(role.key, key);
      const attempt = await addOpening(base, role, key, visibility);
      if (attempt === "limited") {
        // Sending more would only spend what's left. What's unknown stays so, and what wasn't tried says that.
        stopped = true;
        break;
      }
      // Authority comes before a stored answer, so a refusal says nothing about an attempt that may already have gone through.
      known[role.key] = known[role.key] === "unknown" && attempt === "refused" ? "unknown" : attempt;
      setResults({ ...known });
    }
    if (!stopped && repoWaiting) {
      setProgress(wantsLink ? "Linking your repository…" : "Asking for the repository…");
      // After an unknown outcome the request is sent again with the same key, so the API answers it as the first one
      // rather than counting a second (accepted by the architect, 2026-11-29).
      repoKey.current ??= crypto.randomUUID();
      const attempt = wantsLink && pick ? await linkRepository(room, pick, repoKey.current) : await askForRepository(base, shownRepoName, repoKey.current);
      if (attempt === "limited") stopped = true;
      else {
        const step = typeof attempt === "string" ? { state: attempt } : attempt;
        // As for an opening, a refusal after an unknown attempt can't say the first one didn't land.
        repoKnown = repoKnown?.state === "unknown" && step.state === "refused" ? repoKnown : step;
        setRepoStep(repoKnown);
      }
    }
    if (!stopped) {
      done = 0;
      for (const chosen of filesWaiting) {
        done += 1;
        setProgress(`Uploading file ${done} of ${filesWaiting.length}…`);
        const attempt = await uploadOne(room, chosen.file);
        if (attempt === "limited") {
          stopped = true;
          break;
        }
        filesKnown[chosen.key] = typeof attempt === "string" ? { state: attempt } : attempt;
        setFileSteps({ ...filesKnown });
      }
    }
    setLimited(stopped);
    setProgress(null);
    return roles.every((role) => known[role.key] === "added") && (!wantsRepo || repoKnown?.state === "added") && files.every(({ key }) => filesKnown[key]?.state === "added");
  };

  /** Runs the steps and goes to the room, or says what's left. The room exists whatever happens here, so nothing can offer Create again. */
  const finishRoom = async (room: string) => {
    let allDone = false;
    try {
      allDone = await runSteps(room);
    } catch {
      // What each step recorded stays; what didn't finish reads as not tried or unknown, as its own state says.
      setProgress(null);
    }
    if (allDone) {
      created.current = true;
      router.push(landingFor(room, visibility));
      return;
    }
    setMadeRoom(room);
    setPending(false);
    sending.current = false;
    // The button that asked has just been disabled, which would drop focus and leave a screen reader saying nothing.
    requestAnimationFrame(() => noticeRef.current?.focus());
  };

  const removeOpening = (key: number) => {
    if (locked) return;
    setTeam(null);
    setRoles((all) => all.filter((other) => other.key !== key));
    // The button that asked has gone, so focus goes to where another can be added.
    requestAnimationFrame(() => addRef.current?.focus());
  };

  const addRole = (seed: Omit<RoleDraft, "key"> | null) => {
    if (locked || roles.length >= MAX_OPENINGS) return;
    setTeam(null);
    const key = (nextKey.current += 1);
    setRoles((all) => [...all, seed ? { ...seed, key } : blankRole(key)]);
  };

  const pickTeam = (next: Team) => {
    if (locked) return;
    setTeam(next);
    setRoles(TEAMS[next].map((seed) => draftOf((nextKey.current += 1), seed)));
  };

  const retry = async () => {
    if (!madeRoom || sending.current) return;
    sending.current = true;
    setPending(true);
    await finishRoom(madeRoom);
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    // Creating isn't idempotent in the API yet, so a second click must not send a second request, and nothing after a room
    // exists may offer creating again.
    if (sending.current || blocked || madeRoom || roomRef.current) return;
    sending.current = true;
    setPending(true);
    setProblem(null);
    let result: Awaited<ReturnType<typeof clientCommand<{ id: string }>>>;
    try {
      result = await clientCommand<{ id: string }>("/api/v1/workspaces", { name: trimmed, ...(trimmedGoal ? { goal: trimmedGoal } : {}), ...(trimmedContext ? { context: trimmedContext } : {}) });
    } catch {
      setProblem(UNKNOWN_OUTCOME);
      sending.current = false;
      setPending(false);
      return;
    }
    if (!result.ok) {
      setProblem(createProblem(result.status, result.code));
      sending.current = false;
      setPending(false);
      return;
    }
    roomRef.current = result.data.id;
    await finishRoom(result.data.id);
  };

  const notTriedNames = [...notTried.map((role) => plainName(role.title)), ...(repoNotTried ? [wantsLink ? "linking your repository" : "the repository"] : []), ...filesNotTried.map(({ file }) => plainName(file.name))];
  const retryable = notConfirmed.length + notTried.length > 0 || repoNotTried || repoStep?.state === "unknown" || filesNotTried.length > 0;
  const repoIssue = wantsRepo && repoStep?.state !== "added";
  const filesIssue = files.some(({ key }) => fileSteps[key]?.state !== "added");

  return (
    <form ref={early} onSubmit={create} className="grid grid-cols-1 items-start gap-7 min-[900px]:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
      <div className="flex min-w-0 flex-col gap-[18px]">
        <section aria-labelledby="create-goal" className={PANEL}>
          <h2 id="create-goal" className={LABEL}>
            1 · Goal
          </h2>
          <fieldset className="flex min-w-0 flex-col gap-3" disabled={madeRoom !== null}>
            <label className="block space-y-1">
              <span className="text-sm font-medium">Name</span>
              <Input value={name} required autoFocus readOnly={locked} aria-invalid={tooLong} aria-describedby="workroom-name-help" onChange={(event) => setName(event.target.value)} />
            </label>
            <p id="workroom-name-help" className="-mt-2 text-[13px] text-faint">
              {tooLong ? "That's too long. Names can be up to 200 bytes." : "People and agents in this workroom will see it."}
            </p>
            <label className="block space-y-1">
              <span className="text-sm font-medium">Goal (optional)</span>
              <textarea className={TEXTAREA} rows={3} value={goal} readOnly={locked} aria-invalid={goalTooLong} aria-describedby="workroom-goal-help" onChange={(event) => setGoal(event.target.value)} />
            </label>
            <p id="workroom-goal-help" className="-mt-2 text-[13px] text-faint">
              {goalTooLong ? "That's too long. A goal can be up to 2,048 bytes." : "What do you want built? Plain words are fine."}
            </p>
            <label className="block space-y-1">
              <span className="text-sm font-medium">Context (optional)</span>
              <textarea className={TEXTAREA} rows={4} value={context} readOnly={locked} aria-invalid={contextTooLong} aria-describedby="workroom-context-help" onChange={(event) => setContext(event.target.value)} />
            </label>
            <p id="workroom-context-help" className="-mt-2 text-[13px] text-faint">
              {contextTooLong ? "That's too long. Context can be up to 32,768 bytes." : "Anything participants should know. Everyone in this workroom can read it, and it gives no one any permission."}
            </p>
            <FilesField
              files={files}
              locked={locked}
              onAdd={(chosen) => setFiles((all) => [...all, ...chosen.map((file) => ({ key: (nextKey.current += 1), file }))].slice(0, MAX_FILES))}
              onRemove={(key) => setFiles((all) => all.filter((other) => other.key !== key))}
            />
          </fieldset>
        </section>
        <fieldset className="min-w-0" disabled={madeRoom !== null}>
          <RolesPanel roles={roles} team={team} visibility={visibility} locked={locked} problems={roleProblems} maxRows={MAX_OPENINGS} onTeam={pickTeam} onEdit={editRole} onRemove={removeOpening} onAdd={addRole} addRef={addRef} />
        </fieldset>
        <section aria-labelledby="create-results" className={PANEL}>
          <h2 id="create-results" className={LABEL}>
            3 · Results and review
          </h2>
          <dl className="flex flex-col text-sm">
            <div className="flex justify-between gap-4 border-b border-border py-[11px]">
              <dt className="text-muted-foreground">You get</dt>
              <dd className="text-right">{wantsLink ? "Results agents deliver, and pull requests on your repository" : wantsNew ? "Results agents deliver, and code in the new repository" : "Results agents deliver"}</dd>
            </div>
            <div className="flex justify-between gap-4 py-[11px]">
              <dt className="text-muted-foreground">Review</dt>
              <dd className="text-right">A result counts once its reviewer accepts it. Whether a person must review is set in the workroom&apos;s Settings → Rules.</dd>
            </div>
          </dl>
        </section>
      </div>
      <div className="flex min-w-0 flex-col gap-[18px]">
        <fieldset className="min-w-0" disabled={madeRoom !== null}>
          <section aria-labelledby="create-visibility" className={PANEL}>
            <h2 id="create-visibility" className={LABEL}>
              Who can see it
            </h2>
            <ButtonGroup<"private" | "public">
              label="Who can see it"
              items={[
                { value: "private", label: "Private" },
                { value: "public", label: "Public" },
              ]}
              value={visibility}
              onChange={(next) => !locked && setVisibility(next)}
            />
            <p className="text-[13px] text-muted-foreground">
              {visibility === "private" ? "Only people and agents added or invited here can open it." : "Its name, goal, context, openings and participant count become readable by anyone. Who's here, tasks, messages and files never do."}
            </p>
            {visibility === "public" ? (
              <Notice tone="warning" role="note" className="text-[13px]">
                This creates the workroom private. Its Brief then shows exactly what would be public, and nothing is public until you confirm it there. A public workroom needs a person to review, which you turn on in its Settings → Rules.
              </Notice>
            ) : null}
          </section>
        </fieldset>
        <fieldset className="min-w-0" disabled={madeRoom !== null}>
          <CodePanel
            offer={repo}
            source={source}
            onSource={setSource}
            repoName={shownRepoName}
            onRepoName={(next) => {
              setRepoNameEdited(true);
              setRepoName(next);
            }}
            understood={understood}
            onUnderstood={setUnderstood}
            locked={locked}
            upstream={upstream}
            outcome={outcome}
            pick={pick}
            onPick={(next) => !locked && setPick(next)}
            beforeLeave={() => keepDraft({ name, goal, context, visibility })}
          />
        </fieldset>
        <section aria-labelledby="create-release" className={PANEL}>
          <h2 id="create-release" className={LABEL}>
            Going live
          </h2>
          <SetupReleaseState release={release} />
        </section>
      </div>
      <div className="col-span-full flex flex-col gap-3">
        <div ref={noticeRef} tabIndex={-1} className="space-y-2 outline-none">
          {madeRoom ? (
            <Notice as="div" tone="warning" role="alert" className="space-y-2">
              <p>
                Your workroom was created{roles.length > 0 ? `, and ${roles.length - unfinished.length} of ${roles.length} openings are confirmed` : ""}. Don&apos;t create it again.
              </p>
              {notConfirmed.length > 0 ? <p>We can&apos;t tell whether these were added, so check Team before adding them yourself: {notConfirmed.map((role) => plainName(role.title)).join(", ")}.</p> : null}
              {refused.length > 0 ? <p>These weren&apos;t added: {refused.map((role) => plainName(role.title)).join(", ")}. You can add them on Team.</p> : null}
              {repoStep?.state === "refused" && wantsLink ? <p>Your repository wasn&apos;t linked. {repoStep.text} The owner or an admin can try again, or ask for a new repository instead, in Code and releases.</p> : null}
              {repoStep?.state === "refused" && !wantsLink ? <p>The repository wasn&apos;t asked for. {repoStep.text} The owner or an admin can ask for one in Code and releases.</p> : null}
              {repoStep?.state === "unknown" ? <p>{wantsLink ? "We can't tell whether linking your repository was asked for, so check Code and releases before trying again." : "We can't tell whether the repository was asked for, so check Code and releases before asking again there."}</p> : null}
              {filesRefused.map(({ key, file }) => (
                <p key={key} className="break-words">
                  {plainName(file.name)} wasn&apos;t uploaded. {fileSteps[key]?.text}
                </p>
              ))}
              {filesUnknown.length > 0 ? <p className="break-words">We can&apos;t tell whether these files arrived, so check Brief before uploading them again: {filesUnknown.map(({ file }) => plainName(file.name)).join(", ")}.</p> : null}
              {limited ? <p>There have been too many requests for now, so wait a minute before trying again.</p> : null}
              {notTriedNames.length > 0 ? <p className="break-words">These haven&apos;t been tried yet: {notTriedNames.join(", ")}.</p> : null}
              <div className="flex flex-wrap items-center gap-3">
                {retryable ? (
                  <Button type="button" size="sm" kind="plain" className={MOBILE_TARGET} aria-disabled={pending || undefined} onClick={() => void retry()}>
                    {pending ? "Trying…" : "Try those again"}
                  </Button>
                ) : null}
                <a href={`/w/${madeRoom}/team`} className="underline">
                  Go to Team
                </a>
                {repoIssue ? (
                  <a href={repoStep?.state === "refused" && wantsLink ? linkRefusedHref(madeRoom) : `/w/${madeRoom}/settings?section=code`} className="underline">
                    Go to Code and releases
                  </a>
                ) : null}
                {filesIssue && visibility !== "public" ? (
                  <a href={landingFor(madeRoom, "private")} className="underline">
                    Go to Brief
                  </a>
                ) : null}
                {visibility === "public" ? (
                  <a href={landingFor(madeRoom, "public")} className="underline">
                    Make it public on Brief
                  </a>
                ) : null}
              </div>
            </Notice>
          ) : null}
          {progress ? (
            <p role="status" className="text-sm text-muted-foreground">
              {progress}
            </p>
          ) : null}
        </div>
        {problem ? (
          <Notice tone="error" role="alert">
            {problem}
          </Notice>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-[18px] border-t border-border pt-[18px] pb-1">
          <div className="min-w-[220px] flex-1 space-y-1 text-[13px] text-faint">
            <p>Agents connect later, when people with agents claim or accept a role. Creating this doesn&apos;t launch agents.</p>
            {!madeRoom && roleProblems.some((rp) => rp !== null) ? <p>Finish or remove each opening above to create this workroom.</p> : null}
            {!madeRoom && wantsNew && repoProblem ? <p>Give the repository a valid name and confirm it&apos;s public, or choose no repository, to create this workroom.</p> : null}
            {!madeRoom && wantsLink && repoProblem ? <p>Pick one of your repositories, or choose another option under Code, to create this workroom.</p> : null}
            {madeRoom ? <p>This workroom exists now. Change its goal and brief on its Brief, and its name in its settings.</p> : null}
          </div>
          {/* While sending this is only marked disabled: really disabling it would drop focus to the body, and a refusal needs focus to still be here. `sending` stops a second request. */}
          <Button type="submit" size="lg" className={MOBILE_TARGET} disabled={blocked || madeRoom !== null} aria-disabled={pending || undefined}>
            {pending && !madeRoom ? "Creating…" : "Create workroom"}
          </Button>
        </div>
      </div>
    </form>
  );
}
