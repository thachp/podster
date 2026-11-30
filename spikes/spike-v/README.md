# Spike V: app variables and secrets on a dispatch namespace

**Run 2026-11-30 on the second account's dispatch namespace; every script it made is deleted.** The report, with the answers and what they mean for stage 4, is [docs/spikes/spike-v-app-env.md](../../docs/spikes/spike-v-app-env.md). Nothing builds on this folder.

| Path | What it is |
| --- | --- |
| `spike.mjs` | The runner: `run`, `followup` (the second run, on secret carry-over and the plan's count limit), `cleanup` (deletes any `spike-v-*` script and confirms by reading) |
| `results/` | The two runs' output, redacted: no token, account ID, namespace name, 32-hex ID, JWT or secret value |

It reads `~/.podster/spike-v.token`, `~/.podster/cloudflare-account-id.second-account` and `~/.podster/second-account-dispatch-namespace.txt` into memory, sends them only to `api.cloudflare.com`, and refuses any write that isn't to a `spike-v-*` script or the assets upload. It writes scripts, so a rerun needs the owner's yes and a token.
