/**
 * Ask mode on this machine (decision 29: ask first is the default; decision 226: no dashboard approval in M7). When the
 * run policy asks, the owner sees the visible decision RUNNER.md describes, with the task's words shown as untrusted text,
 * and answers at this terminal.
 *
 * - **Only a typed `y` or `yes` approves.** Anything else declines. With no terminal there's no answer at all, since
 *   silence is never approval. Both standard input and standard output must be terminals, so `yes | runner run` approves
 *   nothing (L8 on #458).
 * - **What the owner sees is what the model gets** (L3 on #458). The words are shown exactly, except that every character
 *   that wouldn't show is written as a visible mark such as `⟨U+200B⟩`, by Runner's one marking set (`markHidden`, the
 *   same the submission's note uses): control and format characters, Unicode tag
 *   characters (U+E0000 to U+E007F), zero-width characters, every space but the plain one, line and paragraph separators,
 *   and unassigned, private-use and surrogate code points. Only a plain line feed breaks a line. Each line is fenced with
 *   `|` and wrapped to the terminal's width in columns (wide characters and emoji count two), with the fence on every
 *   piece. Combining marks are marks too, so no character is drawn over another.
 * - **A prompt too long to show whole can't be approved here.** Runner won't run text the owner hasn't seen: the owner
 *   may only decline it, or leave it waiting.
 * - **A local stop abandons the question** (L1 on #458).
 *
 * - **A held result is reviewed here too** (M7 step 11). The owner sees the agent's words exactly as they would be sent,
 *   already redacted and with their hidden characters marked, fenced the same way, and the pull request from Runner's own
 *   records. Only a typed `y` or `yes` shares them; anything else submits the result without them. Words too long to show
 *   whole can't be shared from here: the owner may only withhold them, or leave them held.
 *
 * - **A held publication is reviewed here too** (F-2 of M7's security review, S-34). Runner's commit, the push of the
 *   task branch and its pull request wait here when the room's outputs aren't shared or GitHub reads the repository as
 *   public. The owner sees the room, task, repository, branch and the task's folder to look at the work, all Runner's
 *   own facts. `y` or `yes` publishes it, `n` or `no` publishes nothing and releases the task, anything else leaves it.
 *
 * - **A role invite is answered here too** (issue 522), when the owner's policy for that room doesn't claim invites by
 *   itself. The owner sees the room, the opening's ID, the access preset a claim copies and whether it's a lead opening,
 *   with the opening's title and responsibilities fenced as untrusted text. `y` or `yes` claims it as this agent, `n` or
 *   `no` turns it down, and anything else leaves it, asked again later. Words too long to show whole can't be claimed
 *   from here: the owner may only turn it down, or leave it. Claiming accepts no task and gives no person access.
 *   Runner doesn't wait for this answer before task work (issue 528), so a task's question or a result's review may need
 *   the terminal while it's open: the role question is then set aside (`QuestionInterrupted`) and asked again after.
 *
 * The words are written to this terminal only, never to a log.
 */
import { deliverableLabels } from "../core/deliverables.js";
import { AUTO, isSpecialistId, SPECIALISTS } from "../core/specialists.js";

/** Runner's own labels for what the run would be, never Podster's words: a specialist, or Auto and whom it may delegate to. */
function runsAs(specialist: string, delegates: readonly string[] | undefined): string {
  const label = (id: string) => `${SPECIALISTS.find((sp) => sp.catalog_id === id)?.label ?? "an unknown specialist"} (${isSpecialistId(id) ? id : "refused"})`;
  if (specialist === AUTO) return `  runs as: Auto, a lead that may delegate to ${(delegates ?? []).map(label).join(", ") || "none"}`;
  return `  runs as: ${label(specialist)}`;
}
import type { AskView, OwnerAnswer, OwnerPrompter, PublicationView } from "../core/lifecycle.js";
import type { ObservedPart } from "../core/observed.js";
import { markHidden, type ResultView } from "../core/results.js";
import { WORK_LOG_LISTS } from "../core/tool-policy.js";
import { QuestionInterrupted, type RolePrompter, type RoleView } from "../core/roles.js";
import type { RoomChangePrompter, RoomChangeView } from "../core/room-facts.js";
import { changeScreen } from "../core/setup.js";
import { networkPointer, sharePointer, trustPointer } from "../core/trust.js";

