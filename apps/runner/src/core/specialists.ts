/**
 * The specialists this Runner can run, and the owner's choice of which to advertise (issue 749, slice 2;
 * docs/spec/RUNNER-DEEP-AGENTS.md section 4, answers A2 and A5). Runner still runs no specialist: a later slice adds the
 * fixed skills and tool subsets. This slice only lists them, records the owner's choice and tells Podster.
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
