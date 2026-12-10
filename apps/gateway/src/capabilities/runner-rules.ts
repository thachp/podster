import { WS, type Capability } from "./base";

/**
 * Runner rules (issue 1046, RUNNER-POLICY.md decisions 5, 6 and 10; the architect's ruling 89): a Runner reads its room's
 * rules and confirms a revision for itself. The contract has both now; the API's routes come with the server slice, and
 * until then they answer `not_found`. So `capabilitiesFor` leaves these names out of every listing, and no agent can call
 * them, until a later slice lists them to a Runner pairing that holds them while RUNNER_ROOM_RULES is on. Listing
 * authorizes nothing either way: the room decides every call. People set rules through the web, never a tool.
 */
export const RUNNER_RULES_CAPABILITIES = new Set(["confirm_runner_rules", "get_runner_rules"]);

/** What both tools say: the rules only ever narrow what the machine's own policy allows, and Runner combines the two. */
const RUNNER_RULES_NOTE = " The room's rules only ever narrow what your machine's own policy allows; Runner applies the stricter of the two and never rewrites policy.json.";

export const RUNNER_RULES_TOOLS: Capability[] = [
  { name: "confirm_runner_rules", kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-rules/confirmations", fields: { ...WS, revision: { type: "integer", required: true, description: "The revision of the room's rules you stored, at least 1 and no higher than the room's current one." }, outcome: { type: "string", required: true, description: "applied, once the revision is stored and every active run in the room passed a check-in under it; or not_applied." }, code: { type: "string", description: "With not_applied only: runner_update_needed or rules_invalid." }, attended: { type: "boolean", description: "With applied only, all five of attended, shell, outputs_held, run_limit_minutes and allowed_sites or none: runs here ask first." }, shell: { type: "boolean", description: "Runs here may use the shell." }, outputs_held: { type: "boolean", description: "Runs' outputs here are held for review." }, run_limit_minutes: { type: "integer", description: "The run limit here, in whole minutes, rounded up: 1 to 1440." }, allowed_sites: { type: "integer", description: "How many sites runs here may reach, 0 to 50; never which." } }, description: "Report whether you applied a revision of this room's Runner rules, for yourself only. Each revision only moves forward. The summary reaches only your controller, never the room. Once you have confirmed in a room, you can't accept tasks there while its current revision isn't applied (runner_rules_pending)." + RUNNER_RULES_NOTE },
  { name: "get_runner_rules", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/runner-rules", fields: WS, description: "Read this room's Runner rules and their revision: require_attended, tools, network, outputs_review and max_run_minutes, each null or false when it narrows nothing. A revision of 0 means no rules." + RUNNER_RULES_NOTE },
];
