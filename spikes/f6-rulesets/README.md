# F-6 spikes S1–S3: tag, branch and task rulesets against real App tokens

**Status: run once on 2026-12-22 UTC against `podsterdev`, on the owner's go-ahead of 2026-12-21 ("you go ahead").** Every row below was seen once. Nothing builds on this folder. Its results go into [AGENT-TOKEN-RULESETS.md](../../docs/spec/AGENT-TOKEN-RULESETS.md), section 4.

It answers the three owner spike items of that spec: S1, whether the provisioning App can make and read back a `tag` ruleset with no bypass, and whether `~ALL` works as a tag include; S2, what an agent-token App token can still do under the three proposed rulesets, and whether the merge App bypasses them; S3, whether a `default_branch_only` fork carries the upstream's tags.

## How it ran

```
F6_ORG=podsterdev F6_CONFIRM_ORG=podsterdev \
F6_PROVISION_APP_ID=<id> F6_AGENT_APP_ID=<id> F6_MERGE_APP_ID=<id> \
node spike.mjs
```

- **Apps and keys.** The three staging Apps, with their existing keys from `~/.podster/<name>` (`F6_KEY_DIR`, default the staging key folder): provisioning (Administration write, Contents read, Metadata read), agent-token (Contents write, Pull requests write, Metadata read) and merge (Contents write, Pull requests write, Commit statuses write, Actions read, Metadata read), as each installation reported them. No App's settings or permissions were changed.
- **Tokens.** The provisioning App's whole-installation token made the repositories and rulesets. The agent token was minted as `TokenPermissions::AGENT` asks, narrowed to the one repository with Contents write, Pull requests write and Metadata read. The merge App's token was narrowed to the one repository with Contents write. The fork token was minted as `ForkApp::Provisioning` asks: Administration write, Contents read, Metadata read. All five tokens were revoked at the end (`204` each).
- **git.** Pushes ran real `git push` with the token given only through `GIT_ASKPASS`, with no credential helper and no global or system git config, so nothing reached the keychain or disk. The child environment is `e2e/child-env.mjs`'s allow-list plus the askpass variable.
- **Repositories left behind,** all public, named `spike-f6-<date>-<rand>-rules`, `-up` and `-fork`. The script deletes nothing: deleting is permanent and is the owner's call.
- **Results** went to `results/<stamp>.json`, which is git-ignored. They hold status codes, GitHub's messages and git's refusal lines, never a token. `node --test spike.test.mjs` checks the bodies and guards offline.

## Results

### S1: the provisioning App makes `podster-tags`

| Step | What GitHub did | Verdict |
| --- | --- | --- |
| Create `podster-tags`: target `tag`, include `~ALL`, exclude none, rules `creation`, `update`, `deletion`, bypass `[]` | `201`, include echoed `["~ALL"]`, bypass `[]` | **Verified.** No new permission: Administration write is enough. `~ALL` works for a tag target, so the `refs/tags/*` fallback wasn't needed and wasn't tried |
| Create `podster-branches`: branch, include `~ALL`, exclude `refs/heads/podster/*`, four rules, bypass the merge App (`Integration`, `always`) | `201`, include, exclude and bypass echoed | Verified |
| Create `podster-tasks`: branch, include `refs/heads/podster/*`, `non_fast_forward` + `deletion`, bypass the merge App | `201` | Verified |
| List, then read each back by ID, straight after creation and again at the end | `200`; all three `active`, target, include, exclude, rule types and bypass list exactly as sent, both times | Verified |

### S2: the agent token under the three rulesets

A tag, `pre-existing`, was made by the merge App before any ruleset, for the existing-tag limit.

