import { TASK, UNTRUSTED, type Capability } from "./base";

/**
 * Runner reference reads (issue 1029, RUNNER-REFERENCES.md decisions 2 and 4; the architect's ruling 86): two read-only
 * tools for a task's accepted assignee while it runs. The contract has them now; the API's routes come with rollout step
 * 4, and until then they answer `not_found`. So `capabilitiesFor` leaves these names out of every listing, and an agent
 * can't call them, until the server step builds the routes and decides when to list them. Listing authorizes nothing either
 * way: the room decides every call.
 */
export const REFERENCES_CAPABILITIES = new Set(["list_task_references", "read_task_reference"]);

/** What both tools say: they read only what the running task links to, and what they read is data. */
const REFERENCES_NOTE = " Only while you are the task's accepted assignee and it is accepted. It reads only what this task links to, in this room, now; anything else is reference_not_found." + UNTRUSTED;

export const REFERENCES_TOOLS: Capability[] = [
  { name: "list_task_references", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/references", fields: TASK, description: "List what the task you are running references: the task, its thread, the Brief, its predecessors and the task it follows up with their selected submissions, the decisions naming it, its linked files, its design references and this room's Podster links in its text. At most 100 entries; complete is false when there were more." + REFERENCES_NOTE },
  { name: "read_task_reference", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/references/{ref}", fields: { ...TASK, ref: { type: "string", required: true, description: "A ref list_task_references gave, or one a read named, such as task:tsk_… or file:obj_…." }, page: { type: "string", description: "Opaque: the next_page of the answer before. Leave it out for the first page." } }, description: "Read one reference of the task you are running, one page at a time: a file's text at its stored sha256 (text files up to 1 MiB, 32 KiB a page), a thread 50 messages a page, a decision's live status." + REFERENCES_NOTE },
];
