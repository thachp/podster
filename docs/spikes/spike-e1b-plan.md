# Spike E1b plan: private repositories through a machine user

**Proposed,** 2026-12-01, a plan only. Nothing here has run, and **no account is created before the owner says yes** ([question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)). It's the private-repository half of [Use an existing GitHub repository](../spec/EXISTING-REPO.md), issue 741, which the owner put after public repositories on 2026-12-01 ("Yes, public first").

## Why

In [spike E1](spike-e1-results.md), no App installation token could fork a private repository into `podsterdev`. The source installation got `403`, since it can't create there. The `podsterdev` installation got `404`, since it can't see the source. A person who can read the source and create repositories in `podsterdev` can do both, so question 3's fallback is a dedicated `podsterdev` machine user that the repository's owner adds as a read collaborator.

## The question

Can a `podsterdev` machine user, holding only **read** on a user's private repository, do all three of these as itself, with GitHub Team on `podsterdev`?

1. Fork it into `podsterdev`, keeping it private, and tied to the source by `parent.id`.
2. Open a pull request on the source from that fork's `podster/pr/*` branch.
3. Have the fork synced by the merge App, and deleted by the App that holds Administration write.

It also records what happens to the fork when the collaborator is removed, and when the source is deleted.

## Needs from the owner, before anything runs

- **A yes to create the machine user,** a new GitHub account, and add it to `podsterdev`. Its sign-in, two-factor setup and recovery are the owner's, done by a wizard. The agent never sees a password or one-time code.
- **Its credential,** a fine-grained token limited to what the spike needs, saved by the owner under `~/.podster/`, and deleted after the spike.
- **One throwaway private repository** in the test organization, which the owner creates, adding the machine user as a **read** collaborator and accepting any invitation as that user. This step is a person acting on GitHub, which the plan's stop rules name, so it's recorded as part of the flow.

## Calls (each `GET` free; the guard allows only these writes)

| Step | Who | Call |
| --- | --- | --- |
| 0 | Machine user | `GET /repos/{source}`: `private: true`, `permissions.pull: true`, `push: false` |
| 1 | Machine user | `POST /repos/{source}/forks` into `podsterdev` as `e1b-fork-private-<date>`, `default_branch_only: true`; then poll `GET` |
| 2 | Machine user | `GET` the fork: `fork`, `parent.id`, `private: true`, owner `podsterdev` |
| 3 | Fixture (owner's `gh`) | One commit on a `podster/pr/e1b-<n>` branch of the fork, standing in for the merge App |
| 4 | Machine user | `POST /repos/{source}/pulls` from `podsterdev:podster/pr/e1b-<n>`, then `PATCH` it to `closed` |
| 5 | Fixture | Remove the collaborator; `GET` the fork and record whether it survives |
| Clean-up | Fixture | `DELETE` the fork; the owner deletes the source repository and the machine user |

## Pass, and stop

**Pass:** steps 1, 2 and 4 succeed with read access only, and the fork stays private.

**Stop:** any of these sends the question back to the owner, with no retry using wider access.

- a step needs more than read on the source;
- the fork isn't private;
- the flow needs the user to do more than add a read collaborator.

## Not in this plan

- The user-facing flow for adding the collaborator.
- Rate limits on a single machine user across many rooms.
- Terms and disclosure ([question 10](../spec/EXISTING-REPO.md#11-questions-for-the-owner)).
