# Use an existing GitHub repository

Status: **Proposed** by a builder on 2026-11-30 for [issue 741](https://github.com/thachp/podster/issues/741). Not approved, and nothing here is built. It designs the "Use my GitHub repository" choice in Start a workroom, inside the owner's ruling of 2026-11-27. Every item that needs a new GitHub App permission, a billed resource, a new account or a looser rule is put to the owner in [section 11](#11-questions-for-the-owner), each with a recommendation. **Rulings of 2026-11-30** ([section 11](#11-questions-for-the-owner)): the owner accepted question 1, so private repositories are in scope; the architect decided questions 4 to 9 and 11 as recommended. Question 3 went to the architect on 2026-11-30, and E1 has since put it back to the owner: spike E1b needs the owner's yes. Question 12 is the owner's, 2026-12-01. Questions 2 and 10 are still the owner's. **Ruling of 2026-12-01:** the owner said "Yes, public first" ([question 12](#11-questions-for-the-owner)), so the build is for public repositories first, and private ones wait on spike E1b. Spikes E1 and E1c ran on 2026-11-30 and 2026-12-01 ([spike E1 results](../spikes/spike-e1-results.md)). Everything else here stays **Proposed**. Until the owner answers question 2, [PRODUCT.md](PRODUCT.md) row "Bringing an existing repository" still reads "Later", and [ADR 0009](../adr/0009-managed-repositories.md#which-repositories-are-managed)'s "Not in M5: linking a repository that already exists" stands.

## Contents

1. [What stands today](#1-what-stands-today)
2. [The GitHub facts that shape this](#2-the-github-facts-that-shape-this)
3. [The user flow](#3-the-user-flow)
4. [The working copy](#4-the-working-copy)
5. [From approval to a pull request on the user's repository](#5-from-approval-to-a-pull-request-on-the-users-repository)
6. [Permissions](#6-permissions)
7. [Revoke, delete, archive and other changes upstream](#7-revoke-delete-archive-and-other-changes-upstream)
8. [Security and abuse](#8-security-and-abuse)
9. [What's new: API, contracts, migrations and cloud](#9-whats-new-api-contracts-migrations-and-cloud)
10. [Build plan](#10-build-plan)
11. [Questions for the owner](#11-questions-for-the-owner)
12. [What this design checked, and what it didn't](#12-what-this-design-checked-and-what-it-didnt)

## 1. What stands today

Facts this design builds on, read from `main` at `354fb01e`:

- **The owner's ruling, 2026-11-27, binding.** A workroom works from an existing repository through a working copy in `podsterdev` and a pull request on the user's repository. Podster never gets write access to the user's repository. The demo mock is [PR 636](https://github.com/thachp/podster/pull/636).
- **The demo** (`apps/demo/index.html`, Start a workroom › Code, `ghPicker`) is the UI source of truth. It offers "New repository" and "Use my GitHub repository: Agents work in a copy. You get pull requests." Before install it says the app asks to "Read code · Open pull requests" and never "Pushes to your repository, changes settings or merges", with agents working in `podsterdev/<slug>`. After install it shows which accounts Podster can read, with "Change on GitHub", a search box, and "No repository matches. Is it one the app can read? Add it on GitHub". A pick shows: your repository and branch, Podster's working copy, "Visibility of the copy: Private, like yours", "Kept up to date: From your main before each task starts", "When you approve: A pull request opens on … You merge it on GitHub.", and "Your CI and branch rules apply to Podster's pull requests like anyone else's. Your repository's secrets never reach the copy."
- **Managed repositories (M5, [ADR 0009](../adr/0009-managed-repositories.md)).** `podsterdev` is on GitHub's Free plan and holds three private Apps, each installed on all its repositories: provisioning (Administration write), agent token (Contents and Pull requests write) and merge (Contents, Pull requests and Commit statuses write, Actions read). Rulesets, which the merge path relies on, are refused on private repositories on the Free plan, so managed repositories are public. A repository is identified only by GitHub's ID, never by name. The room's Durable Object owns `repo_link`, `provider_grant` and `task_change`; D1 holds a projection only.
- **Who may ask** for a repository: the room's owner or an admin ([decision 194](PRODUCT.md#decisions-needed)), capped at 5 accepted requests in 24 hours per organization and per person, and, on a deployment that sets it, only those `REPOSITORY_REQUESTERS` names. Staging sets `operators,test-people`.
- **Who may merge:** an explicit `merge` grant, an approved submission at its pinned commit, an independent review ([decision 195](PRODUCT.md#decisions-needed)), with the self-reviewed exceptions of [decision 186](PRODUCT.md#decisions-needed) as amended.
- **Sign-in with GitHub** exists in the gateway through Better Auth (`GITHUB_CLIENT_ID`). This design doesn't use that sign-in grant and doesn't widen its scopes.
- **The create form** (`apps/web/app/(shell)/workrooms/new/create-model.ts`) makes the room first; the repository, each opening and each file are their own commands after the room exists, and Rust decides each.
- **Runner** clones the room's ready repository with a token from `get_repo_access`, cut down to that one repository, and pushes a task branch.

## 2. The GitHub facts that shape this

Read on docs.github.com on 2026-11-30. **None of it has been run.**

- **A pull request's head must be in the base repository or in a fork in the same network** ("For cross-repository pull requests in the same network, namespace head with a user like this: `username:branch`", [create a pull request](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)). So a plain copy in `podsterdev`, unconnected to the user's repository, can't be the head of a pull request on it without pushing a branch into the user's repository, which the ruling forbids. **The working copy has to be a fork.**
- **A private repository can't be forked into an organization on GitHub Free.** "You cannot fork a private repository to an organization using GitHub Free" ([permissions and visibility of forks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/about-permissions-and-visibility-of-forks)). Forking a private repository into an organization needs GitHub Team on that organization. **So the issue's private repositories need a paid plan on `podsterdev`** ([question 1](#11-questions-for-the-owner)). A public repository can be forked into a Free organization.
- **The user's side must allow it.** An organization disallows forking of private repositories by default, and a repository's admins can disallow it too ([forking policy](https://docs.github.com/en/organizations/managing-organization-settings/managing-the-forking-policy-for-your-organization)). Podster can't change that, and says so.
- **An App that forks must be installed on both sides,** according to GitHub's docs: "The GitHub App must be installed on the destination account with access to all repositories and on the source account with access to the source repository" ([create a fork](https://docs.github.com/en/rest/repos/forks)). The docs don't say which permissions the call needs. **Spike E1 found them** ([spike E1 results](../spikes/spike-e1-results.md)): the fork call accepts **Contents read plus Repository creation write, or Contents read plus Administration write**, as GitHub's `X-Accepted-GitHub-Permissions` header names them. Metadata read, Contents read and Pull requests write alone got `403` with both installations' tokens. Repository creation is a repository permission that lets an App create repositories in the account it's installed on, and gives nothing over existing repositories ([permissions required for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)).
- **Which installation forks.** With Repository creation write added, **the `podsterdev` installation's token made the fork (`202`)**, and the source installation's token got `403` with the same permissions. **Spike E1c** forked a public repository that the source account's installation didn't cover (`202`). So for a public repository, the user's installation doesn't need to cover the repository for the fork. **Not shown:** that an App with no installation at all on the user's account can fork. In E1c the test App was still installed on the test organization, on other repositories, and the docs above say both sides are needed. That's spike E1d ([section 10](#10-build-plan)).
- **A private source couldn't be forked by either installation** (E1, 2026-12-01). The source installation's token got `403`, since it can't create in `podsterdev`. The `podsterdev` installation's token got `404`, since it can't see a private repository in another account. Private repositories wait on spike E1b ([question 3](#11-questions-for-the-owner)).
- **Private forks are private** and can't change visibility on their own. "Private forks inherit the permissions structure of the upstream repository", but only team permissions, not individual ones.
- **Forks in another organization survive access removal.** "Forks created in another organization will not be deleted when individual access is removed from the upstream repository." So a revoke leaves Podster's copy in place, and cleaning it up is Podster's job ([section 7](#7-revoke-delete-archive-and-other-changes-upstream)).
- **Syncing** a fork's branch is `POST /repos/{owner}/{repo}/merge-upstream`: `200`, or `409` on a conflict. In E1 the call was refused for an App without Contents write (`403`, accepted `contents=write`); the owner's own sign-in got `200`, `fast-forward`. Whether the merge App's token works is still unverified.
- **Opening a pull request** "in a public repository" needs "write access to the head or the source branch". **In E1, the user's installation token with Pull requests write opened the cross-fork pull request (`201`).** Its author was the App's bot, its head was the fork's `podster/pr/*` branch, and `maintainer_can_modify` read `false`. **In E1c, the same App's token got `403` (accepted `pull_requests=write`) on a repository its installation didn't cover.** So opening the pull request needs the user's installation on that exact repository.

## 3. The user flow

**Proposed.** It follows the demo. Room authority comes first and GitHub's second: only a person who may ask for a repository under [decision 194](PRODUCT.md#decisions-needed), and `REPOSITORY_REQUESTERS` where set, sees the choice as available. Anyone else sees it as unavailable with the same reason a new repository gets.

1. **Choose the source.** Start a workroom › Code › "Use my GitHub repository". While `EXISTING_REPOSITORIES` is off, the option isn't shown at all.
2. **Install and authorize on GitHub.** "Install on GitHub" sends the person to the upstream App's install page on github.com, with "request user authorization during installation" on, so one visit both installs the App on the repositories the person picks and authorizes Podster to act for them through it. GitHub itself decides who may install: an admin of the repository or an owner of its organization. A member who isn't gets GitHub's "request" path.
3. **Come back.** GitHub returns to a gateway callback with an `installation_id`, `setup_action` and an authorization `code`. The `installation_id` is client-controlled and never trusted: the gateway exchanges the code for a user token, and the API accepts the installation only if `GET /user/installations` with that token lists it.
4. **Pick a repository the person's own authorization can read.** The picker lists `GET /user/installations/{id}/repositories` with the person's token, which returns only repositories that both the person and the installation can reach. Search filters this list. "Change on GitHub" and "Add it on GitHub" open the installation's settings on github.com. The pick is sent as GitHub's repository ID, never a name.
5. **Summary**, as the demo shows it, plus two lines the demo doesn't have yet: the size limit, and, for a private repository, that Podster's operators can read the copy ([question 10](#11-questions-for-the-owner)).
6. **Create.** The room is made as today. Then one command, `link_existing_repository`, records the request; a job forks, reads back and makes the link ready ([section 4](#4-the-working-copy)). The room's repository panel shows "Setting up the working copy" until then.

**When access is missing, cancelled or refused, nothing is recorded in the room.** Before step 6 everything is a read with the person's token; the room holds no row for it. What the person sees:

| Case | What happens | What the screen says |
| --- | --- | --- |
| Cancelled on GitHub, or the callback has no code | Back to the choice, nothing kept | "Nothing was connected." with Install on GitHub again |
| Install requested, awaiting the GitHub organization's owner (`setup_action=request`) | No installation to use yet | "Your GitHub organization's owner has to approve Podster. Come back once they have." |
| The installation isn't listed for this person's token | Refused, `installation_not_yours` | "That installation isn't one your GitHub account can use." |
| Repository not in the list (not installed on it, or the person can't read it) | Not offered | The demo's "No repository matches … Add it on GitHub" |
| Private repository while private copies are unavailable ([question 1](#11-questions-for-the-owner)) | Listed, not pickable | "Private repositories need a plan Podster doesn't have yet." |
| Private repository into a public room ([question 5](#11-questions-for-the-owner)) | Not pickable | "A private repository can only be used by a private workroom." |
| Forking refused by the repository's or organization's policy | Request ends `failed`, `fork_not_allowed` | "Your organization doesn't allow forks of private repositories. An owner can change that on GitHub." |
| Over the size limit, archived or a fork already | Not pickable, with the reason | One line each |
| Empty (the picker can't tell; section 9) | Request ends `failed`, `upstream_empty` | One line |

**No partial link is left behind.** The link is either `ready` or doesn't exist for use. A request that fails leaves the request row `failed` with its reason, no `repo_link`, and no fork that Podster keeps: a fork the job created and recorded by ID is deleted by the job ([question 6](#11-questions-for-the-owner)); a fork call whose answer was lost is handled as ADR 0009's `uncertain`, listed for operators, never adopted by name. The room keeps working without a repository, and its panel offers "Try again" and "Use a new repository instead". The person's user token isn't kept after the request is recorded ([section 6](#6-permissions)).

## 4. The working copy

**Proposed.**

- **What it is.** A fork of the user's repository at `podsterdev/<slug>`, named the way managed repositories are (`crates/core` name rules), with a server-generated suffix on a clash. Identified by GitHub's ID from the fork call's answer, and by its `parent` ID read back, which must equal the upstream ID the person picked.
- **Default branch only.** Forked with `default_branch_only: true`, so the user's other branches aren't copied.
- **Who makes it.** **Proposed, after E1 and E1c:** for a public repository, an App installed only on `podsterdev` that holds Repository creation write or Administration write ([section 6](#6-permissions), [question 2](#11-questions-for-the-owner)). It needs spike E1d to show that an App with no installation on the user's account can fork. The App users install doesn't fork. A private repository has no working path yet ([question 3](#11-questions-for-the-owner), spike E1b).
- **Kept private.** A private repository's fork is private, by GitHub, and can't be changed on its own. Readiness reads it back as private when the upstream is, and a public copy of a private upstream is a definite difference that degrades the link. A public upstream's fork is public, as the demo says ("like yours").
- **Who can read it.** The `podsterdev` owner, the three existing Apps (installed on all repositories), the upstream App on `podsterdev`, teams on the upstream that GitHub's inheritance gives access, and agents holding a token from `get_repo_access`. `podsterdev` has no other members (ADR 0009), and adding one stays the owner's.
- **The same rules as a managed repository.** The provisioning App applies both rulesets on the copy's default branch, turns Actions off, narrows workflow permissions, and turns issues, wiki and projects off, and the read-back makes the link `ready` only when all of them hold, exactly as ADR 0009's readiness. One addition: a third ruleset restricts `podster/pr/*` branches to the merge App, so an agent's token can't move the branch a user's pull request points at ([section 5](#5-from-approval-to-a-pull-request-on-the-users-repository)). On a private copy all of this needs GitHub Team; it's [question 1](#11-questions-for-the-owner) again.
- **Kept up to date.** Before a task's work starts, at `accept_task` on a linked task, the room queues a sync: the merge App's server-held token calls `merge-upstream` on the copy's default branch, which only the merge App may update. Because nothing else writes the default branch, the sync is a fast-forward. A `409` or any other answer than `fast-forward` or `none` means the copy's default branch has diverged, which shouldn't happen, and degrades the link `sync_diverged`; Podster never force-updates. The sync's resulting head is recorded as the task's base (`task_change.base_sha`), and Runner pins it as it pins a managed repository's base today. A sync that can't be made (rate limit, GitHub down) doesn't block the task: the task starts from the last synced head, and the room shows when that was. A scheduled sync also runs once a day for a ready link, counted against ADR 0009's per-repository read cap.
- **Runner needs no change.** It sees a ready repository, a token cut to it and a base commit, as for a managed one.

## 5. From approval to a pull request on the user's repository

**Proposed.** In a room whose link is an existing repository, Podster's merge becomes "send to GitHub", and the user's merge on GitHub is the second step.

1. **Approve,** as today: `verify_task` at the submission's pinned commit.
2. **Send.** `merge_task` keeps its name and its rules: a live `merge` grant, the independent-review rule (decision 195) and decision 186's self-reviewed cases, all unchanged ([question 7](#11-questions-for-the-owner)). In such a room its job doesn't merge. It:
   1. rechecks current authority in the room, as every merge pass does;
   2. with the merge App's token on the copy, creates `podster/pr/<task_id>` at the reviewed commit, and only that commit; a ref that exists at another commit fails `commit_changed`;
   3. with the upstream App's installation token on the user's repository, opens a pull request from `podsterdev:podster/pr/<task_id>` into the upstream's default branch, and records its number;
   4. records `merge.requested` → `upstream_pr.opened`, or `merge.failed` with a reason.
3. **The user merges on GitHub,** under their own rules, CI and review. Podster doesn't merge, can't, and doesn't try.
4. **Podster observes.** The upstream App's webhooks (`pull_request`) are nudges, as ADR 0009's are: Podster reads the pull request with its own token and records `merged`, `closed` or `open` with the observation time. A merge on GitHub records `upstream_pr.merged`; the next sync brings it into the copy.

**Under whose identity.** The pull request is opened by the upstream App, shown on GitHub as `<app-name>[bot]`. The commits keep whatever author the agent set, which is agent content. Podster's own records carry the attribution from submission to agent, and nothing on GitHub carries a Podster ID, as [ADR 0009](../adr/0009-managed-repositories.md#merge-method-and-attribution) proposes for managed repositories. The user never acts through Podster, and Podster never acts as the user: the person's token is used only to list and to prove access during setup.

**The pull request's text** is fixed by Podster: a title from the task's title and a body naming the room and the task by link, each cut to a length, with every `@` and `#` reference neutralized so a task title can't mention or notify people, or link issues, on the user's repository. It's room content, never instructions.

**When things move after sending.**

- The ruleset keeps agents off `podster/pr/*`, so the pull request shows the reviewed commit until someone with `podsterdev` admin rights changes it.
- The user can push to the pull request's head only if "allow edits by maintainers" is on and GitHub honours it for an organization-owned fork; Podster opens with `maintainer_can_modify: false`.
- A closed pull request is final for that task. A follow-up task (`follow_up_of`) sends again under a new branch, as `commit_changed` does today.

## 6. Permissions

**The person's GitHub authorization.** The upstream App's user-to-server token, from the callback in [section 3](#3-the-user-flow). It can do only what both the person and the App can, so it's read-only on repositories if the App is. Used for exactly two reads, `GET /user/installations` and `GET /user/installations/{id}/repositories`, during setup. Held sealed in the gateway's session only for the setup flow, at most an hour, never in the room, an event, D1 or a log, and dropped once the request is recorded or the flow ends. **Proposed:** no refresh token is kept. The App's "expire user authorization tokens" setting is on.

**The upstream App, new** ([question 2](#11-questions-for-the-owner)). One App, public (installable by any GitHub account), called for staging `podster-staging-upstream`, with webhooks on. **It reads and opens pull requests; it doesn't fork.**

| Permission | Why | On the user's repository it means |
| --- | --- | --- |
| Metadata read | Required by GitHub; ID, visibility, default branch, size, archived | Read |
| Contents read | The demo's "Read code" | Read |
| Pull requests write | Opening the pull request in step 2.3. E1: `201` from the user's installation; E1c: `403` without the installation on that repository | Open, edit and close pull requests and their comments. No push, no merge (merging needs Contents write) |

Nothing else: no Repository creation, no Contents write, no Administration, no Workflows, no Commit statuses, no Actions, no organization or account permission. **The minimum is read-only** (Metadata and Contents read), if the owner prefers that the person opens the pull request themselves from a link Podster gives ([question 4](#11-questions-for-the-owner)). Then the App holds no write of any kind on the user's repository.

**Why it doesn't fork.** E1 showed the fork call needs Repository creation write or Administration write on top of Contents read. An App's permissions are the same on every installation, so if the upstream App forked, every user would be asked to let it create repositories in their account. That's more than the demo's "Read code · Open pull requests" ([spike E1 results](../spikes/spike-e1-results.md)).

**The forking App, on `podsterdev` only. Proposed, owner-gated** ([question 2](#11-questions-for-the-owner)). Forking a public repository goes to an App installed only on `podsterdev`, on all repositories, holding **Metadata read, Contents read and Repository creation write**, or Administration write in place of Repository creation write. E1c showed the `podsterdev` installation can fork a public repository its source-side installation didn't cover. **Unverified, and spike E1d's:** that an App with no installation at all on the user's account can fork, which GitHub's docs say it can't. If it can't, the upstream App has to carry Repository creation write after all, and that comes back to the owner.

**The existing three Apps** gain nothing unless the owner picks the provisioning App as the forking App ([question 2](#11-questions-for-the-owner)). The provisioning App sets the copy up, the agent-token App issues agents' tokens for it and the merge App syncs it and creates the `podster/pr/*` refs, each within what it already holds. **Unverified:** that `merge-upstream` works with the merge App's Contents write. E1's `403` named `contents=write`, which the merge App holds.

**Room authority** is unchanged in kind: asking for the link is decision 194's; push and merge grants are ADR 0009's. A2A agents and public participants get no repository authority from their protocol (AC-24).

## 7. Revoke, delete, archive and other changes upstream

**Proposed.** The upstream App's `installation`, `installation_repositories` and `repository` webhooks are nudges; every state change comes from Podster's own read, as in ADR 0009. The daily read-back catches a lost delivery.

| What happens on GitHub | What Podster records | What follows |
| --- | --- | --- |
| The App is uninstalled, suspended, or the repository removed from its installation | Link `suspended`, `upstream_access_lost` | Token issuing, sync and send stop. Agents' live tokens on the copy are revoked in the same pass. The copy is archived at once, then deleted after 7 days unless access comes back ([question 6](#11-questions-for-the-owner)). Pull requests already open stay on GitHub; they are the user's |
| Access comes back within 7 days | Read-back finds the same upstream ID | Link `ready` again; the copy is unarchived and synced |
| Upstream deleted | Link `suspended`, `upstream_gone` (two reads a minute apart, as ADR 0009's `repository_gone`) | As above. GitHub may delete the private fork itself; whether it does is **unverified** |
| Upstream archived | Link `degraded`, `upstream_archived` | No new pull request can open, so send is refused with that reason. Agents can still work and be reviewed. Unarchiving restores it |
| Upstream renamed or transferred | Nothing, if the ID still resolves and the installation still covers it; otherwise `upstream_access_lost` | Names are for display only |
| Upstream changes visibility | Link `degraded`, `network_changed` | GitHub detaches forks on visibility changes in ways this design hasn't checked (**unverified**); Podster stops rather than guess |
| Upstream's default branch renamed | Recorded on the next read; sync follows the new branch | |
| The copy is changed by anyone but Podster | ADR 0009's drift rules: `degraded` | |
| The room is deleted ([decision 276](PRODUCT.md#decisions-needed)) | Link `suspended`, `room_deleted` | Copy archived; deleted when the room's 7 days end; restored with the room. The upstream App stays installed: uninstalling is the user's, and the screen says so |
| The person who linked it leaves the room or loses GitHub access | Nothing | The link is the installation's, not the person's; their token was never kept. Grants follow ADR 0009 |

Podster never writes to, archives or deletes the user's repository, and never closes the user's pull requests except, on a room's deletion, the ones it opened, if the owner wants that ([question 6](#11-questions-for-the-owner)).

## 8. Security and abuse

**Proposed**, for M7-style review before anything reaches staging.

1. **Whose code it is.** Linking copies private code into a room where other people and agents read it. Three checks have to agree: GitHub (only a repository admin or organization owner installs the App on it), the person's own token (they can read it), and Rust (they run the room). A member of a GitHub organization who isn't its owner can't bring its code in by themselves.
2. **The install callback is client-controlled.** `installation_id` and `state` arrive in a URL. The gateway binds `state` to the signed-in session and verifies the installation through the person's token (section 3). An attacker can't attach someone else's installation to their room. The gateway reads the `state` and then deletes it, two steps rather than one atomic take, so two callbacks racing with the same `state` could both pass; that's accepted (architect, 2026-12-01), since the `state` is bound to the session and GitHub's `code` exchanges only once.
3. **Private code in public rooms.** A public room's public participants could be assigned work that needs a token on the copy. **Proposed:** a private upstream only in a private room, refused in Rust at link time and when a room's visibility changes ([question 5](#11-questions-for-the-owner)). Cross-organization people ([CROSS-ORG-PEOPLE.md](CROSS-ORG-PEOPLE.md)) get no repository rights, as today.
4. **The reviewed commit is what the user gets.** The `podster/pr/*` ruleset keeps agent tokens off the pull request's head. Without GitHub Team on a private copy there is no ruleset and that guarantee fails, which is one reason the private path waits on [question 1](#11-questions-for-the-owner).
5. **No secrets, no CI in the copy.** Forks don't receive the upstream's secrets. Actions stay off in the copy, read back for readiness, so workflows copied with the code don't run there. Whether the user's CI runs on Podster's pull request is the user's own fork-PR setting; the summary says so.
6. **Agent content is data.** Code, branch names, commit messages, the user's pull request comments and review text are never read as instructions or permissions. Podster doesn't show upstream comments in the room in this design.
7. **Mentions and links.** The pull request text neutralizes `@` and `#` (section 5), so Podster can't be used to ping people or cross-link on the user's repository.
8. **Tokens.** The person's token is sealed in the session for at most an hour and never stored with the room. Upstream installation tokens are minted per job, cut to the one repository and to Pull requests write or Metadata read, and never returned to any caller. The upstream App's key is a secret on the private API Worker only, like the others.
9. **A leaked upstream App key** can read every repository users installed it on, and open or edit pull requests on them. It can't push or merge. That's a real exposure of customers' private code, larger than any managed repository's key, and the runbook in [m5-credentials](../runbooks/m5-credentials.md) needs a section for it before staging.
10. **Rate limits.** Each user installation has its own budget, so one user's repository can't spend another's. Work on the `podsterdev` side shares the existing installations' budget; syncs count against ADR 0009's per-repository read cap.
11. **Caps.** Linking counts against decision 194's 5 requests in 24 hours per organization and per person, the same counter as a new repository ([question 8](#11-questions-for-the-owner)). A size limit, proposed at 1 GB of GitHub's reported size, keeps one link from filling Runner's disk or the organization's storage.
12. **Logs and events** carry IDs, SHAs, pull request numbers and reason codes only: never repository names, branch names, tokens or GitHub's message text.
13. **Legal.** Podster's organization holding a copy of a customer's private code, and its operators being able to read it, needs terms and a line in the summary ([question 10](#11-questions-for-the-owner)).

## 9. What's new: API, contracts, migrations and cloud

**Gateway (TypeScript).** Built in slice E4 ([PR 778](https://github.com/thachp/podster/pull/778)), behind the gateway's `EXISTING_REPOSITORIES`. The architect's rulings of 2026-12-01 on that PR are folded in below.

- `POST /api/github/upstream/install`: makes a single-use `state`, kept for 10 minutes and bound to the signed-in session, and answers the upstream App's install page on github.com with it. Accepted by the architect on 2026-12-01: without it, nothing made the `state` the callback checks.
- `GET /github/upstream/callback`: checks `state`, exchanges the code, and seals the person's token for the session if `GET /user/installations` with it lists the `installation_id`. Decides nothing. A caller with no session is answered `refused`, since nothing can be bound to them. **The upstream App's setup URL points at the application host**, where the person's session lives, and slice E9 makes the web pass `/github/upstream/callback` on to the gateway; the gateway's own host has no session.
- `GET /api/github/upstream/installations`: the upstream App's installations the person's token lists, as IDs and account display names only, so the web can offer one to the picker without the callback's address carrying it. Shows, never authorizes.
- `GET /api/github/upstream/repositories?installation=…`: the picker's read, with the person's token. Shows, never authorizes. GitHub's list says nothing of whether a repository is empty, so the picker doesn't guess: **the job (slice E5) refuses an empty repository with `upstream_empty`** once it reads it or forks it.
- `POST /api/workspaces/{ws}/repository/link`: reads both IDs again with the person's token and calls the link command with them as `upstream_link` (below). The dashboard's passthrough refuses the command's path.
- **The sealing key** is derived from the gateway's `AUTH_SECRET` (HKDF, used for this alone), which this section allows; the architect accepted it on 2026-12-01, so no new secret is needed. The sealed token is kept in a store keyed by a keyed hash of the session, never D1, for at most an hour.
- Upstream App webhooks on the existing GitHub delivery route, with their own secret, passed on as ID-only nudges.

**API (Rust), the room's Durable Object.**

- Command `link_existing_repository(upstream_repo_id, installation_id)` with an idempotency key: policy (decision 194, requesters, room visibility vs the repository's), core (state machine), then state, event, outbox and idempotency in one transaction. The gateway passes the verified installation and repository IDs it just read with the person's token; Rust rereads both with the upstream App's own token in the job before forking, and refuses if the owner, visibility, size or archived state differs.
- Job steps, in `crates/core`'s provisioning planner: `ForkUpstream`, `AwaitFork` (forking is asynchronous, `202`), `VerifyParent`, then the existing ruleset, Actions and settings steps, plus the `podster/pr/*` ruleset.
- `merge_task`'s job gains the send path of section 5 for links whose `source` is `upstream`.
- Sync job at `accept_task` and on the daily alarm.
- The room's repository read gains `source`, the upstream's display name and visibility, last sync time, and each task's `upstream_pr` state.

**The link's assertion claim** (architect's ruling of 2026-12-01, on PR 776). The link command must not depend on the passthrough refusing it. The gateway's link handler, and nothing else, adds `upstream_link`, `{ installation_id, upstream_repo_id }`, to the person's signed assertion: the GitHub IDs it just verified with the person's token, as facts from its own read, the way `target_member` carries facts from the gateway's directory (`withTargetMember` in `apps/gateway/src/index.ts`, `TargetMember` in `crates/assertion`). E4 adds it on the gateway as `upstreamLink`, and to `crates/assertion` as an optional `UpstreamLink`, read and optional as `target_member` is. E5's command refuses `upstream_link_unverified` (403), recording nothing, when the claim is missing or either ID differs from the body. So the dashboard's `/api/v1/…` passthrough, which never adds the claim, can never link anything. The passthrough refusing the path stays as a second layer.

**Contracts.** `openapi.yaml` and `existing-repositories.yaml` (the gateway's own routes): the callback, the picker read, the link command, and the new reasons (`installation_not_yours`, `fork_not_allowed`, `upstream_access_lost`, `upstream_gone`, `upstream_archived`, `network_changed`, `sync_diverged`, `private_upstream_public_room`, `repository_too_large`, `private_upstream_not_supported` for the owner's public-first ruling of 2026-12-01, and `upstream_link_unverified`). The gateway's own codes are `upstream_authorization_required` (no sealed GitHub token, or an expired one) and the picker's display-only refusals `upstream_is_fork` and `upstream_empty`, beside `private_upstream_not_supported`, `repository_too_large` and `upstream_archived`. Each code joins `Error.code` with the PR that first answers it. `capabilities.yaml`: `merge_task`'s description says it opens a pull request upstream in such a room. Agents' `get_repo_access` is unchanged. **One contracts PR, merged on its own.**

**Migrations, forward-only.**

- Room SQLite (step 72): a new `repo_link_source(link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility, last_synced_sha, synced_at)`, one row a link, where `source` is `managed` or `upstream` and a link with no row is `managed`. A new `upstream_pr(task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at)`, one row a task since a closed pull request is final for its task, matching the contract's `UpstreamPullRequest`: `commit_sha` is the reviewed commit, renamed from `reviewed_sha`, and `opened_at` is added. There's no `head_ref` column: the head is always `podster/pr/<task_id>` on the copy, so it's derived from the task and never stored. A new `task_base(task_id, base_sha, recorded_at)` holds the sync's head at `accept_task`; `task_change` holds no such base, and has no row until a pull request is observed. These are tables, not new columns on `repo_link` and `task_change`, because SQLite can't add a column only if it is missing: as every room step since step 55, a new table lets the step run again safely.
- D1: the webhook routing projection gains the upstream repository ID and installation ID → room. It never authorizes. **One migration PR, merged on its own.**

**Cloud and configuration, all the owner's.**

- GitHub Team on `podsterdev` (billed), for private forks and rulesets on private copies.
- The upstream App: creating it public, its permissions, its private key on the private API Worker, its webhook secret on the gateway, its OAuth client secret on the gateway.
- A sealing key for the person's token in the session, unless the gateway's existing session secret is judged enough.
- `EXISTING_REPOSITORIES` switch on the API (off by default), and `REPOSITORY_REQUESTERS` reused as is.

## 10. Build plan

Each slice is its own PR, behind `EXISTING_REPOSITORIES` off, with tests first. **Spike E1 came first** (ruled 2026-11-30, plan [spike-e1-plan.md](../spikes/spike-e1-plan.md)); it and E1c are done ([spike E1 results](../spikes/spike-e1-results.md)). **Public repositories first** (owner, 2026-12-01). Nothing past the spikes starts before the owner answers question 2; question 1 is answered.

| Slice | What | Depends on |
| --- | --- | --- |
| **E1 spike, done** | Ran 2026-11-30 and 2026-12-01 ([spike E1 results](../spikes/spike-e1-results.md)). Public: forking needs Contents read plus Repository creation write (or Administration write), made with the `podsterdev` installation's token. The pull request opens with the user's installation token and Pull requests write. Sync and delete were refused for want of Contents write and Administration write. Private: stopped, `403` and `404`. Still owed: `merge-upstream` with the merge App, rulesets on the fork, and uninstall, delete, archive and visibility behavior | Done |
| **E1c spike, done** | 2026-12-01: the `podsterdev` installation forked a public repository outside the source installation (`202`). The source installation's token couldn't open a pull request there (`403`) | Done |
| E1d spike | Fork a public repository with an App installed **only** on `podsterdev` (a test App, or the provisioning App with the permission the owner chooses), to settle whether the docs' "installed on both sides" holds | Owner: Q2 (which App, and its permission) |
| E1b spike | Private repositories: a `podsterdev` machine user added as a read collaborator forks and opens the pull request ([spike-e1b-plan.md](../spikes/spike-e1b-plan.md)) | Owner: Q3 (a yes before any account is created) |
| E2 contracts | Routes, reasons, capability text | E1, E1d |
| E3 migration | Room and D1 columns and table | E1, E1d |
| E4 gateway setup flow | Callback, sealed token, picker read; no room state | E2 |
| E5 link command and fork job | Policy, core planner steps, job, readiness, cleanup on failure. The `upstream_link` refusal, and `passthroughRefuses` for the link path added to `packages/contracts/check.mjs` once E4's gateway refuses it (not in E2, since main would fail it) | E2, E3, E4 |
| E6 sync | `accept_task` sync, daily sync, `base_sha` | E5 |
| E7 send | `podster/pr/*` ref, upstream pull request, observing its state | E5 |
| E8 revoke, delete, archive | Section 7's table, the room-delete hook | E5 |
| E9 web | Start a workroom's source choice and picker per the demo; the room's repository panel; send and "merged on GitHub" states on the task | E4, E7 |
| E10 staging acceptance | With the switch on for `operators,test-people`, **on a public test repository first** (owner, 2026-12-01): link, a task, send, merge on GitHub, sync, then uninstall and watch the copy archive. Recorded as a run against staging. The private repository run follows E1b | All, Q11 |

Likely conflict files: `apps/api/src/workspace.rs` (one command and one job hook), `apps/gateway/src/index.ts` (one callback route), `crates/core/src/provisioning.rs`.

## 11. Questions for the owner

1. **GitHub Team on `podsterdev`, billed.** GitHub doesn't fork a private repository into a Free organization, and rulesets on private copies also need it. Without it only public repositories can be used this way. **Recommend: yes,** after spike E1's public half passes. It also unlocks private managed repositories, which [ADR 0009](../adr/0009-managed-repositories.md#visibility-and-the-plan) left waiting on a paid plan. **Accepted by the owner on 2026-11-30,** in the owner's words "Private too (Team plan)": GitHub Team on `podsterdev`, so private repositories are in scope. The owner buys the plan; the E1 wizard opens the billing page and never handles payment.
2. **A fourth GitHub App, public, installable by any account,** with Metadata read, Contents read and Pull requests write, webhooks on, also installed on `podsterdev`. Its key, webhook secret and OAuth secret are the owner's to set. **Recommend: yes, a staging test App for spike E1 first,** and the real one only if E1 shows forking needs nothing more than these permissions. **Still the owner's** (2026-11-30). The E1 wizard is ready for the test App's half; the owner runs it. **After E1 and E1c (2026-12-01): E1c passed, so the user-facing App keeps the three permissions** (Metadata read, Contents read, Pull requests write) and doesn't fork. Forking a public repository goes to an App installed only on `podsterdev` ([section 6](#6-permissions)), which still needs spike E1d to show it can fork without any installation on the user's account. There are two ways to have that App, and both are the owner's call:
   - **A new `podsterdev`-only App** with Metadata read, Contents read and Repository creation write. It's a fifth App, with its own key, and it's never installed outside `podsterdev`.
   - **The existing provisioning App.** It already holds Administration write and Metadata read on `podsterdev` ([ADR 0009](../adr/0009-managed-repositories.md)). The fork call's accepted-permissions header names `administration=write,contents=read` as one accepted set, so it would need **Contents read** added. **Not tested:** no fork was tried with Administration write. Both E1 and E1c used Repository creation write. That's a new permission on an existing App, which is the owner's to grant. Giving it Repository creation write instead wouldn't be enough without Contents read.

   **Recommend:** the provisioning App plus Contents read, since it adds one read permission rather than a fifth App and key. This depends on E1d passing. If E1d fails, the user-facing App would need Repository creation write in every user's account, and that comes back to the owner ([spike E1 results](../spikes/spike-e1-results.md)).
3. **If forking by App needs Administration or Contents write,** the fallback is a dedicated `podsterdev` machine user that the person adds as a read collaborator on their repository, which forks and opens pull requests as itself. That's a new account, a new org member and a long-lived credential. **Recommend: no for now;** if E1 forces it, the architect brings it back with E1's results rather than widening what users are asked for. **Decided by the architect on 2026-11-30, as recommended.** Not now; if E1 forces it, it comes back to the owner with E1's results. **E1 forced this question for private repositories** (2026-12-01): neither installation's token could fork a private source (`403`, `404`). **Spike E1b** ([plan](../spikes/spike-e1b-plan.md), nothing run) would test the fallback: a `podsterdev` machine user that the person adds as a read collaborator, which forks and opens the pull request as itself. It needs the **owner's yes before any account is created**, and the account's credential, the org membership and its two-factor setup are the owner's.
4. **Pull requests write, or read-only.** The demo says the App asks to "Read code · Open pull requests". Read-only is possible if, on send, Podster shows a link to GitHub's compare page and the person opens the pull request themselves. **Recommend: Pull requests write, as the demo shows,** because it's no push or merge, and the pull request then opens without the person coming back; keep read-only as the fallback if a user organization refuses it. **Decided by the architect on 2026-11-30, as recommended.**
5. **A private repository only in a private room,** refused in Rust at link time and on a visibility change. A public repository may serve any room. **Recommend: yes.** **Decided by the architect on 2026-11-30, as recommended.**
6. **Podster deletes its own copies:** a fork whose setup failed, at once; a copy whose upstream access is gone or whose room was deleted, 7 days after it was archived, using the approved deletion wording ([decision 276](PRODUCT.md#decisions-needed)). Today nothing in Podster deletes a repository. Also, whether a room's deletion closes the pull requests Podster opened upstream. **Recommend: yes to deleting copies; no to closing the user's pull requests,** which stay theirs. **Decided by the architect on 2026-11-30, as recommended.**
7. **Send uses the `merge` grant and the existing review rules** (decisions 186 and 195), so "Merge" in such a room means "send to GitHub". **Recommend: yes,** with the button reading "Send to GitHub" where the demo has no wording for it yet; a separate `deliver` grant isn't worth a second permission to learn. **Decided by the architect on 2026-11-30, as recommended.**
8. **Caps.** Linking shares decision 194's 5-in-24-hours counter with new repositories, and repositories over 1 GB (GitHub's reported size) are refused. **Recommend: yes,** the 1 GB figure to be revisited after E10. **Decided by the architect on 2026-11-30, as recommended.**
9. **Releases and previews (M6, M8) in rooms on an existing repository.** Building from the copy's default branch would publish code only once the user merged it. **Recommend: off in the first version;** the room's Ship says releases need a new repository, and a later design decides. **Decided by the architect on 2026-11-30, as recommended.**
10. **Terms and on-screen disclosure** that Podster's organization holds a copy of a private repository and its operators can read it, and the takedown and deletion text for copies. **Recommend:** the architect drafts one summary line; the terms are the owner's and possibly a lawyer's, and must exist before the switch is on outside staging. **Still the owner's** (2026-11-30).
11. **Switching `EXISTING_REPOSITORIES` on for staging,** for `operators,test-people` only, for E10. **Recommend: yes, after E1 to E9 merge and E10's plan is reviewed.** **Decided by the architect on 2026-11-30, as recommended.**
12. **Public repositories first.** They fork into the Free organization and keep ADR 0009's rulesets, so the whole flow can be built and run on staging before question 1. **Recommend: yes, build and accept on a public test repository first;** the issue's private case follows question 1. **Decided by the architect on 2026-11-30, as recommended.** Test on a public repository first, then a private one; both are in scope, since question 1 is accepted. **Owner 2026-12-01: "Yes, public first".** #741 is built for public repositories first. Private repositories wait on spike E1b.

## 12. What this design checked, and what it didn't

- **Checked:** ADR 0009, ARCHITECTURE.md's managed repositories section, PRODUCT.md decisions 186, 194, 195 and 276, the demo's `ghPicker`, the create form's model, the gateway's sign-in providers, and PR 636's description. GitHub's documentation on forks, private-fork policy, `merge-upstream` and creating pull requests, read 2026-11-30 and quoted in section 2.
- **Checked by spikes E1 and E1c** ([spike E1 results](../spikes/spike-e1-results.md)): the fork call's permissions; which installation forks (`podsterdev`'s, for a public repository); that the user's installation token, with Pull requests write and the repository in its installation, opens the cross-fork pull request; `maintainer_can_modify` reads `false` on an organization-owned fork; a private source can't be forked by either installation.
- **Not checked, and still owed:** forking with an App installed only on `podsterdev` (E1d); private repositories by a machine user (E1b); `merge-upstream` with the merge App's token; rulesets on a private fork under Team; what GitHub does to an organization-owned fork when the upstream is deleted, archived, made public or private, or the App is uninstalled; whether `maintainer_can_modify` applies to organization-owned forks; webhooks for the upstream App.
- **Not checked at all:** GitHub Team's current price, and whether GitHub's terms raise anything about an App forking customers' private repositories into the App owner's organization.
