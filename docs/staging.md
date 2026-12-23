# Deploying to staging

Staging runs at `gateway-staging.podster.dev`, on the Cloudflare account that holds `podster.dev`.

## Running locally

The gateway's default `BASE_URL` is the production hostname, and a deployment on HTTPS redirects HTTP to it, so a plain `wrangler dev` would send your browser to production. Put this in `apps/gateway/.dev.vars`, which git ignores, before you start it:

```bash
BASE_URL=http://localhost:8787
```

This only stops the redirect. A working local run also needs `AUTH_SECRET` and `ASSERTION_SIGNING_JWK` there, local D1 migrations, and the API Worker running with a matching `ASSERTION_KEYS`.

An OAuth client's redirect URI can't be on the gateway's own hostname, whatever the port, so a gateway on `http://localhost:8787` refuses `http://localhost:*` redirects. Use `http://127.0.0.1:<port>` for a local client.

## Before you start

- Node, and `npm ci` in `apps/gateway` and `apps/api`.
- Rust and `worker-build` 0.8.7, because deploying the API builds it: `cargo install worker-build --version 0.8.7 --locked`. The API builds with the toolchain `rust-toolchain.toml` pins, which has the `wasm32-unknown-unknown` target. With rustup installed, you don't need to change `PATH`: `scripts/deploy-staging`, and `npm run build` and `npm test` in `apps/api` (and the gateway's `npm test`, which builds the API first), put that toolchain first on `PATH` themselves, ahead of any other `rustc` or `cargo`, such as Homebrew's. They install nothing, and refuse when the toolchain or its Wasm target is missing (`rustup toolchain install`, from the repository, installs both). To run `worker-build` or `npx wrangler dev` in `apps/api` by hand, run it through the same helper: `../../scripts/with-pinned-rust npx wrangler dev`.
- `npx wrangler login` from an app folder, or `CLOUDFLARE_API_TOKEN` in your shell.
- The account ID in your shell. It stays out of this repo.

```bash
export CLOUDFLARE_ACCOUNT_ID=<the account that holds podster.dev>
```

`scripts/deploy-staging` reads the variable when it is set, and otherwise `~/.podster/cloudflare-account-id.staging`, beside the staging sign-up secret's `~/.podster/e2e-signup-secret.staging`. The owner writes that file once, with this one form:

```bash
umask 077; printf '%s\n' "<id>" > ~/.podster/cloudflare-account-id.staging
```

It must be yours, mode 0600, a regular file, and hold exactly 32 lowercase hex characters with at most one newline after them; the script refuses anything else, never prints the ID, and refuses before fetching or installing anything when neither is there. Don't copy the ID out of session scratch scripts.

Run every `wrangler` command from the app folder named in its step, so it uses that app's pinned version.

### Setting a secret: one form only

Every secret in this guide is set the same way, from the folder of the app that reads it, with the environment and no Worker name:

```bash
cd apps/api && npx wrangler secret put NAME --env staging
```

Use `apps/gateway` or `apps/scanner` for theirs, as each step says. Wrangler finds the Worker from that folder's `wrangler.jsonc`: its `name` with the environment's name added, so `podster-api` with `--env staging` is `podster-api-staging`.

**For these apps, never add `--name`, and never combine `--name` with `--env` for any Worker.** Wrangler adds the environment's name to whatever name it is given, so `--name podster-api-staging --env staging` means `podster-api-staging-staging`. If no such Worker exists, `secret put` creates an empty one to hold the secret. That has happened once: a stray Worker of that doubled name, made on 2026-11-10, empty, holding one secret, with no route and nothing bound to it. It was found on 2026-11-13. If `wrangler` ever asks whether to create a new Worker for a secret, the command is wrong: answer no. The A2A test server is the one exception to the first rule: it has no environment, so its README names it whole with `--name` and no `--env`.

**Owed:** a read-only check that the account's Worker names are exactly the expected set, so a stray one is found by a script and not by chance. It needs a credential that can list the account's Workers, which `scripts/staging-probes` doesn't have, so it isn't built.

## Shipping a change

Agents deploy with `scripts/deploy-staging`, and not by hand. It takes main's tip once its CI has passed, applies only the migrations you name, deploys the API, then the gateway, then with `--web` the dashboard, and ends with the signed-out probes in `scripts/staging-probes`. Once the owner has set the gateway's `GITHUB_WEBHOOK_SECRET`, give either script `--webhook-secret-set`: the webhook probe then wants 401 `invalid_signature` for an unsigned delivery, and without the flag it wants the 404 of an unset secret. Each case accepts its own answer only. `scripts/deploy-staging --help` lists what it refuses. It sets no secret or variable, and doesn't deploy the scanner.

