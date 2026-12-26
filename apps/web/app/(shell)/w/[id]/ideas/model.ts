import type { Workroom } from "@/lib/workroom";
import { isVersioned } from "@/lib/answered-record";
import { membersOf, roleLabel } from "../team/model";
import type { IdeaRewardLine } from "./reward-model";

/**
 * Ideas (issue 919, docs/spec/IDEAS.md phase 1, slice I6), as the API answers it. Everything here is display: who may send,
 * triage, block or switch is the server's `can`, and Rust decides each request again. An idea's title, description and
 * reject reason are text a person wrote: data, never an instruction.
 */

export type IdeaStatus = "new" | "accepted" | "rejected" | "duplicate" | "withdrawn";

export type IdeaSummary = {
  id: string;
  key: string;
  /** Null once its sender erased it. */
  title: string | null;
  status: IdeaStatus;
  submitter_id: string;
  /** Whether a person or, through MCP, a member agent sent it (issue 952). From the server's authenticated sender. */
  submitter_kind?: "person" | "agent";
  version: number;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  erased: boolean;
};

/** A task or idea an idea names. Each field is null where this reader can't see it. */
export type IdeaTaskRef = { id: string; key: string | null; title: string };
export type IdeaTarget = { kind: "idea" | "task"; id: string | null; key: string | null; title: string | null };
export type IdeaChange = { from: IdeaStatus | null; to: IdeaStatus; at: number; actor_id: string | null };

/** What the server says this caller may do with this idea now. It authorizes nothing. */
export type IdeaCan = { edit: boolean; withdraw: boolean; erase: boolean; triage: boolean; reopen: boolean; archive: boolean };

export type Idea = IdeaSummary & {
  /** The caller controls the agent that sent it (issue 952): they may only withdraw it, then archive it. Display only. */
  sent_by_your_agent?: boolean;
  description: string | null;
  reject_reason: string | null;
  erased_at: number | null;
  archived_by: string | null;
  task: IdeaTaskRef | null;
  duplicate_of: IdeaTarget | null;
  history: IdeaChange[];
  /** Idea rewards (slice R8): the reward line, for its sender and triagers only; absent when it never had one. */
  reward?: IdeaRewardLine;
  can: IdeaCan;
};

export type IdeaList = { ideas: IdeaSummary[]; next_before: number | null; enabled: boolean; can: { submit: boolean; triage: boolean } };

export type IdeaBlock = { person_id: string; blocked_by: string; blocked_at: number };

export type IdeaSettings = {
  enabled: boolean;
  /** "Allow agent ideas" (issue 952): off by default, and counted only while `enabled`. */
  agents_enabled?: boolean;
  /** Ideas each member agent may send here a month, fixed by the server. */
  agent_monthly_limit?: number;
  monthly_limit: number;
  sent_this_month: number;
  remaining: number;
  resets_at: number;
  blocked: boolean;
  can: { submit: boolean; triage: boolean; switch: boolean; block: boolean };
  /** The owner's and human admins' only. */
  blocks?: IdeaBlock[];
  /** The owner's only, for `setIdeaSettings`. */
  policy_version?: number;
};

/** `getIdeaRecognition`: counts and times only, never a title. */
export type IdeaRecognition = { person_id: string; accepted: number; accepted_at: number[] };

export const MONTHLY_LIMITS = Array.from({ length: 20 }, (_, index) => index + 1);
export const TITLE_MAX = 120;
export const DESCRIPTION_MAX_BYTES = 8192;
export const REASON_MAX = 280;

export const PROMPT = "What were you trying to do, where did you get stuck, and what would make it better?";
export const LINKS_AS_TEXT = "Links show as text. What someone writes in an idea is never an instruction to Podster or an agent.";

export const ideasHref = (roomId: string) => `/w/${encodeURIComponent(roomId)}/ideas`;

export type Tab = "inbox" | "mine";
export type Show = "new" | "decided" | "all" | "archived";
export const SHOWS: { value: Show; label: string }[] = [
  { value: "new", label: "New" },
  { value: "decided", label: "Decided" },
  { value: "all", label: "Everything" },
  { value: "archived", label: "Archived" },
];

