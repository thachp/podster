/**
 * The capabilities Runner names when it registers its one agent (decision 230): what it uses, and nothing that merges,
 * releases, makes, assigns or cancels work. They must lie within the gateway's `RUNNER_CAPABILITIES`, the paired host's
 * defaults, or the plugin leaves the agent waiting for an approval the pairing never gives; a test reads the gateway's
 * list and holds this one inside it.
 *
 * `get_repo_access` is back (M7 step 10), under the repository path's own rules (`repository.ts`): only for a repository
 * the owner scoped locally, only where GitHub shows the default branch under ADR 0009's rules, one task branch and never
 * the default one, a fixed set of GitHub calls with no merge, and the token kept in Runner's broker on the host. Only
 * `src/node/repo-path.ts` calls it; a test holds that.
 *
 * `set_a2a_endpoint` and `verify_a2a_endpoint` (M7 step 14) are called only when the owner starts `run` with the inbound
 * nudge switched on, and only with `delivery: "nudge"`: they register the owner's HTTPS address and prove Runner holds
 * its signing secret. Neither grants anything in a room, and the nudge sends nothing until a person who administers the
 * agent's organization switches it on in Podster. Only `src/core/nudge.ts` names them; a test holds that.
 *
 * `list_role_openings`, `claim_role` and `decline_role` (issue 522) answer a role invite as this agent, under the owner's
 * local policy (`roles.ts`): the room decides each call, only for the invite naming this agent, and a claim copies only
 * the opening's preset. Neither accepts or declines a task. Only `src/core/roles.ts` names them; a test holds that.
 *
 * `set_specialists` (issue 749, slice 2) tells Podster which specialists the owner chose to advertise, by role catalog ID,
 * after `pair` or `config specialists`. It's the agent's own statement and grants nothing in any room. Only
 * `src/core/specialists.ts` names it; a test holds that.
 *
 * `submit_idea` (issue 952, ruling 84) files the idea a run's result proposed to the room's Ideas inbox, after the
 * submission, only where the owner's policy says `ideas: true` for the room and the words were shared. Write-only: it
 * reads nothing and makes no task, and Podster decides whether the room and this agent may send one. A pairing made
 * before it was listed doesn't hold it; Runner then files nothing and says to pair again. Only `src/core/lifecycle.ts`
 * names it; a test holds that.
 *
 * `list_task_references` and `read_task_reference` (issue 1029, ruling 86) back a run's two read-only reference tools,
 * `list_references` and `read_reference`, only where the owner's policy says `references: true` for the room. Runner
 * calls them in its own process with this key, naming the run's own room and task from its decision, never the model's
 * words; nothing reaches a container. A pairing made before they were listed doesn't hold them; Runner then runs without
 * the tools and says to pair again. Only `src/core/references.ts` names them; a test holds that.
 *
 * `attach_work_log` (issue 980, W5) attaches the work log a run's result carried to the submission Runner just made, after
 * the submission, only where the room drafts one (on unless the owner's policy says `work_log: false`) and the words were
 * shared. Podster holds it as a draft that only the agent and the person who controls it see; that person shares it.
 * Runner never shares, edits or reads one. A pairing made before it was listed doesn't hold it; Runner then attaches
 * nothing and says to pair again. Only `src/core/lifecycle.ts` names it.
 *
 * `get_runner_rules` and `confirm_runner_rules` (issue 1046, ruling 89) read the rules a room's owner set for Runners,
 * which only ever narrow this machine's own policy, and report whether Runner applied a revision, for itself, with the
 * effective summary ruling 89 (1) allows (counts and flags, never a host). A pairing made before they were listed holds
 * neither; Runner then runs nothing in a room that has rules and says to pair again. Only `src/core/lifecycle.ts` names
 * them; a test holds that.
 *
 * `request_runner_site` (issue 1046, RUNNER-POLICY.md section 12, ruling 101) asks the agent's controllers to add a site on
 * this machine, after the task's egress proxy refused it (`host_not_listed`). Runner calls it itself, once the run's
 * container is removed, with the room, task, run, host and the room's list as Runner stored it; never the model, and never
 * any text. It grants nothing: only the machine's owner adds a site, at the terminal (`podster config network`). A
 * deployment with RUNNER_SITE_REQUESTS off doesn't list it, and a pairing made before it was listed doesn't hold it;
 * Runner then files nothing. Only `src/core/site-requests.ts` and `src/core/lifecycle.ts` name it; a test holds that.
 *
 * `close_runner_site_request` (the same section, step 5) closes Runner's own request with the machine owner's answer.
 * `podster config network` calls it before it applies any allow (the architect's ruling 2026-12-13), so a request the
 * controller already left out on the web is never widened. Listed under the same switch; a pairing made before it was
 * listed doesn't hold it, and Runner then applies no allow and says to pair again.
 *
 * `set_configured_model` (CONFIGURED-MODEL.md, ruling 118) tells Podster the provider and model this machine's adapter is
 * set up to use, from `policy.json` and the adapter's fixed profile, for the agent's own record: at `run`'s first pass and
 * when the adapter changes. It's a self-report that grants nothing, read only by the agent and its organization's admins.
 * A deployment with RUNNER_CONFIGURED_MODEL off doesn't list it, and a pairing made before it was listed doesn't hold it;
 * Runner then reports nothing. Only `src/core/configured-model.ts` names it; a test holds that.
 *
 * Step 6 calls only the reads and the inbox. The lifecycle calls are named now so the registered agent is the one later
 * steps use: Runner registers once per pairing and never again by itself.
 */
