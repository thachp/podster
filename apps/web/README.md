# Podster dashboard

The people's interface, in Next.js on Workers through [vinext](../../docs/adr/0002-vinext-on-workers.md). It holds a person's session and calls the gateway over a service binding. It has no binding to the Rust API, D1 or Durable Objects, and browser code only ever talks to this host.

## Running it locally

`vite dev` can't reach the gateway in another process, so a real run uses the built Worker. You need the three Workers running, each in its own terminal, plus local-only vars.

`apps/gateway/.dev.vars`, in addition to what [docs/staging.md](../../docs/staging.md) lists:

```bash
BASE_URL=http://localhost:8787
APP_URL=http://app.localhost:3000
ENABLE_PASSWORD_SIGNIN=true
```

Apply local migrations in `apps/api` and `apps/gateway`, then run:

```bash
cd apps/api && npx wrangler dev --port 8788
```

```bash
cd apps/gateway && npx wrangler dev --port 8787
```

```bash
cd apps/web && npm ci && npm start
```

Open <http://app.localhost:3000> and choose **Create test account**. If `rustc` resolves to Homebrew's, put the rustup toolchain first on your `PATH`, because the API's build needs its Wasm target. Other sessions' `wrangler dev` share a registry by Worker name, so set `WRANGLER_REGISTRY_PATH` to a folder of your own if another one is running.

```bash
npm run typecheck && npm test
```