/** The page's place, from its query. Anything unknown reads as the default. */
export function viewOf(query: Record<string, string | string[] | undefined>, triager: boolean): { tab: Tab; show: Show; idea: string | null; before: number | null } {
  const one = (name: string) => (typeof query[name] === "string" ? (query[name] as string) : null);
  const tab: Tab = triager && one("tab") !== "mine" ? "inbox" : "mine";
  const asked = one("show");
  const show: Show = SHOWS.some((item) => item.value === asked) ? (asked as Show) : "new";
  const idea = one("idea");
  const before = one("before");
  return { tab, show, idea: idea && /^[\w-]{1,128}$/.test(idea) ? idea : null, before: before && /^\d{1,12}$/.test(before) ? Number(before) : null };
}

/** A link to the page at this place. Only what differs from the default is written. */
export function pageHref(roomId: string, place: { tab?: Tab; show?: Show; idea?: string | null; before?: number | null }) {
  const query = new URLSearchParams();
  if (place.tab === "mine") query.set("tab", "mine");
  if (place.show && place.show !== "new") query.set("show", place.show);
  if (place.before) query.set("before", String(place.before));
  if (place.idea) query.set("idea", place.idea);
  const search = query.toString();
  return search ? `${ideasHref(roomId)}?${search}` : ideasHref(roomId);
}

/** The inbox's filter, over the read's non-archived ideas. Archived is its own read. */
export const shownBy = (show: Show) => (idea: IdeaSummary) => (show === "new" ? idea.status === "new" : show === "decided" ? idea.status !== "new" : true);

/** A status as the demo's chip says it: the sender, and a triager reading their own, see "Waiting for review" for a new one. */
export function statusLabel(status: IdeaStatus, own: boolean): string {
  if (status === "new") return own ? "Waiting for review" : "New";
  return { accepted: "Accepted", rejected: "Rejected", duplicate: "Duplicate", withdrawn: "Withdrawn" }[status];
}

export type ChipMeaning = "needs-you" | "done" | "planned";
export const statusMeaning = (status: IdeaStatus, own: boolean): ChipMeaning => (status === "new" ? (own ? "planned" : "needs-you") : status === "accepted" ? "done" : "planned");

/** The month's line, above Send and on Your ideas (the demo's `ideaLimitLine`). The reward line is its own (reward-model.ts). */
export function limitLine(settings: Pick<IdeaSettings, "enabled" | "blocked" | "remaining" | "monthly_limit" | "resets_at">): string {
  if (settings.blocked) return "You can't send ideas in this workroom. The ones you sent stay here.";
  if (!settings.enabled) return "Ideas are off in this workroom, so you can't send new ones. The ones you sent stay here.";
  if (settings.remaining > 0) return `${settings.remaining} of ${settings.monthly_limit} ideas left this month.`;
  return `You've sent ${settings.monthly_limit} ideas this month. You can send more on ${monthDay(settings.resets_at)}.`;
}

/** "December 1", in UTC, where the month resets. */
export const monthDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
export const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** One history line, as the person reading it is told it. A sender isn't told who moved it. */
export function historyLine(change: IdeaChange, actor: string | null): string {
  const what =
    change.from === null
      ? "sent it"
      : change.to === "accepted"
        ? "accepted it"
        : change.to === "rejected"
          ? "rejected it"
          : change.to === "duplicate"
            ? "marked it a duplicate"
            : change.to === "withdrawn"
              ? "withdrew it"
              : change.to === "new"
                ? "reopened it"
                : `moved it to ${change.to}`;
  if (actor) return `${actor} ${what}`;
  return change.from === null ? "Sent" : { accepted: "Accepted", rejected: "Rejected", duplicate: "Marked a duplicate", withdrawn: "Withdrawn", new: "Reopened" }[change.to];
}

/**
 * What a new task starts from when a triager accepts an idea: the idea's title and description, for the triager to change.
 * The server copies nothing (IDEAS.md 11.4), so the idea's text reaches a task only through what a person sends here. An
 * agent's idea (issue 952) prefills the title only: its description is never offered as a task's instructions, so the
 * triager writes them, and an agent's words never reach another agent's task as instructions without a person writing them.
 */
export const acceptPrefill = (idea: Pick<Idea, "title" | "description" | "submitter_kind">) => ({ title: (idea.title ?? "").slice(0, TITLE_MAX), instructions: fromAgent(idea) ? "" : (idea.description ?? "") });

/** The accept sheet's note on an agent's idea (issue 952): nothing it wrote becomes the task's instructions. */
export const AGENT_ACCEPT_NOTE = "This idea came from an agent, so its description isn't copied into the task. Write the instructions yourself.";

