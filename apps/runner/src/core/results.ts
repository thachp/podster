/**
 * Results (M7 step 11; RUNNER.md lifecycle step 9, "Exfiltration through results" in the threat model). Pure: what Runner
 * makes of a run's structured result before any of it is shown to the owner or submitted to Podster.
 *
 * - **Agent content is data.** The summary and the file paths are the agent's words: they are never logged, never stored
 *   in Runner's record, and never read for meaning. They become nothing but text inside a fenced part of the note.
 * - **Hidden characters become visible marks** (owed by step 12's harness). Every format character (general category Cf:
 *   bidi embeddings, overrides and isolates, zero widths, the byte order mark, tag characters…), every control character
 *   but the line feed, every space but the plain one, line and paragraph separators, combining and enclosing marks, lone
 *   surrogates, unassigned and private-use code points, the blank Braille pattern and every other default-ignorable code
 *   point is written as `⟨U+XXXX⟩`, so what the reviewer reads is what the agent wrote. This is Runner's one marking set:
 *   the terminal's ask and review screens use it too (review 4 on #465).
 * - **Secrets.** Words whose raw text hides characters and in which a secret shows once they're taken out are withheld
 *   whole, as are words that still show one, once redacted, when folded (`foldForSecrets`); otherwise every secret of a
 *   fixed shape is redacted, before the words are marked. Redaction is a backstop, not
 *   a control: the output policy is.
 * - **Machine paths.** This machine's home folder, in any of its spellings, and any `Users` folder's user name are written
 *   as `~`, and this machine's user name as a path segment as `[user]` (`machinePaths`), so the agent's words never carry
 *   a machine's user name or its folders to Podster (review L2 on PR 1077). A run sees only `/work` in its container, so
 *   such a path can come only from what it read; this is a backstop too.
 * - **The note is Runner's, in Markdown.** It states the outcome, the pull request (linked from fixed parts), branch and
 *   commit from Runner's own records, and tests as not run by Runner, in fixed words. The agent's words appear only when
 *   sharing is allowed, under Runner's own heading, the summary in a fenced code block whose fence no run of backticks in
 *   it can close and each file in a code span, so none can pass for Runner's or render as anything but text (review 1 on
 *   #465). They're cut once, to `NOTE_WORDS_BYTES` as the note lays them out, never inside a mark, when they're cleaned:
 *   the owner reviews exactly the cut words the note carries.
 */
import type { ObservedPart } from "./observed.js";
import { deliverableLabels, isDeliverableList, type DeliverableType } from "./deliverables.js";
import { isFullName } from "./policy.js";
import { pullRequestUrl } from "./repository.js";
import { MAX_IDEA_DESCRIPTION_BYTES, MAX_IDEA_TITLE_CHARS, MAX_WORK_LOG_ITEM_CHARS, WORK_LOG_LISTS, type RunIdea, type RunResult, type RunWorkLog } from "./tool-policy.js";