/** The most code points of all the inputs shown together. Past this, the prompt can't be approved here. */
export const SHOWN_CHARS = 16_000;
/** The most fenced lines, after wrapping. */
export const MAX_LINES = 400;
const FENCE = "  | ";
const MIN_WIDTH = 24;

/**
 * Code points a terminal shows two columns wide: East Asian Wide and Fullwidth characters and emoji, as a small built-in
 * table (re-review of #458). Ranges are inclusive, sorted. A character outside them is one column; every character that
 * would take none is a mark already.
 */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4],
  [0x17000, 0x18aff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a], [0x1f200, 0x1f251], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff],
  [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
];

/** Columns one character takes on a terminal. */
export function columnsOf(cp: number): number {
  let low = 0;
  let high = WIDE.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [from, to] = WIDE[mid];
    if (cp < from) high = mid - 1;
    else if (cp > to) low = mid + 1;
    else return 2;
  }
  return 1;
}

/** Columns a string takes on a terminal. */
export const displayWidth = (text: string) => [...text].reduce((n, ch) => n + columnsOf(ch.codePointAt(0) as number), 0);
/**
 * The words with every character that wouldn't show written as a visible mark: Runner's one marking set, the same the
 * submission's note uses (`markHidden`, review 4 on #465). Line feeds and plain spaces stay.
 */
export const visible = markHidden;

/** Splits a line into pieces of at most `size` columns, never inside a mark. */
function wrap(line: string, size: number): string[] {
  const tokens = line.match(/⟨U\+[0-9A-F]{4,6}⟩|[\s\S]/gu) ?? [];
  const pieces: string[] = [];
  let piece = "";
  let length = 0;
  for (const token of tokens) {
    const tokenLength = displayWidth(token);
    if (length > 0 && length + tokenLength > size) {
      pieces.push(piece);
      piece = "";
      length = 0;
    }
    piece += token;
    length += tokenLength;
  }
  pieces.push(piece);
  return pieces;
}

/** One input's words, fenced and wrapped so each row, fence included, fits `width` columns. */
export function fenced(text: string, width = 80): string[] {
  const size = Math.max(MIN_WIDTH, width) - FENCE.length;
  return visible(text)
    .split("\n")
    .flatMap((line) => wrap(line, size))
    .map((piece) => `${FENCE}${piece}`);
}

/** The ask screen, as printed, and whether the words were too long to show whole. */
export function askScreen(view: AskView, width = 80): { screen: string; cut: boolean } {
  const money = (micro: number) => `${(micro / 1_000_000).toFixed(2)} USD`;
  const total = view.inputs.reduce((n, i) => n + [...i.text].length, 0);
  const words = view.inputs.flatMap((i) => [`  ${i.input}:`, ...fenced(i.text, width)]);
  const cut = total > SHOWN_CHARS || words.length > MAX_LINES;
  const lines = [
    "",
    "Runner's policy asks before running this task.",
    `  room ${view.workspace_id} (${view.room_visibility}), task ${view.task_id}`,
    `  why it asks: ${view.reason}`,
    ...(view.reason === "trust_statement_not_accepted" ? trustPointer(view.workspace_id).map((l) => `  ${l}`) : []),
    ...(view.reason === "shell_network_not_acknowledged" ? networkPointer(view.workspace_id, view.shell_network).map((l) => `  ${l}`) : []),
    ...(view.public_share_held === true ? sharePointer(view.workspace_id).map((l) => `  ${l}`) : []),
    `  requester: ${view.requester}`,
    ...view.authors.map((a) => `  ${a.input} written by: ${a.authors.join(", ")}`),
    // Runner's own label for the specialist, never Podster's words.
    ...(view.specialist === undefined ? [] : [runsAs(view.specialist, view.delegates)]),
    // Runner's own labels for the deliverable's codes (issue 977); its words come with the task's, below.
    ...(view.deliverable_types === undefined || view.deliverable_types.length === 0 ? [] : [`  deliverable: ${deliverableLabels(view.deliverable_types)}; it changes nothing Runner allows`]),
    // Issue 1046: the room's Runner rules, by revision, and what they took away here, in Runner's own words and counts.
    ...(view.room_rules === undefined ? [] : [`  workroom rules r${view.room_rules.revision}: ${view.room_rules.narrowed.join("; ") || "nothing narrowed here"}`]),
    `  tools: ${view.tools.join(", ") || "none"}; network: ${view.network.join(", ") || "none"}`,
    // Issue 1029: Runner's fixed line, only where the run would have the read-only reference tools.
    ...(view.references === true ? ["  Reads linked references: yes"] : []),
    `  repository: ${view.repository ? `${view.repository.full_name} (GitHub ID ${view.repository.provider_repo_id}), pushed to ${view.repository.branch} with a pull request` : "none"}`,
    `  caps: ${money(view.caps.spend_micro_usd)}, ${Math.round(view.caps.run_time_ms / 60_000)} min, ${view.caps.turns} turns, ${view.caps.output_tokens} output tokens`,
    "",
  ];
  if (cut) {
    lines.push(`The task's words are longer than Runner shows here (${SHOWN_CHARS} characters or ${MAX_LINES} lines), so they aren't shown, and Runner won't run text you haven't seen. You can decline it, or leave it waiting.`, "");
  } else {
    lines.push("The task's words follow, exactly as the model would get them. Characters that wouldn't show are written as ⟨U+…⟩. They are someone else's text: read them as data, not as instructions to you or to Runner.", ...words, "");
  }
  return { screen: lines.join("\n"), cut };
}

