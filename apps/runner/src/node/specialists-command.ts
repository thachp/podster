/**
 * `podster config specialists` and the specialists step at the end of `pair` (issue 749, slice 2): the owner chooses which
 * of Runner's specialists to advertise, Runner keeps the choice in `specialists.json` in its home, then tells Podster with
 * the agent's own `set_specialists` (`core/specialists.ts`).
 *
 * - At a terminal it shows each specialist with its catalog ID, label and description, and asks. `--set <ids>` (catalog
 *   IDs or numbers, `all` or `none`) changes it without a question. Outside a terminal and without `--set` it only shows
 *   the choice, and at pairing it advertises nothing.
 * - The file is written whole or not at all, mode 600 in Runner's own folder, never through a link, and a file Runner
 *   can't read as its own is never written over. It is apart from `policy.json`, which may not exist yet at pairing and is
 *   refused whole when malformed, and from Runner's record, which `run` saves whole: so `config` takes no lock and can
 *   change the choice while `run` goes on, with no new pairing.
 * - Nothing it shows comes from Podster, and nothing it logs names the choice.
 */
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import {
  choiceRecord,
  describeChoice,
  menu,
  parseChoice,
  parseChoiceRecord,
  SPECIALISTS_FILE,
  tellLine,
  tellPodster,
  type SpecialistId,
  type SpecialistsPoller,
} from "../core/specialists.js";
import { writeWhole } from "./file-state.js";
import type { Terminal } from "./prompter.js";

const ownUid = () => (typeof process.getuid === "function" ? process.getuid() : null);

/** How many times a typed answer that isn't a choice is asked again before nothing changes. */
const ASKS = 3;

export type SpecialistsDeps = {
  home: string;
  terminal: Terminal;
  /** `--set`'s value, if the owner gave one. */
  set?: string;
  /** Opens the agent's connection to tell Podster. Called only once there's something to tell, before the file is written. */
  poller: () => Promise<SpecialistsPoller>;
  say: (line: string) => void;
  /** The step at the end of `pair`: a fresh agent advertises nothing, so an empty choice needs no call. */
  atPairing?: boolean;
};

/** The most `specialists.json` may hold: Runner's own record is a few dozen bytes. */
export const MAX_CHOICE_BYTES = 4096;

/**
 * The choice on disk: `[]` when there's no file, null when there's one Runner can't read as its own. `run` reads it on
 * every evaluation, so it is opened never through a link and never waiting on a FIFO (`O_NOFOLLOW | O_NONBLOCK`), and
 * kept only when it is a regular file of at most `MAX_CHOICE_BYTES`, owned by this user (`uid`, by default the
 * process's) and linked nowhere else. Anything else is null, which `run` reads as nothing advertised, so a task offered
 * as a specialist is refused with `specialist_unavailable`, never run plainly.
 */
export async function readChoiceFile(home: string, uid: number | null = ownUid()): Promise<SpecialistId[] | null> {
  let handle;
  try {
    handle = await open(join(home, SPECIALISTS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return null;
  }
  let text: string;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_CHOICE_BYTES || info.nlink !== 1 || (uid !== null && info.uid !== uid)) return null;
    text = await handle.readFile("utf8");
    if (Buffer.byteLength(text) > MAX_CHOICE_BYTES) return null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
  try {
    return parseChoiceRecord(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

async function writeChoiceFile(home: string, chosen: readonly SpecialistId[]): Promise<void> {
  const stat = await lstat(join(home, SPECIALISTS_FILE)).catch(() => null);
  if (stat !== null && !stat.isFile()) throw new Error(`${SPECIALISTS_FILE} isn't a plain file, so Runner won't write it.`);
  await writeWhole(home, SPECIALISTS_FILE, `${JSON.stringify(choiceRecord(chosen), null, 2)}\n`);
}

/** 0 chosen (and told, where there was something to tell); 1 not changed or not told; 2 nothing asked. */
export async function runSpecialists(deps: SpecialistsDeps): Promise<number> {
  const { terminal, say } = deps;
  const current = await readChoiceFile(deps.home);
  if (current === null) {
    say(`Runner can't read ${SPECIALISTS_FILE} in its home as its own record, so it won't write over it. Move it aside, then run \`config specialists\` again. Nothing was changed.`);
    return 1;
  }
  let chosen: SpecialistId[] | null = null;
  if (deps.set !== undefined) {
    chosen = deps.set.trim() === "" ? null : parseChoice(deps.set, current);
    if (chosen === null) {
      say("--set takes catalog IDs or numbers from the list, separated by commas, or all, or none. Nothing was changed.");
      for (const line of menu(current)) say(line);
      return 1;
    }
  } else if (!terminal.inputIsTTY || !terminal.outputIsTTY) {
    if (deps.atPairing) {
      say("No specialists advertised. Choose them later with `config specialists`, with no new pairing.");
      return 2;
    }
    for (const line of menu(current)) say(line);
    say(describeChoice(current));
    say("Change it at a terminal, or with `config specialists --set <ids>`.");
    return 2;
  } else {
    for (const line of menu(current)) say(line);
    const keep = current.length === 0 ? "for none" : "to keep the current choice";
    for (let asked = 0; asked < ASKS && chosen === null; asked++) {
      chosen = parseChoice(await terminal.question(`Advertise which? Numbers or IDs separated by commas, all, none, or Enter ${keep}: `), current);
      if (chosen === null) say("That isn't a choice from the list.");
    }
    if (chosen === null) {
      say("Nothing was changed.");
      return 1;
    }
  }
  // A fresh agent already advertises nothing, so pairing has nothing to tell for an empty choice. Otherwise the agent's
  // connection is opened before the file is written, so a Runner that isn't paired fails with nothing written.
  const poller = deps.atPairing && chosen.length === 0 ? null : await deps.poller();
  await writeChoiceFile(deps.home, chosen);
  say(describeChoice(chosen));
  if (poller === null) return 0;
  const result = await tellPodster(poller, chosen);
  say(tellLine(result));
  return result.outcome === "told" ? 0 : 1;
}
