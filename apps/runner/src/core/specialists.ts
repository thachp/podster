/**
 * The specialists this Runner can run, and the owner's choice of which to advertise (issue 749, slice 2;
 * docs/spec/RUNNER-DEEP-AGENTS.md section 4, answers A2 and A5), and how Runner runs a task as one (slice 4, sections 4
 * and 6): the fixed skills and tool subsets, and the refusals `specialist_unavailable` and `specialist_revoked`.
 *
 * - **Only implemented specialists are listed,** each by its role catalog ID (`packages/contracts/roles.yaml`) with the
 *   catalog's own label and description. `packages/contracts` checks this table against the catalog, so nothing here is
 *   matched by label and nothing drifts.
 * - **Advertising nothing is the default.** A pairing, a missing or unreadable choice file, and an older pairing all
 *   advertise nothing. Silence is never a choice: only the owner's answer at a terminal, or `config specialists --set`,
 *   picks one.
 * - **The choice is the owner's, on this machine,** kept in `specialists.json` in Runner's home (`SPECIALISTS_FILE`), apart
 *   from the run policy and Runner's record, so `config specialists` can change it while `run` goes on. Nothing from
 *   Podster sets it.
 * - **Telling Podster is `set_specialists`,** the agent's own call, which only this file names. Podster stores the list as
 *   a statement. It grants nothing: it changes no preset and adds no capability, and a room's owner or admin decides any
 *   grant (slice 3). A pairing made before Runner held this capability can't call it, so Runner checks its stored grants
 *   first and says only a new pairing can advertise.
 */
import { GatewayError } from "./errors.js";
import type { RunFacts, Tool } from "./policy.js";
import { AuthorityEnded } from "./poller.js";

/** The specialists this Runner implements, as the role catalog names them. Checked against roles.yaml by packages/contracts. */
export const SPECIALISTS = [
  { catalog_id: "product_manager", label: "Product manager", description: "Plans the work, splits it into tasks and follows each through review." },
  { catalog_id: "full_stack_engineer", label: "Full-stack engineer", description: "Builds a change end to end, from the data to the pages people see." },
] as const;

export type SpecialistId = (typeof SPECIALISTS)[number]["catalog_id"];
/** The owner's choice, in Runner's home. */
export const SPECIALISTS_FILE = "specialists.json";
export const SPECIALISTS_CAPABILITY = "set_specialists";

const IDS: readonly string[] = SPECIALISTS.map((s) => s.catalog_id);
export const isSpecialistId = (v: unknown): v is SpecialistId => typeof v === "string" && IDS.includes(v);

/** What's on disk: the version and the chosen IDs. */
export type SpecialistsRecord = { version: 1; advertised: SpecialistId[] };

/** In the table's order, each once: the one stored form of a choice. */
const ordered = (ids: Iterable<SpecialistId>): SpecialistId[] => {
  const chosen = new Set(ids);
  return SPECIALISTS.map((s) => s.catalog_id).filter((id) => chosen.has(id));
};

/** The owner's choice as stored, read for its shape: null for anything that isn't Runner's own record. */
export function parseChoiceRecord(raw: unknown): SpecialistId[] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { version, advertised, ...rest } = raw as Record<string, unknown>;
  if (version !== 1 || Object.keys(rest).length > 0 || !Array.isArray(advertised) || !advertised.every(isSpecialistId)) return null;
  return ordered(advertised);
}

/** What the owner chose, for a reader that needs an answer: a missing or unreadable record is nothing advertised. */
export const readChoice = (raw: unknown): SpecialistId[] => parseChoiceRecord(raw) ?? [];

export const choiceRecord = (ids: Iterable<SpecialistId>): SpecialistsRecord => ({ version: 1, advertised: ordered(ids) });

/**
 * The owner's typed answer, against the numbered list `menu` shows: numbers or catalog IDs separated by commas or
 * spaces, `all`, or `none`. An empty answer is `fallback`, the current choice (nothing, at pairing). Null for anything
 * else, which is asked again, never guessed.
 */
export function parseChoice(answer: string, fallback: readonly SpecialistId[]): SpecialistId[] | null {
  const text = answer.trim().toLowerCase();
  if (text === "") return ordered(fallback);
  if (text === "none") return [];
  if (text === "all") return ordered(IDS as SpecialistId[]);
  const chosen: SpecialistId[] = [];
  for (const word of text.split(/[\s,]+/).filter(Boolean)) {
    const at = /^\d{1,2}$/.test(word) ? Number(word) - 1 : -1;
    const id = at >= 0 && at < SPECIALISTS.length ? SPECIALISTS[at].catalog_id : word;
    if (!isSpecialistId(id)) return null;
    chosen.push(id);
  }
  return ordered(chosen);
}

