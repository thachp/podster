/**
 * Runner's decision on each tool call (M7 step 9(a); the architect's ruling 2 of 2026-11-17; decision 29's condition 2;
 * S-37, S-41). Pure: the run's facts and the call in, allow or refuse out.
 *
 * - **Only Runner's own tools,** by their names in the run policy (`read`, `search`, `write`, `edit`, `shell`), and the
 *   result tool the policy names (spike B ruling 2). Any other name refuses: an SDK's built-in tools, a repository's MCP
 *   tools, subagents and skills included.
 * - **No shell unless the policy names it.** Network is the container's, from the policy's hosts (`run-interface.ts`).
 * - **Every path stays inside the task's folder:** relative, or under `/work`, the folder's own name in both containers
 *   and Claude Code's working folder there; without `..` or empty segments, and without backslashes or control
 *   characters. A `.` segment is dropped, and a folder's path (search's) may end in one `/`. The real run of 2026-11-19
 *   showed a call naming a file the model's own way being refused as outside the folder, so only the one fixed prefix
 *   is taken off; what follows it is checked as any relative path. Git's own folder is refused too, at any depth: Runner's own Git works on
 *   this folder later (step 10), and hooks or config written there would act outside the container. Segments are compared
 *   folded (compatibility-normalised, marks and default-ignorable characters removed, case folded), so no look-alike of
 *   `.git` passes, and a segment ending in a space or a dot is refused, as some file systems drop them (L2 on #459).
 * - **No segment starts with `-`,** so no path reads as an option to the program running a tool (L1 on #459). Step
 *   9(b)'s sandbox runs each tool from an argument array with no shell: search as `rg` with fixed flags, `-e PATTERN --
 *   ./path`; read, write and edit never through a shell.
 * - **Each tool's input in exactly its shape;** anything else refuses.
 * - **The structured result is bounded** here, so an oversize one is refused at the decision point as well as after.
 *
 * Symbolic links can't be judged here; the container, with only the task's folder mounted, is the boundary for them.
 * Agent content is data: a call's input is checked, never followed as instructions, and a decision carries codes only.
 */
import { RESULT_TOOL, type RunFacts, type Tool } from "./policy.js";
import { isChangeType, type ChangeType } from "./pull-text.js";
import { PAGE_PATTERN, REF_PATTERN } from "./references.js";

export const MAX_PATH_CHARS = 1_024;
export const MAX_CONTENT_CHARS = 1_000_000;
export const MAX_COMMAND_CHARS = 8_000;
export const MAX_PATTERN_CHARS = 1_000;
export const MAX_SUMMARY_CHARS = 2_000;
export const MAX_RESULT_FILES = 100;
/** An idea's title, in characters after trimming, as `crates/core` `ideas::MAX_TITLE_CHARS` (issue 952). */
export const MAX_IDEA_TITLE_CHARS = 120;
/** An idea's description, in UTF-8 bytes after trimming, as `crates/core` `ideas::MAX_DESCRIPTION_BYTES`. */
export const MAX_IDEA_DESCRIPTION_BYTES = 8_192;
/** Items in each of a work log's four lists, as `crates/core` `work_log::MAX_ITEMS` (issue 980). */
export const MAX_WORK_LOG_ITEMS = 10;
/** One work-log item, in characters after trimming, as `crates/core` `work_log::MAX_ITEM_CHARS`. */
export const MAX_WORK_LOG_ITEM_CHARS = 280;
/** A work log's four lists, in the order a log shows them, as `crates/core` `work_log::Reported::lists`. */
export const WORK_LOG_LISTS = ["instructions", "choices", "checked", "unverified"] as const;

export type ToolCall = { call_id: string; tool: string; input: unknown };

export type AllowedCall =
  | { call_id: string; tool: "read"; path: string }
  | { call_id: string; tool: "search"; pattern: string; path: string }
  | { call_id: string; tool: "write"; path: string; content: string }
  | { call_id: string; tool: "edit"; path: string; old: string; new: string }
  | { call_id: string; tool: "shell"; command: string }
  // Issue 1029: read-only reference reads, run in Runner's own process (`references.ts`), never in a container.
  | { call_id: string; tool: "list_references" }
  | { call_id: string; tool: "read_reference"; ref: string; page: string | null }
  | { call_id: string; tool: typeof RESULT_TOOL; result: RunResult };

