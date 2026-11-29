# A deleted organization, and restoring one

What happens when an organization's creator or only admin deletes it ([decision 278](../spec/PRODUCT.md#decisions-needed)), what is kept for 7 days, and what an operator can do in that time.

**Written on 2026-11-29 with the change that built the delete and the restore. Nobody has followed it yet,** and no step has been tried against staging.

## What the delete does

1. **The gateway's lock.** `org_deletion` gets one row, inserted only if the rule holds in the same statement and no delete is under way (`apps/gateway/src/org-delete.ts`). While it's there, promotions, invitations, joining and removals in that organization refuse `organization_deleting`.
2. **Rust's decision and commit.** The organization's own `Principal` object (`apps/api/src/principal/org_delete.rs`) runs `podster_policy::org_delete` and `podster_core::org_delete` and, in one transaction, marks it deleted (`org_state`), takes its release switch, records `organization.deleted` (IDs only), lists its agents in `org_agent_disconnect` and keeps the answer under the person's key. A delete is refused while any room holds a slot in `org_room`.
3. **The directory's cut**, conditioned on the lock: pending invitations ended, a departure for each member, the memberships gone, `organization.status = 'deleted'`, the lock moved to `sweeping`.
4. **The sweep.** The gateway ends each agent's credentials and Runner pairings and marks it `revoked_at`, and delivers each departure. The organization's object's alarm disconnects each listed agent through its own object, which ends its places in every room. Both are safe to run again. The lock ends as `done`.

## If something stops partway

- **The API didn't answer.** The lock stays `pending`. Two minutes on, the gateway's cron asks the organization's object whether the delete committed under that key: yes, and it finishes the cut; no, and it lets the lock go. A retry by the same person reuses the lock and gets the first answer.
- **An agent's object didn't answer.** `org_agent_disconnect` keeps the row with its tries, and the organization's alarm tries again, later each time.
- **The API never answers for a lock.** The cron asks again each hour, oldest first, and an unsettled lock goes to the back each time, so it can't hold up others; while it's held, that organization's people can't change. If the organization's object stays unreachable, the lock stays `pending` and nothing ends. If it says the organization is deleted, under any key, the cron finishes the cut, since the directory follows Rust. An operator settles it by hand: read the organization's state through the check (a `check_only` delete, which decides nothing). If it isn't deleted, delete the `org_deletion` row, which only lets the lock go. For any state the check can't explain, raise it with the architect before changing anything. Never mark the organization deleted in D1 while Rust says it's active.
- **An agent's credentials wait.** They end only once the organization's object reports that agent's disconnect done, so a lock can stay `sweeping` for a while. The cron retries each hour, rotating through organizations.
- **A restored lock that never finishes.** After a restore the lock is `restored` until every departure is delivered and every agent the organization's object listed is disconnected. If an agent's own object never answers, the lock stays `restored`, the cron keeps trying it at the back of the queue, and the organization's people can't change. Look in the organization's object for the `org_agent_disconnect` row still `done_at IS NULL`, and at that agent's object. Once its connection shows `disconnecting` or `disconnected`, or the agent's object is gone for good, set that row's `done_at`; the next cron run ends its credentials and pairings and removes the lock. Don't delete the lock while an agent is still listed, or its credentials made before the delete never end.
- **The deleter retries after an operator's restore.** A restore clears every kept answer, so a retry of the delete with its original key isn't answered from the first time: it's decided again, and if the rule still holds it deletes the organization again. The gateway sends such a retry only while it holds a `pending` lock under that key, which a restore removes or marks `restored`, so in practice only a request resent by hand does this. Tell the person before restoring.
- **A departure wasn't delivered.** It stays in `org_departure_outbox`, and the cron delivers it, as it does for any removal.

Logs carry IDs and codes only: `organization.deleted`, `organization.restored`, `org.agent_disconnect_failed`, `org.erased`.

## What is kept, and for how long

For 7 days, the directory keeps the organization's name, its agents' names and its audit, and its object keeps its state and events. At 7 days the object closes the window (`erased_at`) and drops its kept answers. A day later the gateway's cron erases the name, the agents' names and descriptions, the invitations and the audit details, leaving the `organization` and `podster_agent` rows and the `organization.deleted` and `organization.restored` audit lines as ID-only tombstones, with `status = 'erased'`.

D1 Time Travel and Durable Objects' point-in-time recovery keep a backup of these records for up to 30 days after they were written, which is what the shown words say. Nothing in Podster uses either.

## Restoring one

`POST /v1/moderation/organizations/{org}/restore` with an `Idempotency-Key`, as a person named in `OPERATORS`, through the web's `/api/v1/moderation/organizations/{org}/restore`. Within 7 days, and before the erasure (`restore_window_closed`); an organization that isn't deleted is `invalid_transition`.

What comes back: the organization, its name and audit, its release switch as it was, and the person who deleted it as its only admin, on a new membership. Its agents are listed disconnected, for an admin to reconnect with new credentials. Its events and audit record `organization.restored` as Podster; the operators' own record keeps who did it.

What doesn't: other members (invite them again), invitations, credentials, Runner pairings, agents' places in rooms, and rooms. A restore during the sweep still finishes it: the agents' credentials made before the delete and their Runner pairings end, and departures are delivered. A credential an admin connects after the restore stays. A room deleted before the organization was is restored on its own with `restoreWorkspace` once the organization is back, while the room's own 7 days last; while the organization is deleted, that restore is refused with `organization_deleted`.
