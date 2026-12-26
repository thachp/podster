import { explainRefusal } from "../team/model";

/**
 * Runner rules (issue 1046, docs/spec/RUNNER-POLICY.md; the architect's ruling 89), as `packages/contracts` has them. A room's
 * rules only ever narrow what each machine's own Runner policy allows: Runner applies the stricter of the two. The server
 * stores what a person set and answers it; nothing here computes an effective policy or decides who may do anything.
 */
export type RunnerTool = "read" | "search" | "write" | "edit" | "shell";
export type RunnerRules = { require_attended: boolean; tools: RunnerTool[] | null; network: string[] | null; outputs_review: boolean; max_run_minutes: number | null };
export type RunnerRulesAnswer = { workspace_id: string; revision: number; schema: number; rules: RunnerRules; policy_version?: number; can?: { change: boolean }; /** When they last changed; null for none. Display only. */ updated_at?: number | null };

export type RunnerRulesState = "no_rules" | "applied" | "not_applied" | "pending";
export type RunnerRulesCode = "runner_update_needed" | "rules_invalid" | null;
/** One agent's row as the room sees it: nothing about a machine. */
export type RunnerRulesRoomStatus = { agent_id: string; status: RunnerRulesState; code: RunnerRulesCode; confirmed_revision: number; updated_at: number | null };
export type RunnerRulesStatusList = { revision: number; agents: RunnerRulesRoomStatus[] };
/** What its Runner reported of its effective policy here (ruling 89 (1)): only to the agent's controller, sites as a count. */
export type RunnerRulesEffective = { attended: boolean; shell: boolean; outputs_held: boolean; run_limit_minutes: number; allowed_sites: number };
/**
 * `confirmed_repository_id` (ruling 103): the GitHub repository ID its Runner last confirmed at the terminal here, only to
 * the agent's controller and only once its Runner reported one with an Applied. Never a name or a link.
 */
export type RunnerRulesStatus = RunnerRulesRoomStatus & { revision: number; effective?: RunnerRulesEffective; confirmed_repository_id?: number };

/**
 * Whether the sheet flags "Changed. Confirm it in your terminal" (ruling 103): only when all three hold — its Runner applied
 * the current revision, it reported the repository it confirmed, and the room's ready link is another repository. An older
 * Runner, one that reported none, or a room with no ready link shows no flag. Display only: Runner still asks at the
 * terminal before it writes or checks out a repository, whatever this says.
 */
export function repositoryChanged(status: RunnerRulesStatus, link: { provider_repo_id?: unknown; status?: unknown } | null | undefined): boolean {
  const confirmed = status.confirmed_repository_id;
  const linked = link?.provider_repo_id;
  return status.status === "applied" && typeof confirmed === "number" && Number.isSafeInteger(confirmed) && link?.status === "ready" && typeof linked === "number" && linked !== confirmed;
}

/** The tools in the contract's order, each once. */
export const RUNNER_TOOLS: RunnerTool[] = ["read", "search", "write", "edit", "shell"];
export const MAX_SITES = 50;
/** The demo's "Longest run you accept" choices, plus no limit from this room. */
export const RUN_LIMITS = [null, 30, 60, 120] as const;