/** The server's limit on a submission's note (`crates/core` `MAX_NOTE_BYTES`). */
export const MAX_NOTE_BYTES = 16 * 1024;
/** The most of the agent's words, marked and redacted, a note carries. **Proposed** figure. */
export const NOTE_WORDS_BYTES = 12 * 1024;

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** Whether a character is written as a mark: every one in `HIDDEN` but the line feed and the plain space. */
const hidden = (ch: string) => ch !== "\n" && ch !== " " && HIDDEN.test(ch);
const mark = (cp: number) => `⟨U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** The text with every character that would draw nothing, or would reorder its neighbours, written as a mark. */
export function markHidden(text: string): string {
  let out = "";
  for (const ch of text) {
    if (hidden(ch)) out += mark(ch.codePointAt(0) as number);
    else out += ch;
  }
  return out;
}

/** The text with the hidden characters taken out, as a reader who doesn't see them would read it. */
const stripHidden = (text: string) => [...text].filter((ch) => !hidden(ch)).join("");
const hasHidden = (text: string) => [...text].some(hidden);

const REDACTED = "[redacted]";
/**
 * Secrets by their fixed shapes. Each is replaced whole; a `key = value` one keeps its name. Distinctive prefixes need no
 * boundary at all, so `key_sk-ant-…` or `xghp_…` can't hide one; the others need only no letter or digit before them,
 * since `\b` treats `_` as part of a word (review 3 on #465). No pattern matches `[redacted]` (review 2).
 */
const SECRETS: { pattern: RegExp; keep?: boolean }[] = [
  { pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  // GitHub's tokens, old (`ghs_` and 36 characters) and new (`ghs_APPID_JWT`, about 520): `_`, `-` and a dot that joins
  // two segments are all part of one, so the whole token goes, not just up to its first `_` or `.`. It runs before
  // `sk-ant-` and the rest, so another rule can't take a piece from the middle of one and leave its ends.
  { pattern: /gh[pousr]_(?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){20,}/g },
  { pattern: /sk-ant-[A-Za-z0-9_-]{8,}/g },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/g },
  { pattern: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g },
  { pattern: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g },
  { pattern: /(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/g },
  { pattern: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/g },
  { pattern: /(?<![A-Za-z0-9])[rs]k_(?:live|test)_[0-9A-Za-z]{16,}/g },
  { pattern: /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { pattern: /(?<![A-Za-z0-9])(?:bearer|token)\s+[A-Za-z0-9._~+/=-]{20,}/gi },
  { pattern: /(?<![A-Za-z0-9])((?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key)["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"'[\]]{8,}/gi, keep: true },
];

/** The text with every secret Runner recognises replaced by `[redacted]`, and how many were. */
export function redactSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const { pattern, keep } of SECRETS) {
    out = out.replace(pattern, (_whole, name: unknown) => {
      count++;
      return keep && typeof name === "string" ? `${name}${REDACTED}` : REDACTED;
    });
  }
  return { text: out, count };
}

/** The machine's own home folder, as `os.homedir()` and `process.platform` give it: Runner's `run` passes it in. */
export type MachineHome = { path: string; platform: string };

/** Characters that draw nothing, allowed between any two characters a path rule matches, so they can't hide one. */
const GAP = "[\\p{Cf}\\p{Mn}\\p{Me}\\p{Default_Ignorable_Code_Point}\\u2800]*";
/** A path separator: `/`, `\`, or JSON's escapes of them, `\\` and `\/`, with hidden characters around it. */
const SEP = `${GAP}(?:\\\\\\\\|\\\\/|\\\\|/)${GAP}`;
/** A path segment that can't be a user name's whole: none of the separators, quotes, brackets or spaces. */
const SEGMENT = "[^\\s/\\\\\"'`<>()[\\]{},;:|]";
/** After a user name: not more of a name, so `/Users/alice` never takes the start of `/Users/alicex`. */
const NAME_END = "(?![\\p{L}\\p{N}_-])";
const escape = (ch: string) => ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** A literal, matched with hidden characters allowed between its characters. */
const literal = (text: string) => [...text].map(escape).join(GAP);
/** A Windows drive's forms ahead of `\Users`: `C:`, `\\?\C:`, a UNC share's `\\host\c$`, WSL's `/mnt/c`, Git Bash's `/c`. */
const drive = (letter: string) => `(?:(?:${SEP}${SEP}[?.]${SEP})?${letter}${GAP}:|${SEP}${SEP}[^\\s/\\\\]+${SEP}${letter}${GAP}\\$|${SEP}mnt${SEP}${letter}|${SEP}${letter})`;
/** macOS's other spellings of the system volume: `/System/Volumes/Data` and `/Volumes/<name>`. */
const VOLUME = `(?:${SEP}System${SEP}Volumes${SEP}Data|${SEP}Volumes${SEP}[^/\\\\\\n]+?)`;
/** Generic: any `Users` folder's user name, on any drive or volume. A name of up to three words is taken when a separator follows. */
const USERS = new RegExp(`(?:${drive("[A-Za-z]")}|${VOLUME})?${SEP}${literal("Users")}${SEP}(?:${SEGMENT}+(?: ${SEGMENT}+){0,2}(?=${SEP})|${SEGMENT}+)`, "giu");
/** Too common as a folder's name to redact wherever it's a path segment. */
const COMMON_SEGMENTS = new Set(["app", "bin", "dev", "docs", "home", "lib", "opt", "root", "src", "test", "tmp", "user", "users", "usr", "var", "work"]);