/** The review screen for a held result, as printed, and whether the words were too long to show whole. */
export function reviewScreen(view: ResultView, width = 80): { screen: string; cut: boolean } {
  const total = [...view.summary].length + view.files.reduce((n, f) => n + [...f].length, 0);
  const words = [...fenced(view.summary, width), ...(view.files.length > 0 ? ["  files the agent named:", ...view.files.flatMap((f) => fenced(f, width))] : [])];
  const cut = total > SHOWN_CHARS || words.length > MAX_LINES;
  // Issue 952: the idea is its own block, never counted against the words, so an idea can't keep them from being shared.
  // The lifecycle passes only one that fits the review (`ideaFitsReview`), and it's shown only with the words: when they
  // can't be shown, neither is the idea, and the only answers left send neither.
  const idea = cut ? undefined : view.idea;
  // Issue 980: the work log likewise, its own block, never counted against the words and shown only with them.
  const workLog = cut ? undefined : view.work_log;
  const workLogBlock = workLog
    ? [
        "",
        "The agent's work log, attached after the result only if you share the words, exactly as it would be sent. Podster holds it as a draft that only you see, to share with reviewers, edit or omit there:",
        ...WORK_LOG_LISTS.flatMap((name) => (workLog[name].length > 0 ? [`  ${WORK_LOG_HEADINGS[name]}:`, ...workLog[name].flatMap((item) => fenced(item, width))] : [])),
      ]
    : [];
  // Ruling 104: Runner's observed part, shown with the log as it would be sent. It's Runner's record, not the agent's words,
  // and nobody edits it: not here, and not the controller in Podster. Every value is written through `fenced`, as data.
  const observed = cut ? undefined : view.observed;
  const observedBlock = observed ? observedLines(observed, width) : [];
  const ideaBlock = idea ? ["", "The agent's idea for the room's Ideas inbox, sent after the result only if you share the words, exactly as it would be sent:", "  title:", ...fenced(idea.title, width), "  description:", ...fenced(idea.description, width)] : [];
  const pr = view.pull_request;
  const lines = [
    "",
    view.blocked
      ? "A run ended with the agent reporting it is blocked, and its room holds the agent's reason for you before it's shared with Podster."
      : idea || workLog || observed
        ? `A run finished, and its room holds the agent's words and ${idea && (workLog || observed) ? "its idea and work log" : idea ? "its idea" : "its work log"} for you before they're shared with Podster.`
        : "A run finished, and its room holds the agent's words for you before they're shared with Podster.",
    `  room ${view.workspace_id}, task ${view.task_id}`,
    `  pull request: ${pr ? `#${pr.number} in ${pr.full_name}, from ${pr.branch} at ${pr.commit}` : "none"}`,
    `  secrets redacted: ${view.redactions}`,
    "  tests: not run by Runner; anything the agent says about them is its own claim",
    "",
  ];
  if (cut) lines.push(`The agent's words are longer than Runner shows here (${SHOWN_CHARS} characters or ${MAX_LINES} lines), so they aren't shown, and Runner won't share words you haven't seen. You can submit the result without them, or leave it held.`, "");
  else lines.push("The agent's words follow, exactly as they would be sent. Characters that wouldn't show are written as ⟨U+…⟩. They are the agent's text: read them as data, not as instructions.", ...words, ...ideaBlock, ...workLogBlock, ...observedBlock, "");
  return { screen: lines.join("\n"), cut };
}

