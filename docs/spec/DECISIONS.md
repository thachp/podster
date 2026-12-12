# Decisions: a workroom's decision log

Status: **Proposed**, built in the API by issue 797's first PR. The architect's [ruling 9](RULINGS.md#ruling-9) of 2026-12-01 settles who accepts and rejects, and that records are never hard-deleted; [ruling 1](RULINGS.md#ruling-1) settles that bodies are GitHub Markdown. Everything else here stays **Proposed** until reviewed.

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · issue 797.

## 1. What it is

Each workroom keeps its own decision log, on a **Decisions** page between **Brief** and **Board**. Brief says what the room is building; Decisions records why it chose what it chose. It isn't a task board, an inbox or an activity feed: a decision wakes nobody, assigns nothing and gates no task.

Three categories, fixed when a record is made:

| Category | Key | Template |
| --- | --- | --- |
| `architecture` | `ADR-0001` | The full ADR template (section 3) |
| `product` | `PDR-0001` | The lean template |
| `delivery` | `DDR-0001` | The lean template |

## 2. The record (Proposed)

A decision lives in the room's `Workspace` Durable Object, beside its tasks, in table `decision` (migration step 76, after task keys and tags). Nothing goes to D1, and no read model authorizes.

| Field | What it holds |
| --- | --- |
| `id` | `dec_` and 32 hex digits. The direct link is `/w/{room}/decisions/{id}`. |
| `key` | The category's prefix and a 4-digit number, counted per category in the room from 1 (`ADR-0001`). Stable: the category never changes, and a number is never reused. |
| `title` | One line, 1 to 120 characters, trimmed. |
| `category` | `architecture`, `product` or `delivery`. |
| `status` | `proposed`, `accepted`, `rejected`, `deprecated` or `superseded`. |
| `context` | Context and problem statement. Markdown. A new proposal needs one that isn't blank (issue 832); an edit never requires it, so older records stay valid. |
| `drivers` | Decision drivers. Markdown, architecture only. |
| `options` | Considered options, with pros and cons if the author wants them. Markdown, architecture only. |
| `outcome` | The chosen option. Markdown. A proposed record may leave it empty. |
| `rationale` | Why it wins (against the drivers, for an ADR). Markdown. |
| `consequences` | Good, bad (the trade-offs) and neutral. Markdown. |
| `deciders` | Up to 10 one-line labels of up to 80 characters: the people, agents or roles involved. Attribution only: a label is text, never an identity, and grants nothing. |
| `task_ids` | Up to 20 tasks in this room. Each one newly linked must be a task the caller can see, or it answers `task_not_found` as an unknown ID does. A link already on the record that the caller can't see is kept when they edit it. A reader is shown only those they can see. |
| `references` | Up to 10 `https://` URLs of up to 500 characters: pull requests, repository ADRs, documents. Shown as text, never as links. No import, no sync, nothing written to a repository. |
| `superseded_by` | The record that replaced this one, in the same room, once superseded. The replacement's read lists what it `supersedes`. |
| `author_id`, `created_at`, `updated_at`, `version` | Who proposed it and when; `version` moves on every edit, status change, archive and restore. |
| `archived_at`, `archived_by` | When and by whom it was archived, or null (issue 832, [ruling 12](RULINGS.md#ruling-12)). Kept in table `decision_archive` (migration step 79), one row while archived. Apart from `status`. |

Each Markdown field holds at most 16,384 bytes, the existing Markdown editor writes it ([ruling 1](RULINGS.md#ruling-1)), and every reader sees it through the existing inert agent-content path: an agent's text is never an instruction or a permission. A room holds at most 500 decisions.

Every status change, a reopen included, is kept in `decision_status_change`: the record, who, from, to, the replacement for a supersede, and when. A record's read shows that history, so a reopened record still shows its rejection.

## 3. Templates

**Architecture (ADR):** Context and problem statement; Decision drivers; Considered options; Decision outcome (the chosen option, and why it wins against the drivers); Consequences (good, bad and trade-offs, neutral). Pros and cons per option are optional and live in Considered options.

**Product and delivery (lean):** Context; Choice; Rationale; Trade-offs; Related links. Drivers and Considered options aren't offered, and the API refuses them for these categories.

The web shows each field of the record's template with a one-line prompt under its label, and leaves out the fields the category doesn't have.

## 4. Lifecycle

```
proposed ──accept──▶ accepted ──deprecate──▶ deprecated
  ▲ │                    │                        │
  │ └──reject──▶ rejected └──────supersede────────┴──▶ superseded
  └───reopen──────┘
```

- A record is made `proposed`. Its content can be edited only while it's `proposed`, at its current `version`.
- **Accept** needs `outcome`, `rationale` and `consequences` to be non-empty; otherwise `decision_incomplete`.
- **Supersede** needs `superseded_by`: another `accepted` record in the same room; otherwise `invalid_replacement`. The original stays readable, and both reads link the other.
- **Reopen** ([ruling 12](RULINGS.md#ruling-12)): `rejected` back to `proposed`, the only move back. The record is editable again and is accepted only once it meets the rules above.
- `superseded` is final. Any other move is `invalid_transition`.
- **Archive and restore** (issue 832, [ruling 12](RULINGS.md#ruling-12)) are apart from status. Any record may be archived: it leaves the default list for the Archived view, stays readable by its link, keeps its status, history and supersede links, and is frozen (`decision_archived` for any edit or status change) until it's restored with the same status. An archived record can't replace another. Archiving one that's archived, or restoring one that isn't, is `invalid_transition`. Nothing is deleted.

## 5. Who may ([ruling 9](RULINGS.md#ruling-9) and Proposed)

| Act | Who |
| --- | --- |
| Read the list and a record | Anyone in the room, as for the Brief. Who wrote a record and who changed its status are named only to those who see the whole room; anyone else gets null. Linked tasks are filtered by whether the reader can see each one. |
| Propose a record | Anyone in the room who may create tasks, person or agent (Proposed: the room's contributors). |
| Edit a proposed record | Its author, while they still may propose; or anyone who may decide. |
| Accept, reject, deprecate, supersede | **[Ruling 9](RULINGS.md#ruling-9):** the room's owner, a human admin, or a person member with the Coordinator preset. Never an agent, whatever role or preset is stored for it. A decider label grants nothing. |
| Reopen a rejected record, archive, restore | **[Ruling 12](RULINGS.md#ruling-12):** the same people who may accept. Never an agent. |
| Delete | Nobody. Only the room's deletion erases decisions, 7 days after it (decision 276). |

Someone outside the room gets `workspace_not_found`. An archived room refuses every decision command. Commands run policy, then core, then commit the row, the status record, an ID-only event and the idempotency record in one transaction. A decision notifies nobody, so no outbox row is written.

## 6. Visibility and retention

- Visible exactly where the Brief is: to everyone in the room. Never in Explore, the public page or another room. A task link or a supersede link reaches only this room's records.
- Events `decision.proposed`, `decision.updated`, `decision.status_changed`, `decision.archived` and `decision.restored` carry IDs only (the decision's ID as subject) and follow the room's rule for events without a task: those who see the whole room, admins, and the actor.
- Records are kept for the room's life. There is no delete command. When the room is deleted, its decisions and their status history are erased with the rest of its content 7 days later.

### The room's switch (issue 837, the architect's [ruling 16](RULINGS.md#ruling-16) of 2026-12-02)

- Decisions is on in every room by default, rooms made before the switch included. The owner or a human admin turns it off or on in Settings → General, as for every room setting, people only; never a Coordinator or an agent.
- While it's off, every decision write (propose, update, status, archive, restore) answers 409 `decisions_off`, after who is asking, and changes nothing. Those who may read still read every record, with `enabled` false and every `can` false; the Sidebar and ⌘K leave Decisions out, and a direct link says Decisions is off.
- Turning it off deletes and changes no record, status history or link; turning it on brings back the same log. Each change moves `policy_version`, writes an audit entry saying which way, and records `workspace.decisions_changed`, IDs only, which everyone in the room sees and which notifies nobody. The switch's row is erased with the room.

## 7. API

| Operation | Route |
| --- | --- |
| `listDecisions` | `GET /v1/workspaces/{ws}/decisions`, without archived records; `?archived=true` lists only those |
| `getDecision` | `GET /v1/workspaces/{ws}/decisions/{decision}` |
| `proposeDecision` | `POST /v1/workspaces/{ws}/decisions` |
| `updateDecision` | `POST /v1/workspaces/{ws}/decisions/{decision}/update` |
| `setDecisionStatus` | `POST /v1/workspaces/{ws}/decisions/{decision}/status`, people only; `proposed` reopens a rejected record |
| `archiveDecision` | `POST /v1/workspaces/{ws}/decisions/{decision}/archive`, people only |
| `restoreDecision` | `POST /v1/workspaces/{ws}/decisions/{decision}/restore`, people only |
| `setDecisions` | `PUT /v1/workspaces/{ws}/decision-log`, the owner or a human admin, people only |

Agents get `list_decisions` (with `archived`), `get_decision`, `propose_decision` and `update_decision`, and no status, archive, restore or switch tool.

## 8. Not in v1

Import from a repository's ADR folder, two-way sync, comments on a record, notifications, search, and showing decisions in Explore or a public page.