/** The list the owner reads: fixed words and the catalog's own, never anything from Podster. */
export function menu(current: readonly SpecialistId[]): string[] {
  return [
    "Specialists this Runner can run. Advertising one tells Podster this agent can run it, and grants nothing: a workroom's owner or admin decides whether it may there.",
    ...SPECIALISTS.map((s, i) => `  ${i + 1}. ${s.label} (${s.catalog_id})${current.includes(s.catalog_id) ? " [advertised]" : ""}: ${s.description}`),
  ];
}

/** The fixed line that names a choice. */
export const describeChoice = (ids: readonly SpecialistId[]) =>
  ids.length === 0 ? "Advertising no specialists." : `Advertising: ${ids.map((id) => SPECIALISTS.find((s) => s.catalog_id === id)?.label ?? id).join(", ")}.`;

export type SpecialistsPoller = {
  granted(): Promise<ReadonlySet<string>>;
  request(capability: typeof SPECIALISTS_CAPABILITY, args: Record<string, unknown>): Promise<unknown>;
};

/**
 * Tells Podster the owner's choice with the agent's own `set_specialists`. `told`: Podster stores exactly this list, in any order.
 * `not_held`: this pairing predates the capability, so only a new pairing can advertise. `refused`: Podster refused it,
 * with its code. `ended`: the agent's connection has ended in Podster; `run` retires the key when it meets that.
 * `unreachable`: Podster couldn't be reached or answered something else; running it again tells it again.
 */
export async function tellPodster(
  poller: SpecialistsPoller,
  advertised: readonly SpecialistId[],
): Promise<{ outcome: "told" | "not_held" | "ended" | "unreachable" } | { outcome: "refused"; code: string }> {
  if (!(await poller.granted()).has(SPECIALISTS_CAPABILITY)) return { outcome: "not_held" };
  let answer: unknown;
  try {
    answer = await poller.request(SPECIALISTS_CAPABILITY, { specialists: [...advertised] });
  } catch (error) {
    if (error instanceof AuthorityEnded) return { outcome: "ended" };
    if (error instanceof GatewayError && error.status >= 400 && error.status < 500) return { outcome: "refused", code: error.code };
    return { outcome: "unreachable" };
  }
  const stored = answer && typeof answer === "object" ? (answer as Record<string, unknown>).specialists : undefined;
  // The same set as was sent, in any order: Podster may store the list in its own order.
  const sent = new Set<string>(advertised);
  const same =
    Array.isArray(stored) && stored.length === sent.size && new Set(stored).size === sent.size && stored.every((id) => typeof id === "string" && sent.has(id));
  return { outcome: same ? "told" : "unreachable" };
}

/** What the owner reads after telling Podster, in fixed words. */
export function tellLine(result: Awaited<ReturnType<typeof tellPodster>>): string {
  switch (result.outcome) {
    case "told":
      return "Podster has this list now.";
    case "not_held":
      return "This pairing was made before Runner could advertise specialists, so Podster wasn't told. Only a new pairing, which makes a new agent, can advertise them.";
    case "refused":
      return `Podster refused the list (${result.code}). Your choice is kept on this machine.`;
    case "ended":
      return "Podster says this agent's connection has ended, so it wasn't told. Pair again from Podster to go on.";
    case "unreachable":
      return "Podster couldn't be told just now. Your choice is kept on this machine: run `config specialists` again to tell it.";
  }
}

// ---- Running a task as a specialist (slice 4) ----

/** The mode that lets Runner choose among the granted specialists. Never a catalog ID, never advertised or granted. */
export const AUTO = "auto";

/**
 * Each specialist's fixed configuration: the subset of Runner's tools it may call, and its skill, Runner's own fixed
 * words added to the run's frame. Never read from a repository, a file on disk or Podster. A specialist only narrows:
 * the run's tools are the room's tools (the owner's policy) intersected with these.
 */