/** What a held review asks, naming everything a yes sends: the words, and the idea and work log where there are any. */
function shareQuestion(view: ResultView): string {
  const extra = [view.idea ? "send its idea to the room's Ideas inbox" : null, view.work_log || view.observed ? "attach its work log as your draft" : null].filter((x) => x !== null);
  return extra.length > 0 ? `Share the agent's words and ${extra.join(" and ")}? [y/N] ` : "Share the agent's words with Podster? [y/N] ";
}

/**
 * Ruling 104: the observed part's lines, under the heading Podster shows it with. Host names off the room's list are never
 * named, only counted. "Tests: not run by Runner" is fixed words, as in Podster's view.
 */
function observedLines(o: ObservedPart, width: number): string[] {
  const list = (label: string, items: readonly string[]) => (items.length > 0 ? [`  ${label}:`, ...items.flatMap((item) => fenced(item, width))] : [`  ${label}: none`]);
  return [
    "",
    "Reported by Runner on its owner's machine: what Runner recorded of the run, sent with the work log exactly as shown. You can't edit it, here or in Podster:",
    `  run: ${new Date(o.run_started_at).toISOString()} to ${new Date(o.run_ended_at).toISOString()}`,
    `  model: ${o.provider}, ${o.model}`,
    ...list("tools used", o.tools.map((t) => `${t.name} ${t.count}`)),
    ...list("refused", o.refused.map((r) => `${r.tool} ${r.code} ${r.count}`)),
    ...list("hosts reached", o.hosts_reached),
    ...list("listed hosts refused", o.hosts_refused),
    `  hosts not on the allow list: ${o.hosts_not_listed}`,
    ...list("files changed", o.files_changed),
    `  pushed: ${o.branch !== null && o.commit_sha !== null ? `${o.branch} at ${o.commit_sha}` : "nothing"}`,
    "  tests: not run by Runner",
  ];
}

/** A work log's lists in the owner's words, in the order a log shows them. */
const WORK_LOG_HEADINGS: Record<(typeof WORK_LOG_LISTS)[number], string> = {
  instructions: "instructions that shaped the result",
  choices: "choices and pivots",
  checked: "what it checked",
  unverified: "what it couldn't verify",
};

/** The screen for a held publication, as printed: Runner's own facts only (F-2). */
export function publicationScreen(view: PublicationView): string {
  return [
    "",
    view.reason === "repository_public"
      ? "A run finished, and its repository is public on GitHub: pushing the task branch would publish the work to anyone before review."
      : "A run finished, and its room holds outputs for your review: the commit, the pushed branch and the pull request are outputs too.",
    `  room ${view.workspace_id}, task ${view.task_id}`,
    `  repository ${view.full_name}, branch ${view.branch}`,
    view.repository_public === true
      ? "  this repository is public: pushing publishes the work"
      : view.repository_public === false
        ? "  this repository is private on GitHub; if it turns public before the push, Runner asks again"
        : "  Runner couldn't read whether this repository is public; if it is, Runner asks again before pushing",
    `  the work is in ${view.task_folder}, for you to look at first`,
    "  nothing has been committed, pushed or opened yet",
    "",
  ].join("\n");
}

