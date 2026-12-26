"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { AgentContent } from "@/components/agent-content/agent-content";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { SHEET_WIDTHS } from "@/components/sheet/target-sheet";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { FIELD } from "../team/field";
import { CommandNotice, useCommands, type Outcome } from "../team/commands";
import { explainIdea, IdeaForm } from "./idea-form";
import { IdeaStatusChip } from "./idea-bits";
import { forwardRecord, newerRecord } from "@/lib/answered-record";
import { AGENT_ACCEPT_NOTE, acceptPrefill, AGENT_SENDER, dateOf, DECIDED_FIRST, fromAgent, historyLine, ideaOf, LINKS_AS_TEXT, REASON_MAX, TITLE_MAX, type Idea } from "./model";
import { RewardChip } from "./reward-bits";
import { dollars, fullView, lineText, neutralWhy, raisedNote, rewardFieldOf, rewardOf, rewardWhy, type RewardField } from "./reward-model";
import { TestModeTag } from "../tasks/task-payment";

export type Choice = { id: string; key: string | null; title: string };

/** What the page read for the opened idea. Names, roles and choices are display only; the server decides every move. */
export type IdeaSheetContext = {
  roomId: string;
  roomName: string;
  me: string;
  idea: Idea;
  triager: boolean;
  archivedRoom: boolean;
  monthlyLimit: number;
  names: Record<string, string>;
  senderRole: string;
  senderProfile: string;
  /** Whether to offer Block: the viewer may block, and the sender isn't the owner or a human admin (ruling 35). */
  canBlock: boolean;
  senderBlocked: boolean;
  openTasks: Choice[];
  allTasks: Choice[];
  otherIdeas: { id: string; key: string; title: string }[];
  /**
   * Idea rewards (slice R8), from this reader's own reads: whether rewards are on (null when they can't tell), whether a
   * funded round is open, what's left in it (the owner's read only), and how the round's funder is named to them.
   */
  rewards?: { on: boolean | null; roundOpen: boolean; left: number | null; funder: string };
};

const LABEL = "text-xs font-semibold tracking-wide text-faint uppercase";
const FIELD_LABEL = "text-sm font-medium";
const HINT = "text-[13px] text-faint";
const SELECT = "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

const taskName = (task: { key: string | null; id: string; title: string }) => `${task.key ?? task.id} · ${plainLine(task.title)}`;
const firstName = (name: string) => (name === "You" ? "You" : name.split(" ")[0] || name);
/** What the sheet tells a triager about the sender being told (issue 952): an agent is never told what became of its idea. */
const toldOf = (idea: Pick<Idea, "submitter_kind">, first: string) => (fromAgent(idea) ? `${first} isn't told.` : `${first} is told.`);

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2.5">
      <h3 className={LABEL}>{label}</h3>
      {children}
    </section>
  );
}

/**
 * One idea, in a Sheet over the Ideas page (the demo's `ideaSheet`), for its sender and for triagers; anyone else gets the
 * server's `idea_not_found`, shown as "isn't one you can open". The description is the sender's text, shown inert: links as
 * text, never followed (IDEAS.md section 8). A triager on someone else's `new` idea may accept it into a new task, prefilled
 * from the idea for them to change (the server copies nothing), or into a task they have; reject it with a reason; or mark
 * it a duplicate. Reopen, archive and restore follow the server's `can`. The sender may edit, withdraw and erase. Each move
 * sends the idea's version; when someone decided first, the demo's race note says so and the Sheet shows where it stands.
 */