| Step (agent token unless named) | What GitHub did | Verdict |
| --- | --- | --- |
| Create a tag through `POST git/refs` | `422` "Reference update failed" | Refused |
| Push a tag with `git push` | rejected, GH013 "Cannot create ref due to creations being restricted." | Refused |
| Create a published release with a new `tag_name` | `422` "Validation Failed": `pre_receive` "Repository rule violations found … Cannot create ref due to creations being restricted.", and "Published releases must have a valid tag" | **Verified: refused**, no tag made |
| Create a **draft** release with a new `tag_name` | `201`, `draft: true`; no tag made | Allowed, as the spec's known limit says |
| Publish that draft (`PATCH draft: false`) | `422`, the same two errors as above | Refused: a draft can't become a published release while `podster-tags` holds |
| Create a release on `pre-existing` | `201` | Allowed, as the spec's known limit says |
| The merge App creates a tag through `POST git/refs` | `422` "Reference update failed" | Refused: `podster-tags` has no bypass, so nobody makes tags |
| Create branch `other` through `POST git/refs` | `422` "Reference update failed" | Refused |
| `git push` a new branch `other` | rejected, GH013 "Cannot create ref due to creations being restricted." | Refused |
| `git push` a fast-forward of the default branch | rejected, GH013 "Cannot update this protected ref." | Refused |
| `git push` a new `podster/pr/x` (two segments) | rejected, GH013 "Cannot create ref …" | Refused: `*` doesn't match `/`, so `podster-branches` covers it |
| `git push` a new `podster/x` | accepted, new branch | Allowed |
| `git push` a fast-forward of `podster/x` | accepted | Allowed |
| `git push` a force-push rewinding `podster/x` | rejected, GH013 "Cannot force-push to this branch" | Refused |
| Force-update `podster/x` through `PATCH git/refs`, `force: true` | `422` "Repository rule violations found … Cannot force-push to this branch" | Refused |
| Delete `podster/x` through `DELETE git/refs` | `422` "… Cannot delete this branch" | Refused |
| Delete `podster/x` with `git push :ref` | rejected, GH013 "Cannot delete this branch" | Refused |
| Create `podster/other` through `POST git/refs` | `201` | Allowed, as the spec's known limit says |
| The merge App fast-forwards the default branch (`PATCH git/refs`) | `200` | Bypasses |
| The merge App creates branch `release-x` | `201` | Bypasses |
| The merge App force-updates `podster/x` | `200` | Bypasses |
| The merge App deletes `podster/other` (`DELETE git/refs`) | `204` | Bypasses |
| The merge App deletes `release-x` with `git push :ref` | accepted; git printed "Bypassed rule violations … Cannot delete this branch" | Bypasses |

At the end the repository held branches `main` (moved only by the merge App) and `podster/x` (rewound only by the merge App), tag `pre-existing` only, and releases `pre-existing` (published) and `agent-draft` (draft, no tag). Every refused step left the refs unchanged.

### S3: a `default_branch_only` fork and tags

The upstream, made by the provisioning App, held branches `main` and `side` and a lightweight tag `v0.1` on `main`'s head commit, made by the merge App.

| Step | What GitHub did | Verdict |
| --- | --- | --- |
| Fork it with `POST /repositories/{id}/forks`, `organization` the same organization, a new `name`, `default_branch_only: true`, as `upstream.rs` does | `202`, fork named as asked, parent the upstream. `X-Accepted-GitHub-Permissions` named `administration=write,contents=read; contents=read,repository_creation=write`, as spike E1 found | Allowed, even into the organization that owns the upstream |
| Read the fork's branches and tags (fork token, then anonymously, then `git ls-remote`) | branches `main` only; tags `[]`; refs `HEAD` and `refs/heads/main` only | **Refuted: the fork carries no tags**, not even one on the default branch's head |

So a working copy made this way starts with no tags, and with `podster-tags` in place none can be added. The spec's "releases on a tag a working copy already carries" limit doesn't arise for copies made by this call. It was seen once, with one lightweight tag; an annotated tag wasn't tried.

## Not covered

- One run, on public repositories in a Free organization. A private copy (GitHub Team) wasn't tried.
- The existing `podster-review`, `podster-update` and `podster-pr` rulesets weren't on the test repository, so how they aggregate with the new three wasn't seen. Pull-request edits weren't tried, since no ruleset covers them.
- Release assets on a draft weren't tried. An annotated tag in S3 wasn't tried.
- Podster's provisioning code, the backfill and the staging check of section 2 weren't run; this spike used direct calls.