export const SPECIALIST_PROFILES: Readonly<Record<SpecialistId, { tools: readonly Tool[]; skill: string }>> = Object.freeze({
  product_manager: {
    tools: ["read", "search"],
    skill: [
      "Specialist: Product manager. This run is limited to this specialist's work, which narrows what you may do and grants nothing.",
      "Read the task and the files in /work. Change no file and run no command: your tools are read and search only.",
      "Give the structured result with status completed. Its summary holds a plan for the work, the acceptance criteria and any open questions. List no files.",
    ].join("\n"),
  },
  full_stack_engineer: {
    tools: ["read", "search", "write", "edit", "shell"],
    skill: [
      "Specialist: Full-stack engineer. This run is limited to this specialist's work, which narrows what you may do and grants nothing.",
      "Make the change in /work end to end. Where this run has a shell, run the tests that cover it.",
      "In the result's summary, say what you changed, which tests you ran and which passed.",
    ].join("\n"),
  },
});

/** Why a task that runs as a specialist can't run here. Neither ever falls back to a plain run, another specialist or Auto. */
export type SpecialistRefusal = "specialist_unavailable" | "specialist_revoked";
export type SpecialistChoice = { kind: "plain" } | { kind: "run"; catalog_id: SpecialistId } | { kind: "refused"; reason: SpecialistRefusal };

/** What a fresh `get_task` says the task runs as, for its assignee only. */
export type TaskSpecialist = { specialist?: string | null; granted_specialists?: readonly string[] };

/**
 * What a task runs as on this Runner, from a fresh `get_task` (never a listing or an inbox payload, where an absent field
 * can't be told from a plain run) and the owner's choice on this machine, read afresh:
 * - no specialist: a plain run, exactly as before;
 * - one the room no longer grants, or `auto` with nothing granted: `specialist_revoked`, as Podster itself answers;
 * - one this Runner doesn't implement, or that the owner doesn't advertise on this machine now: `specialist_unavailable`;
 * - `auto`: `specialist_unavailable` for now. Auto runs a lead that delegates to the granted specialists (slice 6), which
 *   this Runner doesn't do yet, and it never becomes a plain run or one specialist picked here.
 */
export function chooseSpecialist(task: TaskSpecialist, advertised: readonly string[]): SpecialistChoice {
  const chosen = task.specialist;
  if (chosen === undefined || chosen === null) return { kind: "plain" };
  const granted = task.granted_specialists ?? [];
  // One Podster could never have written is no specialist Runner can run, and never a plain run.
  if (!/^[a-z][a-z0-9_]{1,47}$/.test(chosen)) return { kind: "refused", reason: "specialist_unavailable" };
  if (chosen === AUTO) return { kind: "refused", reason: granted.length === 0 ? "specialist_revoked" : "specialist_unavailable" };
  if (!granted.includes(chosen)) return { kind: "refused", reason: "specialist_revoked" };
  if (!isSpecialistId(chosen) || !advertised.includes(chosen)) return { kind: "refused", reason: "specialist_unavailable" };
  return { kind: "run", catalog_id: chosen };
}

/** The owner's advertised choice as a reader gets it: anything but a list is nothing advertised. */
export const advertisedOf = (v: unknown): SpecialistId[] => (Array.isArray(v) ? ordered(v.filter(isSpecialistId)) : []);

/**
 * A run's facts as the specialist narrows them: its tools are the room's intersected with the specialist's, the shell
 * only where both allow it, and the specialist named, so the run's frame carries its skill and the run's facts key (and
 * so every recheck) changes with it.
 */
export function specialistFacts(facts: RunFacts, id: SpecialistId): RunFacts {
  const allowed = SPECIALIST_PROFILES[id].tools;
  const tools = facts.tools.filter((t) => allowed.includes(t));
  return { ...facts, tools, shell: facts.shell && tools.includes("shell"), specialist: id };
}

/** Whether facts that name a specialist are within its profile: a known specialist, and no tool beyond its own. */
export function specialistFactsHold(facts: Pick<RunFacts, "tools" | "shell" | "specialist">): boolean {
  if (facts.specialist === undefined) return true;
  if (!isSpecialistId(facts.specialist)) return false;
  const allowed = SPECIALIST_PROFILES[facts.specialist].tools;
  return facts.tools.every((t) => allowed.includes(t)) && (!facts.shell || allowed.includes("shell"));
}

/** The specialist's fixed skill for the run's frame, or null for a plain run. */
export const specialistSkill = (id: string | undefined): string | null => (id !== undefined && isSpecialistId(id) ? SPECIALIST_PROFILES[id].skill : null);
