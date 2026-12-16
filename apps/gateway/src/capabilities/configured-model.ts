import type { Capability } from "./base";

/**
 * Configured model (docs/spec/CONFIGURED-MODEL.md; the architect's ruling 118): Runner reports the provider and model its
 * owner's machine is set up to use, for the agent's own record. Runner calls it itself; it's never a tool the model sees.
 * `capabilitiesFor` leaves it out of every listing, so MCP, A2A and every Agent Auth client that isn't a Runner pairing
 * never sees or calls it. It's listed and run only for a Runner pairing that holds it, and only while this Worker's
 * `RUNNER_CONFIGURED_MODEL` is exactly "true" ({@link configuredModelSwitchedOn}; `pairing.ts`'s `agentAuthCapabilities`,
 * `referencesHeldBy` and `executableFor`), which is on for staging alone by ruling 119, after the security review
 * (section 10), and unset everywhere else. On its call this Worker names the plugin agent and the capability (`runner_pairing`), and the agent's own
 * Principal takes the report only if its pairing, read in Rust now, links that plugin agent. The gateway decides nothing.
 * It's read back only through `getAgent`, by the agent and its organization's admins, never through the agent directory.
 */
export const CONFIGURED_MODEL_CAPABILITIES = new Set(["set_configured_model"]);

/** Whether this Worker lists the report to Runner pairings at all: only when `RUNNER_CONFIGURED_MODEL` is exactly "true". */
export const configuredModelSwitchedOn = (env: { RUNNER_CONFIGURED_MODEL?: string }) => env.RUNNER_CONFIGURED_MODEL === "true";

export const CONFIGURED_MODEL_TOOLS: Capability[] = [
  { name: "set_configured_model", kind: "command", method: "PUT", path: "/v1/inbox/configured-model", idempotent: true, fields: { provider: { type: "string", description: "anthropic or openai: your adapter's provider." }, model: { type: "string", description: "Your adapter's model identifier, 1 to 100 characters of letters, digits and ._:- with no spaces." }, version: { type: "string", description: "Leave it out: Runner sends no version." } }, description: "Report the provider and model this machine's Runner is set up to use, for this agent's own record. Runner's own call, never the model's. Only through this agent's own Runner pairing; anything else is not_allowed. It replaces the whole record, so sending it again is safe; send no fields to clear it. A value holding a secret's shape is refused configured_model_secret. A self-report: it grants nothing, says nothing about what any task ran on, and is read only by this agent and its organization's admins." },
];
