/** A pairing session as the gateway answers it to its starter (M7 step 5): never the code, which only the start answers. */
export type PairingView = {
  agent_id: string;
  org_id: string;
  name: string;
  status: "pending" | "redeemed" | "activated" | "canceled" | "locked" | "expired";
  key_thumbprint: string | null;
  expires_at: number;
  /** Whether Runner has registered the one agent a confirmation will link. For the screen only: the API decides. */
  runner_ready?: boolean;
  plugin_agent_id?: string | null;
  /** For an activated session: whether its agent's directory rows are written, so it shows in the organization. */
  connected?: boolean;
  /** Why an activated session's agent can't be linked: its Runner agent is already linked to another agent. */
  link_problem?: "already_linked";
};

/** The gateway `pair` talks to when it's given no `--gateway`. */
const STAGING_GATEWAY = "https://gateway-staging.podster.dev";

/** The npm package and dist-tag Runner is published as: the marked test pre-release for staging (decision 26, narrowed 2026-11-19). */
const RUNNER_PACKAGE = "podster@test";

/** A pairing's agent ID as the gateway makes it. Only an ID of this shape goes into a link or a command. */
export const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The command that pairs Runner from npm (`podster@test`), as its `pair` takes it: the agent ID, plus the gateway's origin
 * only when it isn't staging's, which `pair` uses by default. The code is never in it: Runner asks for the code and reads it without echo. Null for anything that isn't
 * plainly an origin and an ID, so nothing a person pastes into a shell carries more than those two.
 */
export function runnerPairCommand(gateway: string, agentId: string): string | null {
  let origin: string;
  try {
    origin = new URL(gateway).origin;
  } catch {
    return null;
  }
  if (!/^https?:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(:\d+)?$/.test(origin) || !AGENT_ID.test(agentId)) return null;
  const gatewayFlag = origin === STAGING_GATEWAY ? "" : ` --gateway ${origin}`;
  return `npx --ignore-scripts ${RUNNER_PACKAGE} pair${gatewayFlag} --agent ${agentId}`;
}

/**
 * How Runner starts once paired, with the model key in a file only the owner can read. The path is only a suggestion,
 * with no shell metacharacters: the key stays on their machine and is never typed into Podster.
 */
export const KEY_FILE = "~/podster-model.key";
export function runnerRunCommand(): string {
  return `npx --ignore-scripts ${RUNNER_PACKAGE} run --provider-key-file ${KEY_FILE}`;
}

/**
 * The agents Add an agent lists (issue 785), in its order. `adapter` says whether Runner has an adapter for it that's
 * been run for real: only such a provider can be offered, and only where the deployment names it. Codex and Grok Build
 * have no Runner adapter, so they're listed as not available yet, and no setting can offer them: that takes a verified
 * adapter in Runner, not a switch here.
 */
export const RUNNER_PROVIDERS = {
  claude: { label: "Claude", adapter: true, keyName: "Anthropic API key" },
  codex: { label: "Codex", adapter: false, keyName: null },
  grok: { label: "Grok Build", adapter: false, keyName: null },
} as const;
export type RunnerProvider = keyof typeof RUNNER_PROVIDERS;

/**
 * The providers this deployment offers, from its `RUNNER_PROVIDERS` setting: a comma-separated list of names. Only a
 * provider with a Runner adapter counts, which today is `claude`; any other name is dropped. Unset means Claude alone,
 * Runner's default adapter. It only chooses what the screen offers: pairing takes no provider, and the key stays on the
 * owner's machine.
 */
export function runnerProviders(setting: string | undefined): RunnerProvider[] {
  if (setting === undefined) return ["claude"];
  const named = setting.split(",").map((name) => name.trim());
  return (Object.keys(RUNNER_PROVIDERS) as RunnerProvider[]).filter((id) => RUNNER_PROVIDERS[id].adapter && named.includes(id));
}

/** Fixed words for a refused confirmation or cancel. Nothing from the answer is shown. */
export function pairingFailure(status: number, code: string) {
  if (status === 429) return "Too many tries. Wait a minute, then try again.";
  if (code === "limit_exceeded") return "You've started 5 pairings in the last hour. Wait a while, then try again.";
  if (status >= 500) return "Something went wrong, and this may not have finished. Please try again.";
  if (code === "already_linked") return "Runner's agent is already connected to another agent in Podster, so it can't be connected here. Nothing else changed.";
  if (code === "invalid_transition") return "This pairing can't be confirmed now. Runner may not have finished setting up, or the pairing has ended.";
  if (code === "not_found") return "This pairing isn't yours, or it no longer exists.";
  return "That wasn't allowed. The key may not match, or you may no longer administer this organization.";
}