**It warns when the content Worker is behind main** (added 2026-11-28, after the M8-P11 run that went against a content Worker built from `c1b81f15`, before PR 650). Only the owner deploys the content Worker, with `scripts/deploy-content --deploy`, so this script never does. Before deploying, under `== the content Worker`, it says which commit that Worker was built from, as `scripts/deploy-content` recorded it on this machine in `~/.podster/content-worker-built-from`, and lists the commits that changed `apps/content` or `apps/outbound` since then (their `test/` folders aside), with main's tip as the commit to deploy and the owner's exact command. With no record it says so. It is a warning only: it never refuses or stops a deploy, and the exit codes are unchanged. The warning is repeated just before the last line. Before a staging check that needs new content Worker code, read it, and if it warns, ask the owner to deploy first. [Deploying the content Worker](content-deploy.md#which-commit-the-content-worker-was-built-from) says where the commit comes from.

The steps below are what it follows. They stay here as the reference, and for rebuilding staging.

**Deploy notes, 2026-11-11 (UTC).** `scripts/deploy-staging` was refused or stopped by Cloudflare five times that day, with nothing deployed each time:

- **Code 7403 at the D1 migrations read, twice,** earlier in the day: "The given account is not valid or is not authorized to access this service", from `wrangler d1 migrations list`. The script refused, and each time a retry minutes later succeeded. One of the two was at 06:10Z, deploying `81982b5`.
- **Code 10021 at the API's version upload, three times,** at 12:44Z, 12:48Z and 12:54Z, deploying `c8053c3`: "binding DB of type d1 failed to generate. Please try again later or contact support." The script stopped with no Worker deployed. A fourth attempt succeeded at 13:16Z.

The configuration was unchanged throughout and the database read normally throughout. **The cause isn't established.**

**Since PR `fix/deploy-staging-transient-retry`, the script retries those two refusals itself.**

- **What it retries:** the one step that was refused, and only when that step's output carries exactly one Cloudflare error code, and it's 7403 or 10021. That covers the D1 migration list, applying migrations, and each Worker's upload.
- **How:** at most 3 tries in all, waiting 30 s and then 90 s. Each retry prints a `RETRY` line saying what was refused, the code and the try. The last line counts the retries ("after 2 retries of a transient Cloudflare refusal … so not a clean run"), and so do the refused and stopped lines.
- **What a retry repeats:**
  - **Reading the list** changes nothing.
  - **A Worker upload** that was refused made no version. One that did and was then refused only uploads the same commit again, as a newer version of the same code.
  - **Applying migrations** is tried again only when a fresh list names exactly the migrations pending before that try, so nothing is applied twice. If some applied before the refusal, it stops (exit 3) and says what's still pending.
- **What it doesn't retry:** any other code, or a refusal carrying two codes; `npm ci`; the web build and its staging check; the switch-on rule; main's CI run; a missing version ID; and the probes. The script sets no secrets, so there's nothing of that kind to repeat.
- **What it doesn't cover:** a refusal that lasts longer than the two waits. On 2026-11-11, 10021 refused three runs between 12:44Z and 12:54Z, and only a run at 13:16Z went through. A 2-minute retry wouldn't have saved those runs, so a deploy that stops after 3 tries is still re-run by hand later.

## First deploy

This has been done once for staging, so it's kept here for rebuilding it, and as the outline for production. To ship a change, apply any new migrations, then run `npx wrangler deploy --env staging` from the app that changed, with the API first if both did. Migrations always go first: for example, the API's webhook delivery route (M5 step 5) reads `repo_room_index`, so `0007_repo_room_index.sql` must be applied to `podster-api-staging` before that API is deployed, or the route fails closed.

### 1. Register the GitHub OAuth app

In GitHub, go to Settings, then Developer settings, then OAuth Apps. Use these values, and keep the client ID and secret for step 6:

- **Homepage URL:** `https://gateway-staging.podster.dev`
- **Authorization callback URL:** `https://gateway-staging.podster.dev/api/auth/callback/github`

### 2. Create the databases and KV namespace

From `apps/gateway`. If wrangler offers to add a binding to your config, answer no, because it would write to the top level and not to `env.staging`.

```bash
npx wrangler d1 create podster-gateway-staging
```

```bash
npx wrangler kv namespace create podster-oauth-staging
```

From `apps/api`, again answering no:

```bash
npx wrangler d1 create podster-api-staging
```

```bash
npx wrangler queues create podster-wake-staging
```

A2A offers have their own queue and dead-letter queue ([decision 129](spec/PRODUCT.md#decisions-needed), M3 step 12). The owner created both on 2026-11-08:

```bash
npx wrangler queues create podster-a2a-staging
```

```bash
npx wrangler queues create podster-a2a-dlq-staging
```

Staging's IDs are already in the two `wrangler.jsonc` files. If you ever recreate these, put the new IDs under `env.staging` there.

### 3. Apply migrations

From `apps/gateway`:

```bash
npx wrangler d1 migrations apply podster-gateway-staging --remote --env staging
```

From `apps/api`:

```bash
npx wrangler d1 migrations apply podster-api-staging --remote --env staging
```

### 4. Generate the assertion keys

The gateway signs with the private key, and the API verifies with the public half. This prints both, in the formats each Worker needs. Don't save the output in the repo.

```bash
node --input-type=module -e "import {generateKeyPairSync as g} from 'node:crypto';const {publicKey:p,privateKey:s}=g('ed25519');const kid='gateway-1';console.log('ASSERTION_KEYS='+JSON.stringify({[kid]:p.export({format:'jwk'}).x}));console.log('ASSERTION_SIGNING_JWK='+JSON.stringify({...s.export({format:'jwk'}),kid}))"
```

### 5. Deploy the API

The gateway's service binding needs the API to exist. From `apps/api`, paste the `ASSERTION_KEYS` value when asked:

```bash
npx wrangler secret put ASSERTION_KEYS --env staging
```

```bash
npx wrangler deploy --env staging
```

### 6. Deploy the gateway, then set its secrets

From `apps/gateway`:

```bash
npx wrangler deploy --env staging
```

The domain goes live on this deploy, and that's safe before the secrets are set. Without `AUTH_SECRET`, anything using sign-in, sessions or claims fails rather than using a default secret. OAuth discovery, `/oauth/register` and `/mcp`'s 401 still answer, and no token can exist yet.

Paste each value when asked. For `AUTH_SECRET`, generate one first with `openssl rand -base64 32`.

```bash
npx wrangler secret put AUTH_SECRET --env staging
```

```bash
npx wrangler secret put ASSERTION_SIGNING_JWK --env staging
```

```bash
npx wrangler secret put GITHUB_CLIENT_ID --env staging
```

```bash
npx wrangler secret put GITHUB_CLIENT_SECRET --env staging
```

## Deploying the dashboard

The dashboard runs at `app-staging.podster.dev`. Its build reads the environment, so set it when building, and deploy the file the build writes. From `apps/web`:

```bash
CLOUDFLARE_ENV=staging npm run build
```

```bash
npx wrangler deploy --config dist/server/wrangler.json
```

Deploy in the order API, gateway, web. The gateway's `APP_URL` moves sign-in to the application host, so GitHub's callback has to be `https://app-staging.podster.dev/api/auth/callback/github`. An OAuth app has one callback host, so sign-in fails until the two match.

## Email sign-in

Sign-in links go through Cloudflare Email Service, and [ADR 0004](adr/0004-email-sign-in.md) has the rules. It's off until `ENABLE_EMAIL_SIGNIN`, the `EMAIL` binding, `EMAIL_FROM` and `APP_URL` are all set, which only `env.staging` does. There are no secrets or migrations. The sender is `sign-in@podster.dev`.

Before the first deploy, check these in the Cloudflare dashboard, under Compute, then Email Service:

- `podster.dev` is onboarded on this account. Until a domain is onboarded, mail only reaches verified addresses.
- Whether Email preview is on. It's on by default for new sending domains, and keeps messages about seven days, including sign-in links that will have expired.

And check that nobody has an unproven email. A link refuses such a row, so that person would only get the notice. From `apps/gateway`, this should say 0:

```bash
npx wrangler d1 execute podster-gateway-staging --remote --env staging --command "SELECT COUNT(*) AS unproven FROM \"user\" WHERE emailVerified = 0"
```

Deploy the gateway before the web Worker, because the web Worker's `SIGN_IN_PROVIDERS` is what shows the option, and asking answers 404 until the gateway has it. Then check on staging, with a mailbox you own:

1. A link arrives, from `sign-in@podster.dev`, and doesn't land in spam.
2. Its button signs you in on `app-staging.podster.dev`, and you have a personal organization.
3. The same link used again goes back to the sign-in page with an error.
4. An address that signs in with GitHub gets the notice, and no link.
5. `POST https://gateway-staging.podster.dev/api/auth/sign-in/magic-link` answers 404.
6. Pasting `https://app-staging.podster.dev/api/auth/magic-link/verify?token=<a fresh token>&callbackURL=%2Fattention` into the address bar goes to the sign-in page with an error and starts no session. The same token then still works from its emailed link's button. This also shows a real browser sends `same-origin` and the referrer from that form, so try Safari too.
7. Asking twice from one browser and then from another network shows the per-client limit counts real addresses, which means `cf-connecting-ip` survived the service binding. If every client shares one count, it didn't.
8. Clicking one link's button in several tabs at once starts one session, which shows a token stays single-use on real D1.

To turn it off, remove `email` from the web Worker's `SIGN_IN_PROVIDERS` and `ENABLE_EMAIL_SIGNIN` from the gateway's vars, then deploy both.

## Test people for the journey

The journey needs two separate people, and staging can make its own when a run has no second human. It's off until all of these hold, and otherwise the route answers like any other private auth route, with a 404:

- `ENABLE_E2E_SIGNUP` is `true`. It's set only under `env.staging` in `apps/gateway/wrangler.jsonc`, and a test fails if the top level or any other environment sets it.
- `BASE_URL` and the request's URL are both exactly `https://gateway-staging.podster.dev`. It doesn't answer on the application host.
- `E2E_SIGNUP_SECRET` is set, at least 32 characters, and sent as a bearer token. It's compared in constant time.

To turn it on, from `apps/gateway`, once a build with the route is deployed. Paste the output of `openssl rand -hex 32` when asked:

```bash
npx wrangler secret put E2E_SIGNUP_SECRET --env staging
```

Turn it off as soon as a run's result is recorded, and set a new secret for the next run. This takes effect at once:

```bash
npx wrangler secret delete E2E_SIGNUP_SECRET --env staging
```

`POST /api/auth/sign-up/e2e` takes no input. Each use makes a new person and answers with their session cookie. The session ends after two hours, and refreshing doesn't move that. It's limited to 6 people a minute and 40 a day across all clients, and wrong guesses count under the limit per client that other sign-up routes have. Password sign-in stays off for everything else, and nobody ever sees a test person's password, so they can't be signed in to again, and no request can name, sign in as or link to anyone else.

Test people are easy to tell apart, and only this route can make them:

| Where | What marks them |
| --- | --- |
| Directory: `user` | The ID starts `e2e_`, the email ends `@e2e.podster.invalid`, and the name starts `E2E test person` |
| Directory: `organization`, `org_member`, `identity_link`, and the API's audit log and events | The person's ID starts `per_e2e_`. A Better Auth ID has no underscore, so a real person's never does. A personal organization has the person's name too |

Agents and rooms have no mark of their own, so find them through the person who owns them. Staging has no delete route, so these rows stay. From `apps/gateway`, this lists the people:

```bash
npx wrangler d1 execute podster-gateway-staging --remote --env staging --command "SELECT id, email, createdAt FROM \"user\" WHERE email LIKE '%@e2e.podster.invalid'"
```

## Rolling back

**Never roll the API back alone while a newer dashboard is live: roll the dashboard back with it,** to a build from the same commit or older. Since PR 1166, the dashboard sends `kinds` on `GET /v1/notifications` to count the Today badge exactly, and an API from before that change answers `invalid_argument` (400), so those reads fail for everyone. Roll back the dashboard first, or in the same step, then the API. The gateway carries `kinds` through unchanged, so it doesn't need to move. Rolling the dashboard back alone is safe: an older dashboard sends no `kinds`, and the newer API answers it as before.

## After a deploy

Run the journey in the [kernel success criteria](spec/PRODUCT.md#coordination-kernel-success-criteria) against the real hostname, and probe that the API has no public route.

## The scanner's secret

The API and `apps/scanner` share `SCANNER_SECRET`. It's a random value, such as the output of `openssl rand -hex 32`, set to the same value on both Workers. Until both have it, nothing can record a verdict, so every file ends as `failed` after an hour, which is the safe way round. A value with whitespace at either end counts as unset, and the API logs `scan.secret_unset`. Deploy the scanner with the API: the API refuses a clean report that doesn't name the file's key, and an older scanner doesn't send one, so its files would end as `failed`.

```bash
cd apps/api && npx wrangler secret put SCANNER_SECRET --env staging
```

```bash
cd apps/scanner && npx wrangler secret put SCANNER_SECRET --env staging
```

## The API's resources on staging

What `apps/api/wrangler.jsonc` binds under `env.staging`, and the secrets it reads. Everything here is on the account that holds `podster.dev`.

| Kind | Name | What it's for |
| --- | --- | --- |
| D1 | `podster-api-staging` | The listing read model. It never authorizes |
| R2 | `podster-assets-staging` | Uploaded files, private, reached only through the API |
| Queue | `podster-wake-staging` | Wake nudges, produced and consumed by the API |
| Queue | `podster-scan-staging` | Upload scans, produced by the API and consumed by the scanner |
| Queue | `podster-a2a-staging` | A2A offers, IDs only, produced and consumed by the API. Five retries, then the dead-letter queue |
| Queue | `podster-a2a-dlq-staging` | A2A offers whose retries ran out. Its consumer logs their IDs and acknowledges them |
| Secret | `ASSERTION_KEYS` | The gateway's assertion public keys |
| Secret | `SCANNER_SECRET` | The scanner's shared secret |
| Secret | `A2A_TOKEN_KEY` | Seals A2A endpoint bearer tokens. The owner set it on 2026-11-08 |
| Secret | `REPO_TOKEN_KEY` | Seals agents' repository tokens (M5 step 6). The owner's to set, as of 2026-11-11 |
| Secret | `REPO_TOKEN_KEY_PREVIOUS` | Optional, only while rotating `REPO_TOKEN_KEY`. Not set |
| Secret | `GITHUB_PROVISION_APP_KEY` | The private key of `podster-staging-provision`. The owner's to set, as of 2026-11-11 |
| Secret | `GITHUB_AGENT_APP_KEY` | The private key of `podster-staging-agent`. The owner's to set, as of 2026-11-11 |
| Secret | `GITHUB_MERGE_APP_KEY` | The private key of `podster-staging-merge`. The owner's to set, as of 2026-11-11 |
| Secret | `CONTENT_*`, `CUSTOM_HOSTNAME_*`, `GITHUB_RELEASE_*` | Release's twelve settings, [Setting up release (M6)](#setting-up-release-m6). The owner's to set; none set, as of 2026-11-23 |
| Var | `APP_URL` | `https://app-staging.podster.dev`, for the link in an A2A offer |
| Var | `GATEWAY_URL` | `https://gateway-staging.podster.dev`, for the input-file links in an A2A offer, which the agent opens with its own credential |
| Var | `PUBLIC_ROOMS` | `true`: public rooms are on for staging |
| Var | `MANAGED_REPOSITORIES` | `true`: managed repositories are on for staging, for the people `REPOSITORY_REQUESTERS` names, [below](#managed-repositories-on-staging). It was removed for part of 2026-11-11, an interim pause |
| Var | `REPOSITORY_REQUESTERS` | `operators,test-people`: who may ask for a room's repository or retry its setup on staging. The people `OPERATORS` names, and people made by the test sign-up, [below](#who-may-ask-for-a-repository-on-staging) |
| Var | `GITHUB_ORG_LOGIN`, `GITHUB_ORG_ID` | `podsterdev`, `354820586`: the organization every managed repository is created in |
| Var | `GITHUB_PROVISION_APP_ID`, `GITHUB_PROVISION_INSTALLATION_ID` | `5695065`, `180477080`: `podster-staging-provision`, which creates and protects repositories |
| Var | `GITHUB_AGENT_APP_ID`, `GITHUB_AGENT_INSTALLATION_ID` | `5695079`, `180477157`: `podster-staging-agent`, which issues agents' repository tokens |
| Var | `GITHUB_MERGE_APP_ID`, `GITHUB_MERGE_INSTALLATION_ID` | `5695088`, `180477225`: `podster-staging-merge`, which marks and merges a reviewed commit |

## The A2A token key

`A2A_TOKEN_KEY` is the key the API seals agents' A2A endpoint bearer tokens with ([decision 122](spec/PRODUCT.md#decisions-needed), ADR 0007). It's 64 hex characters, such as the output of `openssl rand -hex 32`. **The owner sets it**, in that session, and nobody else does. Until it's set, or if it isn't 64 hex characters, an agent can still register an endpoint, and setting a token answers 503 `token_storage_unavailable`. Changing the key makes every stored token unopenable: those endpoints send nothing until their token is set again.

```bash
cd apps/api && npx wrangler secret put A2A_TOKEN_KEY --env staging
```

## Managed repositories on staging

**Re-approve before merging, once the independent-review change is deployed** ([decision 195](spec/PRODUCT.md#decisions-needed), 2026-11-11). From that deploy on, the room records who approved a reviewed commit and the person who controlled them, and a merge needs that person to differ from the submitter's. A submission approved on staging before that deploy has no reviewer on record, so `merge_task` refuses it `self_review`, with a message saying it needs to be reviewed again. Its task stays completed and approved, and a completed task can't be approved a second time, so re-approving it means a follow-up task ([decision 25](spec/PRODUCT.md#decisions-needed)) whose submission someone the submitter's person doesn't control approves; that commit can then be merged. Nothing is guessed about who approved the earlier one.

**Switched off again, 2026-11-11 UTC, as an interim tightening.** Ruled by the architect, 2026-11-11; the owner approved switching staging on, and this pause is for the owner to review. What happened that day:

- **05:39Z:** staging was switched on (PR #268), on the owner's word, "let's unblock m5 staging".
- **13:17Z:** self-serve requests went live on staging (PR #274, [decision 194](spec/PRODUCT.md#decisions-needed)): no operator approves an organization first.
- **Then M5's security review found that staging's sign-in is open to anyone.** `apps/web/wrangler.jsonc` sets `SIGN_IN_PROVIDERS` to `github,email` for staging and there is no allow-list, so anyone who signs in could ask for up to 5 public repositories a day in `podsterdev`, under names they choose. The staging rulings assumed test people only, and nothing enforces that. **No abuse is known.**
- **So the architect took the switch out** of both Workers' staging variables. It takes effect when the API and the gateway are next deployed.

**What switching off does:** the repository routes answer as missing ones, the gateway lists no repository tool, and no new repository is created. It doesn't wake the rooms: each revokes its tokens at its next alarm, within the hour. The organization's and the three Apps' variables, the Apps' keys, `REPO_TOKEN_KEY` and `GITHUB_WEBHOOK_SECRET` stay set, so those revocations can happen and the probes still take `--webhook-secret-set`. It deletes no repository: the one test repository, `podsterdev/e2e-m5-202611111318-b690`, stays on GitHub until the owner removes it.

**Back in the configuration, with a list of who may ask.** The change that added `REPOSITORY_REQUESTERS` put `MANAGED_REPOSITORIES` back as `true` in both Workers' staging variables, in the same pull request. Like the pause, it takes effect when the API and the gateway are next deployed, and both must be deployed together: the API of that change is the one that reads the list.

### Who may ask for a repository on staging

`REPOSITORY_REQUESTERS` is a variable on the API, added by the architect on 2026-11-11 after M5's security review ([ADR 0009](adr/0009-managed-repositories.md), [decision 194](spec/PRODUCT.md#decisions-needed)'s note). The owner's "No gate, with limits" stands as the product rule; this is the deployment's own setting beside it.

- **What it holds:** entries separated by commas: person IDs; `operators`, which stands for the people the deployment's `OPERATORS` names, read server-side from the same secret the moderation routes use; and `test-people`, which stands for everyone made by the secret-protected test sign-up (their IDs start `per_e2e_`, which no other sign-up produces, and the API reads the ID from the gateway's signed assertion).
- **Unset** means everyone the room's own rule lets, which staging must never be while its sign-in is open to anyone. The API's configuration test fails if the switch is on in any environment without the list beside it.
- **Set but empty or malformed** means nobody: one bad entry or unknown word closes the whole list. So does a value that isn't a string, such as a JSON list: only a variable that is absent altogether is "unset".
- **The deploy checks the file, and only the file.** `scripts/deploy-staging` refuses, before changing anything, when `apps/api/wrangler.jsonc`'s staging variables have `MANAGED_REPOSITORIES` as `true` and `REPOSITORY_REQUESTERS` absent, empty, malformed or not a string. **Never set either variable by hand** on the deployed Worker, in the dashboard or with wrangler: the script can't see a variable set that way, and the next deploy overwrites the Worker's variables from the file. Change the file, through a pull request.
- **Staging's value is `operators,test-people`.** **No person's ID is in the configuration.** The owner is on staging's list through `operators`: the owner's ID is in the `OPERATORS` secret, which the owner sets, and the architect ruled on 2026-11-11 that a person's ID isn't committed to the repository's configuration. So changing who is in `OPERATORS` changes who may ask for a repository on staging, and with `OPERATORS` unset or empty the entry admits nobody.
- **What someone not listed sees:** an owner or admin is told on the workroom's settings that creating a repository isn't available to their account, and the API refuses a request or a retry with `repository_requests_closed`, before anything is counted and with nothing sent to GitHub. A room that already has its repository is untouched: its reads, grants, tokens and merges don't read the list.
- **An operator isn't implied.** A deployment gets its operators only by writing the `operators` entry. An agent never counts, whatever its ID.
- **A request recorded before the list was set** by someone it doesn't name ends `failed` with `repository_requests_closed` when its job next runs, before any call to GitHub.
- **Production's value is the owner's to decide before production.**

On 2026-11-11 the owner said "let's unblock m5 staging". Managed repositories (M5, [ADR 0009](adr/0009-managed-repositories.md)) are configured for staging only. Production doesn't exist, and the top level of both `wrangler.jsonc` files, which local runs and the tests use, sets none of this, so they stay off there.

**What it does while the switch is on:** when a room's owner or one of its admins asks for a repository, the API creates a **public** repository in the GitHub organization `podsterdev`. Agents are then offered `get_repo_access` and `merge_task`. No operator approves an organization first ([decision 194](spec/PRODUCT.md#decisions-needed), 2026-11-11): every organization may ask, at most 5 requests are accepted in any 24 hours for an organization and for one person, and an operator can take the ability away from an organization with `PUT /v1/orgs/{org}/provisioning-delegation` `{ "granted": false }`. An organization an operator took it from before this change stays without it until an operator restores it. The counts live in a table of their own, `repo_request_room`, one row per room, in each organization's and each person's object. It's new with this change, and so were the tables of its earlier drafts, which never left the pull request: no deployed object holds a count under any name, so a deploy resets nothing and there's nothing to migrate.

**Variables, set in the configuration files.** A deploy carries them:

- `apps/api/wrangler.jsonc`, under `env.staging.vars`: `MANAGED_REPOSITORIES` as `true`, `REPOSITORY_REQUESTERS` as [above](#who-may-ask-for-a-repository-on-staging), then the organization's login and ID, and the App ID and installation ID of each of the three Apps, as the [table above](#the-apis-resources-on-staging) lists. The three Apps are `podster-staging-provision`, `podster-staging-agent` and `podster-staging-merge`, all installed in `podsterdev`. The API wants three different Apps and installations, and refuses a role whose App, installation or key is another role's.
- `apps/gateway/wrangler.jsonc`, under its staging variables: `MANAGED_REPOSITORIES` as `true`, which lists the repository tools to agents. Listing authorizes nothing: the API decides every call.

**Secrets, which the owner sets.** They are the owner's to set, as of 2026-11-11, and nobody else sets them. Nothing in this repository says whether they are set:

| Worker | Secret | What it is |
| --- | --- | --- |
| API | `GITHUB_PROVISION_APP_KEY` | The private key of `podster-staging-provision`, as the PEM GitHub gives |
| API | `GITHUB_AGENT_APP_KEY` | The private key of `podster-staging-agent`, as the PEM GitHub gives |
| API | `GITHUB_MERGE_APP_KEY` | The private key of `podster-staging-merge`, as the PEM GitHub gives |
| API | `REPO_TOKEN_KEY` | 64 hex characters, [below](#the-repository-token-keys) |
| Gateway | `GITHUB_WEBHOOK_SECRET` | At least 32 characters, the same value as the Apps' webhook secret |

Until a secret is set, its part refuses and nothing reaches GitHub for it: a repository request ends `failed` with `provisioning_not_configured`, `get_repo_access` answers 503 `repo_access_unavailable`, and `POST /webhooks/github` answers 404 like a path that isn't there. Once `GITHUB_WEBHOOK_SECRET` is set, run the probes with `--webhook-secret-set`, as [Shipping a change](#shipping-a-change) says.

**Switching it off again:** set `MANAGED_REPOSITORIES` to anything but `true`, or remove it, in both files' staging variables, and deploy the API and the gateway. The two configuration tests hold its exact value for staging, so switching it off changes them too. Keep `REPO_TOKEN_KEY` and the agent-token App's ID, installation ID and key set for at least 65 minutes afterwards, as [below](#the-repository-token-keys) says, or the tokens still out can't be revoked. Switching off deletes no repository.

**The journey** against staging takes `--managed-repositories-on` while the switch is on, and **no flag while it's off**, which it is on the deployed Workers from the pause of 2026-11-11 until the change that restored it is deployed: `e2e/journey.mjs` then wants `merge_task` as the only tool named for a merge, and wants it refused with `self_merge` when a task's reviewer or the room's lead asks to merge approved work. That check shows that approval and a role give no merge. It doesn't show that a grant is what's missing: the journey's rooms have no repository, so no change names a submitter, and the API refuses every requester as possibly controlled by the same person, before it looks at a grant. `grant_required`, in a room that has a repository, is M5-10c of [M5's staging run](#m5s-staging-run), and M5-S7iii of `e2e/merge-check.mjs` locally. Without the flag the journey wants no such tool, and fails here. It never infers which holds.

**Repositories made before the M5 security review's fixes will degrade (ruled by the architect, 2026-11-11).** From that deploy on, the read-back judges repository settings: issues, wiki, projects and discussions off, auto-merge off, and merged branches kept. Repositories made earlier have GitHub's defaults, with issues, wiki and projects on, so each degrades with `settings_differ` at its first daily read or merge. That covers staging's three: the acceptance run's and the owner's two. *2026-11-11, later: four, with the second acceptance run's `e2e-m5-202611111650-639b`, made before that deploy. Whether any has degraded hasn't been read.* Setup never repairs settings, and nothing repairs them automatically: Podster reports a difference from what it set. For each one, either remove it on GitHub, or have someone with admin rights switch those settings off on GitHub. Then an operator's recheck restores the link (`POST /v1/moderation/repositories/{room}/recheck`).

**A room whose repository setup is stuck** has no reset: abandon it and make a new room. That's ruled acceptable for staging's test people only ([M5 plan](m5-plan.md#owed-before-production)).

**Not yet true:** no acceptance test has passed on staging. [M5's staging run](#m5s-staging-run) is the script for them, and it hasn't run. **2026-11-11, later:** it ran once, 13:18:04Z to 13:20:49Z, with 32 passed, 0 failed and 0 skipped; [the M5 plan](m5-plan.md#step-10-the-first-run-on-staging-2026-11-11) has each check and what the run didn't cover. M5's security review hasn't been done and its gate hasn't been proposed or called. **Later that day** the security review was done, read-only: [M5 security review](security/m5-review.md). Its runbooks are [credentials](runbooks/m5-credentials.md) and [takedown](runbooks/m5-takedown.md). The gate still hasn't been proposed or called.

**Where staging stands, 2026-11-11 UTC, after 17:47Z.** The pause above was merged and never deployed. Staging runs `e6592b8`, with `MANAGED_REPOSITORIES` as `true` and `REPOSITORY_REQUESTERS` as `operators,test-people`: the allow-list was deployed at 16:50Z, and the security review's fixes at 17:47Z. The journey takes `--managed-repositories-on` again. The acceptance script has run three times, the last with 33 passed, 0 failed and 0 skipped. [The M5 plan](m5-plan.md#step-10-the-day-on-staging-and-the-later-runs-2026-11-11) has the day's sequence and the runs, and [the architect's proposal for the gate](m5-plan.md#the-architects-proposal-for-m5s-gate-2026-11-11-for-the-owner-to-review), which the owner hasn't called. Five public repositories are in `podsterdev` for the owner to archive or delete.

## The repository token keys

`REPO_TOKEN_KEY` is the key the API seals an agent's repository token with, in the room that holds it, only so the token can be revoked (M5 step 6). It's 64 hex characters, such as the output of `openssl rand -hex 32`. **The owner sets it**, in that session, and nobody else does. Until it's set, or if it isn't 64 hex characters, `get_repo_access` answers 503 `repo_access_unavailable` and mints nothing. For staging it's the owner's to set, as of 2026-11-11, with the [other four secrets](#managed-repositories-on-staging).

```bash
cd apps/api && npx wrangler secret put REPO_TOKEN_KEY --env staging
```

**Rotating it.** A token lives at most an hour, so the old key is needed for an hour after the change:

1. Set `REPO_TOKEN_KEY_PREVIOUS` to the current key.
2. Set `REPO_TOKEN_KEY` to the new key. New tokens are sealed with it, and tokens sealed before open with the previous key.
3. After at least 65 minutes, delete `REPO_TOKEN_KEY_PREVIOUS`.

```bash
cd apps/api && npx wrangler secret put REPO_TOKEN_KEY_PREVIOUS --env staging
```

```bash
cd apps/api && npx wrangler secret put REPO_TOKEN_KEY --env staging
```

```bash
cd apps/api && npx wrangler secret delete REPO_TOKEN_KEY_PREVIOUS --env staging
```

A sealed token that opens with neither key is recorded as `repo_token.unrevocable`, by its row's ID only, and dropped. The agent gets a new token at its next call. The old one can't be revoked and lives out its hour. If `REPO_TOKEN_KEY_PREVIOUS` is set but isn't 64 hex characters, nothing is dropped: those rows wait, the log says `key_invalid`, and they're revoked once it's fixed.

**Switching managed repositories off** doesn't wake the rooms. Each room revokes its tokens at its next alarm, within the hour. Keep `REPO_TOKEN_KEY` and the agent-token App's ID, installation ID and key set for at least 65 minutes after setting `MANAGED_REPOSITORIES` to anything but `true`, or the tokens still out can't be revoked.

## Setting up release (M6)

*Written 2026-11-23, for audit item E3.* The API reads twelve settings for release: the content provider's six, the app store's token, the custom hostname provider's two, and the release App's three. **Each is a Worker secret on the API Worker, which the owner sets** with `wrangler secret put`, one at a time, as [Setting a secret: one form only](#setting-a-secret-one-form-only) says. None is in `apps/api/wrangler.jsonc`, and none is set on staging as of 2026-11-23.

**Why secrets, the IDs too.** The tokens and the App's key are credentials. The IDs, names and the domain aren't secret, but the owner's Cloudflare IDs never go in git, and a variable set on the dashboard doesn't last: `scripts/deploy-staging` deploys without `--keep-vars`, so each deploy replaces the dashboard's variables with the file's. It won't keep them, because a `RELEASES` set by hand would then survive every deploy unseen by the checks on `wrangler.jsonc`. A secret survives deploys, so every one of the twelve is a secret, and the API reads each only as a secret: `crate::secret` for the provider settings, and `github::lookup`, which reads an App's key and all three of the release App's settings with `env.secret` and nothing else.

**What `scripts/deploy-staging` does with them.** It still refuses a secret named as a setting the API reads as plain configuration, such as `RELEASES`, `HOSTNAME_RESOLVER_URL`, `PUBLIC_ROOMS` or `MANAGED_REPOSITORIES`: a secret of one of those names would switch a feature on whatever `wrangler.jsonc` says. These twelve it doesn't refuse. It prints which of them staging holds, by name, as `release (M6) secrets set: N of 14` (these twelve, and the version check's `CONTENT_VERSIONS_TOKEN` and `CONTENT_WORKER_VERSIONS`, below), and deploys whether or not they are set. When any is set, it also prints a reminder that it can't see their values, so the account check below is the owner's.

**When.** The architect's ruling of 2026-11-22 puts [spike G](m6-plan.md) on the second account after the content Worker's first deploy and **before `RELEASES` or the provider settings**, so set none of the first nine until spike G has run. **`RELEASES` is set in `apps/api/wrangler.jsonc`, not here:** exactly `true` under `env.staging`, since the owner's yes of 2026-11-23 ("i'm gonna say yes to Releases=true now"), for staging only; production needs its own yes. A test fails if any other environment sets it, or staging sets anything but `true`. [Below](#switching-release-off-for-the-deployment) is what its values mean. With `RELEASES` on and no provider, nothing is served. Once all six content provider settings are set and well-formed, the provider is configured, and the two scheduled reconciles run whatever `RELEASES` says: they list the namespace's scripts and the serve entries, ask the rooms, and tell operators what they find. Neither writes or removes a serve entry, and neither deletes a script. With any setting missing or malformed, that part has no provider at all, never half of one.

**The owner's check of the account, before setting any of them.** Nothing can check this for you. The API doesn't know Podster's own account ID, so it can't compare against it. `scripts/deploy-staging` can read the secrets' names but not their values, so it can't compare `CONTENT_ACCOUNT_ID` with its own `CLOUDFLARE_ACCOUNT_ID` either. A token's verify call shows only that the token is active, not which accounts it reaches. So, by hand:

- `CONTENT_ACCOUNT_ID` is the second account's ID, **not** the account that holds `podster.dev`, which is in `~/.podster/cloudflare-account-id.staging`.
- Each of the four tokens was made with **Account Resources** or **Zone Resources** set to the second account or the content zone alone. The token's summary page, before **Create Token**, lists them.
- `CUSTOM_HOSTNAME_ZONE_ID` is the content zone's, not `podster.dev`'s.

**What the API refuses by itself.** A `CONTENT_DOMAIN` that is `podster.dev`, any name under it, or the registrable domain of `APP_URL` or `GATEWAY_URL` (read as the host's last two labels), or a name under one of those, gives no content provider at all. The API then logs `code=content_domain_is_podsters` once for each isolate.

**Where each comes from.** The second Cloudflare account is the one that holds the content domain, the dispatch namespace, the content Worker and its KV namespace, and nothing of Podster's own ([ADR 0010](adr/0010-release-and-the-content-domain.md), decision 217). Every token below is made on that account, under **My Profile → API Tokens → Create Token → Custom token**, with only the permission named and only that account or zone as its resource. The four ID-like settings are the same values `scripts/deploy-content` reads from the owner's configuration file.

| Secret | What it is | Where the owner gets it |
| --- | --- | --- |
| `CONTENT_ACCOUNT_ID` | The second account's ID, 32 lowercase hex characters | The second account's dashboard, or `account_id` in `scripts/deploy-content`'s configuration file |
| `CONTENT_DISPATCH_NAMESPACE` | The dispatch namespace's name, which holds one script for each release | `dispatch_namespace` in that configuration file |
| `CONTENT_KV_NAMESPACE_ID` | The KV namespace's ID, which holds the serve entries, 32 lowercase hex characters | `kv_namespace_id` in that configuration file |
| `CONTENT_DOMAIN` | The content domain, lowercase, such as the one in [the M6 plan](m6-plan.md) | `content_domain` in that configuration file |
| `CONTENT_SCRIPTS_TOKEN` | Uploads, reads, lists and deletes scripts in the namespace | A token on the second account with **Account → Workers Scripts → Edit**. It is the only permission found that can publish and unpublish, and it is account-wide: it could also replace the content Worker itself ([the M6 plan](m6-plan.md), ADR 0010's credentials) |
| `CONTENT_ROUTING_TOKEN` | Writes, reads, lists and deletes the serve entries | A token on the second account with **Account → Workers KV Storage → Edit**. Which permission the KV calls need is still owed to spike G; this is the one the store spike saw reach a KV namespace |
| `CONTENT_STORE_TOKEN` | Makes, reads, lists and deletes rooms' app stores, D1 databases | A token on the second account with **Account → D1 → Edit** alone, as ruled on 2026-11-17. It must differ from the scripts, routing, custom hostnames and version check tokens, or the API has no store provider. An unset version check token is no conflict. Whether D1 Edit alone does all four calls is owed to the second account's repeat of the store spike |
| `CUSTOM_HOSTNAME_ZONE_ID` | The zone that serves custom hostnames, 32 lowercase hex characters. It must be Podster's alone: nothing else may create custom hostnames there | The zone's overview page, under **API**, on the account that holds the content zone |
| `CUSTOM_HOSTNAME_TOKEN` | Creates, reads by name and deletes custom hostnames on that zone, the three calls ADR 0010's "Custom domains" and `apps/api/src/custom_hostnames.rs` make, and nothing else | A token with **Zone → SSL and Certificates → Edit**, with **Zone Resources** set to that one zone alone, and no other permission: no DNS, Zone Settings or Workers Routes. Edit is needed, not only Read, because Cloudflare's documentation, read on 2026-11-23, requires `SSL and Certificates Write` to create a custom hostname (`POST /zones/{zone}/custom_hostnames`, as in [WAF for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/security/waf-for-saas/)), and Read or Write to list one. Spike D's token (2026-11-18) did the same calls and was refused the zone's routes, DNS and SSL setting, but spike D didn't record its permission's name, so the name is the documentation's, not seen in a run |
| `GITHUB_RELEASE_APP_ID` | The release App's ID | The fourth GitHub App, read-only, in `podsterdev`, with repository permissions **Contents: Read** and **Metadata: Read** and nothing else ([the M6 plan](m6-plan.md), ADR 0010). Its settings page shows the ID. It must be a different App from the other three, or release reads are refused `release_read_not_configured` |
| `GITHUB_RELEASE_INSTALLATION_ID` | That App's installation on `podsterdev` | The installation's settings page, the number at the end of its address |
| `GITHUB_RELEASE_APP_KEY` | That App's private key | **Generate a private key** on the App's settings page, as the PEM GitHub gives. In the built-in browser, generate it with a real click |

The commands, each from the repository's root, one secret at a time. Each asks for its value; paste it and press Enter. Never pass a value as an argument, and never add `--name`.

```bash
cd apps/api && npx wrangler secret put CONTENT_ACCOUNT_ID --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_DISPATCH_NAMESPACE --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_KV_NAMESPACE_ID --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_DOMAIN --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_SCRIPTS_TOKEN --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_ROUTING_TOKEN --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_STORE_TOKEN --env staging
```

```bash
cd apps/api && npx wrangler secret put CUSTOM_HOSTNAME_ZONE_ID --env staging
```

```bash
cd apps/api && npx wrangler secret put CUSTOM_HOSTNAME_TOKEN --env staging
```

```bash
cd apps/api && npx wrangler secret put GITHUB_RELEASE_APP_ID --env staging
```

```bash
cd apps/api && npx wrangler secret put GITHUB_RELEASE_INSTALLATION_ID --env staging
```

```bash
cd apps/api && npx wrangler secret put GITHUB_RELEASE_APP_KEY --env staging
```

**The content and outbound Workers' version check** (ruling 121, [WORKER-VERSION-RECONCILE.md](spec/WORKER-VERSION-RECONCILE.md)) has three settings of its own. It is off, and none of them is set anywhere. Make the token and set the record only once the check's security review has passed, and switch it on last.

| Setting | What it is | Where the owner gets it |
| --- | --- | --- |
| `CONTENT_VERSION_CHECK` | The switch, a plain variable in `apps/api/wrangler.jsonc`, never a secret: on only when it is exactly `true`. While it is off, the API makes no call for the check and records nothing | The owner's yes, under `env.staging` |
| `CONTENT_VERSIONS_TOKEN` | A secret: reads `podster-content`'s and `podster-outbound`'s deployments, every 5 minutes | A token on the second account with **Account → Workers Scripts → Read** alone. It must differ from the scripts, routing, store and custom hostname tokens, or the check reads nothing and tells `worker_version_unread` with `missing` |
| `CONTENT_WORKER_VERSIONS` | A secret: the versions the owner deployed, `<podster-content's version> <podster-outbound's version>` | The line `scripts/deploy-content --deploy` prints after a deploy, under `RECORD`, with the command below. Set it again after every content deploy, or the check tells `worker_version_differs` |

```bash
cd apps/api && npx wrangler secret put CONTENT_VERSIONS_TOKEN --env staging
```

```bash
cd apps/api && npx wrangler secret put CONTENT_WORKER_VERSIONS --env staging
```

It also uses `CONTENT_ACCOUNT_ID`, above. Its findings, `worker_version_differs` and `worker_version_unread`, are read through `listTakedownFindings`, which answers only while `RELEASES` is on. A finding is all it does: it never deploys, rolls back, suspends an app or stops the domain. A later pass that reads a match deletes the `worker_version_differs` row, so a swap that was put back leaves no row; the operator alert emails of ruling 123, being built, send it as it first appears and send a cleared email, which keeps the evidence.

**What the token can read.** Workers Scripts Read is account-wide: besides the two Workers' deployments, `CONTENT_VERSIONS_TOKEN` can read every script on the second account, every app's code and its plain-text bindings among them. It can change nothing. The API uses it only for the two deployments reads, and keeps it out of logs.

To see which are set, by name only:

```bash
cd apps/api && npx wrangler secret list --env staging
```

A secret takes effect without a deploy. Taking one away is `npx wrangler secret delete NAME --env staging` from `apps/api`; read [Switching release off for the deployment](#switching-release-off-for-the-deployment) before removing a provider setting from a deployment that has served an app.

## Switching release off for the deployment

**Read this before changing `RELEASES` on any deployment that has a content provider and has served an app.** The setting has three readings (M6 step 6):

- **Exactly `true`:** release is on.
- **Exactly `false`:** release is off, and **every app that was up is unpublished for good:** each app's address is retired, and setting `true` again brings nothing back. The rooms learn of it from the reconcile's walk, which runs whenever a provider is configured. **To take everything down, an operator sets `RELEASES` to `false`, deliberately.**
- **Anything else, unset, empty or malformed** (`True`, `1`, `"true "`): undecided. Nothing is released and nothing is taken down, and each reconcile pass tells operators once, by the finding `release_setting_undecided`. So a typo, an environment that omits the variable, a `wrangler rollback` to a version from before it was set, or a dashboard value removed by the next deploy takes nothing down and releases nothing.

**To stop serving and be able to undo it, use the stop for the whole content domain** (M6 step 4(a)), an operator's command. Lifting the stop serves again what was up. *Decided by the architect on 2026-11-13 ([the step 6 plan](m6-step6-plan.md)), confirmed by the owner on 2026-11-14 ([the owner's words](m6-plan.md#confirmed-by-the-owner-2026-11-14)).*

**Switching `APP_SERVICES` off leaves storage-cap keys in place** (issue 892). A `_full:<label>` key the room wrote while a managed database or `STORE` was at 500 MB keeps refusing that app's writes (`507 app_storage_full`) after `APP_SERVICES` goes off, since off means no provider call, until `APP_SERVICES` is switched back on and the room's size job removes it. The hourly reconcile tells a key no room holds as `storage_key_orphan`.

**Switching `APP_SERVICES` off doesn't stop managed services' spend** (issue 892, [ruling 117](spec/RULINGS.md#ruling-117), F-3). Off means Podster makes no provider call, so it stops less than it sounds. A release whose services are all made still binds them, and every bound database keeps serving and taking writes. Sizes stop being read, so no database newly past 500 MB is capped, and owed deletions wait and keep costing. **To stop spend after a cost alert, an operator suspends each app with managed services:** `POST /v1/moderation/apps/{label}/suspend` with `{ reason }`, one call per app label. A suspended app serves nothing and runs no code, and its owner can't release while the suspension holds. To delete an app's databases as well, use `POST /v1/moderation/apps/{label}/delete-services` (`deleteAppServicesAsOperator`), which suspends first. Its deletions run only while `APP_SERVICES` is on. To stop every app at once, use the stop for the whole content domain above, which an operator can lift. Leave `APP_SERVICES` as it is while doing this: switching it off doesn't help, and it would freeze the storage keys and the deletions.

**One room that never answers the store walk keeps every managed database from being made** (issue 892, [ruling 117](spec/RULINGS.md#ruling-117), F-2). This is deliberate: it fails closed. The deployment's ledger reserves no service database until the hourly store reconcile has finished one whole walk over every app's label. That walk has to begin at the start of the lookup table, every room has to answer it, every store it reaches has to be noted in the ledger, and the ledger has to take each pass's list of D1's `podster-store-` names. Until then, every reservation answers `stores_uncounted`. A release or preview that needs a new database then waits, `service_ledger_unready` in the room's log. Nothing is sent to Cloudflare and nothing fails. The ledger's mark is never taken back, so this only matters before the first counted walk.

- **How it shows.** From the third walk in a row that some room didn't answer, `GET /v1/moderation/takedown-findings` has a `store_walk_unwhole` finding for each label whose room didn't answer, by the label. A walk takes as many hourly passes as the lookup table has hundreds of labels, so on a small deployment that's about three hours. Before then, the API Worker's log shows `reconcile: stores: … unanswered=N` with N above 0 on each pass, and `reconcile: a store's step was skipped: code=…` when the step itself failed. A walk that missed only a ledger note or a list shows nothing but `errors=` on that line, and the next whole walk counts.
- **What to do.** Find the label's room: `cd apps/api && npx wrangler d1 execute podster-api-staging --env staging --remote --command "SELECT workspace_id FROM app_label_index WHERE label = '<label>'"`. Then find out why that room doesn't answer, from the Worker's log for that room's ID, and fix the cause. The finding goes away at the next walk every room answers, and the end of that walk counts the stores. **Don't write `stores_counted` by hand, and don't take the label out of the lookup table to get past it.** The first makes the ledger count stores it hasn't seen, which is what F-2 closed. The second hides a store that may still exist, and the lookup table never gives a label away. If the room can't be made to answer, leave `APP_SERVICES` as it is and raise it with the architect: nothing is spent or lost while it waits.

## Setting up previews (M8)

*Written 2026-11-28, for decision 258.* Workroom previews ([the M8 plan](m8-preview-plan.md)) need three things only the owner can make, done with `scripts/wizards/preview-setup.sh`, run at a terminal from a clean checkout detached at `origin/main` (its last stage runs `scripts/deploy-content`, which refuses anything else). `--help` says what it needs. It refuses unless `wrangler` is signed in to the staging account in `~/.podster/cloudflare-account-id.staging`, and never prints that ID or the content account's.

1. **A preview dispatch namespace** on the content account, made in the dashboard (Workers for Platforms → Create namespace), never production's own. The wizard asks its name, `podster-previews` by default.
2. **The ticket key.** The wizard makes an Ed25519 pair with node's crypto and sets the private half on `podster-api-staging` as the secret `PREVIEW_TICKET_KEY` (`<kid>:<64 hex seed>`), piped to `wrangler secret put` from a temporary file of mode 0600 that is deleted straight after. The seed is never printed. Rotating means running it again with a new key ID; it offers to keep the old public half in the content Worker for the hour a session lasts.
3. **The content Worker's configuration:** `preview_namespace`, `preview_public_keys` (`<kid>:<64 hex public key>`) and `preview_access_origin` (`https://app-staging.podster.dev`) added to `~/.config/podster/content-deploy.json` ([docs/content-deploy.md](content-deploy.md)), then `scripts/deploy-content`, its report first and `--deploy` only on the owner's yes.

The wizard remembers the namespace's name and the key's ID and public half, none of them secret, in `~/.podster/preview-setup.staging`.

**Previews stay off after it.** `PREVIEWS` (`"true"`) and `CONTENT_PREVIEW_NAMESPACE` (the namespace's name) under `env.staging` in `apps/api/wrangler.jsonc` are read as plain settings, never secrets, so they are a code change: the architect's PR after the wizard, which uncomments the two lines, updates `takedown.spec.ts`'s check that the file names `CONTENT_PREVIEW_NAMESPACE` only in a comment, and deploys through `scripts/deploy-staging`.

## Existing repositories on staging

Issue 741, [EXISTING-REPO.md](spec/EXISTING-REPO.md#9-whats-new-api-contracts-migrations-and-cloud) section 9. `EXISTING_REPOSITORIES` is `true` in the staging variables of both Workers' `wrangler.jsonc`, set by E10's switch PR ([PR 831](https://github.com/thachp/podster/pull/831), [plan](spikes/existing-repo-e10-plan.md)), and on once that's deployed. Anywhere it's unset, every route of it answers as a missing one.

The owner answered question 2 on 2026-12-02, "Provisioning + Contents read": `podster-staging-provision` forks, once Contents read is added to it and accepted on its `podsterdev` installation, and `apps/api/wrangler.jsonc` sets `FORK_APP` to `provisioning` for staging. A new public App, `podster-staging-upstream`, reads the person's repository and opens the pull request.

**The owner runs one wizard** for the GitHub changes and the secrets, from a checkout of main:

```bash
scripts/wizards/existing-repo-upstream-app.sh
```

It adds nothing on GitHub itself; the owner clicks. It keeps the upstream App's key, client secret and webhook secret in `~/.podster/existing-repo-upstream/` (mode 0600, never printed), and after a yes at a terminal sets the five secrets below, each value on standard input from its file. Said no to, it prints the same commands, for example:

```bash
cd apps/api && npx wrangler secret put GITHUB_UPSTREAM_APP_KEY --env staging < ~/.podster/existing-repo-upstream/app.pem
```

| Worker | Kind | Name | What |
| --- | --- | --- | --- |
| API | Var | `FORK_APP` | `provisioning`: the App whose `podsterdev` installation forks |
| API | Secret | `GITHUB_UPSTREAM_APP_ID` | `podster-staging-upstream`'s App ID. A secret, as the release App's is, since the App isn't committed here |
| API | Secret | `GITHUB_UPSTREAM_APP_KEY` | Its private key, the PEM GitHub gives |
| Gateway | Secret | `UPSTREAM_APP_CLIENT_ID` | Its OAuth client ID |
| Gateway | Secret | `UPSTREAM_APP_CLIENT_SECRET` | Its OAuth client secret |
| Gateway | Secret | `UPSTREAM_APP_SLUG` | Its slug, for the install link |
| Both | Var | `EXISTING_REPOSITORIES` | `true`, in each `wrangler.jsonc`'s staging variables. E10's switch, for `operators,test-people` through the API's `REPOSITORY_REQUESTERS` |

The gateway seals the person's GitHub token with a key derived from `AUTH_SECRET`, so there's no new sealing secret. The upstream App's webhook secret is set on no Worker: no code reads one for that App yet.

## Paid tasks on staging

Issue 846, [PAID-TASKS.md](spec/PAID-TASKS.md). `PAID_TASKS` is `"true"` in the staging variables of both Workers' `wrangler.jsonc`, set by slice P10's switch PR for its acceptance run (the owner, 2026-12-05, "turn on PAID_TASKS for staging"), and on once that's deployed. The top level stays `"false"`, and a test on each Worker fails if any environment but staging sets anything else. It's test mode only: every payment route still answers `payments_off` unless the API's `STRIPE_API_KEY` is a restricted test key (`rk_test_…`), set by `scripts/wizards/stripe-test-keys.sh`. Switching it off again is the same one-line change, deployed with `scripts/deploy-staging`; reads, nudges, reconciliation and refunds keep working while it's off ([section 6](spec/PAID-TASKS.md#6-risks)).

## Deliverables required in new staging rooms

Issue 977, [DELIVERABLES.md](spec/DELIVERABLES.md). `NEW_ROOMS_REQUIRE_DELIVERABLES` is `"true"` in the API's staging variables in `apps/api/wrangler.jsonc` ([ruling 81](spec/RULINGS.md#ruling-81)'s addendum, 2026-12-06), set once Runner 0.0.1-test.28, which reads a deliverable, was out under npm's test tag and the web part was deployed. Once deployed, each room made on staging, by a person or an agent, starts with "Require a deliverable on new tasks" on, naming its creator. Rooms that already exist are unaffected: the variable is read only when a room is made, and an older room has no switch row, so it stays off until its owner or a human admin turns it on. The owner and human admins can switch any room off in Settings. The top level stays unset, and a test fails if any environment but staging sets it. Switching it off again for new rooms is the same one-line change, deployed with `scripts/deploy-staging`; it doesn't change rooms already made.

## Runner reference reads on staging

Issue 1029, [RUNNER-REFERENCES.md](spec/RUNNER-REFERENCES.md). `RUNNER_REFERENCES` is `"true"` in the gateway's staging variables in `apps/gateway/wrangler.jsonc` (the architect's [ruling 86](spec/RULINGS.md#ruling-86), set once rollout step 6's security review passed), and on once that's deployed. While it's on, the gateway lists Runner's two reference reads, `list_task_references` and `read_task_reference`, only to a Runner pairing that holds them; MCP, A2A and every other client's lists are unchanged. The API decides each read's scope on every call (only the task's accepted assignee, reading only what the task links to), and an agent reads nothing in a room until its owner sets `references: true` for that room in Runner's `policy.json`. The top level stays unset, and a test fails if any environment but staging sets it, or staging sets anything but `"true"`. Production needs its own yes. Switching it off again is the same one-line change, deployed with `scripts/deploy-staging`; a Runner that registers while it's off registers without them and logs `reference_reads_not_offered` ([RUNNER.md](spec/RUNNER.md#reading-what-a-task-links-to-issue-1029)).

**A Runner pairing made before the switch was deployed doesn't hold the two reference capabilities, and must be re-paired.** Its stored grants were fixed when it paired, so turning the switch on adds nothing to them: its runs go without the reference tools, and Runner logs `lifecycle.references` `unavailable` with `pair_again_for_references` for each room that sets `references: true`. Pairing again makes a new agent with a new ID, never this one: stop Runner, run `forget`, choose Add an agent in Podster, pair with `npx podster@test pair --agent <agt_…>`, start it with `run`, then add the new agent to each room and give it its roles and any push or merge grants again. The same holds for a Runner that registered while the switch was off.

## Runner rules on staging

Issue 1046, [RUNNER-POLICY.md](spec/RUNNER-POLICY.md). The gateway's `RUNNER_ROOM_RULES` is `"true"` under `env.staging` in `apps/gateway/wrangler.jsonc` since [PR 1252](https://github.com/thachp/podster/pull/1252), by the architect's [ruling 113](spec/RULINGS.md#ruling-113), once the whole feature's security review came back clean with lows. It's on once that's deployed with `scripts/deploy-staging`. The top level and every other environment stay unset, production included: a test fails if any of them sets it, or staging sets anything but `"true"`. While it's on, a Runner pairing that holds them is listed `get_runner_rules` and `confirm_runner_rules`, and the gateway passes people's four rules routes to the API, so Settings › Rules and the agent sheet show the room's rules.

While the switch is off, the gateway answers people's four routes 404 `not_found` before the API and no agent is listed or can run either tool, so nothing can be set or confirmed. That doesn't release anyone: an agent that confirmed a room's rules before is still held at accept with `runner_rules_pending` after a later change to those rules, and with the switch off neither the owner nor the agent can clear the hold. **To switch it off, first clear each room's rules (or have its agents confirm the current revision) while the switch is still on, then switch it off.** Switching off is the same one-line change, deployed the same way.

Site requests (issue 1046, [RUNNER-POLICY.md section 12](spec/RUNNER-POLICY.md#12-site-requests-to-the-machines-owner)) have their own switch, the gateway's `RUNNER_SITE_REQUESTS`, also `"true"` under `env.staging` alone since the same PR and ruling, under the same test. While it's on, a Runner pairing that holds them is listed `request_runner_site` and `close_runner_site_request`, people's decline reaches the API, and the attention read carries `site_requests` for Today's cards. While it's off, no agent is listed or can run either tool, people's decline answers 404 `not_found` before the API, and the attention read's `site_requests` is always empty.

Not yet run: RP-16, the live Runner run, is the owner's machine's.

## Configured model on staging

[CONFIGURED-MODEL.md](spec/CONFIGURED-MODEL.md). The gateway's `RUNNER_CONFIGURED_MODEL` is `"true"` under `env.staging` in `apps/gateway/wrangler.jsonc`, by the architect's [ruling 119](spec/RULINGS.md#ruling-119), once the whole feature's [security review](security/configured-model-review.md) came back with lows only. It's on once that's deployed with `scripts/deploy-staging`. The top level and every other environment stay unset, production included: a test fails if any of them sets it, or staging sets anything but `"true"`. While it's on, `set_configured_model` is listed and runs only for a Runner pairing that holds it, so an agent's Runner reports its adapter's provider and model, which only the agent and its organization's admins read on `getAgent`.

**A pairing made before the switch was deployed doesn't hold the capability.** Its grants were fixed when it paired, so it reports nothing and its Runner logs `pair_again_for_configured_model`; the Sheet shows Not reported. Pairing again makes a new agent. A Runner older than the configured-model slice never reports. CM-01 to CM-08 ran on staging on 2026-12-16 with Runner 0.0.1-test.37's reporter and new pairings: 40 passed, 0 failed, 4 not run ([report](configured-model-staging-report.md)).

**Rollback.**

1. Remove `RUNNER_CONFIGURED_MODEL` from `env.staging.vars` in `apps/gateway/wrangler.jsonc`, and put back the test that it's unset everywhere in `apps/gateway/test/configured-model.spec.ts`, in one PR merged through `scripts/merge-gate`.
2. Deploy with `scripts/deploy-staging`, which ends with `scripts/staging-probes`.
3. What stops at once: no agent is listed or can run `set_configured_model`, holders of the grant included, and a new pairing isn't made with it. Runners log the refusal and carry on; no run is held.
4. What stays (review L-1, accepted by ruling 119): records already stored stay readable by the same readers, the agent and its organization's admins, with their time, until the agent disconnects; after 30 days they say "may be out of date". Nothing widens, and there is no bulk clear.

## Design and the Demo site on staging

Issue 979, [DESIGN-DEMO.md](spec/DESIGN-DEMO.md). `DESIGN_DEMOS` is `"true"` and `CONTENT_DEMO_NAMESPACE` is `"podster-demos"` in the API's staging variables in `apps/api/wrangler.jsonc`, set once the owner deployed the content Worker with the Demo namespace's binding `DEMO_APPS` on 2026-12-07 (`scripts/deploy-content`, probes passed); on once that's deployed with `scripts/deploy-staging`. The namespace's name is a plain setting and grants nothing; it must be neither production's nor the previews' namespace, or no Demo job runs. Each room still starts with Design off, and its owner or a human admin turns it on in Settings. The gateway lists `get_demo`, `publish_demo_revision` and `set_task_design_refs` to agents only while the API answers Design's routes, and Runner's list never holds `publish_demo_revision`. The top level stays unset, and a test fails if any environment but staging sets either. Switching it off again is the same change, deployed the same way: every Demo route then answers `not_found`, the current Demo keeps serving until it's retired, and takedowns, the hourly reconcile and an operator's suspension keep working while the namespace stays set. Not yet run on staging: DD-01 to DD-09 and the peak-memory reading on a 25 MB mockup.

## Operators

`OPERATORS` names Podster's operators (M4 step 10, decision 158): their person IDs, separated by commas. An operator can suspend and lift a room's public surface and an agent's public claims, and reads reports. **The owner names them and runs this**, and nobody else does. It's unset until then, and while it's unset nobody is an operator, so every moderation route answers `not_allowed`. **Since 2026-11-11 it also says who may ask for a repository on staging:** the API's `REPOSITORY_REQUESTERS` there holds the entry `operators`, so each person named here may ask for a room's repository in a room they own or administer, and removing someone here takes that away ([above](#who-may-ask-for-a-repository-on-staging)).

Operators work from `/moderation` on the dashboard. For anyone else, that page answers not found.

```bash
cd apps/api && npx wrangler secret put OPERATORS --env staging
```

**A repository recheck of a room the ceiling holds unpublishes its app at once** (M6 step 6, the architect's rulings of 2026-11-14, confirmed by the owner on 2026-11-14: [the owner's words](m6-plan.md#confirmed-by-the-owner-2026-11-14)). When more rooms' links go off ready in an hour than the ceiling lets come down, the rest are held, each listed in the takedown findings as `repo_unpublish_held` with the room's ID. `POST /v1/moderation/repositories/{room}/recheck` on such a room is the operator's confirmation: if the link still reads not ready, the room's app comes down for good, its label retired, whatever the ceiling says. If the link reads ready again, the room leaves the hold and its app stays up. Read the room's repository first; recheck only a room whose app should come down or whose repository is fixed. A `repo_unpublish_stalled` finding names a room whose ask got no answer, was undecided, or whose unpublish failed; it asks again by itself within the hour.

### Operator alert emails (off)

Operators can be emailed when a takedown finding appears ([OPERATOR-ALERTS.md](spec/OPERATOR-ALERTS.md), [ruling 123](spec/RULINGS.md#ruling-123)). **It's built and off everywhere.** Switching it on is the owner's, after its security review, and takes all of these:

1. The owner creates and allows the sender address (for example `alerts@podster.dev`) in Cloudflare Email Service, and adds it to the gateway's `send_email` binding under `env.staging`, beside `sign-in@podster.dev`.
2. The gateway's `OPERATOR_ALERTS_FROM` names that address, and its `OPERATOR_ALERTS` is exactly `"true"`, both under `env.staging` in `apps/gateway/wrangler.jsonc`.
3. The API's `OPERATOR_ALERTS` is exactly `"true"` under `env.staging` in `apps/api/wrangler.jsonc`.

Only operators named in `OPERATORS` whose sign-in email is verified are emailed, each at most once a run and 30 times a day, and the deployment at most 100 times a day. The gateway's 5-minute cron sends tier A findings; its hourly cron also sends tier B as a digest. The first run after switching on sends one summary of what was already open, by code. An email lists codes and IDs only, with name-like subjects as `ref:` and 12 hex characters: match them against `GET /v1/moderation/takedown-findings`. If email stops getting through, that record shows `operator_alerts_failing` with the reason. **To switch it off,** unset either `OPERATOR_ALERTS` and deploy: the API's stops queuing and answers the routes as unknown paths; the gateway's stops sending.

## M4's staging run

`e2e/m4-staging.mjs` runs M4's acceptance tests, M4-01 to M4-17. It needs public rooms on, which is **the owner's call at the gate**, and stops at once with exit code 3 while they're off, before making anything public. The owner made that call for staging on 2026-11-10: `PUBLIC_ROOMS` is `true` under `env.staging` in `apps/api/wrangler.jsonc` and nowhere else.

- **People:** a full run takes 23 sign-ins from the test sign-up: 22 new test people and the test operator. The sign-up allows 6 a minute and 40 a day across every run, so the script waits out the minute's limit itself, and only one full run fits in 24 hours.
- **The operator:** M4-14 signs in staging's one fixed test operator, the same person every run. **Before the first full run**, get its ID with `--operator-id`, which signs it in, prints the ID (`per_e2e_…`) and stops, at the cost of one sign-in. **The owner adds that ID to the API's `OPERATORS` once.** Until then M4-14 fails.
- **The operator and the secret:** the operator's password is derived from `E2E_SIGNUP_SECRET`. Rotating that secret means the old operator can't sign in again, so the next sign-in makes a new person, whose new ID must be added to `OPERATORS`, and the old one removed.
- **Logs:** the script runs `wrangler tail --format json` itself for the API, the gateway and the web app, with your own wrangler login. It shows each tail is connected by finding its own marker requests there, and checks what the apps logged (M4-16). No second terminal is needed.
- **Exit:** 0 only when every check passed and nothing was skipped, printed as one line with the counts. Every room it makes public is made private again at the end.

Read the sign-up secret without echoing it, so it never appears on a command line, then run:

```bash
read -rs PODSTER_E2E_SIGNUP_SECRET && export PODSTER_E2E_SIGNUP_SECRET
```

```bash
cd e2e && node m4-staging.mjs --base-url https://gateway-staging.podster.dev --app-url https://app-staging.podster.dev --operator-id
```

```bash
cd e2e && node m4-staging.mjs --base-url https://gateway-staging.podster.dev --app-url https://app-staging.podster.dev
```

`node run-m4-staging.mjs` rehearses it against the local stack, with public rooms on for that run only and the gateway's real limits, and `--public-rooms-off` checks that it stops when they're off.

**Runs so far.** Neither was clean. The owner called M4's gate met on 2026-11-11 anyway, accepting the one failure on its diagnosis and fix ([decision 196](spec/PRODUCT.md#decisions-needed)); a clean rerun after 10:00 UTC on 2026-11-12 still runs as a check. **2026-11-12: the owner dropped that rerun,** writing "i think m4 and m5 pass gate.. there is no need to do anything there". It won't be run, and the gate stands as called. What that leaves is as stated: M4-10's forged `cf-connecting-ip` check has never passed on staging by the script. The [M4 plan](m4-plan.md#abuse-review-step-14) has both in full.

- **2026-11-10:** 102 passed, 3 failed, 0 skipped, 6 owed.
- **2026-11-11, 10:54:23Z to 11:04:19Z,** the script at `6322461`: 107 passed, 1 failed, 0 skipped, 6 owed by design. Of the three earlier failures, M4-03 and M4-13 passed, with the M4-11 checks changed alongside them. The third failed again, and was the run's one failure: the script's matcher for M4-10's forged `cf-connecting-ip` check. Cloudflare refuses that request with its own 403 for error 1000, as plain text to `curl` and as an HTML page to Node's `fetch`, and the matcher took only the plain text. [#277](https://github.com/thachp/podster/pull/277) fixed it, so that check hasn't passed on staging by the script in either run.
- **A first attempt that day, at 10:01Z, stopped after one sign-up:** the fresh checkout lacked the apps' `wrangler` installs, so no tail could start. Run `npm ci` in `apps/api`, `apps/gateway` and `apps/web` of the checkout first; since #277 the script checks for the installs before any sign-up.
- **Sign-ups:** those two attempts used 24 of the day's 40, so the earliest clean rerun is after the window resets at 10:00 UTC on 2026-11-12. *(2026-11-12: the owner dropped that rerun, writing "i think m4 and m5 pass gate.. there is no need to do anything there"; it won't be run.)*

## M5's staging run

`e2e/m5-staging.mjs` is M5 step 10's script: managed repositories end to end, against staging and real GitHub, in `podsterdev`. **It has been written and hasn't run against staging.** Its checks and their IDs are in the [M5 plan](m5-plan.md#step-10-the-staging-script). It accepts `https://gateway-staging.podster.dev` as its base URL and refuses anything else, so there is no local rehearsal of it: locally GitHub is a fake, and `e2e/merge-check.mjs` and `e2e/repo-access-check.mjs` are the rehearsals.

**It has run once, on 2026-11-11,** from 13:18:04Z to 13:20:49Z, against staging at `c8053c3`: 32 passed, 0 failed, 0 skipped, with 2 sign-ups. It left the public repository `podsterdev/e2e-m5-202611111318-b690` for the owner to archive or delete, and the room `ws_323f213040e349bf87206f36690ce226` on staging. Each check's result, what the run showed for the first time and what it didn't cover are in the [M5 plan](m5-plan.md#step-10-the-first-run-on-staging-2026-11-11). Nobody has looked at the repository and merge screens in a browser, M5's security review hasn't been done, and M5's gate hasn't been proposed or called. **Later that day** the security review was done, read-only: [M5 security review](security/m5-review.md). Its runbooks are [credentials](runbooks/m5-credentials.md) and [takedown](runbooks/m5-takedown.md). The gate still hasn't been proposed or called.

**It has run three times, all on 2026-11-11:** again at about 16:50Z against `c6f90bc` (32 passed, 0 failed, 0 skipped), and at about 17:48Z against `e6592b8` (33 passed, 0 failed, 0 skipped, with M5-10e added). Each left one more public repository and room; [the M5 plan](m5-plan.md#step-10-the-day-on-staging-and-the-later-runs-2026-11-11) names them. The architect proposed M5's gate on 2026-11-11, and **the owner called it met on 2026-11-12** ([decision 212](spec/PRODUCT.md#decisions-needed)), for staging only. A further run was to follow as a check. **2026-11-12: the owner dropped that run,** writing "i think m4 and m5 pass gate.. there is no need to do anything there". It won't be run, and the gate stands as called. What that leaves is as stated: M5-16's two halves each passed once, in different runs, and never in one.

- **People:** a run takes **2 sign-ins** from the test sign-up, of its 6 a minute and 40 a day: the room's owner, and a second person who is the room's admin. Its five agents are made under those people and take none. With M4's 23, both runs fit in one day, with 15 to spare.
- **No operator:** every organization may have managed repositories unless an operator took that back ([decision 194](spec/PRODUCT.md#decisions-needed)), so the run needs none, and `OPERATORS` doesn't matter to it. The room is in an organization the owner makes for the run.
- **The organization on GitHub is `podsterdev`, pinned in the script:** it refuses a configuration naming another.
- **GitHub:** Podster's own calls go out from staging, with the Apps' keys the owner set. The script holds no App key. It asks GitHub directly in three ways: about ten reads of the public API with no credential, of GitHub's 60 an hour for one address; calls with the agent's own token from `get_repo_access`; and `git` over HTTPS, as a child process with `e2e/child-env.mjs`'s allow-listed environment, a home directory of its own, and the token in its environment under one name. The token is never printed, never on a command line and never in a file.
- **What it leaves behind:** one public repository in `podsterdev`, named `e2e-m5-<time>-<4 hex>`, with two pull requests, and its room. **Podster has no way to delete a repository, and the script can't.** It prints the repository's name as soon as any request for it is accepted or goes unanswered, and again at the end, for the owner to archive or delete in GitHub. In the room, M5-G1 leaves person review switched on, a publicly claimable opening named Observer, and the claimant as a participant through its public claim. The room itself is made private again.
- **Who it asks as:** both of the run's people are test people, whom staging's `REPOSITORY_REQUESTERS` holds by its `test-people` entry. The script stops, exit 3, if the room's read says its owner may not ask, before it asks for anything.
- **While the switch is off** the script stops at its first read of a room's repository and exits 3, having made its people and a room and no repository.
- **Exit:** 0 only when nothing failed. A check that can't run is printed `SKIP` with its reason and counted: release status is skipped while its route answers as a missing one, and the public-claim check while `PUBLIC_ROOMS` is off. 2 for a refused configuration, and 3 when managed repositories are off on staging.

`--dry-run` checks the configuration, prints the sign-ins and every check, and sends nothing. It reads the organization and the merge App from `apps/api/wrangler.jsonc`, or from the file `--api-config` names, and doesn't read the switch from it: the run asks staging.

```bash
cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node m5-staging.mjs --base-url https://gateway-staging.podster.dev --dry-run
```

The run itself. Every wait is bounded, and the longest, for Podster to notice a moved head, is seven minutes unless `--observe-wait-s` changes it:

```bash
cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node m5-staging.mjs --base-url https://gateway-staging.podster.dev
```

`node m5-staging-selftest.mjs` checks its pure parts and its dry run, and CI runs it.

**Run a third time at about 00:15Z on 2026-11-12, at `6f29ee6`: 67 passed, 1 failed, 0 skipped.** M5-16b passed; M5-16a failed because the log tail lost one event, which the architect ruled the cause of the second run's failure too. [The M5 plan](m5-plan.md#step-10-the-third-extended-run-on-staging-2026-11-12) has it. M5-16a and M5-16b now try once more when the tail loses a line, and say `SKIP`, not `FAIL`, if it loses one twice.

**Run a second time that night, at `772fb42`: 67 passed, 1 failed, 0 skipped.** The log checks and the replayed delivery passed. M5-16b, a misdirected delivery, failed with no log line found for it, and [the cause wasn't known then](m5-plan.md#step-10-the-second-extended-run-on-staging-2026-11-11). `e2e/m5-delivery-probe.mjs` reproduces it with no sign-up: it needs `PODSTER_M5_WEBHOOK_SECRET` and `CLOUDFLARE_ACCOUNT_ID` set, and takes `--repository` and `--pull`.

**Extended on 2026-11-11, and run once before that:** 64 passed, 1 failed, 3 skipped, in 7 minutes 23 seconds. The failure was the script's log tails, which also skipped M5-13, M5-16a and M5-16b; [the M5 plan](m5-plan.md#step-10-the-extended-run-on-staging-2026-11-11) has the run and the fix. The script now has 68 checks: the 33 above and 35 for what the three runs left unshown, listed with each one's exact assertion in the [M5 plan](m5-plan.md#step-10-the-staging-script-extended-2026-11-11). What changes for whoever runs it:

- **Still 2 sign-ins.** The second person also owns a second room.
- **It leaves 2 public repositories,** not 1: `e2e-m5-<time>-<4 hex>` and `e2e-m5-<time>-<4 hex>-<6 hex>`. It prints both.
- **7 minutes 23 seconds on its one run; about 92 minutes at worst,** if every bounded wait ran to its limit. A dry run prints the worst case for the flags given.
- **Logs:** it starts `wrangler tail` for the API, the gateway and the web app, as M4's script does. Run `npm ci` in `apps/api`, `apps/gateway` and `apps/web` first: the script checks for the three installs before it sends anything, and exits 2 without them. The tails use your `wrangler login`; a `CLOUDFLARE_API_TOKEN` in the environment isn't passed to them.
- **Export `CLOUDFLARE_ACCOUNT_ID`,** the account that holds `podster.dev`, as for `scripts/deploy-staging`. The wrangler login holds more than one account, and without the ID wrangler can't choose: that is what failed the first extended run. It's the one name of Cloudflare's a tail is given.
- **The run refuses to start without its tails:** exit 2, with nothing sent to staging and no sign-up taken, unless all three stay up for ten seconds and each then holds a request of the run's own. It prints which tail failed and what wrangler said. **Run `--dry-run` first:** it starts and stops the three tails too, which asks Cloudflare and nobody else. `--skip-logs` runs without the tails, and M5-13a, M5-13, M5-16a and M5-16b then say `SKIP`. The scanner isn't tailed, lines a Worker logged before its tail connected aren't seen, and `wrangler tail` may drop events by sampling under load. All three are shown connected before the first sign-up. M5-13 can't know whether any event was sampled out, and says so. A hit is printed as the Worker, the log line's event name and the kind of string, never the string.
- **Signed webhook deliveries are opt-in.** M5-16a and M5-16b run only when `PODSTER_M5_WEBHOOK_SECRET` is set in the environment of that run. The script reads no file for it, and never prints it, writes it or passes it on. Without it, or without the tails, the two checks say `SKIP` and are counted. The owner sets it, for the run that needs it and no other.
- **Six checks can say `SKIP` with nothing wrong:** M5-09f, AC-13a, AC-13b and AC-13c, each of which needs the script's request to reach Podster before something else does, which nothing outside can force; and M5-16a and M5-16b, when the log tail loses a line in each of two attempts. A skip there means the run didn't show it. A merge that went through when the run had seen the job still behind is a `FAIL` whatever the clocks say. Otherwise Podster's and GitHub's recorded times decide, and a merge from 3 seconds before to 7 seconds after the authority ended is reported as "can't be told", apart from a lost race.
- **Clean-up runs on every way out:** the second person is made the first room's admin again if the run stopped while they were demoted, every grant the run gave is taken back, and what couldn't be undone is printed, with any merge the job hasn't ended yet. **This has never run:** the script has not executed end to end anywhere, and `e2e/static-check.mjs`, in CI, is the only thing that reads its control flow.
- **Ctrl-C** stops the run at its next check or wait, then cleans up: it waits up to two minutes for the step in hand to end first, so nothing lands after clean-up has looked.
- **A hard kill** (`kill -9`, a closed terminal, a lost machine) runs no clean-up. It can leave:
  - **the two repositories,** as any run does;
  - **live grants** in the run's two rooms, and with a live push grant, a repository token that works until its hour is up;
  - **the second person a plain member** of the first room, if the kill fell between the demotion and its undoing;
  - **merges still queued,** which the job ends by itself;
  - `wrangler tail` processes, which end when their terminal does.

  To clear it: the owner archives or deletes the repositories on GitHub, as after any run. Nothing else needs doing for safety. A token expires within its hour. The grants and the demotion are in rooms only the run's two test people could manage, and their session cookies died with the process, so nobody can use or undo them: a grant can be taken back only by the room's owner or an admin, or an admin of its organization. An operator can suspend an agent (`/v1/moderation/agents/{agent}/suspend`); whether that ends a held token wasn't checked.
- **It leaves** one agent disconnected and one removed from the first room. In its own repository M5-C3 tries to make a tag and a release and then to delete them; its result says what GitHub answered to each, so anything left is named there.

**What it doesn't cover:**

- **Whether a refused call reached GitHub.** M5-05 and M5-14 say it doesn't. The script sees Podster's refusal and nothing of what Podster sent, so that stays the API's tests against the fake.
- **A room without Git on GitHub's side.** M5-00 reads from Podster that a room that hasn't asked has no repository. It doesn't look in `podsterdev` for one.
- **A webhook's signature.** An unsigned or badly signed delivery is `scripts/staging-probes`' to check, with `--webhook-secret-set`. The script only reports how long Podster took to notice a pushed commit, and can't tell a webhook from the poll.
- **The operator's recheck** of a degraded repository, and a failed, uncertain or retried setup (M5-03, M5-15). It never breaks a repository's rules to cause them.
- **Bypass lists.** GitHub shows a ruleset's bypass actors to administrators only, so the script sees the two rulesets and their rules and not who may bypass them. That stays Podster's own read-back.
- **The job's own refusal of a moved head.** The script waits until Podster has seen the new head, then wants `merge_task` refused with `commit_changed`. A request that lands before Podster notices, and fails in the job, is M5-S7viii locally.
- **Approval refused after the branch advances** (the rest of M5-08), **a failed check** (M5-12), **another repository** and workflow files (the rest of M5-06), **how long a token works after the agent is removed** (the rest of M5-07), and **the Workers' logs** (M5-13).
- **Production.** There is none.

## M6's release-on staging run

*Added 2026-11-23.* `e2e/m6-release-staging.mjs` is M6's acceptance run with release switched **on**, for static sites. `e2e/m6-staging.mjs` stays the run for release switched off. **It hasn't run against staging,** because release isn't on there. *2026-11-24: superseded. It ran on staging from main `d7c7247d`: 17 passed, 0 failed, 4 out of scope, and the owner called the static-site gate met ([the call](m6-plan.md#the-owners-call-2026-11-24-static-sites)).* It gives the `deploy` grant through the repository grant route, which takes the action `deploy` since PR #566. It still reads `packages/contracts/openapi.yaml` first and refuses, exit 3, with nothing sent, if a checkout's grant route doesn't list `deploy`.

It releases a tiny static site through the real flow: a managed repository in `podsterdev`, the coding agent's pull request, the room's admin's review and merge, a member's request and the admin's approval. Then it checks each part of [the gate](m6-plan.md#the-gate) a script can show from outside, M6-R01 to M6-R17:

- release switched off publishes nothing, private or public (M6-01, M6-23);
- an operator taking release from the organization refuses the owner's switch-on (AC-10, M6-02);
- who may configure and approve (AC-11, M6-03), and claiming a DevOps opening grants no deploy right (expanded criterion 3, AC-17);
- refused requests: another commit, another room's task, another environment, a named repository, host or label (AC-05, M6-09, M6-21);
- the release served at the default host, its marker naming the release and the merged commit, and one release for a repeated idempotency key (M6-04, M6-06, M6-11);
- the host's answers: the fixed headers and the sandbox, GET and HEAD only, no cookie set, nothing more for a request carrying Podster's cookie names or an `Authorization` header, and, in a browser, no reading or setting of `podster.dev`'s cookies and no reach to the API (M6-12, M6-13);
- an agent's request with its own grant, declined (AC-17);
- a merged commit whose site holds `_headers` fails with a reason code while the merge stays succeeded, reported apart, and the task Sheet says "Merged · Deployment failed" (M6-07, M6-08, M6-25, UI-02, AC-16);
- a grant taken back between request and approval fails the release (AC-13, M6-10);
- a report by address, the operator's suspension, the host down within the wait, and a lift that restores nothing until a new release (M6-19, M6-27);
- switching release off unpublishes and keeps the records (M6-16), and the room made private again (M6-23).

**Out of scope for now:** custom domains (M6-14, M6-15, M6-26) and apps with code (M6-13 as revised for Workers). Those four checks always say `SKIP`, are printed apart, and don't stop exit 0.

**Not covered:** a failed check with no merge (M6-08's first combination: the run's repository has no CI), rollback (M6-17), the caps (M6-18), archiving (M6-20), the Workers' logs (M6-22), export (M6-24), the domain-wide stop (M6-27's second half), and a provider's own refusal of an upload (AC-16's provider half, shown only by the API's tests).

- **Before anything is sent** it reads the contract for the deploy grant. **Before any sign-up,** signed out: the agent configuration, a signed-out 401, `deploy_release` in capabilities discovery (listed only while the API says `RELEASES` is exactly `true`), and the content Worker's own not found for an unknown host on `podster.site`. Any of those missing is exit 3, or 2 for a preflight that fails outright.
- **After the owner's sign-up only,** before any other sign-up, the repository or a public room: the room must answer its release configuration, and a request mustn't be refused `release_not_available`, which staging answers while a provider is configured and `RELEASE_PATH_COMPLETE` is false. Either is exit 3 with that one sign-up taken.
- **No read shows whether a content provider is configured.** Nothing signed out does, and nothing a test person or an operator can read without changing state: the release configuration, capabilities discovery, the operators' findings and the content Worker's answers are the same either way. So the run can't refuse on it before starting. With no provider a release stays queued, M6-R06 fails saying so, and clean-up runs. Check the six `CONTENT_*` settings with the owner before a run.
- **People:** 4 takes of the test sign-up: the owner, the room's admin, a member, and staging's fixed test operator, which must be in the API's `OPERATORS` ([M4's run](#m4s-staging-run) has `--operator-id`). Without it M6-R02 and M6-R14 fail. One agent, under the owner, takes none.
- **GitHub:** one public repository, `e2e-m6-<time>-<4 hex>`, with two pull requests. `git` runs as M5's run runs it. The browser is Playwright's Chromium (`node install-browser.mjs` once), with `e2e/child-env.mjs`'s environment.
- **Clean-up, on every way out but a hard kill:** a suspension lifted, the organization's release given back, release off in the room, the room private, grants taken back, the agent disconnected, sessions signed out. The repository stays, for the owner to archive or delete on GitHub, and so do the people, the organization, the two rooms and their tasks.
- **Exit:** 0 only when every in-scope check passed and none said `SKIP`; 1 otherwise, naming what wasn't shown; 2 for a refused configuration or a failed preflight, no sign-up taken; 3 when release isn't on with a provider.

The dry run reads the contract, prints the sign-ups and every check, and sends nothing. It exits 0 once the configuration is complete; the next gate, release on with a provider, needs staging, so only the run itself reaches it:

```bash
cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node m6-release-staging.mjs --base-url https://gateway-staging.podster.dev --dry-run
```

The run, once release is on with a provider:

```bash
cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node m6-release-staging.mjs --base-url https://gateway-staging.podster.dev
```

`node m6-release-staging-selftest.mjs` checks its pure parts, its dry run, and each refusal against a stand-in that answers on this machine, and CI runs it. Nothing has shown the run past the owner's first sign-up. *(2026-11-24: superseded; the full run passed on staging, [above](#m6s-release-on-staging-run).)*

## M6's staging run with an app with code

*Added 2026-11-25.* `e2e/m6-code-app-staging.mjs` is the staging run with a real app with code that [the M6 plan owes](m6-plan.md#the-content-worker-serves-apps-with-code-built-2026-11-25). **It runs from GitHub Actions, not from a laptop:** the owner's machine sits behind a web filter that blocks `*.podster.site`, so the run can't reach the app's host there. The owner approved running it from Actions on 2026-11-25. **It hasn't run yet:** it needs this workflow on `main` and the environment's secret set.

It releases one tiny app through the real flow, as the static run does (it shares that run's steps, `e2e/m6-release-run.mjs`): a managed public repository in `podsterdev`, the coding agent's pull request holding `site/index.html`, `site/podster-app.json` (`{"main":"index.js","store":true}`) and `site/worker/index.js`, the room's admin's review and merge, the agent's request with a `deploy` grant, and the admin's approval. Then, from outside, M6-C01 to M6-C11:

- the release served at the app's default host (M6-C01);
- the release marker is the static file, byte for byte, and not the module's answer, while a path with no file reaches the module (M6-C02);
- a read reaches the module, with the fixed headers (`no-store`, `Access-Control-Allow-Origin: null`, the sandbox), and the app's `Set-Cookie`, CORS, `Cache-Control` and own headers dropped (M6-C03); the module sees exactly `STORE` and reads a row from it (M6-C04);
- writes: the content Worker's own preflight answer, a JSON `POST` reaching the module, a non-JSON one refused `415` (M6-C05); and the write budget at its deployed figure, 300 a 10-minute window: about 300 small writes, one at a time, all reaching the app, then `429 write_budget_spent` with a `Retry-After` to the window's end (M6-C06). It waits for a fresh window, at most about 2 minutes, when too little of the current one is left;
- the app's `fetch` gets `podster-outbound`'s `403` and its `connect()` is refused (M6-C07);
- an app that spins is stopped by the 50 ms CPU limit, `502 app_error` within 10 s, while the same module's light work answers `200` (M6-C08);
- an app whose body fails after its answer's headers were sent never reaches a visitor as a clean `200`: failing 300 ms in, within the content Worker's 1-second hold (`/api/after-headers`), it is the content Worker's own `502 app_error`; failing 2.5 seconds in, past the hold (`/api/after-hold`), it is a `200` whose body was aborted; with the fixed headers either way. A `200` whose body ended normally fails, cut short or whole. What an app stopped by its CPU limit 2.5 seconds in (`/api/spin-after-hold`) reaches a visitor as is recorded in the same line, not judged: staging saw that body end normally, most likely the platform ending it, a known platform limitation that stays unconfirmed until `/api/after-hold` passes on staging (M6-C09, judged since 2026-11-26; it was only recorded before; its routes fail their own body since later that day, since the CPU limit stops a spin about 2.5 s in, past the hold);
- unpublish, by switching release off: the host and its marker answer not found within the wait, a write gets `405`, and the task's status says no release exists (M6-C10);
- **from the operator's side** *(2026-11-26)*: the app's store is deleted once the unpublish retired its label (M6-CX1). Nothing a test person can read shows it, so the run reads the content account's list of D1 databases with a read-only token: once just before the agent asks for the release and once when it is served, and the one `podster-store-…` database new between the two is the app's store. More than one new, or none, decides nothing and fails. After M6-C10 it reads the list every 30 s, for up to 20 minutes from the switch-off, until neither that store's ID nor its name is listed. It only sends `GET`s of that list, and prints no store's name or ID, no token and no account ID;
- the room made private again (M6-C11).

Each result prints as `PASS`, `FAIL`, `RECORDED` or `SKIP`; exit 0 needs every judged check to pass. **M6-CX1 is skipped** (`SKIP`, naming the secrets) until the environment holds both of its secrets, and a skipped M6-CX1 doesn't change the exit code; one set but malformed fails it. People: **2 takes of the test sign-up** (the owner and the room's admin); the agent takes none. One release, one of the room's 2 uploads an hour. Person IDs print as `[owner]` and `[admin]`, and the app's host as `[app host]`. Clean-up and exit codes are the static run's; the repository stays for the owner to archive or delete.

**The workflow** is `.github/workflows/m6-code-app-staging.yml`, started by hand only. Its job uses the GitHub environment **`staging-e2e`**, which holds **`PODSTER_E2E_SIGNUP_SECRET`, set by the owner**, and, for M6-CX1, **`PODSTER_E2E_STORE_LIST_TOKEN`** and **`PODSTER_E2E_CONTENT_ACCOUNT_ID`**. The secrets reach only the test step, as environment variables. The job reads this repository and nothing else, runs the run's self-test first, and may take up to 60 minutes, 20 of them M6-CX1's wait.

**M6-CX1's secrets are the owner's to add,** with `scripts/wizards/store-list-token.sh`, run at a terminal. It walks through making a Cloudflare API token on the content account (the second account, which holds `podster.site`) with **Account · D1 · Read alone**, on that account alone, for about 90 days and with no IP filter, checks it can list that account's D1 databases, and sets it and the account's ID in `staging-e2e`, refusing unless that environment deploys from `main` alone. No narrower permission lists D1 databases, and [the M6 plan](m6-plan.md#what-s5s-second-pr-built-the-reconcile-of-stores-and-the-ceilings-two-fixes) reads D1 Read as able to query apps' rows too, which is why the API's own reconcile holds no such token. This one is held by CI's test environment alone and the run only lists with it. Renew it by running the wizard again.

```bash
gh workflow run m6-code-app-staging.yml
gh run watch "$(gh run list --workflow m6-code-app-staging.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

Before a run, check with the owner that the deployed content Worker serves apps with code (`CODE_APPS_ENABLED`, with `APP_LIMIT_CPU_MS` and `APP_LIMIT_SUBREQUESTS` set) and that the API's gate for code is open (`CODE_RELEASES_COMPLETE`). No signed-out read shows either; if one is missing, M6-C01 fails naming `release_marker_missing` or `release_code_not_available`, and clean-up runs.

`node m6-code-app-staging-selftest.mjs` checks the run without a network: its plan and exit code, the figures it expects against `apps/content` and `apps/outbound`, the app's module run with stand-ins, how it judges answers, M6-CX1's skip, its list read against a stand-in for Cloudflare's and how it picks out the app's store, the wizard's `--help`, and each refusal before anything is sent. CI runs it.

## M6's staging run for custom domains

*Added 2026-11-25.* `e2e/m6-custom-domain-staging.mjs` is the acceptance test for custom domains: it turns M6-X14, M6-X15 and M6-X26 (labels in `e2e/m6-release-staging-lib.mjs`) into checks against staging. **It runs from GitHub Actions, not from a laptop,** for the same reason as the code app run: the owner's machine can't reach `*.podster.site`. **It hasn't run yet:** it needs this workflow on `main`, the `staging-dns` environment and its three secrets.

**Blocked today by `RESERVED_DOMAINS`.** The test customer's domain is `opster.dev`, and `opster.dev` is one of `podster_core::hostnames::RESERVED_DOMAINS`, so the API refuses every name under it `hostname_reserved`. The script reads that list from the checkout before it takes a sign-up and refuses, exit 3, naming it. Taking `opster.dev` off the list (a core and contract change) or naming another test domain is a ruling, owed before the first run.

The test customer's domain is `opster.dev`, on the podster.dev account; the content zone, `podster.site`, is on the second account.

**The CNAME mode, and why the default run is `dns-only`** *(2026-11-26)*. The run takes `--cname-mode dns-only|proxied`, the workflow's `cname_mode` input, defaulting to `dns-only`. Until then the run made the name's `CNAME` proxied, as spike D's was; `opster.dev` is itself a Cloudflare zone, so Cloudflare used orange-to-orange and served `opster.dev`'s own `*.opster.dev` certificate, and X14-4 couldn't show the custom hostname's own certificate. Cloudflare's documentation ([how it works](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/saas-customers/how-it-works/), [certificate and hostname priority](https://developers.cloudflare.com/ssl/reference/certificate-and-hostname-priority/)) says orange-to-orange applies only when the customer's record is proxied. With a DNS-only `CNAME`, as a customer whose DNS isn't on Cloudflare publishes it, `podster.site`'s custom hostname serves its own certificate, issued by HTTP validation through the `*/*` route and its no-Worker validation routes, which is what X14-4 must show before production. `proxied` stays for checking the orange-to-orange case. The DNS guard allows a `CNAME` only with `proxied` equal to the mode. In either mode, before the custom hostname is active and has its certificate, the name may answer an error page or fail its TLS handshake; every check counts that as not serving the marker. Each run uses a fresh label, `cd-<10 random characters>.opster.dev`, since a claim never transfers. It releases a tiny static site in room A through the real flow (the code app run's steps, `e2e/m6-release-run.mjs`), and makes rooms B and C, each public with release on and a repository (switching release on needs one). Then:

- **X15-1:** in room A, Podster's own domains, the content domain, its fallback origin and names under them are refused `hostname_reserved`; `github.io` and `co.uk` `hostname_public_suffix`; an IP, a wildcard and a single label `400` with their codes; malformed names `hostname_invalid`; a body that isn't `{ hostname }` `invalid_argument`. None leaves a request.
- **X14-1:** room B asks for the run's name and drops the request at once; its challenge value and the name's `CNAME` to `fallback.podster.site` (DNS-only, or proxied in `proxied` mode) are published. Room A asks for the same name and is held for 150 s (two of the proof job's looks): it stays `pending` (`proof_pending`), the configuration names no custom host, and the name doesn't serve room A's marker.
- **X15-2:** rooms B and C ask for `race.<run name>` and both challenges are published at once: exactly one is claimed, the other refused with a reason code.
- **X26-1:** room B's value didn't claim the name during the hold; once room A publishes its own, it is claimed within the wait.
- **X14-2:** Cloudflare reads the custom hostname `active` (`setup_status`), and `custom_host` names it.
- **X14-3:** over HTTPS on the custom name, the marker names the served release and merge commit, and the index is the release's, with the fixed headers, `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`) and no cookie.
- **X14-4, judged in `dns-only` mode:** the certificate served for the name, reported with its names, issuer and dates. It passes only if it names the exact custom host (a wildcard of `opster.dev` isn't enough), isn't `opster.dev`'s own certificate, is trusted by Node, and was issued within the last 2 days. This is the first live check that HTTP validation passes with the `*/*` route and its no-Worker validation routes (`ssl.status` reaching active); the API doesn't expose `ssl.status` itself. **In `proxied` mode it is only recorded,** since orange-to-orange serves `opster.dev`'s own certificate.
- **X14-5:** the removal: the request goes `ending`, `custom_host` is null at once, and the name stops serving the marker within the wait.

**Out of scope, with why:** a removed claim being freed (`ended`) needs Cloudflare to read the hostname gone twice ten minutes apart (`GONE_SPAN_MS`), so at least 20 minutes (X14-6); the 72-hour expiry of a pending request (X26-2) and the daily recheck ending a claim after two definite noes 24 hours apart (X26-3) are time-dependent, and staging has no test clock. People: **2 takes of the test sign-up** (the rooms' owner and admin); the agent takes none. Each room makes at most two hostname requests, of its 5 an hour; at most 2 custom hostnames are made at Cloudflare.

**DNS writes go through one guard** (`dnsAllow` in `e2e/m6-custom-domain-staging-lib.mjs`, after spike D's `guard.mjs`): only `TXT` at `_podster-challenge.<name>` holding one challenge value, not proxied, and `CNAME` to `fallback.podster.site`, proxied exactly as the run's mode says, only at names under the run's label, TTL 60; a delete only of a record the run made, or that a listing of a name it tried finds under its label; no other type, no apex, no wildcard, no other zone, no `PUT` or `PATCH`. Cloudflare can't limit a token to record names, so this guard is what does. **Clean-up, on every way out:** each room's open hostname request removed through the API first, then every DNS record deleted and each name listed again, release off, the rooms private, grants taken back, the agent disconnected, sessions signed out. The removed claims stay `ending` until Cloudflare reads them gone; the three repositories stay for the owner to delete.

**When the run is cancelled or times out,** GitHub Actions sends `SIGINT`, then `SIGTERM` a few seconds later, then `SIGKILL`. `SIGINT` first takes the same fast path as `SIGTERM` below (in manual mode, after printing the records to delete), then the full clean-up above. `SIGTERM` cuts it short: it deletes every DNS record the run holds and asks each room's hostname request to be removed, side by side, for at most 2 seconds, then exits 143. **What may be left, for the owner to check after a cancelled or timed-out run:** a DNS record under the run's `cd-…` label on `opster.dev` (the output lists any still held; a create whose answer was lost isn't listed, so look under the label); a hostname request still `pending` or `claimed` in room A, B or C, and with it a custom hostname at Cloudflare on `podster.site`; release switched on and the rooms public; the agent's and people's grants; the agent's link; and the test sessions, which expire on their own.

**The workflow** is `.github/workflows/m6-custom-domain-staging.yml`, started by hand only, sharing the code app run's concurrency group. Its one job uses the GitHub environment **`staging-dns`**, **deployable from `main` only, which the architect creates**. It holds three secrets: **`OPSTER_DNS_TOKEN`** and **`OPSTER_ZONE_ID`**, and its own copy of **`PODSTER_E2E_SIGNUP_SECRET`**. A job can use one environment, and the run interleaves API and DNS writes, so two jobs would have to hand a session or the token between them; a copy of the sign-up secret here is narrower, and keeps the DNS token out of `staging-e2e`. The secrets reach only the test step, as environment variables; the script takes the DNS pair out of its environment at once and scrubs both from its output.

**The owner's step:** run the wizard at a terminal. It walks Cloudflare's dashboard (My Profile → API Tokens → Create Token → Custom token): **Zone → DNS → Edit, on `opster.dev` only, no Zone Read, an expiry about 90 days out, no IP filtering**. It reads the token hidden, checks Cloudflare reads it active, and sets it with `gh secret set OPSTER_DNS_TOKEN --env staging-dns`; then the zone ID from `opster.dev`'s Overview page, checked by listing one record, set the same way; then the sign-up secret from `~/.podster/e2e-signup-secret.staging`. It never echoes a value. Run it again to renew the token.

```bash
scripts/wizards/opster-dns-token.sh
```

Then:

```bash
gh workflow run m6-custom-domain-staging.yml                          # dns-only, the default
gh workflow run m6-custom-domain-staging.yml -f cname_mode=proxied    # orange-to-orange; X14-4 only recorded
gh run watch "$(gh run list --workflow m6-custom-domain-staging.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

What remains: the token could rewrite any record on `opster.dev`, its wildcard included; that zone serves nothing else. For stronger isolation, use a throwaway test domain on an account of its own.

`node m6-custom-domain-staging-selftest.mjs` checks the run without a network: its plan and exit code, the figures it expects against `crates/core`, `apps/api` and `apps/content`, the DNS guard, its DNS client against a stand-in fetch, how it judges answers, and each refusal before it takes a sign-up or writes DNS. CI runs it.

### Manual-DNS mode: `war3.org`

*Added 2026-11-26.* Run [45832698985](https://github.com/thachp/podster/actions/runs/45832698985), `dns-only` on `opster.dev`, still served `opster.dev`'s own `*.opster.dev` certificate, so X14-4 failed: Cloudflare picks the customer zone's certificate whenever the name is under a Cloudflare zone, proxied or not. X14-4 needs a customer domain whose DNS isn't on Cloudflare. The owner's **`war3.org`** is at Squarespace (name servers `ns-cloud-c*.googledomains.com`, SOA minimum 300 s), which has no DNS API, so **the owner adds the two records by hand while watching the run's log.**

It is started with the workflow input `test_domain=war3.org`; the default, `opster.dev`, is the full run above. The input reaches the script through `env`, checked by a `case`, as `cname_mode` does. `war3.org` is the one manual domain, hard-coded in the script's allow-list (`MANUAL_DOMAINS`). Its CNAME is always DNS-only, and `-f cname_mode=proxied` with it is refused. In manual mode:

- **Only room A's path runs:** sign-up, organization, room A, its repository and release, and room A's ask for `cd-<10 random characters>.war3.org`. No race, no decoy, no rooms B or C, no refused names.
- **The run makes no DNS API call.** The workflow passes the `OPSTER_*` secrets empty, and the script doesn't read them. The job stays in `staging-dns` for its copy of the sign-up secret.
- **Checks:**
  - X14-2: the claim and Cloudflare `active`.
  - X14-3: the release served over HTTPS.
  - X14-4: judged with the `dns-only` rules. The certificate must name the exact host, must not be a wildcard of `war3.org` or `war3.org`'s own, must be trusted by Node, and must have been issued within 2 days. Its issuer and validity are recorded.
  - X14-5: the removal.
  - Every other check says "not in manual mode".
- **Waiting:**
  - The run waits up to 30 minutes for both records, checking every 15 s. It reads them from `war3.org`'s own name servers, found by an NS lookup and asked directly over UDP, so no resolver's cached miss hides them. If UDP fails or times out, it asks Google's DNS-over-HTTPS JSON API (`dns.google/resolve`) without caching.
  - Then it waits at least 480 s for the claim. The API's proof check reads through `cloudflare-dns.com`, which may cache the challenge's name as missing for up to the SOA minimum of 300 s, and the proof job looks once a minute.
- **Every way out prints `Delete these 2 records in Squarespace: …`:** pass, fail, the 30-minute timeout, and a cancel or timeout of the job (`SIGINT` or `SIGTERM`, where it is printed first). On a normal end it follows the usual clean-up of Podster's state. If the run stopped before room A asked, it says there is nothing to delete.

**The owner's steps:**

1. **Start the workflow** with `test_domain=war3.org`: `gh workflow run m6-custom-domain-staging.yml -f test_domain=war3.org`, or Actions → *M6 custom domain staging* → Run workflow, with `test_domain` set to `war3.org`.
2. **Open the log:** `gh run watch "$(gh run list --workflow m6-custom-domain-staging.yml --limit 1 --json databaseId --jq '.[0].databaseId')"`, or the job's page in Actions. The release comes first and takes about 5 to 15 minutes. Then look for the block headed **`ADD THESE 2 DNS RECORDS for war3.org`**. It is printed again every 5 minutes while the run waits.
3. **Add both records** in **Squarespace → Domains → `war3.org` → DNS → Custom records**, copying each field from the block:
   - `TXT`, Host `_podster-challenge.cd-xxxxxxxxxx`, Data the 64-character challenge value as printed, without quotes.
   - `CNAME`, Host `cd-xxxxxxxxxx`, Data `fallback.podster.site`.
   - TTL 5 minutes (300 s), or the lowest Squarespace offers.

   The block also gives each record's full name under `war3.org`.
4. **Wait.** The log says when each record is seen at `war3.org`'s name servers, then the claim, `active` and the checks. Both records must show within 30 minutes of the block first appearing; otherwise X14-2 fails and the run cleans up.
5. **Delete the 2 records afterwards,** however the run ended, on the same Squarespace page. The last lines of the log name them. A claim the run removed stays `ending` on Podster's side until Cloudflare reads it gone; that doesn't need the records.

## M8's staging run for previews

*Added 2026-11-28.* `e2e/m8-preview-staging.mjs` is step 12 of [the M8 preview plan](m8-preview-plan.md#12-build-order), the staging acceptance that issue 635's last criterion asks for. **It runs from GitHub Actions** (`.github/workflows/m8-preview-staging.yml`, started by hand), since the owner's machine filters `*.podster.site`. **It hasn't run yet.** It needs previews on for staging ([Setting up previews](#setting-up-previews-m8), then the architect's PR that sets `PREVIEWS`); until then it stops with exit 3 after the owner's sign-up, naming `previews_off` or `PREVIEW_TICKET_KEY`.

With one disposable public room and a tiny app with code in three merged commits (A, B, and C, which adds a `_headers` file the release job refuses), it releases A to production, previews B while production's marker keeps naming A, then checks the preview host's access rules from Node with a hand-kept cookie jar and in Chromium, Firefox and WebKit through Playwright (started with `e2e/child-env.mjs`'s environment): anonymous visitors, a person in another organization and a removed member are refused; a member gets in through the fragment-ticket exchange and their session reads and writes; replayed, expired, forged and misplaced tickets and cookies are refused, a ticket and a session among them taken to a second disposable room's preview host (refused by `aud`); each app's store keeps its own rows; `/__podster/` answers itself for every method on both hosts; service workers are refused; frames and popups give nothing; the preview's headers are its own and production's are unchanged. Then it publishes B with its exact build, shows a failed replacement keeps B on the preview, and deletes the preview. From the operator's side it then reads the content account's D1 list until the preview's store is gone (M8-P14S, with M6-CX1's two secrets, skipped without them). Each check prints `PASS`, `FAIL`, `NOT SHOWN`, `SKIP` or `ELSEWHERE`; two are NOT SHOWN by design, each with why. The custom preview hostname, M8-P11, prints `ELSEWHERE`, never `PASS`: the workflow's second job judges it.

**M8-P11, the workflow's second job** (`custom-preview-hostname`, `--mode p11`), *added 2026-11-28*, runs after the first (`needs`) for `-f mode=full`, or alone with `-f mode=p11`. It uses M6's custom-domain environment, **`staging-dns`**, and its three secrets exactly as `m6-custom-domain-staging.yml` passes them (`OPSTER_DNS_TOKEN`, `OPSTER_ZONE_ID` and its own `PODSTER_E2E_SIGNUP_SECRET`), so the first job keeps `staging-e2e` and never sees the DNS token. With its own 4 sign-ups, room, repository, merge and preview of B, it asks for **`pvw-<10 random characters>.opster.dev`**: never the apex, `www` or M6's `cd-` names, and it refuses before any sign-up, exit 2, if the name or its challenge's name already holds a DNS record. It publishes the DNS-only `CNAME` to `fallback.podster.site` and a placeholder challenge before the ask, against a resolver caching the challenge's name as missing, then the room's own challenge; waits for the claim and for Cloudflare's `active`; then, from Node, on that host: anonymous is `303` to `/preview-access`, a member gets in through the exchange and reads B (with HSTS without `includeSubDomains`), that session is refused on the default preview host, and a person in another organization is refused. Then it disconnects the name, sees the host stop serving while its DNS is still in place, sees the default preview host still gate, and deletes its records. Its DNS writes go through one guard (`p11DnsAllow` in `e2e/m8-preview-staging-lib.mjs`): only those two names, and a delete only of a record it made or that a listing finds with exactly the type, name and content it asked to create. A stop (a cancel's SIGINT or SIGTERM, or its 50-minute deadline) asks for the request's removal and deletes its records at once, then cleans up in full: the request, then DNS, then the preview, release, the room and the shared clean-up. Its worst case is 2,495 s; the job allows 70 minutes. **M8's gate counts only when both jobs pass.**

People: **4 takes of the test sign-up**. Uploads: four in the first room, against its 2 in a rolling hour, so the publish and the failed replacement wait for the hour, and one in the second: a run takes about an hour and three quarters. **SIGINT, SIGTERM (a cancel) and the run's own deadline** (`--deadline`, 160 minutes) each stop it at once, ending every wait, request and browser, and clean-up still runs; the job allows 180 minutes. The workflow uses **`staging-e2e`**, its **`PODSTER_E2E_SIGNUP_SECRET`**, and for M8-P14S **`PODSTER_E2E_STORE_LIST_TOKEN`** and **`PODSTER_E2E_CONTENT_ACCOUNT_ID`**. Clean-up deletes each room's preview, switches release off, makes the room private, takes back grants, disconnects the agent and signs out; the repositories stay, and the run lists every e2e repository still in `podsterdev` for the owner to archive or delete.

```bash
gh workflow run m8-preview-staging.yml
gh run watch "$(gh run list --workflow m8-preview-staging.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

`node m8-preview-staging-selftest.mjs` checks the run without a network: its plan and exit code, the figures it expects against `apps/content`, `apps/web` and `crates/core`, the app's module, how it judges answers, and each refusal before anything is sent, against `e2e/m8-preview-staging-standin.mjs`. CI runs it.

## Explore's cursor key

`EXPLORE_CURSOR_KEY` seals Explore's cursors (M4 step 14): 64 hex characters, such as the output of `openssl rand -hex 32`. **The owner sets it**, and nobody else does. Until then Explore shows its first page only and refuses any cursor, so it's needed before `PUBLIC_ROOMS` is switched on. It has been set on staging since 2026-11-09. Changing it later only ends cursors already handed out.

```bash
cd apps/api && npx wrangler secret put EXPLORE_CURSOR_KEY --env staging
```

## Checking uploads on staging

`e2e/upload-check.mjs` sends real uploads down the deployed path, so it shows what the edge does with a chunked upload, which local runs can't. It needs a person's session cookie, and it leaves a room named "Upload check" behind.

```bash
cd e2e && PODSTER_E2E_COOKIE_A='<cookie>' node upload-check.mjs --base-url https://gateway-staging.podster.dev --big
```

**CPU time:** a Worker can't read its own, because its clock doesn't move while it computes. Read it from the platform, with this running while the check does:

```bash
cd apps/api && npx wrangler tail podster-api --env staging --format json --search upload.stored
```

Each stored file logs one `upload.stored` line, with the object ID, bytes, chunks and wall time. Compare the invocation's CPU time with the limit, which is 30 seconds unless `limits.cpu_ms` raises it. An outcome of `exceededCpu` means it went over.

## Checking M2 on staging

`e2e/m2-staging.mjs` is the start of M2 step 11's staging run. It uploads through the gateway and waits for the scanner's verdicts: a clean text file has to become `ready`, and the EICAR test string `blocked`. Then it downloads the clean file as a person and as an agent, checking the bytes and the file headers, and checks the refusals: a blocked file, an unknown file, someone outside the room, no credential, an executable, a file over 100 MB and a wrong hash. Then it runs steps 5 to 8: an input asset linked to a guest agent's task, which only then sees and downloads it, a submission with a file that the reviewer reads by its exact hash and approves, approval refused once a submitted file is removed, an expected output made ready by that approval that stays ready with `files_available` false after its file is removed, and removal answering 410 `file_removed`. Three cases are listed as skipped. Approval refused after a submitted file is blocked is one, because only a later scan can block a file that's already ready, and a run can't cause that scan. The others are the hour sweep and load. Without `--big`, the 100 MB case is skipped too. `--big` adds a 100 MB file through the scanner, retried once with a fresh token if the network fails, and a network failure reports its cause rather than only "fetch failed". It leaves a room named "M2 staging" and its files behind.

With staging's test sign-up, as for the journey:

```bash
cd e2e && PODSTER_E2E_SIGNUP_SECRET='<secret>' node m2-staging.mjs --base-url https://gateway-staging.podster.dev
```

A verdict waits up to 300 s by default, for a Container that may be starting cold. `--verdict-wait-s` changes that. Read the scanner's side while it runs:

```bash
cd apps/scanner && npx wrangler tail --env staging --format json
```

Locally, `node run-m2-staging.mjs` runs it against the local stack with a stand-in for the scanner. The stand-in reports the EICAR string as a finding and anything else as clean, so a local run checks the queue message, the verdict route and downloads, but not ClamAV or the Container. It also checks that no file name, token, scanner secret or finding reached the Workers' logs.

