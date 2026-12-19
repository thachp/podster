# Runner: private room content with shell and network

**Status: Accepted, [ruling 131](RULINGS.md#ruling-131)** (architect, 2026-12-19, under the owner's delegation), on all four questions in section 4 as recommended. Design for [M7 review](../security/m7-review.md) F-18. Built in PR 1317. Runner test.39 ships trust statement v2, so pilot owners re-accept once for v2 and again for v3. That is accepted while Runner is a test pre-release. Line numbers are at `5b54ec9e` (main after PR 1313).

## 1. Today

What private room content reaches a run, all of it in the model's context, where `shell` can write it to a file or send it to a listed host:

- **The task's words.** The prompt is built only from the inputs provenance lists: title, instructions, acceptance criteria, deliverable and change request (`apps/runner/src/core/prompt.ts:5-10`, `:24`). In a private room these words are private room content, even with no repository and no references.
- **References, when the room has them.** `rooms[].references: true` plus a pairing that holds both capabilities sets the run fact `references: true` (`src/core/policy.ts:922`). The run then has `list_references` and `read_reference`, answered by Runner's own process with Runner's key (`src/core/references.ts:5-9`): the task, its thread, submissions, outputs, decisions naming it, the Brief, linked files (text, at most 1 MiB each) and Podster links in its text (`REFERENCES_GUIDANCE`, `references.ts:52-53`). This is the owner's 2026-12-06 read-only room access. Rust works out the scope again on every call, for the least-trusted reader ([ruling 86](RULINGS.md#ruling-86)), so a link added mid-run can be read at the next call. Caps: 60 calls and 1 MiB per run, with an Auto run's specialists counted inside it (`references.ts:33-36`). A specialist gets the tools under its run's facts. An Auto lead never does.
- **Attachments** reach a run only as linked files through `read_reference`. Runner puts no task file in the folder (`prompt.ts:6-8`).
- **The repository** is checked out into `/work` when the task is linked. F-5 already covers it.

Only `shell` reaches the network. The other tools (`read`, `search`, `write`, `edit`, `policy.ts:109`) stay in the task's folder. Shell gets the egress proxy, which allows exact listed hosts only.

**What F-5 covers** (`policy.ts:941-947`): an unattended run asks (`shell_network_not_acknowledged`) when the room lists `shell`, at least one host, and a repository Runner hasn't read as public. It keeps asking until `podster trust <room> --network` is acknowledged. The acknowledgement is bound in `shell-network.json` to the room, the trust statement's version and hash, the exact hosts, and `shell` (`src/core/trust.ts:357-376`, `:413-450`).

**What it doesn't cover:** the guard needs a repository (`room.repository !== null`) that isn't read as public. So none of these ask:

- a **private room with no repository**, whose task words and references are private;
- a **private room with a public repository**;
- a **public room with references on**, where references can still return items the public can't read, such as linked files and decisions under the least-trusted reader rule.

Trust statement point 3 (`trust.ts:56-62`) talks about a private repository only.

## 2. Options

- **(a) Extend F-5's trigger.** An unattended run needs the shell-and-network acknowledgement when the room lists `shell` and at least one host, and any of these holds:
  - the room has a repository not read as public (as today);
  - the run's provenance says `room_visibility: "private"`;
  - the run's facts carry `references: true`.

  Same command, word, file and record shape. Only the trigger and the words change.
- **(b) Refuse unattended runs there.** Those rooms could only ask first, with no way to opt in. This is safe, but it blocks the main pattern we already approved (`npm install` and `npm test` in a private room), and it gives a stricter rule than the one F-5 settled on for private code.
- **(c) Accept it as a residual,** stated in the trust statement. This is the cheapest option. But it treats private room text more loosely than private code, even though the same channel and the same injection path (pages, packages, references written by other participants) apply.

**Recommendation: (a).** It's one predicate in `evaluate` (`policy.ts:943`) and reuses tested machinery. The risk is the same as F-5's, so the owner is told once per room and set of hosts. What still runs without asking is an unattended run in a public room with references off, whose repository is public or absent. That run holds nothing a stranger couldn't read.

**Trust statement version.** Point 3 would no longer be accurate, so it must be rewritten. It would say something like "In a room with `shell` and a listed host, where the repository isn't read as public, the room is private, or the run reads references, …". That means version 3 and a new hash. What it costs owners:

- every `trust.json` acceptance lapses, so each unattended room asks until the owner runs `podster trust <room>` again;
- every `shell-network.json` acknowledgement lapses too, because it's bound to the statement's version and hash, so each affected room needs `--network` again.

Runner is on the test pre-release only, so this costs one pass per room for a few pilot machines. The short form (`trustPointer`) and `networkPointer`'s first line are reworded to match.

**Binding and lapse.** These stay as F-5 built them: room, statement version and hash, exact listed hosts, and `shell`. Changing the hosts or removing `shell` lapses the acknowledgement. Every changed fact is caught by the check-in, so there's nothing new to record. The trigger's inputs aren't bound, because the acknowledgement covers the room and its hosts whatever made it needed. If an owner acknowledged while the repository was private and the room later goes private too, the acknowledgement still counts. Visibility is read fresh from provenance on every evaluation. Provenance that doesn't say exactly `private` or `public` is refused (`provenance_invalid`, `policy.ts:861-862`).

## 3. Impact

**Runner only.** Provenance already carries `room_visibility` (`policy.ts:768-809`), and the facts already carry `references`. Nothing changes in the gateway, the API, migrations or `packages/contracts`.

Changes:
- `policy.ts`: the predicate. It keeps the reason code `shell_network_not_acknowledged`.
- `trust.ts`: statement v3, hash, `trustPointer`, `networkPointer` and the `--network` screen. The pointer says which condition applied, in fixed words.
- `node/trust-command.ts`: offers `--network` for any room that lists `shell` and a host, whatever its repository.
- RUNNER.md, the README, and M7 review F-18.

**Tests:**
- `test/policy.test.ts`: a run that asks for each of the three conditions alone, a public room with references off that runs, and a refused provenance with no visibility.
- `test/trust.test.ts`: the hash and version are pinned, and v2 records count as none.
- `test/shell-network.test.ts`: a room with no repository can be acknowledged, and its acknowledgement lapses.
- The gateway's `runner-core.spec.ts`, since this changes Runner.

**Failure cases:**
- **Room flips private mid-run.** `room_visibility` is a fact, so the next check-in (at most 60 s, `lifecycle.ts:137`) sees a facts change and stops an unattended run (`policy_changed`, `lifecycle.ts:1847`, `:1867`). The re-evaluation then asks unless the owner has acknowledged. References read during that window come under Rust's per-call scope for the current state. A private item read after the flip and before the check-in is a residual of one check-in interval. A flip Runner never sees (no task read while private) can't be seen, as the public-sharing acknowledgement already says.
- **Room flips public mid-run.** The facts change too, so the run stops at check-in and is evaluated again. Nothing loosens inside a running run.
- **References linked mid-run.** The trigger is the `references` switch, not what's linked, so nothing changes. The new link is in the acknowledged scope already.
- **`references` toggled, or a re-pairing that adds the capabilities.** The facts change, so the run stops at check-in and is evaluated again under the new trigger.
- **Specialists and Auto.** The trigger is decided once for the run, from the room's tools and the run's facts, before any delegation. An Auto run with references is covered even though its lead has no reference tools, because its specialists do. A specialist without `shell` can't send anything out, but the conservative room-level check stays. It's simpler, and the same facts are rechecked at check-in.
- **Malformed or missing visibility.** Provenance that doesn't parse is already refused (`policy.ts:861-862`), so nothing runs on a visibility Runner can't read.
- **Trust bound.** `room_private` rests on Podster's own visibility claim, so it is no defence against a compromised Podster; that is within the trust model (trust statement point 1), because the content it protects is Podster's own data. A private repository stays covered by Runner's own GitHub read.

## 4. Questions for the architect

1. **Trigger:** all three conditions (non-public repository, private room, references on)? *Recommended: yes.* Leaving out "references on" leaves public rooms' non-public items uncovered. Leaving out "private room" leaves private task words in rooms with no repository uncovered.
2. **One acknowledgement or a second one?** *Recommended: one.* Same command, word, file and record, with only the wording widened. A second word for the same channel would teach owners to type both without reading.
3. **Bump the trust statement to v3, and lapse every acceptance and network acknowledgement?** *Recommended: yes.* Point 3 is otherwise false, and statements are bound by hash for exactly this. Runner is on the test pre-release only.
4. **Accept the check-in interval (at most 60 s) as the residual for a mid-run flip to private?** *Recommended: yes.* Content read in that window comes under Rust's current-state scope. Closing it fully would mean Runner checking visibility before every reference call, which adds a gateway read per call for a window F-5's mid-run changes already accept.
