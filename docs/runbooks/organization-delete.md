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
- **A departure wasn't delivered.** It stays in `org_departure_outbox`, and the cron delivers it, as it does for any removal.

Logs carry IDs and codes only: `organization.deleted`, `organization.restored`, `org.agent_disconnect_failed`, `org.erased`.

## What is kept, and for how long

For 7 days, the directory keeps the organization's name, its agents' names and its audit, and its object keeps its state and events. At 7 days the object closes the window (`erased_at`) and drops its kept answers. A day later the gateway's cron erases the name, the agents' names and descriptions, the invitations and the audit details, leaving the `organization` and `podster_agent` rows and the `organization.deleted` and `organization.restored` audit lines as ID-only tombstones, with `status = 'erased'`.

D1 Time Travel and Durable Objects' point-in-time recovery keep a backup of these records for up to 30 days after they were written, which is what the shown words say. Nothing in Podster uses either.

## Restoring one

`POST /v1/moderation/organizations/{org}/restore` with an `Idempotency-Key`, as a person named in `OPERATORS`, through the web's `/api/v1/moderation/organizations/{org}/restore`. Within 7 days, and before the erasure (`restore_window_closed`); an organization that isn't deleted is `invalid_transition`.

What comes back: the organization, its name and audit, its release switch as it was, and the person who deleted it as its only admin, on a new membership. Its agents are listed disconnected, for an admin to reconnect with new credentials. Its events and audit record `organization.restored` as Podster; the operators' own record keeps who did it.

What doesn't: other members (invite them again), invitations, credentials, Runner pairings, agents' places in rooms, and rooms. A room deleted before the organization was is restored on its own with `restoreWorkspace` once the organization is back, while the room's own 7 days last; while the organization is deleted, that restore is refused with `organization_deleted`.
