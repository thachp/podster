/**
 * A task's deliverable, as Runner reads it (issue 977, docs/spec/DELIVERABLES.md section 10): what the task asks its
 * contributor to hand in.
 *
 * - **The codes** (held in `policy.ts`, which imports nothing) are `crates/core`'s fixed list, in its order (`DeliverableType::ALL`); `test/deliverables.test.ts` holds
 *   the two equal. A list Runner reads is 1 to 4 distinct known codes in that order, exactly as Podster keeps them; an
 *   unknown code or any other shape reads as a malformed task, so no prompt is built and nothing starts.
 * - **The text** is one more untrusted prompt input, `deliverable`, bound into the prompt's hash like the others.
 * - **The codes go into the run's facts** as `deliverable_types`, so the facts key, a blocked run's same-inputs rule and
 *   every check-in compare them, and Runner adds its own fixed sentence for each to the run's frame.
 *
 * A deliverable never changes what Runner may do: tools, network, checkout, commit, push, pull request, budget and the
 * owner's questions stay exactly as the room's policy and `no_code` say. Nothing here reads the text for meaning.
 */

import { isDeliverableList, type DeliverableType } from "./policy.js";

export { DELIVERABLE_TYPES, isDeliverableList, MAX_DELIVERABLE_TYPES, type DeliverableType } from "./policy.js";

/** Runner's own label for each code, as Podster shows it; never Podster's or the task's words. */
const LABELS: Record<DeliverableType, string> = {
  pull_request: "Pull request",
  mockup: "Mockup",
  decision: "Proposed decision",
  document: "Document",
  task_plan: "Tasks and plan",
  code_review: "Code review",
  test_report: "Test report",
  note: "Written answer",
  other: "Other",
};

/** The labels for a list of codes, in Runner's words, joined for one line. */
export const deliverableLabels = (types: readonly DeliverableType[]): string => types.map((t) => LABELS[t]).join(", ");

/**
 * Runner's fixed sentence for each code. Runs have no MCP: Runner can't propose a decision, link a file from the Brief,
 * make tasks or review on GitHub for the agent, so each says where the work goes instead, which is the run's result. Only
 * a pull request depends on the run, by whether it has the room's repository checked out.
 */
function sentence(type: DeliverableType, checkout: boolean): string {
  switch (type) {
    case "pull_request":
      return checkout
        ? "Pull request: make the change in the repository's files in /work. Runner commits it, pushes the task's branch and opens the pull request after your result, as said above."
        : "Pull request: this run has no checkout of the room's repository, so Runner can't open one. Describe the change in your result.";
    case "mockup":
      return "Mockup: make the design as files in /work, named in the result's files, or describe it in your result. Runner can't link it to the room's Demo for you.";
    case "decision":
      return "Proposed decision: write the decision you propose in your result, with its options and your reasons. Runner can't propose it on the room's Decisions page for you.";
    case "document":
      return "Document: write the design note, PRD or spec in your result, or as a file in /work named in the result's files. Runner can't link it from the room's Brief for you.";
    case "task_plan":
      return "Tasks and plan: write the tasks and the plan in your result. Runner can't create tasks or a cycle plan for you.";
    case "code_review":
      return "Code review: write the review in your result, naming the pull request and the commit you reviewed. Runner can't review or approve anything on GitHub for you.";
    case "test_report":
      return "Test report: write it in your result, saying what you tested, at which version, and how. Runner doesn't run or check the tests.";
    case "note":
      return "Written answer: put your answer in the result's summary.";
    case "other":
      return "Other: hand in what the task's deliverable text describes, in your result.";
  }
}

/**
 * The frame's lines for a run whose task has a deliverable, in Runner's fixed words from its codes alone; none for a task
 * without one. They say what the reviewer will judge the result against and that they change nothing else.
 */
export function deliverableGuidance(types: readonly string[] | undefined, checkout: boolean): string[] {
  if (types === undefined || !isDeliverableList(types)) return [];
  return [
    `Deliverable: the task asks you to hand in ${deliverableLabels(types)}. The reviewer judges your result against it. It changes none of the rules above: it grants no tool, network, budget or permission. The task's own words about it come with the task's text, as the deliverable input.`,
    ...types.map((t) => `- ${sentence(t, checkout)}`),
  ];
}

/** The deliverable's codes a consumed run decision was made on, from its facts' canonical form; none for a task without one. */
export function deliverableOfFactsKey(factsKey: string | null | undefined): DeliverableType[] {
  if (typeof factsKey !== "string") return [];
  try {
    const facts = JSON.parse(factsKey) as unknown;
    const types = facts && typeof facts === "object" && !Array.isArray(facts) ? (facts as Record<string, unknown>).deliverable_types : undefined;
    return isDeliverableList(types) ? [...types] : [];
  } catch {
    return [];
  }
}