export type ToolRefusal =
  | "call_invalid"
  | "tool_not_allowed"
  | "shell_not_allowed"
  | "input_invalid"
  | "path_outside_folder"
  | "path_not_allowed"
  | "result_invalid"
  | "run_stopped"
  // Auto's `delegate` (issue 749, slice 6; `specialists.ts`'s `decideDelegation`), and the lead's result before any
  // specialist completed.
  | "specialist_not_granted"
  | "delegation_busy"
  | "delegation_limit"
  | "delegation_missing";

/** Which rule a refused structured result broke: a fixed code, logged and told to the agent, never its text. */
export const RESULT_RULES = [
  "result_not_object",
  "result_missing_field",
  "result_unknown_field",
  "result_status_invalid",
  "result_summary_empty",
  "result_summary_too_long",
  "result_summary_control_char",
  "result_files_not_list",
  "result_too_many_files",
  "result_file_outside_folder",
  "result_file_not_allowed",
  "result_file_duplicate",
  // Issue 952 (ruling 84): the optional idea for the room's Ideas inbox.
  "result_idea_invalid",
  "result_idea_title_invalid",
  "result_idea_description_invalid",
  // Issue 980 (W5): the optional work log, attached to the submission as a draft for the owner.
  "result_work_log_invalid",
  "result_work_log_item_invalid",
] as const;
export type ResultRule = (typeof RESULT_RULES)[number];

export type ToolDecision = { allow: true; call: AllowedCall } | { allow: false; reason: ToolRefusal; rule?: ResultRule };

/**
 * A run's structured result: bounded, and only ever data. `change_type` is the kind of change the agent says it made,
 * kept only when it is one of `CHANGE_TYPES`; it picks the pull request title's type and nothing else (`pull-text.ts`).
 */
export type RunResult = { status: "completed" | "blocked"; summary: string; files: string[]; change_type?: ChangeType; idea?: RunIdea; work_log?: RunWorkLog };
/**
 * An idea the agent proposes for the room's Ideas inbox (issue 952, ruling 84): a title and a description, trimmed, in
 * the server's bounds. Data only: Runner files it with its own credential after the submission, only where the owner's
 * policy and the room's output rule both allow it (`lifecycle.ts`), and nothing in the container can file one.
 */
export type RunIdea = { title: string; description: string };
/**
 * What the agent says of how it did the task (issue 980, AGENT-WORK-LOG.md section 2): four short lists, trimmed, in the
 * server's bounds, at least one item in all. The agent's claims, never facts. Data only: Runner attaches it to the
 * submission with `attach_work_log` after `submit_task` succeeds, under the room's output rule (`lifecycle.ts`), where
 * Podster holds it as a draft for the person who controls the agent; nothing in the container can attach one.
 */
export type RunWorkLog = { instructions: string[]; choices: string[]; checked: string[]; unverified: string[] };

const CALL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** Control characters, other than tab and newline in free text. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const PATH_BAD = /[\u0000-\u001f\u007f-\u009f\\]/;
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const MARKS = /\p{M}/gu;

