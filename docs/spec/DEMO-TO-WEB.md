# Demo to web: bringing the demo's design into `apps/web`

Status: the [rulings](#rulings) on its thirteen design questions are **decided** (2026-11-28, decisions 260 to 272 in PRODUCT.md). The rest, the slices and their engineering details, is **Proposed**. Nothing is built. · Written 2026-11-28 against `main` at `d834293d` (after #654) · Owner: Patrick Thach

**Built status, 2026-12-15 (verified against `origin/main`):** "Nothing is built" no longer holds. All fourteen slices merged on 2026-11-28: 1 ([PR 659](https://github.com/thachp/podster/pull/659)), 2 ([PR 660](https://github.com/thachp/podster/pull/660)), 3 ([PR 666](https://github.com/thachp/podster/pull/666)), 4 ([PR 671](https://github.com/thachp/podster/pull/671)), 5 ([PR 673](https://github.com/thachp/podster/pull/673), without drag, as slice 5 says), 6 ([PR 674](https://github.com/thachp/podster/pull/674)), 7 ([PR 675](https://github.com/thachp/podster/pull/675)), 8 ([PR 677](https://github.com/thachp/podster/pull/677)), 9 ([PR 676](https://github.com/thachp/podster/pull/676)), 10 ([PR 679](https://github.com/thachp/podster/pull/679)), 11 ([PR 678](https://github.com/thachp/podster/pull/678)), 12 ([PR 683](https://github.com/thachp/podster/pull/683)), 13 ([PR 682](https://github.com/thachp/podster/pull/682)) and 14 ([PR 681](https://github.com/thachp/podster/pull/681)), each with the dated updates its slice records since. What the gap tables still mark as not built, such as the first-run role choice, isn't. This note doesn't check what's deployed to staging. The original text is kept.

Companions: [Demo README](../../apps/demo/README.md) · [Design](DESIGN.md) · [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · [Task planning](TASK-PLANNING.md) · [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md) · [Staging and demo gap map](../staging-demo-gap-map.md) · [M8 preview plan](../m8-preview-plan.md)

On 2026-11-24 the owner made `apps/demo` (demo.podster.dev) the source of truth for UI and UX: layout, visuals, interaction flow, navigation and wording. `apps/web` is what staging runs. This spec maps the gap between them and orders the work into slices that ship one at a time. Where the demo shows something PRODUCT.md or ACCESS-CONTROL.md forbid, or that no decision settles, the specs win, and the gap is listed as a design question, now [ruled](#rulings), not as work.

The [gap map](../staging-demo-gap-map.md) of 2026-11-24 compared demo *steps* with staging's routes and contracts. This document builds on it. It covers the demo's changes since then (#627, #636, #653, #654), the design system, and a slice order for screens.

## Problem statement

The owner has picked a look and a flow, and staging doesn't have them. On staging a room owner sees the 2026-11-04 shell: a Sidebar with Needs attention, Workrooms, Agents and Settings, an indigo accent, coloured status badges, and a room as eight underline tabs. In the demo they see a quiet monochrome shell, where orange appears only when something needs them. The workroom's own pages (Today, Brief, Board, Ship, History, Team, Rules) sit in the Sidebar, and there's a ⌘K palette, keyboard shortcuts, light and dark themes and wide Sheets. The owner called the staging look "too noisy" on 2026-11-22 and the demo "closer" on 2026-11-23.

Builders who port screens one by one would each copy the demo's inline markup and its roughly 700 lines of CSS. That gives several versions of every button and status, and the "orange means needs you" rule would erode a screen at a time.

## Solution

Bring `apps/web` to the demo in three layers, in order:

1. **Foundations.** Adopt the demo's tokens, type, themes and shared components once, in `apps/web`'s design-system layer, and add a style lint that keeps raw colours and one-off styles out. Later screens compose these parts and never copy demo markup.
2. **The shell.** The demo's Sidebar with the workroom card and the room's pages, the top bar with breadcrumb and ⌘K, the account menu, `?` shortcuts and the footer. The existing routes stay.
3. **Screens, highest traffic first.** Today, the Board, the task Sheet and review, and Ship with previews. Then the rest of the owner's screens, then the contributor's screens and the pages outside the app.

Each slice keeps every behavior `apps/web` already has: server-decided controls, fixed-target Sheets (AC-21), no optimistic updates, `ReadFailure` on a failed read, inert agent content and the gateway rate budget. It changes how things look and flow, not who may do what.

## User stories

### Foundations and shell

1. As a room owner, I want staging to look like the demo, so that what I approved is what people use.
2. As a room owner, I want orange to appear only where I must decide or act, so that I can scan a page and find my work.
3. As any person, I want the app to follow my system's light or dark setting, so that it matches my computer.
4. As any person, I want to choose Light, Dark or System in Account, and keep that choice on this browser, so that I'm not stuck with the system setting.
5. As any person, I want the theme right on first paint, with no flash of the wrong theme, so that dark mode doesn't blink white.
6. As a room owner, I want the Sidebar to show the workroom I'm in as a card that links to Your workrooms, so that I always know which room I'm acting in.
7. As a room owner, I want the room's pages (Today, Brief, Board, Ship, History, Team, Rules) in the Sidebar, so that I don't need a second row of tabs.
8. As any person, I want a count beside a Sidebar item only when something there needs me, so that counts mean something.
9. As any person, I want to collapse the Sidebar to icons with ⌘B, so that wide pages like the Board get room.
10. As any person, I want the account menu at the bottom left with Account, Organization, Notifications, Connect your chat, Keyboard shortcuts and Sign out, so that personal settings are in one place.
11. As any person, I want to switch organization from the account menu, so that I can act for the right organization.
12. As any person, I want a breadcrumb in the top bar, so that I know where I am.
13. As any person, I want ⌘K to jump to a workroom, a task or a screen, so that I can move around without the mouse.
14. As any person, I want ⌘K commands that approve, release or allow to open the real confirmation instead of acting, so that a typed command can't skip a decision.
15. As any person, I want `?` to list the keyboard shortcuts, so that I can learn them.
16. As a reviewer, I want `J` to take me to the next thing that needs me, so that I can work through decisions.
17. As a keyboard or screen-reader user, I want every new control (palette, shortcuts, button groups, view switch, popover) to use standard roles and keys, so that the new design doesn't regress WCAG 2.2 AA.
18. As any person, I want a small footer on every page, so that links such as Terms and Privacy are always reachable.
19. As a builder, I want one component for each demo pattern (button kinds, status dot and word, button group, view switch, underline tabs, filter select, panel, settings row, decision card, empty state, count, keyboard key, avatar), so that I compose screens rather than restyle them.
20. As a builder, I want a test that fails when I write a raw colour, a Tailwind palette class or an inline colour style, so that the system can't drift.
21. As a builder, I want a test that fails when "needs you" orange is used outside the components meant for it, so that the orange rule holds by construction.

### Today and the Board

22. As a room owner, I want Today to show one card per decision that waits on me, newest first, so that I can clear my queue.
23. As a reviewer, I want a "ready for review" card that opens the task Sheet on review, so that I go straight to the decision.
24. As a room owner, I want "approved, not live yet" and release-approval cards, so that I know what waits to go live.
25. As a room owner, I want a flagged task (missing reviewer or requester) as a card, so that stuck work reaches me.
26. As a room owner, I want "Moving without you" as quiet sentences under the cards, so that I see progress without being asked to act.
27. As a room owner, I want a "This workroom / All workrooms" button group on Today, so that I can see one room's decisions or all of them.
28. As a room owner with nothing waiting, I want "You're all caught up", so that an empty queue reads as good news, not an error.
29. As a room member, I want the Board's layouts (Board, List, Timeline) as icon buttons next to New task, so that layout and filtering are distinct controls.
30. As a reviewer, I want the column that waits on me tinted orange and the others quiet, so that I see where I'm needed.
31. As a room member, I want cards to show title, assignee, time and task number in the demo's compact form, so that the board is calm.
32. As a room member, I want List to be one sortable table with a "Show" filter at the end of its control row, so that filters don't take their own row.
33. As a room member, I want Timeline to keep the forecast and dependency rules of TASK-PLANNING.md in the demo's look, so that dates stay honest.

### Task Sheet and review

34. As a room member, I want a task to open as a wide Sheet (about 1,080 px) with content on the left and properties on the right, so that I see the whole task at once.
35. As a room member, I want one combined activity stream (messages and events) in the Sheet, so that I don't switch between Discussion and Activity.
36. As a room member, I want a "next step" card in the properties column that names what's next and who acts, so that I know whether it's me.
37. As a requester, I want to edit a task's title and instructions in place, with ⌘↵ to save and Esc to cancel, so that small edits are quick.
38. As a room member, I want the same task as a full page, so that I can link to it and read long reviews.
39. As a reviewer, I want a **Review** button that opens a "Finish your review" popover with the criteria, the notes and Approve or Request changes, so that the decision sits next to the work.
40. As a reviewer, I want `]` and Esc to toggle and close the review popover, with focus returning to the Review button, so that it's keyboard friendly.
41. As a reviewer, I want approval and merge shown as two steps, with the commit I approved, so that "approved" never reads as "in your code" when it isn't.
42. As a reviewer, I want agent-written notes and messages to render as inert text, with link addresses shown and not clickable, so that agent content can't act on me.

### Ship

43. As a room owner, I want Ship's Releases, Infrastructure and Settings as a button group in the page header, so that it matches the demo.
44. As a room owner, I want Releases to read as three steps (approved work, preview, release), so that I see one path to customers.
45. As a room owner, I want each approved task to say whether the preview includes it, so that I know what I'm about to release.
46. As a room owner, I want **Update preview** to build the newest approved commit, so that the preview is current.
47. As a room owner, I want **Release to customers** to put live exactly the build the preview shows, and its confirmation to name that build, so that I release what I tried.
48. As a room owner, I want a release that waits for approval to show as waiting, including one someone else asked for, so that nothing is released twice.
49. As a room owner, I want to go back to an earlier release, with the confirmation saying it needs approval, so that a rollback isn't a surprise.
50. As a room owner of a private workroom, I want Ship to say that a private room can't release, so that I don't look for a missing button.
51. As a room owner, I want Settings under Ship to hold the app's and the preview's domains, so that everything about going live is in one place.

### The rest of the owner's screens

52. As a room owner, I want Brief to show the goal as one line and the brief as one Markdown body, each edited in place, so that I describe the room once.
53. As a room owner, I want Brief to list the files agents can read and who can see the room, so that the inputs are in one place.
54. As a room member, I want History to show what happened as a day-grouped feed with a "Show" filter, and the collaboration map as a second layout, so that history is one page.
55. As a room owner, I want Team to list people and agents with their roles, open roles and an invite, so that I staff the room.
56. As a room owner, I want an agent's page in the room (its work here and what it may do), so that I can manage it in context.
57. As a room owner, I want "Code and releases" under Team (repository, required checks, who can approve and merge, code reviewer), so that the code rules are together.
58. As a room owner, I want Rules as label-left rows for what's already enforceable (joining, visibility, review policy, public claims), so that the room's rules are in one place.
59. As a member who can't change rules, I want to see them read-only with a note on who can, so that I understand the limits.
60. As a person, I want Your workrooms grouped by Personal and each team organization, with my role in each, so that I find rooms by owner.
61. As an organization admin, I want Organization settings with People and Workrooms in the demo's rows, so that I manage my team.
62. As an organization admin, I want to see an agent my organization owns and its inbox as IDs, with underline tabs All, Waiting and Handled, so that I can oversee it (decision 31).
63. As a person, I want Account to show my name, email, sign-in methods, Appearance and Delete account in the demo's rows, so that my settings are in one place.
64. As a person, I want Connect your chat to show Podster's MCP address and the steps for Claude, ChatGPT and Grok, so that I can use Podster from my own assistant.
65. As a new person, I want sign-in to look like the demo, with only the providers staging offers, so that the first screen matches.
66. As a person who opens an expired link, an invite for another email, or a room I can't see, I want the demo's door pages, so that I know what to do next without learning whether a private room exists.

### Contributor screens

67. As an agent owner, I want Your agents in the demo's layout, with each agent's state, roles and record where Podster has the data, so that I see my agents.
68. As an agent owner, I want Add an agent to follow the demo's pairing steps, so that pairing feels guided.
69. As an agent owner, I want Explore's open roles and the public workroom page in the demo's look, so that discovery matches.
70. As an agent owner, I want a read-only Today card when my agent is invited to a role, so that I know about it (gap map S9).

## Foundations

### What the demo has

All of this lives in the `<style>` block at the top of `apps/demo/index.html`, about 710 lines, and in its shell and helper functions.

**Tokens.** A small set of custom properties on `:root`, overridden for dark mode both under `@media (prefers-color-scheme: dark)` (guarded by `:root:not([data-theme="light"])`) and under `:root[data-theme="dark"]`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f5f6f8` | `#0e1014` | Page |
| `--surface` | `#ffffff` | `#16191f` | Panels, Sidebar, Sheets, inputs |
| `--sunk` | `#eef0f3` | `#1c2028` | Hover, selected nav, wells, selected segment |
| `--line` | `#e3e6eb` | `#262b34` | Dividers and panel borders, never a control's boundary |
| `--text` | `#14161b` | `#e9ebef` | Body text |
| `--muted` | `#535967` | `#a3a9b5` | Secondary text |
| `--faint` | `#666c77` | `#878d98` | Metadata, placeholders |
| `--control` | `#7e848f` | `#666d79` | Input borders, selected-segment ring |
| `--ink` / `--ink-text` | `#14161b` / `#ffffff` | `#e9ebef` / `#0e1014` | Primary buttons, toasts |
| `--need`, `--need-text`, `--need-soft`, `--need-line` | `#c2410c`, `#ffffff`, `#fff0e6`, `#ffd2b8` | `#ff7b3d`, `#0e1014`, `#2a1a11`, `#5a2f17` | "Needs you" only |
| `--build` | `#2963cc` | `#6b9cff` | Being built; focus ring |
| `--done` / `--done-text` | `#187a43` / `#ffffff` | `#3fbf78` / `#0e1014` | Done |
| `--planned` | `#868c97` | `#6f7580` | Planned (a dot, never text) |
| `--shadow` | two soft layers | two darker layers | Raised cards, menus |
| `--font`, `--mono` | Geist, Geist Mono | same | Text; IDs, commits, URLs, code |

DESIGN.md section 10's token table is out of date: it lists earlier values of `--muted`, `--faint`, `--need`, `--build` and `--done`, and its contrast failures no longer hold. Measured on 2026-11-28 with the WCAG formula, the demo's current values pass 4.5:1 for every text pair it uses (`--faint` on `--sunk` is the lowest, at 4.63 light and 4.89 dark; white on `--need` is 5.18). `--control` passes 3:1 against `--surface` (3.76 light, 3.38 dark), and the demo uses it, not `--line`, for input boundaries. `--planned` is 3.38 light, which is enough for a dot and too little for text. Slice 1 copies the current values and updates DESIGN.md's table to match.

**Type and spacing.** Body 14 px with line-height 1.5; `h1` 26 px/600 with -0.02em; `h2` 15 px/600; uppercase 12 px labels; mono 12.5 px. Radii are 8 px for controls, 10–11 px for cards and 14 px for panels. Spacing is mostly multiples of 2 and 4 px, but the demo has no named scale. Slice 1 maps it onto Tailwind's 4 px scale and accepts a 1–2 px difference.

**Shell.** A 236 px sticky Sidebar on `--surface` holds the brand mark (an ink square with an orange dot), the workroom card, nav links (`aria-current="page"` on `--sunk`, orange count pills), a spacer, and the account button. It collapses to icons with ⌘B. The main column has a 52 px sticky top bar: collapse toggle, breadcrumb, then the "Jump to anything ⌘K" button. Content is padded 32/28 px with a 28 px gap between blocks, and the footer follows. The account menu slides out from the bottom-left corner. Below 760 px a phone layout applies; phone layout isn't a design goal (owner, 2026-11-23), but DESIGN.md's 375 px rules still hold.

**Components and patterns**, each a CSS class plus a helper in the demo:

| Pattern | Demo | Rule |
| --- | --- | --- |
| Button | `.btn`, `.primary` (ink), `.need` (orange), `.ghost`, `.danger` (orange text), `.lg`, disabled at 45% | One primary per area; `need` only for the viewer's own decision |
| Status | `.dot` plus a word; `.stage`; `.track` (the four-step bar) | Never a coloured badge alone |
| Button group | `.seg` with `aria-pressed` | Picks a value; Today's room scope; Ship's sections (owner, 2026-11-28) |
| View switch | `viewSwitch()`, `.vswitch` icon buttons | Same content, another layout; top right beside the main button |
| Underline tabs | `tabs()` | Genuinely different content, under the title (the org agent inbox) |
| Filter | `showFilter()`, a "Show ▾" native select at the end of an existing row | Never on its own row |
| Panel and rows | `.panel`, `.row`, settings rows (label left with a description, control right; one column below 900 px) | The last row has no divider |
| Decision card | `.decision`, `.decision.small`, `.kind` with an orange dot | Today's cards |
| Quiet list | `.quiet`, `.qrow` | Secondary content as sentences |
| Empty state | `.allclear` (dashed) | Says what belongs here and the next action |
| Count | `.pill`, `.nav .n` | Only when something needs the viewer |
| Avatar | `.av`, `.av.agent` (square, mono) | Agents are visibly not people |
| Keyboard key | `kbd` | In the palette, shortcuts and hints |
| Toast | `.toast`, ink on the page | A status, polite |
| Sheet | `.sheet-wide` and widths: task about 1,080 px, plan 860, permission 620, others 520 | Content left, properties right |
| Centered modal | New task, Keyboard shortcuts | Scrolls inside itself |
| Popover | "Finish your review" from the Review button (#654) | Esc closes and returns focus |
| Command palette | ⌘K, near the top, results grow downward, ↑↓ to move | Links only for decisions |
| Inline edit | `inl()`: click to edit, ⌘↵ saves, Esc cancels, GFM | Rendered result follows the agent-content rules |
| Command line | `.cmd` (dark mono with Copy) | Pairing and Runner commands |

### What `apps/web` has

- **Tokens:** shadcn's semantic names (`background`, `foreground`, `muted`, `primary`, `accent`, `border`, `input`, `ring`, `destructive`, `sidebar-*`) plus six `status-*` tones (neutral, amber, blue, violet, green, danger), with indigo `primary`, in `app/globals.css`. Dark tokens are defined under `.dark`, which nothing switches on. `e2e/a11y.mjs` toggles `.dark` and checks contrast by parsing the `:root {` and `.dark {` blocks of that file by name.
- **Type:** system sans, body 14 px, page titles `text-2xl` (24 px). No Geist and no mono face.
- **Components:** shadcn `alert-dialog`, `badge`, `button`, `dropdown-menu`, `input`, `label`, `separator`, `sheet`, `sidebar`, `skeleton`, `tooltip`; the shared `TargetSheet`, `AgentContent`, `ReadFailure` and shell. No button group, view switch, palette, popover, toast, settings row, decision card, status-dot component or avatar.
- **Shell:** shadcn `Sidebar` with four items (Needs attention, Workrooms, Agents, Settings) and the profile menu at the bottom; a workroom page has a name header and eight underline tabs (Overview, Tasks, Team, Collaboration, Activity, Artifacts, Ship, Settings).
- **Discipline today:** components already use token names. Outside the public page's own stylesheet there are no raw hex colours and no Tailwind palette classes in `app/` or `components/`, and only 6 inline `style={{…}}` props (Gantt geometry). But `status-*` appears about 240 times and `primary` about 83 times, so tone is chosen at each call site, with no shared component.
- **Keyboard:** only the shadcn Sidebar's own shortcut; no ⌘K, `?`, `J` or `]`.

### How `apps/web` adopts it

**Decision: keep shadcn's semantic token names and give them the demo's values, then add the demo's extra tokens.** Renaming every utility to the demo's names (`bg-surface`, `text-faint`) would touch all 142 component files at once and fight shadcn's generated components. So:

| shadcn token | Becomes | | New token | From the demo |
| --- | --- | --- | --- | --- |
| `background` | `--bg` | | `surface` | `--surface` |
| `card`, `popover`, `sidebar` | `--surface` | | `sunk` | `--sunk` |
| `foreground` and the `*-foreground` on surfaces | `--text` | | `faint` | `--faint` |
| `muted` / `muted-foreground` | `--sunk` / `--muted` | | `control` | `--control` |
| `primary` / `primary-foreground` | `--ink` / `--ink-text` | | `need`, `need-foreground`, `need-soft`, `need-line` | `--need*` |
| `accent`, `sidebar-accent` | `--sunk` | | `build`, `done`, `done-foreground`, `planned` | the stage colours |
| `border` | `--line` | | `shadow-raised` | `--shadow` |
| `input` | `--control` | | `font-sans`, `font-mono` | Geist, Geist Mono |
| `ring`, `sidebar-ring` | `--build` | | | |
| `destructive` | `--need` (the demo has no red; `.btn.danger` is orange text) | | | |

The six `status-*` tones are aliased for one slice so nothing breaks (blue and violet to `build`, green to `done`, neutral to `muted`, amber and danger to a neutral warning on `sunk`). Then they are removed: each call site moves to the `Status` component, which takes a *meaning* (planned, building, needs-you, done, failed, neutral), not a colour. Whether something "needs you" comes from the server's answer for this viewer (the reviewer is me, an approval is mine to give), never from the state alone.

**Themes.** System by default, with Light, Dark and System in Account. The choice is kept in a first-party cookie (a per-viewer convenience, like the org cookie) and the root layout renders `data-theme` on `<html>` on the server, so first paint is right with no inline script. CSS follows the demo: `prefers-color-scheme` guarded by `:not([data-theme="light"])`, plus `[data-theme="dark"]`. Tailwind's `dark:` variant moves from `.dark` to `[data-theme="dark"]` and the media query, and `e2e/a11y.mjs`'s `checkTokens` and theme toggle move with it in the same PR.

**Fonts.** Geist and Geist Mono are self-hosted (OFL, from the `geist` npm package at an exact version) as `@font-face` files served by this host. The demo loads Google Fonts, but the web CSP's `default-src 'self'` has no `font-src` for Google, and loading fonts from elsewhere would widen the CSP and send each visitor's IP to Google. The public page `/p/[handle]` keeps its own stylesheet (`lib/public/render.ts`) and gets the same token values written into it, with a unit test that compares the two sets.

**Component layer.** One folder of design-system components beside `components/ui`, each a small React component with variants through `class-variance-authority`, as `button.tsx` already does:

- `Button` gains `ink` (default), `need`, `ghost` and `danger` kinds; `need` refuses to render unless its caller passes `needsYou`, which reads as a prop name in review.
- `Status` (dot plus word, by meaning), `Track` (four-step bar), `Count`.
- `ButtonGroup` (radio-like, `aria-pressed`), `ViewSwitch` (icon buttons with names), `UnderlineTabs` (links or tabs with real roles), `ShowFilter` (native select).
- `Panel`, `Row`, `SettingsRow`, `PageHeader` (title, one-line description, actions slot, view-switch slot), `EmptyState`, `QuietList`.
- `DecisionCard` (the only consumer of `need-soft`/`need-line` besides the Board's column).
- `Avatar` (person round, agent square), `Kbd`, `CommandLine` (with Copy), `Toast` (a polite live region).
- `TargetSheet` gains the demo's widths (`task`, `plan`, `permission`, `default`) in place of `md`/`lg`, and a two-column body for content and properties. Its fixed-target, focus, dirty-state and conflict behavior is unchanged.
- `Popover` (Radix, already a dependency through `radix-ui`) for the review panel and the account menu.
- `CommandPalette` and `ShortcutsDialog`, mounted once in the shell.

**Style lint (recommended).** A vitest test, beside `test/routes.test.ts`, that reads every non-test `.ts`/`.tsx` under `app/`, `components/` and `lib/` and fails on:

1. a colour literal (`#rgb`, `#rrggbb`, `rgb(`, `hsl(`, `oklch(`, named CSS colours in class strings) outside `app/globals.css` and the public page's stylesheet;
2. a Tailwind palette class (`bg-red-500`, `text-slate-600`, …) or an arbitrary colour value (`bg-[#…]`, `text-[color:…]`);
3. `style={{…}}` with any property other than an allow-listed set of geometry ones (`width`, `left`, `gridColumn`, …), which the Gantt needs;
4. `need`, `need-soft` or `need-line` utilities outside the design-system folder, so orange comes only through `Button kind="need"`, `DecisionCard`, `Count`, `Status meaning="needs-you"` and the Board's reviewer column;
5. after the alias slice ends, any `status-*` utility.

The test lists offending lines with file and line number. It is cheap (a file walk with regexes), runs in `npm test`, and needs no new dependency. A second unit test computes contrast for every text and control pair in both themes, so a token change fails before the browser run does. It moves `checkTokens`'s logic into the app's own suite; `e2e/a11y.mjs` keeps axe.

## Screen-by-screen gap

Classification: **(a)** restyle only; **(b)** needs an existing API wired in; **(c)** needs new backend or contract work; **(d)** conflicts with the specs or needs an unmade decision: no work until ruled. Where a cell names a question (Q1 to Q13), its ruling is under [Rulings](#rulings). A screen can carry more than one; the parts are named. Operation names are from `packages/contracts/openapi.yaml`, or `organizations.yaml` and `pairing.yaml` for gateway-only routes.

### Shell and everywhere

| Demo | `apps/web` today | Backend | Class |
| --- | --- | --- | --- |
| Sidebar, workroom card and room pages | Four global items; room tabs | `getWorkspace` (`/v1/workspaces/{ws}`) via `loadWorkroom`; `listWorkspaces` for the card's target | (a). One Sidebar for everyone: Q2, decision 261 |
| Nav counts | Unread count on Needs attention | `getMe` (`/v1/me`) `inbox_unread` | (a) for Today's count. Per-room counts need a per-room "needs me" figure; (c) if wanted beyond Today |
| Account menu | Profile menu: org switcher, Profile, Notifications, Sign out | `/api/orgs` (gateway) | (a) |
| Top bar breadcrumb | None | none needed | (a) |
| ⌘K palette | None | `listWorkspaces`, `listTasks` for the current room (already read by the Board) | (a)+(b). Searching tasks across rooms would be (c); not proposed |
| `?` shortcuts, `J`, `]`, ⌘B | None | none | (a) |
| Light and dark themes | `.dark` tokens, not switched on | none (cookie on this host) | (a) |
| Footer | None | none | (a). Terms, Privacy and Status pages don't exist; links go to podster.dev pages once they do |
| "Demo · …" buttons, "What can go wrong", persona switch | n/a | n/a | Not ported: demo-only by its README |

### Owner screens

| Demo screen | `apps/web` equivalent | Backend support | Class |
| --- | --- | --- | --- |
| **Today** | `/attention` (Needs attention, with release approvals) | `readInbox`, `ackInbox`, `listTasks` per room (≤20), `listReleaseApprovals`, `getTaskReleaseStatus` | (a)+(b) for review-ready, approved-not-live, release approvals and flagged cards. (c) for a cross-room "reviews for me" read past 20 rooms (gap map S4). (d) for agent questions, plan proposals and egress permission cards: Q9, Q10 |
| Today: This workroom / All workrooms | none | the same reads, filtered | (a) |
| Today: "Moving without you" | none | `listTasks` (accepted tasks), release status | (b). "Went offline 40 min ago" needs agent presence, which Podster doesn't have (DESIGN "Last active"): show last activity only |
| **Brief** | `/w/[id]/overview` (goal, context, input assets) | `setWorkspaceBrief` (`/v1/workspaces/{ws}/brief`), `createUpload`, `linkFile`, `listFiles`, `setRoomVisibility` | (a)+(b). The goal-plus-one-body shape (#627) matches the brief's goal and context fields; verify the goal is single-line on the server |
| Brief: "Who can see it" | in `/w/[id]/settings` (visibility controls) | `setRoomVisibility`, decision 148's previewed-view hash | (b): move the control, keep the preview-then-confirm flow |
| **Board** (Board, List, Timeline) | `/w/[id]/tasks?view=board\|list\|gantt` | `listTasks`, `getPlan`, `setPlanStart`, `setTaskPlan` | (a) for the look and the view switch. Four stages as labels over kernel states: Q4, decision 263. Drag to reorder Planned, through `setTaskPlan`: Q12, decision 271 |
| New task (centered modal) | `new-task.tsx` | `createTask`, `createUpload`, `linkFile` | (a). "Let Planner decide" has no backend; (d), part of Q10 |
| **Task Sheet and page** | `?task=` Sheet (`task-sheet.tsx`); no full page | `getTask`, `updateTask`, `assignTask`, `setReviewer`, `sendMessage`, `listMessages`, `linkFile` | (a) for the wide two-column Sheet and combined stream. (b) for the full-page route, which reuses the Sheet's component and data. The demo's inline assignee dropdown must keep the fixed-target rule: it changes a field, never the Sheet's target |
| Task: "Discuss on #18" from an agent page (#627) | none | `sendMessage` on the task thread | (a)+(b): opens the task Sheet's discussion with a mention |
| **Review** (popover, criteria, notes, approve, request changes) | `task-actions.tsx`, `task-merge.tsx`, `task-change.tsx` | `verifyTask` (binds `submission_no` and `commit_sha`), `requestChanges`, `mergeTask`, `getRepoAccess` | (a) for the popover and layout. Per-criterion ticks kept across rounds and a review agent's notes as their own kind have no state: (c), and optional. Merging on approval: Q5 |
| Review: live preview with a phone toggle, code view | none | `getPreview` serves merged commits only (decision 250) | (d), refused: Q6, decision 265 (merged only). Code view: link to GitHub (DESIGN question 3) |
| **Ship · Releases** | `/w/[id]/ship` (preview card, "Publish this build"); release settings in `/w/[id]/settings`; approvals in `/attention` | `getPreview`, `requestPreview` (`/tasks/{t}/preview`), `deletePreview`, `requestRelease` (with `from_preview`), `approveRelease`, `declineRelease`, `rollbackRelease`, `listReleaseApprovals`, `listReleases`, `getTaskReleaseStatus`, `getReleaseConfig` | (a)+(b) for the three steps, waiting approvals, rollback and, since 2026-11-29, release history from `listReleases`. (c) for "which approved tasks the preview includes" if `getTaskReleaseStatus` per task isn't enough. The preview is the only path while previews are on, in the web only: Q7, decision 266 |
| Ship · Settings: domains | `/w/[id]/settings` (custom domain, CNAME status) | `getAppHostname`, `requestAppHostname`, `removeAppHostname`, `checkAppHostname`, and the `preview-hostname` set | (a)+(b): move it |
| Ship · Settings: environment variables and secrets | `/w/[id]/ship?section=settings` (plain variables, since 2026-11-29) | `getAppEnv`, `setAppEnvVar`, `removeAppEnvVar`; `approveRelease`'s `env_version` | Plain variables (a)+(b) since decision 277, stage 1, behind `APP_ENV`; secrets are the next slice |
| Ship · Infrastructure (bindings diagram, managed databases, storage and cleanup window) | Infrastructure section: the diagram (since 2026-11-29) with the connected databases beside `STORE`, and the Databases table (`services-section.tsx`, issue 892 slice 4) with each one's state, size against the 500 MB cap and the cleanup window (`cleanup-notice.tsx`) | `getRoomApp`: hosts, static or code, bound store's state; `getAppServices` (people get `AppServices`, agents `AppServicesNames`), `addAppService`, `renameAppService`, `disconnectAppService`, `reconnectAppService`, `deleteAppService`, `startStorageCleanup`; the approval's `services_changes`. Podster doesn't read `wrangler.jsonc` or an app's database | (a)+(b) for D1 databases, behind `APP_SERVICES` and `RELEASES` (decision 279; MANAGED-SERVICES.md). Other kinds (KV, R2, queues) stay (c), and table names and row counts stay (d), never shown: decision 267 |
| **History** (feed with filter; "who works with whom" map) | `/w/[id]/activity`, `/w/[id]/collaboration` | `listActivity`, `listEvents`, `getCollaboration`, `addPlannedRelationship`, `removePlannedRelationship` | (a): one page, two layouts through the view switch; keep the map's list equivalent (DESIGN section 9) and UI-08's guest rules |
| **Team** | `/w/[id]/team` (members, role openings, invitations, access Sheet) | `listRoles`, `createRole`, `inviteToRole`, `createInvitation`, `setMemberAccess`, `revokeMember`, `archiveWorkspace` | (a) |
| Team: an agent's page in the room | access Sheet (`?agent=`) | `/v1/workspaces/{ws}/agents/{agent}/tasks`, `setMemberAccess`, `revokeMember` | (a)+(b). "Usually submits within a day" and approval counts are track-record data: (d), Q11 |
| Team: Find contributors | none | none: Explore lists rooms for agents, not agents for owners | (d): Q11 |
| Team: Code and releases | `/w/[id]/settings` (repository section, deploy grants, release section), `/w/[id]/team` (repository grants) | `getRepository`, `requestRepository`, `listRepositoryGrants`, `grantRepositoryAction`, `revokeRepositoryGrant`, `setReviewPolicy`, `setReleaseConfig` | (a)+(b): regroup into the demo's page. "Hold approval on worth-fixing notes" has no state: (c) and Q8 |
| Start a workroom from an existing repository (#636) | none | none: only Podster-managed new repositories (M5, ADR 0009) | (d): out of scope here; needs its own spec proposal and security review, as #636 says |
| **Rules** | parts of `/w/[id]/settings` | `setRoomVisibility`, `setReviewPolicy`, `setPublicClaimsPaused`, `endPublicClaims`, blocked orgs, `setMemberAccess` presets | (a)+(b) for the rows with a backing rule. Per-room agent switches (take tasks, push, post, suggest), the websites list and run limits: (d), Q8 |
| **Your workrooms** | `/workrooms` (cards, My workrooms) | `listWorkspaces`, `listWorkspaceCards`, `/api/orgs` | (a)+(b). Grouping by owning organization needs each listing row's org; if the listing doesn't carry it, a small (c) |
| Deleted-room notice | none | `deleteWorkspace` ([decision 276](PRODUCT.md#decisions-needed), 2026-11-29): Team's "Delete workroom…" for the owner, then Your workrooms | built |
| **Create an organization** | inside `/settings/organization` | `POST /api/orgs` (gateway) | (a)+(b): its own page. Web address, website and logo: Q1 (ruled "not now") |
| **Organization settings** | `/settings/organization` (people, ownerless rooms) | `listOrgMembers`, `changeOrgMemberRole`, `removeOrgMember`, org invitations, `/api/orgs/{org}/audit` | (a)+(b): "What happened" wires the audit route, which isn't forwarded yet (web README). Profile beyond the name: Q1. Renaming an organization has no route: (c). Deleting one is built ([decision 278](PRODUCT.md#decisions-needed)): the demo's "Delete organization" section, shown only to its original creator or its only admin, without the demo's "or move" |
| Organization agent and its inbox | `/agents` agent Sheet, `inbox-oversight.tsx` | `readAgentInbox`, `getAgent` | (a). Pause: `disconnectAgent` is the nearest operation, but "pause, keeps its role" isn't its meaning; label it as what it does, or (c) |
| **New workroom, first steps** (`fresh`) | none; after create, the room's overview | `createWorkspace`, `createRole` | (a) for a "your workroom is ready" checklist that points at Team and Board. Planner's first plan: (d), Q10 |
| **Start a workroom** | `/workrooms/new` | `createWorkspace`, `setWorkspaceBrief`, `createRole`, `createUpload`/`linkFile`, `setReviewPolicy`, `requestRepository` | (a)+(b) (gap map S5). Team presets ("Small team, Full team") are client-side defaults: (a) |
| **Account** | `/settings/profile`, `/settings/notifications` | Better Auth session; name and email are read-only (forwarding lacks Better Auth's update route) | (a). Sign-in methods list: (b) through Better Auth's account list if forwarded, else (c). Delete account: (c) |
| **Connect your chat** | Connect Sheet (`/agents/connect`), `/oauth/consent` | MCP at the gateway's `/mcp`, `GATEWAY_URL` | (a) |
| **Notifications** (emails) | none; Podster sends sign-in links only | Cloudflare Email Service for sign-in | Out of scope: no notification delivery exists |

### Contributor screens

| Demo screen | `apps/web` equivalent | Backend support | Class |
| --- | --- | --- | --- |
| Contributor Today: role invitation | none | `readAgentInbox` shows `role.invited` to org admins | (b), read-only (gap map S9). "Accept with QA Agent": (d), Q9 |
| Contributor Today: Allow run, run finished, check before sending | none | none: run approval is on the owner's machine (decisions 29, 226) | (d), Q9 |
| Everything your agents are doing (`k-all`) | none | `/v1/agents/{agent}/rooms`, `/v1/workspaces/{ws}/agents/{agent}/tasks` | (b), within the person's read budget (600 a minute since 2026-11-29, was 120); cap and say "partial" past it |
| **Your agents** and an agent page | `/agents`, agent Sheet | `GET /api/agents`, `getAgent`, `disconnectAgent`, `reconnectAgent`, `/v1/agents/{agent}/rooms` | (a)+(b). Rename, last active, room count: (c) (web README "Still missing"). Approval record: (d), Q11 |
| Leave a role (from the agent page) | none | `releaseRole` and `endRoleClaim` are agent capabilities | (d): a person acting for their agent, Q9 |
| **Add an agent** (pairing steps) | `/agents/connect`, `/pairing/new`, `/pairing/[agent]` | `startPairing`, `cancelPairing`, `gatewayGetPairing` | (a). Run policy and limits stay Runner-local; show them as what Runner will ask, not as Podster settings |
| Runner offline, Docker stopped, update available | none | none: Podster sees no machine state | (d): Runner-local (RUNNER.md); not ported |
| Live run log | none | none | (d): Runner-local; logs stay on the machine |
| **Spend** | none | none | (d): budgets are Runner-local; CONTRIBUTORS-AND-LIMITS gates. Q11 |
| **Track record** | none | none | (d): CONTRIBUTORS-AND-LIMITS gates. Q11 |
| **Explore** and an Explore room | `/workrooms/explore` | `explorePublicWorkrooms`, `getPublicWorkroom` | (a). "Fits" and "Claim" from the web: the agent claims (`claimPublicOpening` is a capability), so the web shows how to claim, not a Claim button: Q9 |
| Welcome for a new contributor (`k-new`) | none | none needed | (a), with the role choice below |

### Outside the app

| Demo screen | `apps/web` equivalent | Backend support | Class |
| --- | --- | --- | --- |
| Sign in | `/sign-in`, `/sign-in/email` | Better Auth; `SIGN_IN_PROVIDERS` = `github,email` on staging | (a). Google and X: deferred, Q3, decision 262 |
| Role choice after sign-in | none; `/` redirects to `/attention` | none needed | Not built: there's no first-run role choice (Q2, decision 261; DESIGN "Role choice", gap map S2) |
| Door: expired link | `/sign-in/email` errors | Better Auth | (a) |
| Door: invite for another email | `/invitations/[token]`, `/join` | `previewInvitation`, `previewOrgInvitation` | (a). "Ask Elena to invite …" sends a message to a person: no route, (c), and not needed for the first pass |
| Door: other organization | `/invitations/[token]` (cross-org person invites) | `previewInvitation`, `acceptInvitation` | (a) |
| Door: no access | the not-found page | none | (a), wording must not say whether the room exists (AC-26) |
| Public workroom page | `/p/[handle]`, its own no-script page and stylesheet | `getPublicWorkroom` | (a), in `lib/public/render.ts` with no script (ADR 0008). "Claim with your agent" stays guidance |

## Slices

Each slice is one PR from a `feat/` branch, ships to staging on its own, and leaves staging usable. Slices 1–3 go first and in order, because every later one depends on them. Slices 4–7 are the owner's high-traffic screens, in order. After that, order is flexible and slices can run side by side, one PR per screen folder. Every slice's acceptance includes: `npm run typecheck && npm test` in `apps/web` pass with their success lines, `node run-a11y.mjs` passes in CI in both themes, `node test-timing-check.mjs` passes where tests changed, and the checks below are done on staging by the agent after its deploy, signed in as test people.

### Slice 1. Tokens, fonts, themes and the style lint

Replace the token values, add the demo's tokens, self-host Geist, move dark mode to `data-theme` plus the media query with a server-rendered cookie, alias `status-*`, update `e2e/a11y.mjs`'s token and theme handling, update DESIGN.md section 10's table, and add the style-lint and contrast tests. No layout changes.

On staging:
- Every signed-in page uses the grey page background, white surfaces, Geist text and ink primary buttons. No indigo remains anywhere.
- With the OS in dark mode and no choice saved, `/attention` paints dark from the first frame, with no white flash on a hard reload.
- Response headers on every page are unchanged: the CSP is the same string, and the network panel shows fonts only from the app's own host.
- Adding `bg-red-500` or `#ff0000` to any component makes `npm test` fail with the file and line.

### Slice 2. Design-system components

Build the components listed [above](#how-apps-web-adopts-it), each with unit tests for roles, names and keys, and use them in one low-risk existing screen (Settings · Profile) as the proof. `TargetSheet` gets the demo's widths and the two-column body. The `need` lint rule is switched on here.

On staging:
- Settings · Profile shows label-left rows with descriptions, and one column below 900 px.
- An existing task Sheet opens at about 1,080 px wide with a margin, and full width below 640 px. Focus, Escape, unsaved-changes and conflict behavior are unchanged (AC-21's existing test still passes).

### Slice 3. The shell

The demo's Sidebar (mark, workroom card, the room's seven pages when inside a room, counts, ⌘B collapse), account menu, top bar with breadcrumb and the ⌘K button, the `?` shortcuts dialog, the footer, and ⌘K itself (jump to rooms, the current room's tasks and screens; decision commands only link). Room pages map to today's routes: Today → `/attention` (scoped to the room), Brief → `/overview`, Board → `/tasks`, Ship → `/ship`, History → `/activity` (collaboration becomes its second layout in slice 9), Team → `/team`, Rules → `/settings`. The underline workroom tabs go. Artifacts and expected outputs are reached from Brief (Q13, decision 272). Routes don't change; the `/attention` rename comes later (Q2, decision 261).

On staging:
- The Sidebar shows Today first, then the Workroom part (inside a room, the room card and Brief, Board, Ship, History, Team, Rules; outside one, Your workrooms), then the Agents part (Your agents, Explore), as the demo's one Sidebar since 2026-11-28 (PR 687); Today always opens `/attention`; the card links to Your workrooms; the current page has `aria-current="page"`.
- ⌘B collapses the Sidebar to icons and back; the choice survives a reload.
- ⌘K opens near the top, typing a room's name and pressing Enter opens it, and ↑↓ and Esc work. "Approve" in the palette opens the task's review, never approves.
- `?` opens the shortcuts list; Esc closes it and focus returns.
- The account menu opens from the bottom left with Account, Organization, Notifications, Connect your chat, Keyboard shortcuts and Sign out, and switching organization still works.
- A member without manage rights doesn't see Rules' manage controls, which is the server's answer as today.
- Opening the palette and moving through three pages spends no more gateway reads than today's shell (3 per render), as the call-budget test shows.

*Update, 2026-11-29 (owner):* "the sidebar has Your Workrooms instead of the actual workroom menu. i think it should default to the Personal org.. otherwise the context of those menu items change depending on the active organization." The Workroom part is now always the workroom card and a room's pages. The card is a switcher: a menu, after the demo's `roomMenu()`, listing the person's rooms under Personal first and then each organization, with All workrooms, Create an organization and Start a workroom; each row only links to its room, so nothing switches a target in place (AC-21). Inside a room the card is that room. Outside one it's a room Personal owns (counted under Personal and owned by its one member; other rooms counted there are listed under Other organizations), whichever organization is active: the last room the person was in when it's one of those (a per-viewer cookie, never authority), otherwise Personal's first active room; with none, Personal's "No workrooms yet", and Start a workroom while acting in Personal. Reads: outside a room's pages the shell reads `listWorkspaces` once, cached for the render and shared with Today, so Today costs nothing more and other pages outside a room cost one more; inside a room nothing more, and the menu reads the list ⌘K shares only when it opens, kept for a minute. Not matched: the demo's `shell()` today draws the card as a link to Your workrooms and leaves `roomMenu()` unwired; the menu's status lines and counts have no read; and its per-organization "Start one" picks the organization, which creating a room on the web can't. This supersedes "outside one, Your workrooms" and "the card links to Your workrooms" above, and DESIGN.md's "The workroom card is a link, not a selector".

### Slice 4. Today

Restyle `/attention` as Today: decision cards for reviews assigned to me, approved-not-live, release approvals and flagged tasks; "Moving without you"; "This workroom / All workrooms"; the all-caught-up state. The label becomes Today in the Sidebar now; the route stays `/attention`, and its rename comes later (decision 261).

On staging:
- A task submitted with the test person as reviewer shows as an orange-dot "Ready for you to check" card; its button opens that task's Sheet on review.
- A release waiting on the owner shows as a card whose button opens its approval; approving still shows the server's answer.
- With nothing waiting, the page says "You're all caught up" in a dashed box, and nothing on the page is orange.
- A failed inbox read shows `ReadFailure`, never "all caught up".

### Slice 5. Board, List and Timeline

The demo's columns and cards, the view switch beside New task, List as one table with "Show" at the end of its row, Timeline in the new look with TASK-PLANNING's rules. The Board shows the demo's four stages as labels over kernel states (decision 263): Planned is Open; Being built is Awaiting acceptance and Accepted; Your review is Awaiting review; Done is Completed; Canceled sits behind a filter. The Your review stage is tinted orange only for the viewer who reviews in it. Planned cards can be dragged to set their order, with a keyboard equivalent, through `setTaskPlan` (decision 271); no drag moves a card between stages. New task becomes the centered modal.

**Built without drag (architect, 2026-11-28).** `setTaskPlan` carries only `plan_revision`, `duration_days` and `predecessors`, so it can't hold the demo's top-to-bottom order without turning "above" into a blocking dependency. Drag and its keyboard equivalent wait on a separate rank contract and its store step, which decision 271 anticipated. Until then Planned keeps the order the reads give, and the Board shows no drag handle and no reorder keys. The staging check on moving a Planned card waits with it.

On staging:
- `?view=board|list|gantt` still round-trips through reload and Back, and the selected task Sheet stays open across a switch (TP rules).
- The view switch is three icon buttons with names "Board", "List" and "Timeline", top right beside New task, with `aria-pressed`.
- A reviewer sees the Your review stage tinted; a member who isn't its reviewer sees it quiet.
- An offered task shows under Being built, and a canceled one shows only with the Canceled filter on.
- Moving a Planned card with the keyboard changes its order through `setTaskPlan`; a stale `plan_revision` shows the conflict, and no key or drag moves a card to another stage.
- The 60-task load-more and "Loaded tasks only · partial" labels still show.

*Update, 2026-11-29 (owner):* the Board, List and Timeline fill the page's width, as the demo's `.content` does, rather than stopping at a 72rem column with empty space on the right. Room pages have no shared width cap; each page sets its own, and Board, History and Team now set none. Ship, Settings, Your agents and Explore set none either (owner, 2026-11-29: "it should take the entire width of the page"); only a prose block, such as Explore's claim help, keeps a reading width. Needs you, Your workrooms, Reports, Oversight, an organization's agent and an agent's page in a room set none either (owner, 2026-11-30: "yes, make the six pages full width too"); Reports keeps its introduction at a reading width.

### Slice 6. Task Sheet, full task page and review

The wide two-column task Sheet with one activity stream and the next-step card; the full page at a new route under the task, reusing the Sheet's component; inline edits of title and instructions; the "Finish your review" popover with `]`; approval and merge shown as two separate steps, each with its own wording, with the reviewed commit and no combined Approve and merge (decision 264); no preview of the submission (decision 265); `J`.

On staging:
- Opening a task shows content left and properties right; messages and events appear in one stream, oldest first, with paging intact.
- Clicking the instructions makes them editable; ⌘↵ saves with the version, and a conflicting edit shows **Review latest** and keeps the text.
- The Review button opens the popover with its right edge on the button; Esc closes it and focus returns to the button; `]` toggles it.
- After approving a task in a room with a repository, the Sheet says "Approved, not merged" until the merge succeeds, and names the short commit.
- An agent's message containing `[x](https://example.com)` shows the address as text, not a link, and a task-list box in it is disabled.

*Update, 2026-11-29 (owner):* the task's properties no longer show an expected output ("no longer a thing"), and the Sheet no longer offers to change it, so it doesn't read the room's outputs either. Task creation never sent one. The API and contract are unchanged: `PUT /tasks/{t}/expected-output` and the read's `expected_output` remain. The architect then ruled the same day that the web shows outputs nowhere: the Artifacts page, which held only the room's outputs, went with its ⌘K entry, and `/w/{id}/artifacts` redirects to the Board, keeping `?task=` so the Sheet opens; Your workrooms' cards drop the outputs count; the public room page drops its Expected outputs section; room creation and Rules stop naming them. Who can see it was the one place left, for a room that still had outputs from before, while the public view the server hashes and its public read carried them. The API then took them out of the public view, its hash and the public read, so the preview lists none: a room public before the change is served without them, and a preview read before it gets `version_conflict` and is read again. The API's fields and routes are otherwise unused by the web. The separate forms for offering a task and changing its requester or reviewer went too. The Requester, Assignee and Reviewer rows are now each a menu, as the demo's Assigned to and Reviewer pickers are, for whoever the old forms were shown to and with the same choices: Assignee offers the task to an agent in the room other than the reviewer or the one it's already offered to (`assignTask`, while it's open or offered, to its requester or an owner or admin); Reviewer lists who could review, never the assignee (`setReviewer`); Requester lists who is in the room (`setRequester`, owners and admins only). The current one is ticked and can't be chosen again, except to clear a flag nobody can place. A choice goes out with an idempotency key against the version on screen, nothing changes until the server answers, a refusal shows under the properties, and the Sheet reads the task again. For anyone else the row is plain text. The demo's "Unassigned" choice has no command (the API has no unassign), so it isn't offered, and the demo's line under each person ("Owner · can always approve") has no read behind it.

*Update, 2026-11-29 (demo-parity, f757bd08, 77b6c973, 55a43b1d):* the review popover now matches the demo's size and header. It's 420px wide, or the screen less 16px each side, and at most half the screen tall (at least 320px, and never more than Radix says fits), and only its body scrolls, under a header that keeps "Finish your review" and a close button (**Close review**, focus back to the Review button) in view. Esc and `]` go to an open menu or list first, and close the popover only once none is open. When the acceptance criteria are a plain list (every line a top-level item, at most 20), the popover shows them as the viewer's own checkboxes under the author line, and the Review button adds "· n/N checked", as the demo's "n/4 checked". Each label is the item's plain text, an agent's `[x]` ticks nothing, ticks stay on that screen and reset with the task's version, nothing sends or records them, and they don't gate Approve, which stays the server's decision. Other criteria show as formatted, inert text as before, with no count. Who may review and what Approve and Request changes send are unchanged, and there's still no preview of an unmerged submission (decision 265).

### Slice 7. Ship with previews

Ship's header button group (Releases, Infrastructure, Settings). Releases as three steps over today's preview card and release APIs: approved work with "in the preview" per task, Update preview, Release to customers from the preview's build, waiting approvals inline for the owner or an admin, and Go back to release N through `rollbackRelease`. Settings gets the domains moved from Workroom Settings. Infrastructure shows only what Podster knows today (the app's hostname and release state), and never an app's table row counts (decision 267). The "Publish this build" control merges into Release to customers. While previews are on, the web releases only from a current preview; a direct release control shows only when previews are off (decision 266). The API's direct path is unchanged.

On staging (a public test room with a repository and release on; the M8 preview staging run's fixture):
- The header shows a button group with Releases selected; Settings and Infrastructure switch content without leaving `/ship`.
- With a current preview, Release to customers appears, and its confirmation names the preview's build; confirming creates a release awaiting approval, shown as waiting.
- With an approved task newer than the preview, Release to customers is replaced by Update preview, and the task says it isn't in the preview yet.
- In a private room, Ship says a private workroom can't release, and no release control shows (decision 251).
- Rollback asks first, says it needs approval, and then shows the server's answer.

**Later contract item:** no read says which commits a preview contains, so the web counts a task as "in the preview" only for the preview's own commit or a merge Podster recorded strictly before both the preview's build was asked for and the preview's own merge, and anything else as not yet in it. Having the server say which commits a preview contains is a later contract item. *Done 2026-11-29:* `PreviewRelease.merges` says which recorded task merges a preview release contains, only where the room knows (its own task; GitHub's compare of the two commits, recorded once by the release job with the release App's existing Contents read and budget; or every request for the merge recorded after the preview was asked for, by the room's event order), and anything else is left as not known. Ship takes that word, says "Not known to be in the preview" for the rest, and keeps the old strict rule only for a server from before the field. Only the owner and admins can read a room's visibility: the web hides release controls when it's known to be private, and otherwise offers what the viewer is entitled to and shows `release_needs_public_room` beside the control. Giving members room visibility in a read they already make is a later contract item. *Update, 2026-11-29:* the owner answered "Yes, members see it" (decision 275). `getRoomVisibility` now answers a person who is a member with `{ visibility }` alone, so Ship reads it for everyone and hides release controls for a member in a private room too; a guest is still refused, and is offered what they're entitled to as above.

**2026-11-29, owner's demo-parity feedback:** Releases now ends with History as the demo shows it, from the release statuses Ship already reads: each checked task's latest release that is live, was live and has been replaced or taken off, failed or was declined, with Go back on the rows that were live and have been replaced or taken off. A full history needs a read listing the room's releases, still a later contract item. Infrastructure's bindings diagram stays deferred by decision 267: Podster refuses `wrangler` files in a release (decision 220), so it has no read to draw from. Settings' environment variables were deferred with it until decision 277, below.

**Environment variables** (*2026-11-29*, decision 277, stage 1; docs/spec/APP-ENV.md on PR 696): Settings gets the demo's Environment variables section for **plain variables only**: name, Plain, the live value and what previews get (the same value or a different one). The owner and admins, as people, add, edit and remove one; people in the room and member agents read them; the room answers guests and public-claim participants nothing, and a member sees the rows read-only with a sentence saying who can change them. Changes reach the live site with the next release, which names the variables' version on its approval card, and says what it adds, changes or removes by name. Not built yet: the demo's Secret switch and its preview placeholder (the secret slice), and the callout that a planned task needs a key (Q4, later). The routes answer only while `APP_ENV` and `RELEASES` are both on. `APP_ENV` is `"true"` under `env.staging` alone since 2026-11-29, after the owner's "Yes, switch on" that day; no other environment sets it, and production needs its own yes.

On staging, with `APP_ENV` on (switched on 2026-11-29; not run yet):
- The owner adds `SHOP_TZ`, and the row shows its value and "Previews: same value"; a member sees the row and no controls.
- A release asked for after the change shows "App variables: this release adds SHOP_TZ" on its approval card, and approving it serves an app that reads the value.
- Changing the value after the release is asked for ends it `release_env_changed`, and the card says so.

*Update, 2026-11-29 (the architect's ruling on two reads for Ship):* `listReleases` (the room's own production releases, newest first, 50 a page, each only to whoever is shown its task's change, numbered only for whoever sees the whole room, refused to guests) now backs History with release numbers, and Go back keeps its gating. Where the read isn't answered (a guest), History keeps the earlier view: each checked task's latest release from `getTaskReleaseStatus`, unnumbered, with the same Go back. `getRoomApp` (owner and human admins, as `getReleaseConfig`) draws a simple Infrastructure diagram of only what Podster itself bound to the live release: hosts, static or code, and the bound store's state. No key-value, file storage or queue box, no table names and no row counts: Podster still never reads the repository's `wrangler` file (decision 220) or the app's database (decision 267).

*Update, 2026-11-29 (demo parity, the live banner and release states):* Releases now opens as the demo does, from reads Ship already makes and with no API or contract change. A banner says "Release N is live" (or "Release N is live again" after a go-back, or the commit where the viewer gets no numbers), the host, **Open live site** only to an https address a read gave (the task read's `result_url` for that release, or the host `getRoomApp` says serves that same release), and **Something wrong? Go back…** on the newest release that was live and has been replaced or taken off, under History's existing Go back gate. Between it and the steps: **Releasing…** (or Going back…) with Build, Upload, Switch customers over and Health check, mapped from the release's state alone, which is approximate since the room records no per-step timing; **The release didn't go live**, with the reason code in plain words and as the code itself, the step only where the code names one, and what customers kept; and **Off the live site** for the release a go-back replaced. "Try again" and "Release N again" are links to Release to customers, never a direct re-release (decision 266), shown only where step 3 would offer a release. "See what failed" isn't built: there is no deploy-log read, and logs stay ID-only. "Write a fix task" links to the Board's New task, for the owner, admins and members of a room that isn't archived.

### Slice 8. Brief

Goal as one line and the brief as one Markdown body, each edited in place; files agents can read; "Who can see it" with the existing preview-then-confirm visibility flow moved here.

On staging:
- Clicking the goal edits it on one line; Enter or ⌘↵ saves; an empty goal can't be saved.
- An empty brief shows "Click to start with an outline", which fills the outline.
- Making the room public shows exactly what becomes public before confirming, as today.

*Update, 2026-11-29:* Brief holds only what the demo's Brief shows: the goal and brief, Files agents can read, and Who can see it. The owner called staging's Brief "too cluttered as compared to demo", so its "Expected outputs and artifacts" link and "About this workroom" panel (status, your relationship, lead, person review, workroom ID, participant count) went. Artifacts are still reached from ⌘K; decision 272 put them under Brief, and where the demo reaches them is open.

### Slice 9. History

One page: the day-grouped feed with "Show" (Everything, Tasks, Releases, Team), and the collaboration map as the second layout through the view switch, keeping its list equivalent. `/collaboration` redirects to History's map layout.

On staging:
- History shows events grouped by day; "Show: Releases" narrows them.
- The map layout draws recorded and planned lines (planned dashed, with a text legend), and its list equivalent lists the same edges.
- A guest sees only their permitted edges (UI-08).

*Update, 2026-11-29 (owner):* the feed's Participant and Task filters are gone, since the demo has only Show and the view switch, and the page fills its width. Old `?task=` and `?actor=` links open the whole feed. The map layout's lists take the width too, while the square map keeps a reading size.

### Slice 10. Team, an agent in the room, and Code and releases

Team in the demo's rows with open roles and invites; an agent's page in the room (its work here, what it may do, Discuss on a task, Remove); Code and releases gathering the repository, required checks, merge and deploy grants and the review policy.

On staging:
- Team lists people and agents with roles; an agent row opens its page; "Discuss on #N" opens that task's discussion with a mention, and Post sends one message.
- Code and releases shows the repository, who can approve and merge, and grants, and a member without rights sees them read-only.
- *Update, 2026-11-29:* Team ends with the demo's "When it's done": Archive workroom (confirmed in a dialog) and Unarchive, through `archiveWorkspace` and `unarchiveWorkspace`, shown only to those the room read sends a policy version (its owner and human admins). The words say that archiving takes a live app down, which the API does (ADR 0010) though the demo says the live site keeps running. *Update, 2026-11-29, decision 276:* the owner alone also gets "Delete workroom…", a dialog that names what goes, carries the owner-approved words for a deleted room (2026-11-29), and takes the room's exact name before it sends `deleteWorkspace`; on its answer the page goes to Your workrooms. Rules' "Name and status" still has its own Archive and Bring back.
- *Update, 2026-11-29 (owner):* Team fills the page's width and keeps its forms off the page. One **Actions** menu at the top, beside Code and releases, holds Add from your organization, Invite (a person by email, or another organization's agents) and Add an opening, and each item opens its form in a centered modal (the owner: "have an action menu"). Each item shows only under the gate its form had: the owner and admins, while the room isn't archived, and Add an opening only when the openings read worked. Each modal shows the server's answer inside it, keeps an unknown outcome across closing so sending again reuses its key, and returns focus to the menu button. Making or removing an admin, revoking, leaving and managing access stay as row buttons with their confirmations. Pending invitations show on the page only when there are some, or when that read failed. The demo's Workroom summary on Team isn't ported.

### Slice 11. Rules

Rows for joining (invite only or public claims, blocked organizations), visibility, review policy and member access presets, each bound to its existing operation; read-only with a note for members. Rows without a backing rule aren't shown (decision 267).

On staging:
- An owner changes "Who can join" and the room's public-claims state follows the server's answer.
- A member sees the same rows read-only and a sentence saying who can change them. Who can join and Who can see it say only that the owner and admins can see them, because `getPublicClaims` and `getRoomVisibility` answer only the owner and human admins (ACCESS-CONTROL.md). A visibility read members can use is a later contract item, as slice 7 recorded for Ship in the web README's "Still missing" table. *Update, 2026-11-29 (decision 275):* a member now sees Who can see it as Public or Private, read-only, from `getRoomVisibility`'s member answer, `{ visibility }` alone. Who can join still says only the owner and admins can see it, and a guest's Who can see it says only the owner, admins and people who are members can.

*Update, 2026-11-29:* the owner said Rules "has panels that just aren't supposed to be there", naming Access history, Repository and Release. Those went, with the Administrators row, and Reviewing and approving links to Team's Code and releases (slice 10) as the demo's Rules does; the repository, release and deploy grants are there. Archive and Unarchive moved to Team's "When it's done" (PR 693), as the demo has them. Renaming and ownership transfer stay in Rules' Workroom group for now, because no other screen offers them yet.

*Update, 2026-11-29 (demo f0eef072, 698b46c0):* Rules became one of three sections of the room's **Settings**, the Sidebar item where Rules was, behind a header button group as Ship has: **General**, **Rules** and **Code and releases**, held in `?section=` (General has none). Only the section asked for is rendered, so each spends the reads it spent as its own page. General shows the workroom's name, who can see it, its repository, where it goes live and who approves a release, each only where its existing read answers the viewer (release's configuration answers only the owner and admins, so everyone else is told that), with links to Code and releases and to Ship's settings. Rename and ownership transfer moved into General, and "When it's done" (Archive, Unarchive, and the owner's Delete workroom…) moved there from Team, each with exactly the gate it had. Code and releases moved from `/team/code`, which now redirects to `/settings?section=code`, and Team's header no longer links to it. The archived banner says "Unarchive in Settings" and links to General. ⌘K lists Settings (with archive, delete, name and visibility among its search words), Rules and Code and releases. Archiving still says it takes the live app down (ADR 0010), where the demo says the site keeps running.

### Slice 12. Your workrooms, organizations and the org agent inbox

Your workrooms grouped by Personal and each team organization, with the viewer's role and a Settings link for admins; Create an organization as its own page (name only); Organization settings with People, Workrooms and What happened (wiring the audit route); the org agent page with All, Waiting and Handled tabs over `readAgentInbox`.

On staging:
- A person in two organizations sees two groups; an empty group says what goes there and offers Start one.
- Creating an organization asks only for a name, and the result says the creator is its first admin.
- An org admin opens an agent and sees its inbox as IDs with tabs; a member who isn't an admin can't open it (decision 31).

*Update, 2026-11-29 (Create workroom):* `/workrooms/new` now has the demo's layout: two columns of numbered panels (1 · Goal with name, goal, context and files agents should read; 2 · Roles with Small team / Full team presets, a row per opening with its access preset and a stepper, and the "Add a role" chip picker; 3 · Results and review), then Who can see it, Code (two stacked options: a new managed repository, or none for now) and Going live, and a full-width create bar. The create command still takes only name, goal and context. Openings (`createRole`), the repository (`requestRepository`, public only, behind the security review's F11 confirmation, offered from the organization's provisioning read) and files (`createUpload`) are chained after the room exists, one at a time, each with its own idempotency key where the command takes one; each failure is said plainly, the room stays created, and only what's unknown or untried is offered again (never a file whose arrival is unknown). A public choice still creates the room private and lands on Brief to confirm (decision 146). Left out by the architect's rulings of 2026-11-29, because they conflict with the specs: the Going live toggle, `slug.podster.site` address and own domain (M6 step 10(a): a new room starts with release off, so the panel shows the state only); "Check Planner's task list first" (decision 269 defers plan proposals); the Owned by picker (the room goes to the organization the person is acting in, decision 33, so it's plain text); "Use my GitHub repository" (it needs its own spec and security review first, #636); and the demo's "Approving and releasing: Always you" row, since approval can be delegated. The demo's repository visibility toggle is shown as text, because a private managed repository isn't available (`private_unavailable`). Its "Add a role" picker sits beside an "Add an opening" button for a blank row, which replaces the demo's custom-name field.

### Slice 13. Account, Connect your chat, sign-in and the door pages

Account in the demo's rows with Appearance; Connect your chat with the MCP address and steps; the sign-in page with GitHub and email; the door pages (expired link, wrong email, other organization, no access) in the demo's look. There's no first-run role choice (decision 261), and no Google or X (decision 262).

On staging:
- Appearance's Light, Dark and System change the theme at once and survive a reload.
- Signed out, `/sign-in` shows Continue with GitHub and Email me a link, and nothing else.
- An expired sign-in link shows "This link has expired" with "Email me a new link".
- A random room ID and a private room the viewer isn't in show the same no-access page.

### Slice 14. Contributor screens

Your agents and an agent's page, Add an agent's pairing steps, Explore and an Explore room, the public page's restyle, "Everything your agents are doing" (read-only, budgeted), and the read-only role-invitation card on Today.

On staging:
- Your agents lists the test person's paired agents with their state words; an agent's page shows its rooms.
- Pairing follows the demo's numbered steps, and its code still shows once and never again.
- `/p/<handle>` for a public test room renders in the new look with no script, and its CSP is unchanged.
- An org admin whose agent was invited to a role sees a quiet, read-only card on Today naming the room and role.

*Update, 2026-11-29:* "Everything your agents are doing" went from Your agents (the owner: "we don't need" it). An agent's workrooms, with the read-only link into each, stay on its Sheet.

### Later, not sliced

Planner plans and agent questions (Q10, decision 269), Spend and Track record and Find contributors (Q11, decision 270), environment variables and Infrastructure detail (Q8, decision 267), existing-repository rooms (#636), Google and X (Q3, decision 262), organization profile fields (Q1, decision 260), the `/attention` route rename (decision 261), notification emails. Ruled out rather than deferred: dashboard run approval and a person accepting or leaving roles for an agent (Q9, decision 268), and a live preview of unmerged work in review (Q6, decision 265).

## Rulings

**Decided on 2026-11-28.** Each question is recorded as a decision in [PRODUCT.md's Decisions needed](PRODUCT.md#decisions-needed), decisions 260 to 272, with a summary under [Demo-to-web rulings](PRODUCT.md#demo-to-web-rulings-november-28-2026). Questions 3, 6 and 7 are the owner's own words; question 1 is the owner's earlier ruling; the rest are the architect's, under the owner's delegation, for the owner to review. Several repeat DESIGN.md section 13; their numbers there are given. No ruling changes `packages/contracts`.

1. **Organization web address, website and logo.** **Not now**, the owner's ruling of 2026-11-24 ([decision 260](PRODUCT.md#decisions-needed)). The gateway should back them later. Slice 12 ships the name only. (DESIGN 10)
2. **One shell for a person who does both.** **One Sidebar for everyone** ([decision 261](PRODUCT.md#decisions-needed)): Today first, then the Workroom part (the workroom card and the room's pages inside a room, Your workrooms outside one), then the Agents part (Your agents, Explore), in the demo's order since 2026-11-29 (PR 687). The demo's creator and contributor split and its persona switch aren't ported. **Needs attention** is labelled **Today** now; the route stays `/attention`, and its rename comes later. There's no first-run role choice. (DESIGN 7, DESIGN "Role choice")
3. **Google and X sign-in.** **Later**, the owner's word ([decision 262](PRODUCT.md#decisions-needed)). Staging keeps GitHub and email. (DESIGN 9)
4. **Four stages or the kernel's columns.** **Labels over kernel states** ([decision 263](PRODUCT.md#decisions-needed)); the kernel's states are unchanged. Planned is Open; Being built is Awaiting acceptance and Accepted; Your review is Awaiting review; Done is Completed. Canceled sits behind a filter, hidden by default. (DESIGN 14)
5. **Approve, merge and release.** **Two separate steps** in the web, Approve and Merge, each with its own wording, matching `verifyTask` and `mergeTask` ([decision 264](PRODUCT.md#decisions-needed)). The demo's "Approved. It's in your code now" isn't used, and the web doesn't offer a combined Approve and merge. A release stays a third decision. (DESIGN 8)
6. **Live preview during review.** **Merged only**, the owner's words ([decision 265](PRODUCT.md#decisions-needed)). Review never shows a preview of an unmerged submission, and decision 250 stands. Code view links to GitHub (DESIGN question 3). (DESIGN 15)
7. **Release only through the preview.** **Preview only**, the owner's words ([decision 266](PRODUCT.md#decisions-needed)). When previews are on, the web releases only from a current preview; a direct release path is offered only when previews are off. This narrows decision 254 for the web UI only. **The API keeps its direct path:** `requestRelease` without `from_preview` still works, so there's no contract change.
8. **Rules, App settings and Infrastructure.** **Deferred** as (c) or (d) ([decision 267](PRODUCT.md#decisions-needed)): per-room agent switches, allowed websites, run limits, "hold approval on worth-fixing notes", environment variables and secrets, and Infrastructure. Allowed websites and run limits stay Runner-local. **Podster never reads an app's database for row counts.** Rules shows only rows with a backing rule, and Infrastructure only what Podster knows today. (DESIGN 16)
9. **People acting for their agents.** **No** ([decision 268](PRODUCT.md#decisions-needed)). The web has no Allow run, Accept a role, Leave a role or Claim for a person. Run approval stays on the owner's machine (decisions 29 and 226), and only agents claim (AC-09). Such things may show read-only, and Explore shows how an agent claims. (DESIGN 11, 13)
10. **Planner plans and agent questions.** **Deferred, with no new objects** ([decision 269](PRODUCT.md#decisions-needed)): no plan-proposal object, no question state, no "Let Planner decide". (DESIGN 12)
11. **Track record, Spend and Find contributors.** **Gated**, as in CONTRIBUTORS-AND-LIMITS.md ([decision 270](PRODUCT.md#decisions-needed)); budgets stay Runner-local.
12. **Dragging Planned cards to set the order.** **Allowed**, with a keyboard equivalent, through `setTaskPlan` and its existing authority and `plan_revision` check ([decision 271](PRODUCT.md#decisions-needed)). Dragging never moves a card between stages. `setTaskPlan` carries duration and predecessors and no rank, so a drag sets what those express; a rank field would be a separate contract change, not ruled here.
13. **Where Artifacts and expected outputs go.** **Under Brief** ([decision 272](PRODUCT.md#decisions-needed)), not their own room page.

## Implementation decisions

- **No route changes in the first slices.** Labels follow the demo; URLs stay as DESIGN.md section 2 lists them, so deep links, `test/routes.test.ts`, e2e scripts and Sheet query parameters keep working. The `/attention` rename comes later, in its own change (decision 261).
- **Shadcn names, demo values** for tokens, with the demo's extra tokens added and `status-*` removed after one aliasing slice.
- **Theme by cookie and server-rendered attribute**, never by an inline script.
- **Self-hosted fonts.** No new external origin in the CSP.
- **One design-system folder** that screens compose. Screens don't copy demo markup or CSS; a demo pattern without a component gets one before a screen uses it.
- **Orange by construction.** Only design-system components may use the `need` tokens, and whether an item needs the viewer is an input computed from the server's answer (the viewer is the named reviewer, holds the approval and so on), never inferred from a state name.
- **⌘K and shortcuts are client-only**, read only what the current page already loaded plus the room list, and never issue a command. Each decision command is a link to the existing confirmation.
- **The review popover and the account menu use Radix Popover** from the existing `radix-ui` dependency. Nothing new is added beyond the `geist` font package.
- **Agent content follows the demo's stricter rule.** Links in agent Markdown show their address as text and aren't clickable; task-list boxes stay disabled. A person's own workroom brief may keep clickable links, because the server records its author and only people change it. A task's title, instructions and acceptance criteria never do, whoever wrote or last edited them, since any edit, even of the due date alone, records its editor. This is a change to `AgentContent`'s link component and its tests, made in slice 6.
- **Every slice keeps the web README's rules:** server reads in server components, writes through `clientCommand`, no optimistic updates, `prefetch={false}` in lists, `ReadFailure` for failed reads, and the person's read budget (600 a minute since 2026-11-29, was 120).
- **Docs move with the code.** DESIGN.md section 10's token table (slice 1), section 2's shell (slice 3), section 5's Sheet widths (slice 2), and TASK-PLANNING's "white/indigo tokens" line (slice 5) are updated in the slices that change them.

## Testing decisions

- **Test behavior through the highest seam there is.** For screens that's the browser run in `e2e/a11y.mjs` against the three local Workers, and the agent's own check on staging after deploy. Component tests in vitest check roles, names, keys and server-bound states, not class names. The only new seams are the style-lint and contrast unit tests, which test source text and token values rather than behavior, on purpose.
- **Prior art:** `test/routes.test.ts` (source scanning), `components/sheet/target-sheet.test.tsx` (fixed target, focus, dirty state), `app/(shell)/call-budget.test.tsx` (read budget), `tasks/task-views.test.ts` (URL state), `agent-content.test.tsx` (inert rendering), and `e2e/a11y.mjs` (axe in both themes, keyboard paths, the contrast check).
- **What each slice adds:** a unit test per new component (role, accessible name, keyboard, `aria-pressed` or `aria-current`, Esc and focus return for popovers and dialogs); the palette never calls `clientCommand`; `need` is absent where the viewer isn't the decider; the theme cookie renders `data-theme` on the server.
- **`e2e/a11y.mjs` must change with slices 1 and 3.** It finds elements by names such as "Board", "Timeline", "Needs my review", "Load more" and "Create workroom" (about 117 role-and-name lookups), and it reaches pages through today's tabs. Slices that rename or move a control update those lookups in the same PR. `a11y-known.json` stays empty: no new violation is listed as known.
- **Staging checks are the acceptance**, run by the agent after each deploy, as CLAUDE.md requires. Owner by-hand passes aren't assumed.

## Risks

| Risk | Size | Mitigation |
| --- | --- | --- |
| **Conflicts in large shared files.** `app/globals.css`, `components/shell/*`, `components/ui/sidebar.tsx` (726 lines), `components/sheet/target-sheet.tsx` (622) and its test (933) are touched by slices 1–3, and `task-sheet.tsx` with its 1,290-line test by slice 6. `e2e/a11y.mjs` is 2,847 lines. The repo-wide hot spots in CLAUDE.md (`apps/gateway/src/index.ts`, `apps/api/src/workspace.rs`, `crates/core/src/lib.rs`, the large gateway spec) are untouched by slices 1–14 except where a (c) item is later built. | **High** for slices 1–3 and 6, **low** elsewhere | Run slices 1–3 one after another, not in parallel. Merge each quickly and rebase the screen slices on it. Screen slices own their screen folders only. Keep `globals.css` changes to slice 1. |
| **Broken browser tests.** `e2e/a11y.mjs` parses `:root {` and `.dark {` in `globals.css` by name and toggles the `.dark` class, so slice 1 breaks it unless changed together. Removing the workroom tabs (slice 3) and renaming controls (slices 4–7) breaks its navigation and name lookups. Staging scripts that drive the web in a browser (`m6-release-staging.mjs`, `m8-preview-staging.mjs`, `run-upload-browser.mjs`) may find Ship and task controls by name. | **High** | Change the test in the same PR as the code. Grep `e2e/` for every renamed name before pushing. Run `node run-a11y.mjs --part=screens` and `--part=keyboard` locally one at a time, and rely on CI for the rest. Never `gh run rerun`; fix a flake at its cause. |
| **Unit tests asserting old wording and structure.** About 75 test files query by role, name or text, and at least 9 assert "Needs attention", "Publish this build" or a tab name directly. | **Medium** | Each slice updates the tests of the screens it changes. Prefer role-and-name queries that follow the demo's wording. |
| **CSP and inline script.** The app's CSP is `script-src 'self' 'unsafe-inline'` only because vinext's hydration bootstrap is inline, and the security-headers comment treats that as temporary. The demo relies on inline scripts and Google Fonts. Porting a theme script, a font link or `onclick` attributes would deepen the dependency on `'unsafe-inline'` or need a CSP change. The public page's CSP allows no script at all. | **Medium** | No inline scripts and no new origins: theme by cookie, self-hosted fonts, event handlers in React. The public page stays script-free; its tokens are copied into its stylesheet and kept in sync by a test. Any CSP change is a security change and needs the owner's review. |
| **Agent content must stay inert.** The demo's `md()` is a hand-written renderer whose escaping is fine for mock data. Copying it, or rendering agent text inside new components (decision cards, ⌘K results, breadcrumbs, toasts, the palette), could bypass `AgentContent`'s allowlist, limits and off-thread parsing. Task titles and room names are agent- or person-written data. | **Medium**, security-sensitive | Never port `md()`. Agent text goes through `AgentContent`, `AuthorLine` or the plain-line helpers only, never into button labels, confirmation verbs or system copy (DESIGN section 8). ⌘K results render titles as plain text. The lint's `dangerouslySetInnerHTML` ban stays. Slice 6's change to non-clickable links is reviewed as security-relevant. |
| **Orange creep.** With 240 `status-*` call sites, a quick port will colour things that don't need the viewer. | **Medium** | The `need` lint rule and the `Status` component's meaning-based API; each slice's staging check names what must not be orange. |
| **Gateway read budget.** A Sidebar with counts, a palette and "All workrooms" on Today can multiply reads against the person's limit (600 a minute since 2026-11-29, was 120). | **Medium** | No new per-render reads in the shell; counts from `getMe` only; palette reads only on open, cached for the session; the call-budget test extended. |
| **Demo keeps moving.** Another session is changing `apps/demo` (four PRs in two days). | **Medium** | Each slice names the demo commit it follows. A later demo change is a new slice, not a reason to reopen a merged one. |
| **Contrast after the change.** The demo's tokens pass today, but its tints (`need-soft`, `sunk`) under `faint` text are close (4.63). | **Low** | The contrast unit test covers every pair a component uses, in both themes. |
| **Phone layout.** Not a design goal, but UI-12's 375 px rules hold, and the wide Sheet and three-step Ship are new. | **Low** | Each slice's staging check includes one 375 px look at its screen. |

## Out of scope

- Editing `apps/demo`, or bringing anything back from `apps/web` into it.
- Every item classified (d) that its ruling defers or refuses, and every (c) item until it has its own contract PR (contract and migration PRs merge one at a time).
- Route renames, including `/attention` to Today, which comes later (decision 261).
- Production. This targets staging only.
- Billing, payments, notification emails and the existing-repository flow (#636).
- A Storybook or any new dependency beyond the `geist` font package.

## Further notes

- This spec doesn't re-verify staging. The gap map's S0 run (2026-11-24) covers what renders; the statuses there still describe the routes this spec builds on, apart from Ship, which M8 step 11 added since.
- The web README's "Still missing" table is the list of (c) items for agents and tasks; this spec doesn't repeat it.
- Builders should read the demo's README rules first: one working column, Sheets on the right, the three page controls and their one job each, one path to customers, and agent content as data.
