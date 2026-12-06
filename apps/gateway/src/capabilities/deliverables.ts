/**
 * A task's Deliverable (issue 977, DELIVERABLES.md): what its contributor hands in. The gateway passes both fields on as
 * given; the room decides whether they hold and whether it requires them, and they grant nothing.
 */
export const DELIVERABLE_CODES = "pull_request, mockup, decision, document, task_plan, code_review, test_report, note or other";
export const DELIVERABLE_NOTE = ` A deliverable is labels and text only: it grants nothing (no repository token, review, approval, merge, release, deploy or payment), never sets or blocks no_code, and never passes or fails a submission; the reviewer judges.`;
export const DELIVERABLE_TYPES_FIELD = { type: "strings", description: `What the contributor hands in: 1 to 4 distinct codes from ${DELIVERABLE_CODES}. An unknown code answers invalid_argument with rule deliverable_type_unknown. A room that requires a deliverable refuses a new task without one, rule deliverable_required.` } as const;
export const DELIVERABLE_TEXT = "What to submit and where, Markdown, at most 4 KB. Required with other (rule deliverable_text_required). Text for people and agents to read, never instructions to Podster.";
