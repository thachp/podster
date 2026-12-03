// Issue 749, slice 2: Runner lists the specialists it implements by role catalog ID, the owner chooses which to advertise
// (nothing by default), the choice is kept in specialists.json, and Podster is told with the agent's own set_specialists.
// Advertising grants nothing, and Runner still runs no specialist.
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GatewayError } from "../src/core/errors.js";
import { AuthorityEnded } from "../src/core/poller.js";
import { choiceRecord, menu, parseChoice, parseChoiceRecord, readChoice, SPECIALISTS, SPECIALISTS_FILE, tellPodster, type SpecialistsPoller } from "../src/core/specialists.js";
import type { Terminal } from "../src/node/prompter.js";
import { readChoiceFile, runSpecialists } from "../src/node/specialists-command.js";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const newHome = async () => {
  const home = await mkdtemp(join(tmpdir(), "runner-specialists-"));
  homes.push(home);
  return home;
};

type Fake = SpecialistsPoller & { calls: { capability: string; args: Record<string, unknown> }[] };
function fakePoller(opts: { held?: boolean; fail?: unknown; answer?: (args: Record<string, unknown>) => unknown } = {}): Fake {
  const calls: Fake["calls"] = [];
  return {
    calls,
    granted: async () => new Set(opts.held === false ? ["get_identity"] : ["get_identity", "set_specialists"]),
    request: async (capability, args) => {
      calls.push({ capability, args });
      if (opts.fail) throw opts.fail;
      return opts.answer ? opts.answer(args) : { specialists: args.specialists, set_at: 1 };
    },
  };
}

function terminal(answers: string[], tty = true): Terminal & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    inputIsTTY: tty,
    outputIsTTY: tty,
    write: () => {},
    question: async (prompt) => {
      asked.push(prompt);
      return answers.shift() ?? "";
    },
  };
}

describe("the specialists Runner lists", () => {
  it("are the two it implements, by catalog ID with the catalog's own words", () => {
    expect(SPECIALISTS.map((s) => s.catalog_id)).toEqual(["product_manager", "full_stack_engineer"]);
    const shown = menu([]).join("\n");
    expect(shown).toContain("1. Product manager (product_manager)");
    expect(shown).toContain("2. Full-stack engineer (full_stack_engineer)");
    expect(shown).toContain("grants nothing");
    // Auto is a mode, never a specialist, and no other catalog role is offered until Runner implements it.
    expect(shown).not.toMatch(/auto|frontend_engineer|qa/i);
  });

  it("reads a typed choice by number or ID, all or none, keeps the current one on Enter, and refuses anything else", () => {
    expect(parseChoice("", [])).toEqual([]);
    expect(parseChoice("  ", ["full_stack_engineer"])).toEqual(["full_stack_engineer"]);
    expect(parseChoice("2, 1", [])).toEqual(["product_manager", "full_stack_engineer"]);
    expect(parseChoice("full_stack_engineer", [])).toEqual(["full_stack_engineer"]);
    expect(parseChoice("ALL", [])).toEqual(["product_manager", "full_stack_engineer"]);
    expect(parseChoice("none", ["product_manager"])).toEqual([]);
    expect(parseChoice("1 1", [])).toEqual(["product_manager"]);
    for (const bad of ["3", "0", "auto", "qa", "Product manager", "1,x", "-1"]) expect([bad, parseChoice(bad, [])]).toEqual([bad, null]);
  });

  it("reads only its own record, and anything else as nothing advertised", () => {
    expect(parseChoiceRecord(choiceRecord(["full_stack_engineer", "product_manager"]))).toEqual(["product_manager", "full_stack_engineer"]);
    for (const bad of [null, [], {}, { version: 2, advertised: [] }, { version: 1, advertised: ["qa"] }, { version: 1, advertised: [], granted: ["qa"] }]) {
      expect(parseChoiceRecord(bad)).toBeNull();
      expect(readChoice(bad)).toEqual([]);
    }
  });
});