/**
 * The rules for a machine: its own home folder exactly, wherever it appears (either slash, JSON-escaped, macOS's other
 * volume spellings, a Windows home's WSL, Git Bash and UNC forms; ignoring case on macOS and Windows) as `~`; any
 * `Users` folder's user name, as `~`; and this machine's user name wherever it's a whole path segment, as `[user]`.
 * Linux's `/home/<name>` has no generic rule, since routes such as `/home/feed` look the same: only the machine's own.
 */
function pathRules(home: MachineHome | undefined): { pattern: RegExp; to: string }[] {
  const rules: { pattern: RegExp; to: string }[] = [];
  const path = home?.path.trim() ?? "";
  const parts = path.split(/[\\/]+/).filter((p) => p.length > 0);
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  if (parts.length >= (windows ? 2 : 1)) {
    const flags = home?.platform === "darwin" || home?.platform === "win32" || windows ? "giu" : "gu";
    const segments = (windows ? parts.slice(1) : parts).map(literal).join(SEP);
    const prefix = windows ? drive(escape(path[0] as string)) : home?.platform === "darwin" ? `${VOLUME}?` : "";
    rules.push({ pattern: new RegExp(`${prefix}${SEP}${segments}${NAME_END}`, flags), to: "~" });
    const name = parts[parts.length - 1] as string;
    if ([...name].length >= 3 && !COMMON_SEGMENTS.has(name.toLowerCase())) {
      rules.push({ pattern: new RegExp(`(?<=(?:\\\\|/)${GAP})${literal(name)}${NAME_END}`, flags), to: "[user]" });
    }
  }
  rules.splice(rules.length > 0 ? 1 : 0, 0, { pattern: USERS, to: "~" });
  return rules;
}

/**
 * Machine paths in the agent's words (review L2 on PR 1077): the text with this machine's home folder and any `Users`
 * folder's user name written as `~`, and this machine's user name as a path segment written as `[user]`.
 */
export function machinePaths(home?: MachineHome): (text: string) => string {
  const rules = pathRules(home);
  return (text) => rules.reduce((out, { pattern, to }) => out.replace(pattern, to), text);
}

/** The rules without a machine's home: the generic `Users` one only. */
const GENERIC_PATHS = machinePaths();

/** Whether the text, as it is, holds a secret of a fixed shape. */
export const holdsSecret = (text: string) => SECRETS.some(({ pattern }) => text.search(pattern) >= 0);

/**
 * Letters from other scripts that read as a Latin letter, each followed by the letter it's read as. The same table as
 * `crates/core` `work_log::CONFUSABLES`, which a test holds equal, so Runner and the server fold text alike.
 */
export const CONFUSABLES = "АAВBЕEКKМMНHОOРPСCТTХXУYІIЈJЅSаaеeоoрpсcуyхxіiјjѕsԁdԛqԝwһhΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧXοoνvαaιi";
const LOOK_ALIKES = new Map([...CONFUSABLES].flatMap((ch, i, all) => (i % 2 === 0 ? [[ch, all[i + 1]] as [string, string]] : [])));

/**
 * The text as a reader would take it, as `crates/core` `work_log::fold_for_secrets` does: NFKD (fullwidth and other
 * compatibility forms read as plain letters, accents taken apart), every mark taken out, nonspacing, spacing and
 * enclosing, and each look-alike read as its Latin letter.
 */
export function foldForSecrets(text: string): string {
  return [...text.normalize("NFKD").replace(/\p{M}/gu, "")].map((ch) => LOOK_ALIKES.get(ch) ?? ch).join("");
}