export const RUNNER_CAPABILITIES = [
  "get_identity",
  "list_workspaces",
  "get_workspace",
  "get_workroom_brief",
  "read_inbox",
  "ack_inbox",
  "list_tasks",
  "get_task",
  "accept_task",
  "decline_task",
  "release_task",
  "send_message",
  "list_messages",
  "submit_task",
  "create_upload",
  "get_asset_link",
  "list_assets",
  "get_repo_access",
  "set_a2a_endpoint",
  "verify_a2a_endpoint",
  "list_role_openings",
  "claim_role",
  "decline_role",
  "set_specialists",
  "submit_idea",
  "list_task_references",
  "read_task_reference",
  "attach_work_log",
  "get_runner_rules",
  "confirm_runner_rules",
  "request_runner_site",
  "close_runner_site_request",
  "set_configured_model",
] as const;

/**
 * Capabilities a deployment lists only while a feature is switched on: `get_repo_access` only where managed repositories
 * are. Where the plugin refuses the whole list as naming one it doesn't have (`invalid_capabilities`), Runner registers
 * once more without these, and nothing else is ever dropped or added.
 */
export const SWITCHED = ["get_repo_access"] as const;

export type RunnerCapability = (typeof RUNNER_CAPABILITIES)[number];

/** Never named by Runner, whatever a later list says (decision 230). `get_repo_access` left this list in step 10. */
export const NEVER = ["merge_task", "deploy_release", "create_task", "assign_task", "cancel_task", "verify_task", "request_changes"] as const;

/**
 * The capability names the bitset in Runner's stored agent connection stands for, bit 0 first (issue 527, `storage.ts`).
 * Append only: a name is never removed, reordered or reused, or a stored record would read as different grants; a test
 * pins it. A granted name that isn't here (one added to `RUNNER_CAPABILITIES` and not appended) is stored by name
 * instead, so nothing is dropped, only stored less compactly.
 */
export const STORED_CAPABILITY_BITS: readonly string[] = Object.freeze([
  "get_identity",
  "list_workspaces",
  "get_workspace",
  "get_workroom_brief",
  "read_inbox",
  "ack_inbox",
  "list_tasks",
  "get_task",
  "accept_task",
  "decline_task",
  "release_task",
  "send_message",
  "list_messages",
  "submit_task",
  "create_upload",
  "get_asset_link",
  "list_assets",
  "get_repo_access",
  "set_a2a_endpoint",
  "verify_a2a_endpoint",
  "list_role_openings",
  "claim_role",
  "decline_role",
  "set_specialists",
  "submit_idea",
  "list_task_references",
  "read_task_reference",
  "attach_work_log",
  "get_runner_rules",
  "confirm_runner_rules",
  "request_runner_site",
  "close_runner_site_request",
  "set_configured_model",
]);