describe("telling Podster", () => {
  it("sends the list with set_specialists and checks Podster stored exactly it", async () => {
    const poller = fakePoller();
    expect(await tellPodster(poller, ["product_manager"])).toEqual({ outcome: "told" });
    expect(poller.calls).toEqual([{ capability: "set_specialists", args: { specialists: ["product_manager"] } }]);
    expect(await tellPodster(fakePoller({ answer: () => ({ specialists: [] }) }), ["product_manager"])).toEqual({ outcome: "unreachable" });
  });

  it("reads Podster's answer as a set: another order is the same list, a missing or extra ID isn't", async () => {
    const both = ["product_manager", "full_stack_engineer"] as const;
    expect(await tellPodster(fakePoller({ answer: () => ({ specialists: ["full_stack_engineer", "product_manager"] }) }), both)).toEqual({ outcome: "told" });
    expect(await tellPodster(fakePoller({ answer: () => ({ specialists: ["full_stack_engineer"] }) }), both)).toEqual({ outcome: "unreachable" });
    expect(await tellPodster(fakePoller({ answer: () => ({ specialists: ["product_manager", "product_manager"] }) }), both)).toEqual({ outcome: "unreachable" });
    expect(await tellPodster(fakePoller({ answer: () => ({ specialists: ["full_stack_engineer", "qa"] }) }), both)).toEqual({ outcome: "unreachable" });
  });

  it("calls nothing for a pairing that doesn't hold the capability", async () => {
    const poller = fakePoller({ held: false });
    expect(await tellPodster(poller, ["product_manager"])).toEqual({ outcome: "not_held" });
    expect(poller.calls).toEqual([]);
  });

  it("tells a refusal, an ended connection and an unreachable gateway apart", async () => {
    expect(await tellPodster(fakePoller({ fail: new GatewayError(400, "catalog_id_unknown") }), ["product_manager"])).toEqual({ outcome: "refused", code: "catalog_id_unknown" });
    expect(await tellPodster(fakePoller({ fail: new AuthorityEnded() }), ["product_manager"])).toEqual({ outcome: "ended" });
    expect(await tellPodster(fakePoller({ fail: new GatewayError(0, "network") }), ["product_manager"])).toEqual({ outcome: "unreachable" });
    expect(await tellPodster(fakePoller({ fail: new GatewayError(503, "unavailable") }), ["product_manager"])).toEqual({ outcome: "unreachable" });
  });
});