/** Whether the text holds a secret as it is or as it reads folded: the rule `crates/core` `work_log::holds_secret` keeps. */
export const findsSecret = (text: string) => holdsSecret(text) || holdsSecret(foldForSecrets(text));

export type CleanResult = { ok: true; summary: string; files: string[]; redactions: number } | { ok: false; reason: "secret_hidden" };

/**
 * The result's words as they may be shown and sent: withheld whole when the raw text hides characters and a secret shows
 * once they're taken out; otherwise redacted, then marked, then cut as the note lays them out (review 2 on #465).
 */
export function cleanResult(result: RunResult, paths: (text: string) => string = GENERIC_PATHS): CleanResult {
  let redactions = 0;
  const clean = (raw: string): string | null => {
    const cleaned = cleanWords(raw, paths);
    if (cleaned === null) return null;
    redactions += cleaned.count;
    return cleaned.text;
  };
  const summary = clean(result.summary);
  const files = result.files.map(clean);
  if (summary === null || files.some((f) => f === null)) return { ok: false, reason: "secret_hidden" };
  return { ok: true, ...cutAgentWords(summary, files as string[]), redactions };
}

/**
 * One piece of the agent's words as it may be shown and sent: null when the raw text hides characters and a secret shows
 * once they're taken out, or a secret shows only folded; otherwise redacted, then marked.
 */
function cleanWords(raw: string, paths: (text: string) => string): { text: string; count: number } | null {
  if (hasHidden(raw) && holdsSecret(stripHidden(raw))) return null;
  const secrets = redactSecrets(raw);
  // A secret only a folded reading shows (a spacing mark inside it, fullwidth letters, a look-alike letter in its name)
  // can't be redacted in place, so the words are withheld whole, as for hidden characters.
  if (findsSecret(stripHidden(secrets.text))) return null;
  // A home folder's path is written as `~`. It isn't counted: the count is of secrets, which the note and review name.
  return { text: markHidden(paths(secrets.text)), count: secrets.count };
}

/**
 * The most lines an idea's description may have for the owner's review to show it whole (issue 952, review of PR 1030):
 * an idea is its own block on the review screen, apart from the words, so one past this isn't shown or sent, and never
 * keeps the words from being shared. **Proposed** figure.
 */
export const MAX_IDEA_REVIEW_LINES = 100;
export const ideaFitsReview = (idea: RunIdea): boolean => idea.description.split("\n").length <= MAX_IDEA_REVIEW_LINES;

export type CleanIdea = { ok: true; idea: RunIdea; redactions: number } | { ok: false; reason: "idea_secret_hidden" | "idea_too_long" };

/**
 * The run's idea as it may be shown to the owner and filed (issue 952, ruling 84): the same known-secrets rule as the
 * result's words, withheld whole where a secret hides, otherwise redacted and marked. Marks and redactions can lengthen
 * it, so it's held to the server's bounds again, and one that no longer fits isn't filed: never cut, so what the owner
 * reviews is what's sent.
 */
export function cleanIdea(idea: RunIdea, paths: (text: string) => string = GENERIC_PATHS): CleanIdea {
  const title = cleanWords(idea.title, paths);
  const description = cleanWords(idea.description, paths);
  if (title === null || description === null) return { ok: false, reason: "idea_secret_hidden" };
  if ([...title.text].length > MAX_IDEA_TITLE_CHARS || byteLength(description.text) > MAX_IDEA_DESCRIPTION_BYTES) return { ok: false, reason: "idea_too_long" };
  return { ok: true, idea: { title: title.text, description: description.text }, redactions: title.count + description.count };
}

export type CleanWorkLog = { ok: true; log: RunWorkLog; redactions: number } | { ok: false; reason: "work_log_secret_hidden" | "work_log_too_long" };

/**
 * The run's work log as it may be shown to the owner and attached (issue 980, W5): the same known-secrets rule as the
 * result's words, item by item, and the whole log withheld where any item hides a secret; otherwise redacted and marked.
 * Marks and redactions can lengthen an item, so each is held to the server's bound again, and a log with one that no
 * longer fits isn't attached: never cut, so what the owner reviews is what's sent. Podster checks it again and refuses
 * the whole log (`work_log_secret`) if any text still looks like a secret.
 */
