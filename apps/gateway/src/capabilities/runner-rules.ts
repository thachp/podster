import { WS, type Capability } from "./base";

/**
 * Runner rules (issue 1046, RUNNER-POLICY.md decisions 5, 6 and 10; the architect's ruling 89): a Runner reads its room's
 * rules and confirms a revision for itself. The API builds both routes since the server slice. `capabilitiesFor` leaves
 * these names out of every listing, so MCP, A2A and every Agent Auth client that isn't a Runner pairing never sees or
 * calls them. They're listed and run only for a Runner pairing that holds them, and only while this Worker's
 * `RUNNER_ROOM_RULES` is exactly "true" ({@link runnerRulesSwitchedOn}; `pairing.ts`'s `agentAuthCapabilities`,
 * `referencesHeldBy` and `executableFor`). It's unset everywhere until Runner's own slice and the security review. On a
 * `confirm_runner_rules` call this Worker names the plugin agent and the capability (`runner_pairing`), and the API
 * takes the confirmation only if the agent's own pairing, read in Rust now, links that plugin agent. Listing authorizes
 * nothing either way: the room decides every call. People set rules through the web, never a tool.
 */
export const RUNNER_RULES_CAPABILITIES = new Set(["confirm_runner_rules", "get_runner_rules"]);

/** Whether this Worker lists the rules tools to Runner pairings at all: only when `RUNNER_ROOM_RULES` is exactly "true". */
export const runnerRulesSwitchedOn = (env: { RUNNER_ROOM_RULES?: string }) => env.RUNNER_ROOM_RULES === "true";

/**
 * A person's Runner rules route through the dashboard: the rules, their status list, one agent's status, and the person's
 * own agents that rooms' rules hold (`/v1/me/runner-rules/attention`, Today's cards). While the switch is off the gateway
 * answers these 404 `not_found` for people too, so the web says Runner rules aren't available here yet.
 */
export const isRunnerRulesPath = (path: string) => /^\/v1\/(?:workspaces\/[^/]+|me)\/runner-rules(?:\/|$|\?)/.test(path);

/** What both tools say: the rules only ever narrow what the machine's own policy allows, and Runner combines the two. */
const RUNNER_RULES_NOTE = " The room's rules only ever narrow what your machine's own policy allows; Runner applies the stricter of the two and never rewrites policy.json.";

export const RUNNER_RULES_TOOLS: Capability[] = [
  { name: "confirm_runner_rules", kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-rules/confirmations", fields: { ...WS, revision: { type: "integer", required: true, description: "The revision of the room's rules you stored, at least 1 and no higher than the room's current one." }, outcome: { type: "string", required: true, description: "applied, once the revision is stored and every active run in the room passed a check-in under it; or not_applied." }, code: { type: "string", description: "With not_applied only: runner_update_needed or rules_invalid." }, attended: { type: "boolean", description: "With applied only, all five of attended, shell, outputs_held, run_limit_minutes and allowed_sites or none: runs here ask first." }, shell: { type: "boolean", description: "Runs here may use the shell." }, outputs_held: { type: "boolean", description: "Runs' outputs here are held for review." }, run_limit_minutes: { type: "integer", description: "The run limit here, in whole minutes, rounded up: 1 to 1440." }, allowed_sites: { type: "integer", description: "How many sites runs here may reach, 0 to 50; never which." }, repository: { type: "confirmed_repository", nullable: true, description: "With applied only: the repository your machine's owner last confirmed at the terminal for this room, as { provider_repo_id } (GitHub's numeric ID, never a name or a link), or null for none. Leave it out to not report one." } }, description: "Report whether you applied a revision of this room's Runner rules, for yourself only. Each revision only moves forward; an applied report for the same revision replaces its summary and repository. The summary and repository reach only your controller, never the room. Once you have confirmed in a room, you can't accept tasks there while its current revision isn't applied (runner_rules_pending)." + RUNNER_RULES_NOTE },
  { name: "get_runner_rules", kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/runner-rules", fields: WS, description: "Read this room's Runner rules and their revision: require_attended, tools, network, outputs_review and max_run_minutes, each null or false when it narrows nothing. A revision of 0 means no rules." + RUNNER_RULES_NOTE },
];

/**
 * Site requests (issue 1046, RUNNER-POLICY.md section 12; the architect's ruling 101): after the egress proxy refused a task's
 * request to a host the machine doesn't list, Runner asks the agent's controller to add it on the machine. Runner calls this
 * itself; it's never a tool the model sees. Like the rules tools, `capabilitiesFor` leaves it out of every listing, so MCP,
 * A2A and every Agent Auth client that isn't a Runner pairing never sees or calls it. It's listed and run only for a Runner
 * pairing that holds it, and only while this Worker's `RUNNER_SITE_REQUESTS` is exactly "true"
 * ({@link siteRequestsSwitchedOn}), unset everywhere. On its call this Worker names the plugin agent and the capability
 * (`runner_pairing`), and the API takes the request only if the agent's own pairing, read in Rust now, links that plugin
 * agent. There is no Allow anywhere on the server: a site is added only at the machine. `close_runner_site_request`, listed
 * and run the same way, closes Runner's own request once the machine's owner answered at the terminal.
 */
export const RUNNER_SITE_CAPABILITIES = new Set(["request_runner_site", "close_runner_site_request"]);

/** Whether this Worker lists the site request tools to Runner pairings and answers people's site request routes. */
export const siteRequestsSwitchedOn = (env: { RUNNER_SITE_REQUESTS?: string }) => env.RUNNER_SITE_REQUESTS === "true";

/** A person's site request route through the dashboard: the decline. While the switch is off the gateway answers it 404. */
export const isSiteRequestPath = (path: string) => /^\/v1\/workspaces\/[^/]+\/runner-site-requests(?:\/|$|\?)/.test(path);

/** Today's attention read, which carries `site_requests` (RUNNER-POLICY.md 12.6). */
export const isRunnerRulesAttentionPath = (path: string) => /^\/v1\/me\/runner-rules\/attention(?:$|\?)/.test(path);

export const RUNNER_SITE_TOOLS: Capability[] = [
  { name: "request_runner_site", kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-site-requests", fields: { ...WS, task_id: { type: "string", required: true, description: "The task you hold now whose run the egress proxy refused." }, run_id: { type: "string", required: true, description: "The run's ID, a lower-case UUID Runner made." }, host: { type: "string", required: true, description: "The host the proxy refused as host_not_listed, exactly as isHost takes it: lower case, no trailing dot, no port. Refused, never fixed up." }, room_lists: { type: "string", required: true, description: "What the room's rules you stored say of this host: listed, not_listed, or no_limit when the room has no list." } }, description: "Ask your controller to add a site on your machine, after the egress proxy refused a task's request to it (host_not_listed). Runner's own call, never the model's. Only the machine's owner adds a site, at the terminal; the server has no Allow. A repeat for a host you already have open answers that request; a host declined in the last 30 days is site_request_declined." },
  { name: "close_runner_site_request", kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-site-requests/{request_id}/close", fields: { ...WS, request_id: { type: "string", required: true, description: "The site request you filed, srq_ and 32 hex digits." }, outcome: { type: "string", required: true, description: "What the machine's owner answered at the terminal: added (allowed in this room), added_once (allowed for this task), left_out, or withdrawn when the request no longer applies." } }, description: "Close a site request you filed, once the machine's owner answered at the terminal. Runner's own call, never the model's. Only your own request closes; a request already closed, declined or expired answers its state unchanged. The server has no Allow: added and added_once say what the owner already did on the machine." },
];