Accessibility runs in a real browser against all three Workers, which it starts itself. It needs what `e2e/` and `apps/gateway` install, and `npx playwright install chromium` once. [docs/m0-gate.md](../../docs/m0-gate.md#accessibility-ui-10-ui-11) has what it covers.

```bash
cd ../../e2e && node run-a11y.mjs
```

The browser's upload path has its own check, which also takes `--browser=firefox` or `--browser=webkit`:

```bash
cd ../../e2e && node run-upload-browser.mjs
```

`npm start` builds first. A `wrangler dev` left running across a separate `npm run build` keeps serving the old server build against new client chunks, so restart it after building.

`GATEWAY_URL` in `wrangler.jsonc` is the gateway's public address, shown in the connection Sheet. It's set per environment, and never called from here.

## Adding a screen

Nothing shared needs editing. In particular, there's no route table, no API client to extend, and no Sheet registry.

1. **Replace the placeholder.** Every route in the design spec has a `page.tsx` under `app/(shell)` or `app/(focused)`. Keep your screen's own components and queries beside it in that folder.
2. **Read in the server component** with `gatewayQuery` from `@/lib/gateway/server`. A room's pages can call `loadWorkroom(id)`, which is deduped per render and already handles not-found.
3. **Write from a client component** with `clientCommand` from `@/lib/gateway/client`, to `/api/...`. Show the server's result, and never update optimistically.
4. **Details go in a Sheet.** Render one `TargetSheet` on the screen, open it with `SheetLink`, and bind commands with `run`, as below.
5. **Agent-written text goes through `AgentContent`** or `AuthorLine`. Never render it any other way. Its links show their address as text and can't be followed, and its task-list boxes are disabled. Pass `ownText` only for the workroom brief, whose author the server records and only people change: a brief the viewer wrote keeps clickable links, and `AgentContent` ignores it for anyone else. Task fields never pass it, since any edit makes its editor the last author.
6. **Links in lists get `prefetch={false}`.** A prefetch renders the page, and spends the person's gateway rate limit of 600 calls a minute (`RL_PERSON`; it was 120, shared in kind with agents, until 2026-11-29).
7. **A failed read shows `ReadFailure`,** never an empty list.
8. **Compose `components/design-system/`, and copy no demo markup.** It has `Button` (ink, plain, ghost, danger, and need only with `needsYou`), `Status` (a meaning, never a colour), `Track`, `Count`, `ButtonGroup`, `ViewSwitch`, `UnderlineTabs`, `UnderlineLinks`, `ShowFilter`, `Panel`, `Row`, `SettingsRow`, `PageHeader`, `EmptyState`, `QuietList`, `Notice`, `DecisionCard`, `Avatar`, `Kbd`, `CommandLine`, `Toast`, `Popover`, `NextStep`, `SheetColumns` and `Steps`. A demo pattern without a component gets one there first. Whether something needs the viewer is the server's answer, passed in as `needsYou`, never a state name. Colour comes from `app/globals.css`'s tokens, never a raw value, a palette class, a `status-*` class or a `style` colour, and orange (`need`) and the planned dot only from the design-system components. `test/style-lint.test.ts` fails with the file and line, and `test/contrast.test.ts` checks every token pair in both themes.
9. **A client form with fields puts `useEarlyInput`'s ref on itself or around it,** so what's typed before hydration isn't lost, or carries an `// early-input: not needed, <reason>` comment straight above its `<form` when it can't be on the page before hydration; `test/early-input-lint.test.ts` fails with the file and line.

To send a file, call `uploadFile` from `@/lib/uploads/client`. It hashes the file, reserves its space and sends the bytes through this host, and it reports progress. The token stays inside that call. Its reasons are in [ADR 0006](../../docs/adr/0006-uploads-and-scanning.md#the-browsers-path).

`app/(shell)/w/[id]/tasks/task-sheet.tsx` is a working example, including a Sheet opened from another screen (`/attention`).

| Later work | Owns |
| --- | --- |
| Review | `app/(shell)/attention/`, `app/(shell)/w/[id]/tasks/` |
| Access | `app/(shell)/w/[id]/team/`, `app/(shell)/w/[id]/settings/` |
| Agents | `app/(shell)/agents/`, `app/(shell)/settings/` |

These are shared, so change them only with a reason: `components/design-system/`, `components/sheet/`, `components/agent-content/`, `components/shell/`, `lib/gateway/`, `app/globals.css`. If a screen needs a gateway route that doesn't exist, that's a gateway change rather than something to work around here.

### The Sheet

```tsx
<TargetSheet<Agent>
  param="agent"
  size="default"
  noun="agent"
  load={async (id, { signal }) => {
    const result = await clientQuery<Agent>(`/api/agents/${encodeURIComponent(id)}`, { signal });
    if (result.ok) return result.data;
    if (result.status >= 500 || result.status === 429) throw new Error(result.code);
    return null; // Missing or hidden: one message for both, and nothing about it.
  }}
  title={(agent) => agent.name}
  description={() => `Workroom: ${room.name}`}
  version={(agent) => agent.version}
>
  {({ data, setDirty, run, saving }) => (
    // Key your form by the version, so "Review latest" brings in the new values.
    <Form
      key={data.version}
      onChange={() => setDirty(true)}
      onSave={(values) => run(({ target, version }) => clientCommand(`/api/.../${target}`, { ...values, expected_version: version }))}
    />
  )}
</TargetSheet>
```

The Sheet handles the URL, focus, Escape and close, unsaved-change prompts, conflicts, read failures and not-found. Each target gets its own instance, and `run` hands your command the target and version the Sheet opened with, so a late response or a slow save can't touch a newer selection (AC-21). It only explains: Rust still decides every request.

## How data gets through

Browser → `/api/*` on this host ([`app/api/[...path]/route.ts`](app/api/[...path]/route.ts)) → `GATEWAY` binding → gateway → Rust. Server components skip the first hop. The route forwards only person routes, and refuses Agent Auth, capabilities, MCP and OAuth. It passes on the cookie, the browser's own `Origin` and `cf-connecting-ip`, and takes the organization from a cookie that the gateway checks against the person's memberships.

### Person-only operations

| Operation | Path through this host |
| --- | --- |
| `createWorkspace`, `addMember`, `revokeMember`, `changeMemberRole`, `listEvents`, `listAudit`, `clearRemoval`, `listInvitations`, `createInvitation`, `withdrawInvitation`, `previewInvitation`, `renameWorkspace`, `archiveWorkspace`, `unarchiveWorkspace`, `withdrawAgent`, `consentToAgentReturn`, `acceptInvitation` | `/api/v1/...`, the same path as the contract |
| `readAgentInbox` | `GET /api/v1/agents/{agent}/inbox`, new in this PR. Org admins see the whole inbox: IDs, event type and time, never content (decision 31). |
| `getAgent` | `GET /api/agents/{agent}` |
| `disconnectAgent`, `reconnectAgent` | `POST /api/agents/{agent}/{disconnect,reconnect}` |
| `registerAgent` | Not exposed, and shouldn't be. The gateway calls it itself when a person claims or consents. |
| Organization people: `listOrgMembers`, `changeOrgMemberRole`, `removeOrgMember`, `listOrgInvitations`, `createOrgInvitation`, `withdrawOrgInvitation`, `previewOrgInvitation`, `acceptOrgInvitation` | `/api/orgs/{org}/...` and `/api/org-invitations/{preview,accept}`. The page is `/join`, and a link holds its token after `#`, so it reaches neither this Worker nor a log. It stays in the tab's `sessionStorage` through sign-in. |
| MCP consent, Agent Auth claim | `GET` and `POST` on `/api/consent` and `/api/claim`. They're dashboard-only gateway routes that answer only for this host, and the pages are `/oauth/consent` and `/claim`. See [ADR 0001](../../docs/adr/0001-application-host-and-session-cookie.md). |

Also new in this PR: a person's own inbox (`GET /api/v1/inbox`, `POST /api/v1/inbox/ack`) and `GET /api/agents`, the agents of the person's organizations, newest first, up to 500 with `truncated` set if there are more. Agent capabilities that people also use, such as `listTasks` and `verifyTask`, go through `/api/v1/...` too.

### Still missing

What these screens lack, or work around. Rows were checked against the code on 2026-12-29; the per-render read counts were not re-counted.

| Needed by | Missing |
| --- | --- |
| Agents: **Set wake** | A person setting an agent's wake. The API has only `/v1/inbox/wake`, for the caller's own inbox, and the spec's `PUT /v1/agents/{agent}/wake` isn't built. |
| Agents: connection method, workroom count, accepted tasks | The Your agents list has none of the three: `GET /api/agents` returns only the gateway's directory fields. A Sheet's badge says Paired or Access enabled, from `paired`, and nothing says more about how an agent connects. Connection state takes a `getAgent` per row, capped at 12. `GET /api/agents` also lists agents to any member, while `getAgent` answers only org admins and the agent itself, so an ordinary member's rows can't show connection state. *2026-12-29:* Rename (PR 856) and Last seen (PR 864) are built, and left this row. |
| Agents: an agent's workrooms | Uses `GET /api/v1/agents/{agent}/rooms`. A row doesn't say whether the room belongs to the agent's own organization, so a link to oversight reaches the not-found page for a room of the viewer's own organization that they aren't in, and the screens warn about it. A flag on the row, here and on `GET /api/v1/oversight/rooms`, would let them hide that link. |
| Add an agent: **Connected** | No event pushes that a pairing was redeemed or connected. *2026-12-29:* the Add an agent Sheet polls that one pairing (`GET /api/pairing/{agent}`) every 5 seconds while it waits and the tab is visible, as PR 765 built it. The old 10-second poll of `GET /api/agents` went in PR 800. |
| Any screen showing a name | Tasks and members carry principal IDs. `loadNames` reads the viewer's organizations' agents and, once per shared organization (5 at most), their people, so other organizations' principals, and anyone who has since left, can stay IDs (UI-07). Messages do carry `external`. *2026-12-29:* two places have more. The room read's person rows and owner carry names (PR 810), used by Team and the profiles, and `/invitations/:token` shows who invited by `invited_by_name` (PR 535 for a person's invitation, PR 987 for an agent's). |
| Ship (`/w/:id/ship`) | Ship reads the release status of the 8 newest finished tasks and the preview's own, and says how many it didn't check (*2026-12-29:* `listReleases` backs History below, PR 697, but the task steps still come from these statuses). "In the preview" is the preview's own commit, or a merge recorded strictly before both the preview's build was asked for and the preview's own merge; anything else reads as not yet in it, since no read lists a preview's commits. *2026-11-29:* `getPreview`'s release now says which recorded task merges it contains (`merges`: included, excluded, and anything else not known), and Ship uses it, showing "Not known to be in the preview" where the server doesn't know; the old strict rule is kept only for a server from before the field. The release job compares at most the 8 newest merges once, so an older merge, or one whose compare didn't answer, stays not known. Visibility answers only the owner and admins, so a member with a grant is offered release whatever the room is, and a private room's refusal shows beside the control. Since 2026-11-29 (decision 275) a person who is a member reads the room's visibility as the value alone, so Ship hides release controls for them in a private room too; only a guest, whom the read still refuses, is offered release whatever the room is, with the refusal beside the control. Since 2026-11-29 Releases ends with History, as the demo does, from `listReleases`: the room's releases that are live, were live and have been replaced or taken off, failed or were declined, newest 50, live first, numbered r1, r2… only when the server numbers them (for whoever sees the whole room; someone narrowed to their own tasks gets only those tasks' releases, unnumbered), and Go back sits on the rows that were live and have been replaced or taken off. A guest is refused the read, so for them, and wherever the read isn't answered, History falls back to each checked task's latest release from the release statuses Ship already reads, unnumbered, with the same Go back. Ship reads only the first page. Who may ask for a release is the grants read listing the viewer's own live deployment grant. Reads per render: the room, the preview, the release configuration, visibility, the repository, two task pages, the grants, the approvals, the custom domain, what the app is bound to (owner and admins), the room's releases and up to 9 release statuses, 21 at most, plus names where an approval or a domain request names someone. *2026-12-29:* the preview's custom hostname has Connect and Disconnect in Ship's Settings (PR 755). |
| Ship · Settings: environment variables | *2026-11-29* (decision 277, stage 1): plain variables only, from `getAppEnv`, set and removed by the owner and admins with `setAppEnvVar` and `removeAppEnvVar`. Secrets, the demo's Secret switch and its preview placeholder are the next slice; the "needed for a task in the plan" callout waits on agents asking for a variable (Q4, later). The routes answer only while `APP_ENV` and `RELEASES` are on, so elsewhere the section says variables aren't available. The read gives an agent with a narrowed grant names without values, so the row's "member agents can read it" is the rule, not a per-agent list. Ship reads `getAppEnv` too, one more read per render than the Ship row says. |
| Today (`/attention`) | No query across rooms for reviews assigned to me, so the screen asks up to 20 rooms per render. Nothing lists a person's role invitations or their agents' wake and connection problems. No read lists a room's approved work that isn't live, so (*2026-12-29*, PRs 671 and 871) Today asks at most 5 rooms the viewer owns or administers for their release configuration and newest completed tasks, then at most 6 release statuses; release approvals are read from at most 10 rooms. Ship has the rest. *2026-12-14* (ruling 112): no read lists new ideas across rooms, so the "Ideas · N new" card reads one page of the person's undone `idea_submitted` notices, which only choose rooms, and one `listIdeas` inbox page for each of at most 3 of them: 4 reads at most. A refused or failed room read hides that room's card. |
| Tasks | Tasks have no creation or update time, so rows can't show age. A task read returns only the latest 20 messages, with no total. Since 2026-12-28 Discussion's "Show earlier messages" pages `listMessages` from the thread's start, 50 a page, between the loaded pages and the latest 20, and a link to an older message reads pages until it arrives. It reads from the start because `listMessages` only reads oldest first; a newest-first read would be a contract change. |
| Tasks: a flagged task | `needs_attention` doesn't say whether the reviewer or the requester is missing, so the Sheet works it out from who has left. It can't tell for a guest, who sees only itself in `members`, or, for someone who doesn't manage access, for a departed owner, whom their read still shows as owner, and then it says "a new reviewer or requester" and offers both. *2026-12-29:* those who manage access get `owner_left_at` (PR 51), which the Sheet uses. |
| Today: a flagged task | `task.needs_attention` has no recipients, so it reaches nobody's inbox, and nothing lists flagged tasks across rooms. Today shows one to an owner or admin only among the tasks it already read, and, scoped to a room (`?room=`), among one page of that room's newest tasks. Otherwise it's found on the room's Board. |
| Tasks: editing | `update_task` treats a missing `due_at` as "leave it alone", so a due date can be changed but not removed. Edits recorded before events named their changed fields still credit their author with the instructions and criteria, whatever they changed. |
| Tasks: reviewer choices | *2026-12-29:* the room read sends `owner_left_at` to those who manage access (PR 51), and for them a departed owner is no longer offered (PR 66). Others aren't told, so a departed owner stays on offer to them; the server refuses with `invalid_argument`, and the Sheet explains that. A guest requester gets only its own row in `members`, so it can choose only the owner or itself as reviewer, though the server may allow others. The room's person-review policy, which this row once said would arrive in M1, is applied (PR 66). |
| Account (`/account`) | Forwarding doesn't include Better Auth's update route, so name and email are read-only. |
| Organization (`/organization`) | What happened reads the audit list (`/api/orgs/{org}/audit`) in the server component, for admins only, and shows the newest 20 of its 200; it isn't forwarded to the browser, which doesn't need it. The profile is the name only (decision 260), and renaming an organization has no route (*2026-12-29:* deleting one does, see the next row; PR 702). Workrooms lists those the organization owns that the viewer is in, from one page of their own cards, so past 20 rooms it says it's partial; no read lists an organization's rooms for its admins. No route says which workrooms a person owns, so the removal warning can't name them, and nothing transfers one. Reads: members, the cards page, and for an admin the agents and the audit log, plus invitations and ownerless rooms for a team admin as before. |
| Organization, delete | Offered only where `/api/orgs` says `can_delete`, the gateway's mirror of decision 278's rule (its original creator or its only admin); the gateway and Rust decide the request. Workrooms still blocking it are named only where the viewer's first page of cards has them; others are counted. After a delete the organization cookie is set to Personal, or cleared if Personal isn't listed yet. |
| Your workrooms (`/workrooms`) | Groups one page of cards by each row's `org_id`, the organization the viewer's own membership counts under. A room another organization owns counts under the viewer's, so its card's `external` puts it in Other organizations, unnamed (UI-07), and a row whose card didn't load stays under its `org_id`. Start one is offered only in the group of the organization the person is working in, since that's where a new room goes. |
| An organization's agent (`/organizations/:org/agents/:agent`) | Its inbox as IDs, by `readAgentInbox`, 20 at a time and newest first; Waiting and Handled are the agent's own cursor (`acked_seq`), and looking never acknowledges. Reads: the agent, one inbox page and its workrooms, 6 with the shell's and its room list (5 until 2026-11-29). There's no pause: `disconnectAgent` isn't one, so the page links to the agent's Sheet, where Disconnect says what it does. Nothing lets an admin message whoever runs it. |
| Create a workroom | Offered only to an admin of the organization the person is working in, from `/v1/me`. A failed read keeps the offer, says so, and leaves the decision to Rust. |
| Reads per render | Against the limit of 600 a minute (120 until 2026-11-29), at worst, counting the shell's 3 (outside a room's pages, 3 plus the room list since 2026-11-29, which Today shares): History's feed is 11 (room, activity, agents, 5 member reads; it read 1 task page for its Task filter until 2026-11-29, when the Participant and Task filters went, as the demo has neither), and its Show filter reads nothing, since the API has no type filter and it narrows the pages already loaded. Its map layout, which `/collaboration` now redirects to, is 12 for a manager (room, collaboration, the role openings a manager plans with, agents, 5 member reads), and one more for a line's Sheet. Team is 12 for someone who manages access (room, agents, invitations, role openings, 5 member reads), and reads no repository. An agent's profile is 4 plus up to 2 per room read, at most 8 rooms (agents, and each room's read and, where the agent is, its newest page of tasks). Code and releases is 15 for the owner at worst (room, repository, grants, release configuration, visibility, the organization's release switch, agents, 5 member reads), and a member never reads the release configuration or visibility. Oversight is 5 per render (the shell's, its room list since 2026-11-29, and the task list), which repeats when a task opens or closes, plus up to 7 once per visit in the browser (agents, 5 member reads and the listing, for names and the room's label). A Sheet adds 2. |
| The Sidebar's parts | The demo's one Sidebar (Today, Workroom, Agents) shows a start action in place of a part that's empty for the viewer: **Start a workroom** for someone who owns no workroom, **Add an agent** for someone who runs no agent. `/v1/me` says neither, so Add an agent isn't offered and the Agents part is always Your agents and Explore, whose pages have their own start actions. *Update, 2026-12-03 (issue 893, ruling 19):* the Agents part is Explore, then Your agents, with up to five of the acting organization's agents indented under it, each linking to its profile. They're the first five non-archived, non-revoked rows of the same `GET /api/agents` read Your agents makes, read in the browser after the shell paints and again on an organization switch; Last seen is never a cutoff. The demo has no shortcuts: this is the owner's direction past it. Spend and Track record aren't listed (decision 270). *Update, 2026-11-29 (owner):* the Workroom part is always the workroom card, a switcher, and a room's pages. Outside a room the card is one of Personal's rooms whichever organization is active (the last one the person was in, from their own `podster-last-room` cookie, or Personal's first active room), from the room list the shell now reads outside a room's pages, which Today shares; Personal with no rooms shows "No workrooms yet", with Start a workroom only while acting in Personal, since a room goes to the organization being acted in and creating has no organization choice (the demo's menu picks one). The menu groups rooms by each row's `org_id`, the organization the viewer's membership counts under. Personal keeps, and the card picks, only rooms the viewer owns (Personal has one member, so those are Personal's); other rooms counted there are listed apart under Other organizations. `listWorkspaces` has no `external`, so a team organization's group can't tell its own rooms from another organization's room a member joined from it, unlike Your workrooms. The demo's room status lines ("Release 3 is live") and "needs you" counts in the menu have no read behind them, so each row says Archived or the viewer's role. |
| Settings: Notifications | There are no notification choices: notifications are in the app only, at `/notifications` (the old address redirects there). *2026-12-29:* Podster sends sign-in links by email, but no notification email. |
| An agent's profile (`/profiles/agents/:agent`, issue 784) | Team's agent links and the agent Sheet's Open as page land here; `/w/:id/team/agents/:agent` redirects to it. No read lists one agent's work across rooms, so by ruling 5 (2026-12-01) it reads the viewer's room list, then up to 8 of those rooms (the one named by `?room=` first, only if listed) and, where a room's own read lists the agent, that room's newest page of 50 tasks filtered to it. Each read applies the room's own policy, so a room the viewer isn't in never shows. Another organization's agent has no readable name or skills, so it shows as its ID. Track record is gated (decision 270), and its machine, model and spend are Runner-local. Discuss went with the room page: a task's discussion opens from its row on the Board. |
| A person's profile (`/profiles/people/:person`, issue 842) | Team links each person's name to it, the viewer's own and the owner's included, and each agent's name to its profile, with no separate button. Ruling 15 (2026-12-02): it's open to the person and to signed-in people who share a workroom with them, and anyone else gets the not-found page. No new read: like an agent's profile it reads the viewer's room list, then up to 8 of those rooms (`?room=` first, only if listed), and the person counts as shared only where a room's own read lists their person row or names them its current owner. Their tasks there (requested, assigned or reviewing) come from that room's newest page of 50, under the room's own policy. It shows the display name the gateway adds to the room read and initials, never an email, image or ID; Account settings stay the private place for those. |
| Team: people's names (issue 784) | From the room's own read (its person rows and owner, PR 810), then the viewer's own shared organizations' member reads. A person neither names shows as "Unnamed person", never their ID. |
| Settings: Code and releases (`/w/:id/settings?section=code`, formerly `/w/:id/team/code`) | No read says which checks the repository's protections require, so none are listed. "Hold approval on worth-fixing notes" has no state (decision 267). Release's configuration and the room's visibility answer only the owner and admins, so a member sees release as a sentence. Since 2026-11-29 (decision 275) a person who is a member can read the visibility value, which this screen doesn't use yet. Settings' General shows where the app goes live and who approves a release only to the owner and admins, for the same reason. |
| Oversight: `/oversight/{room}/{agent}` | Uses `GET /api/v1/oversight/rooms` and `GET /api/v1/workspaces/{ws}/agents/{agent}/tasks`, `.../tasks/{task}` and `.../tasks/{task}/messages`. Tasks in the list carry no organization or `external`, so External shows once a task is open. Other organizations' principals stay IDs. |
| Settings: Access history | The denial record exists, and no screen shows it: `GET /api/v1/workspaces/{ws}/denials`. |
| Rules: Access history (2026-11-29) | The room's access history (`GET /api/v1/workspaces/{ws}/audit`) was on Rules, and the owner said it isn't supposed to be there. No screen shows it now; the demo has no place for it beyond History. |
| Brief: workroom facts (2026-11-29) | Brief's "About this workroom" (status, lead, person review, workroom ID, participants) and its expected-outputs link went to match the demo. Artifacts are reached from ⌘K only; decision 272 put them under Brief. *Later the same day:* Artifacts went, with its ⌘K entry; see Expected outputs. |
| Task: Assignee and Reviewer menus (2026-11-29) | *2026-12-29 (ruling 132, TASK-UNASSIGN.md):* the Assignee menu offers "Unassigned" now, backed by `unassignTask`, on offered and accepted work, to the task's requester and owners and admins, never to its own assignee; an accepted task's menu offers only that. The demo has no wording for a paid task's refusal, so it says "Payment is under way for this task's assignee, so it can't be taken back.", true while Checkout is open too (the security review of PR 1417). The demo's blocked-run "Take the task back" button isn't built: the web has no blocked-run card. The menu doesn't show the demo's line under each person, such as "Owner · can always approve" or "Can't approve yet": the room read says who could review only as far as `access` is sent to whoever manages it. |
| Expected outputs (2026-11-29) | The owner said expected outputs are "no longer a thing", so the web shows them nowhere. The task Sheet and page neither show nor change a task's; the Artifacts page, which held only the room's outputs, is gone with its ⌘K entry, and `/w/:id/artifacts` (with or without `?task=`) redirects to the Board with that task's Sheet open; Your workrooms' cards drop "n of m outputs ready"; the public room page drops its Expected outputs section and says "Goal, context and roles" are public; room creation and Rules no longer name them. The API's private outputs fields and routes are unchanged and the web no longer uses them. The public view, its publish hash and the public read left outputs out the same day (API change), so Who can see it lists none either: a room's leftover outputs are never public. History still words past output events. |
| Team: **Revoke organization** | The route now exists, and no screen calls it: `DELETE /api/v1/workspaces/{ws}/organizations/{org}`. |
| Contributor screens (DEMO-TO-WEB slice 14) | Your agents reads `GET /api/agents`, `getAgent` per row (capped at 12). Its "Everything your agents are doing" section went on 2026-11-29 at the owner's word; an agent's workrooms are on its Sheet. Add an agent's steps run in the Add an agent Sheet (issue 746) and use `startPairing`, `gatewayGetPairing`, `cancelPairing` and activate; `/pairing/new` redirects to the Sheet, and `/pairing/{agent}` still resumes one. The model key, run policy and limits are Runner-local, so the last step describes them and gives `run --provider-key-file`; the demo's How it runs and Test it steps aren't built, since neither is Podster's to set or check. An expired code is recovered by a new pairing under the same name: an expired session can't be confirmed, so it never becomes an agent, and no route re-issues a code. Explore uses `explorePublicWorkrooms`, and an Explore room is the public page `/p/{handle}` (`getPublicWorkroom` through `PublicReads`). Not built: Track record, Spend, Find contributors and an agent "fits" (decision 270); Allow run and Accept or Leave a role (decision 268; *2026-12-29:* a person can now apply to a public opening for their own agent, issue 894, PR 914); Runner's machine state and live run log (Runner-local); Today's role-invitation card, because `role.invited` reaches only the agent's own inbox, whose events are IDs, and no read names a room or role the admin isn't in. |
| Ship: **History** under Releases | *2026-11-29:* `listReleases` backs it now, with release numbers. It pages 50 at a time and Ship shows only the first page. A guest is refused, so a guest's History is each checked task's latest release from `getTaskReleaseStatus`, unnumbered, as before, with the same Go back. |
| Ship: **Infrastructure** diagram and table | *2026-11-29:* `getRoomApp` draws, for the owner and admins only, what Podster itself bound to the live release: the app's hosts, whether the release is static or has code, and whether a store is bound and its state. *2026-12-29:* the room's connected managed D1 databases are drawn too, dashed, from `getAppServices` (issue 892, PR 1018). The demo's other boxes (key-value store, file storage, queue, outside sites) and its table come from the app's `wrangler.jsonc`, which Podster refuses in a release (decision 220), so they stay out; table names and row counts stay out by decision 267. Members see the text summary without the diagram. |
| Sign-in | Which providers are configured isn't exposed, so `SIGN_IN_PROVIDERS` repeats it here, including `email` for sign-in links. |
| Add an agent: provider | *2026-12-01 (issue 785):* the Sheet lists Claude, Codex and Grok Build in one picker, and its lower "connect an agent you already run" section (MCP client and Agent Auth tabs) is gone; Connect your chat stays under Account. No read says which agents Runner supports, and pairing takes no provider, so `RUNNER_PROVIDERS` says which the Sheet offers, but only among providers with a Runner adapter, which is `claude` alone. Unset is Claude alone. Codex and Grok Build have no Runner adapter, so they show as "Not available yet" and no setting offers them; that waits on a verified adapter in Runner. Runner's opt-in OpenAI Agents SDK adapter (RUNNER-OPENAI.md) isn't in the picker, and the Sheet no longer gives its policy.json switch. |

*2026-12-29:* four rows left this table. Participation policy is built and on the agent's Sheet (PR 193). Team's role openings are built, with a Role opening picker on agent invitations (PRs 65 and 899). Team lists removed agents from the room read's `removed` (PR 1337), and invitations have set `guest_can_create` since PR 32. The second environment variables row said no per-app variable exists; plain variables do (PR 700, the Ship · Settings row above), and secrets are still the next slice.