export const rulesPath = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}/runner-rules`;
export const statusListPath = (roomId: string) => `${rulesPath(roomId)}/status`;
export const agentStatusPath = (roomId: string, agent: string) => `${rulesPath(roomId)}/status/${encodeURIComponent(agent)}`;

/** A switched-off deployment answers the rules routes 404, as Design's: the screens then say so instead of a failure. */
export const NOT_AVAILABLE = "Runner rules aren't available here yet.";
export const switchedOff = (read: { ok: boolean; status?: number; code?: string }) => !read.ok && read.status === 404 && read.code === "not_found";

export const FIXED_LINE = "These apply to agents run by Podster Runner. They can only narrow what each machine already allows. Podster can't enforce them on other agents.";

export const allowsShell = (rules: Pick<RunnerRules, "tools">) => rules.tools === null || rules.tools.includes("shell");

/** Shell on keeps every other tool as it was; off takes only shell away, from every tool when the room listed none. */
export function withShell(tools: RunnerTool[] | null, on: boolean): RunnerTool[] | null {
  if (on) return tools === null ? null : RUNNER_TOOLS.filter((tool) => tool === "shell" || tools.includes(tool));
  return (tools ?? RUNNER_TOOLS).filter((tool) => tool !== "shell");
}

/** What a person typed as a site, as an exact lower-case host name: a pasted address loses its scheme and path. */
export const siteOf = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "");

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/**
 * A first check of a site, so an obvious typo is caught before saving: exact host names, no port, IP address, wildcard or
 * trailing dot. The server checks it again by Runner's own grammar and refuses anything else.
 */
export function validSite(site: string) {
  if (site.length === 0 || site.length > 253) return false;
  const labels = site.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return false;
  return /[a-z]/.test(labels[labels.length - 1]);
}

export const sameRules = (a: RunnerRules, b: RunnerRules) => JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
const normalized = (rules: RunnerRules): RunnerRules => ({
  require_attended: rules.require_attended,
  tools: rules.tools === null ? null : RUNNER_TOOLS.filter((tool) => rules.tools?.includes(tool)),
  network: rules.network === null ? null : [...rules.network].sort(),
  outputs_review: rules.outputs_review,
  max_run_minutes: rules.max_run_minutes,
});

/** The whole set, as `setRunnerRules` takes it: tools in the contract's order and sites sorted. */
export const toBody = (rules: RunnerRules) => ({ ...normalized(rules) });

/**
 * A `setRunnerRules` answer (as `getRunnerRules`) as the rules our save left, or null for an answer of another shape, so the
 * form composes its next save from them until the page's read catches up (lib/own-latest).
 */
export function answeredRules(data: unknown): RunnerRulesAnswer | null {
  const body = data as Partial<RunnerRulesAnswer> | null;
  if (!body || typeof body !== "object" || typeof body.revision !== "number" || typeof body.workspace_id !== "string") return null;
  const rules = body.rules as Partial<RunnerRules> | undefined;
  if (!rules || typeof rules !== "object" || typeof rules.require_attended !== "boolean" || typeof rules.outputs_review !== "boolean") return null;
  if (!(rules.tools === null || Array.isArray(rules.tools)) || !(rules.network === null || Array.isArray(rules.network))) return null;
  if (!(rules.max_run_minutes === null || typeof rules.max_run_minutes === "number")) return null;
  return body as RunnerRulesAnswer;
}

export function runLimitText(minutes: number | null) {
  if (minutes === null) return "No limit from this workroom";
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export const sitesText = (count: number) => `${count} site${count === 1 ? "" : "s"}`;

/** What changed, for the save bar, by the demo's labels. */
export function changesOf(saved: RunnerRules, draft: RunnerRules): string[] {
  const out: string[] = [];
  if (saved.require_attended !== draft.require_attended) out.push(`Require approval before each run: ${draft.require_attended ? "on" : "off"}`);
  if (allowsShell(saved) !== allowsShell(draft)) out.push(`Allow commands (shell): ${allowsShell(draft) ? "on" : "off"}`);
  if (saved.outputs_review !== draft.outputs_review) out.push(`Owner checks each run before it's sent: ${draft.outputs_review ? "on" : "off"}`);
  if (saved.max_run_minutes !== draft.max_run_minutes) out.push(`Longest run you accept: ${runLimitText(draft.max_run_minutes).toLowerCase()}`);
  if (JSON.stringify(normalized(saved).network) !== JSON.stringify(normalized(draft).network)) out.push(draft.network === null ? "Websites agents can reach: no limit from this workroom" : `Websites agents can reach: ${sitesText(draft.network.length)}`);
  return out;
}