export function cleanWorkLog(log: RunWorkLog, paths: (text: string) => string = GENERIC_PATHS): CleanWorkLog {
  const out: RunWorkLog = { instructions: [], choices: [], checked: [], unverified: [] };
  let redactions = 0;
  for (const name of WORK_LOG_LISTS) {
    for (const item of log[name]) {
      const cleaned = cleanWords(item, paths);
      if (cleaned === null) return { ok: false, reason: "work_log_secret_hidden" };
      if ([...cleaned.text].length > MAX_WORK_LOG_ITEM_CHARS) return { ok: false, reason: "work_log_too_long" };
      out[name].push(cleaned.text);
      redactions += cleaned.count;
    }
  }
  return { ok: true, log: out, redactions };
}

export type NotePullRequest = { full_name: string; number: number; branch: string; commit: string };
export type NoteWords = { kind: "shared"; summary: string; files: string[]; redactions: number } | { kind: "withheld" | "lost" | "secret_hidden" };

const WHY_NOT_SHARED: Record<Exclude<NoteWords["kind"], "shared">, string> = {
  withheld: "The agent's words aren't shared: this room's output policy holds them for the machine's owner, who chose not to share them.",
  lost: "The agent's words aren't shared: Runner restarted before sending them, and it never stores them.",
  secret_hidden: "The agent's words aren't shared: they held what looked like a secret hidden among characters that don't show.",
};
const CUT = "⟨cut by Runner⟩";