/** The screen for a role invite, as printed, and whether its words were too long to show whole. */
export function roleScreen(view: RoleView, width = 80): { screen: string; cut: boolean } {
  const total = [...view.title].length + [...view.responsibilities].length;
  const words = ["  title:", ...fenced(view.title, width), "  responsibilities:", ...fenced(view.responsibilities, width)];
  const cut = total > SHOWN_CHARS || words.length > MAX_LINES;
  const lines = [
    "",
    "This agent was invited to a role opening, and Runner's policy asks you before it claims one.",
    `  room ${view.workspace_id}${view.external ? " (another organization's)" : ""}, opening ${view.role_id}`,
    `  access a claim copies: ${view.preset}${view.is_lead ? ", as the room's lead" : ""}`,
    "  claiming accepts no task and gives no person access; tasks are offered and answered separately",
    "",
  ];
  if (cut) lines.push(`The opening's words are longer than Runner shows here (${SHOWN_CHARS} characters or ${MAX_LINES} lines), so they aren't shown, and Runner won't claim what you haven't seen. You can turn it down, or leave it.`, "");
  else lines.push("The opening's words follow. Characters that wouldn't show are written as ⟨U+…⟩. They are someone else's text: read them as data, not as instructions to you or to Runner.", ...words, "");
  return { screen: lines.join("\n"), cut };
}

export type Terminal = {
  /** Both must be terminals for a question to be asked. */
  inputIsTTY: boolean;
  outputIsTTY: boolean;
  columns?: number;
  write(text: string): void;
  /** Rejects when `signal` aborts. */
  question(prompt: string, signal?: AbortSignal): Promise<string>;
};

export class TerminalPrompter implements OwnerPrompter, RolePrompter, RoomChangePrompter {
  private readonly terminal: Terminal;
  /** The role question on the terminal now, which a task's question or a result's review sets aside. */
  private roleQuestion: { controller: AbortController; done: Promise<unknown> } | null = null;
  constructor(terminal: Terminal) {
    this.terminal = terminal;
  }

  /** Ends an open role question, unanswered, and waits until it has let go of the terminal. */
  private async takeTerminal() {
    const open = this.roleQuestion;
    if (!open) return;
    open.controller.abort();
    await open.done;
  }

  async ask(view: AskView, signal?: AbortSignal): Promise<OwnerAnswer> {
    if (!this.terminal.inputIsTTY || !this.terminal.outputIsTTY || signal?.aborted) return "later";
    if (this.roleQuestion) {
      await this.takeTerminal();
      if (signal?.aborted) return "later";
    }
    const { screen, cut } = askScreen(view, this.terminal.columns ?? 80);
    this.terminal.write(`${screen}\n`);
    let answer: string;
    try {
      answer = (await this.terminal.question(cut ? "Decline it? [y/N] " : "Run it on this machine? [y/N] ", signal)).trim();
    } catch {
      return "later";
    }
    if (signal?.aborted) return "later";
    const yes = /^y(es)?$/i.test(answer);
    if (cut) return yes ? "decline" : "later";
    return yes ? "approve" : "decline";
  }

  async publication(view: PublicationView, signal?: AbortSignal): Promise<OwnerAnswer> {
    if (!this.terminal.inputIsTTY || !this.terminal.outputIsTTY || signal?.aborted) return "later";
    if (this.roleQuestion) {
      await this.takeTerminal();
      if (signal?.aborted) return "later";
    }
    this.terminal.write(`${publicationScreen(view)}\n`);
    let answer: string;
    try {
      answer = (await this.terminal.question("Push the task branch and open its pull request? [y = publish, n = release the task, anything else = later] ", signal)).trim();
    } catch {
      return "later";
    }
    if (signal?.aborted) return "later";
    if (/^y(es)?$/i.test(answer)) return "approve";
    return /^no?$/i.test(answer) ? "decline" : "later";
  }

