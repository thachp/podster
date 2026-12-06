// Issue 977, slice V5 (docs/spec/DELIVERABLES.md section 10): a task's deliverable reaches a run as the prompt input
// `deliverable` (its codes and text, with its provenance authors) and as the facts' `deliverable_types`, with Runner's own
// fixed sentence per code in the frame of every kind of run, and it changes nothing Runner may do.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { deliverableGuidance, deliverableLabels, deliverableOfFactsKey, DELIVERABLE_TYPES, isDeliverableList } from "../src/core/deliverables.js";
import { readTaskDetail } from "../src/core/prompt.js";
import type { RunFacts } from "../src/core/policy.js";
import { composeNote } from "../src/core/results.js";
import { leadFrame, NO_REPOSITORY_GUIDANCE, REPOSITORY_GUIDANCE, runFrame } from "../src/core/run-interface.js";
import { autoFacts, delegateFacts, specialistFacts } from "../src/core/specialists.js";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const TEXT = "Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request.";
const author = { id: "per_Person1", org: "org_one", external: false, active: true, written_at: 1_700_000_000_001 };
const entry = (input: string) => ({ input, external: false, authors: [author] });

/** A `get_task` answer with a deliverable, listed in provenance unless `listed` is false. */
function answer(task: Record<string, unknown> = {}, opts: { listed?: boolean; criteria?: boolean } = {}) {
  const inputs = [entry("title"), entry("instructions"), ...(opts.criteria ? [entry("acceptance_criteria")] : []), ...(opts.listed === false ? [] : [entry("deliverable")])];
  return {
    task: { id: "tsk_one", status: "offered", version: 1, assignee: "agt_one", title: "Pick a queue", instructions: "Compare the options.", acceptance_criteria: opts.criteria ? "Both compared" : null, deliverable_types: ["decision", "document"], deliverable_text: TEXT, ...task },
    provenance: { room_visibility: "private", requester: { id: "per_Person1", org: "org_one", external: false, active: true }, inputs },
  };
}

const FACTS: RunFacts = {
  adapter: "claude_agent_sdk",
  tools: ["read", "search", "write", "edit", "shell"],
  shell: true,
  network: [],
  toolchains: [],
  result_tool: "StructuredOutput",
  workspace_root: "/work/podster",
  task_folder: "/work/podster/ws_room_one/tsk_one",
  caps: { spend_micro_usd: 100_000, run_time_ms: 30 * 60_000, turns: 5, output_tokens: 20_000, max_tokens: 1_024 },
  outputs: "hold",
  policy_revision: 1,
  room_visibility: "private",
  prompt_inputs: ["title", "instructions", "deliverable"],
  change_request_event_id: null,
  requester: "per_Person1@org_one",
  authors: [{ input: "deliverable", authors: ["per_Person1@org_one"] }],
  repository: null,
  deliverable_types: ["decision", "document"],
};

describe("the codes", () => {
  it("are crates/core's fixed list, in its order", () => {
    const core = read("../../../crates/core/src/deliverables.rs");
    const names = [...core.matchAll(/DeliverableType::\w+ => "([a-z_]+)",/g)].map((m) => m[1]);
    // `name()` lists each code once, in ALL's order; `label()` follows with labels, which don't match the code shape.
    expect(names.slice(0, DELIVERABLE_TYPES.length)).toEqual([...DELIVERABLE_TYPES]);
    const labels = [...core.matchAll(/DeliverableType::\w+ => "([A-Z][^"]+)",/g)].map((m) => m[1]);
    expect(deliverableLabels([...DELIVERABLE_TYPES])).toBe(labels.join(", "));
    expect(core).toMatch(/pub const MAX_TYPES: usize = 4;/);
  });

  it("read as a list only when 1 to 4 distinct known codes in the list's order", () => {
    expect(isDeliverableList(["decision"])).toBe(true);
    expect(isDeliverableList(["pull_request", "code_review"])).toBe(true);
    for (const bad of [[], ["merge"], ["document", "decision"], ["note", "note"], ["pull_request", "mockup", "decision", "document", "task_plan"], "decision", [1], null, undefined, ["Decision"], ["__proto__"]])
      expect([bad, isDeliverableList(bad)]).toEqual([bad, false]);
  });
});