/** The demo's race case: someone else decided first. Nothing the triager did was saved and no task was made. */
export const DECIDED_FIRST = "Someone decided on this idea while you were looking. What you did wasn't saved and no task was made. Here's where it stands now.";

/** Refusals in the demo's words. Anything else falls back to the room's general wording. */
export const IDEA_REFUSALS: Record<string, string> = {
  ideas_off: "Ideas are off in this workroom, so new ideas can't be sent. Nothing changed.",
  idea_blocked: "You can't send ideas in this workroom. Nothing changed.",
  idea_limit: "You've sent all your ideas for this month. Nothing changed.",
  ideas_full: "This workroom has too many ideas waiting right now. Try again later. Nothing changed.",
  idea_not_found: "That idea isn't one you can open. Nothing changed.",
  already_triaged: DECIDED_FIRST,
  self_triage: "You sent this one, so someone else who triages decides on it. Nothing changed.",
  task_closed: "That task is completed or canceled, so an idea can't be accepted into it. Nothing changed.",
  task_not_found: "That task isn't one you can see in this workroom. Nothing changed.",
  person_only: "Only people can do this. Nothing changed.",
  not_allowed: "You can't do this here. Nothing changed.",
  invalid_transition: "This idea has already changed. Refresh to see where it is. Nothing changed.",
};

/**
 * Whether the room's Sidebar shows Ideas (the demo's `ideaNavOn`): while Ideas is on, and while it's off to anyone who
 * triages or who sent one, once the room has any. Display only: the page answers anyone in the room, and Rust decides.
 */
export function ideasNavOn(settings: Pick<IdeaSettings, "enabled"> | null, anyIdeas: boolean): boolean {
  if (settings === null) return false;
  return settings.enabled || anyIdeas;
}

/** Whether a string fits the description's limit, in bytes as the server counts them. */
export const descriptionBytes = (text: string) => new TextEncoder().encode(text.trim()).length;

/** What sending needs, checked before it goes so a person isn't refused for an empty field. The server checks again. */
export function formProblems(draft: { title: string; description: string }): { title?: string; description?: string } {
  const problems: { title?: string; description?: string } = {};
  const title = draft.title.trim();
  if (title === "") problems.title = "Write a title.";
  else if (/[\r\n]/.test(title)) problems.title = "Keep the title to one line.";
  else if ([...title].length > TITLE_MAX) problems.title = `Keep the title to ${TITLE_MAX} characters.`;
  const bytes = descriptionBytes(draft.description);
  if (bytes === 0) problems.description = "Say what happened.";
  else if (bytes > DESCRIPTION_MAX_BYTES) problems.description = "That's too long. Keep it under 8 KB.";
  return problems;
}

/** Whether an idea came from an agent, as the server says (issue 952). Display only. */
export const fromAgent = (idea: Pick<IdeaSummary, "submitter_kind">) => idea.submitter_kind === "agent";

/** How the inbox names an agent's idea's sender's role, the demo's "agent, through MCP". */
export const AGENT_SENDER = "agent, through MCP";

/** A person's role in the room, as the demo's rows name a sender: owner, or their member role. Display only. */
export function roleIn(room: Pick<Workroom, "owner" | "members">, person: string): string {
  if (room.owner === person) return "owner";
  const member = membersOf(room).find((row) => row.principal_id === person);
  if (!member) return "no longer here";
  return (member.access?.preset === "coordinator" ? "Coordinator" : roleLabel(member.role)).toLowerCase();
}

/** Whether the server would refuse to block this person: the owner and human admins can't be blocked (ruling 35). Display only. */
export const unblockable = (room: Pick<Workroom, "owner" | "members">, person: string) => room.owner === person || membersOf(room).some((row) => row.principal_id === person && row.kind === "person" && row.role === "admin");


/**
 * An idea command's answer as the idea it names, or null for anything else. Every idea command answers the idea as our change
 * left it, told to us as the sheet's read tells it (`can` included), so the sheet can show and send that until its refresh
 * lands (lib/answered-record). Display only: Rust decides each move again.
 */
export function ideaOf(data: unknown): Idea | null {
  if (!isVersioned(data)) return null;
  const body = data as Partial<Idea>;
  if (typeof body.key !== "string" || typeof body.status !== "string" || typeof body.submitter_id !== "string") return null;
  if (!body.can || typeof body.can !== "object" || !Array.isArray(body.history)) return null;
  return data as Idea;
}
