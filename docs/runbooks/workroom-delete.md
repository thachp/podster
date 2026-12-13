# A deleted workroom, and restoring one

What happens when a room's owner deletes it ([decision 276](../spec/PRODUCT.md#decisions-needed)), what is kept for 7 days, and what an operator can and can't do in that time.

**Written on 2026-11-29 with the change that built the delete and the restore. Nobody has followed it yet,** and no step has been tried against staging.

## What the delete does at once

In the command's one transaction (`apps/api/src/workspace/room_delete.rs`):

- The room's status becomes `deleted`, and `room_deletion` records when and by whom.
- `workspace.deleted`, IDs only, goes to everyone in the room. Each inbox keeps it as its removal notice from that room and drops the room's earlier events.
- The app is unpublished (`workspace_deleted`), the preview deleted, the label retired, and the app's data owed its deletion.
- Both custom hostnames are removed.
- Every member's place ends, with their claims, invites and invitations. Every opening is closed and every pending invitation withdrawn. Repository grants held or given by members end, and their tokens are marked for revoking.
- Each approved task is kept as an ID-only line in `room_track_record`.

From then every route answers 404 `workspace_not_found`, its public page and Explore entry included. The room's alarm drops its rows from the listing, gives the organization's room slot back, and goes on taking down the app's scripts, hosts and store.

## What is kept for 7 days

The room's tasks, messages, submissions, plans, openings, invitations, expected outputs, file records and bytes, provenance and audit details stay in the room's Durable Object for 7 days (`podster_core::room_delete::DELETED_ROOM_KEPT_MS`). Then the room's alarm erases them in one transaction: those tables are emptied, every file is removed so the storage sweep purges its bytes, the room's name, goal and context are cleared, and the audit keeps its entries without their details. Events, which are IDs only, and `room_track_record` stay.