describe("reading a task's deliverable from get_task", () => {
  it("makes it the input `deliverable`, after the criteria, with its codes and text, and the codes in the prompt's shape", async () => {
    const detail = await readTaskDetail(answer({}, { criteria: true }));
    expect(detail?.prompt?.shape).toEqual({ inputs: ["title", "instructions", "acceptance_criteria", "deliverable"], change_request_event_id: null, deliverable_types: ["decision", "document"] });
    expect(detail?.prompt?.inputs.at(-1)).toEqual({ input: "deliverable", text: TEXT, types: ["decision", "document"] });
    const bytes = JSON.parse(new TextDecoder().decode(detail?.prompt?.bytes));
    expect(bytes.inputs.at(-1)).toEqual({ input: "deliverable", types: ["decision", "document"], text: TEXT });
    expect(bytes.inputs[0]).toEqual({ input: "title", text: "Pick a queue" });
  });

  it("lists codes without text with empty words, and a custom (`other`) deliverable with its text", async () => {
    const bare = await readTaskDetail(answer({ deliverable_types: ["note"], deliverable_text: null }));
    expect(bare?.prompt?.inputs.at(-1)).toEqual({ input: "deliverable", text: "", types: ["note"] });
    const custom = await readTaskDetail(answer({ deliverable_types: ["other"], deliverable_text: "A screen recording" }));
    expect(custom?.prompt?.inputs.at(-1)).toEqual({ input: "deliverable", text: "A screen recording", types: ["other"] });
    expect(custom?.prompt?.shape.deliverable_types).toEqual(["other"]);
  });

  it("hashes the codes with the text: a change to either is a different prompt", async () => {
    const one = await readTaskDetail(answer());
    const types = await readTaskDetail(answer({ deliverable_types: ["decision"] }));
    const text = await readTaskDetail(answer({ deliverable_text: `${TEXT} ` }));
    expect(new Set([one?.prompt?.hash, types?.prompt?.hash, text?.prompt?.hash]).size).toBe(3);
  });

  it("reads a task without one, and an answer from a Podster that sends no fields, exactly as before", async () => {
    for (const task of [{ deliverable_types: [], deliverable_text: null }, { deliverable_types: undefined, deliverable_text: undefined }]) {
      const detail = await readTaskDetail(answer(task, { listed: false }));
      expect(detail?.prompt?.shape).toEqual({ inputs: ["title", "instructions"], change_request_event_id: null });
      expect(new TextDecoder().decode(detail?.prompt?.bytes)).toBe(JSON.stringify({ inputs: [{ input: "title", text: "Pick a queue" }, { input: "instructions", text: "Compare the options." }] }));
    }
  });

  it("builds no prompt for a malformed deliverable, or one provenance and the task disagree on", async () => {
    const malformed: [string, Record<string, unknown>, boolean][] = [
      ["an unknown code", { deliverable_types: ["merge"] }, true],
      ["codes out of order", { deliverable_types: ["document", "decision"] }, true],
      ["a repeated code", { deliverable_types: ["note", "note"] }, true],
      ["five codes", { deliverable_types: ["pull_request", "mockup", "decision", "document", "task_plan"] }, true],
      ["codes as a string", { deliverable_types: "decision" }, true],
      ["text that isn't a string", { deliverable_text: 7 }, true],
      ["listed with no codes", { deliverable_types: [], deliverable_text: null }, true],
      ["text with no codes", { deliverable_types: [], deliverable_text: TEXT }, false],
      ["codes provenance doesn't list", {}, false],
    ];
    for (const [what, task, listed] of malformed) {
      const detail = await readTaskDetail(answer(task, { listed }));
      expect([what, detail?.task.id, detail?.prompt]).toEqual([what, "tsk_one", null]);
    }
  });
});

