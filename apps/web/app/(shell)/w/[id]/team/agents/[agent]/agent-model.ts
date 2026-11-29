import type { StatusMeaning } from "@/components/design-system/status";
import { plainLine } from "@/components/agent-content/text";
import type { TaskSummary } from "../../../tasks/task-model";
import { stageOf } from "../../../tasks/task-views";

/**
 * A task's place, as words for someone looking at an agent's work: the Board's stages (decision 263), except that review is
 * "In review" here, since this page doesn't know the viewer is its reviewer. Nothing on this page is orange.
 */
export function workStage(status: string): { label: string; meaning: StatusMeaning } {
  if (status === "offered") return { label: "Offered", meaning: "building" };
  if (status === "submitted") return { label: "In review", meaning: "neutral" };
  const stage = stageOf(status);
  return stage ? { label: stage.label, meaning: stage.meaning } : { label: "Unknown state", meaning: "neutral" };
}

/** A conversation about this work is still worth starting: the task isn't finished or canceled. */
export const isLive = (status: string) => status === "offered" || status === "accepted" || status === "submitted";

/** The tasks of one page that this agent is assigned, in the read's order, newest first. */
export const workOf = (tasks: TaskSummary[], agent: string) => tasks.filter((task) => task.assignee === agent);

/**
 * What "Discuss" puts in the message box: a mention of the agent, which the person reads and can change before posting. The
 * name is agent content, so only its plain line goes in, and an agent with no usable name is mentioned by its ID.
 */
export function mentionOf(name: string | undefined, id: string) {
  const line = name ? plainLine(name) : "";
  return `@${line || id} `;
}