describe("config specialists", () => {
  it("asks at a terminal, keeps the choice in its own file, mode 600, and tells Podster", async () => {
    const home = await newHome();
    const poller = fakePoller();
    const said: string[] = [];
    const code = await runSpecialists({ home, terminal: terminal(["1,2"]), poller: async () => poller, say: (l) => said.push(l) });
    expect(code).toBe(0);
    expect(JSON.parse(await readFile(join(home, SPECIALISTS_FILE), "utf8"))).toEqual({ version: 1, advertised: ["product_manager", "full_stack_engineer"] });
    expect((await stat(join(home, SPECIALISTS_FILE))).mode & 0o777).toBe(0o600);
    expect(poller.calls).toHaveLength(1);
    expect(said).toContain("Advertising: Product manager, Full-stack engineer.");
    expect(said).toContain("Podster has this list now.");
  });

  it("changes the choice later with --set, with no question and no new pairing, and none clears it", async () => {
    const home = await newHome();
    const poller = fakePoller();
    const ask = terminal([]);
    expect(await runSpecialists({ home, terminal: ask, set: "all", poller: async () => poller, say: () => {} })).toBe(0);
    expect(await runSpecialists({ home, terminal: ask, set: "product_manager", poller: async () => poller, say: () => {} })).toBe(0);
    expect(await readChoiceFile(home)).toEqual(["product_manager"]);
    expect(await runSpecialists({ home, terminal: ask, set: "none", poller: async () => poller, say: () => {} })).toBe(0);
    expect(await readChoiceFile(home)).toEqual([]);
    expect(ask.asked).toEqual([]);
    expect(poller.calls.map((c) => c.args.specialists)).toEqual([["product_manager", "full_stack_engineer"], ["product_manager"], []]);
  });

  it("refuses a --set it can't read, and changes nothing", async () => {
    const home = await newHome();
    const poller = fakePoller();
    for (const set of ["auto", "qa", ""]) expect(await runSpecialists({ home, terminal: terminal([]), set, poller: async () => poller, say: () => {} })).toBe(1);
    expect(poller.calls).toEqual([]);
    await expect(stat(join(home, SPECIALISTS_FILE))).rejects.toThrow();
  });

  it("asks again for an answer that isn't a choice, and after three changes nothing", async () => {
    const home = await newHome();
    const poller = fakePoller();
    const ask = terminal(["auto", "3", "qa"]);
    expect(await runSpecialists({ home, terminal: ask, poller: async () => poller, say: () => {} })).toBe(1);
    expect(ask.asked).toHaveLength(3);
    expect(poller.calls).toEqual([]);
  });

  it("outside a terminal only shows the choice, and at pairing advertises nothing", async () => {
    const home = await newHome();
    const poller = fakePoller();
    const said: string[] = [];
    expect(await runSpecialists({ home, terminal: terminal(["1"], false), poller: async () => poller, say: (l) => said.push(l) })).toBe(2);
    expect(said).toContain("Advertising no specialists.");
    expect(await runSpecialists({ home, terminal: terminal(["1"], false), poller: async () => poller, say: () => {}, atPairing: true })).toBe(2);
    expect(poller.calls).toEqual([]);
    await expect(stat(join(home, SPECIALISTS_FILE))).rejects.toThrow();
  });

  it("at pairing, Enter advertises nothing and calls nothing; a choice is told", async () => {
    const home = await newHome();
    const poller = fakePoller();
    expect(await runSpecialists({ home, terminal: terminal([""]), poller: async () => poller, say: () => {}, atPairing: true })).toBe(0);
    expect(poller.calls).toEqual([]);
    expect(await readChoiceFile(home)).toEqual([]);
    expect(await runSpecialists({ home, terminal: terminal(["2"]), poller: async () => poller, say: () => {}, atPairing: true })).toBe(0);
    expect(poller.calls.map((c) => c.args.specialists)).toEqual([["full_stack_engineer"]]);
  });

  it("keeps the choice on this machine when Podster isn't told, and says why", async () => {
    const home = await newHome();
    const said: string[] = [];
    expect(await runSpecialists({ home, terminal: terminal([]), set: "1", poller: async () => fakePoller({ held: false }), say: (l) => said.push(l) })).toBe(1);
    expect(await readChoiceFile(home)).toEqual(["product_manager"]);
    expect(said.join("\n")).toContain("Only a new pairing, which makes a new agent, can advertise them.");
  });

  it("on a Runner that isn't paired, fails before writing anything", async () => {
    const home = await newHome();
    const unpaired = async (): Promise<SpecialistsPoller> => {
      throw new Error("This Runner isn't paired yet. Run `pair` first.");
    };
    await expect(runSpecialists({ home, terminal: terminal([]), set: "1", poller: unpaired, say: () => {} })).rejects.toThrow(/isn't paired yet/);
    await expect(runSpecialists({ home, terminal: terminal(["2"]), poller: unpaired, say: () => {} })).rejects.toThrow(/isn't paired yet/);
    await expect(stat(join(home, SPECIALISTS_FILE))).rejects.toThrow();
  });

  it("never writes over a file it can't read as its own, or through a link", async () => {
    const home = await newHome();
    await writeFile(join(home, SPECIALISTS_FILE), '{"version":1,"advertised":["qa"]}');
    const poller = fakePoller();
    expect(await runSpecialists({ home, terminal: terminal([]), set: "1", poller: async () => poller, say: () => {} })).toBe(1);
    expect(await readFile(join(home, SPECIALISTS_FILE), "utf8")).toBe('{"version":1,"advertised":["qa"]}');
    const linked = await newHome();
    await writeFile(join(linked, "elsewhere.json"), JSON.stringify(choiceRecord([])));
    await symlink(join(linked, "elsewhere.json"), join(linked, SPECIALISTS_FILE));
    await expect(runSpecialists({ home: linked, terminal: terminal([]), set: "1", poller: async () => poller, say: () => {} })).rejects.toThrow(/isn't a plain file/);
    expect(poller.calls).toEqual([]);
  });
});