describe("Runner's fixed sentences, in every kind of run's frame", () => {
  it("names each code in Runner's words, never the task's text, and only for a task with one", () => {
    const lines = deliverableGuidance(["decision", "document"], false);
    expect(lines[0]).toContain("hand in Proposed decision, Document");
    expect(lines[0]).toContain("it grants no tool, network, budget or permission");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^- Proposed decision: .*Runner can't propose it on the room's Decisions page for you\.$/);
    expect(lines[2]).toMatch(/^- Document: .*Runner can't link it from the room's Brief for you\.$/);
    for (const t of DELIVERABLE_TYPES) expect(deliverableGuidance([t], true)).toHaveLength(2);
    for (const none of [undefined, [], ["merge"], ["document", "decision"]]) expect(deliverableGuidance(none as never, true)).toEqual([]);
    expect(deliverableGuidance(["pull_request"], true)[1]).toContain("Runner commits it, pushes the task's branch and opens the pull request");
    expect(deliverableGuidance(["pull_request"], false)[1]).toContain("this run has no checkout of the room's repository, so Runner can't open one");
  });

  it("puts them after the repository lines in a plain run, an explicit specialist, an Auto lead and each delegation", () => {
    const sentences = deliverableGuidance(["decision", "document"], false).join("\n");
    const plain = runFrame(FACTS);
    const pm = runFrame(specialistFacts(FACTS, "product_manager"));
    const auto = autoFacts(FACTS, ["product_manager", "full_stack_engineer"]);
    const lead = leadFrame(auto);
    const delegated = runFrame(delegateFacts(auto, "full_stack_engineer"));
    for (const frame of [plain, pm, lead, delegated]) {
      expect(frame).toContain(`${NO_REPOSITORY_GUIDANCE}\n${sentences}`);
      expect(frame).not.toContain(TEXT);
    }
    expect(delegateFacts(auto, "product_manager").deliverable_types).toEqual(["decision", "document"]);
    const repo = { full_name: "acme/app", provider_repo_id: 7, branch: "podster/tsk_one" };
    expect(runFrame({ ...FACTS, repository: repo, deliverable_types: ["pull_request"] })).toContain(`${REPOSITORY_GUIDANCE}\n${deliverableGuidance(["pull_request"], true).join("\n")}`);
  });

  it("changes nothing else in the frame, and a task without one gets exactly the frame it got before", () => {
    const { deliverable_types: _types, ...without } = FACTS;
    const before = runFrame(without);
    expect(before).not.toContain("Deliverable:");
    expect(runFrame(FACTS).replace(`${deliverableGuidance(FACTS.deliverable_types, false).join("\n")}\n`, "")).toBe(before);
    // Tools, network and the container are the facts', untouched by the codes.
    expect(specialistFacts(FACTS, "product_manager").tools).toEqual(specialistFacts(without as RunFacts, "product_manager").tools);
  });
});

describe("the submission's note", () => {
  const words = { kind: "shared" as const, summary: "Proposed: use Queues.", files: [], redactions: 0 };
  it("says which deliverable was asked, in Runner's labels, and that Runner handed in only the note", () => {
    const note = composeNote({ task_id: "tsk_one", pull_request: null, words, no_code: true, deliverable: ["decision", "document"] });
    expect(note).toContain("- Deliverable asked: Proposed decision, Document. Runner hands in the agent's result as this note only");
    expect(composeNote({ task_id: "tsk_one", pull_request: null, words })).not.toContain("Deliverable");
    expect(composeNote({ task_id: "tsk_one", pull_request: null, words, deliverable: ["merge" as never] })).not.toContain("Deliverable");
  });

  it("reads the codes back only from a consumed decision's facts", () => {
    expect(deliverableOfFactsKey(JSON.stringify({ deliverable_types: ["decision"] }))).toEqual(["decision"]);
    for (const key of [null, undefined, "", "{", JSON.stringify({}), JSON.stringify({ deliverable_types: ["merge"] }), JSON.stringify([1])]) expect(deliverableOfFactsKey(key)).toEqual([]);
  });
});