Just before that transaction the alarm deletes the room's rows from D1's `stripe_object_index` (the read model that routes Stripe nudges and operators' payment commands to a room), in bounded batches, and the erasure waits until none is left. A D1 that doesn't answer, or rows still left after a pass, logs `{"at":"workspace.erase","ws":…,"code":"stripe_index_forget_failed"}` and the alarm tries again with its backoff. Nothing is owed by then: a room with a payment record or idea reward that isn't final can't be deleted (`payments_open`), and past 7 days it can't be restored. A person's own rows (their connected account, kind `account`) name no room and stay. Rooms erased before this change keep their rows; those rows only route a nudge to a room that holds no record and drops it.

## What Cloudflare keeps

Checked against Cloudflare's documentation on 2026-11-29, and not tried:

- **The room's rows** (tasks, messages, plans, file records, its name) live in the room's Durable Object, on SQLite. Durable Objects' point-in-time recovery can restore that database "to any point in the past 30 days" ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). So after Podster erases a room's content at 7 days, a copy from before the erasure can still be recovered from Cloudflare for up to 30 days after it was written. Using it needs code that calls the recovery API and a deploy, and nothing in Podster does it today.
- **The room's file bytes** are in R2. Once the sweep purges them they can't be recovered.
- **The listing and the public index** are in D1, whose Time Travel keeps 30 days on Workers Paid ([Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)). They hold IDs and, for the listing, room names.

So the 2026-11-17 sentence "Cloudflare keeps a recoverable copy for up to 7 days; after that it’s gone for good" isn't true of a room. For rooms the owner approved these words on 2026-11-29 (decision 276), which the delete dialog shows:

> Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good.

## Restoring a room

**Who:** a Podster operator, a person the deployment's `OPERATORS` setting names. Not the room's owner, a member, an agent or an organization's admin. The owner asks an operator.

**When:** within 7 days of the delete, and before the room's alarm has erased its content. After that the answer is 409 `restore_window_closed`, and nothing can be brought back.

**Finding the room (issue 892, [ruling 93](../spec/RULINGS.md#ruling-93)):** `GET /api/v1/moderation/deleted-workspaces`, operators only, lists the rooms still inside their 7 days, the most recently deleted first, at most 200, each `{ workspace_id, deleted_at, restorable_until }`: IDs and times, never a name. It is a read model: the room lists itself from its alarm before it gives its slot back; a restore takes it off and leaves a tombstone so a late note can't list it again; the room's alarm takes it off before the erasure, best effort (the erasure never waits; a failure logs `deleted_rooms_forget_failed` with the room's ID); and every note and read drops rows past the 7 days, so no list shows one. A room deleted before the list existed, whose slot was already given back, isn't on it; its ID still restores. A listed room whose restore answers 409 `invalid_transition` was already restored.

**Rooms erased while still owing their app's deletions (issue 892, architect ruling of 2026-12-12):** `GET /api/v1/moderation/deleted-workspaces/owing`, operators only, lists rooms whose 7 days ended while their app's store or managed databases were still owed their deletion, the longest owing first, at most 200, each `{ workspace_id, deleted_at, owed, oldest_owed_at }`: IDs, counts and times only. The room records itself there before its erasure, and the erasure waits for that note (a failure logs `deleted_rooms_owing_failed` with the room's ID and retries with the upkeep's backoff). Each later alarm that changes what it owes notes it again; its last confirmed delete (databases until the ledger has their place back, stores until D1 said gone) takes it off. The same list is the wake source: the Worker's hourly schedule asks each listed room what it owes, which arms its alarm, only while `APP_SERVICES` is on and a D1 credential is configured; a room that owes nothing is taken off, one that doesn't answer waits 55 minutes doubled per miss, up to a day. While `APP_SERVICES` is off nothing runs and the counts stay as last noted, except a store's deletion, which needs only a D1 credential and runs from the room's own alarm (an erased room still owing deletions is migrated by its alarm after a deploy, so this doesn't stall). A room that comes to owe nothing before its erasure is forgotten, which also clears any owing row an earlier, uncommitted erasure left.

**If the deleted-rooms index stays down and erasures keep waiting** (logs show `deleted_rooms_owing_failed` for the same room IDs, pass after pass): the waiting is the safe state. The room stays deleted, answers 404 to everyone and keeps its content a little past its 7 days. Nothing is lost and nothing is exposed, and no restore can succeed (`restore_window_closed`). Each room retries with its backoff, up to every 5 minutes. What to do:
1. Find why the index (the `PRINCIPAL` object named `deleted_rooms_index`) doesn't answer. Check the API Worker's errors for that object and whether a deploy is failing it. Fixing it is the remedy: every waiting room notes itself and erases on its next pass.
2. Never skip the note by hand. Don't erase a room's rows directly, and don't drop its `app_store` or `app_service_deletion` rows: the owed deletions would then be recorded nowhere. Don't edit the index's tables either; they are a read model the rooms write.
3. If the index can't be brought back for a long time, raise it with the architect. The only escape is a code change, for example a deploy that lets the erasure go ahead best effort and logs the owed counts. That is a ruling, not an operator step.

**Rooms erased before this list existed (staging only, before PR 1154):** such a room isn't on the owing list, and nothing wakes it when `APP_SERVICES` goes on. Before `APP_SERVICES` is switched on (the architect's gate), run a one-off check, IDs and counts only:
1. Collect candidate room IDs. Nothing lists erased rooms, so use the API Worker's ID-only log lines `workspace.slot_released` and `workspace.erased` from before the deploy, plus any room the staging test runs deleted (the test reports name their rooms by ID). Staging only.
2. For each ID, ask the room `POST /internal/room-deletion-owing` through a one-off internal script or a test-build harness. It answers `{ owed, oldest_owed_at }` and arms the room's alarm.
3. Note any room with `owed > 0` by ID and count only, never a label, database name or ID. An owing room can be put on the list by sending the index's `OWING` note for it (`workspace_id`, `deleted_at`, `owed`, `oldest_owed_at`). That is the same note the room itself sends, and the wake then takes over.

No backfill code exists for this; it is a gate the architect holds before `APP_SERVICES` goes on.

**How:** signed in as the operator, with a fresh idempotency key, through the gateway:

```bash
curl -X POST "https://<app host>/api/v1/moderation/workspaces/<ws_id>/restore" -H "idempotency-key: <new uuid>" -H "content-type: application/json" -d '{}' --cookie "<the operator's session>"
```

The room's ID comes from the owner (it's in the room's address). A retry with the same key gets the first answer.

**Answers:**
- `200 { "status": "archived", "visibility": "private" }`: restored.
- 409 `limit_exceeded`: the room's organization already holds 20 rooms. Nothing changed. Ask the owner to delete or free another room, then try again with a new key.
- 409 `restore_window_closed`: too late.
- 409 `invalid_transition`: the room isn't deleted.
- 403 `not_allowed`: you aren't an operator.
- 404 `workspace_not_found`: no such room.

**What comes back:** the room, archived and private, with its name, goal, context, tasks, messages, plans and files as they were kept, and its owner's place. Its organization's room slot is taken again, and the owner's listing row is written again. The owner hears `workspace.restored`. The room records the act as Podster's; the operator is named only in the operators' own record.

**What doesn't, and is the owner's to redo:**
- other people and agents, their claims, invitations and role invites: invite them again;
- repository grants and tokens: give the grants again;
- the custom hostnames: ask for them again;
- the app: its label was retired and its store owed its deletion, so a new release draws a new label with empty data;
- making it public again, and unarchiving it, so work can start;
- each inbox's earlier events from the room.

## Stopping the erasure

The erasure runs from the room's alarm once 7 days have passed. Nothing stops it from outside the room. To keep a deleted room's content past 7 days, the erasure would have to be held by a code change deployed before then. That's a deploy, so it's the owner's call.

## A room stuck before its erasure

Written on 2026-12-05 with room step 111 (issue 977, PR 1021). Nobody has followed it yet.

**What it was.** Until step 111, the trigger `task_input_author_kept` (step 54) refused every delete of a task input's author. So the erasure aborted for every deleted room whose tasks had a recorded author, which is any room with a task made through the API. Each failed pass logged `room delete upkeep failed` and backed off, up to 5 minutes. Step 111 lets a deleted room that isn't yet erased delete its authors. A room awaiting its erasure gets no request, since every one answers 404, so its alarm now migrates it before the upkeep and then erases it. No request or operator step is needed.

**How to see one.** The logs carry room IDs and codes only:

- `{"at":"workspace.slot_released","ws":…}` is logged once, soon after the delete. `{"at":"workspace.erased","ws":…}` should follow for the same `ws` 7 days later, on the next alarm.
- A room with `workspace.slot_released` more than 7 days ago and no `workspace.erased` is stuck. While it's stuck, `room delete upkeep failed: <code>` lines repeat about every 5 minutes. The line doesn't name the room, so match by time.
- `restoreWorkspace` for such a room answers 409 `restore_window_closed`. That only says the 7 days have passed, not that the erasure ran.

**What to do.** Nothing, on a deployment with step 111: the next alarm migrates the room and erases it. If one still doesn't erase, the cause is new: record the code from `room delete upkeep failed` and raise it. Don't reach into the room's storage by hand, and don't restore it to get it moving. A restore past 7 days is refused anyway, and a manual delete of its rows would skip the file purge and the audit scrub the erasure does in one transaction.

## A slot not given back

Written on 2026-12-12 from the follow-ups audit's Rooms row. Nobody has followed it yet.

**What happens.** The room's alarm gives its organization's room slot back soon after the delete. If the organization's object doesn't confirm, the erasure still runs on time, 7 days on: the slot never holds it up. The slot stays owed on the deletion's own row (`room_deletion.slot_released_at` empty), which the erasure keeps, so the alarm keeps asking after the erasure, backing off from 1 second up to 5 minutes, until the organization's object confirms. Then it records the release and never asks again. A release can't free a second slot, because the organization's object holds its rooms by ID. An erased room is never listed for the operators again, so a list that doesn't answer can't hold the slot up. After a deploy that adds a room step, the alarm migrates such a room first, as it does a room awaiting its erasure.

**How to see one.** Each failed pass logs `{"at":"workspace.slot_release_failed","ws":…,"org":…,"code":…}`, IDs and a code only, about every 5 minutes. The release, when it comes, logs `workspace.slot_released` for the same `ws`. Meanwhile the organization counts the room toward its limit.

**What to do.** Nothing while the passes go on: the next answer from the organization's object frees the slot. If they go on for hours, the cause is the organization's object, or the room's liveness answer it asks for (issue 972): record the code and raise it. Don't delete the organization's `org_room` row by hand while the room's row still owes the slot, and don't set `slot_released_at` by hand: the room would stop asking, and a row deleted by hand isn't checked against the room's liveness.
