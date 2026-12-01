# Spike E1 plan: forking a user's repository by App

**Proposed,** 2026-11-30, for the architect, as the plan for spike E1 in [Use an existing GitHub repository](../spec/EXISTING-REPO.md#10-build-plan) (issue 741). Nothing here has run. The spike runs only after the owner has run [`scripts/wizards/existing-repo-e1.sh`](../../scripts/wizards/existing-repo-e1.sh), and its results go in `spikes/existing-repo-e1/` with dates and counts, as ADR 0009's spike did.

It answers the question every later slice waits on: **can one App with only Metadata read, Contents read and Pull requests write fork a user's repository into `podsterdev`, and open a pull request from that fork on the user's repository?** If it can't without more, the design stops and comes back to the owner ([question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)).

## What it uses

Everything comes from the wizard, in `~/.podster/existing-repo-e1/`:

| Name | What |
| --- | --- |
| `app.pem` | The test App's private key. Read into memory only; never logged, printed or put on a command line |
| `E1_APP_ID`, `E1_APP_SLUG` | The test App `podster-e1-test-<date>`: public, Metadata read, Contents read, Pull requests write, webhook off |
| `E1_PODSTERDEV_INSTALLATION_ID` | Its installation on `podsterdev`, all repositories |
| `E1_TEST_OWNER`, `E1_TEST_INSTALLATION_ID` | The test account standing in for a user, and the App's installation there, on the two repositories only |
| `E1_PUBLIC_REPO`, `E1_PRIVATE_REPO` | The throwaway sources, `<owner>/podster-e1-public-<date>` and `<owner>/podster-e1-private-<date>`, each with a README |

Tokens, made at the start of each run and held in memory:

- **JWT:** the App's, 9 minutes, for `/app` calls.
- **T_dest:** an installation token for `podsterdev`, from `POST /app/installations/{E1_PODSTERDEV_INSTALLATION_ID}/access_tokens`.
- **T_src:** an installation token for the test account, from `POST /app/installations/{E1_TEST_INSTALLATION_ID}/access_tokens`.
- **Fixture:** the owner's `gh` sign-in, only for what stands in for other actors: a commit on the source (the user working), a branch on the fork (the merge App, which in the design creates `podster/pr/*`), and removing what the spike made. It's never used for a call whose answer the spike is measuring.

**Guard.** The runner refuses any request that isn't a `GET`, unless it's exactly one of these, where `{source}` is `E1_PUBLIC_REPO` or `E1_PRIVATE_REPO` and `{fork}` is `podsterdev/e1-fork-public-<date>` or `podsterdev/e1-fork-private-<date>`:

| Who | Method and path | Step |
| --- | --- | --- |
| App (JWT) | `POST /app/installations/{E1_PODSTERDEV_INSTALLATION_ID}/access_tokens`, `POST /app/installations/{E1_TEST_INSTALLATION_ID}/access_tokens` | Tokens |
| App | `POST /repos/{source}/forks` | 1 |
| App, then fixture | `POST /repos/{fork}/merge-upstream` | 3.2 |
| App | `POST /repos/{source}/pulls`, `PATCH /repos/{source}/pulls/{number}` with only `{"state": "closed"}` | 4.2, 4.4 |
| App, then fixture | `DELETE /repos/{fork}` | 5, cleanup |
| Fixture | `PUT /repos/{source}/contents/e1-upstream-<n>.md` on the default branch | 3.1 |
| Fixture | `POST /repos/{fork}/git/refs` for `refs/heads/podster/pr/e1-<n>` only | 4.1 |
| Fixture | `PUT /repos/{fork}/contents/e1-change-<n>.md` on `podster/pr/e1-<n>` only | 4.1 |
| Fixture | `PATCH /repos/{source}/pulls/{number}` with only `{"state": "closed"}`, for a pull request this run opened | Cleanup |

Nothing else is written: no other repository, file, branch or setting, on either account. Every line it writes goes through a redactor (the key, JWTs, `ghs_` tokens). Logs keep IDs, statuses and the `X-Accepted-GitHub-Permissions` header, never file contents.

## The calls, for each source

Run the whole sequence for **`E1_PUBLIC_REPO` first**. Run it for **`E1_PRIVATE_REPO` only after** the public run passes and `podsterdev`'s plan reads `team` ([question 12](../spec/EXISTING-REPO.md#11-questions-for-the-owner)). `<kind>` is `public` or `private`; the fork's name is `e1-fork-<kind>-<date>`, so it can't clash with a managed repository.

On every `403` or `404`, record the status, GitHub's `message` and the `X-Accepted-GitHub-Permissions` response header, which names the permissions GitHub would have accepted. That header is the answer for any call that fails.

### 0. Preflight (reads)

| Call | Token | Answer it needs |
| --- | --- | --- |
| `GET /app` | JWT | `id` is `E1_APP_ID`; `permissions` exactly `{contents: read, metadata: read, pull_requests: write}` |
| `GET /app/installations` | JWT | The two installations, live; `podsterdev`'s `repository_selection` is `all` |
| `GET /repos/{source}` | T_src | `id` (call it `SOURCE_ID`), `default_branch`, `private` matching `<kind>`, `allow_forking` |
| `GET /orgs/podsterdev` | Fixture | `plan.name`, recorded; must be `team` before the private run |

### 1. Fork into `podsterdev`

`POST /repos/{source}/forks` with `{"organization": "podsterdev", "name": "e1-fork-<kind>-<date>", "default_branch_only": true}`.

GitHub's docs say the App must be installed on both sides but not whose token makes the call. Try **T_src first**, and only if that's refused, **T_dest**. Stop after the first `202`.

Then poll `GET /repos/podsterdev/e1-fork-<kind>-<date>` with T_dest every 5 seconds, for at most 5 minutes, until it answers `200` and `GET /repos/podsterdev/e1-fork-<kind>-<date>/branches/{default_branch}` answers `200`.

Answers: which token worked; each attempt's status and accepted-permissions header; seconds until the fork was readable.

### 2. Read the parent ID

`GET /repos/podsterdev/e1-fork-<kind>-<date>` with T_dest.

Answers: `fork` is `true`; `parent.id` and `source.id` are `SOURCE_ID`; `private` and `visibility` match the source; `owner.login` is `podsterdev`. This is how Podster will tie a copy to its upstream, by ID, never by name.

### 3. Merge upstream

1. Fixture: add one commit to the source's default branch (`PUT /repos/{source}/contents/e1-upstream-<n>.md`, a one-line file). Record its sha.
2. `POST /repos/podsterdev/e1-fork-<kind>-<date>/merge-upstream` with `{"branch": "<default_branch>"}`, using **T_dest**.
3. `GET /repos/podsterdev/e1-fork-<kind>-<date>/branches/{default_branch}` with T_dest.

Answers: the status, and the accepted-permissions header if refused. **A `403` asking for `contents=write` is expected and isn't a stop:** the design gives syncing to the existing merge App, which holds Contents write on `podsterdev`, not to the new App. If it's refused, the fixture runs the same call so the fork is level before step 4, and the merge App half stays owed (below). If it's `200`, the branch's head is the commit from step 3.1.

### 4. Open a pull request upstream from the fork

1. Fixture: on the fork, create `podster/pr/e1-<n>` from the default branch's head and add one commit to it (`POST …/git/refs`, then `PUT …/contents/e1-change-<n>.md` with `branch`). Record the sha. In the design the merge App does this.
2. `POST /repos/{source}/pulls` with T_src: `{"title": "Spike E1 test", "head": "podsterdev:podster/pr/e1-<n>", "base": "<default_branch>", "body": "Spike E1. Safe to close.", "maintainer_can_modify": false}`.
3. `GET /repos/{source}/pulls/{number}` with T_src.
4. `PATCH /repos/{source}/pulls/{number}` with T_src, `{"state": "closed"}`.

Answers: the create's status (`201` expected); `user.login` is `<E1_APP_SLUG>[bot]`; `head.repo.full_name` is the fork and `head.sha` is the sha from 4.1; `maintainer_can_modify` as GitHub reports it for an organization-owned fork; the close's status. If step 2 is refused with T_src, try once with T_dest and record both; neither token gets wider permissions to make it pass.

### 5. Delete the fork

`DELETE /repos/podsterdev/e1-fork-<kind>-<date>` with T_dest.

Answers: the status and accepted-permissions header. **A `403` asking for `administration=write` is expected and isn't a stop:** deleting a copy belongs to whichever existing `podsterdev` App holds Administration write ([question 6](../spec/EXISTING-REPO.md#11-questions-for-the-owner)), never to the App users install. If it's refused, the fork is removed by the owner (in the browser, or with `gh repo delete` once their `gh` has the `delete_repo` scope, which is theirs to grant), and the spike checks it's gone with `GET` (`404`).

## Pass

Both sources, in order, with the App's three permissions unchanged:

- step 1 answers `202` with one of the two tokens, and the fork is readable within 5 minutes;
- step 2 shows the fork tied to the source by `parent.id`, with the source's visibility, owned by `podsterdev`;
- step 4 opens the pull request as `<slug>[bot]` with the head on the fork, and closes it;
- no call outside steps 3 and 5 needed a permission the App doesn't hold;
- the cleanup leaves no fork, branch or open pull request behind.

Steps 3 and 5 pass whether they answer `200`/`204` or the expected `403`; the results say which.

## Stop, and bring it back to the owner

Stop the run, remove what it made, write up what was seen and bring it to the owner. Don't change the App to get past it.

- **The fork needs more.** Step 1 is refused with both tokens and the accepted-permissions header names `administration`, `contents=write` or anything beyond the three. That permission would be asked of every user ([question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)'s fallback, or not building it).
- **The pull request needs more.** Step 4.2 is refused with both tokens and asks for `contents=write`, or anything beyond `pull_requests=write`, on the user's repository.
- **The fork only works with wider reach on the user's side,** such as the App on all of the test account's repositories, or an account or organization permission there.
- **A private source makes a fork that isn't private,** or step 2 shows a visibility other than the source's. Remove the fork at once, before anything else.
- **The private fork is refused for the plan** although `podsterdev` reads `team`, or needs a setting on `podsterdev` the owner hasn't approved.
- **Anything asks a person to act on GitHub as part of the flow** that the design doesn't have, for example accepting an invitation.

## Owed after this plan

These are E1's in the design but not in this plan's calls, and come back as a second plan once this one passes:

- `merge-upstream` with the staging merge App's token, which isn't on the owner's machine; and whether that App's installation on `podsterdev` reaches a fork the new App made.
- Rulesets on the fork, public and private under Team.
- What GitHub does to the fork when the App is uninstalled from the test account, and when the source is deleted, archived, or changes visibility.
- The App's webhooks (`pull_request`), off for this spike.

## Afterwards

The wizard's closing summary says it, and so does this plan: **delete the test App** once the results are written (its Advanced settings, Delete GitHub App), which removes both installations. Then delete `~/.podster/existing-repo-e1/`, any fork left in `podsterdev` and the two throwaway repositories or the test organization. GitHub Team on `podsterdev` stays.
