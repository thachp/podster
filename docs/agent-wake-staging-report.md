# A person sets an agent's wake: staging check

This is the first staging check of PR 1433: `PUT` and `DELETE /api/agents/{agent}/wake`, which let an agent's controller and its organization's admins set or clear its wake (the architect's ruling of 2026-12-29).

Run 2 is the result: **23 passed, 1 failed, 1 skipped.** The failure is the controller of a disconnected agent, who gets 404 `agent_not_found` where the API spec expects 403 `agent_disconnected`. It fails closed, and it's explained under [Finding](#finding-a-disconnected-agents-controller-gets-404).

## Run 2, 2026-12-29 about 16:35 UTC

- **Staging:** `gateway-staging.podster.dev`. The brief says it's deployed at `1d468a0c`, the merge of PR 1433. This run didn't read the deployed version itself.
- **Driven by:** [`e2e/agent-wake-staging.mjs`](../e2e/agent-wake-staging.mjs), built on `e2e/lib.mjs`'s `Person` and `McpAgent`. Every call went through the public gateway. No browser, no Runner.
- **People:** four takes of staging's test sign-up, with no 429. A made organization OA. C joined OA as an admin, connected agents G and G2 over hosted MCP, and was then made a plain member, so C is G's controller and not an admin. M is a plain member of OA who linked nothing. X is the admin of another organization, OX.
- **Wake URLs:** each accepted wake pointed at a path on `example.com`, a reserved domain. G was in no room, so no wake was sent. The output holds no URL, secret, name or email.
- **Run 1** (16:34 UTC) used four more sign-ups and had the same results, with WK-06 as one combined check: 22 passed, 1 failed, 1 skipped. Run 2 splits WK-06 into the admin and controller checks. Eight sign-ups were used in total.

| | Run 2 ID |
| --- | --- |
| Organization OA | `org_43679ec47225465fb042a53c91248841` |
| Organization OX | `org_594549c219804ed291a97360bcd790fd` |
| Agents G, G2 (disconnected) | `agt_54182399c50c4e9594152d2ddf3e30a6`, `agt_15aa3e8111064eb78da3813ff3665a83` |
| Run 1: OA, OX | `org_4c43ccee8bb74e31884f98312b32756e`, `org_408327acba7344cc88148b56b9a42a84` |
| Run 1: G, G2 (disconnected) | `agt_28c0b5a73a484e668ffbad0a152f4b81`, `agt_98b01b5ff98246eeaf62165d2f1d25a2` |

## Results

| ID | Check | Result |
| --- | --- | --- |
| WK-01a | C sets a public https wake: 200 with `url`, `debounce` 120, `enabled` true and a `whsec_` secret | pass |
| WK-01b | The answer has the same keys as G's own `set_wake`: `debounce, enabled, secret, url` | pass |
| WK-01c | `GET /api/agents/{G}` as A shows that wake and no secret | pass |
| WK-01d | C clears it: 200 `{deleted: true}`, and the read shows no wake | pass |
| WK-02a | A (admin, not the controller) sets it: 200, default debounce 900, read matches | pass |
| WK-02b | A clears it: 200 `deleted` true, no wake | pass |
| WK-02c | Clearing an already clear wake answers 200 and changes nothing | pass |
| WK-03a | M gets 404 `agent_not_found` for set and clear, and the wake is unchanged | pass |
| WK-03b | X gets 404 `agent_not_found` for set and clear. Naming OA as the acting organization gets 403 `not_allowed`. The wake is unchanged | pass |
| WK-04 | G's own credential has no public way to the person route (see the note below) | pass |
| WK-05 | `https://127.0.0.1`, `https://10.0.0.1`, `https://169.254.169.254`, `https://[::1]`, `https://localhost`, `http://example.com` and a non-URL: each gets 400 `invalid_wake_url` (7 checks) | pass |
| WK-05 | An extra `secret` key gets 400 `invalid_argument`. A 30 s debounce gets 400 `invalid_argument`. A cross-site origin gets 403. None of them changed the wake (4 checks) | pass |
| WK-07 | A 4,247-byte body gets 400 `invalid_argument`, and the wake is unchanged | pass |
| WK-06a | After G2 is disconnected, A's set and clear both get 403 `agent_disconnected` | pass |
| WK-06b | After G2 is disconnected, C's set and clear should both get 403 `agent_disconnected` | **fail**: 404 `agent_not_found` for both |
| WK-08 | The record's reason (`admin` or `controller`) | skipped: `agent.wake_set` and `agent.wake_cleared` have no public read. `apps/api/test/agent-wake.spec.ts` covers them |

**WK-04 note.** The brief expected 403 `not_allowed` for the agent's own credential on `/v1/agents/{self}/wake`. That refusal is real, but it sits behind the gateway, and no public request reaches it. With G's MCP token, `PUT /api/agents/{G}/wake` answered 401 `sign_in_required`. `PUT` and `DELETE /v1/agents/{G}/wake` answered 404. G's MCP tools include only its own `set_wake` and `delete_wake`, because `setAgentWake` and `deleteAgentWake` are `person_only`. The wake was unchanged. The 403 itself is covered only by the API spec.

## Finding: a disconnected agent's controller gets 404

The API spec, `apps/api/test/agent-wake.spec.ts` ("refuses a disconnected agent, both setting and clearing"), expects both the controller and the admin to get 403 `agent_disconnected`. On staging the admin does, but the controller gets 404 `agent_not_found`.

The cause is the gateway's disconnect. `revokeCredentials` in `apps/gateway/src/index.ts` deletes the agent's `identity_link` rows. After that, `agentLinkOf` finds no link for C, so the gateway sends no `agentLink`, the Principal doesn't count C as the owner, and C gets the same 404 as anyone outside. The API spec doesn't see this because it calls the API directly and states the link itself.

This isn't an authority problem. It fails closed, and the person no longer holds the link that made them the controller. It is a gap between the PR's documented behaviour and the deployed behaviour. The fix is a choice:

- accept 404 as correct, because a disconnect ends the link, and change the API spec and the `setAgentWake` summary to say so, or
- have the gateway keep stating a former link for this route.

This check records the gap and doesn't fix it.

## Clean-up

G's wake was cleared (200), both agents were disconnected (200), and all four people were signed out (200), in both runs. The organizations were left in place, as earlier staging checks leave theirs.
