# Design and the Demo site: publishing workroom mockups

Status: **Proposed.** A design for [issue #979](https://github.com/thachp/podster/issues/979), written on 2026-12-05 so the architect can rule, and the owner answer [section 12](#12-questions-for-the-owner), before anything is built. **Nothing is built,** and nothing here changes a contract, a migration, a cloud resource, DNS or a domain. Each rule is marked as one of:
**Built status, 2026-12-15 (verified against `origin/main`):** slices G0 to G7 are built and merged, including G6's custom Demo hostnames ([PR 1080](https://github.com/thachp/podster/pull/1080), reconcile and marker in [PR 1100](https://github.com/thachp/podster/pull/1100), the web's hostname card in [PR 1101](https://github.com/thachp/podster/pull/1101)); section 10 records what the build settled. Staging has `DESIGN_DEMOS` on (PR 1066); no other environment does. G8, the staging acceptance run, ran on 2026-12-07 ([report](../979-staging-check.md)): every DD-01 to DD-09 check it could run passed (DD-01's Ship check and DD-09 in a limited form), two 25 MB passes served on their first try, and no product bug was found; it ran before G6 was built, so the custom-host parts of DD-06 and DD-08 weren't run, and operator suspension was checked only for its refusal. [Issue #979](https://github.com/thachp/podster/issues/979) was closed on 2026-12-15. Still owed, tracked in [#1275](https://github.com/thachp/podster/issues/1275): DD-06 and DD-08 on a real custom domain (a DNS change for the owner), operator suspension and lifting of a Demo on staging, and archiving the two test repositories the run left. The original text below is kept; where it says "Nothing is built", read this note.

- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.
- **Owner (Qn):** it needs a cloud resource, a deploy of the content Worker, or loosens what is served or to whom, so it waits for the owner's answer to question *n*.

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) (content and deployment origins, release and deployment) · [M8 preview plan](../m8-preview-plan.md) (the gate, the build ID, the preview namespace) · [ADR 0010](../adr/0010-release-and-the-content-domain.md) and its [preview revision](../adr/0010-revision-previews.md) · [Release policies](RELEASE-POLICIES.md) (custom hostnames). Related: [#977](https://github.com/thachp/podster/issues/977) defines a task's Deliverable ("UI/UX → link to the specific Demo mockup"); this document defines how the Demo itself is published and reviewed.

## Contents

1. [Problem and scope](#1-problem-and-scope)
2. [The switch, and Ship kept apart](#2-the-switch-and-ship-kept-apart)
3. [What is published: `mockup/` only, static only](#3-what-is-published-mockup-only-static-only)
4. [Revisions, review and the current Demo](#4-revisions-review-and-the-current-demo)
5. [Who may do what](#5-who-may-do-what)
6. [Hosts, access and isolation](#6-hosts-access-and-isolation)
7. [Engineers referencing an approved design](#7-engineers-referencing-an-approved-design)
8. [Agent content stays data](#8-agent-content-stays-data)
9. [Data, routes, capabilities and events](#9-data-routes-capabilities-and-events)
10. [What the demo needs first, and slices](#10-what-the-demo-needs-first-and-slices)
11. [Risks](#11-risks)
12. [Questions for the owner](#12-questions-for-the-owner)
13. [Decisions the architect can make](#13-decisions-the-architect-can-make)
14. [Cost](#14-cost)
15. [What this design checked, and what it didn't](#15-what-this-design-checked-and-what-it-didnt)

## 1. Problem and scope

A UI/UX designer in a coding workroom produces a clickable mockup. Today it can only arrive as a file download or a link to somewhere else, and an engineer can't point at "the approved version" once the designer moves on. Publishing it through Ship would make a mockup an app release, with Ship's approvals, secrets and production rules, and would stop working when Ship is off.

**In scope.** An optional room feature, **Design**, with a **Demo** site per room: static files from the room's linked repository's `mockup/` folder at an exact commit, served on their own content-domain host, with their own revision history, review and access setting. A designer submits a Demo revision as a task's deliverable; review approves that revision; engineers link it from later tasks.

**Out of scope.** Code (Worker modules, a manifest, a store, variables, secrets, bindings), anything outside `mockup/`, and any path into app Preview or Production. A design approval never merges, releases or previews the app.

**What it reuses from Ship** (M6's releases and M8's previews): the release job's tree read and file checks ([`release_tree`](../../crates/core/src/release_tree.rs)), the build ID ([preview plan 4.1](../m8-preview-plan.md#41-what-a-build-is)), Workers for Platforms static uploads and markers, the label index, serve entries, the preview access gate ([preview plan 5](../m8-preview-plan.md#5-access-control-on-preview-hosts)), and the custom-hostname claim machinery ([preview plan 7](../m8-preview-plan.md#7-a-custom-preview-hostname)). **What it doesn't share:** a release record, Ship's switch, release approvals, deploy grants, the preview slot, the production or preview namespace, or either environment's labels and stores.

## 2. The switch, and Ship kept apart

- **Architect:** **Design** is a per-room switch, **off by default**, in Settings → General → Features beside Cycles, Ideas, Decisions and Ship. Who flips it follows Cycles' ruling 1: the owner and human admins, as people.
- **Architect:** off refuses every Demo write that publishes or changes what's served (`design_off`, 409, after who is asking): publishing a revision, making one current, making the Demo public, giving a grant, hostname requests and checks. **Takedowns stay allowed**: retiring a revision, removing the custom hostname, making a public Demo Room only again ([ruling 87](RULINGS.md#ruling-87)), and taking back a Demo grant. **[Ruling 95](RULINGS.md#ruling-95) (architect, 2026-12-10):** taking back a grant narrows who may publish, so it is allowed while Design is off, as the API already does; giving one is still refused `design_off`. Off is never a takedown itself: the current Demo keeps serving until someone takes it down, as Ship's [ruling 32](RULINGS.md#ruling-32) does for apps. Reads go on.
- **Architect: Ship never gates Design.** No Demo command calls `podster_core::ship::check_on`, and no Ship command reads `design_setting`. A room with Ship off, or with release switched off, publishes Demos as usual. A test in `crates/core` holds that the Demo job's checks name neither.
- **Architect:** a room on a working copy of an existing repository has Design **off and locked** in this design (`design_locked`), as Ship is, until its own review. The mockup there belongs to the upstream project, and Podster publishing it is the same question Ship's lock answers.

## 3. What is published: `mockup/` only, static only

The path boundary is enforced by the server's own read of GitHub, never by what a client says.

- **Architect: only `mockup/` is ever read.** The Demo job runs the release job's tree read with a fixed directory, `mockup`, in place of `site`: it reads the commit's top tree, requires `mockup` to be a directory, reads only that entry's tree, and fetches only its files, each checked by git blob SHA and hashed with SHA-256 ([`check_fetched`](../../crates/core/src/release_tree.rs)). A file outside `mockup/` is never fetched, so it can't be published. A room can't choose the folder.
- **Architect: static only.** The Demo job uses the static path alone. A `mockup/` holding the code manifest or the modules directory ([`app_code`](../../crates/core/src/app_code.rs)) is refused `demo_code_refused`, never served as code. The release tree's existing refusals apply unchanged: `_worker.js`, `_headers`, `_redirects`, `_routes.json`, validation directories, symlinks and submodules, and its limits (300 files, 5 MB a file, 25 MB in all). No store, no variable, no secret, no binding: the upload carries assets and Podster's marker only.
- **Architect: changes outside `mockup/` are rejected for a draft.** A draft revision built from a task's commit (section 4) is refused `demo_path_outside` (409) if that commit changes anything outside `mockup/` since its merge base with the room's default branch. The job reads GitHub's compare of the two commits with the release App's existing Contents read and budget, as `PreviewRelease.merges` does. A compare too large to list (GitHub lists at most 300 files) is refused `demo_compare_too_large`, never guessed. So a design task can't carry app changes into review under a Demo.
- **Architect: a revision from the default branch** (already merged, so already reviewed as code) is published from `mockup/` alone, with no compare, since nothing else is read.

## 4. Revisions, review and the current Demo

```
publish ──▶ requested ──▶ uploading ──▶ served ──(task review approves its submission)──▶ approved
                             └──▶ failed (reason code)
served or approved ──retire──▶ retired           (owner, admins; drafts expire after 30 days)
```

- **A revision** is an immutable record: commit, the `mockup` tree SHA, its **build ID** (`bld_…`, the preview plan's formula over the static path), its own label and host, who asked, and, for a draft, the task and the assignee's accepted version it came from. Each is its own user Worker, so a newer revision never disturbs one being reviewed.
- **Architect: approval is the task's review, not a new command.** When a design task is submitted with a `commit_sha` that a served revision of that task was built from, the submission names that revision. `verify_task` on that submission marks the revision **approved** in the same transaction. `request_changes` leaves it a draft. No other command approves a revision. Approving it merges nothing, deploys nothing and changes no app.
- **Architect: the current Demo.** The room's Demo has one main host that serves one revision, chosen by the owner or a human admin with **Make current**. Only an **approved** revision, or one built from the default branch by the owner or an admin, may be made current; drafts are only ever on their own revision host. Making one current re-uploads its commit's `mockup/` under the main label, and the job refuses to switch unless the recomputed build ID equals the revision's (`build_mismatch`), the same control as publishing from a preview ([preview plan 4.3](../m8-preview-plan.md#43-publishing-from-a-preview)). A failed switch leaves the previous current revision serving.
- **Architect: what stays referenceable.** An approved revision's host stays up until it's retired by the owner or an admin, or the room is deleted, whatever is published later. A draft's host expires 30 days after it was served unless approved. A revision a task references (section 7) can't be retired without first unlinking it (`demo_revision_referenced`). At most 100 revisions kept per room, drafts counted; past that, publishing is refused `demo_revisions_full` until one is retired.
- **Architect: limits.** 20 publishes per room per UTC day, its own count, apart from releases' 20 asks a day. One upload in flight per room.

## 5. Who may do what

**Architect,** decided in the `Workspace` DO by `crates/policy` from current state:

| Action | Owner, human admins (people) | Demo grant holder (person or agent) | Design task's reviewer (person) | Other members | Guests, public participants | Operators |
| --- | --- | --- | --- | --- | --- | --- |
| Switch Design | Yes | No | No | No | No | No |
| Publish a draft from a task's commit | Yes | **Only for a task they're the accepted assignee of** | For the submission they review | No | Only as a grant holder, as the column before | No |
| Publish from the default branch | Yes | No | No | No | No | No |
| Make current, retire | Yes | No | No | No | No | Takedown only |
| Set access, custom hostname | Owner; admins for room access ([Q3](#12-questions-for-the-owner) for public). The custom hostname is the owner's alone (G6 decision 1) | No | No | No | No | Takedown only (hostname suspension) |
| Give or take a Demo grant | Yes | No | No | No | No | No |
| View a gated Demo | People who may view ([section 6](#6-hosts-access-and-isolation)) | | | | | |

- **A Demo grant is narrow.** It is a row in the room naming one principal, given by the owner or an admin, revoked by them or by the principal's departure. It authorizes publishing a draft revision of the holder's own accepted design task, and nothing else: no app release, no preview, no merge, no deploy grant, and **no repository access**. Repository push for the design branch is the task's existing task-bound grant, exactly as for any assignee; the Demo grant adds nothing to it.
- **Agents.** An agent may hold a Demo grant and publish drafts through `publish_demo_revision`. **Architect:** Runner's capability allowlist leaves it out in this design, as [decision 230](PRODUCT.md#decisions-needed) leaves out release: a Runner designer pushes its commit and submits, and a person or the reviewer publishes the draft. Agents never make current, change access or hostnames.

## 6. Hosts, access and isolation

- **Hosts.** Each revision and the main Demo get labels from the one never-reused label space, with a new kind `demo` in `app_label_kind`. Hosts are `<label>.podster.site`, one level deep under the existing wildcard certificate, so no DNS change to `podster.site` is needed. The host's kind comes from its serve entry, never its name.
- **Owner (Q1): a separate dispatch namespace.** Demo scripts live in a **third** namespace, holding Demos only, with a new serve-entry mark `demo:` that the content Worker dispatches only through the Demo namespace binding, so a Demo entry can never name a preview or production script, nor the reverse. Needs a new cloud resource and a content Worker deploy, both the owner's (`scripts/deploy-content`).
- **Access setting.** Each room's Demo is **Room only** by default: the preview gate unchanged, on every Demo host, the main host, revision hosts and a custom host alike. A visitor needs a ticket from the API, which checks current access, and gets a `__Host-` session bound to its state cookie; the access epoch revokes. Who may view follows the preview plan's rule 5.7: people whose own role in the room lets them see it, not agents, not public-claim participants, not an organization's oversight.
- **Owner (Q3): Anyone with the link.** Setting a Demo public serves it with no gate. It never follows from publishing, a hostname mapping, or the room's visibility; it is its own explicit command, confirmed in the UI, recorded with who set it, and raising nothing in a public room's public read surface or Explore. Public Demo hosts still send `X-Robots-Tag: noindex` and `robots.txt` `Disallow: /`.
- **Ruling 87 (architect, 2026-12-07): a public Demo stays public when its room goes private.** Visibility never changes as a side effect, so going private touches no Demo, as going public raises none. The room's visibility-change confirmation lists the room's public Demos (the visibility read's `public_demos`, shown only to the owner and human admins, who may change the room's visibility and make a Demo Room only, and only while `DESIGN_DEMOS` is on) and offers to make them Room only in the same step: the room's own command first, then, once it has committed, the Demo's access command, one per Demo, each through `crates/policy` then `crates/core`. Going back to Room only narrows who may open the Demo, so it is a takedown: neither Design being off nor an operator's suspension refuses it. Going public still is refused by both. The demo shows it on Brief's "Make it private?"; the web on Settings › General's. The demo's confirmation also names the custom Demo hostname once it is proved; custom hosts arrive with slice G6, and the web names one then, so until G6 the web names the main host alone. While an operator holds the room down, the rewrite that a change to Room only owes writes no serving entry: the hold has taken every entry down, and the owing is dropped (review of PR 1069).
- **Headers and sandbox.** Demo hosts get the preview hosts' headers (no-store, no `Access-Control-Allow-Origin`, `Origin-Agent-Cluster`, same-origin writes only), and a Demo content policy built by its own named function: the preview's sandbox with `allow-same-origin` (needed by the gate), plus `connect-src 'self'`, `img-src 'self' data:`, `form-action 'none'` and `frame-ancestors 'none'`, so a mockup can run its own scripts and read its own files but has no fetch path to another origin. These narrow exfiltration; they don't seal it (navigation still leaves).
- **What a Demo can't reach.** No binding, so no production or preview data, no app variables or secrets, no store. No release control reads a Demo record. A Demo publish never writes a preview or production serve entry, and a test in `crates/core` holds that the Demo job's upload plan names no other namespace, label kind or store.
- **Custom host.** One optional owner-verified hostname, such as `demo.example.com`, through the existing claim machinery with a new role `demo` beside `production` and `preview`: Podster's TXT challenge, Cloudflare for SaaS validation, the daily recheck, removal by the existing order. One name, one claim, whatever its role. Routing starts only once claimed and active. The gate and access setting apply to it exactly as to the default host. The customer's DNS records are the customer's; nothing in Podster's DNS changes.
- **Before production.** The production gate owed for previews ([decision 256](PRODUCT.md#decisions-needed): a Public Suffix List entry or a separate domain) applies to Demo hosts too, since they set the same cookies on the same domain.

## 7. Engineers referencing an approved design

- **Architect:** whoever may edit a task (`update_task`'s who) may link up to 5 **approved** revisions of the room's Demo to it as its design reference. Linking doesn't return it to `offered`, since it's not instructions or criteria. A change raises the task's version, so two editors saving at once can't overwrite each other, and a save replaces only the references the editor can see: others are kept, and count toward the 5. A list that would pass 5 with them is refused `design_refs_full`, which names neither which references are kept nor how many. Taking references away, or saving them unchanged, is an unlink, allowed while Design is off (review of PR 1094). **Because the version rises, an assignee who read the task before a reference changed gets `version_conflict` on its next accept, submit or other versioned command, and reads the task again,** which shows the new references. The change is told as `task.design_refs_changed` to the owner and human admins, not to the assignee: the version is how the assignee learns of it.
- The task read names each reference as the revision ID, commit, build ID and the path `mockup/`. **A host is shown only to a person who may view the Demo, or to anyone when the Demo is public.** An agent engineer reads the design's source from the repository at that commit, with the task's existing repository access (or a plain read, where the repository is public, as managed repositories are under [decision 181](PRODUCT.md#decisions-needed)'s working assumption). This is the same line as previews: agents get no ticket.
- A later approved revision doesn't move a reference. A retired revision can't be referenced.

## 8. Agent content stays data

- A mockup is agent- or designer-written HTML, CSS and script. Podster never runs it server-side, never reads it for meaning, and nothing in `mockup/` configures the job: the folder name, limits, headers and policy are Podster's fixed values. Podster's marker is added by the job and a repository can't supply it.
- Commit messages, file names and page titles never become task fields, event payloads or instructions. Events and logs carry IDs and fixed codes only: never a host, label, path or file name.

## 9. Data, routes, capabilities and events

An outline. Names are proposals, settled in each slice's review.

### 9.1 Migrations

`Workspace` DO, one forward-only step:

```
design_setting(singleton, enabled, changed_by, changed_at)
demo_config(singleton, access: room|public, main_label?, current_revision_id?, access_epoch, version, set_by, set_at)
demo_revision(id 'drv_'+32 hex, commit_sha, mockup_tree_sha, build_id?, label, task_id?, submission_no?,
              source: draft|default_branch, state, requested_by, requested_at, served_at?, approved_at?,
              failure_code?, expires_at?, retired_at?, retired_by?)
demo_grant(principal_id, granted_by, granted_at)
task_design_ref(task_id, revision_id, linked_by, linked_at)
```

The hostname claim's role gains `demo`. D1, one forward-only migration: `app_label_kind.kind` admits `demo` (its check is rebuilt, forward-only).

### 9.2 Routes

| Route | Who |
| --- | --- |
| `GET/PUT /v1/workspaces/{ws}/design/settings` | Read: anyone in the room; write: owner, human admins |
| `GET /v1/workspaces/{ws}/demo` | Config, current and a page of revisions, filtered per viewer; hosts per section 7 |
| `PUT /v1/workspaces/{ws}/demo/access` | Section 5 |
| `POST /v1/workspaces/{ws}/demo/revisions` | `{ task_id, commit_sha }` or `{ default_branch_commit }`; section 5; `Idempotency-Key` |
| `POST .../demo/revisions/{r}/current`, `.../retire` | Owner, human admins |
| `PUT/DELETE /v1/workspaces/{ws}/demo/grants/{principal}` | Owner, human admins |
| `GET /v1/workspaces/{ws}/demo/grants` | Who holds a grant, who gave it and when, IDs only: the owner, human admins and members, as people, not through a public claim; never guests or agents (owed by the review of PR 1090) |
| `GET /v1/workspaces/{ws}/demo/main-head` | The default branch's head for Publish from main: who may publish from main; refused by Design off and operator holds before GitHub is read; one budgeted read, kept 30 seconds per room (owed by the review of PR 1090) |
| `GET/PUT/DELETE /v1/workspaces/{ws}/demo-hostname`, `POST .../demo-hostname/check` | Owner alone, as a person (G6 decision 1) |
| `PUT /v1/workspaces/{ws}/tasks/{t}/design-refs` | `update_task`'s who, with `version` |
| `POST /v1/preview-access` | Unchanged; serves Demo hosts too, whose serve entry says `demo` |

New codes: `design_off` (409), `design_locked` (409), `demo_path_outside` (409), `demo_compare_too_large` (409), `demo_code_refused` (422), `demo_revision_referenced` (409), `demo_revisions_full` (429), `demo_limit` (429), `demo_not_found` (404); existing `build_mismatch`, `not_allowed`, `version_conflict`.

### 9.3 Capabilities

`get_demo` (state, revision IDs, commits, build IDs, approved flags; a host only when public), `publish_demo_revision` (grant holders only, own task only, left out of Runner's allowlist), `set_task_design_refs`. The switch, access, current, retire, grants and hostname routes are `person_only`, held by `check.mjs`.

### 9.4 Events

ID-only, in the command's transaction: `design.settings_changed`, `demo.revision_requested`, `demo.revision_served`, `demo.revision_failed` (reason code), `demo.revision_approved`, `demo.revision_retired`, `demo.current_changed`, `demo.access_changed`, `demo.grant_changed`, `demo_hostname.*`, `task.design_refs_changed`. Told to the owner and human admins as `preview.*` are, `design.settings_changed` and `task.design_refs_changed` included (but never to whoever acted); `demo.revision_served` and `demo.revision_approved` also to the design task's parties. No host, label, path or link in any event.

### 9.5 Lifecycle

Built and reviewed against the [lifecycle checklist](../security/lifecycle-checklist.md). Retiring a revision clears its serve entry, deletes its script and retires its label (never reused). Turning Design off retires nothing. Room archive takes the Demo down by the same triggers that take an app down ([decision 204](PRODUCT.md#decisions-needed)), and an operator's suspension or takedown covers Demo hosts. Room deletion deletes every Demo script, label and claim with the room.

## 10. What the demo needs first, and slices

`apps/demo` has a UI/UX designer in its specialist catalog, a Features list (Cycles, Ideas, Decisions, Ship) and Ship's screens, but no Design switch, Demo page or revision history.

**Architect**, one PR per slice. Contract and migration slices are built in parallel and merge one at a time, first.

| Slice | What | Depends on |
| --- | --- | --- |
| **G0 demo** | A design agent adds to `apps/demo`: the Design switch in Features; a room **Design** page with the current Demo, its access (Room only / Anyone with the link, with the confirmation), revisions (draft, approved, current, retired), Make current, Retire, the custom hostname card and grants; on a design task's Sheet, "Demo revision drv_… from this commit" with Open demo; on any task, Design reference; the off and locked states; and the words that a Demo is not a release. Merged after an independent spec review against this document | This doc ruled |
| **G1 contracts** | Routes, codes and capabilities; `check.mjs` holds the person-only writes and `publish_demo_revision`'s absence from Runner's list | G0 |
| **G2 migrations** | Room step (section 9.1), and the D1 `app_label_kind` step | G1 (one merge at a time) |
| **G3 core and policy** | `mockup` tree plan, static-only refusal, compare check, revision states, approval-on-verify, build ID over the static path; who may in `crates/policy` | G2 |
| **G4 API and job** | Switch, publish, the Demo job (fetch, upload, marker, serve entry), current, retire, expiry, grants, refs, events | G3, **Q1** (namespace) |
| **G5 content Worker** | The `demo:` serve-entry mark, the Demo namespace binding, the gate on Demo hosts, Demo headers. Deployed only by the owner through `scripts/deploy-content` | G4, **Q1** |
| **G6 custom hostname** | The `demo` claim role (built: room step `demo_hostname`; see "G6 decisions" below) | G5 |
| **G7 web** | `apps/web` screens following G0 | G6, G0 |
| **G8 staging acceptance** | Below, against staging; report under `docs/` | G7 |

**What G4 must do** (from the review of PRs 1001, 1009 and 1010, 2026-12-05). G1 to G3 hold the rules; G4 is where they run, and these are its requirements, not choices:

- **Room deletion takes the Demo down in the delete's own transaction**, beside the app and its preview (`takedown::unpublish_for`, decision 276): every Demo revision's and the main Demo's serve entry cleared, scripts owed their deletion, labels retired (never reused), and the custom Demo hostname removed by the existing order, before the 7-day erasure. The erasure keeps `demo_revision` and `demo_config` for exactly this reason, so the job can still find what it owes. Archive and an operator's suspension or takedown cover Demo hosts by decision 204's triggers.
- **The compare is read once, without pagination**, and judged by `podster_core::demo::check_compare` with GitHub's `files`, its count of changed files and `ahead_by`. 300 or more files, fewer listed than changed, or an empty list on a compare that isn't identical are `demo_compare_too_large`; a stitched-together paged list is never judged.
- **A default-branch revision is checked against the default branch:** GitHub's compare of the branch's head with the named commit (`default...commit`) must be `identical` or `behind` (`podster_core::demo::check_default_branch_commit`), or the revision fails `demo_not_on_default_branch` before anything is fetched or uploaded. A default-branch revision may be made current without review, so an unmerged commit must never be one.
- **Commits are 40-character SHA-1s** (`check_publish`), as the room's column check and the contract's pattern hold.
- **A Demo grant ends when its holder leaves** (security review of PR 1024): G4b drops the holder's `demo_grant` row in the departure's own transaction (removal, leaving, an organization's departure), or treats a grant as held only when `granted_at` is after the holder's current join, so a participant who is added again never regains a grant they held before. Publishing checks it from current state either way.
- **Approval happens in `verify_task`'s transaction**, through `approved_by_verify` with the task's own ID, so a draft of another task at the same commit is never approved by this review.
- **Agent tools are listed only once the API says it answers Design's routes**, as `deploy_release` is, and every Demo route answers `not_found` while `DESIGN_DEMOS` isn't exactly `true` or the Demo namespace binding is missing.
- **`check.mjs` ties `demo_revision.state`'s column check to `RevisionState::ALL`**, as release states are tied.
- **Logs and events carry IDs and fixed codes only**: never a host, label, path, file name or commit message.

**G6 decisions** (architect, 2026-12-08, slice G6; security-relevant engineering questions the sections above left open):

1. **Who:** reading, asking for, checking and removing the custom Demo hostname are the room's **owner's alone**, as a person whose owner place still holds (`podster_policy::demo::authorize_hostname`). Section 5's table names the owner, and the demo (`apps/demo`) shows only the owner setting or removing it; the old "Owner, human admins" in 9.2 is superseded. A human admin can still make the Demo Room only, which gates the name. Podster's own takedowns (decision 4) need no person.
2. **What it serves:** exactly the main Demo host's entry, worked out each pass from the room's rows (`podster_core::demo::demo_custom_host_entry`): the current revision's script under the main label, the same gate (`room`/`open`), gate ID and access epoch. Never a draft or a revision host. Nothing while no revision is current, while an operator holds the room down, or while routing hasn't opened it. So access changes and every epoch raise reach it with nothing owed by hand. A name may be asked for before any revision is current.
3. **Entry form:** `demo:<room|open>:<gate>:<epoch>:<script>@<host>`, the Demo form plus the custom separator and that very host (`demo_custom_entry_value`), held to `serve-entry.fixture.json`'s `valid_demo_custom_entries`/`invalid_demo_custom_entries` by core and the content Worker. A default Demo host never reads it; production's and the preview's custom readers never read it, nor it theirs.
4. **Lifecycle:** the Demo's whole takedown (`design::take_down_all`: room deleted or archived, an operator's suspension of the public surface, the app or a Demo label) ends the Demo claim **in the same transaction**, `hostname_unpublished`, the long way (entry closed, Cloudflare hostname deleted and read gone, claim freed only once the Demo applier confirmed the entry absent). An operator's suspension of the name itself ends it through the hostname object's notice, `hostname_suspended`. Retiring the current revision, or Design off, doesn't end the claim: the name serves nothing, or keeps serving, as the main host does. Organization deletion is covered through room deletion and the proof facts (organization gone). The room going private ([ruling 87](RULINGS.md#ruling-87)) changes nothing; `public_demos` names the claimed name as `custom_hostname` (and `getDemo` its name and status as `custom_hostname`; not `custom_host`, which is M6's release field name), and making the Demo Room only gates it.
5. **Switches:** the routes exist only while `DESIGN_DEMOS` is on; a new proof is looked for and the Cloudflare hostname created only while Design is on in the room and `DESIGN_DEMOS` is on. **Never Ship, `RELEASES` or the room's release configuration** (section 2). The room facts leave out visibility and the organization's release switch, and count a Demo label's suspension as the app's.
6. **Tickets:** `/v1/preview-access` gives a ticket for the name only while it is the room's open `demo_custom_host` row under its claimed `demo` request and a revision is current; `aud` is the name, `pvw` the Demo gate ID.
7. **Writes** (refined by the security review of PR 1080): before a write that may serve more (a first write, a new script, going open), the applier asks routing's local checks and the hostname's object (this request's claim, live) again, then works out what it wants once more before writing. A removal, or a write that only narrows (Room only, or a higher epoch, `demo_custom_write_narrows`), never waits on the object. It records what it sends before sending, and counts an entry written or gone only when the provider took the call and a read back finds it so. `getDemo`'s `custom_hostname` shows only a claimed, routed name, never a pending, refused or ended one.
8. **Reconcile and marker** (built, issue 979; room step 121, `demo_custom_marker`), as production's custom hosts have them. **Tightening never waits; widening needs the checks** (decision 7, M1):
   - **The 5-minute serve-entry reconcile** asks the room the hostname's object names about the name's entry, in the Demo's custom form or any other, and only the Demo applier's record answers (`demo_hostname::check_entry`). It never writes or removes an entry. An entry that isn't exactly what the applier last confirmed (a wider one, another form, or one where the room wants none) makes the room forget it confirmed it, keeping the last confirmed value, so the applier narrows or removes it at once and a rewrite that may serve more than that still waits on routing's checks and the object. An object that doesn't hold the row's request's claim, live, closes the host at once (a stale claim), and the applier takes the entry down. An entry whose object holds no claim is told to operators (`custom_entry_without_claim`) and also asked of the room its Demo script's label names, which closes its host if it has one. So a drifted or stale entry is repaired or removed within the same five minutes as an app's custom host.
   - **The marker:** once the applier confirms an entry that serves, the Demo's marker is fetched through the name as a visitor would reach it, with a marker token for exactly that name and the room's gate on a Room-only Demo, and must be the current revision's. It is fetched at once and after the poll, for at most 30 seconds from the write; then the name is set back: it serves nothing, its entry is taken down at once, and it is written again only after a wait that doubles from a minute to an hour, through routing's checks, and checked again. A fetch whose host moved meanwhile records nothing. The content Worker needs no change: its gate already takes a marker token whose `aud` is the custom name.

**Rollout (2026-12-07).** Staging alone sets `DESIGN_DEMOS` to `"true"` and `CONTENT_DEMO_NAMESPACE` to `"podster-demos"` in `apps/api/wrangler.jsonc` (issue 979's switch PR), on once that's deployed with `scripts/deploy-staging`. It follows the owner's deploy of the content Worker with the Demo namespace's binding at `3aeb63e6` on 2026-12-07 (G5, probes passed), and the merges of the switch, grants and references (PR 1024), publish, current, retire and approval (1035), the Demo job (1039), the content Worker's Demo hosts (1041), the hourly reconcile of the Demo namespace (1042) and the operator's suspension by label or host (1043). Every room still starts with Design off. The top level and every other environment leave both unset, and a test fails otherwise. Still owed on staging: DD-01 to DD-09 below, and a peak-memory reading of the Demo job on a 25 MB `mockup/`, since one pass holds a revision's files in memory between the read and the upload. Production needs its own yes. Switching off is the same change, deployed the same way: the routes then answer `not_found`, the current Demo keeps serving until retired, and takedowns still run while the namespace stays set.

**Acceptance checks** (from the issue, none run):

| ID | Scenario | Required result |
| --- | --- | --- |
| DD-01 | Publish a mockup-only change as a draft, review approves it, make it current | Demo host serves it; Preview and Production serve exactly what they served before, with Ship on and with Ship off |
| DD-02 | A design commit that also changes `src/` | `demo_path_outside`; nothing uploaded |
| DD-03 | `mockup/` holding a code manifest, `_worker.js` or a symlink | Refused; nothing uploaded |
| DD-04 | Publish a newer draft after approval | The approved revision's host still serves it; a task referencing it still names it |
| DD-05 | Grant holder tries release, preview, merge, make current; an agent without a grant publishes | Each refused |
| DD-06 | Room-only Demo on the default host and on a custom host: member, guest, outsider, signed-out visitor, agent | Members and guests in; others refused; agents get no host |
| DD-07 | Set Anyone with the link in a public room; then back | Public, noindex; then gated again within the epoch's minute |
| DD-08 | Custom host removed; Design switched off | Host stops serving; switch off keeps the current Demo until retired |
| DD-09 | Logs and events during DD-01 to DD-08 | IDs and codes only |

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| Unreviewed agent script on the content domain (drafts) | Static only, gated by default, own namespace, own labels, Demo content policy, noindex, operator takedown; owner rules it in Q2 |
| A Demo bug reaching an app | Separate namespace and serve-entry mark; no binding; tests that the Demo plan names no other namespace or store |
| Phishing on a public Demo | Public is an explicit owner choice (Q3); the same report-to-Podster and takedown as apps |
| A mockup wrongly read as the shipped app | Words on every Demo view: "a design, not the app"; approval never merges or deploys |
| Compare misses a change outside `mockup/` | Only `mockup/` is ever fetched, so nothing outside it can be published even if the compare were wrong; the compare is a second check for review, and too-large refuses |
| Cookie tossing before the PSL entry | The preview plan's `__Host-` cookies; decision 256's production gate covers Demo hosts |
| Revision count and storage growth | 100 revisions a room, 30-day draft expiry, 20 publishes a day |

## 12. Questions for the owner

Each has the architect's recommendation.

1. **May Demos have their own dispatch namespace on the second Cloudflare account, and the content Worker gain the `demo:` mark and its binding?** Recommended: **yes**, a third namespace holding Demos only, made by you through a wizard when the build reaches slice G4, and the content Worker deployed by you through `scripts/deploy-content`. Not taken: putting Demos in the preview namespace, which would let a routing bug name a preview script.
2. **May a Demo serve a draft: a designer's unmerged, unreviewed static mockup, before its review?** It narrows [decision 214](PRODUCT.md#decisions-needed)'s "no unreviewed code served". Recommended: **yes, static only, Room only (gated) for drafts whatever the Demo's access setting, on its own revision host, expiring in 30 days unless approved**, because review needs to click through it and a static mockup can't reach data or bindings. Not taken: drafts only as downloads, which loses the clickable review the issue asks for.
3. **May a Demo be made public ("Anyone with the link")?** Recommended: **yes, in a public room, by the owner or a human admin, as its own confirmed command; in a private room, by the owner only, with a confirmation that names what becomes visible.** Drafts stay gated either way. Not taken: refusing public Demos in private rooms, as decision 213 refuses private-room releases, since a Demo is a design to show, not an app to run, and the issue asks for explicit authorization rather than a ban.
4. **Custom Demo hostnames**: each is a Cloudflare for SaaS custom hostname on the content zone, as app and preview hostnames are. Recommended: **yes, one per room**, under the existing claim rules, counting toward the same zone's custom-hostname allowance.

## 13. Decisions the architect can make

Each with its recommended answer.

1. **Switch:** per room, off by default, owner and human admins; off refuses publishing writes, keeps takedowns and the current Demo. *Recommended (section 2).*
2. **Ship independence:** no Demo command checks Ship, no Ship command reads Design. *Recommended.*
3. **Existing-repository rooms:** Design off and locked, as Ship is. *Recommended, revisit with its own review.*
4. **Path boundary:** fixed `mockup` directory read by the server; draft commits refused if they change anything outside it since the merge base; too-large compares refused. *Recommended (section 3).*
5. **Static only:** the code path refused; release tree limits and refusals reused. *Recommended.*
6. **Approval:** only through `verify_task` on the submission whose commit built the revision. *Recommended (section 4).*
7. **Current:** approved or default-branch revisions only, re-uploaded with a build ID check. *Recommended.*
8. **Grants:** a Demo grant authorizes drafts of the holder's own design task only, and no repository access. *Recommended (section 5).*
9. **Runner:** `publish_demo_revision` left out of Runner's allowlist. *Recommended.*
10. **References:** up to 5 approved revisions a task; hosts only to those who may view; agents read source from the repository. *Recommended (section 7).*
11. **Limits:** 20 publishes a day, 100 revisions kept, 30-day draft expiry. *Recommended, reviewable.*

## 14. Cost

Not verified against the account. Per the preview plan, uploads and scripts run on the Workers for Platforms subscription the second account already pays; Demos add scripts (one per kept revision plus the main one, at most 101 a room), static asset storage and requests within that plan's allowances. A custom Demo hostname is a Cloudflare for SaaS custom hostname, counted with app and preview hostnames against the zone's allowance; past the included number each carries a monthly charge. No D1, KV, R2 or queue. GitHub reads come from the release App's existing budget. Any spend ceiling is the owner's.

## 15. What this design checked, and what it didn't

- **Read:** issues #979 and #977; `CLAUDE.md`; `PRODUCT.md`'s assets, releases and decisions 204, 213, 214, 216, 220, 230 and 256; `ARCHITECTURE.md`'s content and deployment origins, release, and the Ship switch; the [M8 preview plan](../m8-preview-plan.md) sections 1 to 9; `crates/core/src/release_tree.rs` (the fixed `site` directory and its limits), `app_code.rs` and `preview_build.rs` headers; `apps/api/src/workspace/ship.rs`'s header; `apps/api/migrations/0010_app_label_kind.sql`; a search of `apps/demo/index.html` for Design, Demo, mockup and Features.
- **Not checked:** anything on a Cloudflare account, including the Workers for Platforms per-namespace script limit, whether a third namespace adds cost, and the zone's custom-hostname allowance; GitHub's compare behaviour on a branch far behind its base. No code, contract, migration, DNS or cloud change.
