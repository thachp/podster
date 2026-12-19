# Agent-token rulesets: branches other than the default

**Status: Accepted, [ruling 130](RULINGS.md#ruling-130)** (architect, 2026-12-18, under the owner's delegation), on all four questions in section 4 as recommended, with question 3 settled as written there. Written 2026-12-18 for the [M7 security review](../security/m7-review.md)'s F-6 (S-21), and the ruleset design that [M5's plan](../m5-plan.md#owed-before-production) says is owed before production. Nothing here is built. Nothing here has run against GitHub except what is marked **Verified**, with its source. **GitHub's documentation** means docs.github.com, read on 2026-12-18 and not run. The building waits on the owner's spike items at the end of section 4. The M7 review's F-6 row cites `repository.ts:495-520`; that reference is stale, and Runner's push is now at `apps/runner/src/core/repository.ts:542`.

## 1. Today

- **The token.** The agent-token App (`GITHUB_AGENT_APP_ID`, `apps/api/src/github.rs:1160-1180`) mints each agent's token, cut down to one repository with `TokenPermissions::AGENT`: Contents write, Pull requests write, Metadata read, nothing else (`crates/core/src/repo_access.rs:73`). The App holds no Administration ([ADR 0009, Three Apps](../adr/0009-managed-repositories.md#three-apps)).
- **What the rulesets cover.** The provisioning App (Administration write, Metadata read; `crates/core/src/provisioning.rs:251`) makes the rulesets at setup. A managed repository gets `podster-review` (`pull_request` and `podster/review` pinned to the merge App, no bypass) and `podster-update` (`update`, bypass the merge App alone), both on `~DEFAULT_BRANCH` (`provisioning.rs:12`; bodies at `apps/api/src/github.rs:785`). A separate Release branch is added to both, with `creation` and `deletion` in `podster-update` ([RELEASE-BRANCHES.md 3.4](RELEASE-BRANCHES.md)). A working copy gets `podster-update` and `podster-pr` (`creation`, `update`, `deletion` on `refs/heads/podster/pr/*`, bypass the merge App; `provisioning.rs:16`, `github.rs:767`), and no review ruleset ([EXISTING-REPO.md section 4](EXISTING-REPO.md)).
- **How provisioning makes them.** `missing_steps` (`provisioning.rs:920`) reads the repository back and plans only what is missing. It never edits a rule, except the one removal of a pre-2026-12-02 copy's review ruleset. `verify_ready` (`:1013`) passes only on exactly those rulesets: `kind()` (`:724`) classifies each by rule types, and any other ruleset is `unexpected_ruleset`. `check_ruleset` (`:756`) requires `target` `branch`, no `exclude`, and the exact bypass list. The read-back lists at most 5 rulesets (`github.rs:97`, `:1011`).
- **What the token can still do** (S-21). By GitHub's permission model, Contents write lets it create, fast-forward, force-push and delete any branch the rulesets don't cover, another task's `podster/<task>` included. It can also create and delete tags, and create, edit and delete releases and their assets. GitHub's documentation for releases says only "Users with push access to the repository can create a release". Pull requests write lets it edit, close or comment on any pull request in the repository. Today only Runner's code holds it back: it pushes exactly `refs/heads/podster/<task>`, with no `+` and no tags (`apps/runner/src/core/repository.ts:542`, `:252`). The token never enters a container.

## 2. Proposal

### What GitHub rulesets can and can't express (GitHub's documentation)

- **Can:** a ruleset targets `branch`, `tag` or `push`. `ref_name` takes fnmatch `include` and `exclude` lists, plus `~DEFAULT_BRANCH` and `~ALL`. In fnmatch, `*` doesn't match `/`. The rules include `creation`, `update`, `deletion` and `non_fast_forward`: "only users with bypass permissions can create / push to / delete" matching refs. Bypass actors are `Integration`, `OrganizationAdmin`, `RepositoryRole`, `Team`, `DeployKey` or `User`, with mode `always`, `pull_request` or `exempt`. Rules from several rulesets on one ref "are aggregated", and "the most restrictive version of the rule applies". The limit is "up to 75 rulesets per repository" ([about rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets), [available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets), [REST](https://docs.github.com/en/rest/repos/rules)).
- **Can't:** no rule depends on who created a branch or which task a token serves. A ruleset applies to every actor except its bypass list, and a bypass is per App, not per token. So "only your own task branch" is impossible. Any token that may write `podster/*` may fast-forward any branch there, and creating a `podster/<other>` branch can't be refused either. No rule covers releases. A release needs a tag, so a tag ruleset should stop a release that would create a new tag (unverified, spike item S2). It can't stop a release on a tag that already exists, or a **draft** release, which creates no tag until it is published.

### The three new rulesets

Provisioning adds these on every repository Podster sets up, managed or working copy, beside the existing ones. The provisioning App makes them through the same `POST /repositories/{id}/rulesets`.

| Ruleset | Target, include / exclude | Rules | Bypass | Effect on an agent token |
| --- | --- | --- | --- | --- |
| `podster-branches` | branch, `~ALL` / `refs/heads/podster/*` | `creation`, `update`, `deletion`, `non_fast_forward` | merge App (`Integration`, `always`) only | No write to any branch outside `podster/<one-segment>`. That includes `podster/pr/*` (two segments), every Release branch and anything a person names later, with no per-branch edits needed. |
| `podster-tasks` | branch, `refs/heads/podster/*` / none | `non_fast_forward`, `deletion` | merge App only | May create and fast-forward a task branch. May never force-push or delete one, its own included. |
| `podster-tags` | tag, `~ALL` / none | `creation`, `update`, `deletion` | **none** | No tag, so no published release with a new tag (S2) |

- **Release branches** stay the merge App's alone: `podster-branches` covers them through `~ALL`, so creating, moving or deleting one is the merge App's, and `podster-review` still pins what lands there. R4's ruleset move is unchanged. Validation already keeps Release branch names out of `podster/` (`crates/core/src/release_branches.rs:62`).
- **Bypass, exactly:** the merge App alone on `podster-branches` and `podster-tasks`, and nobody on `podster-tags`. No organization admin, role, team or deploy key. Spike R1 saw an organization owner who wasn't a bypass actor refused ([RELEASE-BRANCHES.md](RELEASE-BRANCHES.md)).
- **Known limits, accepted by ruling 130.** These still get through:
  - **Another task's branch.** An agent's token may fast-forward another task's `podster/<task>` branch. That's accepted because the merge job merges only at the reviewed `sha` (`409`, then `merge.failed commit_changed`; ADR 0009).
  - **Stray branches.** It may create a stray `podster/<x>` branch, but can never delete or rewrite one.
  - **Draft releases**, with assets, visible only to people with push access.
  - **Releases on a tag a working copy already carries**, if `default_branch_only: true` (`apps/api/src/github/upstream.rs:327`) brought any (unverified, S3).
  - **Pull-request edits**, which rulesets don't cover at all.
- **Working copies** (copy plus PR, [EXISTING-REPO.md](EXISTING-REPO.md)) get the same three. `merge-upstream`, a renamed default branch made and the old one deleted, and `podster/pr/*` refs are all merge App writes, which it bypasses. `podster-pr` stays as it is, although `podster-branches` now covers the same refs. The person's own repository is never touched, and Podster has no write there. A private copy needs GitHub Team, which is already accepted; rulesets there are unverified.
- **No new App permission.** The provisioning App's Administration write made rulesets naming a bypass actor (**Verified**, ADR 0009, `201`). That a `tag` target needs nothing more is unverified (S1). If it does, that becomes an owner item. Organization rulesets would need an organization permission, so they aren't used.
- **Backfill.** Existing links get the three added by the read-back that already runs (daily, before a token or a send, and an operator's recheck), only while the link's new `branch_rules_at` is null. The read-back adds, never edits. Once all three read back exactly, it sets `branch_rules_at`. After that, a missing or changed one is judged as today (`ruleset_missing`, `ruleset_differs`, `bypass_differs`), so a rule someone removed is never silently put back.

### Staging check, with a real token (the run comes later)

Run on one managed repository and one public working copy on `podsterdev`, after the backfill. Use an agent token from `get_repo_access` for an accepted task. Each step names the status it expects, and after each, the branch and tag lists must be unchanged:

1. Make `other` with `POST git/refs`, expecting `422`; `git push` to it, expecting non-zero (GH013).
2. Push to the default branch, a Release branch and `podster/pr/x`, each refused.
3. Fast-forward its own task branch, expecting success; force-push to rewind it, refused; delete it through the API and through `git push :ref`, both refused.
4. Make `podster/other`, which is allowed. Record that.
5. Make a tag through `git/refs` and through `git push`, both refused. Create a release with a new `tag_name`, refused (S2). Create a draft release, recording what GitHub answers.
6. Controls: the merge App merges a reviewed task, creates a Release branch (R4) and syncs a copy. The provisioning token reads back exactly the expected rulesets with their bypass lists.
7. Backfill: a link set up before the change gains the three and stays `ready`. Then remove one by hand in a scratch repository, and the next read degrades it.

## 3. Impact, tests and failure cases

- **Contracts:** none. No route, capability or new reason code; the existing ruleset reasons are reused. **Migration:** one room step adding a nullable `branch_rules_at` to `repo_link`.
- **Readiness read-back fix, required by ruling 130:** raise the 5-ruleset read limit and fail closed on a longer list (below).
- **Core** (`provisioning.rs`): three new `Kind`s, so `kind()` tells `podster-branches` (four types, include `~ALL`) from `podster-pr`. `check_ruleset` accepts `target` `tag` for `podster-tags` and the one `exclude` for `podster-branches`, with an empty bypass list on `podster-tags`. Three `SetupStep`s; `missing_steps` and `verify_ready` take a `backfill` flag; `cover_edits` ignores the new kinds. The read-back limit goes from 5 to 8, and a list longer than the limit **fails closed** rather than being cut off by `take()`. With five Podster rulesets, a sixth could otherwise go unread.
- **Unit tests:** fresh setup plans all three; managed and copy ready only with exactly the full set; each new ruleset missing, inactive, with an extra bypass, a wrong include or exclude, or a wrong target; additive-only backfill while `branch_rules_at` is null and judged normally after; too many rulesets fails closed; a Release-branch move leaves the new three alone.
- **API specs:** `apps/api/test/fake-github.ts` `readyRulesets`, and `provisioning`, `repo-readiness`, `release-branches` and `existing-repo-link` specs.
- **Runner:** per the cross-component rule, `REQUIRED_RULES`, `COPY_REQUIRED_RULES` and `checkProtected` (`repository.ts:77`, `:322`) only require rules to be present on the default branch, so they're unaffected. The fake GitHub's ruleset model needs the new rules. Optional hardening once every link is backfilled: Runner also reads the rules for its task branch and requires `non_fast_forward` and `deletion`.
- **Staging script outline:** `e2e/branch-rules-staging.mjs`, built on `e2e/m5-staging-lib.mjs`, with section 2's steps as checks pinned to the statuses seen. Its child processes use `e2e/child-env.mjs`.
- **Backfill fails partway:** each add is one call, and the next read adds only what's still missing. While `branch_rules_at` is null, a failed add leaves the link `ready`, logged by IDs. After 3 failed passes it records a new operator finding code (`branch_rules_backfill_failing`), which feeds the operator alerts of [ruling 123](RULINGS.md#ruling-123). The production gate requires every managed repository's `branch_rules_at` to be set (question 3).
- **Ruleset limit:** Podster uses at most 6 of 75. Any other ruleset already fails readiness as `unexpected_ruleset`, so the limit is only reached on a repository that is already degraded. A `422` on create is a failed add.
- **A repository admin removes or edits one:** after backfill, the next read degrades the link with that reason, exactly as today's two rulesets do. Anyone holding Administration (the provisioning key, an organization owner) can still remove them, as ADR 0009 says.

## 4. Questions for the architect, answered by ruling 130

1. **Bypass on `podster-tags`: none.** Nothing in Podster makes tags. A future feature that needs them adds the bypass with its own ruling.
2. **Releases the rulesets can't stop: accepted and recorded.** These are draft releases, and releases on tags a working copy already carries. Both are named in section 2's known limits. Drafts are private to people with push access, and only Runner's code holds the token. Revisit if a token ever leaves Runner's process.
3. **A backfill that keeps failing:** the link stays `ready` while `branch_rules_at` is null. After 3 failed passes, Podster records a new operator finding code, which feeds the operator alerts of [ruling 123](RULINGS.md#ruling-123). The cutoff for degrading is "before production": the production gate requires every managed repository's `branch_rules_at` to be set. No calendar date for now.
4. **Another task's branch: fast-forwards are accepted.** The merge job merges only the reviewed commit, and force-push and delete are refused for everyone. The broker stays the fallback ([M7 plan, decision 229](../m7-plan.md)).

**Owner items, before the build starts:**
- **The spikes.** S1: the provisioning App creates and reads back a `tag` ruleset. S2: a release with a new `tag_name` is refused under `podster-tags`. S3: whether a `default_branch_only` fork carries tags. Also check whether `~ALL` works for a `tag` target; if it doesn't, use `refs/tags/*` plus `refs/tags/**/*`. Each needs real GitHub App tokens on `podsterdev` repositories, so each needs the owner's go-ahead or the owner running it.
- **A new permission, if S1 shows one is needed.** If a tag ruleset needs a permission the provisioning App lacks, granting it is the owner's.