export function IdeaSheet({ context, closeHref, failed = false }: { context: IdeaSheetContext | null; closeHref: string; failed?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const close = () => {
    setOpen(false);
    router.push(closeHref, { scroll: false });
  };
  return (
    <Sheet open={open} onOpenChange={(next) => !next && close()}>
      <SheetContent
        side="right"
        className={cn("w-full overflow-y-auto", SHEET_WIDTHS.permission)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
      >
        {context === null ? (
          <SheetHeader>
            <SheetTitle ref={titleRef} tabIndex={-1} className="pr-8 outline-none">
              Idea
            </SheetTitle>
            <SheetDescription>{failed ? "Couldn't load this idea. Close this and try again." : "That idea isn't one you can open. Only the person who sent it and the people who triage ideas can."}</SheetDescription>
          </SheetHeader>
        ) : (
          <IdeaBody key={context.idea.id} context={context} titleRef={titleRef} />
        )}
      </SheetContent>
    </Sheet>
  );
}

type Act = null | "accept" | "reject" | "duplicate";
type Ask = null | "withdraw" | "erase" | "block";

function IdeaBody({ context: read, titleRef }: { context: IdeaSheetContext; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  // Each move answers the idea as our change left it. The page's read stays behind until its refresh lands, so the Sheet
  // shows, and sends the version of, that answer until then: a second move isn't refused as stale (issue 1380). Someone else's
  // change still moves the server past it and is refused as a conflict, which shows "Someone decided first".
  const [answered, setAnswered] = useState<Idea | null>(null);
  const take = (data: unknown) => setAnswered((shown) => forwardRecord(shown, ideaOf(data)));
  const context: IdeaSheetContext = { ...read, idea: newerRecord(read.idea, answered) };
  const { roomId, roomName, me, idea, triager, archivedRoom, names } = context;
  const router = useRouter();
  const commands = useCommands(null);
  const [act, setAct] = useState<Act>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [editing, setEditing] = useState(false);
  const [raced, setRaced] = useState(false);
  const [pending, setPending] = useState(false);
  const own = idea.submitter_id === me;
  const deciding = triager && !own;
  const agent = fromAgent(idea);
  const senderName = names[idea.submitter_id] ?? (agent ? "An agent in this workroom" : "A person in this workroom");
  // An agent goes by its whole name, as the demo's "Coding Agent".
  const first = own ? "You" : agent ? senderName : firstName(senderName);
  const erased = idea.erased || idea.erased_at !== null;
  const busy = pending || commands.retrying;
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/${encodeURIComponent(idea.id)}`;

  // Someone decided first, or the idea moved on: nothing was saved, and the Sheet shows the idea as it is now.
  const onDone = (outcome: Outcome<unknown>) => {
    const decidedFirst = outcome.kind === "conflict" || (outcome.kind === "refused" && outcome.code === "already_triaged");
    if (decidedFirst) {
      setRaced(true);
      setAct(null);
      commands.clear();
      router.refresh();
    }
  };

  const send = async (path: string, body: Record<string, unknown>, success: string, method: "POST" | "PUT" | "DELETE" = "POST") => {
    setPending(true);
    setRaced(false);
    await commands.send<Idea>(path, body, success, {
      method,
      focus: true,
      explain: explainIdea,
      conflict: DECIDED_FIRST,
      onOk: (data) => {
        take(data);
        setAct(null);
        setAsk(null);
      },
      onDone,
    });
    setPending(false);
  };

  if (editing) {
    return (
      <>
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1} className="pr-8 outline-none">
            Edit your idea
          </SheetTitle>
        </SheetHeader>
        <div className="px-4 pb-4">
          <IdeaForm
            roomId={roomId}
            idea={idea}
            limitText=""
            ownerName="the people who triage"
            roomName={roomName}
            onCancel={() => setEditing(false)}
            onSent={(saved) => {
              take(saved);
              setEditing(false);
              router.refresh();
            }}
          />
        </div>
      </>
    );
  }

  const outcome = outcomeOf(context, first);

  return (
    <>
      <SheetHeader>
        <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
          {deciding && idea.status === "new" ? (
            <Status meaning="needs-you" needsYou>
              Needs you · an idea from {senderName}
              {agent ? ", an agent" : ""}
            </Status>
          ) : own ? (
            "Your idea"
          ) : (
            `An idea from ${senderName}`
          )}
        </p>
        <SheetTitle ref={titleRef} tabIndex={-1} className="pr-8 text-xl break-words outline-none">
          {erased || idea.title === null ? <span className="font-normal text-faint">Erased at the sender&apos;s request</span> : plainLine(idea.title)}
        </SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-mono text-muted-foreground">{idea.key}</span>
            <IdeaStatusChip status={idea.status} own={!triager || own} archived={idea.archived_at !== null} />
            <span className="text-faint">· sent {dateOf(idea.created_at)}</span>
          </div>
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4 pb-6">
        <CommandNotice commands={commands} />
        {raced ? (
          <Notice tone="warning" role="alert">
            <span className="font-medium">Someone decided first.</span> {DECIDED_FIRST}
          </Notice>
        ) : null}
        {deciding ? (
          <Section label="From">
            <span className="text-sm">
              {agent ? (
                senderName
              ) : (
                <Link href={context.senderProfile} prefetch={false} className="underline">
                  {senderName}
                </Link>
              )}{" "}
              <span className="text-faint">· {agent ? AGENT_SENDER : context.senderRole}</span>
            </span>
          </Section>
        ) : null}
        {erased ? (
          <p className="rounded-lg bg-sunk p-3 text-sm">{own ? "You erased what you wrote." : `${first} asked for what they wrote to be erased.`} The history stays.</p>
        ) : (
          <Section label={own ? "What you wrote" : `What ${first} wrote`}>
            <div className="rounded-lg bg-sunk p-3 text-sm leading-relaxed">
              <AgentContent author={{ name: senderName, kind: agent ? "agent" : "person", viewer: own }} body={idea.description ?? ""} bare diagrams />
            </div>
            {deciding ? <p className="text-[12.5px] text-faint">{LINKS_AS_TEXT}</p> : null}
          </Section>
        )}
        <RewardSection context={context} first={first} own={own} />
        {outcome ? (
          <Section label="Outcome">
            <div className="text-sm">{outcome}</div>
          </Section>
        ) : null}
        {!archivedRoom ? (
          deciding ? (
            <Decide context={context} act={act} setAct={setAct} busy={busy} send={send} base={base} first={first} />
          ) : triager && own && idea.status === "new" ? (
            <Section label="Decide">
              <p className="text-sm text-muted-foreground">You sent this one, so someone else who triages decides on it.</p>
            </Section>
          ) : null
        ) : null}
        {own && !erased ? <YourIdea context={context} ask={ask} setAsk={setAsk} busy={busy} send={send} base={base} onEdit={() => setEditing(true)} /> : null}
        <Section label="What happened">
          <ol className="flex flex-col gap-2 text-sm">
            <li>
              {own ? "You sent it" : triager ? `${senderName} sent it` : "Sent"} <span className="text-faint">· {dateOf(idea.created_at)}</span>
            </li>
            {idea.history.map((change, index) => (
              <li key={index}>
                {historyLine(change, change.actor_id ? (change.actor_id === me ? "You" : (names[change.actor_id] ?? "Someone")) : null)} <span className="text-faint">· {dateOf(change.at)}</span>
              </li>
            ))}
          </ol>
        </Section>
        {deciding && !archivedRoom ? <BlockRow context={context} ask={ask} setAsk={setAsk} busy={busy} send={send} senderName={senderName} first={first} /> : null}
      </div>
    </>
  );
}

/** The demo's Outcome line, as far as this reader can see what it led to. */
function outcomeOf(context: IdeaSheetContext, first: string): React.ReactNode {
  const { idea, roomId, roomName, me } = context;
  const own = idea.submitter_id === me;
  const taskLink = (task: { id: string; key: string | null; title: string | null }) => (
    <Link href={`/w/${encodeURIComponent(roomId)}/tasks?task=${encodeURIComponent(task.id)}`} prefetch={false} className="underline">
      {task.key ?? task.id} {plainLine(task.title ?? "")}
    </Link>
  );
  const profile = fromAgent(idea) ? "An agent's idea shows on no profile." : `${own ? "Your profile" : `${first}'s profile`} shows “Idea accepted in ${roomName}”.`;
  switch (idea.status) {
    case "accepted":
      return idea.task ? (
        <>
          Accepted into {taskLink(idea.task)}. {profile} Accepted is final.
        </>
      ) : (
        <>Accepted. It&apos;s on the workroom&apos;s Board as a task. {profile} Accepted is final.</>
      );
    case "rejected":
      return (
        <>
          Rejected.
          {idea.reject_reason ? (
            <span className="mt-2 block rounded-lg bg-sunk p-3">
              <span className="block text-xs text-faint">{context.triager && !own ? `Reason ${first} sees` : "The reason you were given"}</span>
              <span className="break-words">{plainLine(idea.reject_reason)}</span>
            </span>
          ) : null}
        </>
      );
    case "duplicate": {
      const target = idea.duplicate_of;
      const named =
        target?.id && target.kind === "task" ? (
          taskLink({ id: target.id, key: target.key, title: target.title })
        ) : target?.id && target.kind === "idea" ? (
          <Link href={`/w/${encodeURIComponent(roomId)}/ideas?idea=${encodeURIComponent(target.id)}`} prefetch={false} className="underline">
            {target.key} {target.title === null ? "" : plainLine(target.title)}
          </Link>
        ) : target?.kind === "task" ? (
          "something already planned"
        ) : target?.kind === "idea" ? (
          "another idea"
        ) : (
          "something else"
        );
      return <>A duplicate of {named}. A duplicate doesn&apos;t show on a profile.</>;
    }
    case "withdrawn":
      return <>{own ? "You withdrew it." : `${first} withdrew it.`} It still counts toward that month.</>;
    default:
      return null;
  }
}

type SendFn = (path: string, body: Record<string, unknown>, success: string, method?: "POST" | "PUT" | "DELETE") => Promise<void>;

/** What a triager may do with someone else's idea: decide a new one, reopen a rejected or duplicate one, archive or restore. */
function Decide({ context, act, setAct, busy, send, base, first }: { context: IdeaSheetContext; act: Act; setAct: (act: Act) => void; busy: boolean; send: SendFn; base: string; first: string }) {
  const { idea } = context;
  // Issue 952, PR 973's review: an idea the viewer's own agent sent is never theirs to decide. They get one control,
  // "Withdraw": while it's new it withdraws it, and after that it takes it out of the inbox, so it never sticks.
  if (idea.sent_by_your_agent) {
    const withdraw = idea.can.withdraw ? "withdraw" : idea.can.archive && idea.archived_at === null ? "archive" : null;
    return (
      <Section label="Decide">
        <p className="text-sm text-muted-foreground">Your agent sent this one, so someone else who triages decides on it.</p>
        {withdraw ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" kind="ghost" disabled={busy} onClick={() => void send(`${base}/${withdraw}`, { version: idea.version }, withdraw === "withdraw" ? "Withdrawn. Nobody will decide on it." : "Withdrawn from the inbox. Show › Archived lists it.")}>
              Withdraw
            </Button>
            <span className={HINT}>Takes it out of the inbox. Nobody decides on it, and nothing else changes.</span>
          </div>
        ) : null}
      </Section>
    );
  }
  const archive = idea.can.archive ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" kind="ghost" disabled={busy} onClick={() => void send(`${base}/${idea.archived_at !== null ? "restore" : "archive"}`, { version: idea.version }, idea.archived_at !== null ? "Restored to the inbox." : "Archived. Show › Archived lists it.")}>
        {idea.archived_at !== null ? "Restore" : "Archive"}
      </Button>
      <span className={HINT}>{idea.archived_at !== null ? "Archived ideas leave the inbox and stay reachable by link." : "Takes it out of the inbox. Nothing else changes."}</span>
    </div>
  ) : null;
  let body: React.ReactNode = null;
  if (idea.can.triage) {
    if (act === "accept") body = <AcceptForm context={context} busy={busy} send={send} base={base} first={first} onCancel={() => setAct(null)} />;
    else if (act === "reject") body = <RejectForm busy={busy} send={send} base={base} version={idea.version} first={first} agent={fromAgent(idea)} onCancel={() => setAct(null)} />;
    else if (act === "duplicate") body = <DuplicateForm context={context} busy={busy} send={send} base={base} first={first} onCancel={() => setAct(null)} />;
    else
      body = (
        <div className="flex flex-wrap gap-2">
          <Button type="button" kind="need" needsYou size="lg" disabled={busy} onClick={() => setAct("accept")}>
            Accept…
          </Button>
          <Button type="button" kind="plain" size="lg" disabled={busy} onClick={() => setAct("reject")}>
            Reject…
          </Button>
          <Button type="button" kind="plain" size="lg" disabled={busy} onClick={() => setAct("duplicate")}>
            Duplicate…
          </Button>
        </div>
      );
  } else if (idea.can.reopen) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" kind="plain" disabled={busy} onClick={() => void send(`${base}/reopen`, { version: idea.version }, "Back to New.")}>
          Reopen
        </Button>
        <span className={HINT}>Back to New. The history stays, and the month&apos;s count doesn&apos;t change.</span>
      </div>
    );
  }
  if (!body && !archive) return null;
  return (
    <Section label="Decide">
      {body}
      {archive}
    </Section>
  );
}

function AcceptForm({ context, busy, send, base, first, onCancel }: { context: IdeaSheetContext; busy: boolean; send: SendFn; base: string; first: string; onCancel: () => void }) {
  const { idea, openTasks, roomName } = context;
  const ids = useId();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const prefill = acceptPrefill(idea);
  const [title, setTitle] = useState(prefill.title);
  const [instructions, setInstructions] = useState(prefill.instructions);
  const [task, setTask] = useState(openTasks[0]?.id ?? "");
  const chosen = openTasks.find((choice) => choice.id === task);
  const ready = mode === "new" ? title.trim() !== "" && instructions.trim() !== "" : chosen !== undefined;
  const field = rewardFieldOf(idea.reward, context.rewards?.on ?? null, context.rewards?.roundOpen ?? false, fromAgent(idea));
  const [rewardText, setRewardText] = useState(field?.kind === "raise" ? String(field.shown / 100) : "");
  const [rewardProblem, setRewardProblem] = useState<string | null>(null);
  const accept = () => {
    if (!ready) return;
    const reward = rewardOf(field, rewardText);
    setRewardProblem(reward.problem ?? null);
    if (reward.problem) return;
    const success = mode === "new" ? `Accepted. The task is on the Board, unassigned. ${toldOf(idea, first)}` : `Accepted into ${chosen?.key ?? chosen?.id}. ${toldOf(idea, first)}`;
    const body: Record<string, unknown> = mode === "new" ? { version: idea.version, title: title.trim(), instructions: instructions.trim() } : { version: idea.version, task_id: task };
    if (reward.minor !== undefined) body.reward_minor = reward.minor;
    void send(`${base}/accept`, body, success);
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="font-medium">Accept this idea</p>
      <div role="group" aria-label="Accept into" className="inline-flex self-start rounded-md border border-border bg-surface p-0.5">
        {(
          [
            ["new", "As a new task"],
            ["existing", "Into a task you have"],
          ] as const
        ).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={mode === value} disabled={busy} onClick={() => setMode(value)} className="h-8 rounded-[6px] px-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-sunk aria-pressed:text-foreground">
            {label}
          </button>
        ))}
      </div>
      {mode === "new" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-title`} className={FIELD_LABEL}>
              Task title
            </label>
            <input id={`${ids}-title`} className={FIELD} value={title} maxLength={TITLE_MAX} readOnly={busy} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <MarkdownField
            id={`${ids}-instructions`}
            header={
              <span id={`${ids}-instructions-label`} className={FIELD_LABEL}>
                What to do
              </span>
            }
            labelledBy={`${ids}-instructions-label`}
            rows={4}
            readOnly={busy}
            value={instructions}
            onChange={setInstructions}
          />
          <p className={HINT}>{fromAgent(idea) ? `${AGENT_ACCEPT_NOTE} The title is filled in from it; change what you like.` : "Filled in from the idea; change what you like."} The task starts unassigned and in no cycle, with you as the one who asked. Assigning it is a separate step. {first}&apos;s name isn&apos;t copied into the task.</p>
        </>
      ) : openTasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No open task you can see to accept it into. Accept it as a new task instead.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-task`} className={FIELD_LABEL}>
              Task
            </label>
            <select id={`${ids}-task`} className={SELECT} value={task} disabled={busy} onChange={(event) => setTask(event.target.value)}>
              {openTasks.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {taskName(choice)}
                </option>
              ))}
            </select>
          </div>
          <p className={HINT}>The task stays as it is and gets a link to this idea. Completed and canceled tasks aren&apos;t offered.</p>
        </>
      )}
      {field ? <RewardInput ids={ids} field={field} value={rewardText} onChange={setRewardText} busy={busy} problem={rewardProblem} left={context.rewards?.left ?? null} first={first} /> : null}
      <p className="text-[13px] text-muted-foreground">
        {fromAgent(idea) ? `Accepting is final. ${first} isn't told, and nothing is given for an agent's idea.` : `Accepting is final. ${first} is told, and their profile shows “Idea accepted in ${roomName}”.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !ready} onClick={accept}>
          {mode === "new" ? "Accept and create the task" : `Accept into ${chosen?.key ?? chosen?.id ?? "the task"}`}
        </Button>
        <Button type="button" kind="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function RejectForm({ busy, send, base, version, first, agent, onCancel }: { busy: boolean; send: SendFn; base: string; version: number; first: string; agent: boolean; onCancel: () => void }) {
  const ids = useId();
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="font-medium">Reject this idea</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
          Reason <span className="font-normal text-faint">· optional, {agent ? `for the people who triage; ${first} never sees it` : `${first} sees it`}</span>
        </label>
        <input id={`${ids}-reason`} className={FIELD} value={reason} maxLength={REASON_MAX} readOnly={busy} placeholder="One line, for example: we're keeping the list simple for now." onChange={(event) => setReason(event.target.value)} />
      </div>
      <p className={HINT}>You or anyone who triages can reopen it later.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void send(`${base}/reject`, reason.trim() ? { version, reason: reason.trim() } : { version }, agent ? `Rejected. ${first} isn't told.` : `Rejected. ${first} is told.`)}>
          Reject
        </Button>
        <Button type="button" kind="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function DuplicateForm({ context, busy, send, base, first, onCancel }: { context: IdeaSheetContext; busy: boolean; send: SendFn; base: string; first: string; onCancel: () => void }) {
  const { idea, allTasks, otherIdeas } = context;
  const ids = useId();
  const [target, setTarget] = useState(allTasks[0] ? `t:${allTasks[0].id}` : otherIdeas[0] ? `i:${otherIdeas[0].id}` : "");
  const mark = () => {
    if (!target) return;
    const [kind, id] = [target.slice(0, 1), target.slice(2)];
    void send(`${base}/duplicate`, kind === "t" ? { version: idea.version, of_task: id } : { version: idea.version, of_idea: id }, `Marked a duplicate. ${toldOf(idea, first)}`);
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="font-medium">Mark it a duplicate</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-target`} className={FIELD_LABEL}>
          Same as
        </label>
        <select id={`${ids}-target`} className={SELECT} value={target} disabled={busy} onChange={(event) => setTarget(event.target.value)}>
          {allTasks.length > 0 ? (
            <optgroup label="Tasks">
              {allTasks.map((task) => (
                <option key={task.id} value={`t:${task.id}`}>
                  {taskName(task)}
                </option>
              ))}
            </optgroup>
          ) : null}
          {otherIdeas.length > 0 ? (
            <optgroup label="Ideas">
              {otherIdeas.map((other) => (
                <option key={other.id} value={`i:${other.id}`}>
                  {other.key} · {plainLine(other.title)}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </div>
      <p className={HINT}>{first} sees what it duplicates only if they can see it. A duplicate doesn&apos;t show on a profile.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !target} onClick={mark}>
          Mark duplicate
        </Button>
        <Button type="button" kind="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The sender's own acts (the demo's "Your idea"): edit and withdraw while `new`, and delete or erase what they wrote. */
function YourIdea({ context, ask, setAsk, busy, send, base, onEdit }: { context: IdeaSheetContext; ask: Ask; setAsk: (ask: Ask) => void; busy: boolean; send: SendFn; base: string; onEdit: () => void }) {
  const { idea, monthlyLimit } = context;
  const early = idea.status === "new" || idea.status === "withdrawn";
  if (!idea.can.edit && !idea.can.withdraw && !idea.can.erase) return null;
  let body: React.ReactNode;
  if (ask === "withdraw")
    body = (
      <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
        <p className="font-medium">Withdraw it?</p>
        <p className="text-sm text-muted-foreground">Nobody will decide on it. It still counts toward this month&apos;s {monthlyLimit}.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void send(`${base}/withdraw`, { version: idea.version }, "Withdrawn. It still counts toward this month.")}>
            Withdraw
          </Button>
          <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsk(null)}>
            Keep it
          </Button>
        </div>
      </div>
    );
  else if (ask === "erase")
    body = (
      <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
        <p className="font-medium">{early ? "Delete it?" : "Erase what you wrote?"}</p>
        <p className="text-sm text-muted-foreground">Its title and description are erased now. {early ? "An empty record stays so the month's count is right." : "Its history stays, and a task made from it keeps what the person who accepted it wrote there."}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" kind="danger" disabled={busy} onClick={() => void send(`${base}/erase`, { version: idea.version }, "Erased. The history stays.")}>
            {early ? "Delete" : "Erase"}
          </Button>
          <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsk(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  else
    body = (
      <>
        <div className="flex flex-wrap gap-2">
          {idea.can.edit ? (
            <Button type="button" kind="plain" disabled={busy} onClick={onEdit}>
              Edit
            </Button>
          ) : null}
          {idea.can.withdraw ? (
            <Button type="button" kind="plain" disabled={busy} onClick={() => setAsk("withdraw")}>
              Withdraw…
            </Button>
          ) : null}
          {idea.can.erase ? (
            <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsk("erase")}>
              {early ? "Delete…" : "Erase what I wrote…"}
            </Button>
          ) : null}
        </div>
        {idea.status === "new" ? <p className={HINT}>You can change it until someone starts deciding.</p> : null}
      </>
    );
  return <Section label="Your idea">{body}</Section>;
}

/** Block or unblock the sender (IDEAS.md section 8, ruling 35): the owner or a human admin, and never the owner or a human admin. */
function BlockRow({ context, ask, setAsk, busy, send, senderName, first }: { context: IdeaSheetContext; ask: Ask; setAsk: (ask: Ask) => void; busy: boolean; send: SendFn; senderName: string; first: string }) {
  const { roomId, idea, canBlock, senderBlocked } = context;
  const path = `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/blocks/${encodeURIComponent(idea.submitter_id)}`;
  // Issue 952: an agent can't be blocked here. The owner turns Allow agent ideas off instead.
  if (fromAgent(idea))
    return (
      <p className="border-t border-border pt-4 text-[13px] text-muted-foreground">
        {senderName} is an agent, so it can&apos;t be blocked here. To stop agent ideas, the owner turns off Allow agent ideas in Settings.
      </p>
    );
  if (senderBlocked)
    return (
      <div className="flex flex-wrap items-center gap-2.5 border-t border-border pt-4">
        <span className="min-w-[200px] flex-1 text-sm text-muted-foreground">{senderName} is blocked from sending ideas here.</span>
        {canBlock ? (
          <Button type="button" kind="ghost" disabled={busy} onClick={() => void send(path, {}, `${senderName} can send ideas again.`, "DELETE")}>
            Unblock
          </Button>
        ) : null}
      </div>
    );
  if (!canBlock) return null;
  if (ask === "block")
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
        <p className="font-medium">Block {senderName}?</p>
        <p className="text-sm text-muted-foreground">
          {first} can&apos;t send new ideas in this workroom. {first} stays in the workroom, and their ideas stay where they are. You can unblock any time.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" kind="danger" disabled={busy} onClick={() => void send(path, {}, `${senderName} can't send new ideas here. Nothing else changed.`, "PUT")}>
            Block
          </Button>
          <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsk(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <div className="border-t border-border pt-4">
      <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsk("block")}>
        Block {first} from sending ideas…
      </Button>
    </div>
  );
}

