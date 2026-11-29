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