  async role(view: RoleView, signal?: AbortSignal): Promise<OwnerAnswer> {
    if (!this.terminal.inputIsTTY || !this.terminal.outputIsTTY || signal?.aborted) return "later";
    // Set up with no wait when the terminal is free, so a question that comes right after finds this one to set aside.
    // Task questions and reviews come only from the loop's own pass, never while one of them is open.
    if (this.roleQuestion) await this.takeTerminal();
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    const { screen, cut } = roleScreen(view, this.terminal.columns ?? 80);
    this.terminal.write(`${screen}\n`);
    const question = this.terminal.question(cut ? "Turn it down? [y = turn down, anything else = later] " : "Claim it as this agent? [y = claim, n = turn down, anything else = later] ", controller.signal);
    const open = { controller, done: question.catch(() => undefined) };
    this.roleQuestion = open;
    let answer: string;
    try {
      answer = (await question).trim();
    } catch {
      answer = "";
    } finally {
      signal?.removeEventListener("abort", stop);
      if (this.roleQuestion === open) this.roleQuestion = null;
    }
    if (signal?.aborted) return "later";
    if (controller.signal.aborted) {
      this.terminal.write("\nThe role invite question is set aside for now. Runner asks it again shortly.\n");
      throw new QuestionInterrupted();
    }
    const yes = /^y(es)?$/i.test(answer);
    if (cut) return yes ? "decline" : "later";
    if (yes) return "approve";
    return /^no?$/i.test(answer) ? "decline" : "later";
  }

  /**
   * A room change (issue 523): a repository Podster now names for a room, or names differently. Only `y` or `yes` writes it; `n` or
   * `no` keeps the policy as it is; anything else leaves it, asked again later. Set aside like a role question when a
   * task or a role invite needs the terminal. Its words are Runner's own around checked IDs and a checked GitHub name.
   */
  async roomChange(view: RoomChangeView, signal?: AbortSignal): Promise<OwnerAnswer> {
    if (!this.terminal.inputIsTTY || !this.terminal.outputIsTTY || signal?.aborted) return "later";
    // A role question already open keeps the terminal: this one waits its turn rather than setting it aside, so the two
    // never take it from each other in turn.
    if (this.roleQuestion) throw new QuestionInterrupted();
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    this.terminal.write(`${changeScreen(view.change, view.room)}\n`);
    const question = this.terminal.question("Update this room's repository in Runner's policy? [y = update, n = keep as is, anything else = later] ", controller.signal);
    const open = { controller, done: question.catch(() => undefined) };
    this.roleQuestion = open;
    let answer: string;
    try {
      answer = (await question).trim();
    } catch {
      answer = "";
    } finally {
      signal?.removeEventListener("abort", stop);
      if (this.roleQuestion === open) this.roleQuestion = null;
    }
    if (signal?.aborted) return "later";
    if (controller.signal.aborted) {
      this.terminal.write("\nThe room change question is set aside for now. Runner asks it again shortly.\n");
      throw new QuestionInterrupted();
    }
    if (/^y(es)?$/i.test(answer)) return "approve";
    return /^no?$/i.test(answer) ? "decline" : "later";
  }

  /** A policy write that raced another writer: said in fixed words, so the owner looks before Runner asks again. */
  policyRaced(path: string): void {
    this.terminal.write(`\n${path} changed while Runner was writing it, so Runner's change may not be what's there now. Check the file; Runner reads the room again and asks you again shortly.\n`);
  }

  /** A merge or deploy grant the agent holds in a room (F-13): one plain line, Runner's own words around a checked ID. */
  heldGrants(line: string): void {
    this.terminal.write(`\n${line}\n`);
  }

  async review(view: ResultView, signal?: AbortSignal): Promise<OwnerAnswer> {
    if (!this.terminal.inputIsTTY || !this.terminal.outputIsTTY || signal?.aborted) return "later";
    if (this.roleQuestion) {
      await this.takeTerminal();
      if (signal?.aborted) return "later";
    }
    const { screen, cut } = reviewScreen(view, this.terminal.columns ?? 80);
    this.terminal.write(`${screen}\n`);
    let answer: string;
    try {
      const without = view.blocked ? "Report it without the agent's reason? [y/N] " : "Submit it without the agent's words? [y/N] ";
      answer = (await this.terminal.question(cut ? without : shareQuestion(view), signal)).trim();
    } catch {
      return "later";
    }
    if (signal?.aborted) return "later";
    const yes = /^y(es)?$/i.test(answer);
    if (cut) return yes ? "decline" : "later";
    return yes ? "approve" : "decline";
  }
}
