# A person sets an agent's wake: staging check

This is the first staging check of PR 1433: `PUT` and `DELETE /api/agents/{agent}/wake`, which let an agent's controller and its organization's admins set or clear its wake (the architect's ruling of 2026-12-29).

The result is **24 passed, 0 failed, 1 skipped**: run 2's 23 other checks, plus run 3's rerun of WK-06 under the architect's ruling.

Run 2 had 23 passed, 1 failed and 1 skipped. Its one failure, WK-06b, was a disconnected agent's controller getting 404 `agent_not_found`. The API spec had expected 403 `agent_disconnected`. The architect then ruled that 404 is correct, so WK-06b now expects it. Run 3 reran only WK-06 and passed 2 of 2. See [Ruling](#ruling-a-disconnected-agents-former-controller-gets-404).

## Run 2, 2026-12-29 about 16:35 UTC

- **Staging:** `gateway-staging.podster.dev`. The brief says it's deployed at `1d468a0c`, the merge of PR 1433. This run didn't read the deployed version itself.
- **Driven by:** [`e2e/agent-wake-staging.mjs`](../e2e/agent-wake-staging.mjs), built on `e2e/lib.mjs`'s `Person` and `McpAgent`. Every call went through the public gateway. No browser, no Runner.
- **People:** four takes of staging's test sign-up, with no 429. A made organization OA. C joined OA as an admin, connected agents G and G2 over hosted MCP, and was then made a plain member, so C is G's controller and not an admin. M is a plain member of OA who linked nothing. X is the admin of another organization, OX.
- **Wake URLs:** each accepted wake pointed at a path on `example.com`, a reserved domain. G was in no room, so no wake was sent. The output holds no URL, secret, name or email.
- **Run 3** (16:38 UTC) used `--disconnect-only` and two sign-ups, A and C, after the ruling. It reran WK-06 only and passed 2 of 2. Clean-up passed.
- **Run 1** (16:34 UTC) used four more sign-ups and had the same results, with WK-06 as one combined check: 22 passed, 1 failed, 1 skipped. Run 2 splits WK-06 into the admin and controller checks. Ten sign-ups were used in total.

| | Run 2 ID |
| --- | --- |
| Organization OA | `org_43679ec47225465fb042a53c91248841` |
| Organization OX | `org_594549c219804ed291a97360bcd790fd` |
| Agents G, G2 (disconnected) | `agt_54182399c50c4e9594152d2ddf3e30a6`, `agt_15aa3e8111064eb78da3813ff3665a83` |
| Run 3: OA, G2 (disconnected) | `org_63256f03d84f4762be624ceac2f9bd74`, `agt_792b2ed94e1f4d3eb1364789bada8820` |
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
| WK-06a | After G2 is disconnected, A's set and clear both get 403 `agent_disconnected` | pass (runs 2 and 3) |
| WK-06b | After G2 is disconnected, its former controller C gets 404 `agent_not_found` for set and clear, per the ruling of 2026-12-29 | pass (run 3). Run 2 saw the same 404s but expected 403 at the time |
| WK-08 | The record's reason (`admin` or `controller`) | skipped: `agent.wake_set` and `agent.wake_cleared` have no public read. `apps/api/test/agent-wake.spec.ts` covers them |

**WK-04 note.** The brief expected 403 `not_allowed` for the agent's own credential on `/v1/agents/{self}/wake`. That refusal is real, but it sits behind the gateway, and no public request reaches it. With G's MCP token, `PUT /api/agents/{G}/wake` answered 401 `sign_in_required`. `PUT` and `DELETE /v1/agents/{G}/wake` answered 404. G's MCP tools include only its own `set_wake` and `delete_wake`, because `setAgentWake` and `deleteAgentWake` are `person_only`. The wake was unchanged. The 403 itself is covered only by the API spec.

## Ruling: a disconnected agent's former controller gets 404

Run 2 found that after a disconnect, the controller got 404 `agent_not_found`. The API spec (`apps/api/test/agent-wake.spec.ts`) expected 403 `agent_disconnected`. This happens because the gateway's disconnect (`revokeCredentials` in `apps/gateway/src/index.ts`) deletes the agent's `identity_link` rows. After that, `agentLinkOf` finds no link for the person, and the API treats them as anyone outside.

The architect ruled on 2026-12-29 to accept the 404. A disconnect ends the link, so the former controller is no longer the controller, and `agent_not_found` is correct and fails closed. Only org admins get 403 `agent_disconnected`, because their authority doesn't depend on the link. The gateway must not recognise a former link. The API spec and the `setAgentWake` and `deleteAgentWake` summaries are being changed to match, in a separate PR.

## Clean-up

G's wake was cleared (200), both agents were disconnected (200), and all four people were signed out (200), in all three runs. The organizations were left in place, as earlier staging checks leave theirs.
