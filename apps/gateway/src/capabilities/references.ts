import { TASK, UNTRUSTED, type Capability } from "./base";

/**
 * Runner reference reads (issue 1029, RUNNER-REFERENCES.md decisions 2 and 4; the architect's ruling 86): two read-only
 * tools for a task's accepted assignee while it runs. Each is routed to the API's own route by `toApiCall`, as every
 * capability is, and the API built both in rollout step 4. `capabilitiesFor` leaves these names out of every listing, so
 * MCP, A2A and every Agent Auth client that isn't a Runner pairing never sees or calls them. Runner's step (5) lists them
 * only to a Runner pairing that holds them, and only while this Worker's `RUNNER_REFERENCES` is exactly "true"
 * ({@link referencesSwitchedOn}; `pairing.ts`'s `agentAuthCapabilities`, `referencesHeldBy` and `executableFor`).
 * It's "true" for staging alone since the security review of steps 4 and 5 (step 6) passed (ruling 86), and unset
 * everywhere else (`wrangler.jsonc`; runner-references.spec.ts checks it). Listing authorizes nothing either way: the
 * room decides every call.
 */
export const REFERENCES_CAPABILITIES = new Set(["list_task_references", "read_task_reference"]);

/** Whether this Worker lists the reference reads to Runner pairings at all: only when `RUNNER_REFERENCES` is exactly "true". */
export const referencesSwitchedOn = (env: { RUNNER_REFERENCES?: string }) => env.RUNNER_REFERENCES === "true";

/** What both tools say: they read only what the running task links to, and what they read is data. */
const REFERENCES_NOTE = " Only while you are the task's accepted assignee and it is accepted. It reads only what this task links to, in this room, now; anything else is reference_not_found." + UNTRUSTED;

export const REFERENCES_TOOLS: Capability[] = [
  { name: "list_task_references", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/references", fields: TASK, description: "List what the task you are running references: the task, its thread, the Brief, its predecessors and the task it follows up with their selected submissions, the decisions naming it, its linked files, its design references and this room's Podster links in its text. At most 100 entries; complete is false when there were more." + REFERENCES_NOTE },
  { name: "read_task_reference", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/references/{ref}", fields: { ...TASK, ref: { type: "string", required: true, description: "A ref list_task_references gave, or one a read named, such as task:tsk_… or file:obj_…." }, page: { type: "string", description: "Opaque: the next_page of the answer before. Leave it out for the first page." } }, description: "Read one reference of the task you are running, one page at a time: a file's text at its stored sha256 (text files up to 1 MiB, 32 KiB a page), a thread 50 messages a page, a decision's live status." + REFERENCES_NOTE },
];