/** A segment as a file system might see it: compatibility forms, marks and invisible characters gone, case folded. */
export function foldedSegment(segment: string): string {
  return segment.normalize("NFKD").replace(MARKS, "").replace(IGNORABLE, "").toUpperCase().toLowerCase().normalize("NFKC");
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** Exactly these keys: every one in `required`, others only from `optional`. */
function shaped(v: unknown, required: string[], optional: string[] = []): v is Obj {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  return required.every((k) => Object.hasOwn(v, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}
const text = (v: unknown, max: number, min = 0): v is string => typeof v === "string" && v.length >= min && v.length <= max;

/** The task's folder, as both containers name it: mounted there in the task's, and Claude Code's working folder in its own. */
export const TASK_FOLDER_IN_CONTAINER = "/work";

/**
 * A path inside the task's folder, written plainly: `src/./a.ts` and `/work/src/a.ts` are `src/a.ts`; `.` (the folder),
 * `/work` and a trailing `/` only when a folder is allowed.
 */
export function taskPath(raw: unknown, folderAllowed = false): { ok: true; path: string } | { ok: false; reason: "path_outside_folder" | "path_not_allowed" } {
  const outside = { ok: false as const, reason: "path_outside_folder" as const };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_PATH_CHARS || PATH_BAD.test(raw) || /^[A-Za-z]:/.test(raw)) return outside;
  let rel = raw;
  if (rel === TASK_FOLDER_IN_CONTAINER) rel = ".";
  else if (rel.startsWith(`${TASK_FOLDER_IN_CONTAINER}/`)) rel = rel.slice(TASK_FOLDER_IN_CONTAINER.length + 1);
  if (rel.startsWith("/")) return outside;
  if (folderAllowed && rel.endsWith("/")) rel = rel.slice(0, -1);
  if (rel.length === 0) {
    if (!folderAllowed) return outside;
    rel = ".";
  }
  const segments = rel.split("/");
  const kept: string[] = [];
  for (const segment of segments) {
    if (segment === ".." || segment === "") return outside;
    if (segment === ".") continue;
    const folded = foldedSegment(segment);
    const plain = segment.normalize("NFC").replace(IGNORABLE, "");
    if (folded === ".git" || segment.startsWith("-") || folded.startsWith("-") || /[ .]$/.test(plain) || /[ .]$/.test(folded)) return { ok: false, reason: "path_not_allowed" };
    kept.push(segment);
  }
  if (kept.length === 0) return folderAllowed ? { ok: true, path: "." } : outside;
  return { ok: true, path: kept.join("/") };
}

/**
 * What a refusal tells the model: fixed text for each code, so a model that named a path its own way can name it again
 * the folder's way. Nothing of the call's input is in it but, for a summary refused as too long, its length as a number
 * (2026-11-27: the same refusal twice in a row), given the call's input, so the next try can be cut to fit.
 */
export function refusalText(reason: ToolRefusal, rule?: ResultRule, input?: unknown): string {
  if (reason === "result_invalid" && rule) {
    const summary = rule === "result_summary_too_long" && isObj(input) && typeof input.summary === "string" ? input.summary : null;
    const length = summary === null ? "" : ` Yours is ${summary.length}, so cut at least ${summary.length - MAX_SUMMARY_CHARS}.`;
    return `Runner refused this result: ${RESULT_RULE_TEXT[rule]}${length} Fix that and give the structured result again.`;
  }
  switch (reason) {
    case "path_outside_folder":
      return `Runner refused this call: the path is outside the task's folder. Give a path relative to the task's folder, such as notes.txt or src/a.ts; the folder is also ${TASK_FOLDER_IN_CONTAINER}, your working folder.`;
    case "path_not_allowed":
      return "Runner refused this call: that path isn't allowed. Git's own folder, a name starting with - and a name ending in a space or a dot are refused.";
    case "specialist_not_granted":
      return "Runner refused this delegation: this run may delegate only to the specialists your instructions list, by their IDs.";
    case "delegation_busy":
      return "Runner refused this delegation: another specialist is still running. Delegate one part at a time.";
    case "delegation_limit":
      return "Runner refused this delegation: this run has started as many specialists as it may. Give the structured result now.";
    case "delegation_missing":
      return "Runner refused this result: give status completed only after a specialist you delegated to completed its part. Delegate first, or give status blocked.";
    default:
      return "Runner refused this call.";
  }
}

/** Each result rule, in fixed words for the agent: what was wrong, never what it wrote. */
export const RESULT_RULE_TEXT: Record<ResultRule, string> = {
  result_not_object: "the result must be an object with status, summary and files.",
  result_missing_field: "a required field is missing: status, summary and files are all required.",
  result_unknown_field: "it has an unknown field: only status, summary, files, change_type, idea and work_log are allowed.",
  result_status_invalid: "status must be completed or blocked.",
  result_summary_empty: "summary must not be empty.",
  result_summary_too_long: `summary must be at most ${MAX_SUMMARY_CHARS} characters; shorten it.`,
  result_summary_control_char: "summary holds a control character; only tabs and line breaks are allowed.",
  result_files_not_list: "files must be a list of paths.",
  result_too_many_files: `files lists more than ${MAX_RESULT_FILES} paths.`,
  result_file_outside_folder: `a file in files is not a path inside the task's folder; give paths relative to it, such as src/a.ts (the folder is ${TASK_FOLDER_IN_CONTAINER}).`,
  result_file_not_allowed: "a file in files isn't allowed: Git's own folder, a name starting with - and a name ending in a space or a dot are refused.",
  result_file_duplicate: "files names the same path twice.",
  result_idea_invalid: "idea must be an object with exactly a title and a description, or left out.",
  result_idea_title_invalid: `idea's title must be one line of 1 to ${MAX_IDEA_TITLE_CHARS} characters.`,
  result_idea_description_invalid: `idea's description must be 1 to ${MAX_IDEA_DESCRIPTION_BYTES} bytes, with no control characters but tabs and line breaks.`,
  result_work_log_invalid: `work_log must be an object with only the lists ${WORK_LOG_LISTS.join(", ")}, each a list of at most ${MAX_WORK_LOG_ITEMS} strings, or left out.`,
  result_work_log_item_invalid: `each work_log item must be one line of 1 to ${MAX_WORK_LOG_ITEM_CHARS} characters, with no control characters.`,
};

/**
 * The structured result, bounded: a status, a summary of at most `MAX_SUMMARY_CHARS`, and files inside the folder. An
 * optional `change_type` not on the list is dropped, never a reason to refuse the result: the title's type is then `chore`.
 */
export function parseRunResult(v: unknown): { ok: true; value: RunResult } | { ok: false; rule: ResultRule } {
  const no = (rule: ResultRule) => ({ ok: false as const, rule });
  if (!isObj(v)) return no("result_not_object");
  if (!["status", "summary", "files"].every((k) => Object.hasOwn(v, k))) return no("result_missing_field");
  if (!Object.keys(v).every((k) => ["status", "summary", "files", "change_type", "idea", "work_log"].includes(k))) return no("result_unknown_field");
  if (v.status !== "completed" && v.status !== "blocked") return no("result_status_invalid");
  if (typeof v.summary !== "string" || v.summary.length === 0) return no("result_summary_empty");
  if (!text(v.summary, MAX_SUMMARY_CHARS, 1)) return no("result_summary_too_long");
  if (CONTROL.test(v.summary)) return no("result_summary_control_char");
  if (!Array.isArray(v.files)) return no("result_files_not_list");
  if (v.files.length > MAX_RESULT_FILES) return no("result_too_many_files");
  const files: string[] = [];
  for (const f of v.files) {
    const path = taskPath(f);
    if (!path.ok) return no(path.reason === "path_not_allowed" ? "result_file_not_allowed" : "result_file_outside_folder");
    if (files.includes(path.path)) return no("result_file_duplicate");
    files.push(path.path);
  }
  const idea = parseIdea(v.idea);
  if (!idea.ok) return no(idea.rule);
  const workLog = parseWorkLog(v.work_log);
  if (!workLog.ok) return no(workLog.rule);
  return {
    ok: true,
    value: { status: v.status, summary: v.summary, files, ...(isChangeType(v.change_type) ? { change_type: v.change_type } : {}), ...(idea.value ? { idea: idea.value } : {}), ...(workLog.value ? { work_log: workLog.value } : {}) },
  };
}

/**
 * The result's optional work log (issue 980), trimmed and held to the server's own rules (`crates/core`
 * `work_log::check`), so one Podster would refuse for its shape is refused here, where the agent can fix it. Missing or
 * null is none, a missing or null list is empty, and a log with no item at all is none: it's optional evidence, never
 * needed. Hidden characters aren't refused here: Runner marks them before anything is shown or sent (`results.ts`).
 */
function parseWorkLog(v: unknown): { ok: true; value: RunWorkLog | null } | { ok: false; rule: ResultRule } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (!shaped(v, [], [...WORK_LOG_LISTS])) return { ok: false, rule: "result_work_log_invalid" };
  const log: RunWorkLog = { instructions: [], choices: [], checked: [], unverified: [] };
  for (const name of WORK_LOG_LISTS) {
    const list = v[name];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list) || list.length > MAX_WORK_LOG_ITEMS) return { ok: false, rule: "result_work_log_invalid" };
    for (const item of list) {
      if (typeof item !== "string") return { ok: false, rule: "result_work_log_invalid" };
      const trimmed = item.trim();
      if (trimmed.length === 0 || [...trimmed].length > MAX_WORK_LOG_ITEM_CHARS || BREAKS.test(trimmed)) return { ok: false, rule: "result_work_log_item_invalid" };
      log[name].push(trimmed);
    }
  }
  return { ok: true, value: WORK_LOG_LISTS.some((name) => log[name].length > 0) ? log : null };
}

