# Lifecycle checklist

For any feature that deletes, archives, restores, takes down, transfers or erases something. The builder walks it before asking for review, and the reviewer walks it again against the diff. Each item says what must hold and where it went wrong once.

**Written on 2026-11-29** from the security review rounds on workroom delete ([PR 699](https://github.com/thachp/podster/pull/699), decision 276) and organization delete ([PR 702](https://github.com/thachp/podster/pull/702), decision 278). Every issue below was found in review and fixed before merge. The runbooks are [workroom-delete.md](../runbooks/workroom-delete.md) and [organization-delete.md](../runbooks/organization-delete.md).

## 1. Every entry point sees the new state

- [ ] **List every way in, and test each one after the change.** HTTP routes, including any added on `main` while the PR was open; MCP and A2A tools; alarms, queues and the outbox; provider webhooks; jobs already in flight; invitation accept and preview; public pages, Explore and other public reads; preview access; internal status paths. A gone resource answers as an unknown one (for a room, 404 `workspace_not_found`).
  - PR 699 added a test for #697's `GET releases` and `GET app`, which merged while 699 was open (`apps/api/test/workroom-delete.spec.ts`).
- [ ] **Status paths other objects depend on keep answering.** When another object asks the gone resource about something it holds, the answer must still let that object move on. A deleted room's public-claim status answers `not_held`; without it, the claimant's limits never free (`apps/api/src/workspace/public_claims.rs`, commit `e6b62b58` in PR 699).
- [ ] **New work stops at the source.** Provisioning, merges, change reads, A2A sends and new agents are refused once the state changes, not only filtered later.

## 2. Kept answers belong to one lifecycle cycle

- [ ] **A delete, and a restore, each clear the kept idempotency answers they would otherwise replay.** After delete, restore, delete, an old key is decided again, never answered from an earlier cycle (`apps/api/src/principal/org_delete.rs`, commit `b533552c` in PR 702).
- [ ] **A recovery path that asks "did this commit?" checks it was this key.** The gateway's cron reads `by_this_key` from the `check_only` answer, and otherwise follows Rust's current state rather than its own row (`apps/gateway/src/org-delete.ts`).
- [ ] **Erasure keeps the answers that stay true.** The organization's erasure no longer drops the delete's kept answer.

## 3. Counts and slots are given back by whoever took them

- [ ] **Reserve reports whether this call took the slot, and only that call gives it back.** A restore that is refused or gets no answer returns the slot only if it took it and the room is still deleted, so a restore that won a race keeps its slot (`apps/api/src/moderation.rs`, commit `e968bda8` in PR 699).
- [ ] **An alarm's release racing a restore is handled.** If the alarm gave the slot up around a restore, the restored room owes it.
- [ ] **What is owed is a durable row, never a log line.** `room_slot_owed` keeps its attempts and last refusal code, and the alarm retries until it holds the slot (`apps/api/src/workspace/room_delete.rs`, commit `2eddbaac` in PR 699).

## 4. Operators act as Podster

- [ ] **Room and organization events and audit record the actor as Podster** (`podster`/`system`, decision 158). The operator's ID goes only in the operators' record, written as intent first and marked with its outcome (`apps/api/src/moderation.rs`; commit `e968bda8` in PR 699, and PR 702's restore).

## 5. Locks across stores hold on every path

- [ ] **Every path that adds members, agents or credentials checks the lock inside its own statement.** For PR 702's D1 `org_deletion` row that meant promotion, invitation create and accept, removal and leaving, agent creation, the claim, OAuth consent (new, linked and renewed), Runner pairing start and activation, and the `identity_link` insert. The review found the claim, consent and pairing paths missing (commit `b533552c`).
- [ ] **Rust refuses too.** A check in the gateway and an act in Rust can race, so Rust refuses new agents for a deleted organization on `PUT /v1/agents/{agent}`, pairing start and activation (commit `ed4b5f26`). An insert that wrote nothing is a refusal, not a success.
- [ ] **No lock can stick forever without a documented operator escape.** Each stuck state (`pending` with no API answer, `sweeping`, `restored` waiting on an agent) has its manual step in the runbook, with what never to do.
- [ ] **The queue is fair.** Locks are worked oldest first, and one left unsettled goes to the back, so a single stuck lock can't hold up others.

## 6. Failures back off

- [ ] **A failed alarm or retry waits longer each time.** PR 699's upkeep re-armed in 10 ms after a failure; it now backs off from 1 s up to 5 min (`apps/api/src/workspace/room_delete.rs`, commit `e6b62b58`). The organization's agent disconnects retry later each time too.

## 7. User-facing words are true for where the data lives

- [ ] **Check each store's recovery window against Cloudflare's documentation, and cite it.** D1 undelete keeps 7 days, but Durable Object SQLite point-in-time recovery and D1 Time Travel keep 30 days on Workers Paid. The 2026-11-17 "up to 7 days" sentence was true for app data and false for a room, so rooms got their own owner-approved wording.
- [ ] **Approved wording lives once, with a check.** `podster_core::room_delete::ROOM_DELETED_NOTICE` holds it, a core test pins the text, and `packages/contracts/check.mjs` fails if the contract's or the web's copy differs (commit `2eddbaac` in PR 699).

## 8. Type-the-name dialogs

- [ ] **Compare what the person types against the name as shown, and send the name as stored.** The workroom dialog compares with `plainName` and sends the stored name as `confirm_name` (`apps/web/app/(shell)/w/[id]/team/delete-workroom.tsx`); the organization dialog does the same (`apps/web/app/(shell)/settings/organization/delete-organization.tsx`). Nothing changes on screen before the server answers.

## 9. Test-only hooks never ship

- [ ] **Headers and failpoints that bypass a check exist only under the `failpoints` feature**, which `apps/api`'s test build turns on and deploys rebuild without (`apps/api/Cargo.toml`, `apps/api/wrangler.jsonc`, `apps/api/vitest.config.ts`). PR 699's `x-test-restore-unchecked` and `x-test-fail` follow this.
- [ ] **The gateway never forwards them.** It builds the API request's headers itself, so a client can't send a test header through. Check this for any new passthrough.

## 10. Stacked PRs

- [ ] **Retarget a stacked PR to `main` before its final push.** CodeQL's default setup scans PRs to `main` on push, and a retarget doesn't trigger it. PR 702 was retargeted after its last push, had no analysis, and `scripts/merge-gate` refused it until `main` moved and the branch was updated.
