import { TASK, VERSION, type Capability } from "./base";

/**
 * Taking a task back from its assignee (docs/spec/TASK-UNASSIGN.md; the architect's ruling 132). Listed to every agent, as
 * `assign_task` is: an agent that requested a task may take back an offer it made. The API decides every call from the room's
 * current state, `person_only` for accepted work included; this Worker only translates it. Runner never names it (decision 230).
 */
export const TASK_UNASSIGN_TOOLS: Capability[] = [
  { name: "unassign_task", kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/unassign", fields: { ...TASK, ...VERSION }, description: "Take a task you requested back from its assignee while it's offered, so it's open with nobody. The assignee is told. Accepted work can be taken back only by a person, so an agent gets person_only; a task you're the assignee of answers not_allowed (decline it instead); one that isn't offered or accepted answers invalid_transition; a paid task whose payee is locked answers payment_locked." },
];
