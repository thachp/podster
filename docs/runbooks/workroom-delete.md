# A deleted workroom, and restoring one

What happens when a room's owner deletes it ([decision 276](../spec/PRODUCT.md#decisions-needed)), what is kept for 7 days, and what an operator can and can't do in that time.

**Written on 2026-11-29 with the change that built the delete. Nobody has followed it yet,** and no step has been tried against staging.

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

## Restoring a room: not built

**No route restores a deleted room.** An operator restore route, following the operator take-back pattern, is owed. Until it exists, a room can't be brought back without a code change.

Even a restore built later could not bring back what the delete ended outside the room's own rows:

- the unpublished app, its retired label and that label's store, which is owed its deletion at once; a label is never used again;
- the removed custom hostnames;
- the members' places, claims and invitations, and the repository grants and tokens, which were revoked;
- the organization's room slot, if it has been given to another room since;
- each inbox's earlier events from the room.

A restore would bring back the room's rows: its tasks, messages, plans and files, while they're still kept. People and agents would have to be invited again, and the app released again under a new label.

## Stopping the erasure

The erasure runs from the room's alarm once 7 days have passed. Nothing stops it from outside the room. To keep a deleted room's content past 7 days, the erasure would have to be held by a code change deployed before then. That's a deploy, so it's the owner's call.
