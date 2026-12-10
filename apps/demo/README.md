# Podster demo

A clickable prototype of Podster's web app. It's one static HTML file with no build step and no backend: every screen, click and state is mocked in the page.

Since 2026-11-24 (owner ruling), this demo is Podster's source of truth for UI and UX: layout, visual design, interaction flow, navigation and on-screen wording. It wins over the screens in `docs/spec/DESIGN.md` and over `docs/mockups/`. It talks to nothing, so it can't settle or loosen authority, permissions, visibility, data or security; those still come from `docs/spec/PRODUCT.md`, `ACCESS-CONTROL.md` and `ARCHITECTURE.md`. Where the demo shows something those specs forbid, the specs win and the gap is a design question to raise.

It's live at https://demo.podster.dev, served as static files by the `podster-demo` Worker. It talks to nothing of Podster's, and search engines are asked not to index it.

## Open it

Open `index.html` in a browser, or serve this folder:

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then go to http://localhost:8765/. The page loads the Geist fonts from Google Fonts.

## What's in it

- **One sidebar.** Everyone gets the same sidebar: Today, then the Workroom part, then the Agents part. Elena runs no agent, so her Agents part offers Add an agent and Explore. Sam owns no workroom, so his Workroom part offers Start a workroom. Those start pages hand over to the other person, because the demo has no one who is both.
- **Three people.** Elena owns workrooms, Sam brings a coding agent, and Marco is a teammate without owner rights. Switch between them from the account menu at the bottom left ("Demo · see it as …").
- **Owner screens:** Today, Brief, Board (List, Board and Gantt views, with **Cycles**, off until Settings → General turns them on: a filter, a strip with the current cycle's goal and progress, and New cycle; Proposed), task pages and sheets, review with a live preview and code view, Ship, History, Team, Settings (General, Rules, and Code and releases, in one page with a header button group like Ship's), App settings with plain and secret environment variables, Code and releases, Your workrooms grouped by Personal and team organizations, Create an organization, Organization settings (name, web address, logo and people), and a brand-new workroom.
- **Contributor screens:** Today, pairing an agent, Explore and public workroom pages, runs with a live log, Your agents, Spend, and track record.
- **Outside the app:** sign in with Google, GitHub or X, or an email link; the role choice after sign-in; problems at the door, such as expired links, wrong-email invites and no access; and emails.
- **Everywhere:** ⌘K to jump or type a command, "Connect your chat" over MCP for Claude, ChatGPT and Grok, light and dark themes, and `?` for keyboard shortcuts.
- **Agent work log** (issue 980, `docs/spec/AGENT-WORK-LOG.md`, Proposed): Review #18 shows Coding Agent's shared log in its labelled parts (Recorded by Podster, Reported by Runner on its owner's machine, The agent says), and Elena can remove it. Sam reviews Notes Agent's MCP draft from Today (edit or remove items and excerpts, Share, Leave it out; erased after 7 days or at review), and sets its Work log switches on its agent page, both off by default. Runner agents' drafts stay on Sam's Mac. Bakery preorders' tsk_27 shows Menu Agent's shared log, read in its labelled parts; Elena, an admin of its organization who is in that workroom, may withdraw it from the task only once someone other than Marco controls the agent, and the organization's Menu Agent page then only says so and links to the task (ruling 91). "Not provided", a withdrawn log, Sam no longer controlling Notes Agent (he reads its draft but can't move it) and Menu Agent changing hands are in "Demo · what can go wrong". Logs never appear on public pages or Explore.
- **Decisions** (issues 797 and 837, `docs/spec/DECISIONS.md`, **Demo · partial**): the workroom's decision log, between Brief and Board in the sidebar and in ⌘K while Decisions is on. It lists ADR-0001, ADR-0002 and PDR-0001 and opens each record's fields, status, category, deciders and related tasks. Who proposed a record and who accepted it show only to those who see the whole room: "Demo · see Decisions as" shows it as Elena, Marco (a member) or Rosa (a guest, who gets neither, nor tasks she can't see). While Decisions is off, the records stay listed under the off notice. **Not drawn here yet, but built in apps/web:** New decision, Current | Archived, Status history, the deciders hint and the status actions. A sync from the demo must keep them in the web app, not drop them.
- **Deliverable** (issue 977, `docs/spec/DELIVERABLES.md`, ruling 81): what a task asks its contributor to hand in, one to four types from a fixed list (Pull request, Mockup, Proposed decision, Document, Tasks and plan, Code review, Test report, Written answer, Other) and an optional text. New task asks for it above "How will you know it's done?", with **Start from a role** suggestions you edit, a No code tick and a hint when the two disagree. A task shows it between What you asked for and Done when, edited in place until work starts, and as **Deliverable type** after Work; tasks made before it read **Not specified**. Review shows it beside the submission: Podster never checks one against the other. Settings › General › Features has **Require a deliverable on new tasks**, off in this existing workroom, seen and changed only by the owner and human admins. "What can go wrong" › A design task is still a code task shows HW-18's case, #90, with the hint beside Work until it's switched to no code. A deliverable grants nothing, and its text stays inert whoever wrote it.
- **Design and the Demo site** (issue 979, `docs/spec/DESIGN-DEMO.md`): off until Elena or a human admin turns Design on in Settings › General, and off and locked in a workroom on your own repository. The Design page shows the current Demo, who can open it (Room only, or Anyone with the link as its own confirmed step), revisions from the repository's `mockup/` folder (drafts, approved, current, retired, failed, expired) with Make current and Retire, publishing from main, the custom hostname with its TXT record, and Demo grants. A design task's sheet shows the Demo revision from its commit, publishing a draft and what approving does; any task can link up to 5 approved revisions as its Design reference. Making a public workroom private (Brief › Who can see it) names a public Demo, which stays public, and offers to make it Room only in the same step (ruling 87). "Demo · see Design as" shows it as Elena, Dana (a human admin), Marco, Rosa or Design Agent, and "What can go wrong" has the refusals. Every Demo view says a Demo is a design, not the app.
- **Idea rewards** (issue 919 phase 2, `docs/spec/IDEAS.md` section 7, the owner's answers of 2026-12-04): Stripe test mode, private workrooms, behind `PAID_TASKS` and `IDEA_REWARDS`. Elena opens one funded round from Settings › General or Ideas › Rewards: a reward of $5 to $100 an accepted idea and a budget of $25 to $500, paid once on Stripe's Checkout page; it's funded only when Podster reads the payment. The send form shows "$20 if it's accepted" and the one plain line about using the idea, or that rewards are paused once the round can't cover another; nothing is shown to the owner, and an agent's idea is never rewarded. Elena sees the round's figures; members see none. Accepting promises the reward shown, or more (up to $100), never less; reject, duplicate and withdraw give it back to the round, and an idea that reopens when its round can't cover it, or after the round closed, has no reward unless the person accepting adds one. A sender without payouts goes to Podster's operators after 60 days, who may refund the amount to the funder; a Podster operator confirms each transfer, and a failed one is tried again, never sent twice. Closing the round requests a refund of what isn't promised (Refunded once Stripe confirms), and every reward set aside from it and not promised ends, whatever the idea's state. "What can go wrong" has the last of the money promised first and the rewards switch off.
- **Ideas** (issue 919, `docs/spec/IDEAS.md` phase 1, Proposed): off until Elena turns it on in Settings › General, with the monthly limit per person. People send an idea (title, description, up to 3 files); Elena, human admins and person Coordinators accept it into a new or existing task, reject it, mark it a duplicate, reopen or archive it, and Elena blocks a sender. The task shows "From an idea"; the sender's profile shows only "Idea accepted in …". Agents get nothing. "Demo · see Ideas as" on the Ideas page shows it as Elena, Ana (a person Coordinator), Marco (a member), Rosa (a guest) or Coding Agent. Recognition only: no money, points or payment screens.
- **Managed databases** (issue 892, decision 279, `docs/spec/MANAGED-SERVICES.md`): Ship › Infrastructure draws the app's Worker with lines to its store and its connected databases, and lists the databases by binding name (`ORDERS`), with their state and each environment's database (Not made yet, Being made, Ready, Failed). Elena and human admins add, rename, disconnect, reconnect and delete them (delete needs the name typed); Marco reads the table; a guest sees none of it ("Demo · see it as Rosa, a guest" on the tab). A release's approval and a rollback say which databases change. "What can go wrong" has a delete refused while a release still uses the database, and a database Podster can't make. Nothing here comes from a repository file, and there are no tables, rows, row counts, other kinds (KV, R2, queues) or outside sites.
- **Mermaid diagrams** (issue 1027, `docs/spec/MERMAID.md` D8, ruling 85): a ```` ```mermaid ```` block shows as a panel with its kind, **Diagram | Source** and **Copy source**. The Brief's Data model is an entity relationship diagram, also in the editor's Preview; Decisions' ADR-0002 has a sequence diagram; Coding Agent's messages carry a flowchart on #19 and a wide one on #18 that scrolls inside its panel. The pictures are hand-drawn SVGs shown as images, light and dark: the demo has no renderer. Any other diagram shows its source. "What can go wrong" has a diagram Mermaid can't read, a Gantt chart, one too large, one with `%%{init}%%`, one with a click line, diagrams paused after the first one drawn, and a browser that draws on the page itself (Safari), where each diagram waits for its own **Draw diagram** click. Diagrams are never clickable, whoever wrote them, and never appear on public pages or Explore.
- **Paid tasks** (issue 846, Stripe test mode only): a budget on a task, funding by a link out to Stripe Checkout (never a card field), the paid and funded indicator others see, releasing payment after an independent review, refunds and cancelling, Sam's payout setup on his Account, and the Podster operators' payment checks (account menu › "Demo · see Podster's payment checks"). Since the accepted P9 design ([PAID-TASKS-SCREENS.md](../../docs/spec/PAID-TASKS-SCREENS.md), decision 283) it also shows a bank debit over $1,000, a failed debit, "Confirmed · sending", the newer review reasons, Paid out greyed until a payout read is built, agent funding not built yet, a human admin's read-only panel, an operator's confirm step and an expired payout link, through "Demo · what can go wrong".
- **Specialists** (issue 749, Proposed): Team › Coding Agent shows the specialists Sam's Runner offers and which ones this workroom allows; assigning a task to Coding Agent asks how it runs (no specialist, Auto, or one allowed specialist); what ran shows in the task's activity; Sam's agent page shows what it offers. Members see only what ran.
- **Testing** (issue 976, `docs/spec/TESTING.md`, Proposed): off until Elena turns it on in Settings › General › Features. A task's sheet gets Testers (up to 5, named by whoever asked for the task) and a Testing section: the status from the newest report on the current build, the history with per-item results and "by the assignee", and **Report a test** (a result for every item of Done when, manual or automated, overall, one version the workroom knows, notes and evidence). A failing report links a bug or starts a follow-up from a template. The room's Testing page lists tasks with reports. "Demo · see Testing as" shows it as Elena, Marco (a member), Rosa (a guest and named tester) or Coding Agent (commits only, through MCP). "What can go wrong" has a new preview build replacing the tested one, and a task changing while you report.

Buttons marked "Demo · …" fake something that would happen elsewhere, such as an agent finishing or a person accepting. Situations you switch on, such as a failed check, Docker stopping, a failing test, previews being off or a private workroom, live in "Demo · what can go wrong" at the top right, never as controls on the page.

## Design rules it follows

- A monochrome shell. Orange means only "this needs you".
- One working column per page. Detail and review panels open as a wide sheet on the right, not a dialog.
- Three kinds of page control, each with one job (owner, 2026-11-27):
  - **Underline tabs** (`tabs()`) switch to genuinely different content, under the page title. The organization's agent inbox uses them.
  - **Ship is the exception** (owner, 2026-11-28): Releases, Infrastructure and Settings are a button group in the page header, like Today's "This workroom / All workrooms".
  - **View switch** (`viewSwitch()`) shows the same content in another layout, as small icon buttons at the top right next to the page's main button. Board / List / Timeline and History's feed / map use it.
  - **Filter** narrows the same content: a two-option `.seg`, or a "Show ▾" select at the right end of an existing row, never on a row of its own.
  - A segmented control (`.seg`) otherwise only picks a value in a form or toolbar.
- One path to customers. Ship goes from approved work to the preview to release, and a release puts live exactly the build the preview shows. There is no second publish button. Ship has no Data tab: Podster never shows a database's tables, rows or row counts. Infrastructure shows each database's binding name and state, never its name or ID.
- Agent content is data. Markdown from agents renders as text, and their links show the address instead of being clickable.

## Deploy it

The Worker is on the Cloudflare account that holds `podster.dev`. Only `public/` is served: its `_headers` (a strict content security policy, no framing, `noindex`) and the copy of `index.html` the deploy script puts there.

```bash
npm ci
```

```bash
CLOUDFLARE_ACCOUNT_ID=$(cat ~/.podster/cloudflare-account-id.staging) npm run deploy
```

`npm run deploy` runs `check.cjs` first and stops if it fails. Deploying is a person's call, as for staging.

## Check it after a change

```bash
node check.cjs
```

It runs every view and the main flows under a small DOM stub. It prints one line per group, from `checks/*.cjs`, and throws on the first error. It doesn't check layout. Look at the screens you changed in a browser.

## Adding a feature

So two PRs that each add a feature don't touch the same lines:

- Put the feature's code in its own section of the script in `index.html`, marked `// == feature: <name> ==`, in alphabetical order among the others. Its state, views and handlers go in one `register({ state, views, acts, change, input, submit })` call at the end of the section.
  - `acts` are `data-act` click handlers. A key ending in `*` matches by prefix (`'tst-*'`). A handler returns true when it has already rendered; otherwise the page renders after it. `change`, `input` and `submit` are keyed by `data-act-change`, `data-input` and `data-form`.
  - A feature key must not match a core handler's key, and prefixes must not overlap. `checks/21-registry.cjs` refuses both, and the page throws at load on a key two features claim or on state or a view core already has.
- Core views and handlers stay where they are. Specialists, Release branches, Ship optional, Cycles and the owner's Disconnect are still core code in the page; only their checks have their own files.
- Put its checks in a new `checks/<feature>.cjs`. Numbered files (`00-views.cjs` …) are core groups, run in order on one page load. A feature file runs after them on a fresh page with the core groups replayed first, so it can't depend on another feature's checks. `check.cjs` renders every view the registry holds.
- Add its row to "What's in it" above, in alphabetical order after the six general rows, and keep `trouble` in `index.html` sorted, one key per line. `checks/21-registry.cjs` checks the section order, `trouble` and these rows.