const WORDS_HEADING = "### Agent's words (unverified)";
const FILES_HEADING = "### Files the agent named";
const TOKENS = /⟨U\+[0-9A-F]{4,6}⟩|[\s\S]/gu;
const longestRun = (text: string, ch: "`" | "~") => Math.max(0, ...[...text.matchAll(ch === "`" ? /`+/g : /~+/g)].map((m) => m[0].length));

/**
 * Text as a Markdown code span, so nothing in it is read as Markdown: its delimiter is longer than any run of backticks in
 * it, and it's padded with a space on each side when it needs one, which the reader takes off again. A line feed can't be
 * in one, since it could start a block of its own, so it's written as a mark.
 */
export function codeSpan(text: string): string {
  const one = text.replace(/\n/g, mark(0x0a));
  const fence = "`".repeat(longestRun(one, "`") + 1);
  const pad = one === "" || one.startsWith("`") || one.endsWith("`") || one.startsWith(" ") || one.endsWith(" ") ? " " : "";
  return `${fence}${pad}${one}${pad}${fence}`;
}

/**
 * Text as a fenced Markdown code block marked `text`: its fence is backticks, longer than any run of backticks in it and
 * never fewer than three, so no line of the text can close it, and nothing in it is read as Markdown or HTML.
 */
export function codeBlock(text: string): string {
  const fence = "`".repeat(Math.max(3, longestRun(text, "`") + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/**
 * The agent's words, marked, cut so that their part of the note, as `agentSection` lays it out, is at most
 * `NOTE_WORDS_BYTES`, on a character's edge and never inside a mark, with `CUT` at the end when cut. Words that fit come
 * back as they are, so cutting twice changes nothing.
 */
export function cutAgentWords(summary: string, files: string[]): { summary: string; files: string[] } {
  if (byteLength(agentSection(summary, files)) <= NOTE_WORDS_BYTES) return { summary, files };
  const said = summary.match(TOKENS) ?? [];
  const named = files.map((f) => f.match(TOKENS) ?? []);
  // The words kept up to a count of characters (marks count as one), read through the summary and then each file.
  const keep = (count: number): { summary: string; files: string[] } => {
    if (count < said.length || named.length === 0) return { summary: `${said.slice(0, count).join("")}${CUT}`, files: [] };
    let left = count - said.length;
    const kept: string[] = [];
    for (const file of named) {
      if (left < file.length) {
        if (left > 0) kept.push(`${file.slice(0, left).join("")}${CUT}`);
        else if (kept.length > 0) kept[kept.length - 1] += CUT;
        else return { summary: `${summary}${CUT}`, files: [] };
        return { summary, files: kept };
      }
      kept.push(file.join(""));
      left -= file.length;
    }
    return { summary, files: kept };
  };
  // Each more character kept makes the section no shorter, so the most that fits is found by halving.
  const total = said.length + named.reduce((n, f) => n + f.length, 0);
  let low = 0;
  let high = total - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (byteLength(agentSection(keep(mid).summary, keep(mid).files)) <= NOTE_WORDS_BYTES) low = mid;
    else high = mid - 1;
  }
  return keep(low);
}

/** The agent's part of the note: the summary in a code block, the files named as a list of code spans, under Runner's headings. */
function agentSection(summary: string, files: string[]): string {
  return [WORDS_HEADING, "", codeBlock(summary), ...(files.length > 0 ? ["", FILES_HEADING, "", ...files.map((f) => `- ${codeSpan(f)}`)] : [])].join("\n");
}

/**
 * The submission's note, as Markdown: Runner's fixed words, and the agent's only when shared, only in a code block and
 * code spans under Runner's headings, so none of theirs can read as Runner's or become anything but text.
 */
export function composeNote(input: { task_id: string; pull_request: NotePullRequest | null; words: NoteWords; unlinked?: boolean; no_code?: boolean; deliverable?: readonly DeliverableType[] }): string {
  const pr = input.pull_request;
  const words = input.words;
  const linked = pr && isFullName(pr.full_name) && Number.isSafeInteger(pr.number) && pr.number > 0;
  const facts = [
    `- Task: ${codeSpan(input.task_id)}`,
    "- Outcome: the agent reported the task completed. Runner checked the result's form, not its claims.",
    ...(pr
      ? [
          `- Pull request: ${linked ? `[#${pr.number} in ${pr.full_name}](${pullRequestUrl(pr.full_name, pr.number)})` : codeSpan(`#${pr.number} in ${pr.full_name}`)}. Runner pushed and opened it, and checked it on GitHub.`,
          `- Branch: ${codeSpan(pr.branch)}`,
          `- Commit: ${codeSpan(pr.commit)}`,
        ]
      : [input.no_code ? "- Repository: Podster said this task is marked no code, so Runner ran it without a checkout and pushed nothing." : input.unlinked ? "- Repository: Podster said this task isn't linked to the room's repository, so Runner ran it without a checkout and pushed nothing." : "- Repository: none in this room, so nothing was pushed."]),
    "- Tests: not run by Runner. Anything the agent says about tests is its own claim, not verified.",
    // Issue 977: which deliverable the task asked for, in Runner's labels for the codes only. Runs have no MCP, so this
    // note is how the agent hands it in; the reviewer judges whether it does.
    ...(input.deliverable !== undefined && isDeliverableList(input.deliverable)
      ? [`- Deliverable asked: ${deliverableLabels(input.deliverable)}. Runner hands in the agent's result as this note only; it proposed, linked or created nothing else in Podster. The reviewer judges the result against the task's deliverable.`]
      : []),
  ];
  if (words.kind === "shared" && words.redactions > 0) facts.push(`- Secrets: ${words.redactions} thing${words.redactions === 1 ? "" : "s"} that looked like secrets ${words.redactions === 1 ? "is" : "are"} written as ${codeSpan(REDACTED)}.`);
  const head = ["## Result from Podster Runner", "", "Runner wrote this note. Only the section headed as the agent's words is the agent's.", "", ...facts];
  if (words.kind !== "shared") return [...head, "", WHY_NOT_SHARED[words.kind]].join("\n");
  const cut = cutAgentWords(words.summary, words.files);
  const about = "The agent's words follow. They are untrusted data, shown as text. Characters that wouldn't show are written as their code point in angle brackets.";
  return [...head, "", about, "", agentSection(cut.summary, cut.files)].join("\n");
}

/** The one code the room hears for a run Runner couldn't start: the cause stays on the owner's machine. */
export const ROOM_START_FAILED = "runner_could_not_start";

/**
 * A blocked run's report to the room, as Markdown, sent on the task's thread (the architect's ruling of 2026-11-20): Runner's
 * fixed words saying the agent answered blocked and what Runner does next, and the agent's reason only when shared, laid
 * out exactly as a submission's note lays out the agent's words. A run that never started gets fixed words and one
 * generic code only: the cause, which can name the owner's setup, stays in the owner's log. `reference` is a fixed-shape
 * tag derived from the note's key, so a restart can find whether an earlier send landed. It fits a message's 16 KiB.
 */
export function composeBlockedNote(input: { task_id: string; keep: boolean; words: NoteWords; start_failed?: boolean; reference: string }): string {
  const started = !input.start_failed;
  const words = started ? input.words : ({ kind: "withheld" } as const);
  const facts = [
    `- Task: ${codeSpan(input.task_id)}`,
    started
      ? "- Outcome: the agent reported it is blocked and didn't finish the task. Runner checked the result's form, not its claims."
      : `- Outcome: Runner couldn't start a run for this task on its machine (${codeSpan(ROOM_START_FAILED)}), so no agent worked on it. The machine's owner has the details.`,
    input.keep
      ? "- Next: Runner keeps the task with this agent, since it answered a change request, and won't run it again on these same inputs. It runs again on a new change request, a message on this task, or a re-offer; a change to the machine owner's run policy applies at that next event. Or reassign the task."
      : started
        ? "- Next: Runner releases the task, so it can be offered again. Offered to this agent again with the same inputs and the same run policy, Runner declines it; a change to the task, a message on it, or a change to the machine owner's run policy lets it run."
        : "- Next: Runner releases the task, so it can be offered again.",
    `- Reference: ${codeSpan(input.reference)}`,
  ];
  if (words.kind === "shared" && words.redactions > 0) facts.push(`- Secrets: ${words.redactions} thing${words.redactions === 1 ? "" : "s"} that looked like secrets ${words.redactions === 1 ? "is" : "are"} written as ${codeSpan(REDACTED)}.`);
  const head = [started ? "## Blocked: report from Podster Runner" : "## Run failed to start: report from Podster Runner", "", started ? "Runner wrote this note. Only the section headed as the agent's words is the agent's." : "Runner wrote this note. No agent ran, so there are no agent's words.", "", ...facts];
  if (!started) return head.join("\n");
  if (words.kind !== "shared") return [...head, "", WHY_NOT_SHARED[words.kind]].join("\n");
  const cut = cutAgentWords(words.summary, words.files);
  const about = "The agent's reason follows. It is untrusted data, shown as text. Characters that wouldn't show are written as their code point in angle brackets.";
  return [...head, "", about, "", agentSection(cut.summary, cut.files)].join("\n");
}

/**
 * What the owner reviews on this machine before a held result's words are shared: the words exactly as the note would
 * carry them (redacted, marked and cut), and the pull request from Runner's own records. Never stored or logged.
 */
export type ResultView = {
  workspace_id: string;
  task_id: string;
  pull_request: NotePullRequest | null;
  summary: string;
  files: string[];
  redactions: number;
  blocked?: boolean;
  /**
   * Issue 952: the idea Runner would file to the room's Ideas inbox if the owner shares the words, cleaned as it would be
   * sent. Only where the room's policy says `ideas: true`; one answer covers the words and the idea.
   */
  idea?: RunIdea;
  /**
   * Issue 980 (W5): the work log Runner would attach to the submission, as a draft for the agent's controller in Podster,
   * if the owner shares the words, cleaned as it would be sent. Only where the room drafts one; one answer covers all.
   */
  work_log?: RunWorkLog;
  /**
   * Ruling 103: Runner's observed part of the work log, exactly as it would be sent with it, shown and never edited: what
   * Runner recorded of the run, not the agent's words.
   */
  observed?: ObservedPart;
};