/** Line breaks and every control character: none may be in an idea's title, as `crates/core` `ideas::has_breaks`. */
const BREAKS = /[\p{Cc}\u2028\u2029]/u;
/** Control characters but a tab and the line breaks, refused in an idea's description as `ideas::clean_description` does. */
const DESCRIPTION_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/**
 * The result's optional idea (issue 952), trimmed and held to the server's own rules, so one Podster would refuse is
 * refused here, where the agent can fix it. Missing or null is none.
 */
function parseIdea(v: unknown): { ok: true; value: RunIdea | null } | { ok: false; rule: ResultRule } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (!shaped(v, ["title", "description"]) || typeof v.title !== "string" || typeof v.description !== "string") return { ok: false, rule: "result_idea_invalid" };
  const title = v.title.trim();
  if (title.length === 0 || [...title].length > MAX_IDEA_TITLE_CHARS || BREAKS.test(title)) return { ok: false, rule: "result_idea_title_invalid" };
  const description = v.description.trim();
  if (description.length === 0 || new TextEncoder().encode(description).byteLength > MAX_IDEA_DESCRIPTION_BYTES || DESCRIPTION_BAD.test(description)) return { ok: false, rule: "result_idea_description_invalid" };
  return { ok: true, value: { title, description } };
}

/** Whether the run's facts allow this call, and the call as Runner will run it. */
export function decideToolCall(facts: Pick<RunFacts, "tools" | "shell" | "result_tool"> & { references?: true }, call: unknown): ToolDecision {
  const refuse = (reason: ToolRefusal): ToolDecision => ({ allow: false, reason });
  if (!shaped(call, ["call_id", "tool", "input"]) || typeof call.call_id !== "string" || !CALL_ID.test(call.call_id) || typeof call.tool !== "string") return refuse("call_invalid");
  const call_id = call.call_id;
  const input = call.input;

  if (call.tool === facts.result_tool && call.tool === RESULT_TOOL) {
    const result = parseRunResult(input);
    return result.ok ? { allow: true, call: { call_id, tool: RESULT_TOOL, result: result.value } } : { allow: false, reason: "result_invalid", rule: result.rule };
  }
  // Issue 1029: only where the run's facts carry `references: true`; exactly `{}`, or exactly a ref and a page (a missing
  // page is the first, as a strict-schema driver drops a null). The room and the task are never the model's to name.
  if (call.tool === "list_references" || call.tool === "read_reference") {
    if (facts.references !== true) return refuse("tool_not_allowed");
    if (call.tool === "list_references") return shaped(input, []) ? { allow: true, call: { call_id, tool: "list_references" } } : refuse("input_invalid");
    if (!shaped(input, ["ref"], ["page"]) || typeof input.ref !== "string" || !REF_PATTERN.test(input.ref)) return refuse("input_invalid");
    const page = input.page ?? null;
    if (page !== null && (typeof page !== "string" || !PAGE_PATTERN.test(page))) return refuse("input_invalid");
    return { allow: true, call: { call_id, tool: "read_reference", ref: input.ref, page } };
  }
  const tool = call.tool as Tool;
  if (tool === "shell") {
    if (!facts.shell || !facts.tools.includes("shell")) return refuse("shell_not_allowed");
    if (!shaped(input, ["command"]) || !text(input.command, MAX_COMMAND_CHARS, 1) || input.command.includes("\u0000")) return refuse("input_invalid");
    return { allow: true, call: { call_id, tool, command: input.command } };
  }
  if ((tool !== "read" && tool !== "search" && tool !== "write" && tool !== "edit") || !facts.tools.includes(tool)) return refuse("tool_not_allowed");

  if (tool === "search") {
    if (!shaped(input, ["pattern"], ["path"]) || !text(input.pattern, MAX_PATTERN_CHARS, 1) || input.pattern.includes("\u0000")) return refuse("input_invalid");
    const path = taskPath(input.path ?? ".", true);
    if (!path.ok) return refuse(path.reason);
    return { allow: true, call: { call_id, tool, pattern: input.pattern, path: path.path } };
  }
  const fields = tool === "read" ? [] : tool === "write" ? ["content"] : ["old", "new"];
  if (!shaped(input, ["path", ...fields]) || !fields.every((f) => text(input[f], MAX_CONTENT_CHARS))) return refuse("input_invalid");
  const path = taskPath(input.path);
  if (!path.ok) return refuse(path.reason);
  if (tool === "read") return { allow: true, call: { call_id, tool, path: path.path } };
  if (tool === "write") return { allow: true, call: { call_id, tool, path: path.path, content: input.content as string } };
  return { allow: true, call: { call_id, tool, path: path.path, old: input.old as string, new: input.new as string } };
}