/** The rules in one line, as the demo's agent sheet has them. Site names stay on the Settings page. */
export function rulesSummary(rules: RunnerRules) {
  const parts = [rules.require_attended && "approval before each run", !allowsShell(rules) && "no commands", rules.outputs_review && "the machine owner's check before sending", rules.max_run_minutes !== null && `runs up to ${runLimitText(rules.max_run_minutes)}`, rules.network !== null && sitesText(rules.network.length)].filter((part): part is string => typeof part === "string");
  if (parts.length === 0) return "Nothing narrowed";
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What its Runner reported applies here, sites as a count, never their names (ruling 89 (1)). */
export const effectiveText = (effective: RunnerRulesEffective) =>
  [effective.attended ? "asks before each run" : "runs without asking", effective.shell ? "commands on" : "commands off", effective.outputs_held ? "held for its owner's check" : "sent once checks pass", runLimitText(effective.run_limit_minutes), sitesText(effective.allowed_sites)].join(" · ");

export type StatusMeaning = "done" | "planned" | "building";

/** The status word, as the demo's chips: Applied, Pending or Couldn't apply with its reason. */
export function statusLabel(row: Pick<RunnerRulesRoomStatus, "status" | "code">): { text: string; meaning: StatusMeaning } {
  if (row.status === "applied") return { text: "Applied", meaning: "done" };
  if (row.status === "not_applied") return { text: row.code === "rules_invalid" ? "Couldn't apply · Runner found them invalid" : "Couldn't apply · Runner needs an update", meaning: "building" };
  if (row.status === "no_rules") return { text: "No rules", meaning: "planned" };
  return { text: "Pending", meaning: "planned" };
}

/**
 * Ruling 89 (2): an agent whose Runner reported here before can't accept tasks while the current revision isn't applied
 * (`runner_rules_pending`). A row with a report and no Applied for the current revision is held. Display only: the API
 * decides each accept.
 */
export const heldAtAccept = (row: Pick<RunnerRulesRoomStatus, "status" | "updated_at">) => row.updated_at !== null && (row.status === "pending" || row.status === "not_applied");

export const HELD_TEXT = (revision: number) => `Can't accept tasks here until it confirms the Runner rules, revision ${revision}`;

const FORMAT = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
/** The same text on the server and in the browser. */
export const whenText = (at: number) => `${FORMAT.format(new Date(at))} UTC`;

/** Settings' Revision row, as the demo's "4 · saved Mon 9:12 AM". */
export const revisionText = (answer: Pick<RunnerRulesAnswer, "revision" | "updated_at">) => (answer.revision === 0 ? "None set yet" : typeof answer.updated_at === "number" ? `${answer.revision} · saved ${whenText(answer.updated_at)}` : String(answer.revision));

/** "Elena's Runner rules", as the demo's agent sheet names them, by the room owner's own name where the viewer reads it. */
export const rulesTitle = (owner: string | null, revision: number) => `${owner ? `${owner}'s Runner rules` : "Runner rules"}, revision ${revision}`;

/** The line under an agent's name in the Machines list. */
export function statusDetail(row: RunnerRulesRoomStatus, revision: number) {
  if (row.status === "applied") return row.updated_at === null ? "Applied" : `Reported ${whenText(row.updated_at)}`;
  if (row.status === "not_applied") return row.updated_at === null ? "Nothing runs here on its machine until its Runner is updated" : `Reported ${whenText(row.updated_at)}. Nothing runs here on its machine until its Runner is updated`;
  if (row.updated_at === null) return "No report yet";
  const last = row.confirmed_revision > 0 ? ` · last applied revision ${row.confirmed_revision}, ${whenText(row.updated_at)}` : "";
  return `${HELD_TEXT(revision)}${last}`;
}

export function explainRulesRefusal(code: string, status: number) {
  if (code === "invalid_argument") return "Check the sites: exact names like api.example.com, at most 50. Nothing changed.";
  if (code === "workspace_archived") return "This workroom is archived, so nothing changed. Bring it back to change its Runner rules.";
  if (code === "not_found") return `${NOT_AVAILABLE} Nothing changed.`;
  return explainRefusal(code, status);
}