/**
 * The accept panel's reward (the demo's `irwAcceptPart`): raise a set-aside reward, never below what was shown, or add one to
 * an idea that reopened with none. What's left in the round is named only to the owner, who reads the round's figures.
 */
function RewardInput({ ids, field, value, onChange, busy, problem, left, first }: { ids: string; field: NonNullable<RewardField>; value: string; onChange: (value: string) => void; busy: boolean; problem: string | null; left: number | null; first: string }) {
  const what = left === null ? "what's left in the round" : `what's left in the round (${dollars(left)})`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${ids}-reward`} className={FIELD_LABEL}>
        {field.kind === "raise" ? "Reward if you accept" : "Add a reward"}{" "}
        <span className="font-normal text-faint">· {field.kind === "raise" ? `in dollars, at least ${dollars(field.shown)}` : "optional, $5 to $100"}</span>
      </label>
      <input
        id={`${ids}-reward`}
        className={cn(FIELD, "max-w-[140px]")}
        inputMode="decimal"
        value={value}
        placeholder={field.kind === "add" ? "None" : undefined}
        readOnly={busy}
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${ids}-reward-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      {problem ? (
        <p role="alert" className="text-xs font-medium text-foreground">
          {problem} Nothing changed.
        </p>
      ) : null}
      <p id={`${ids}-reward-hint`} className={HINT}>
        {field.kind === "raise"
          ? `${dollars(field.shown)} is already set aside. Raising it uses ${what}, up to $100 an idea. Accepting promises it to ${first === "You" ? "you" : first} at once; a Podster operator confirms the transfer.`
          : `It reopened with no reward. Leave it empty to accept without one, or add one from ${what}.`}
      </p>
    </div>
  );
}

/**
 * The idea's Reward (the demo's `irwSheetPart`), for its sender and triagers only: the server leaves `reward` out for anyone
 * else and for an idea that never had one. A promised reward shows its state; ruling 92 is the server's, which sends a
 * Coordinator or any reader outside the payee, the owner and human admins only `pending`, `transferred` or `ended`.
 */
function RewardSection({ context, first, own }: { context: IdeaSheetContext; first: string; own: boolean }) {
  const { idea } = context;
  const line = idea.reward;
  if (!line || fromAgent(idea)) return null;
  const reward = line.reward;
  const funder = context.rewards?.funder ?? "the round's funder";
  let body: React.ReactNode;
  if (reward) {
    const why = fullView(reward) ? rewardWhy(reward, own, first, funder) : neutralWhy(reward, own ? "you" : first);
    body = (
      <>
        <RewardChip reward={reward} own={own} />
        <span className="text-[13px] text-faint">
          {raisedNote(reward)}
          {why}
        </span>
      </>
    );
  } else {
    const canRaise = context.triager && !own && rewardFieldOf(line, context.rewards?.on ?? null, context.rewards?.roundOpen ?? false, false)?.kind === "raise";
    const text = lineText(line, idea.status, own, first, canRaise);
    if (!text) return null;
    body = <span className="text-sm">{text}</span>;
  }
  return (
    <section aria-label="Reward" className="flex flex-col gap-2">
      <h3 className={cn(LABEL, "flex items-center gap-2")}>
        Reward <TestModeTag />
      </h3>
      {body}
    </section>
  );
}
