"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { ShowFilter } from "@/components/design-system/controls";
import { seedDesignNav } from "@/components/shell/design-nav";
import { Input } from "@/components/ui/input";
import { CommandNotice, useCommands } from "../team/commands";
import { commitOf, DEMO_SHOWS, designHref, explainDemoRefusal, ONLY_MANAGERS, shortBuild, shortCommit, shortRevision, type DemoShow } from "./model";

/**
 * The Design page's controls (issue 979; the demo's `designAct`). Each sends one command and shows what the server said; none
 * is optimistic, and the page changes on the refresh. The Demo's own commands carry its `version` or none, never the room's
 * policy version. Every confirmation is Podster's own words and IDs, never anything from a mockup.
 */

const base = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}`;

function Confirm({ title, children, confirm, onConfirm, onCancel, pending, cancel = "Cancel" }: { title: string; children: React.ReactNode; confirm: string; onConfirm: () => void; onCancel: () => void; pending: boolean; cancel?: string }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex basis-full flex-col gap-2 rounded-lg border border-border bg-sunk p-3">
      <b id={id} className="font-semibold">
        {title}
      </b>
      <p className="text-[13.5px] text-muted-foreground">{children}</p>
      <div className="flex flex-wrap gap-2">
        <Button kind="ink" size="sm" disabled={pending} onClick={onConfirm}>
          {pending ? "Saving…" : confirm}
        </Button>
        <Button kind="ghost" size="sm" disabled={pending} onClick={onCancel}>
          {cancel}
        </Button>
      </div>
    </div>
  );
}

/** What the Design page read of the switch, so the Sidebar doesn't ask again. */
export function SeedDesignNav({ roomId, on }: { roomId: string; on: boolean }) {
  useEffect(() => seedDesignNav(roomId, on), [roomId, on]);
  return null;
}

/** The Revisions filter: Serving or Everything. */
export function DemoShowPicker({ roomId, value }: { roomId: string; value: DemoShow }) {
  const router = useRouter();
  return <ShowFilter items={DEMO_SHOWS} value={value} onChange={(show) => router.push(designHref(roomId, show), { scroll: false })} />;
}

/**
 * Publish from main (the owner or a human admin): a commit of the default branch, which the server checks is on it
 * (`demo_not_on_default_branch`) before it reads only `mockup/` there. Nothing else in the repository is read. Where the page
 * read the branch's head (`getDemoMainHead`), it offers that commit in the demo's confirmation; otherwise, or to publish
 * another commit of main, the commit is pasted.
 */
export function PublishFromMain({ roomId, why = null, head = null }: { roomId: string; why?: string | null; head?: string | null }) {
  const commands = useCommands(null);
  const [open, setOpen] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [tried, setTried] = useState(false);
  const field = useId();
  const title = useId();
  const typed = commitOf(text);
  const sha = pasting || !head ? typed : head;

  const publish = async () => {
    setTried(true);
    if (!sha || pending) return;
    setPending(true);
    await commands.send(`${base(roomId)}/demo/revisions`, { default_branch_commit: sha }, `Asked to publish mockup/ from main at ${shortCommit(sha)}. It gets its own address once it's uploaded.`, {
      // Back to where it started, so the next Publish from main offers the head again, not the last pasted commit.
      onOk: () => {
        close();
        setText("");
      },
      explain: explainDemoRefusal,
    });
    setPending(false);
  };
  function close() {
    setOpen(false);
    setPasting(false);
    setTried(false);
  }
  const WORDS = "Podster reads only the mockup/ folder at this commit and uploads its static files to a new revision with its own address. Nothing else in the repository is read, and nothing in the app changes. It's from main, so it has been reviewed as code and can be made current straight away.";

  return (
    <div className="flex flex-col items-end gap-2">
      {open ? null : (
        <Button kind="ink" disabled={why !== null} aria-disabled={why !== null} title={why ?? undefined} onClick={() => setOpen(true)}>
          Publish from main
        </Button>
      )}
      {open && head && !pasting ? (
        <div role="group" aria-labelledby={title} className="flex w-full max-w-[520px] flex-col gap-2 rounded-lg border border-border bg-sunk p-3">
          <b id={title} className="font-semibold">
            Publish mockup/ from main at {shortCommit(head)}?
          </b>
          <p className="text-[13.5px] text-muted-foreground">{WORDS}</p>
          <div className="flex flex-wrap gap-2">
            <Button kind="ink" size="sm" disabled={pending} onClick={() => void publish()}>
              {pending ? "Publishing…" : "Publish"}
            </Button>
            <Button kind="ghost" size="sm" disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button kind="plain" size="sm" disabled={pending} onClick={() => setPasting(true)}>
              Another commit…
            </Button>
          </div>
        </div>
      ) : null}
      {open && (!head || pasting) ? (
        <div role="group" aria-label="Publish from main" className="flex w-full max-w-[520px] flex-col gap-2 rounded-lg border border-border bg-sunk p-3">
          <label htmlFor={field} className="font-semibold">
            Publish mockup/ from main
          </label>
          <p className="text-[13.5px] text-muted-foreground">Paste the full commit from the default branch. {WORDS}</p>
          <Input id={field} className="font-mono" value={text} onChange={(event) => setText(event.target.value)} placeholder="40-character commit" autoComplete="off" spellCheck={false} aria-invalid={tried && !typed} />
          {tried && !typed ? <p className="text-[13px]">Paste the whole commit: 40 characters, 0–9 and a–f.</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button kind="ink" size="sm" disabled={pending} onClick={() => void publish()}>
              {pending ? "Publishing…" : "Publish"}
            </Button>
            <Button kind="ghost" size="sm" disabled={pending} onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <CommandNotice commands={commands} />
    </div>
  );
}

type DemoAccessAnswer = { access: "room" | "public"; version: number };

/** A `setDemoAccess` answer, `{ access, version }`, or null for anything else. */
function demoAccessOf(data: unknown): DemoAccessAnswer | null {
  const body = data as { access?: unknown; version?: unknown } | null;
  if (!body || typeof body !== "object" || typeof body.version !== "number" || (body.access !== "room" && body.access !== "public")) return null;
  return { access: body.access, version: body.version };
}

type AnsweredAccess = [DemoAccessAnswer | null, (take: (shown: DemoAccessAnswer | null) => DemoAccessAnswer | null) => void];
const AccessScope = createContext<AnsweredAccess | null>(null);

/**
 * Holds our own setDemoAccess answer for the whole Design page, so the Current Demo panel's Access line follows the control
 * that changed it until the page's read catches up (issue 1380). Display only: the room decides every command again.
 */
export function DemoAccessScope({ children }: { children: ReactNode }) {
  const held = useState<DemoAccessAnswer | null>(null);
  return <AccessScope.Provider value={held}>{children}</AccessScope.Provider>;
}

/** Our answer where it's newer than the page's read, else null: a read that has caught up, or gone past it, wins. */
const newerAccess = (answered: DemoAccessAnswer | null, readVersion: number) => (answered !== null && answered.version > readVersion ? answered : null);

/** The Access line: the page's read, or our own answer the read hasn't caught up with yet. */
export function DemoAccessLabel({ access, version }: { access: "room" | "public"; version: number }) {
  const scope = useContext(AccessScope);
  const shown = newerAccess(scope ? scope[0] : null, version)?.access ?? access;
  return <>{shown === "public" ? "Anyone with the link" : "Room only"}</>;
}

/**
 * Who can open the Demo (owner Q3, ruling 72): Room only, or Anyone with the link after a confirmation that says what becomes
 * visible. Going back to Room only is a takedown, so it works with Design off too (ruling 87). Drafts stay Room only.
 */
export function DemoAccess({ roomId, access: readAccess, version: readVersion, mayRoom, mayPublic, publicWhy, privateRoom, mainHost, currentCommit, publicSince: readSince = null }: { roomId: string; access: "room" | "public"; version: number; mayRoom: boolean; mayPublic: boolean; publicWhy: string; privateRoom: boolean; mainHost: string | null; currentCommit: string | null; publicSince?: string | null }) {
  const commands = useCommands(null);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  // setDemoAccess answers the access and the Demo's version as our change left them. The page's read stays behind until its
  // refresh lands, so the control shows, and sends the version of, that answer until then: a second change isn't refused as
  // stale (issue 1380). Someone else's change still moves the server past it and is refused as a conflict.
  // Shared with the page's Access line where the page gives a scope; on its own, the control keeps its own.
  const scope = useContext(AccessScope);
  const local = useState<DemoAccessAnswer | null>(null);
  const [answered, setAnswered] = scope ?? local;
  const ours = newerAccess(answered, readVersion);
  const access = ours ? ours.access : readAccess;
  const version = ours ? ours.version : readVersion;
  // Who made it public and when is the read's, and stays out until the read catches up with our change.
  const publicSince = ours ? null : readSince;

  const set = async (next: "room" | "public") => {
    if (pending) return;
    setPending(true);
    await commands.send(`${base(roomId)}/demo/access`, { version, access: next }, next === "public" ? "The Demo is public. Anyone with the link can open it. Drafts stay Room only." : "Room only again. Open links stop working within a minute.", {
      method: "PUT",
      onOk: (data: unknown) => {
        const took = demoAccessOf(data);
        // Only ever forward: an answer that comes back late, below one already shown, never moves the control back.
        if (took) setAnswered((shown) => (shown !== null && shown.version >= took.version ? shown : took));
        setAsking(false);
      },
      explain: explainDemoRefusal,
      conflict: "The Demo changed while you were working. Your change isn't saved.",
    });
    setPending(false);
  };
  const segment = (value: "room" | "public", label: string, ok: boolean, why: string) => (
    <button
      type="button"
      aria-pressed={access === value}
      disabled={!ok || pending}
      title={ok ? undefined : why}
      onClick={() => {
        if (access === value) return;
        if (value === "public") setAsking(true);
        else void set("room");
      }}
      className={cn("h-7 rounded-[5px] px-2.5 text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45 aria-pressed:bg-sunk aria-pressed:font-semibold")}
    >
      {label}
    </button>
  );

  const where = mainHost ? ` at ${mainHost}` : "";
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Who can open the Demo" className="inline-flex self-start rounded-md border border-border bg-surface p-0.5">
        {segment("room", "Room only", mayRoom, ONLY_MANAGERS)}
        {segment("public", "Anyone with the link", mayPublic, publicWhy)}
      </div>
      {asking ? (
        <Confirm title="Make the Demo public?" confirm="Make it public" cancel="Keep it Room only" pending={pending} onConfirm={() => void set("public")} onCancel={() => setAsking(false)}>
          {privateRoom
            ? `This workroom is private. Anyone with the link will be able to open the current Demo without signing in: every page, image and script in mockup/${currentCommit ? ` at commit ${shortCommit(currentCommit)}` : ""}${where}, and approved revisions at their own addresses. The workroom itself stays private: its tasks, people, code and drafts stay hidden.`
            : "Anyone with the link can open the current Demo without signing in."}{" "}
          Drafts stay Room only. Search engines are asked not to index it, and it isn&apos;t listed in Explore.
        </Confirm>
      ) : null}
      <p className="text-[13px] text-faint">
        {publicSince ? `${publicSince} ` : ""}Room only: people in this workroom, guests included, sign in through Podster to open it. Agents never get a ticket. Drafts are always Room only, whatever this says.
      </p>
      <CommandNotice commands={commands} />
    </div>
  );
}

/** Make current and Retire, each confirmed, on one revision. Retire can't be undone. */
export function RevisionActions({ roomId, revision, current, mayCurrent, hadCurrent, mainHost, why = null, currentWhy = null }: { roomId: string; revision: { id: string; commit: string; build: string | null }; current: boolean; mayCurrent: boolean; hadCurrent: boolean; mainHost: string | null; why?: string | null; currentWhy?: string | null }) {
  const commands = useCommands(null);
  const [asking, setAsking] = useState<"current" | "retire" | null>(null);
  const [pending, setPending] = useState(false);
  const path = `${base(roomId)}/demo/revisions/${encodeURIComponent(revision.id)}`;
  const send = async (which: "current" | "retire") => {
    if (pending) return;
    setPending(true);
    await commands.send(`${path}/${which}`, {}, which === "current" ? `Asked to make ${shortRevision(revision.id)} current. The main address shows it once the switch is done; nothing in the app changes.` : "Retired. Its address stops serving and won't be used again.", { onOk: () => setAsking(null), explain: explainDemoRefusal });
    setPending(false);
  };
  const short = shortRevision(revision.id);
  return (
    <>
      {/* Refused buttons stay visible, greyed, and say who can, as the demo's do. */}
      {!current && mayCurrent ? (
        <Button kind="plain" size="sm" onClick={() => setAsking("current")} disabled={pending || (why ?? currentWhy) !== null} title={why ?? currentWhy ?? undefined}>
          Make current
        </Button>
      ) : null}
      <Button kind="danger" size="sm" onClick={() => setAsking("retire")} disabled={pending || why !== null} title={why ?? undefined}>
        Retire…
      </Button>
      {asking === "current" ? (
        <Confirm title={`Make ${short} current?`} confirm="Make current" pending={pending} onConfirm={() => void send("current")} onCancel={() => setAsking(null)}>
          The Demo&apos;s main address{mainHost ? `, ${mainHost},` : ""} shows it. Podster uploads mockup/ at {shortCommit(revision.commit)} again and switches only if the build ID matches{revision.build ? ` ${shortBuild(revision.build)}` : ""}. {hadCurrent ? "The revision current now stops being current, and its own address keeps serving. " : ""}Nothing in the app changes.
        </Confirm>
      ) : null}
      {asking === "retire" ? (
        <Confirm title={`Retire ${short}?`} confirm="Retire" pending={pending} onConfirm={() => void send("retire")} onCancel={() => setAsking(null)}>
          {current ? "It's the current Demo, so the main address stops serving until another revision is made current. " : ""}Its own address stops serving and is never used again. Tasks can&apos;t reference it any more. This can&apos;t be undone.
        </Confirm>
      ) : null}
      <div className="basis-full empty:hidden">
        <CommandNotice commands={commands} />
      </div>
    </>
  );
}

/**
 * Demo grants (section 5): the owner or a human admin gives one to a participant, person or agent, or takes it back. A grant
 * lets its holder publish drafts of a design task they've accepted, and nothing else. Taking one back narrows access, so it
 * works with Design off (ruling 95). Members see the controls greyed, with who can.
 * Where the page read who holds one (`listDemoGrants`, `holders`), each holder is listed with who gave it and when, and
 * Take back is on their row, as the demo shows; the picker offers only those who hold none. Where that read failed, it
 * gives and takes by name.
 */
export function DemoGrants({ roomId, people, holders = null, mayGive, mayTake, giveWhy, takeWhy = ONLY_MANAGERS }: { roomId: string; people: { id: string; label: string }[]; holders?: { id: string; label: string; given: string }[] | null; mayGive: boolean; mayTake: boolean; giveWhy: string; takeWhy?: string }) {
  const commands = useCommands(null);
  const held = new Set((holders ?? []).map((holder) => holder.id));
  const offered = holders ? people.filter((person) => !held.has(person.id)) : people;
  const [who, setWho] = useState(offered[0]?.id ?? "");
  const [pending, setPending] = useState(false);
  const field = useId();
  const chosen = offered.find((person) => person.id === who) ?? offered[0];
  const send = async (id: string, give: boolean) => {
    if (pending) return;
    setPending(true);
    await commands.send(`${base(roomId)}/demo/grants/${encodeURIComponent(id)}`, {}, give ? "Given. They can publish drafts of design tasks they accept. Nothing else." : "Taken back. They can't publish drafts any more. What they published stays.", { method: give ? "PUT" : "DELETE", explain: explainDemoRefusal });
    setPending(false);
  };
  if (!holders && people.length === 0) return <p className="text-faint">Nobody else is in this workroom yet.</p>;
  return (
    <div className="flex flex-col gap-2 rounded-[14px] border border-border bg-surface px-[18px] py-3">
      {holders ? (
        <ul aria-label="Demo grant holders" className="flex flex-col">
          {holders.length === 0 ? <li className="py-2 text-faint">Nobody holds a Demo grant.</li> : null}
          {holders.map((holder) => (
            <li key={holder.id} className="flex flex-wrap items-center gap-2.5 border-b border-border py-2.5 last:border-b-0">
              <span className="min-w-[180px] flex-1">
                {holder.label} <span className="text-faint">· {holder.given}</span>
              </span>
              <Button kind="ghost" size="sm" disabled={pending || !mayTake} title={mayTake ? undefined : takeWhy} aria-label={`Take back ${holder.label}'s Demo grant`} onClick={() => void send(holder.id, false)}>
                Take back
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {offered.length > 0 ? (
        <>
          <label htmlFor={field} className="text-[13px] text-muted-foreground">
            {holders ? "Give a Demo grant to" : "Give a Demo grant to, or take one back from"}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <select id={field} value={chosen?.id ?? ""} onChange={(event) => setWho(event.target.value)} disabled={pending || (!mayGive && (holders !== null || !mayTake))} className="h-[34px] min-w-[180px] flex-1 rounded-md border border-control bg-surface px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              {offered.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.label}
                </option>
              ))}
            </select>
            <Button kind="plain" size="sm" disabled={pending || !mayGive || !chosen} title={mayGive ? undefined : giveWhy} onClick={() => chosen && void send(chosen.id, true)}>
              Give a Demo grant
            </Button>
            {holders ? null : (
              <Button kind="ghost" size="sm" disabled={pending || !mayTake || !chosen} title={mayTake ? undefined : takeWhy} onClick={() => chosen && void send(chosen.id, false)}>
                Take back
              </Button>
            )}
          </div>
        </>
      ) : null}
      <CommandNotice commands={commands} />
    </div>
  );
}
