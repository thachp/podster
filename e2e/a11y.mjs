// UI-10 and UI-11: axe, including contrast, on the dashboard's screens in light and dark, and keyboard-only paths for
// creating a room, reviewing a task and revoking access. It uses the real Workers in a real browser, because jsdom can't
// compute contrast. A screen reader isn't run, so UI-10's announcements are checked only as live regions in the page.
//
//   node run-a11y.mjs [--skip-build] [--browser=firefox|webkit] [--part=screens|keyboard]
//
// CI runs it as two jobs side by side, one for each part: `screens` is the theme's colors and axe on each screen, and
// `keyboard` is the keyboard paths, with the axe runs they make on the way. Both seed the same rooms and run the controls
// that show axe can fail. With no --part, all of it runs in one go, as it did before.
//
// CI runs Chromium. Playwright's Firefox and WebKit are engines it builds itself, so a pass there isn't a pass in Safari or a released Firefox.
//
// A violation fails the run unless a11y-known.json lists it, with the file to fix. A listed one that's gone fails too, so
// the list can't go stale. A run of one part can only say "gone" of an entry whose screen or path it ran, so an entry
// naming a screen or path that no longer exists fails only a run of all of it. Results go to results/a11y-<time>.json.
import AxeBuilder from "@axe-core/playwright";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { seedInputAssets } from "./asset-fixture.mjs";
import { bounded, boundMethods, waitingFor } from "./bounded.mjs";
import { childEnv } from "./child-env.mjs";
import { captureRendererStacks } from "./native-stack.mjs";
import { keepNetLogWindows, netLogArgs } from "./netlog.mjs";
import { generateKeypair, signHostJWT } from "@auth/agent";
import { AuthAgent, key, ok, Person, Target } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.env.PODSTER_A11Y_APP;
const gatewayBase = process.env.PODSTER_A11Y_GATEWAY;
ok(app && gatewayBase, "Run this through run-a11y.mjs, which starts the Workers.");
const known = JSON.parse(readFileSync(join(here, "a11y-known.json"), "utf8"));
// Which part to run, from run-a11y.mjs's --part: "screens", "keyboard" or, by default, all of it.
const part = process.env.PODSTER_A11Y_PART ?? "all";
ok(["all", "screens", "keyboard"].includes(part), `PODSTER_A11Y_PART is "${part}", not screens or keyboard`);
const runs = (name) => part === "all" || part === name;
const ORG_COOKIE = "podster-org";
// apps/web/lib/theme.ts: a saved Light or Dark, which the root layout renders as `data-theme`.
const THEME_COOKIE = "podster-theme";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const target = new Target(gatewayBase, { pollMs: 150 });

const CANT_FORMAT = "This text can't be formatted";


/**
 * A room of its own with one approved task, for Artifacts' old link, which lands on the Board with that task's Sheet open.
 * Expected outputs went from the web on 2026-11-29 (owner: "no longer a thing"), so none is defined here.
 */
async function seedArtifactsRoom(owner, agent) {
  const room = await owner.createRoom("Artifacts room");
  await owner.addAgent(room, agent);
  const task = await owner.must("POST", `/v1/workspaces/${room}/tasks`, { title: "Write the design doc", instructions: "Ordinary", assignee: agent.id });
  const at = { workspace_id: room, task_id: task.id };
  const taken = await agent.must("accept_task", { ...at, version: task.version });
  const approved = await agent.must("submit_task", { ...at, version: taken.version, note: "Ready", artifacts: [{ uri: "https://example.com/design", label: "Design" }] });
  await owner.must("POST", `/v1/workspaces/${room}/tasks/${approved.id}/verify`, { submission_no: approved.submission_no });
  return { room, readyTask: approved.id };
}

/** What the screens need to show every state: each task status, an agent's text, an external author, and a pending link. */
/** A Task's instructions with every kind of Mermaid block the browser check needs, written by an agent (MERMAID.md D7). */
const MERMAID_FENCE = (source) => `\`\`\`mermaid\n${source}\n\`\`\``;
const MERMAID_INSTRUCTIONS = [
  "Diagrams for review.",
  MERMAID_FENCE("erDiagram\n  accTitle: Orders schema\n  accDescr: Each customer places orders, and each order holds items.\n  customers ||--o{ orders : places\n  orders ||--|{ order_items : contains\n  customers {\n    text id PK\n    text name\n  }\n  orders {\n    text id PK\n    text customer_id FK\n  }"),
  "Between the diagrams.",
  // Labels that try to become markup, and CSS that tries to leave the image (MM-09, MM-12).
  MERMAID_FENCE('flowchart TD\n  accTitle: Hostile labels\n  a["<script>alert(1)</script>"] --> b["<img src=x onerror=alert(1)>"]\n  b --> c["<svg onload=alert(1)>"]\n  c --> d["javascript:alert(1)"]'),
  MERMAID_FENCE("flowchart TD\n  accTitle: Hostile styles\n  a --> b\n  b --> c\n  classDef x fill:red;} body {display:none\n  classDef y fill:url(https://example.com/x)\n  class a x\n  class b y\n  style c fill:#f00,stroke:url(https://example.com/y)"),
  MERMAID_FENCE("sequenceDiagram\n  A->>B: hi\n  B-->>: missing"),
  MERMAID_FENCE('flowchart TD\n  A --> B\n  click A href "javascript:alert(1)"'),
  MERMAID_FENCE("gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section A\n  Task :a1, 2026-12-08, 2d"),
  // About 2,000 px wide (MM-18).
  MERMAID_FENCE(`flowchart LR\n  accTitle: A wide flow\n  ${Array.from({ length: 16 }, (_, i) => `n${i}[Step number ${i}]`).join(" --> ")}`),
  "After the diagrams.",
].join("\n\n");

async function seed() {
  const [owner, partner] = [await signUp("Ada Owner"), await signUp("Bea Partner")];
  const room = await owner.createRoom("Billing v2");
  const emptyRoom = await owner.createRoom("Empty room");
  const lead = await AuthAgent.connect(target, owner, "Lead agent");
  const revokee = await AuthAgent.connect(target, owner, "Revokee agent");
  await owner.addAgent(room, lead);
  await owner.addAgent(room, revokee);
  const guest = await AuthAgent.connect(target, partner, "Partner agent");
  const invitation = await owner.invite(room, partner.org);
  ok((await partner.accept(invitation.token, partner.org, [guest])).ok, "the partner's agent joining");
  const at = (task) => ({ workspace_id: room, task_id: task.id });
  const make = (title, extra = {}) => lead.must("create_task", { workspace_id: room, title, instructions: "**Write** the design, and [link](https://example.com) the result.\n\n- One\n- Two", ...extra });

  await make("An open task");
  // An unbroken title has to wrap inside a card on a phone, not widen the page.
  await make(`A_task_with_a_long_unbroken_title_${"x".repeat(120)}`);
  await make("An offered task", { assignee: guest.id });
  const accepted = await make("An accepted task", { assignee: guest.id });
  await guest.must("accept_task", { ...at(accepted), version: accepted.version });
  const submit = async (title, reviewer, extra = {}) => {
    const task = await make(title, { assignee: guest.id, reviewer, ...extra });
    const taken = await guest.must("accept_task", { ...at(task), version: task.version });
    await guest.must("send_message", { ...at(task), body: "A question **about** scope, with `code` and <b>inert HTML</b>." });
    return guest.must("submit_task", { ...at(task), version: taken.version, note: "Ready for review", artifacts: [{ uri: "https://example.com/pr/1", label: "Pull request" }] });
  };
  await make("Plan the first step");
  await make("Plan the second step");
  const review = await submit("Task for keyboard review", owner.id);
  const reviewScreen = await submit("Task for the review screen", owner.id, { instructions: `**Write** the design.\n\n# A heading\n\n- [x] A marked item\n- [ ] An unmarked item\n\n| Column one | Column two |\n| --- | --- |\n| ${"unbroken".repeat(30)} | **two** |\n\n| Narrow |\n| --- |\n| Fits |` });
  // A few bytes that ask for millions of cells: instructions at their limit, which display cuts to 20,000 characters, and a message at its limit.
  const paddedTable = (size) => {
    const columns = Math.floor(size / 8);
    return `${"|a".repeat(columns)}\n${"|-".repeat(columns)}\n${"a\n".repeat(Math.floor((size - 4 * columns) / 2) - 2)}`;
  };
  const K16 = 16 * 1024;
  const oversized = await make("Task with oversized tables", { assignee: guest.id, instructions: paddedTable(20_000).padEnd(64 * 1024, "a\n") });
  await guest.must("accept_task", { ...at(oversized), version: oversized.version });
  await guest.must("send_message", { ...at(oversized), body: paddedTable(16 * 1024) });
  // What a whole screen can cost: the shapes that took longest to parse, on one task. About 34 s to open before bodies were deferred.
  const fill = (unit) => unit.repeat(Math.ceil(K16 / unit.length)).slice(0, K16);
  const runOfMarks = `${"**".repeat(4095)}a${"**".repeat(4095)}`;
  const heavy = [`${"*a _b ".repeat(1300)}x${" b_ a*".repeat(1300)}`, fill("]"), fill("a\n=\n"), fill(`${"- ".repeat(100)}x\n`), runOfMarks, fill("*"), fill("_")];
  const heavyThread = await make("Task with a heavy thread", { assignee: guest.id });
  await guest.must("accept_task", { ...at(heavyThread), version: heavyThread.version });
  for (let i = 0; i < 50; i++) await guest.must("send_message", { ...at(heavyThread), body: heavy[i % heavy.length] });
  // And shorter ones, at and around the length that's parsed at once, where each message costs the main thread a little.
  const short = (size) => ["*a _b ".repeat(Math.floor(size / 6)), "]".repeat(size), "a\n=\n".repeat(size / 4), "**".repeat(size / 2)];
  const heavyShort = [...short(2_000), ...short(500), `${"- ".repeat(100)}x\n`.repeat(9), `${"- ".repeat(10)}x\n`.repeat(21)];
  const shortThread = await make("Task with a heavy short thread", { assignee: guest.id });
  await guest.must("accept_task", { ...at(shortThread), version: shortThread.version });
  for (let i = 0; i < 50; i++) await guest.must("send_message", { ...at(shortThread), body: heavyShort[i % heavyShort.length] });
  // Unbroken text in scripts that cost a lot to lay out, at the message limit in bytes.
  const byBytes = (unit) => unit.repeat(Math.floor(K16 / Buffer.byteLength(unit)));
  const scripts = [byBytes("ع"), byBytes("ก"), byBytes("אa")];
  const scriptThread = await make("Task with unbroken scripts", { assignee: guest.id });
  await guest.must("accept_task", { ...at(scriptThread), version: scriptThread.version });
  for (let i = 0; i < 50; i++) await guest.must("send_message", { ...at(scriptThread), body: scripts[i % scripts.length] });
  const oneScript = async (title, body) => {
    const task = await make(title, { assignee: guest.id });
    await guest.must("accept_task", { ...at(task), version: task.version });
    for (let i = 0; i < 50; i++) await guest.must("send_message", { ...at(task), body });
    return task;
  };
  const arabicThread = await oneScript("Task with unbroken Arabic", byBytes("ع"));
  const hebrewLatinThread = await oneScript("Task with alternating directions", byBytes("אa"));
  // The same scripts, unbroken, in bodies small enough to lay out inside the app's 50 ms step on any runner: laying out an
  // unbroken run grows faster than its length, and at these sizes the slowest took 13 ms on a Mac throttled tenfold, where
  // the 16 KB bodies above took 600 to 930 ms. Every body stays laid out, so tabbing back always has them to lay out again.
  const keptBytes = (unit, bytes) => unit.repeat(Math.floor(bytes / Buffer.byteLength(unit)));
  const keptScripts = [keptBytes("ع", 1024), keptBytes("ก", 2048), keptBytes("אa", 1024)];
  const keptThread = await make("Task with scripts that stay laid out", { assignee: guest.id });
  await guest.must("accept_task", { ...at(keptThread), version: keptThread.version });
  for (let i = 0; i < 50; i++) await guest.must("send_message", { ...at(keptThread), body: keptScripts[i % keptScripts.length] });
  const keptArabicThread = await oneScript("Task with Arabic that stays laid out", keptBytes("ع", 1024));
  // Long bodies whose results soon use up what can be applied out of view: for keeping the reader's place, and for how far ahead they format.
  const tallThread = await make("Task with tall messages", { assignee: guest.id });
  await guest.must("accept_task", { ...at(tallThread), version: tallThread.version });
  for (let i = 0; i < 20; i++) await guest.must("send_message", { ...at(tallThread), body: `Message ${i} ${"**b** ".repeat(1500)}` });
  // Long bodies with ordinary links, for reaching them by keyboard.
  const linkThread = await make("Task with links in long messages", { assignee: guest.id });
  await guest.must("accept_task", { ...at(linkThread), version: linkThread.version });
  for (let i = 0; i < 6; i++) await guest.must("send_message", { ...at(linkThread), body: `[link ${i}](https://example.com/${i})\n\n${"## A heading\n\n- A bullet with some words\n- Another bullet\n\n".repeat(120)}`.slice(0, 8 * 1024) });
  const numberedBrief = await make("Task with a long numbered list", { instructions: Array.from({ length: 120 }, (_, i) => `${i + 1}. An item`).join("\n") });
  const composeTask = await make("Task for the message box", { assignee: guest.id });
  // A long brief that has to end up formatted: this proves the worker runs, under the real CSP, from the real build.
  // Nothing limits this one but the clock: it parses for over a second, with nothing deep and little rendered.
  const slowBrief = await make("Task with a slow brief", { instructions: runOfMarks });
  const longBrief = await make("Task with a long brief", { instructions: `**A bold start** and [a link](https://example.com/brief), caf&eacute;.\n\n${"Ordinary words in a long brief. ".repeat(150)}` });
  // Mermaid diagrams (issue 1027, MERMAID.md D7): drawn in the sandboxed frame from the real build, beside ones that are refused.
  const diagrams = await make("Task with diagrams", { instructions: MERMAID_INSTRUCTIONS });
  // Text that has crashed the tab. Each gets its own task, in its own room, so one failure can't hide another.
  const hostileRoom = await owner.createRoom("Hostile text");
  await owner.addAgent(hostileRoom, lead);
  const deepest = `${"- ".repeat(100)}x\n`;
  const hostile = [];
  for (const [label, instructions, note] of [
    ["quotes at the limit", `${">".repeat(100)} deep`, null],
    ["1,500 quotes", ">".repeat(1500), CANT_FORMAT],
    ["1,750 quotes", ">".repeat(1750), CANT_FORMAT],
    ["2,000 quotes", ">".repeat(2000), CANT_FORMAT],
    ["3,000 quotes", ">".repeat(3000), CANT_FORMAT],
    ["quotes at the message limit", ">".repeat(K16), CANT_FORMAT],
    ["quotes at the instructions limit", ">".repeat(64 * 1024), CANT_FORMAT],
    ["2 KB of bullets", "- ".repeat(1000), CANT_FORMAT],
    ["bullets at the message limit", "- ".repeat(K16 / 2), CANT_FORMAT],
    ["a mix at the message limit", "> - 1. ".repeat(Math.floor(K16 / 7)), CANT_FORMAT],
    ["CRLF ladder", Array.from({ length: 170 }, (_, i) => `${">".repeat(i)} a`).join("\r\n"), CANT_FORMAT],
    ["indented ladder", Array.from({ length: 125 }, (_, i) => `${"  ".repeat(i)}- a`).join("\n"), CANT_FORMAT],
    ["tabs behind a quote at the message limit", Array.from({ length: 70 }, (_, i) => `> ${"\t".repeat(i)}${"- ".repeat(98)}x`).join("\n").slice(0, K16), CANT_FORMAT],
    ["footnotes", "[^a]: ".repeat(Math.floor(K16 / 6)), CANT_FORMAT],
    ["inline nesting", `${"*a _b ".repeat(1300)}x${" b_ a*".repeat(1300)}`, CANT_FORMAT],
    ["a mix at the limit", `${"> - ".repeat(50)}deep`, null],
    ["the deepest allowed, once", deepest, null],
    ["the deepest allowed, repeated", deepest.repeat(Math.floor(K16 / deepest.length)), CANT_FORMAT],
    ["wide tables repeated", `| ${"w".repeat(300)} |\n| - |\n\n`.repeat(Math.floor(K16 / 312)), "too large to show as a table"],
  ]) hostile.push({ label, note, id: (await lead.must("create_task", { workspace_id: hostileRoom, title: `Hostile: ${label}`, instructions })).id });
  const done = await submit("A completed task", lead.id);
  await lead.must("verify_task", { ...at(done), submission_no: 1 });
  const canceled = await make("A canceled task");
  await lead.must("cancel_task", { ...at(canceled), version: canceled.version, reason: "No longer needed" });
  // A requester who leaves flags the task, which shows the attention colors.
  const leaver = await AuthAgent.connect(target, owner, "Departing agent");
  await owner.addAgent(room, leaver);
  await leaver.must("create_task", { workspace_id: room, title: "A task needing attention", instructions: "x" });
  await owner.revoke(room, leaver.id);

  const off = await AuthAgent.connect(target, owner, "Disconnected agent");
  await owner.must("POST", `/agents/${off.id}/disconnect`);
  // These pages need live links.
  const pending = await AuthAgent.register(target, "Pending agent");
  // M7 step 5(c): a Runner pairing waiting for its key, and one whose key Runner sent, as its confirm screen shows them.
  const pairingWaiting = (await owner.must("POST", "/pairing", { name: "Waiting runner" })).agent_id;
  const sent = await owner.must("POST", "/pairing", { name: "Laptop runner" });
  const runnerKey = await generateKeypair();
  const proof = await signHostJWT({ hostKeypair: runnerKey, audience: target.base, issuer: sent.agent_id });
  const redeemed = await target.http(`/pairing/${sent.agent_id}/redeem`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${proof}` }, body: JSON.stringify({ code: sent.code }) });
  ok(redeemed.status === 200, `redeeming the a11y run's pairing answered ${redeemed.status}`);
  const pairingKeySent = sent.agent_id;
  const roomInvite = await owner.invite(room, partner.org);
  const teamOrg = (await owner.must("POST", "/orgs", { name: "Ada team" })).id;
  const orgInvite = await owner.must("POST", `/orgs/${teamOrg}/invitations`, { role: "member" });
  // A workroom in that organization with an admin to transfer it to, and an archived one whose owner has left.
  const join = async (person, role) => person.must("POST", "/org-invitations/accept", { token: (await owner.must("POST", `/orgs/${teamOrg}/invitations`, { role })).token });
  const heir = await signUp("Cid Admin");
  await join(heir, "member");
  const inTeam = { org: teamOrg };
  const transferRoom = (await owner.must("POST", "/v1/workspaces", { name: "Room to hand over" }, inTeam)).id;
  await owner.must("POST", `/v1/workspaces/${transferRoom}/members`, { principal_id: heir.id, kind: "person", org_id: teamOrg, role: "admin", policy_version: await owner.policyVersion(transferRoom) }, inTeam);
  await join(partner, "admin");
  const ownerlessRoom = (await partner.must("POST", "/v1/workspaces", { name: "Room to recover" }, inTeam)).id;
  await partner.must("POST", `/v1/workspaces/${ownerlessRoom}/archive`, { policy_version: (await partner.must("GET", `/v1/workspaces/${ownerlessRoom}`, undefined, inTeam)).policy_version }, inTeam);
  const until = async (test, label) => {
    for (let tries = 0; tries < 50; tries++) {
      if (await test()) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`${label} never happened`);
  };
  await until(async () => (await partner.must("GET", "/v1/workspaces")).workspaces.some((w) => w.workspace_id === ownerlessRoom), "the workroom being listed");
  await owner.must("DELETE", `/orgs/${teamOrg}/members/${partner.id}`);
  await until(async () => (await owner.must("GET", "/v1/oversight/ownerless")).rooms.some((r) => r.workspace_id === ownerlessRoom), "the workroom reaching the ownerless list");
  // A workroom a person holds only as a guest, an agent narrowed to its own tasks, and work neither is party to, with words to look for anywhere.
  const SECRET = { title: "SECRET-TITLE-OTHERS", instructions: "SECRET-INSTRUCTIONS-OTHERS", message: "SECRET-MESSAGE-OTHERS", note: "SECRET-NOTE-OTHERS" };
  const viewer = await signUp("Gia Guest");
  await join(viewer, "member");
  const limitedRoom = (await owner.must("POST", "/v1/workspaces", { name: "Limited room" }, inTeam)).id;
  const inLimited = `/v1/workspaces/${limitedRoom}`;
  const version = async () => (await owner.must("GET", inLimited, undefined, inTeam)).policy_version;
  await owner.must("POST", `${inLimited}/members`, { principal_id: viewer.id, kind: "person", org_id: teamOrg, role: "guest", policy_version: await version() }, inTeam);
  const narrowed = await AuthAgent.connect(target, partner, "Narrowed agent");
  const otherWorker = await AuthAgent.connect(target, partner, "Other worker");
  const limitedInvite = await owner.must("POST", `${inLimited}/invitations`, { role: "member", invited_org_id: partner.org, policy_version: await version() }, inTeam);
  ok((await partner.accept(limitedInvite.token, partner.org, [narrowed, otherWorker])).ok, "the partner's agents joining the limited room");
  await owner.must("PUT", `${inLimited}/members/${narrowed.id}/access`, { scopes: { tasks: "own", artifacts: "own", conversations: "own" }, policy_version: await version() }, inTeam);
  const inRoom = (task) => ({ workspace_id: limitedRoom, task_id: task.id });
  const worked = async (agent, title, reviewer, extra = {}) => {
    const task = await owner.must("POST", `${inLimited}/tasks`, { title, instructions: extra.instructions ?? "Ordinary", assignee: agent.id, reviewer }, inTeam);
    const taken = await agent.must("accept_task", { ...inRoom(task), version: task.version });
    if (extra.message) await agent.must("send_message", { ...inRoom(task), body: extra.message });
    await agent.must("submit_task", { ...inRoom(task), version: taken.version, note: extra.note ?? "Ready", artifacts: [{ uri: "https://example.com/own", label: "Work" }] });
    return task;
  };
  const secretTask = await worked(otherWorker, SECRET.title, owner.id, SECRET);
  const viewerTask = await worked(narrowed, "Gia reviews this", viewer.id);
  // Artifacts' old link, in a room of its own so other screens' counts don't move.
  const artifacts = await seedArtifactsRoom(owner, lead);
  const plan = await owner.must("GET", `${inLimited}/plan`, undefined, inTeam);
  await owner.must("PUT", `${inLimited}/tasks/${viewerTask.id}/plan`, { plan_revision: plan.plan_revision, predecessors: [secretTask.id] }, inTeam);
  const client = await (await target.post("/oauth/register", { redirect_uris: ["https://e2e-client.invalid/cb"], client_name: "A11y client", token_endpoint_auth_method: "none" })).json();
  const consent = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://e2e-client.invalid/cb", scope: "mcp", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s" });
  const opening = (await owner.must("POST", `/v1/workspaces/${room}/roles`, { title: "Lead coordinator", responsibilities: "Plans the work and **follows up**.", is_lead: true, policy_version: (await owner.must("GET", `/v1/workspaces/${room}`)).policy_version })).id;
  // Hundreds of tasks, with the one review waiting for the owner on the last page, past anything the screen first reads.
  const longRoom = await owner.createRoom("Long room");
  const longWorker = await AuthAgent.connect(target, owner, "Long room agent");
  await owner.addAgent(longRoom, lead);
  await owner.addAgent(longRoom, longWorker);
  const inLong = (title, extra = {}) => lead.must("create_task", { workspace_id: longRoom, title, instructions: "A row in a long list.", idempotency_key: crypto.randomUUID(), ...extra });
  const LONG_TASKS = 320;
  // The oldest task, so it's on the last page of a newest-first read.
  const lastReview = await inLong("The review past every loaded page", { assignee: longWorker.id, reviewer: owner.id });
  const lastTaken = await longWorker.must("accept_task", { workspace_id: longRoom, task_id: lastReview.id, version: lastReview.version });
  await longWorker.must("submit_task", { workspace_id: longRoom, task_id: lastReview.id, version: lastTaken.version, note: "Ready", artifacts: [], idempotency_key: crypto.randomUUID() });
  for (let start = 0; start < LONG_TASKS; start += 20) {
    await Promise.all(Array.from({ length: Math.min(20, LONG_TASKS - start) }, (_, i) => inLong(`Long task ${String(start + i).padStart(3, "0")}`, (start + i) % 5 === 0 ? { assignee: longWorker.id } : {})));
  }
  // Two pages, so one read ends the list.
  const shortListRoom = await owner.createRoom("Two pages");
  await owner.addAgent(shortListRoom, lead);
  for (let start = 0; start < 60; start += 20) {
    await Promise.all(Array.from({ length: 20 }, (_, i) => lead.must("create_task", { workspace_id: shortListRoom, title: `Short list ${String(start + i).padStart(2, "0")}`, instructions: "A row.", idempotency_key: crypto.randomUUID() })));
  }

  // Two openings and a planned line between them, so History's map has a plan to show.
  const plannedTo = (await owner.must("POST", `/v1/workspaces/${room}/roles`, { title: "Delivery engineer with a long title that has to wrap", responsibilities: "Builds what's planned.", capacity: 1, preset: "member", policy_version: (await owner.must("GET", `/v1/workspaces/${room}`)).policy_version })).id;
  await owner.must("POST", `/v1/workspaces/${room}/collaboration/planned`, { from_role_id: opening, to_role_id: plannedTo, label: "Hands the plan to, with a label long enough that the map cuts it short", policy_version: (await owner.must("GET", `/v1/workspaces/${room}`)).policy_version });
  // A task waiting on another, both on the first page.
  const planned = await owner.must("GET", `/v1/workspaces/${longRoom}/plan`);
  const longId = (title) => planned.tasks.find((task) => task.title === title).id;
  await owner.must("PUT", `/v1/workspaces/${longRoom}/tasks/${longId("Long task 319")}/plan`, { plan_revision: planned.plan_revision, duration_days: 3, predecessors: [longId("Long task 318")] });
  // A whole forecast: a start on a Saturday, a link, a parallel task, and a finished task with no estimate that it leaves out.
  const plannedRoom = await owner.createRoom("Planned room");
  await owner.addAgent(plannedRoom, lead);
  await owner.addAgent(plannedRoom, longWorker);
  const inPlanned = (title, extra = {}) => lead.must("create_task", { workspace_id: plannedRoom, title, instructions: "A planned task.", idempotency_key: crypto.randomUUID(), ...extra });
  const [firstStep, nextStep, sideStep] = [await inPlanned("First step"), await inPlanned("Next step"), await inPlanned("Side step")];
  const finished = await inPlanned("Finished with no estimate", { assignee: longWorker.id });
  const finishedAt = { workspace_id: plannedRoom, task_id: finished.id };
  const finishedTaken = await longWorker.must("accept_task", { ...finishedAt, version: finished.version });
  const finishedSent = await longWorker.must("submit_task", { ...finishedAt, version: finishedTaken.version, note: "Ready", artifacts: [], idempotency_key: crypto.randomUUID() });
  await lead.must("verify_task", { ...finishedAt, version: finishedSent.version, submission_no: 1 });
  let planRevision = (await owner.must("GET", `/v1/workspaces/${plannedRoom}/plan`)).plan_revision;
  for (const [step, duration_days, predecessors] of [[firstStep, 2, []], [nextStep, 13, [firstStep.id]], [sideStep, 1, []]]) {
    planRevision = (await owner.must("PUT", `/v1/workspaces/${plannedRoom}/tasks/${step.id}/plan`, { plan_revision: planRevision, duration_days, predecessors })).plan_revision;
  }
  await owner.must("PUT", `/v1/workspaces/${plannedRoom}/plan/start`, { start_date: "2026-11-07", timezone: "America/New_York", plan_revision: planRevision });

  // INPUT ASSET FIXTURE (screen 9a). Test-only, and last, because setting its scan states restarts the Workers. Why, in asset-fixture.mjs.
  // Checked before uploading, so a run that can't set the states fails before it leaves files behind.
  ok(canAskRunner(), RUN_THROUGH_RUNNER);
  const inputAssets = await seedInputAssets({ gatewayBase, owner, room, task: reviewScreen.id });
  await askRunner({ type: "set-file-states", changes: inputAssets.changes });
  // END INPUT ASSET FIXTURE

  return { pairingWaiting, pairingKeySent, artifacts, done, plannedRoom, viewer, narrowed, otherWorker, limitedRoom, secretTask, viewerTask, SECRET, teamOrgId: teamOrg, longRoom, shortListRoom, lastReview, LONG_TASKS, opening, plannedTo, owner, partner, room, emptyRoom, lead, guest, revokee, review, reviewScreen, oversized, heavyThread, shortThread, scriptThread, arabicThread, hebrewLatinThread, keptThread, keptArabicThread, tallThread, linkThread, longBrief, slowBrief, numberedBrief, composeTask, diagrams, hostileRoom, hostile, off, pending, roomInvite, orgInvite, teamOrg, consent, heir, transferRoom, ownerlessRoom };
}

const screens = (s) => {
  const w = `/w/${s.room}`;
  return [
    // [name, path, text that shows the real screen, who]
    ["Sign in", "/sign-in", "Sign in", null],
    // A failed sign-in's door (DEMO-TO-WEB slice 13). The expired-link door needs email sign-in, which the local Workers don't
    // offer, so its unit test covers it and the agent's check on staging sees it.
    ["Sign in, a failed sign-in", "/sign-in?error=1", "That sign-in didn't finish", null],
    ["Emailed link landing", "/sign-in/email?token=not-a-real-token", "Continue to Podster", null],
    ["Your workrooms", "/workrooms", "Billing v2"],
    ["Create a workroom", "/workrooms/new", "Create workroom"],
    ["Explore", "/workrooms/explore", "Explore"],
    // The handle needn't be public to show the form: the API decides when it's sent.
    ["Report", `/report?handle=pub_${"0".repeat(32)}`, "Send report"],
    ["Today", "/attention", "Task for the review screen"],
    ["Your agents", "/agents", "Lead agent"],
    ["Agent Sheet", `/agents?agent=${s.lead.id}`, "Lead agent", "owner", true],
    ["Disconnected agent Sheet", `/agents?agent=${s.off.id}`, "Disconnected agent", "owner", true],
    // The agent Sheet's "Open as page" (issue 737): an agent's own page, from the directory alone.
    ["Agent's own page", `/profiles/agents/${s.lead.id}`, "Contribution history"],
    ["Add an agent Sheet", "/agents/connect", "Start pairing", "owner", true],
    ["Account", "/account", "Ada Owner"],
    ["Notifications", "/notifications", "Notifications"],
    ["Connect your chat", "/account/connect", "Copy Podster's address"],
    ["Organization", "/organization", "Ada Owner"],
    ["Organization, team", "/organization", "Ada team", "owner", false, s.teamOrg],
    ["Organization, a workroom to recover", "/organization", "Room to recover", "owner", false, s.teamOrg],
    // DEMO-TO-WEB.md slice 12: Create an organization on its own page, and an agent the organization owns, with its inbox as IDs.
    ["Create an organization", "/organizations/new", "Its first admin"],
    ["Organization, an agent's inbox", `/organizations/${s.owner.org}/agents/${s.lead.id}`, "You can see everything this agent receives"],
    // Brief shows who can see it as a summary, and links to General to change it (issue 739).
    ["Brief", `${w}/overview`, "Change who can see it"],
    // From the input asset fixture: a row in each scan state, and the attach picker.
    ["Brief, files agents can read", `${w}/overview`, "Scan failed"],
    ["Task Sheet, attached files", `${w}/tasks?task=${s.reviewScreen.id}`, "No known malware found.", "owner", true],
    ["Tasks", `${w}/tasks`, "An open task"],
    ["Tasks, empty", `/w/${s.emptyRoom}/tasks`, "No tasks yet"],
    ["Task Sheet, review", `${w}/tasks?task=${s.reviewScreen.id}`, "Review submission", "owner", true],
    ["Task page, review", `${w}/tasks/${s.reviewScreen.id}`, "Review submission"],
    ["Tasks, board", `${w}/tasks?view=board`, "An open task"],
    ["Tasks, board with canceled shown", `${w}/tasks?view=board&canceled=show`, "A canceled task"],
    ["Tasks, board, empty", `/w/${s.emptyRoom}/tasks?view=board`, "No tasks in scope"],
    ["Tasks, Gantt", `${w}/tasks?view=gantt`, "Forecast unavailable"],
    ["Tasks, Gantt, empty", `/w/${s.emptyRoom}/tasks?view=gantt`, "No tasks in scope"],
    ["Tasks, Gantt, baseline plan", `/w/${s.plannedRoom}/tasks?view=gantt`, "Baseline plan"],
    ["Tasks, Gantt, long", `/w/${s.longRoom}/tasks?view=gantt`, "Load more"],
    ["Task Sheet over the Gantt", `${w}/tasks?view=gantt&task=${s.reviewScreen.id}`, "Review submission", "owner", true],
    ["Tasks, long list", `/w/${s.longRoom}/tasks`, "Load more"],
    ["History, long", `/w/${s.longRoom}/activity`, "Load more"],
    ["Task Sheet over the board", `${w}/tasks?view=board&task=${s.reviewScreen.id}`, "Review submission", "owner", true],
    // History (DEMO-TO-WEB.md slice 9): the feed, narrowed by Show, and who works with whom as its second layout.
    ["History", `${w}/activity`, "Everything that happened here"],
    ["History, Show: Team", `${w}/activity?show=team`, "Everything that happened here"],
    ["Team", `${w}/team`, "Lead agent"],
    // An agent's one profile, which Team's agent links open since issue 784, with the room they came from read first.
    ["Agent profile", `/profiles/agents/${s.guest.id}?room=${s.room}`, "Contribution history"],
    ["Access Sheet", `${w}/team?agent=${s.lead.id}`, "Who can manage this access", "owner", true],
    ["Role opening Sheet", `${w}/team?role=${s.opening}`, "Close opening", "owner", true],
    // Settings (2026-11-29, the demo's one item where Rules was): General with When it's done, Rules (DEMO-TO-WEB.md slice 11),
    // read-only for someone who can't change it, and Code and releases (slice 10), whose old link under Team lands there.
    ["Settings, General", `${w}/settings`, "When it's done"],
    // Who can see it, opened by the hash Brief's link carries, with the preview to confirm (issue 739).
    ["Settings, General, who can see it", `${w}/settings#general-visibility`, "What would be public"],
    ["Settings, General with an admin to transfer to", `/w/${s.transferRoom}/settings#general-ownership`, "Transfer ownership"],
    ["Settings, General read-only for a guest", `/w/${s.limitedRoom}/settings`, "Only the workroom's owner and admins can see this.", "viewer", false, s.teamOrgId],
    ["Settings, Rules", `${w}/settings?section=rules`, "Who can join"],
    ["Settings, Rules read-only for a guest", `/w/${s.limitedRoom}/settings?section=rules`, "Only its owner and admins can change them.", "viewer", false, s.teamOrgId],
    ["Settings, Code and releases", `${w}/settings?section=code`, "Approving never puts work live on its own"],
    ["Code and releases' old link, at Settings", `${w}/team/code`, "Approving never puts work live on its own"],
    // Ship (DEMO-TO-WEB.md slice 7): release is off on the local Workers, so each section says what it can't show.
    ["Ship", `${w}/ship`, "Release to customers"],
    ["Ship, infrastructure", `${w}/ship?section=infrastructure`, "What Podster runs for this workroom"],
    ["Ship, settings", `${w}/ship?section=settings`, "Preview's custom hostname"],
    ["History, who works with whom", `${w}/activity?view=map`, "Each number counts"],
    ["Collaboration's old link, at History's map", `${w}/collaboration`, "Who has worked with whom"],
    // Artifacts went on 2026-11-29 (owner: expected outputs are "no longer a thing"). Its old link lands on the Board, with the Sheet it named open.
    ["Artifacts' old link, at the Board with its task Sheet", `/w/${s.artifacts.room}/artifacts?task=${s.artifacts.readyTask}`, "Open as a page", "owner", true],
    ["Claim", `/claim?agent_id=${s.pending.pluginId}&code=${s.pending.userCode}`, "Confirm ownership"],
    ["MCP consent", `/oauth/consent?${s.consent}`, "Connect an agent to Podster"],
    // Add an agent's numbered steps (DEMO-TO-WEB.md slice 14): choosing and starting are in the Sheet above (issue 746);
    // a pairing's own page still shows Runner's key, then the fingerprint.
    ["Confirm Runner, waiting for its key", `/pairing/${s.pairingWaiting}`, "Waiting for Runner to send its key"],
    ["Confirm Runner, key sent", `/pairing/${s.pairingKeySent}`, "Key fingerprint Runner sent"],
    ["Room invitation", `/invitations/${s.roomInvite.token}`, "Workroom invitation", "partner"],
    ["Organization invitation", `/join#${s.orgInvite.token}`, "Ada team", "partner"],
    ["Not found", `/w/ws_${"0".repeat(32)}/overview`, "can't open this page"],
    ["Too many requests", "/too-many-requests?after=30&next=/attention", "Too many requests just now", null],
  ];
};

const results = [];
const failures = [];

/** Lets opening animations finish, because a half-faded element fails contrast by accident. */
async function settle(page) {
  // Ended rather than waited on: Firefox and WebKit don't finish a transition on something scrolled out of view, and axe needs the final
  // colors. In rounds, because ending one can start another on what inherits from it.
  await page.evaluate(() => {
    for (let round = 0; round < 20 && document.getAnimations().length > 0; round++) {
      for (const animation of document.getAnimations()) {
        try {
          animation.finish();
        } catch {
          // An endless one can't finish, and nothing here depends on it.
        }
      }
    }
  });
}

/** Waits until React has taken over the page, so keys and clicks reach it. */
async function hydrated(page) {
  await page.waitForFunction(() => {
    // Every control, because parts of a page hydrate at different times: the shell's first link says nothing about a form further down.
    return [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps")));
  });
}

// The theme's token pairs are checked by contrast ratio in apps/web's own suite (test/contrast.test.ts), before a browser starts.

/**
 * Puts the page in a theme the way the root layout does, as `data-theme` on `<html>`, and gives back what was there. "light"
 * is explicit too, so the run doesn't depend on the browser's own color scheme.
 */
const setTheme = (page, theme) => page.evaluate((value) => {
  const html = document.documentElement;
  const before = html.getAttribute("data-theme");
  if (value === null) html.removeAttribute("data-theme");
  else html.setAttribute("data-theme", value);
  return before;
}, theme);

async function audit(page, screen) {
  let saved;
  for (const theme of ["light", "dark"]) {
    const before = await setTheme(page, theme);
    if (theme === "light") saved = before;
    await settle(page);
    const { violations, incomplete } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    const nodes = violations.flatMap((v) => v.nodes.map((n) => ({ rule: v.id, impact: v.impact, target: n.target.join(" "), summary: n.failureSummary?.split("\n").slice(1, 2).join(" ").trim() })));
    // What axe couldn't decide, kept so a person can look: it isn't a pass.
    const unchecked = incomplete.flatMap((i) => i.nodes.map((n) => ({ rule: i.id, target: n.target.join(" "), summary: n.failureSummary?.split("\n").slice(1, 2).join(" ").trim() })));
    results.push({ screen, theme, violations: nodes, unchecked });
    console.log(`${nodes.length ? "FAIL" : "ok  "} axe ${screen} (${theme})${nodes.length ? `: ${nodes.length}` : ""}`);
    for (const node of nodes) console.log(`       ${node.rule} ${node.target}\n         ${node.summary ?? ""}`);
  }
  await setTheme(page, saved);
}

const browserName = process.env.PODSTER_A11Y_BROWSER ?? "chromium";
ok(["chromium", "firefox", "webkit"].includes(browserName), `There's no browser called ${browserName}.`);
// Safari's Tab skips links and buttons unless someone turns on full keyboard access, and Option-Tab reaches them either way.
const TAB = browserName === "webkit" ? "Alt+Tab" : "Tab";
const SHIFT_TAB = browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab";
// The keyboard part's Chromium writes its NetLog here, and only a failed heavy path keeps a part of it (netlog.mjs). It's in
// results/, never results/traces/, so the whole file is never uploaded.
const netLog = browserName === "chromium" && runs("keyboard") ? join(here, "results", "netlog-whole-run.json") : null;
if (netLog) {
  mkdirSync(dirname(netLog), { recursive: true });
  rmSync(netLog, { force: true });
  // However the run ends, thrown or stalled too, the whole file doesn't outlive it.
  process.on("exit", () => rmSync(netLog, { force: true }));
}
// Each failed heavy path's window, { label, from, to }, for the parts of the NetLog and the request log that are kept.
const heavyFailures = [];
// The heavy path under way, { label, from }, so a stall inside one still keeps its window.
let heavyUnderWay = null;
const traceName = (label) => label.replace(/[^a-z0-9]+/gi, "-");
/** Asks run-a11y.mjs to keep the Workers' request log for this window. Nothing asks when this runs on its own. */
const askForRequestLog = (window) =>
  new Promise((done) => {
    if (!process.send) return done();
    const late = setTimeout(done, 2_000);
    late.unref();
    process.send({ type: "request-log", ...window }, () => {
      clearTimeout(late);
      done();
    });
  });
/** Keeps each failed heavy path's part of the NetLog in results/traces/, which CI uploads, and deletes the whole file. */
async function keepNetLog() {
  if (!netLog) return;
  try {
    for (const { file, events } of await keepNetLogWindows(netLog, heavyFailures, ({ label }) => join(here, "results", "traces", `netlog-${traceName(label)}.json`))) {
      console.log(`     NetLog: ${events} events kept at results/traces/${file.split("/").pop()}`);
    }
  } catch (error) {
    console.log(`     NetLog: not kept: ${error.message}`);
  }
  rmSync(netLog, { force: true });
}
// The browser is someone else's program, so it gets the allow-listed environment and nothing of ours.
const browser = await playwright[browserName].launch({ env: childEnv(), args: netLog ? netLogArgs(netLog) : [] });
console.log(`browser: ${browserName} ${browser.version()}`);
const newContext = () => browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
const signedOut = await newContext();
const contexts = new Map();

// EVERY WAIT HAS A BOUND. Playwright bounds its own actions at 30 seconds, but not a script run in the page: a page whose
// main thread is busy, or that never gets an animation frame, leaves `evaluate` waiting for ever. A run on main stopped
// that way inside one keyboard path and was only ended by the job's 25-minute limit, with nothing saying where. So each
// script in a page, each screen, each keyboard path, the seeding and each request to run-a11y.mjs has a bound well above
// what it takes on a slow runner (the slowest script in a page takes about 20 seconds there, the slowest path under a
// minute, seeding about 30 seconds). Reaching one isn't retried and isn't a finding about a screen: the page can't be
// trusted after it, so the run says what it was waiting for and what each page was doing, and stops.
const SCRIPT_IN_PAGE_MS = 90_000;
const SCREEN_MS = 120_000;
const KEYBOARD_PATH_MS = 240_000;
const SEED_MS = 300_000;
// run-a11y.mjs gives the Workers 30 seconds to stop and 120 to come back.
const RUNNER_MS = 200_000;
const BROWSER_CLOSE_MS = 30_000;
let stopping = false;

/** Where a page is, as its path and the names of its query parameters. Their values aren't printed. */
function whereIs(page) {
  try {
    const url = new URL(page.url());
    const names = [...url.searchParams.keys()];
    return `${url.pathname}${names.length ? `?${names.join("&")}` : ""}`;
  } catch {
    return page.url() || "(no address)";
  }
}

/** Says what the run was waiting for and what each open page was doing, writes what it has, and ends the run as failed. */
async function stall(error) {
  if (stopping) return;
  stopping = true;
  // Taken now, because the stalled path's own `finally` can clear it while the pages are being asked.
  const underWay = heavyUnderWay;
  // First, so that a run which reaches its end while the pages are being asked still ends as failed.
  failures.push(`stalled: ${error.message}`);
  console.log(`\nFAIL stalled: ${error.message}`);
  const others = waitingFor().filter((what) => !error.message.includes(what));
  if (others.length) console.log(`     also waiting for: ${others.join("; ")}`);
  console.log("--- the browser's pages when it stalled ---");
  const within = (ms, work, late) => Promise.race([work, new Promise((done) => setTimeout(() => done(late), ms).unref())]);
  const said = (failure) => `refused (${String(failure?.message ?? failure).split("\n")[0]})`;
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      // The real `evaluate`, raced here, because a page that's stuck won't answer this either. A crashed page refuses at once.
      const answers = await within(3_000, realPage.evaluate.call(page, () => `${document.readyState}, ${document.visibilityState}`).catch(said), null);
      let state = "doesn't answer a script in 3 seconds: its main thread is busy or stopped";
      if (answers !== null) {
        const frame = await within(3_000, realPage.evaluate.call(page, () => new Promise((done) => requestAnimationFrame(() => done("frames are drawn")))).catch(said), "no animation frame in 3 seconds");
        state = `answers a script (${answers}), ${frame}`;
      }
      console.log(`  ${whereIs(page)}: ${state}`);
    }
  }
  // Where in Chromium each renderer is, for a page stuck in the browser's own code: CI uploads results/traces/ after a
  // failure. Bounded, and it never throws, so the run still fails as stalled whatever happens here.
  if (browserName === "chromium") {
    console.log(await captureRendererStacks({ file: join(here, "results", "traces", "renderer-stacks.txt"), browser: `chromium ${browser.version()}` }));
  }
  // A heavy path that stalled keeps its window of the request log and the NetLog too. The browser is still running, so the
  // NetLog is read as far as it has been written.
  if (underWay) {
    const window = { label: underWay.label, from: underWay.from - 5_000, to: Date.now() };
    heavyFailures.push(window);
    await askForRequestLog(window);
  }
  await keepNetLog();
  try {
    mkdirSync(join(here, "results"), { recursive: true });
    const file = join(here, "results", `a11y-${browserName === "chromium" ? "" : `${browserName}-`}${part === "all" ? "" : `${part}-`}${new Date().toISOString().replaceAll(":", "-").slice(0, 19)}-stalled.json`);
    writeFileSync(file, `${JSON.stringify({ commit: process.env.GITHUB_SHA ?? null, part, results, failures }, null, 2)}\n`);
    console.log(`\nThe run stalled and was stopped. What it had: ${file}`);
  } catch {
    // The lines above already say what happened.
  }
  process.exit(1);
}

/** `work` within `ms`. Past that the run stops, here, whatever the caller does with the rejection. */
const mustFinish = (what, ms, work) => bounded(what, ms, work, stall);

// Bounded on the classes themselves, so no call can be left out. `realPage` is for asking a page something after a stall.
let realPage;
{
  const page = await signedOut.newPage();
  const handle = await page.evaluateHandle(() => ({}));
  const limit = { ms: SCRIPT_IN_PAGE_MS, file: "a11y.mjs", onStall: stall };
  boundMethods(Object.getPrototypeOf(page.locator("html")), ["evaluate", "evaluateAll", "evaluateHandle"], limit);
  boundMethods(Object.getPrototypeOf(handle), ["evaluate", "evaluateHandle"], limit);
  boundMethods(Object.getPrototypeOf(page.mainFrame()), ["evaluate", "evaluateHandle"], limit);
  realPage = boundMethods(Object.getPrototypeOf(page), ["evaluate", "evaluateHandle"], limit);
  await page.close();
}

const RUN_THROUGH_RUNNER = "Run this through run-a11y.mjs, which can restart the Workers.";
const canAskRunner = () => typeof process.send === "function";

/** Asks run-a11y.mjs to do what only it can, with the Workers stopped, and waits for it to say it's done. */
function askRunner(request) {
  ok(canAskRunner(), RUN_THROUGH_RUNNER);
  return mustFinish(`run-a11y.mjs to answer ${request.type}`, RUNNER_MS, new Promise((done, fail) => {
    const answer = (message) => {
      if (message?.type !== `${request.type}:done`) return;
      process.off("message", answer);
      if (message.error) fail(new Error(message.error));
      else done();
    };
    process.on("message", answer);
    process.send(request);
  }));
}

/** Sign-up belongs to the application host once `APP_URL` is set, so it runs in the browser there. The session works on both hosts. */
async function signUp(label) {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto(`${app}/sign-in`);
  const status = await page.evaluate(async ([name, email, password]) => (await fetch("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email, password }) })).status, [label, `${key()}@example.test`, `pw-${key()}`]);
  ok(status === 200, `sign-up for ${label} answered ${status}`);
  await page.close();
  const person = await Person.fromCookie(target, label, (await context.cookies()).map((c) => `${c.name}=${c.value}`).join("; "));
  contexts.set(person, context);
  return person;
}

const contextFor = (person) => (person ? contexts.get(person) : signedOut);

function fail(path, message) {
  failures.push(`${path}: ${message}`);
  console.log(`FAIL ${path}: ${message}`);
}

/** Tabs until `locator` has focus, and fails if the page never gets there. Only the keyboard moves focus here. */
/** The Board page's layout switch: icon buttons named Board, List and Timeline. The Sidebar has a Board link of its own, the room's page, so the lookup stays inside the switch. */
const viewLink = (page, name) => page.getByRole("group", { name: "Board layout" }).getByRole("button", { name, exact: true });
/** The page's one filter, a native select named Show. */
const showFilter = (page) => page.getByRole("combobox", { name: "Show" });

async function tabTo(page, locator, label, limit = 80) {
  let backwards = false;
  for (let i = 0; i < limit; i++) {
    // Firefox and WebKit may not come back round to what has focus already, so there it's counted without a key. Chromium always comes
    // round, and has to press Tab to show the keyboard reaches it.
    const there = browserName !== "chromium" && (await locator.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)).catch(() => false));
    if (!there) await page.keyboard.press(backwards ? SHIFT_TAB : TAB);
    // Firefox here doesn't come round from the end of a page, and Option-Tab doesn't come round in a dialog, so from there it goes back.
    // Several presses on one control aren't stuck, because Tab moves between a date's parts with the same element active.
    if (browserName !== "chromium" && !there) backwards ||= await page.evaluate(() => {
      window.__tabRepeats = document.activeElement === window.__lastTabStop ? (window.__tabRepeats ?? 0) + 1 : 0;
      window.__lastTabStop = document.activeElement;
      return document.activeElement === document.body || window.__tabRepeats >= 5;
    });
    if (there || (await locator.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)).catch(() => false))) {
      const visible = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement);
        return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 ? true : style.boxShadow !== "none";
      });
      if (!visible) throw new Error(`${label} has focus with no visible ring`);
      return;
    }
  }
  throw new Error(`${label} can't be reached with Tab`);
}

const activeText = (page) => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.getAttribute("role") ?? ""} ${(document.activeElement?.textContent ?? "").trim().slice(0, 60)}`);
const insideDialog = (page) => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')));

/** A check Playwright's WebKit can't answer, recorded as skipped with what it did, so the path's pass can't be read as covering it. */
const unseenInWebKit = (name, happened) => {
  console.log(`skip keyboard: ${name}: unseen in WebKit, which ${happened ? "did" : "didn't"} scroll here`);
  results.push({ keyboard: name, status: "skipped", detail: `Playwright's WebKit ${happened ? "scrolled" : "didn't scroll"}. Needs Safari.` });
};

/** A path that needs Chromium's debugging protocol is named as skipped elsewhere, so a pass can't be read as covering it. */
const chromiumOnly = (name, fn) => {
  if (browserName === "chromium") return keyboardPath(name, fn);
  console.log(`skip keyboard: ${name}: needs Chromium`);
  results.push({ keyboard: name, status: "skipped", detail: `needs Chromium, not ${browserName}` });
};

/**
 * Run in the page, on a dialog: every script in its messages' text, by the Unicode script of each character, with one
 * letter of it and the font family that text is set in. Latin, inherited marks and emoji are left out; other shared
 * characters (CJK punctuation, symbols) are reported as "Common". Characters in no listed script are named by code point.
 */
function pageScripts(sheet) {
  const names = ["Arabic", "Hebrew", "Thai", "Syriac", "Thaana", "Cyrillic", "Greek", "Armenian", "Georgian", "Han", "Hiragana", "Katakana", "Hangul", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Lao", "Tibetan", "Myanmar", "Khmer", "Mongolian", "Ethiopic"];
  const tests = names.map((name) => [name, new RegExp(`\\p{Script=${name}}`, "u")]);
  const found = {};
  for (const article of sheet.querySelectorAll("article")) {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const letter of node.data) {
        if (/[\p{Script=Latin}\p{Script=Inherited}\p{Extended_Pictographic}\s]/u.test(letter) || letter.codePointAt(0) < 0x80) continue;
        const name = /\p{Script=Common}/u.test(letter) ? "Common" : tests.find(([, test]) => test.test(letter))?.[0] ?? `U+${letter.codePointAt(0).toString(16).toUpperCase()}`;
        if (!(name in found)) found[name] = { letter, family: getComputedStyle(node.parentElement).fontFamily };
      }
    }
  }
  return found;
}

/**
 * Whether the browser really draws each script's letter, answered by the browser itself: Chromium names the font it used
 * for a node, and on Linux fontconfig says whether that font has the letter. A letter no font has is drawn with the
 * "missing" box of whichever font came first, which Chromium still names, so the name alone isn't enough. Each answer is
 * `{ glyph: true | false | null, why }`, where null is "can't tell" and `why` says why: another browser, a font the page
 * loaded itself, no font named, macOS (where fontconfig isn't asked, so a named font is unconfirmed), or fontconfig
 * missing, timing out or failing.
 */
async function realGlyphs(page, samples) {
  const out = Object.fromEntries(Object.keys(samples).map((name) => [name, { glyph: null, why: `not asked in ${browserName}` }]));
  if (browserName !== "chromium" || !Object.keys(samples).length) return out;
  const ids = await page.evaluate((entries) => entries.map(([name, { letter, family }], i) => {
    const span = document.createElement("span");
    span.id = `script-probe-${i}`;
    span.textContent = letter;
    // In view and laid out, whatever the page skips: Chromium names fonts only for text it has laid out.
    Object.assign(span.style, { fontFamily: family, position: "fixed", left: "0", top: "0", opacity: "0", pointerEvents: "none", contentVisibility: "visible" });
    document.body.append(span);
    span.getBoundingClientRect();
    return [name, span.id, letter];
  }), Object.entries(samples));
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument");
    for (const [name, id, letter] of ids) {
      const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: `#${id}` });
      const fonts = (await session.send("CSS.getPlatformFontsForNode", { nodeId })).fonts;
      const used = fonts.map((font) => font.familyName);
      if (!fonts.length) {
        out[name] = { glyph: null, why: "the browser named no font" };
      } else if (fonts.some((font) => font.isCustomFont)) {
        // A font the page loaded itself isn't one fontconfig knows, so it can't be asked about.
        out[name] = { glyph: null, why: `a font the page loaded (${used.join(", ")})` };
      } else if (process.platform !== "linux") {
        out[name] = { glyph: null, why: `unconfirmed on ${process.platform}: the browser named ${used.join(", ")}, and fontconfig is only asked on Linux` };
      } else {
        const asks = used.map((family) => {
          const listed = spawnSync("fc-list", [`${family.replaceAll(/[\\:,=-]/g, (c) => `\\${c}`)}:charset=${letter.codePointAt(0).toString(16)}`, "family"], { encoding: "utf8", env: childEnv(), timeout: 10_000 });
          if (listed.error?.code === "ENOENT") return { answer: null, why: "fc-list isn't installed" };
          if (listed.error?.code === "ETIMEDOUT" || listed.signal) return { answer: null, why: "fc-list timed out" };
          if (listed.error || listed.status !== 0) return { answer: null, why: `fc-list failed (${listed.error?.message ?? `exit ${listed.status}`})` };
          return { answer: listed.stdout.trim() !== "" };
        });
        const yes = asks.some((ask) => ask.answer === true);
        const unknown = asks.find((ask) => ask.answer === null);
        // For the log: each font the browser named, and fontconfig's word on it.
        const said = used.map((family, i) => `${family}: ${asks[i].answer === null ? asks[i].why : asks[i].answer ? "fontconfig says it has it" : "fontconfig says it doesn't"}`).join("; ");
        out[name] = yes ? { glyph: true, why: said } : unknown ? { glyph: null, why: unknown.why } : { glyph: false, why: `no font the browser used has it (${said})` };
      }
    }
  } finally {
    await session.detach().catch(() => {});
    await page.evaluate((count) => {
      for (let i = 0; i < count; i++) document.getElementById(`script-probe-${i}`)?.remove();
    }, ids.length);
  }
  return out;
}

/**
 * The browser's install path, as install-browser.mjs left it in results/browser-install.json: "packages", "fallback" or
 * "no-packages". Null when the run didn't come through it, as locally.
 */
const installPath = (() => {
  try {
    return JSON.parse(readFileSync(join(here, "results", "browser-install.json"), "utf8")).path ?? null;
  } catch {
    return null;
  }
})();

/**
 * Judges the scripts a page showed. No glyph fails. "Can't tell" fails on the fallback path, whose whole point is to prove
 * every script has a real font, and is a counted, named SKIP anywhere else, never a pass.
 */
function judgeGlyphs(label, scripts) {
  const named = Object.entries(scripts).map(([name, { glyph, why }]) => `${name}${glyph === null ? " (can't tell)" : glyph ? "" : " (NO GLYPH)"}${why ? ` [${why}]` : ""}`);
  console.log(`     ${label}: scripts on the page: ${named.join(", ") || "Latin only"}`);
  const missing = Object.entries(scripts).filter(([, { glyph }]) => glyph === false);
  ok(missing.length === 0, `${label}: ${missing.map(([name, { why }]) => `${name} (${why})`).join(", ")} drawn with no real glyph here, so this path's timings measure nothing for them`);
  for (const [name, { glyph, why }] of Object.entries(scripts)) {
    if (glyph !== null) continue;
    ok(installPath !== "fallback", `${label}: can't tell whether ${name} has a real glyph (${why}), and on the fallback path every script must be shown to`);
    console.log(`SKIP glyph not confirmed: ${name} (${label}; ${why})`);
    results.push({ measurement: `${label}: ${name} glyph`, status: "skipped", detail: why });
  }
}

async function keyboardPath(name, fn) {
  try {
    await mustFinish(`the keyboard path "${name}"`, KEYBOARD_PATH_MS, fn());
    console.log(`ok   keyboard: ${name}`);
    results.push({ keyboard: name, status: "pass" });
  } catch (error) {
    results.push({ keyboard: name, status: "fail", detail: error.message });
    fail(`keyboard: ${name}`, error.message);
  }
}

/** Shows the checks can fail: a low-contrast element has to trip axe, and the dark theme has to really apply. */
async function controls() {
  const page = await signedOut.newPage();
  await page.goto(`${app}/sign-in`);
  await page.evaluate(() => {
    const bad = document.createElement("p");
    bad.id = "a11y-control";
    bad.textContent = "Low contrast, on purpose";
    bad.style.cssText = "color:#999;background:#aaa";
    document.body.append(bad);
  });
  const { violations } = await new AxeBuilder({ page }).include("#a11y-control").withTags(TAGS).analyze();
  ok(violations.some((v) => v.id === "color-contrast"), "axe didn't flag low contrast, so its passes mean nothing");
  const body = async (theme) => {
    await setTheme(page, theme);
    return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  };
  const [light, dark] = [await body("light"), await body("dark")];
  ok(light !== dark, `the dark theme didn't change the page's background (${light})`);
  await page.close();
  console.log(`ok   controls: axe flags low contrast, and dark changes the background from ${light} to ${dark}`);
  await themeControl({ light, dark });
  await glyphControl();
}

/**
 * Shows the theme is right in the first HTML, before any script: the system's dark with nothing saved, and a saved choice over
 * the system's, from the cookie. `light` and `dark` are the backgrounds `controls` measured.
 */
async function themeControl({ light, dark }) {
  const cases = [
    ["dark", null, null, dark],
    ["dark", "light", "light", light],
    ["light", "dark", "dark", dark],
    ["dark", "system", null, dark],
  ];
  for (const [colorScheme, cookie, attribute, background] of cases) {
    const context = await browser.newContext({ reducedMotion: "reduce", colorScheme, javaScriptEnabled: false });
    if (cookie) await context.addCookies([{ name: THEME_COOKIE, value: cookie, domain: new URL(app).hostname, path: "/" }]);
    const page = await context.newPage();
    try {
      // With scripts off, what paints is what the server sent.
      const response = await page.goto(`${app}/sign-in`);
      ok(response.ok(), `sign-in answered ${response.status()}`);
      const html = (await response.text()).match(/<html[^>]*>/)?.[0] ?? "";
      ok(attribute === null ? !html.includes("data-theme") : html.includes(`data-theme="${attribute}"`), `with a ${colorScheme} system and cookie ${cookie}, the server sent ${html}`);
      const painted = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      ok(painted === background, `with a ${colorScheme} system and cookie ${cookie}, the page painted ${painted}, not ${background}`);
    } finally {
      await context.close();
    }
  }
  console.log(`ok   controls: the server renders the theme, ${cases.length} cases with scripts off`);
}

/**
 * Shows the glyph check can say "no glyph": U+4E000, in plane 4, where nothing is assigned, so no font should have it.
 * On Linux, fontconfig is first asked whether any installed font lists it; if one does, this control can't show anything
 * and fails saying so. Off Linux the check can't tell, and this is a counted SKIP, not a pass.
 *
 * Also records, without judging it, what the check says for U+10D4A, a Garay letter (Unicode 16). On 2026-11-11 the
 * check called it drawn on the CI runner. The line names the font Chromium used, fontconfig's word on that font, and
 * every font fontconfig lists with the letter, so the log shows whether the check was right.
 */
async function glyphControl() {
  const page = await signedOut.newPage();
  const hex = (codePoint) => `U+${codePoint.toString(16).toUpperCase()}`;
  const anyFontWith = (codePoint) => {
    if (process.platform !== "linux") return { listed: null, why: "not asked off Linux" };
    const asked = spawnSync("fc-list", [`:charset=${codePoint.toString(16)}`, "family"], { encoding: "utf8", env: childEnv(), timeout: 10_000 });
    if (asked.error || asked.status !== 0) return { listed: null, why: `fc-list failed (${asked.error?.message ?? `exit ${asked.status}`})` };
    return { listed: asked.stdout.trim().split("\n").filter(Boolean) };
  };
  const check = async (codePoint) => {
    await page.setContent(`<div role="dialog"><article><p>${String.fromCodePoint(codePoint)}</p></article></div>`);
    return Object.entries(await realGlyphs(page, await page.locator('[role="dialog"]').evaluate(pageScripts)))[0] ?? [];
  };
  try {
    // Informational: recorded, not judged.
    const garay = 0x10d4a;
    const [, seen] = await check(garay);
    const fonts = anyFontWith(garay);
    const listed = fonts.listed === null ? fonts.why : fonts.listed.join(" / ") || "none";
    const said = seen ? `${seen.glyph === null ? "can't tell" : seen.glyph ? "drawn" : "no glyph"} [${seen.why ?? ""}]` : "found nothing";
    console.log(`info controls (not judged): the glyph check says ${hex(garay)} is ${said}; fonts fontconfig lists with it: ${listed}`);
    results.push({ measurement: `controls: ${hex(garay)} (informational)`, status: "info", detail: `${said}; listed: ${listed}` });

    const control = 0x4e000;
    const before = anyFontWith(control);
    if (process.platform === "linux") {
      ok(before.listed !== null, `controls: fontconfig couldn't be asked about ${hex(control)}: ${before.why}`);
      ok(before.listed.length === 0, `controls: a font here lists ${hex(control)} (${before.listed?.join(" / ")}), so this control can't show the check saying "no glyph"`);
    }
    const [name, answer] = await check(control);
    ok(name, `the glyph check found nothing in a page holding ${hex(control)}`);
    if (answer.glyph === null) {
      console.log(`SKIP controls: the glyph check's "no glyph" isn't shown here (${answer.why})`);
      results.push({ measurement: "controls: glyph check says no glyph", status: "skipped", detail: answer.why });
      return;
    }
    ok(answer.glyph === false, `the glyph check called ${name} drawn, though no font here lists it [${answer.why}]`);
    console.log(`ok   controls: the glyph check says ${name} has no glyph [${answer.why}]`);
  } finally {
    await page.close();
  }
}

async function keyboardPaths(s) {
  const page = await contextFor(s.owner).newPage();
  // In Firefox, the router finishing a request from the step before updates history, and that cancels a load just started. Load states
  // don't help, because a page that has been idle once stays idle to them.
  if (browserName === "firefox") {
    let open = 0;
    page.on("request", () => open++);
    for (const ended of ["requestfinished", "requestfailed"]) page.on(ended, () => open--);
    const goto = page.goto.bind(page);
    page.goto = async (...args) => {
      for (const deadline = Date.now() + 5_000; open > 0 && Date.now() < deadline; ) await new Promise((done) => setTimeout(done, 25));
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))).catch(() => {});
      return goto(...args);
    };
  }

  await keyboardPath("create a room", async () => {
    await page.goto(`${app}/workrooms/new`);
    const name = page.getByRole("textbox", { name: "Name" });
    await name.waitFor();
    await hydrated(page);
    await tabTo(page, name, "the name field");
    await page.keyboard.type("Keyboard room");
    await tabTo(page, page.getByRole("button", { name: "Create workroom" }), "the create button");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/w\/[^/]+\/overview/, { timeout: 15_000 });
    await page.getByText("Keyboard room").first().waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.id === "main-content", null, { timeout: 5_000 }).catch(() => {});
    ok(await page.evaluate(() => document.activeElement?.id === "main-content"), `after creating, focus is on ${await activeText(page)}, not on the new screen's main region`);
    await page.keyboard.press(TAB);
    ok(await page.evaluate(() => document.getElementById("main-content").contains(document.activeElement)), `Tab from the new screen's main region went to ${await activeText(page)}, not into that screen`);
  });

  await keyboardPath("the shell: the room's pages, ⌘B, ⌘K, ? and the account menu", async () => {
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    const pages = page.getByRole("navigation", { name: "Workroom" });
    const here = (name) => pages.getByRole("link", { name, exact: true }).and(page.locator('[aria-current="page"]')).waitFor({ timeout: 15_000 });
    await here("Board");
    // The workroom card is a switcher (2026-11-29): its menu lists the person's rooms by organization and links to All
    // workrooms. Enter opens it on its first room, Esc closes it and gives focus back.
    const card = page.getByRole("button", { name: /Switch workroom/ });
    ok(((await card.textContent()) ?? "").includes("Billing v2"), "the Sidebar's workroom card doesn't name the room");
    await tabTo(page, card, "the workroom switcher");
    await page.keyboard.press("Enter");
    const switcher = page.getByRole("menu", { name: "Workrooms" });
    await switcher.waitFor({ timeout: 5_000 });
    await switcher.getByRole("menuitem", { name: /Billing v2/ }).waitFor({ timeout: 15_000 });
    const allWorkrooms = switcher.getByRole("menuitem", { name: "All workrooms" });
    ok((await allWorkrooms.getAttribute("href")) === "/workrooms", "the switcher doesn't link to All workrooms");
    ok((await switcher.getByRole("menuitem", { name: /Billing v2/ }).getAttribute("aria-current")) === "page", "the switcher doesn't mark the room the person is in");
    // Its actions come first and stay in view while the rooms below scroll (issue 743), and the arrows still reach every item.
    // Create an organization moved to the account menu's Working in (issue 839), so only the workroom actions are here.
    const order = (await switcher.getByRole("menuitem").allTextContents()).slice(0, 2);
    ok(order.join("|") === "All workrooms|Start a workroom", `the switcher starts with ${order.join(", ")}, not its actions`);
    ok((await switcher.getByRole("menuitem", { name: "Create an organization" }).count()) === 0, "the switcher still offers Create an organization");
    // Radix moves focus for Home and End on a timer, after the key, so these wait for it rather than reading it at once.
    const focusLands = (item, what) =>
      page.waitForFunction((el) => el === document.activeElement, item, { timeout: 5_000 }).catch(async () => {
        throw new Error(`${what} in the switcher went to ${await activeText(page)}`);
      });
    await page.keyboard.press("Home");
    await focusLands(await allWorkrooms.elementHandle(), "Home");
    await page.keyboard.press("End");
    await focusLands(await switcher.getByRole("menuitem").last().elementHandle(), "End");
    const inView = await switcher.evaluate((menu) => {
      const box = menu.getBoundingClientRect();
      return ["All workrooms", "Start a workroom"].every((name) => {
        const item = [...menu.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.trim() === name);
        const at = item?.getBoundingClientRect();
        return at !== undefined && at.top >= box.top && at.bottom <= box.bottom;
      });
    });
    ok(inView, "after End, the switcher's actions scrolled out of view");
    await page.keyboard.press("Home");
    await audit(page, "Workroom switcher");
    await page.keyboard.press("Escape");
    await switcher.waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction((el) => el === document.activeElement, await card.elementHandle(), { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the workroom switcher left focus on ${await activeText(page)}`);
    });
    // A client navigation to another of the room's pages: the Sidebar follows it.
    await tabTo(page, pages.getByRole("link", { name: "Team", exact: true }), "the Sidebar's Team");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/team$/, { timeout: 15_000 });
    await here("Team");
    ok(((await page.getByRole("navigation", { name: "Breadcrumb" }).textContent()) ?? "").includes("Team"), "the breadcrumb doesn't follow to Team");

    // ⌘B collapses the Sidebar, and the choice survives a reload.
    await page.keyboard.press("ControlOrMeta+b");
    await page.getByRole("button", { name: "Expand sidebar" }).waitFor({ timeout: 5_000 });
    await page.reload();
    await hydrated(page);
    await page.getByRole("button", { name: "Expand sidebar" }).waitFor({ timeout: 5_000 });
    await audit(page, "Shell, Sidebar collapsed");
    await page.keyboard.press("ControlOrMeta+b");
    await page.getByRole("button", { name: "Collapse sidebar" }).waitFor({ timeout: 5_000 });

    // ⌘K: open, type a room's name, move, open it with Enter. Esc gives focus back.
    const jump = page.getByRole("button", { name: "Jump to anything" });
    await tabTo(page, jump, "Jump to anything");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Jump to anything" });
    await palette.waitFor({ timeout: 5_000 });
    ok(await page.getByRole("combobox", { name: "Jump to" }).evaluate((el) => el === document.activeElement), `⌘K left focus on ${await activeText(page)}, not its search box`);
    await audit(page, "Jump to anything");
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-keyshortcuts") === "Meta+K Control+K", undefined, { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing ⌘K left focus on ${await activeText(page)}, not where it was`);
    });
    await page.keyboard.press("ControlOrMeta+k");
    await palette.waitFor({ timeout: 5_000 });
    await page.keyboard.type("Empty room");
    await palette.getByRole("option", { name: /Empty room/ }).waitFor({ timeout: 15_000 });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    const active = await page.getByRole("combobox", { name: "Jump to" }).getAttribute("aria-activedescendant");
    ok(active !== null && ((await page.locator(`[id="${active}"]`).textContent()) ?? "").includes("Empty room"), "↑ and ↓ didn't come back to the room");
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`/w/${s.emptyRoom}/overview`), { timeout: 15_000 });
    await page.getByRole("button", { name: /Switch workroom/ }).filter({ hasText: "Empty room" }).waitFor({ timeout: 15_000 });

    // A typed decision only links: "approve" opens a review, and nothing is approved.
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    await page.keyboard.press("ControlOrMeta+k");
    await palette.waitFor({ timeout: 5_000 });
    await page.keyboard.type("approve");
    const approve = palette.getByRole("option", { name: /^Approve: / }).first();
    await approve.waitFor({ timeout: 15_000 });
    const posts = [];
    const onRequest = (request) => request.method() !== "GET" && posts.push(request.url());
    page.on("request", onRequest);
    await page.keyboard.press("Enter");
    await page.waitForURL(/task=/, { timeout: 15_000 });
    await page.getByRole("dialog").waitFor({ timeout: 15_000 });
    page.off("request", onRequest);
    ok(posts.length === 0, `"approve" in ⌘K sent ${posts.join(", ")}`);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });

    // ? lists the shortcuts; Esc closes it and focus comes back.
    await tabTo(page, jump, "Jump to anything");
    await page.keyboard.press("Shift+Slash");
    const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await keys.waitFor({ timeout: 5_000 });
    await audit(page, "Keyboard shortcuts");
    await page.keyboard.press("Escape");
    await keys.waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-keyshortcuts") === "Meta+K Control+K", undefined, { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the shortcuts left focus on ${await activeText(page)}`);
    });

    // The account menu, from the bottom left.
    const menuButton = page.getByRole("button", { name: /^Account menu:/ });
    await tabTo(page, menuButton, "the account menu");
    await page.keyboard.press("Enter");
    const menu = page.getByRole("dialog", { name: "Account" });
    await menu.waitFor({ timeout: 5_000 });
    for (const item of ["Account", "Notifications", "Connect your chat"]) await menu.getByRole("link", { name: item, exact: true }).waitFor({ timeout: 5_000 });
    // The separate Organization item is gone (issue 839): each organization in Working in opens its own page instead.
    ok((await menu.getByRole("link", { name: "Organization", exact: true }).count()) === 0, "the account menu still has a separate Organization link");
    for (const item of ["Keyboard shortcuts", "Sign out"]) await menu.getByRole("button", { name: item, exact: true }).waitFor({ timeout: 5_000 });
    await audit(page, "Account menu");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 5_000 });
    // Radix gives focus back on the next task, so this waits for it rather than reading it at once.
    await page.waitForFunction((el) => el === document.activeElement, await menuButton.elementHandle(), { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the account menu left focus on ${await activeText(page)}`);
    });
  });

  // What React holds against what's on screen, after filling in everything before scripts arrive.
  const fillEarly = async (path, person, org) => {
    const context = contextFor(person);
    if (org) await context.addCookies([{ name: ORG_COOKIE, value: org, domain: new URL(app).hostname, path: "/" }]);
    const own = await context.newPage();
    let release;
    const ready = new Promise((done) => (release = done));
    await own.route(/_next\/static\/.*\.js/, async (route) => {
      await ready;
      await route.continue();
    });
    await own.goto(`${app}${path}`, { waitUntil: "commit" });
    // React reveals streamed parts in batches, and a part still hidden can't be filled in.
    await own.waitForFunction(() => document.readyState !== "loading" && !window.$RB?.length);
    const fields = own.locator("main input:not([type=hidden]), main textarea, main select, form input:not([type=hidden]), form textarea, form select");
    // A radio group takes one early choice: the first of its radios not already chosen.
    const pickedGroups = new Set();
    for (let i = 0; i < (await fields.count()); i++) {
      const field = fields.nth(i);
      const { tag, type, name, checked, usable } = await field.evaluate((el) => ({ tag: el.tagName, type: el.type, name: el.name, checked: el.checked, usable: el.getClientRects().length > 0 && !el.disabled && !el.readOnly }));
      if (!usable) continue;
      if (tag === "SELECT") await field.evaluate((el) => (el.selectedIndex = (el.selectedIndex + 1) % el.options.length));
      else if (type === "file") continue;
      else if (type === "checkbox") await field.evaluate((el) => (el.checked = !el.checked));
      else if (type === "radio") {
        if (checked || pickedGroups.has(name)) continue;
        pickedGroups.add(name);
        await field.evaluate((el) => (el.checked = true));
      }
      else if (type === "number") await field.fill("3");
      else await field.fill("Early");
    }
    release();
    await hydrated(own);
    await own.waitForTimeout(300);
    const lost = await own.evaluate(() =>
      [...document.querySelectorAll("input:not([type=hidden]), textarea, select")].flatMap((el) => {
        const props = el[Object.keys(el).find((key) => key.startsWith("__reactProps"))];
        const checkable = el.type === "checkbox" || el.type === "radio";
        if (!props || !((checkable ? "checked" : "value") in props)) return [];
        return String(checkable ? el.checked : el.value) === String((checkable ? props.checked : props.value) ?? "") ? [] : [el.labels?.[0]?.textContent?.trim().slice(0, 30) ?? el.id];
      }),
    );
    if (org) await context.clearCookies({ name: ORG_COOKIE });
    return { own, lost };
  };

  // Account's Appearance (DEMO-TO-WEB slice 13): the theme changes at once, and the server renders it after a reload.
  await keyboardPath("Appearance by keyboard changes the theme at once and keeps it through a reload", async () => {
    const own = await contextFor(s.owner).newPage();
    const theme = () => own.evaluate(() => document.documentElement.getAttribute("data-theme"));
    try {
      await own.goto(`${app}/account`);
      const group = own.getByRole("group", { name: "Appearance" });
      await group.waitFor();
      await hydrated(own);
      await tabTo(own, group.getByRole("button", { name: "Dark", exact: true }), "Appearance's Dark");
      await own.keyboard.press("Enter");
      await own.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark", undefined, { timeout: 5_000 });
      const response = await own.reload();
      ok((await response.text()).match(/<html[^>]*>/)?.[0]?.includes('data-theme="dark"'), "after a reload, the server didn't render the saved Dark");
      await own.getByRole("group", { name: "Appearance" }).getByRole("button", { name: "Dark", exact: true }).waitFor();
      ok((await own.getByRole("button", { name: "Dark", exact: true }).getAttribute("aria-pressed")) === "true", "after a reload, Dark wasn't the pressed choice");
      await hydrated(own);
      await tabTo(own, own.getByRole("button", { name: "System", exact: true }), "Appearance's System");
      await own.keyboard.press("Enter");
      await own.waitForFunction(() => !document.documentElement.hasAttribute("data-theme"), undefined, { timeout: 5_000 });
      ok((await theme()) === null, "System left a data-theme attribute");
    } finally {
      // Other paths set their own theme, so this context keeps no saved choice.
      await contextFor(s.owner).clearCookies({ name: THEME_COOKIE });
      await own.close();
    }
  });

  await keyboardPath("forms filled in before the page is ready keep what they show", async () => {
    const screensToFill = [
      [`/w/${s.room}/tasks`],
      [`/w/${s.room}/team`],
      [`/w/${s.room}/overview`],
      [`/w/${s.room}/activity?view=map`],
      [`/w/${s.room}/settings`],
      [`/w/${s.room}/settings?section=rules`],
      [`/w/${s.transferRoom}/settings`],
      ["/organization"],
      ["/organization", s.owner, s.teamOrg],
      [`/claim?agent_id=${s.pending.pluginId}&code=${s.pending.userCode}`],
      [`/oauth/consent?${s.consent}`],
      [`/invitations/${s.roomInvite.token}`, s.partner],
      // Forms that don't need the early-input hook, which would need it if they ever held their state in React before load.
      ["/sign-in", null],
      ["/agents"],
      ["/agents/connect"],
      ["/attention"],
      ["/account"],
      ["/notifications"],
      ["/workrooms/explore"],
      [`/w/${s.room}/tasks?task=${s.review.id}`],
    ];
    for (const [path, person = s.owner, org] of screensToFill) {
      const { own, lost } = await fillEarly(path, person, org);
      await own.close();
      ok(lost.length === 0, `${path.split("?")[0]} shows what React doesn't hold: ${lost.join(", ")}`);
    }
    // Team's forms open in modals from its action menu (owner, 2026-11-29), so none is on the page before it hydrates.
    // Brief's goal and brief are edited in place, and General's rename, transfer and who-can-see controls open behind their
    // row's button (issue 739), so none of those is on the page before it hydrates either.
  });

  await keyboardPath("a filter ticked before the page is ready is applied, once", async () => {
    const own = await contextFor(s.owner).newPage();
    let release;
    const ready = new Promise((done) => (release = done));
    await own.route(/_next\/static\/.*\.js/, async (route) => {
      await ready;
      await route.continue();
    });
    try {
      await own.goto(`${app}/w/${s.room}/tasks`, { waitUntil: "commit" });
      const filter = showFilter(own);
      await filter.waitFor();
      const entries = await own.evaluate(() => history.length);
      await filter.evaluate((el) => (el.value = "review"));
      release();
      await own.waitForURL(/[?&]/, { timeout: 15_000 });
      await hydrated(own);
      await own.waitForTimeout(500);
      const after = await own.evaluate(() => history.length);
      ok(after === entries + 1, `a filter ticked early moved history by ${after - entries}`);
      ok((await filter.inputValue()) === "review", "the filter chosen early came back unchosen");
    } finally {
      await own.close();
    }
  });

  await keyboardPath("settings changed before the page is ready send what they show, only when asked", async () => {
    const own = await contextFor(s.owner).newPage();
    const sent = [];
    await own.route(/\/api\/v1\/workspaces\/[^/]+\/review-policy$/, (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      sent.push([new URL(route.request().url()).pathname.split("/").at(-1), route.request().postDataJSON()]);
      return route.fulfill({ status: 403, json: { error: { code: "not_allowed" } } });
    });
    let release;
    const ready = new Promise((done) => (release = done));
    await own.route(/_next\/static\/.*\.js/, async (route) => {
      await ready;
      await route.continue();
    });
    try {
      await own.goto(`${app}/w/${s.room}/settings?section=rules`, { waitUntil: "commit" });
      const box = own.getByRole("checkbox", { name: /Require a person to review/ });
      await box.waitFor();
      await box.evaluate((el) => (el.checked = true));
      release();
      await hydrated(own);
      await own.waitForTimeout(500);
      ok(sent.length === 0, `something early was sent without being asked: ${JSON.stringify(sent)}`);
      const answered = (what) => own.waitForResponse((response) => response.url().endsWith(`/${what}`) && response.request().method() === "PUT", { timeout: 15_000 });
      await Promise.all([answered("review-policy"), own.getByRole("button", { name: "Save review setting" }).click()]);
      const policy = sent.filter(([what]) => what === "review-policy");
      ok(policy.length === 1 && policy[0][1].require_person === true, `the review setting sent wasn't what it showed: ${JSON.stringify(sent)}`);
    } finally {
      await own.close();
    }
  });

  await keyboardPath("a filter ticked after the page is ready isn't sent again on load or coming back", async () => {
    const own = await contextFor(s.owner).newPage();
    try {
      await own.goto(`${app}/w/${s.room}/tasks`);
      await hydrated(own);
      await showFilter(own).selectOption("review");
      await own.waitForURL(/[?&]/, { timeout: 15_000 });
      const [entries, url] = await own.evaluate(() => [history.length, location.href]);
      await own.evaluate(() => {
        window.dispatchEvent(new Event("load"));
        window.dispatchEvent(new Event("pageshow"));
      });
      await own.waitForTimeout(500);
      const after = await own.evaluate(() => [history.length, location.href]);
      ok(after[0] === entries && after[1] === url, `a late load or pageshow moved the page: ${entries} entries to ${after[0]}, ${after[1]}`);
    } finally {
      await own.close();
    }
  });

  await keyboardPath("a create form filled in before the page is ready still sends what it shows", async () => {
    const own = await contextFor(s.owner).newPage();
    let body;
    await own.route("**/api/v1/workspaces", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      body = route.request().postDataJSON();
      return route.fulfill({ status: 403, json: { error: { code: "not_allowed" } } });
    });
    // Scripts held back, as on a slow connection, so nothing is hydrated while this types.
    let release;
    const ready = new Promise((done) => (release = done));
    await own.route(/_next\/static\/.*\.js/, async (route) => {
      await ready;
      await route.continue();
    });
    try {
      await own.goto(`${app}/workrooms/new`, { waitUntil: "commit" });
      const name = own.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      const fields = own.locator("form textarea");
      await name.focus();
      await own.keyboard.type("Early room");
      await fields.nth(0).focus();
      await own.keyboard.type("Early goal");
      await fields.nth(1).focus();
      await own.keyboard.type("Early context");
      release();
      await hydrated(own);
      await name.focus();
      await own.keyboard.press("Enter");
      await own.getByRole("alert").filter({ hasText: "no workroom was created" }).waitFor({ timeout: 15_000 });
      ok(body?.name === "Early room", `it sent the name ${JSON.stringify(body?.name)}`);
      ok(JSON.stringify(body).includes("Early goal") && JSON.stringify(body).includes("Early context"), `it left out what was typed: ${JSON.stringify(body)}`);
    } finally {
      release();
      await own.close();
    }
  });

  await keyboardPath("a refused create keeps focus and says why", async () => {
    // The owner is allowed to create, so a refusal has to be staged. Only the response is; the form is the real one.
    await page.route("**/api/v1/workspaces", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 403, json: { error: { code: "not_allowed" } } }) : route.fallback()));
    try {
      await page.goto(`${app}/workrooms/new`);
      const name = page.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      await hydrated(page);
      await tabTo(page, name, "the name field");
      await page.keyboard.type("Refused room");
      const alert = page.getByRole("alert").filter({ hasText: "no workroom was created" });
      const focusedOn = (locator) => locator.evaluate((el) => el === document.activeElement);

      await page.keyboard.press("Enter");
      await alert.waitFor({ timeout: 15_000 });
      ok(await focusedOn(name), `a refusal after Enter in the field left focus on ${await activeText(page)}`);

      const button = page.getByRole("button", { name: "Create workroom" });
      await tabTo(page, button, "the create button");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Create workroom" }).waitFor({ timeout: 15_000 });
      await alert.waitFor({ timeout: 15_000 });
      ok(await focusedOn(button), `a refusal after Enter on the button left focus on ${await activeText(page)}`);
      ok(new URL(page.url()).pathname === "/workrooms/new", `a refusal moved the page to ${page.url()}`);
    } finally {
      await page.unroute("**/api/v1/workspaces");
    }
  });

  await keyboardPath("an approval link's code leaves the URL, and the page still shows it to compare", async () => {
    const link = `${app}/claim?agent_id=${s.pending.pluginId}&code=${s.pending.userCode}`;
    const own = await contextFor(s.owner).newPage();
    try {
      await own.goto(link);
      await own.getByRole("button", { name: "Confirm ownership" }).waitFor({ timeout: 15_000 });
      ok(own.url() === `${app}/claim`, `the page was left at ${own.url().replace(s.pending.userCode, "<code>")}`);
      ok((await own.locator("main").innerText()).includes(s.pending.userCode), "the page didn't show the code to compare");
      // This run is on plain http://localhost, so the cookie has the local name; over HTTPS it's `__Host-podster-claim`.
      const held = async () => (await own.context().cookies(`${app}/claim`)).find((c) => c.name === "podster-claim-local");
      const cookie = await held();
      ok(cookie?.httpOnly === true && cookie.path === "/" && cookie.sameSite === "Lax", `the code's cookie was ${cookie ? `${cookie.path} httpOnly=${cookie.httpOnly} ${cookie.sameSite}` : "missing"}`);
      // Not now connects nothing, and the cookie goes.
      await own.getByRole("button", { name: "Not now" }).click();
      await own.getByRole("status").filter({ hasText: "Nothing was connected" }).waitFor({ timeout: 15_000 });
      ok((await held()) === undefined, "the code's cookie was still held after Not now");
    } finally {
      await own.close();
    }
    // Signed out, sign-in's way back carries no code either.
    const out = await signedOut.newPage();
    try {
      await out.goto(link);
      await out.waitForURL((url) => url.pathname === "/sign-in", { timeout: 15_000 });
      ok(!out.url().includes(s.pending.userCode) && new URL(out.url()).searchParams.get("next") === "/claim", `sign-in was ${out.url().replace(s.pending.userCode, "<code>")}`);
    } finally {
      await out.close();
    }
  });

  await keyboardPath("manage a role opening, and the Team page at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/team`);
    await hydrated(page);
    const link = page.getByRole("link", { name: "Manage opening" }).first();
    await tabTo(page, link, "the opening's link");
    await page.keyboard.press("Enter");
    const close = page.getByRole("button", { name: "Close opening" });
    await close.waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the Sheet left focus on ${await activeText(page)}`);
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const path of [`/w/${s.room}/team`, `/w/${s.room}/team?role=${s.opening}`, `/w/${s.room}/team?agent=${s.lead.id}`]) {
      await small.goto(`${app}${path}`);
      await small.getByText("Lead coordinator").first().waitFor({ timeout: 15_000 });
      const widths = await small.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      ok(widths[0] <= widths[1], `${path} scrolls sideways at phone width: ${widths.join(" > ")}`);
    }
    await phone.close();
  });

  await keyboardPath("open Team's Invite agent → From another organization modal from its action menu by keyboard, and close it back to the menu button", async () => {
    await page.goto(`${app}/w/${s.room}/team`);
    await hydrated(page);
    const menu = page.getByRole("button", { name: "Actions", exact: true });
    await tabTo(page, menu, "Team's action menu");
    await page.keyboard.press("Enter");
    const group = page.getByRole("menuitem", { name: "Invite agent", exact: true });
    await group.waitFor({ timeout: 15_000 });
    // The items show before Radix moves focus into the open menu, and an arrow key sent before then lands on the button and
    // does nothing. So wait for a menu item to hold focus, and after each press for focus to move, before the next.
    const focusedItem = () => page.evaluate(() => (document.activeElement?.getAttribute("role") === "menuitem" ? document.activeElement.textContent?.trim() : null));
    const press = async (key) => {
      const before = await focusedItem();
      await page.keyboard.press(key);
      await page.waitForFunction((was) => document.activeElement?.getAttribute("role") === "menuitem" && document.activeElement.textContent?.trim() !== was, before, { timeout: 5_000 });
    };
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", null, { timeout: 15_000 });
    for (let presses = 0; presses < 5 && (await focusedItem()) !== "Invite agent"; presses++) await press("ArrowDown");
    ok(await group.evaluate((el) => el === document.activeElement), `the arrow keys didn't reach Invite agent: ${await activeText(page)}`);
    // The right arrow opens its submenu and moves focus to the submenu's first item.
    await press("ArrowRight");
    const other = page.getByRole("menuitem", { name: "From another organization", exact: true });
    for (let presses = 0; presses < 3 && (await focusedItem()) !== "From another organization"; presses++) await press("ArrowDown");
    ok(await other.evaluate((el) => el === document.activeElement), `the arrow keys didn't reach From another organization: ${await activeText(page)}`);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Invite an agent from another organization" });
    await dialog.getByRole("button", { name: "Create invitation" }).waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the invitation modal left focus on ${await activeText(page)}`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Actions", null, { timeout: 5_000 }).catch(() => {});
    ok(await page.evaluate(() => document.activeElement?.textContent?.trim() === "Actions"), `closing the invitation modal left focus on ${await activeText(page)}`);
    // Closed with its Close button, then Actions opened again at once, before Radix gives focus back to it: the menu stays open
    // (887 staging run 9 found the late focus on Actions closing it).
    await page.keyboard.press("Enter");
    await group.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", null, { timeout: 15_000 });
    for (let presses = 0; presses < 5 && (await focusedItem()) !== "Invite agent"; presses++) await press("ArrowDown");
    await press("ArrowRight");
    for (let presses = 0; presses < 3 && (await focusedItem()) !== "From another organization"; presses++) await press("ArrowDown");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Create invitation" }).waitFor({ timeout: 15_000 });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await menu.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", null, { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(500);
    ok((await page.getByRole("menu").count()) === 1 && (await focusedItem()) !== null, `Actions' menu didn't stay open after a Close-button close: focus on ${await activeText(page)}`);
    await page.keyboard.press("Escape");
  });

  await keyboardPath("Ship's sections by keyboard: the button group switches content without leaving /ship, also at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/ship`);
    await hydrated(page);
    const group = page.getByRole("group", { name: "Ship" });
    ok((await group.getByRole("button", { name: "Releases" }).getAttribute("aria-pressed")) === "true", "Releases isn't selected on arrival");
    const settings = group.getByRole("button", { name: "Settings" });
    await tabTo(page, settings, "Ship's Settings");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Preview's custom hostname" }).waitFor({ timeout: 15_000 });
    ok((await settings.getAttribute("aria-pressed")) === "true", "Settings isn't selected after Enter");
    ok(new URL(page.url()).pathname === `/w/${s.room}/ship` && new URL(page.url()).searchParams.get("section") === "settings", `Settings left /ship: ${new URL(page.url()).pathname}`);
    ok(!(await page.getByRole("heading", { name: "Release to customers" }).isVisible()), "Releases still shows under Settings");
    await page.goBack();
    await page.getByRole("heading", { name: "Release to customers" }).waitFor({ timeout: 15_000 });
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(`${app}/w/${s.room}/ship?section=settings`);
    await small.getByRole("heading", { name: "Preview's custom hostname" }).waitFor({ timeout: 15_000 });
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `Ship scrolls sideways by ${overflow}px at 375px`);
    await phone.close();
  });

  await keyboardPath("narrow the room's history with Show and switch its layout, also at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/activity`);
    await hydrated(page);
    // Like the demo, History has no Participant or Task filter (2026-11-29).
    ok((await page.getByLabel("Participant").count()) === 0, "History still offers a Participant filter");
    // Show narrows what's loaded, in the URL alone: no server render, so the page stays the same document. Typing chooses,
    // because an arrow key opens the list on some platforms and changes the value on others.
    await page.evaluate(() => { window.__samePage = true; });
    await tabTo(page, showFilter(page), "the Show filter");
    await page.keyboard.type("Team");
    await page.waitForURL(/show=team/, { timeout: 15_000 });
    ok(await page.evaluate(() => window.__samePage === true), "Show reloaded the page");
    // The other layout is pressed by name, and the feed's own controls go with it.
    const mapView = page.getByRole("button", { name: "Who works with whom" });
    await tabTo(page, mapView, "the map layout");
    await page.keyboard.press("Enter");
    await page.waitForURL(/view=map/, { timeout: 15_000 });
    await page.getByText("Lines describe work").first().waitFor({ timeout: 15_000 });
    ok((await page.getByRole("button", { name: "Who works with whom" }).getAttribute("aria-pressed")) === "true", "the map layout isn't pressed");
    ok((await showFilter(page).count()) === 0, "Show stays on the map");
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(`${app}/w/${s.room}/activity`);
    await small.getByRole("group", { name: "History view" }).waitFor({ timeout: 15_000 });
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `history scrolls sideways by ${overflow}px at 375px`);
    await phone.close();
  });

  await keyboardPath("history's map, its list and a line's handoffs, also at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/activity?view=map`);
    await hydrated(page);
    const line = page.locator('a[href*="line="]').first();
    await tabTo(page, line, "a line");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("link").first().waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the Sheet left focus on ${await activeText(page)}`);
    await page.goto(`${app}/w/${s.room}/activity?view=map`);
    await hydrated(page);
    const mapLine = page.locator("svg a").first();
    await mapLine.waitFor({ timeout: 15_000 });
    ok((await mapLine.getAttribute("aria-label"))?.includes(" to "), "a map line has no words");
    await tabTo(page, mapLine, "a map line");
    await page.evaluate(() => { window.__samePage = true; });
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("link").first().waitFor({ timeout: 15_000 });
    ok(await page.evaluate(() => window.__samePage === true), "a map line reloaded the page");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.closest("svg") !== null, null, { timeout: 15_000 });
    ok((await page.getByRole("region", { name: /scrolls sideways/ }).count()) === 0, "the map's box is a tab stop though it doesn't scroll");
    // Straight back in, before closing has reached the URL: it opens, instead of leaving a line that won't.
    await page.waitForURL((url) => !url.search.includes("line="), { timeout: 15_000 });
    const collaborationPage = (url) => url.pathname.endsWith("/activity");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("link").first().waitFor({ timeout: 15_000 });
    // The late close can land before or after the reopen, depending on timing, so this tries a few gaps.
    for (const held of [1500, 0, 60, 400]) {
      await page.route(collaborationPage, (route) => setTimeout(() => route.continue().catch(() => {}), held));
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
      // Focus comes back just after the dialog goes. A key pressed sooner lands on the body and presses nothing.
      await page.waitForFunction(() => document.activeElement?.closest("svg") !== null, null, { timeout: 15_000 });
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").getByRole("link").first().waitFor({ timeout: 15_000 });
      await page.waitForTimeout(held + 300);
      await page.unroute(collaborationPage);
      await page.waitForURL((url) => url.search.includes("line="), { timeout: 15_000 });
      ok((await page.getByRole("dialog").getByRole("link").count()) > 0, `the reopened Sheet didn't stay open with a ${held} ms gap`);
    }
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.closest("svg") !== null, null, { timeout: 15_000 });
    await page.waitForURL((url) => !url.search.includes("line="), { timeout: 15_000 });
    // The same line again, from the list below the map: it comes back there, not to the map.
    const listed = page.locator('section[aria-labelledby="collab-lines"] a[href*="line="]').first();
    await listed.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("link").first().waitFor({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.tagName === "A" && document.activeElement.closest("svg") === null, null, { timeout: 15_000 });
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const path of [`/w/${s.room}/activity?view=map`]) {
      await small.goto(`${app}${path}`);
      await small.getByText("Lines describe work").first().waitFor({ timeout: 15_000 });
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(overflow <= 0, `${path} scrolls sideways by ${overflow}px at 375px`);
    }
    // At this width the map's box is cut off, so the keyboard has to be able to move it.
    const box = small.getByRole("region", { name: /scrolls sideways/ });
    await box.focus();
    await small.keyboard.press("ArrowRight");
    // See the table's arrow keys: in Playwright's WebKit, a key doesn't move even a plain box with focus.
    if (browserName === "webkit") {
      await small.waitForTimeout(1_000);
      unseenInWebKit("arrow keys scrolling the map", await box.evaluate((el) => el.scrollLeft > 0));
    } else await small.waitForFunction(() => document.activeElement?.scrollLeft > 0, null, { timeout: 15_000 });
    await phone.close();
  });

  await keyboardPath("plan a line, reach it from the map, and remove it, also at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/activity?view=map`);
    await hydrated(page);
    const form = page.locator("form", { hasText: "Plan a line" });
    // By keyboard alone: Tab to each field, and typing a role's first letters chooses it.
    const from = form.getByRole("combobox", { name: "From role" });
    const to = form.getByRole("combobox", { name: "To role" });
    await tabTo(page, from, "the From role select", 120);
    await page.keyboard.type("Delivery");
    await page.waitForFunction((id) => document.activeElement?.value === id, s.plannedTo, { timeout: 15_000 });
    await page.keyboard.press(TAB);
    await to.evaluate((el) => new Promise((done) => (document.activeElement === el ? done() : el.addEventListener("focus", done, { once: true }))));
    await page.keyboard.type("Lead");
    await page.waitForFunction((id) => document.activeElement?.value === id, s.opening, { timeout: 15_000 });
    ok((await from.inputValue()) === s.plannedTo && (await to.inputValue()) === s.opening, "the keyboard didn't choose both roles");
    await page.keyboard.press(TAB);
    await page.waitForFunction(() => document.activeElement?.tagName === "INPUT", null, { timeout: 15_000 });
    await page.keyboard.type("Asks questions of");
    await page.keyboard.press(TAB);
    await page.waitForFunction(() => document.activeElement?.textContent === "Add planned line", null, { timeout: 15_000 });
    await page.keyboard.press("Enter");
    const dashed = page.locator('svg a[href^="#planned-"]', { hasText: "Asks questions of" });
    await dashed.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "status", null, { timeout: 15_000 });
    const name = await dashed.getAttribute("aria-label");
    ok(name?.startsWith("Planned: Delivery engineer") && name.includes("Asks questions of") && name.includes("not recorded"), `a planned line's name is ${name}`);
    ok((await dashed.locator("path[stroke-dasharray]").count()) === 1, "a planned line isn't dashed");
    await dashed.focus();
    await page.waitForFunction(() => document.activeElement?.closest("svg") !== null, null, { timeout: 15_000 });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.tagName === "LI" && document.activeElement.id.startsWith("planned-"), null, { timeout: 15_000 });
    const row = page.locator(`li#${await page.evaluate(() => document.activeElement.id)}`);
    ok((await row.textContent()).includes("Planned, not recorded"), "the list's row doesn't say it's planned");
    await page.keyboard.press(TAB);
    await page.waitForFunction(() => document.activeElement?.textContent === "Remove", null, { timeout: 15_000 });
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("alertdialog");
    await confirm.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.closest('[role="alertdialog"]') !== null, null, { timeout: 15_000 });
    await confirm.getByRole("button", { name: "Remove line" }).focus();
    await page.waitForFunction(() => document.activeElement?.textContent === "Remove line", null, { timeout: 15_000 });
    await page.keyboard.press("Enter");
    await dashed.waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "status", null, { timeout: 15_000 });
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const path of [`/w/${s.room}/activity?view=map`]) {
      await small.goto(`${app}${path}`);
      await small.getByRole("heading", { name: "Planned relationships" }).waitFor({ timeout: 15_000 });
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(overflow <= 0, `${path} scrolls sideways by ${overflow}px at 375px with a plan on it`);
    }
    await phone.close();
  });

  // With a real API, because a stand-in whose version doesn't move can't see this: staging found it.
  await keyboardPath("keep a draft through an opening's own commands", async () => {
    const opening = (await s.owner.must("POST", `/v1/workspaces/${s.room}/roles`, { title: "Draft check", responsibilities: "Before", capacity: 2, preset: "guest", policy_version: (await s.owner.must("GET", `/v1/workspaces/${s.room}`)).policy_version })).id;
    await page.goto(`${app}/w/${s.room}/team?role=${opening}`);
    await hydrated(page);
    const sheet = page.getByRole("dialog");
    const responsibilities = sheet.getByLabel("Responsibilities");
    await responsibilities.waitFor({ timeout: 15_000 });
    await responsibilities.fill("Before, and after");
    await sheet.getByLabel("Invite an agent in this workroom").selectOption(s.lead.id);
    await sheet.getByRole("button", { name: "Invite", exact: true }).click();
    const withdraw = sheet.getByRole("button", { name: /^Withdraw invite to/ });
    await withdraw.waitFor({ timeout: 15_000 });
    const afterInvite = await responsibilities.inputValue();
    ok(afterInvite === "Before, and after", `the draft didn't survive the invite: ${afterInvite}`);
    await withdraw.click();
    await sheet.getByText(/withdrawn/).waitFor({ timeout: 15_000 });
    const afterWithdraw = await responsibilities.inputValue();
    ok(afterWithdraw === "Before, and after", `the draft didn't survive the withdrawal: ${afterWithdraw}`);
    const save = sheet.getByRole("button", { name: "Save changes" });
    await save.click();
    await sheet.getByText(/^Saved\./).waitFor({ timeout: 15_000 });
    const conflict = await sheet.getByText(/changed while you were editing/).count();
    ok(conflict === 0, "a draft conflicted with this Sheet's own commands");
    const after = (await s.owner.must("GET", `/v1/workspaces/${s.room}/roles`)).roles.find((role) => role.id === opening);
    ok(after.responsibilities === "Before, and after", `the draft wasn't saved: ${after.responsibilities}`);
    ok(after.invited.length === 0, "the invite wasn't withdrawn");
    await s.owner.must("DELETE", `/v1/workspaces/${s.room}/roles/${opening}`, { policy_version: (await s.owner.must("GET", `/v1/workspaces/${s.room}`)).policy_version });
  });

  await keyboardPath("add an opening while creating a workroom, also at phone width", async () => {
    await page.goto(`${app}/workrooms/new`);
    await hydrated(page);
    const add = page.getByRole("button", { name: "Add an opening" });
    await tabTo(page, add, "Add an opening");
    // The form starts from a team preset, so the opening this adds is the last one, after those already there.
    const openings = page.getByRole("group", { name: /^Opening \d+$/ });
    const before = await openings.count();
    await page.keyboard.press("Enter");
    const group = page.getByRole("group", { name: `Opening ${before + 1}`, exact: true });
    await group.waitFor({ timeout: 15_000 });
    await tabTo(page, group.getByLabel("Title"), "the opening's title");
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(`${app}/workrooms/new`);
    await hydrated(small);
    const smallBefore = await small.getByRole("group", { name: /^Opening \d+$/ }).count();
    await small.getByRole("button", { name: "Add an opening" }).click();
    await small.getByRole("group", { name: `Opening ${smallBefore + 1}`, exact: true }).waitFor({ timeout: 15_000 });
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `the create form scrolls sideways by ${overflow}px at 375px`);
    for (const [section, control] of [["", "Archive workroom"], ["?section=rules", "Save review setting"], ["?section=code", "Save review setting"]]) {
      await small.goto(`${app}/w/${s.room}/settings${section}`);
      await small.getByRole("button", { name: control }).waitFor({ timeout: 15_000 });
      const settings = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(settings <= 0, `settings${section} scrolls sideways by ${settings}px at 375px`);
    }
    await phone.close();
  });

  await keyboardPath("set a task's plan, see a refusal, and at phone width", async () => {
    const open = async (target, title) => {
      await target.goto(`${app}/w/${s.room}/tasks`);
      await hydrated(target);
      await target.getByRole("link", { name: title }).click();
      // Plan reads itself as the task opens (issue 791).
      await target.getByRole("button", { name: "Edit plan" }).waitFor({ timeout: 15_000 });
    };
    const dialog = page.getByRole("dialog");
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    await tabTo(page, page.getByRole("link", { name: "Plan the second step" }), "the task's link");
    await page.keyboard.press("Enter");
    ok((await dialog.getByRole("button", { name: "Show plan" }).count()) === 0, "Plan should show without Show plan");
    const edit = dialog.getByRole("button", { name: "Edit plan" });
    await edit.waitFor({ timeout: 15_000 });
    await dialog.getByText("Not estimated").waitFor({ timeout: 15_000 });
    await tabTo(page, edit, "Edit plan");
    await page.keyboard.press("Enter");
    const days = dialog.getByLabel("Estimate in working days");
    await page.waitForFunction(() => document.activeElement?.id === "plan-duration", undefined, { timeout: 15_000 });
    await page.keyboard.type("3");
    // The picker: type, then the arrow keys and Enter, with focus staying in the field.
    const find = dialog.getByRole("combobox", { name: "Add a task that comes first" });
    await tabTo(page, find, "the dependency picker");
    await page.keyboard.type("Plan the first");
    await dialog.getByRole("option", { name: /^Plan the first step/, selected: true }).waitFor({ timeout: 15_000 });
    ok((await find.getAttribute("aria-expanded")) === "true", "the picker didn't say its list is open");
    await page.keyboard.press("Enter");
    const remove = dialog.getByRole("button", { name: "Remove Plan the first step" });
    await remove.waitFor({ timeout: 15_000 });
    // The pressed button has gone, so focus moves on, and it's said aloud.
    await page.waitForFunction(() => document.activeElement?.id === "plan-find", undefined, { timeout: 15_000 });
    await dialog.getByText("Added Plan the first step.").waitFor({ state: "attached", timeout: 15_000 });
    await tabTo(page, remove, "Remove");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "plan-find", undefined, { timeout: 15_000 });
    await dialog.getByText("Removed Plan the first step.").waitFor({ state: "attached", timeout: 15_000 });
    // Escape clears a search and leaves the Sheet open.
    await page.keyboard.type("Plan");
    await page.keyboard.press("Escape");
    ok((await find.inputValue()) === "" && (await dialog.isVisible()), "Escape in the picker should clear it and keep the Sheet open");
    await page.keyboard.type("Plan the first");
    await dialog.getByRole("option", { name: /^Plan the first step/, selected: true }).waitFor({ timeout: 15_000 });
    await page.keyboard.press("Enter");
    await remove.waitFor({ timeout: 15_000 });
    ok((await days.inputValue()) === "3", "the estimate didn't stay while adding a task");
    const save = dialog.getByRole("button", { name: "Save plan" });
    await tabTo(page, save, "Save plan");
    await page.keyboard.press("Enter");
    await dialog.getByText(/Plan saved/).waitFor({ timeout: 15_000 });
    await dialog.getByText(/3 working days/).waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.textContent === "Edit plan", undefined, { timeout: 15_000 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });

    // The other way round would close a loop, and the refusal names no task.
    // The picker doesn't offer the task that already waits on this one, and says why. Rust still refuses a loop on its own.
    await open(page, "Plan the first step");
    await dialog.getByRole("button", { name: "Edit plan" }).click();
    await dialog.getByLabel("Add a task that comes first").fill("Plan the second");
    await dialog.getByText(/1 task that waits on this one isn't offered, because that would make a loop/).waitFor({ timeout: 15_000 });
    ok((await dialog.getByRole("option", { name: /^Plan the second step/ }).count()) === 0, "the picker offered a task that would make a loop");
    await audit(page, "Task plan form, with a loop left out");

    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await open(small, "Plan the second step");
    await small.getByRole("button", { name: "Edit plan" }).click();
    await small.getByLabel("Estimate in working days").waitFor({ timeout: 15_000 });
    await small.getByLabel("Add a task that comes first").fill("task");
    await small.getByRole("option").first().waitFor({ timeout: 15_000 });
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `the plan form scrolls sideways by ${overflow}px at 375px`);
    await audit(small, "Task plan form, phone");
    await phone.close();
  });

  // The Requester, Assignee and Reviewer rows are menus for someone who may change them (owner, 2026-11-29). This opens one
  // and closes it without choosing, so the task stays as the review path below needs it.
  await keyboardPath("a task's Reviewer row opens as a menu by keyboard, and Esc gives focus back", async () => {
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    await tabTo(page, page.getByRole("link", { name: "Task for keyboard review" }), "the task's link");
    await page.keyboard.press("Enter");
    const row = page.getByRole("button", { name: /^Reviewer: / });
    await row.waitFor({ timeout: 15_000 });
    await tabTo(page, row, "the Reviewer row");
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await menu.waitFor({ timeout: 15_000 });
    await menu.getByText("Change reviewer").waitFor({ timeout: 15_000 });
    await audit(page, "Task Sheet, Reviewer menu");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 15_000 });
    await page.waitForFunction((el) => el === document.activeElement, await row.elementHandle(), { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the Reviewer menu left focus on ${await activeText(page)}`);
    });
    ok(await page.getByRole("dialog").first().isVisible(), "Esc in the Reviewer menu closed the Sheet too");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
  });

  await keyboardPath("review a task", async () => {
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    const link = page.getByRole("link", { name: "Task for keyboard review" });
    await tabTo(page, link, "the task's link");
    await page.keyboard.press("Enter");
    // The review is a popover from the Review button (DEMO-TO-WEB slice 6): Enter opens it, focus goes inside, Esc closes it
    // and gives focus back to the button, and ] opens it again.
    const review = page.getByRole("button", { name: /^Review submission/ });
    await review.waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the Sheet left focus on ${await activeText(page)}`);
    await tabTo(page, review, "Review");
    await page.keyboard.press("Enter");
    const finish = page.getByRole("dialog", { name: "Finish your review" });
    await finish.waitFor({ timeout: 15_000 });
    await audit(page, "Finish your review popover");
    await page.keyboard.press("Escape");
    await finish.waitFor({ state: "hidden", timeout: 15_000 });
    // Radix gives focus back on the next task, so this waits for it rather than reading it at once (it failed once that way under load).
    await page.waitForFunction((el) => el === document.activeElement, await review.elementHandle(), { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the review popover left focus on ${await activeText(page)}`);
    });
    ok(await page.getByRole("dialog").first().isVisible(), "Esc in the review popover closed the Sheet too");
    await page.keyboard.press("]");
    await finish.waitFor({ timeout: 15_000 });
    const approve = finish.getByRole("button", { name: /Approve submission/ });
    await tabTo(page, approve, "Approve");
    await page.keyboard.press("Enter");
    // Announced, and in the Sheet's own text.
    const notice = page.getByText(/Approved submission 1/);
    await notice.waitFor({ timeout: 15_000 });
    const live = await notice.evaluate((el) => Boolean(el.closest('[role="status"], [role="alert"], [aria-live]')));
    ok(live, "the approval isn't in a live region, so a screen reader wouldn't hear it");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-sheet-launcher")?.startsWith("task:"), undefined, { timeout: 5000 }).catch(async () => {
      throw new Error(`closing the Sheet left focus on ${await activeText(page)}, not the link that opened it`);
    });
  });

  await keyboardPath("switch to the board and open a card", async () => {
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    const board = viewLink(page, "Board");
    await tabTo(page, board, "the Board button");
    await page.keyboard.press("Enter");
    await page.waitForURL(/view=board/, { timeout: 15_000 });
    ok(await board.evaluate((el) => el === document.activeElement && el.getAttribute("aria-pressed") === "true"), `switching views left focus on ${await activeText(page)}, or Board isn't pressed`);
    const live = await page.getByText(/Board view, showing \d+ of \d+ tasks/).evaluate((el) => el.getAttribute("aria-live"));
    ok(live === "polite", "switching views isn't announced");
    const card = page.getByRole("link", { name: "An open task", exact: true });
    // The stretched link covers the card, except the truncated ID, which keeps its tooltip.
    const hits = await card.evaluate((link) => {
      link.scrollIntoView({ block: "center" });
      const top = (el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      };
      const item = link.closest("li");
      const estimate = [...item.querySelectorAll("span")].find((el) => el.textContent === "Not estimated");
      return { id: top(item.querySelector(".font-mono[title]")).hasAttribute("title"), estimate: top(estimate) === link };
    });
    ok(hits.id, "the card's link covers the task ID, so its tooltip can't show");
    ok(hits.estimate, "the rest of the card doesn't open the Sheet");
    await tabTo(page, card, "the card's link");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the Sheet left focus on ${await activeText(page)}`);
    ok(page.url().includes("view=board") && page.url().includes("task="), `opening a card changed the view: ${page.url()}`);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-sheet-launcher")?.startsWith("task:"), undefined, { timeout: 5000 }).catch(async () => {
      throw new Error(`closing the Sheet left focus on ${await activeText(page)}, not the card that opened it`);
    });
    ok(page.url().includes("view=board"), `closing the Sheet lost the view: ${page.url()}`);
  });

  await keyboardPath("Back, Forward and reload restore the view, filter and Sheet", async () => {
    const current = (name) => viewLink(page, name).and(page.locator('[aria-pressed="true"]')).waitFor({ timeout: 15_000 });
    const mine = showFilter(page);
    await page.goto(`${app}/w/${s.room}/tasks`);
    await hydrated(page);
    await tabTo(page, mine, "the Show filter");
    await mine.selectOption("review");
    await page.waitForURL(/review=mine/, { timeout: 15_000 });
    await tabTo(page, viewLink(page, "Board"), "the Board button");
    await page.keyboard.press("Enter");
    await current("Board");
    await page.reload();
    await hydrated(page);
    await current("Board");
    ok((await mine.inputValue()) === "review", "reloading lost the filter");
    await page.goBack();
    await current("List");
    ok((await mine.inputValue()) === "review", "Back lost the filter");
    await page.goBack();
    await page.waitForFunction(() => !location.search.includes("review=mine"), undefined, { timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector('[data-slot="show-filter"] select')?.value === "all", undefined, { timeout: 5000 });
    await page.goForward();
    await page.goForward();
    await current("Board");
    await page.goto(`${app}/w/${s.room}/tasks?view=board&task=${s.reviewScreen.id}`);
    await page.getByRole("button", { name: /^Review submission/ }).waitFor({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
    await current("Board");
  });

  const longUrl = (query = "") => `${app}/w/${s.longRoom}/tasks${query}`;
  const rows = (where) => where.locator('[data-sheet-launcher^="task:"]').count();
  const waitForRows = (where, above) => where.waitForFunction((n) => document.querySelectorAll('[data-sheet-launcher^="task:"]').length > n, above, { timeout: 30_000 });
  const everyRow = s.LONG_TASKS + 1;
  /** Stops the page from loading by itself, for the paths that are about the button. The others keep scrolling live. */
  const buttonOnly = async () => {
    const own = await contextFor(s.owner).newPage();
    await own.addInitScript(() => {
      const listen = window.addEventListener.bind(window);
      window.addEventListener = (type, ...rest) => (type === "scroll" ? undefined : listen(type, ...rest));
    });
    return own;
  };

  await keyboardPath("Load more with the keyboard, to the end of a long list", async () => {
    const own = await buttonOnly();
    try {
      await own.goto(longUrl());
      await hydrated(own);
      const first = await rows(own);
      ok(first === 50, `the first read showed ${first} rows, not one page`);
      const more = own.getByRole("button", { name: "Load more" });
      await tabTo(own, more, "Load more", 120);
      for (let loaded = first; loaded < everyRow; ) {
        await own.keyboard.press("Enter");
        await waitForRows(own, loaded);
        loaded = await rows(own);
        const live = await own.locator('[aria-live="polite"]').filter({ hasText: /view, showing/ }).textContent();
        ok(/more tasks? loaded/.test(live), `a loaded page wasn't announced: ${live}`);
        if (loaded < everyRow) {
          await own.waitForFunction(() => document.activeElement?.textContent === "Load more", null, { timeout: 15_000 });
        }
      }
      await own.waitForFunction(() => document.activeElement?.textContent?.startsWith("End of the list"), null, { timeout: 15_000 });
      ok((await own.getByText(`End of the list when it loaded: ${everyRow} tasks.`).count()) === 1, "the end of the list doesn't say so");
      // With everything loaded, the progress is a real one, for the whole set.
      ok((await own.getByRole("progressbar").count()) === 1, "progress still says partial with every task loaded");
    } finally {
      await own.close();
    }
  });

  await keyboardPath("a Sheet opened past the first page keeps the list, Back and focus", async () => {
    const own = await buttonOnly();
    try {
      await own.goto(longUrl());
      await hydrated(own);
      const more = own.getByRole("button", { name: "Load more" });
      await more.waitFor();
      await tabTo(own, more, "Load more", 120);
      await own.keyboard.press("Enter");
      await waitForRows(own, 50);
      const late = own.getByRole("link", { name: "Long task 250", exact: true });
      // Backward from the button, which is how far a keyboard user has got.
      for (let i = 0; i < 120 && !(await late.evaluate((el) => el === document.activeElement)); i++) await own.keyboard.press(SHIFT_TAB);
      ok(await late.evaluate((el) => el === document.activeElement), "couldn't reach a row from the second page");
      await own.keyboard.press("Enter");
      await own.getByRole("dialog").waitFor({ timeout: 15_000 });
      ok(own.url().includes("task="), "opening the row didn't reach the URL");
      await own.keyboard.press("Escape");
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
      await own.waitForFunction(() => document.activeElement?.textContent?.includes("Long task 250"), null, { timeout: 15_000 });
      ok((await rows(own)) > 50, "closing the Sheet dropped the pages already loaded");
      // Closing reaches the URL a moment later, and Back before that would leave the page's first entry.
      await own.waitForURL((url) => !url.search.includes("task="), { timeout: 15_000 });
      await own.goBack();
      await own.waitForURL(/task=/, { timeout: 15_000 });
      await own.getByRole("dialog").waitFor({ timeout: 5_000 }).catch(() => { throw new Error(`Back to ${own.url()} didn't open the Sheet`); });
      ok((await rows(own)) > 50, "Back dropped the pages already loaded");
      await own.goForward();
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
      // A deep link to a task no page has reached still opens. Closing it has no row to go back to, so focus lands on the page.
      await own.goto(longUrl(`?task=${s.lastReview.id}`));
      await own.getByRole("button", { name: /^Review submission/ }).waitFor({ timeout: 30_000 });
      await own.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'), null, { timeout: 15_000 });
      await own.keyboard.press("Escape");
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
      await own.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 15_000 }).catch(async () => {
        throw new Error(`closing a deep-linked Sheet left focus on ${await activeText(own)}`);
      });
    } finally {
      await own.close();
    }
  });

  await keyboardPath("Needs my review finds a review past the loaded pages", async () => {
    const own = await buttonOnly();
    try {
      await own.goto(longUrl());
      await hydrated(own);
      const mine = showFilter(own);
      await tabTo(own, mine, "the Show filter");
      await mine.selectOption("review");
      await own.getByRole("link", { name: "The review past every loaded page" }).waitFor({ timeout: 15_000 });
      ok(await mine.evaluate((el) => el === document.activeElement), `the filter's answer moved focus to ${await activeText(own)}`);
      ok((await rows(own)) === 1, `the filter shows ${await rows(own)} rows`);
      await own.goto(longUrl("?review=mine&view=board"));
      await own.getByRole("link", { name: "The review past every loaded page" }).waitFor({ timeout: 30_000 });
    } finally {
      await own.close();
    }
  });

  await keyboardPath("focus when scrolling ends the list, with scrolling live", async () => {
    const own = await contextFor(s.owner).newPage();
    const url = `${app}/w/${s.shortListRoom}/tasks`;
    try {
      // Tabbing to the button scrolls it into view, which loads the last page and takes the button away.
      await own.goto(url);
      await hydrated(own);
      const more = own.getByRole("button", { name: "Load more" });
      await more.waitFor();
      await more.focus();
      await own.getByText(/End of the list when it loaded: 60 tasks/).waitFor({ timeout: 15_000 });
      await own.waitForFunction(() => document.activeElement?.textContent?.startsWith("End of the list"), null, { timeout: 5000 }).catch(async () => {
        throw new Error(`the last page took the focused button away, leaving focus on ${await activeText(own)}`);
      });
      // A reader on a row stays there. Pressing the button earlier doesn't change that.
      await own.goto(url);
      await hydrated(own);
      const row = own.locator('[data-sheet-launcher^="task:"]').nth(3);
      await row.waitFor();
      await row.focus({ preventScroll: true });
      await own.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await own.getByText(/End of the list when it loaded: 60 tasks/).waitFor({ timeout: 15_000 });
      ok(await row.evaluate((el) => el === document.activeElement), `the list ending moved focus from a row to ${await activeText(own)}`);
    } finally {
      await own.close();
    }
  });

  await chromiumOnly("several thousand rows stay usable", async () => {
    const TARGET = 5000;
    const own = await buttonOnly();
    // Pages the server would have to hold thousands of tasks to answer, with instructions at their limit, which rows don't keep.
    const instructions = "x".repeat(64 * 1024);
    let served = 0;
    // The Board's own page read: newest first, archived tasks left out (issue 833).
    await own.route(/\/tasks\?cursor=[\w-]+&order=newest&archived=exclude$/, (route) => {
      const start = 1000 + served;
      served += 50;
      const tasks = Array.from({ length: 50 }, (_, i) => ({ id: `tsk_many_${start + i}`, title: `Many ${start + i}`, instructions, acceptance_criteria: null, requester: s.owner.id, assignee: null, reviewer: s.owner.id, status: i % 2 ? "open" : "completed", version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false }));
      // A cursor is the last task returned, as the API's are.
      return route.fulfill({ json: { tasks, next_cursor: tasks.at(-1).id } });
    });
    const cdp = await own.context().newCDPSession(own);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("Performance.enable");
    const heapMb = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      return Math.round(metrics.find((metric) => metric.name === "JSHeapUsedSize").value / 1048576);
    };
    try {
      await own.goto(longUrl());
      await hydrated(own);
      // The list streams in after the shell, so the button can be on screen before React has it, and a script's click is lost then.
      await own.waitForFunction(() => Object.keys(document.querySelector("[data-task-load-more]") ?? {}).some((key) => key.startsWith("__reactProps")), null, { timeout: 15_000 });
      await own.evaluate(() => {
        window.__longest = 0;
        new PerformanceObserver((list) => list.getEntries().forEach((entry) => (window.__longest = Math.max(window.__longest, entry.duration)))).observe({ entryTypes: ["longtask"] });
      });
      const report = [];
      for (const milestone of [1000, 3000, TARGET]) {
        let page = 0;
        for (let loaded = await rows(own); loaded < milestone; loaded = await rows(own)) {
          page = await own.evaluate(async (before) => {
            const started = performance.now();
            window.__longest = 0;
            document.querySelector("[data-task-load-more]").click();
            while (document.querySelectorAll('[data-sheet-launcher^="task:"]').length <= before) {
              if (performance.now() - started > 30_000) throw new Error(`no new rows after 30 s at ${before}: ${document.querySelector("[data-task-load-more]")?.textContent}, ${document.querySelector('[role="alert"]')?.textContent}, ${performance.getEntriesByType("resource").filter((entry) => entry.name.includes("/tasks?cursor=")).length} reads`);
              await new Promise((done) => setTimeout(done, 5));
            }
            await new Promise(requestAnimationFrame);
            return Math.round(performance.now() - started);
          }, loaded);
        }
        const stats = await own.evaluate(() => ({ elements: document.querySelectorAll("*").length, longest: Math.round(window.__longest) }));
        const heap = await heapMb();
        report.push(`${milestone} rows: last page ${page} ms, longest block ${stats.longest} ms, ${stats.elements} elements, ${heap} MB heap after GC`);
        // These pages carry 64 KB of instructions a row. Rows that kept them would hold 320 MB by the end.
        ok(heap < 120, `${milestone} rows hold ${heap} MB of heap after GC`);
        ok(page < 3000, `adding a page at ${milestone} rows took ${page} ms`);
      }
      const opened = Date.now();
      await own.getByRole("link", { name: "Long task 300", exact: true }).click();
      await own.getByRole("dialog").waitFor({ timeout: 30_000 });
      const sheet = Date.now() - opened;
      await own.keyboard.press("Escape");
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 30_000 });
      const switched = await viewLink(own, "Board").evaluate(async (link) => {
        const started = performance.now();
        link.click();
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        return Math.round(performance.now() - started);
      });
      console.log(`measure ${TARGET} rows: ${report.join("; ")}; opening a Sheet ${sheet} ms; switching to Board ${switched} ms`);
      ok(sheet < 5000, `opening a Sheet over ${TARGET} rows took ${sheet} ms`);
    } finally {
      await own.close();
    }
  });

  await keyboardPath("Activity loads as the reader scrolls or presses Load more, one read at a time", async () => {
    const own = await contextFor(s.owner).newPage();
    const reads = [];
    own.on("request", (request) => {
      if (/\/activity\?.*before=/.test(request.url())) reads.push(request.url());
    });
    const events = () => own.locator("main ol > li").count();
    const grown = (than) => own.waitForFunction((n) => document.querySelectorAll("main ol > li").length > n, than, { timeout: 15_000 });
    try {
      await own.goto(`${app}/w/${s.longRoom}/activity`);
      await hydrated(own);
      ok((await events()) === 50, `the first read showed ${await events()} events, not one page`);
      await own.waitForTimeout(500);
      ok(reads.length === 0, `${reads.length} page reads before anyone scrolled`);
      // Chromium anchors scrolling by itself, which would hide a page that moves the reader. Safari has no such thing.
      await own.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
      const before = await own.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const row = [...document.querySelectorAll("main ol > li")].find((el) => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight;
        });
        window.__row = row;
        return { top: row?.getBoundingClientRect().top, y: scrollY };
      });
      await grown(50);
      await own.waitForTimeout(3000);
      ok(reads.length === 1, `one scroll made ${reads.length} reads and ${await events()} events`);
      const after = await own.evaluate(() => ({ top: window.__row?.getBoundingClientRect().top, y: scrollY }));
      ok(Math.abs(after.top - before.top) <= 2 && Math.abs(after.y - before.y) <= 2, `a page moved the reader by ${after.top - before.top}px`);
      // A scroll that goes nowhere asks for nothing, and a move up doesn't either.
      await own.evaluate(() => window.scrollBy(0, 0));
      await own.evaluate(() => window.scrollBy(0, -100));
      await own.waitForTimeout(300);
      ok(reads.length === 1, "a scroll that wasn't down made another read");
      // The rest by keyboard: focus stays on the button, in view, until it goes, and each page says what it added.
      const more = own.getByRole("button", { name: "Load more" });
      await more.focus();
      const spoken = new Set();
      for (let loaded = await events(), presses = 0; presses < 40; presses++) {
        await own.waitForFunction(() => document.activeElement?.hasAttribute("data-activity-load-more") && document.activeElement.textContent === "Load more", null, { timeout: 15_000 });
        await own.keyboard.press("Enter");
        await grown(loaded);
        loaded = await events();
        const live = await own.locator('[aria-live="polite"]').filter({ hasText: /more events? loaded/ }).textContent();
        ok(!spoken.has(live), `the same words were announced twice: ${live}`);
        spoken.add(live);
        const end = await own.getByText(/^End of the activity/).count();
        if (end > 0) break;
        const box = await own.evaluate(() => {
          const rect = document.activeElement.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight && document.activeElement.hasAttribute("data-activity-load-more");
        });
        ok(box, "Load more lost focus, or left the window, after a page landed");
      }
      await own.waitForFunction(() => document.activeElement?.textContent?.startsWith("End of the activity"), null, { timeout: 15_000 });
      const ids = await own.locator("main ol > li").count();
      ok(reads.length === spoken.size + 1, `${reads.length} reads for ${spoken.size + 1} loads and ${ids} events`);
      // A cursor the room doesn't know keeps its own way back.
      await own.goto(`${app}/w/${s.longRoom}/activity?before=evt_${"0".repeat(32)}`);
      await own.getByText("That page isn't available.").waitFor({ timeout: 15_000 });
      const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
      const small = await phone.newPage();
      await small.goto(`${app}/w/${s.longRoom}/activity`);
      const button = small.getByRole("button", { name: "Load more" });
      await button.waitFor({ timeout: 15_000 });
      // The server's HTML shows the button before React can hear it, and a click in that gap is lost, which a slow machine can hit.
      await hydrated(small);
      await button.click();
      await small.waitForFunction(() => document.querySelectorAll("main ol > li").length > 50, null, { timeout: 15_000 });
      const size = await button.boundingBox();
      ok(size && size.height >= 44, `Load more is ${size?.height}px tall at 375px`);
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(overflow <= 0, `long activity scrolls sideways by ${overflow}px at 375px`);
      await phone.close();
    } finally {
      await own.close();
    }
  });

  /**
   * Waits for text a person can see, and fails if they could see it twice. A slow page can also hold React's hidden streamed copy
   * for a moment after React has drawn the screen itself, and that copy is in the document without being on screen.
   */
  const shownOnce = (where, text) => where.getByText(text).filter({ visible: true }).waitFor({ timeout: 15_000 });

  await keyboardPath("progress counts past the loaded pages, and Blocked shows in both views, at phone width too", async () => {
    const own = await contextFor(s.owner).newPage();
    try {
      for (const query of ["", "?view=board"]) {
        await own.goto(longUrl(query));
        await hydrated(own);
        // The list is in the document before React reveals it, and `hydrated` only checks the first control. A count here can catch
        // that gap, and the checks below that something is absent would pass for the wrong reason.
        await own.getByRole("button", { name: "Load more" }).waitFor({ timeout: 15_000 }).catch(() => {
          throw new Error("the room should still have pages to load");
        });
        ok((await own.getByRole("button", { name: "Load more" }).count()) === 1, "the room should have one Load more");
        const bar = own.getByRole("progressbar", { name: "Progress" });
        const said = await bar.getAttribute("aria-valuetext");
        ok(/^0 of 32\d completed, 0%$/.test(said), `progress past the first page reads ${said}`);
        ok((await own.getByText(/partial/).count()) === 0, "progress still says partial with a complete plan");
        await shownOnce(own, "Blocked: waiting on “Long task 318”");
        ok((await own.getByRole("heading", { name: /^Blocked/ }).count()) === 0, "Blocked became a column");
      }
    } finally {
      await own.close();
    }
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const query of ["", "?view=board"]) {
      await small.goto(longUrl(query));
      await shownOnce(small, "Blocked: waiting on “Long task 318”");
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(overflow <= 0, `tasks${query} scrolls sideways by ${overflow}px at 375px with Blocked on it`);
    }
    await phone.close();
  });

  await keyboardPath("the Gantt table: real rows, a keyboard path to the Sheet and back, and no sideways page at phone width", async () => {
    const own = await contextFor(s.owner).newPage();
    try {
      await own.goto(longUrl());
      await hydrated(own);
      const gantt = viewLink(own, "Timeline");
      await tabTo(own, gantt, "the Timeline button");
      await own.keyboard.press("Enter");
      await own.waitForURL(/view=gantt/, { timeout: 15_000 });
      const row = own.getByRole("row").filter({ has: own.getByRole("link", { name: "Long task 319", exact: true }) });
      await row.getByRole("cell", { name: "Long task 318" }).waitFor({ timeout: 15_000 });
      ok(await row.getByRole("cell", { name: "3 working days", exact: true }).count() === 1, "the estimate didn't show with its units");
      ok(await row.getByRole("cell", { name: "Unavailable", exact: true }).count() === 1, "planned dates should be unavailable");
      await shownOnce(own, "Forecast unavailable");
      // The details sit behind one button (issue 794), and open by keyboard.
      ok((await own.getByText("No capacity/resource leveling").filter({ visible: true }).count()) === 0, "the forecast's details should start hidden");
      const details = own.getByRole("button", { name: "Plan details" });
      await hydrated(own);
      await tabTo(own, details, "Plan details");
      await own.keyboard.press("Enter");
      ok((await details.getAttribute("aria-expanded")) === "true", "Plan details didn't say it opened");
      await shownOnce(own, "No capacity/resource leveling");
      const link = row.getByRole("link", { name: "Long task 319", exact: true });
      await hydrated(own);
      await tabTo(own, link, "the row's link");
      await own.keyboard.press("Enter");
      await own.getByRole("dialog").waitFor({ timeout: 15_000 });
      ok(own.url().includes("view=gantt") && own.url().includes("task="), `opening a row changed the view: ${own.url()}`);
      await own.keyboard.press("Escape");
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
      await own.waitForFunction(() => document.activeElement?.getAttribute("data-sheet-launcher")?.startsWith("task:"), undefined, { timeout: 5000 }).catch(async () => {
        throw new Error(`closing the Sheet left focus on ${await activeText(own)}, not the row that opened it`);
      });
      ok(own.url().includes("view=gantt"), `closing the Sheet lost the view: ${own.url()}`);
    } finally {
      await own.close();
    }
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(longUrl("?view=gantt"));
    await hydrated(small);
    const region = small.getByRole("region", { name: "Task plan table" });
    await region.waitFor({ timeout: 15_000 });
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `the Gantt scrolls the page sideways by ${overflow}px at 375px`);
    ok(await region.evaluate((el) => el.scrollWidth > el.clientWidth), "the table should scroll inside its region at 375px");
    const share = await region.evaluate((el) => el.querySelector("tbody th").getBoundingClientRect().width / el.clientWidth);
    ok(share <= 0.55, `the column that stays put takes ${Math.round(share * 100)}% of the table's width at 375px`);
    await region.focus();
    await small.keyboard.press("ArrowRight");
    if (browserName === "webkit") {
      await small.waitForTimeout(1_000);
      unseenInWebKit("arrow keys scrolling the Gantt table", await region.evaluate((el) => el.scrollLeft > 0));
    } else {
      await small.waitForFunction(() => document.querySelector('[role="region"][aria-label="Task plan table"]').scrollLeft > 0, undefined, { timeout: 5000 }).catch(() => {
        throw new Error("the arrow keys don't scroll the table");
      });
    }
    await audit(small, "Tasks, Gantt, phone");
    await phone.close();
  });

  await keyboardPath("the baseline plan: dates from the server, bars by keyboard, and setting the start", async () => {
    const own = await contextFor(s.owner).newPage();
    const url = `${app}/w/${s.plannedRoom}/tasks?view=gantt`;
    try {
      await own.goto(url);
      await hydrated(own);
      await shownOnce(own, "Baseline plan");
      // A start that moved is a warning, and the tasks left out keep the finish from being misread, so both show while the details are closed (issue 794).
      await shownOnce(own, "The start date, Saturday, Nov 7, 2026, isn't a working day, so the plan begins on Monday, Nov 9, 2026.");
      await shownOnce(own, "Left out of this plan: 1 completed task with no estimate");
      ok((await own.getByRole("button", { name: "Change start date" }).count()) === 0, "the start form should wait behind Plan details");
      const details = own.getByRole("button", { name: "Plan details" });
      await hydrated(own);
      await tabTo(own, details, "Plan details");
      await own.keyboard.press("Enter");
      await shownOnce(own, "Left out of this plan: 1 completed task with no estimate");
      const panel = own.locator('section[aria-labelledby="gantt-forecast"]');
      await panel.getByText("Finished with no estimate").waitFor({ timeout: 5000 });
      ok((await panel.getByRole("listitem").filter({ hasText: "No capacity/resource leveling." }).count()) === 1, "the assumptions should come from the server");
      const row = own.getByRole("row").filter({ has: own.getByRole("link", { name: "Next step", exact: true }) });
      await row.getByRole("cell", { name: /Nov 11 to Nov 27, 2026/ }).waitFor({ timeout: 5000 });
      await row.getByRole("cell", { name: "First step", exact: true }).waitFor({ timeout: 5000 });
      const region = own.getByRole("region", { name: "Timeline" });
      await region.waitFor({ timeout: 5000 });
      ok((await region.locator("path[marker-end]").count()) === 1, "the one link should draw one arrow");
      const bar = region.getByRole("link", { name: /^Next step, Nov 11 to Nov 27, 2026, Critical/ });
      await hydrated(own);
      await tabTo(own, bar, "the bar");
      await own.keyboard.press("Enter");
      await own.getByRole("dialog").waitFor({ timeout: 15_000 });
      ok(own.url().includes("view=gantt") && own.url().includes("task="), `opening a bar changed the view: ${own.url()}`);
      await own.keyboard.press("Escape");
      await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
      await own.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Next step,"), undefined, { timeout: 5000 }).catch(async () => {
        throw new Error(`closing the Sheet left focus on ${await activeText(own)}, not the bar that opened it`);
      });
      const skip = own.getByRole("button", { name: "Skip to the table" });
      await skip.focus();
      await own.keyboard.press("Enter");
      ok(await own.getByRole("region", { name: "Task plan table" }).evaluate((el) => el === document.activeElement), "skipping the bars didn't reach the table");
      // By keyboard, through the real command, and read back from the server.
      const change = own.getByRole("button", { name: "Change start date" });
      await change.focus();
      await own.keyboard.press("Enter");
      const date = own.getByLabel("Start date");
      await date.waitFor({ timeout: 5000 });
      ok(await date.evaluate((el) => el === document.activeElement), "opening the form didn't move focus to the date");
      await date.fill("2026-11-16");
      await tabTo(own, own.getByRole("button", { name: "Save start" }), "Save start");
      await own.keyboard.press("Enter");
      await row.getByRole("cell", { name: /Nov 18 to Dec 4, 2026/ }).waitFor({ timeout: 15_000 });
      ok((await own.getByText("isn't a working day").count()) === 0, "a Monday start shouldn't say it moved");
      await own.waitForFunction(() => document.activeElement?.textContent === "Change start date", undefined, { timeout: 5000 }).catch(async () => {
        throw new Error(`saving left focus on ${await activeText(own)}`);
      });
      await own.reload();
      await row.getByRole("cell", { name: /Nov 18 to Dec 4, 2026/ }).waitFor({ timeout: 15_000 });
    } finally {
      await own.close();
    }
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(url);
    await shownOnce(small, "Baseline plan");
    await hydrated(small);
    const closed = small.getByRole("region", { name: "Timeline" });
    ok(!(await closed.isVisible()), "the timeline should start closed on a phone");
    await small.getByText("Timeline", { exact: true }).click();
    await closed.waitFor({ timeout: 5000 });
    ok(await closed.evaluate((el) => el.scrollWidth > el.clientWidth), "the timeline should scroll inside its region at 375px");
    await small.getByRole("button", { name: "Plan details" }).click();
    await shownOnce(small, "Left out of this plan: 1 completed task with no estimate");
    const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `the baseline plan scrolls the page sideways by ${overflow}px at 375px`);
    await audit(small, "Tasks, Gantt, baseline plan, phone, open");
    await phone.close();
  });

  await keyboardPath("a long list loads near the bottom without moving the reader, and what it costs", async () => {
    for (const [view, query] of [["List", ""], ["Board", "?view=board"]]) {
      const own = await contextFor(s.owner).newPage();
      const reads = [];
      own.on("request", (request) => {
        if (/\/tasks\?cursor=/.test(request.url())) reads.push(request.url());
      });
      try {
        const opened = Date.now();
        await own.goto(longUrl(query));
        await own.getByRole("link", { name: "Long task 319", exact: true }).waitFor({ timeout: 30_000 });
        const firstScreen = Date.now() - opened;
        await hydrated(own);
        ok(reads.length <= 1, `${view}: ${reads.length} page reads before anyone scrolled`);
        // Chromium anchors scrolling by itself, which would hide a page that doesn't. Safari has no such thing.
        await own.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
        // One scroll is one person's action, and it asks for one page, however long the reader then sits there.
        const readsBefore = reads.length;
        await own.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await waitForRows(own, 50);
        await own.waitForTimeout(3000);
        ok(reads.length - readsBefore === 1, `${view}: one scroll made ${reads.length - readsBefore} reads and ${await rows(own)} rows`);
        // Sitting at the very bottom, a scroll that goes nowhere asks for nothing either.
        await own.evaluate(() => window.scrollBy(0, 0));
        await own.waitForTimeout(300);
        ok(reads.length - readsBefore === 1, `${view}: a scroll that went nowhere made another read`);
        const loadedAt = Date.now();
        let worst = 0;
        const shifts = [];
        for (let loaded = await rows(own); loaded < everyRow; ) {
          // A row in view right now, and where it sits.
          const before = await own.evaluate(() => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            const row = [...document.querySelectorAll('[data-sheet-launcher^="task:"]')].find((el) => {
              const box = el.getBoundingClientRect();
              return box.top >= 0 && box.bottom <= innerHeight;
            });
            window.__anchor = row;
            return row?.getBoundingClientRect().top;
          });
          await waitForRows(own, loaded).catch(async () => {
            throw new Error(`${view}: going back to the bottom at ${loaded} rows read nothing, after ${reads.length} reads`);
          });
          await own.evaluate(() => new Promise(requestAnimationFrame));
          const after = await own.evaluate(() => window.__anchor?.getBoundingClientRect().top);
          if (before !== undefined && after !== undefined) {
            shifts.push(Math.round(Math.abs(after - before)));
            worst = Math.max(worst, Math.abs(after - before));
          }
          loaded = await rows(own);
        }
        const allLoaded = Date.now() - loadedAt;
        ok(worst <= 2, `${view}: a row in view moved as rows arrived: ${shifts.join(", ")}px by page`);
        const sideways = await own.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(sideways <= 0, `${view}: the page scrolls sideways by ${sideways}px`);
        const cost = await own.evaluate(() => ({ nodes: document.querySelectorAll("*").length }));
        // How long a person waits for the switch once every row is there.
        const other = viewLink(own, view === "List" ? "Board" : "List");
        const switched = await other.evaluate(async (link) => {
          const started = performance.now();
          link.click();
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          return Math.round(performance.now() - started);
        });
        console.log(`measure ${view}: ${everyRow} tasks, first screen ${firstScreen} ms, the rest ${allLoaded} ms over ${reads.length} reads, worst row shift ${worst}px, ${cost.nodes} elements, switching view ${switched} ms`);
      } finally {
        await own.close();
      }
    }
  });

  await keyboardPath("a long list at phone width", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.setViewportSize({ width: 375, height: 812 });
    try {
      for (const query of ["", "?view=board"]) {
        await own.goto(longUrl(query));
        await hydrated(own);
        const more = own.getByRole("button", { name: /Load more|Loading more/ });
        await more.waitFor();
        const box = await more.boundingBox();
        ok(box && box.height >= 44, `Load more is ${box?.height}px tall at 375px`);
        await own.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await waitForRows(own, 50);
        const sideways = await own.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(sideways <= 0, `the page scrolls sideways by ${sideways}px at 375px`);
      }
      await audit(own, "Tasks, long list, phone");
      await own.evaluate(() => window.scrollTo(0, 0));
      await tabTo(own, own.locator('[data-sheet-launcher^="task:"]').first(), "a row", 120);
    } finally {
      await own.close();
    }
  });

  await keyboardPath("the board at phone width", async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    try {
      await page.goto(`${app}/w/${s.room}/tasks?view=board&canceled=show`);
      await hydrated(page);
      await page.getByText("A canceled task").waitFor({ timeout: 15_000 });
      const overflow = await page.evaluate(() => [document.documentElement, document.getElementById("main-content")].filter((el) => el && el.scrollWidth > el.clientWidth).map((el) => el.tagName));
      ok(overflow.length === 0, `the page scrolls sideways at 375px: ${overflow.join(", ")}`);
      await audit(page, "Tasks, board, phone");
      const link = page.getByRole("link", { name: "An open task", exact: true });
      await tabTo(page, link, "the card's link");
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor({ timeout: 15_000 });
      const box = await page.getByRole("dialog").boundingBox();
      ok(box && box.width <= 375, `the Sheet is wider than the phone: ${box?.width}`);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
    } finally {
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  await keyboardPath("Team's agent link to the agent's one profile; Settings' sections and its delete dialog; also at phone width", async () => {
    await page.goto(`${app}/w/${s.room}/team`);
    await hydrated(page);
    const row = page.getByRole("listitem").filter({ hasText: s.guest.id }).first();
    // Issue 842: the agent's name is the link to its profile, with no separate button.
    await tabTo(page, row.locator(`a[href^="/profiles/agents/${s.guest.id}"]`), "the agent's name link");
    await page.keyboard.press("Enter");
    // Issue 784: the agent's one profile, not a page of its own in the room.
    await page.waitForURL((url) => url.pathname === `/profiles/agents/${s.guest.id}`, { timeout: 15_000 });
    await page.getByRole("heading", { name: "Contribution history" }).waitFor({ timeout: 15_000 });
    await audit(page, "An agent's profile, from Team");
    // Decision 268: nothing here lets a person act as their agent.
    for (const name of [/^Accept/, /Leave a role/, /^Claim/, /Allow run/]) ok((await page.getByRole("button", { name }).count()) === 0, `an agent's profile offers ${name}`);
    // A link kept from before lands on the same profile.
    await page.goto(`${app}/w/${s.room}/team/agents/${s.guest.id}`);
    await page.waitForURL((url) => url.pathname === `/profiles/agents/${s.guest.id}`, { timeout: 15_000 });

    // Team holds no Code and releases or When it's done since 2026-11-29: both are in Settings.
    await page.goto(`${app}/w/${s.room}/team`);
    await hydrated(page);
    ok((await page.getByRole("main").getByRole("link", { name: "Code and releases" }).count()) === 0, "Team still links to Code and releases");
    ok((await page.getByRole("heading", { name: "When it's done" }).count()) === 0, "Team still has When it's done");

    await page.goto(`${app}/w/${s.room}/settings`);
    await hydrated(page);
    const sections = page.getByRole("group", { name: "Settings section" });
    ok((await sections.getByRole("button", { name: "General" }).getAttribute("aria-pressed")) === "true", "General isn't the pressed section when Settings opens");
    // Delete's dialog, which moved here from Team: opened from the keyboard, checked, and closed without deleting.
    const remove = page.getByRole("button", { name: "Delete workroom…" });
    await tabTo(page, remove, "Delete workroom…");
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("alertdialog");
    await confirm.waitFor({ timeout: 15_000 });
    await audit(page, "Settings, the delete confirmation");
    ok(await confirm.evaluate((el) => el.contains(document.activeElement)), `the delete confirmation left focus on ${await activeText(page)}`);
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden", timeout: 15_000 });
    await page.waitForFunction((el) => el === document.activeElement, await remove.elementHandle(), { timeout: 5_000 }).catch(async () => {
      throw new Error(`closing the delete confirmation left focus on ${await activeText(page)}`);
    });
    await tabTo(page, sections.getByRole("button", { name: "Code and releases" }), "Settings' Code and releases");
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname === `/w/${s.room}/settings` && url.searchParams.get("section") === "code", { timeout: 15_000 });
    await page.getByText("Approving never puts work live on its own").waitFor({ timeout: 15_000 });
    ok((await sections.getByRole("button", { name: "Code and releases" }).getAttribute("aria-pressed")) === "true", "Code and releases isn't pressed after Enter");
    ok(((await page.getByRole("navigation", { name: "Breadcrumb" }).textContent()) ?? "").includes("Code and releases"), "the breadcrumb doesn't follow to Code and releases");
    await page.getByRole("navigation", { name: "Workroom" }).getByRole("link", { name: "Settings", exact: true }).and(page.locator('[aria-current="page"]')).waitFor({ timeout: 15_000 });
    await page.goto(`${app}/w/${s.room}/team/code`);
    await page.waitForURL((url) => url.pathname === `/w/${s.room}/settings` && url.searchParams.get("section") === "code", { timeout: 15_000 });

    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const [path, text] of [[`/profiles/agents/${s.guest.id}?room=${s.room}`, "Contribution history"], [`/w/${s.room}/settings?section=code`, "Approving never puts work live on its own"]]) {
      await small.goto(`${app}${path}`);
      await small.getByText(text).first().waitFor({ timeout: 15_000 });
      const widths = await small.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      ok(widths[0] <= widths[1], `${path} scrolls sideways at phone width: ${widths.join(" > ")}`);
    }
    await phone.close();
  });

  await keyboardPath("Your workrooms to Organization settings to an agent's inbox and its tabs, a member refused it, and creating an organization, also at phone width", async () => {
    await page.goto(`${app}/workrooms`);
    await hydrated(page);
    await page.getByRole("heading", { level: 2, name: /^Personal/ }).waitFor({ timeout: 15_000 });
    await audit(page, "Your workrooms, grouped");
    await tabTo(page, page.getByRole("link", { name: "Settings for Personal" }), "Personal's Settings");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/organization\?org=/, { timeout: 15_000 });
    // Organization shows only the organization the person is working in (issue 740). If another path left this person working
    // in a team, the link offers to switch to Personal instead of showing it.
    const toPersonal = page.getByRole("button", { name: "Switch to Personal" });
    if (await toPersonal.isVisible().catch(() => false)) {
      await tabTo(page, toPersonal, "Switch to Personal");
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/organization$/, { timeout: 15_000 });
    }
    const agents = page.getByRole("region", { name: "Agents it runs" });
    await agents.waitFor({ timeout: 15_000 });
    await page.getByRole("region", { name: "What happened" }).waitFor({ timeout: 15_000 });
    await audit(page, "Organization settings, with its agents and what happened");
    await tabTo(page, agents.getByRole("link", { name: "Lead agent", exact: true }), "the Lead agent's inbox link");
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`/organizations/${s.owner.org}/agents/${s.lead.id}$`), { timeout: 15_000 });
    await page.getByRole("heading", { level: 1, name: "Lead agent" }).waitFor({ timeout: 15_000 });
    ok(((await page.getByRole("navigation", { name: "Breadcrumb" }).textContent()) ?? "").includes("Agent"), "the breadcrumb doesn't say it's an agent's page");
    // Decision 31: an admin oversees, and nothing here acts for the agent.
    for (const name of [/pause/i, /answer/i, /acknowledge/i, /mark as read/i]) ok((await page.getByRole("button", { name }).count()) === 0, `the agent's inbox offers ${name}`);
    await tabTo(page, page.getByRole("tab", { name: "All" }), "the All tab");
    await page.keyboard.press("ArrowRight");
    const waiting = page.getByRole("tab", { name: "Waiting" });
    ok((await waiting.getAttribute("aria-selected")) === "true" && (await waiting.evaluate((el) => el === document.activeElement)), "ArrowRight didn't select and focus Waiting");
    await audit(page, "Organization, an agent's inbox, Waiting");
    await page.keyboard.press("End");
    ok((await page.getByRole("tab", { name: "Handled" }).getAttribute("aria-selected")) === "true", "End didn't select Handled");

    // Someone who isn't an admin of the agent's organization gets the same not-found page as for an agent that doesn't exist.
    const other = await contextFor(s.partner).newPage();
    await other.goto(`${app}/organizations/${s.owner.org}/agents/${s.lead.id}`);
    await other.getByText("can't open this page").first().waitFor({ timeout: 15_000 });
    ok((await other.getByText("You can see everything this agent receives").count()) === 0, "a partner sees the owner's agent's inbox");
    await other.close();

    // A fresh person, so no other path meets an organization it didn't expect.
    const founder = await signUp("Cy Founder");
    const own = await contextFor(founder).newPage();
    await own.goto(`${app}/workrooms`);
    await hydrated(own);
    await tabTo(own, own.getByRole("main").getByRole("link", { name: "Create an organization" }), "Create an organization");
    await own.keyboard.press("Enter");
    await own.waitForURL(/\/organizations\/new$/, { timeout: 15_000 });
    await hydrated(own);
    ok((await own.getByRole("textbox").count()) === 1, "Create an organization asks for more than its name");
    await tabTo(own, own.getByLabel("Name", { exact: true }), "the organization's name");
    await own.keyboard.type("Cy's studio");
    await tabTo(own, own.getByRole("button", { name: "Create organization" }), "Create organization");
    await own.keyboard.press("Enter");
    const ready = own.getByRole("heading", { name: "Cy's studio is ready" });
    await ready.waitFor({ timeout: 15_000 });
    ok(await ready.evaluate((el) => el === document.activeElement), `after creating, focus is on ${await activeText(own)}, not on the result`);
    ok(((await own.getByRole("status").textContent()) ?? "").includes("first admin"), "the result doesn't say the creator is its first admin");
    await audit(own, "Create an organization, created");
    // Organization shows only the organization the person is working in (issue 740): Add people names the new one, so the page
    // offers to switch to it, and Working in switches back, the page following each.
    await tabTo(own, own.getByRole("link", { name: "Add people" }), "Add people");
    await own.keyboard.press("Enter");
    await own.waitForURL(/\/organization\?org=/, { timeout: 15_000 });
    await own.getByRole("heading", { level: 1, name: "Personal" }).waitFor({ timeout: 15_000 });
    await hydrated(own);
    await audit(own, "Organization, offering to switch");
    await tabTo(own, own.getByRole("button", { name: "Switch to Cy's studio" }), "Switch to Cy's studio");
    await own.keyboard.press("Enter");
    await own.waitForURL(/\/organization$/, { timeout: 15_000 });
    await own.getByRole("heading", { level: 1, name: "Cy's studio" }).waitFor({ timeout: 15_000 });
    ok((await own.getByRole("navigation", { name: "Your organizations" }).count()) === 0, "Organization still has tabs between organizations");
    await hydrated(own);
    const ownMenu = own.getByRole("button", { name: /^Account menu:/ });
    ok(((await ownMenu.textContent()) ?? "").includes("Cy's studio"), "the account menu's button doesn't name the organization switched to");
    await tabTo(own, ownMenu, "the account menu");
    await own.keyboard.press("Enter");
    const workingIn = own.getByRole("dialog", { name: "Account" }).getByRole("group", { name: "Working in" });
    await workingIn.waitFor({ timeout: 5_000 });
    // The current organization is a link to its own page and the others are buttons that switch to theirs (issue 839), with
    // Create an organization after them.
    const scopes = await workingIn.locator("a, button").allTextContents();
    ok(scopes[0] === "Personal" && scopes.some((text) => text.startsWith("Cy's studio")), `Working in lists ${scopes.join(", ")}, not Personal first and the organization by its name`);
    ok((await workingIn.getByRole("link", { name: /^Cy's studio/ }).getAttribute("aria-current")) === "true", "Working in doesn't mark Cy's studio, the one switched to, as current");
    ok(scopes.at(-1) === "Create an organization", `Working in ends with ${scopes.at(-1)}, not Create an organization`);
    await tabTo(own, workingIn.getByRole("button", { name: "Personal", exact: true }), "Working in's Personal");
    await own.keyboard.press("Enter");
    await own.getByRole("heading", { level: 1, name: "Personal" }).waitFor({ timeout: 15_000 });
    await own.goto(`${app}/workrooms`);
    await own.getByRole("heading", { level: 2, name: /^Cy's studio/ }).waitFor({ timeout: 15_000 });
    await own.close();

    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const [path, text] of [["/workrooms", "Grouped by who owns them."], [`/organizations/${s.owner.org}/agents/${s.lead.id}`, "You can see everything this agent receives"], ["/organizations/new", "Its first admin"]]) {
      await small.goto(`${app}${path}`);
      await small.getByText(text).first().waitFor({ timeout: 15_000 });
      const widths = await small.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      ok(widths[0] <= widths[1], `${path} scrolls sideways at phone width: ${widths.join(" > ")}`);
    }
    await phone.close();
  });

  await keyboardPath("revoke access", async () => {
    await page.goto(`${app}/w/${s.room}/team`);
    await hydrated(page);
    const row = page.getByRole("listitem").filter({ hasText: "Revokee agent" });
    await tabTo(page, row.getByRole("link", { name: "Manage access" }), "Manage access");
    await page.keyboard.press("Enter");
    // Revoke is in the overflow menu beside Close (issue 737), with Withdraw and Disconnect where the viewer may use them.
    const more = page.getByRole("button", { name: "More actions" });
    await more.waitFor({ timeout: 15_000 });
    ok(await insideDialog(page), `opening the Sheet left focus on ${await activeText(page)}`);
    await tabTo(page, more, "More actions");
    await page.keyboard.press("Enter");
    const revoke = page.getByRole("menuitem", { name: "Revoke workroom access" });
    await revoke.waitFor({ timeout: 15_000 });
    ok(await revoke.evaluate((el) => el === document.activeElement), `opening the menu left focus on ${await activeText(page)}`);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 15_000 });
    await audit(page, "Revoke confirmation");
    ok(await dialog.evaluate((el) => el.contains(document.activeElement)), `the confirmation left focus on ${await activeText(page)}`);
    await tabTo(page, dialog.getByRole("button", { name: "Revoke access" }), "Revoke access");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    const status = await page.evaluate(() => document.activeElement?.closest('[role="status"], [role="alert"], [aria-live]') ? (document.activeElement.textContent ?? "") : null);
    ok(status !== null, `after revoking, focus is on ${await activeText(page)}, not on a status that says what happened`);
  });
  // Phone width comes first, because the paths below change what these pages show.
  await keyboardPath("ownership screens at phone width", async () => {
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const [label, path, control] of [["recovery", "/organization", "Name new owner"], ["transfer opener", `/w/${s.transferRoom}/settings`, "Transfer"], ["transfer", `/w/${s.transferRoom}/settings#general-ownership`, "Transfer ownership"]]) {
      await small.goto(`${app}${path}`);
      await hydrated(small);
      // General's Ownership row keeps the transfer form behind its Transfer button (issue 739), and its hash opens it.
      const button = small.getByRole("button", { name: control, exact: true }).first();
      await button.waitFor({ timeout: 15_000 });
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(overflow <= 0, `${label} scrolls sideways by ${overflow}px at 375px`);
      const height = (await button.boundingBox())?.height ?? 0;
      ok(height >= 44, `${label}'s button is ${height}px tall at 375px`);
    }
    await phone.close();
  });
  await keyboardPath("agent text at phone width", async () => {
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(`${app}/w/${s.room}/tasks?task=${s.reviewScreen.id}`);
    await hydrated(small);
    const scroller = small.getByRole("group", { name: "Table in this text" }).first();
    await scroller.waitFor({ timeout: 15_000 });
    const sizes = await scroller.evaluate((el) => ({ page: document.documentElement.scrollWidth - window.innerWidth, sheet: el.closest('[role="dialog"]').scrollWidth - el.closest('[role="dialog"]').clientWidth, table: el.scrollWidth - el.clientWidth }));
    ok(sizes.page <= 0, `the page scrolls sideways by ${sizes.page}px at 375px`);
    ok(sizes.sheet <= 0, `the Sheet scrolls sideways by ${sizes.sheet}px at 375px`);
    ok(sizes.table > 0, "the wide table doesn't scroll in its own container, so this check proves nothing");
    await tabTo(small, scroller, "the table");
    await small.keyboard.press("ArrowRight");
    await small.waitForFunction((el) => el.scrollLeft > 0, await scroller.elementHandle(), { timeout: 5_000 }).catch(() => {});
    // Whether Safari does this needs Safari. In Playwright's WebKit the table has focus and can scroll, and a key doesn't move even a plain box.
    if (browserName === "webkit") unseenInWebKit("arrow keys scrolling a table", await scroller.evaluate((el) => el.scrollLeft > 0));
    else ok(await scroller.evaluate((el) => el.scrollLeft > 0), "the arrow keys don't scroll the table");
    const box = small.getByRole("checkbox", { name: "Author's mark, not verified by Podster" }).first();
    ok(await box.isDisabled(), "a checklist mark isn't disabled");
    const before = await box.isChecked();
    await box.click({ force: true });
    ok((await box.isChecked()) === before, "clicking a checklist mark changed it");
    ok(await box.evaluate((el) => getComputedStyle(el.closest("li")).listStyleType === "none"), "a checklist item still has a bullet");
    const marksNote = small.getByText("Podster hasn't verified them").first();
    ok((await marksNote.boundingBox()).y < (await box.boundingBox()).y, "the note about checked boxes isn't above them");
    ok((await small.getByRole("heading", { name: "A heading", level: 4 }).count()) > 0, "agent text's heading isn't at the fixed level");
    const narrow = small.getByRole("group", { name: "Table in this text" }).nth(1);
    await small.waitForTimeout(200);
    ok((await narrow.getAttribute("tabindex")) === null, "a table that fits is still a tab stop");
    await phone.close();
  });

  await keyboardPath("oversized agent tables don't freeze the Sheet", async () => {
    const started = Date.now();
    await page.goto(`${app}/w/${s.room}/tasks?task=${s.oversized.id}`);
    await page.getByText("too large to show as a table").first().waitFor({ timeout: 15_000 });
    await hydrated(page);
    ok((await page.locator("table td").count()) < 2_500, "an oversized table still rendered as a table");
    const responded = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(true))));
    ok(responded && Date.now() - started < 15_000, `the Sheet took ${Date.now() - started}ms`);
  });

  // The longest the main thread was blocked, from opening a screen to reading it to the end. Each shape used to block 300 ms to 2 s per body.
  const LONGEST_BLOCK_MS = 700;
  const watchBlocks = (context) => context.addInitScript(() => {
    window.longestBlock = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.longestBlock = Math.max(window.longestBlock, entry.duration);
    }).observe({ type: "longtask", buffered: true });
  });
  // A slow body has to be timed or laid out once, up to about 340 ms locally. Without skipped layout, these blocked for 922 ms on the Task Sheet and 2,226 ms on oversight.
  const LONGEST_BLOCK_SCRIPTS_MS = 800;
  const TAB_BACK_BLOCK_MS = 1_000;
  // Tabbing back lays out again only what stayed laid out. With few bodies kept it has nothing to measure, and passes
  // whatever the cost would be. The worst-case paths below (16 KB of unbroken text a body) keep few or none on a slow
  // runner by the app's design, so their tab-back is measured when they keep enough and is otherwise a counted SKIP,
  // never a pass. "Unbroken Arabic" kept none while each body took about 90 ms to lay out on a fast Mac; since the app puts
  // a break opportunity in long runs (long-runs.ts), most of its bodies stay laid out. The "stay laid out" paths are the evidence for the bound: every body in them stays laid out on any runner,
  // and one that doesn't fails the run.
  const MIN_STAYED_SCRIPTS = { sheet: 5, oversight: 6 };
  const ALL_STAY = "all";
  // The task Sheet opens on its Discussion tab (issue 735), so its messages show on open with nothing to switch: `tab` is null
  // there and the bodies are the Discussion's. Oversight keeps its Thread tab.
  const SHEET_STREAM = null;
  const bodiesOf = (own, tab) => (tab === SHEET_STREAM ? own.getByRole("dialog").getByRole("list", { name: "Messages" }) : own.getByRole("dialog"));
  const openHeavy = async (label, context, path, tab, longest = LONGEST_BLOCK_MS, idleWait = 3_000, minStayed = 0) => {
    await watchBlocks(context);
    const own = await context.newPage();
    // A heavy path that fails keeps a Chromium performance trace of its page, which CI uploads: a stall here is the renderer's main
    // thread, and only a trace shows what held it. A path that passes deletes its trace.
    const trace = browserName === "chromium" ? join(here, "results", "traces", `${traceName(label)}.json`) : null;
    if (trace) {
      mkdirSync(dirname(trace), { recursive: true });
      // `loading` and `disabled-by-default-network` add each request's loader steps and its ResourceLoad span (when the browser
      // started it, got its response and finished), beside devtools.timeline's send and receive. Their only URL is a request's
      // own `url`, which devtools.timeline's ResourceSendRequest already has, and they carry no header. What happened on the
      // socket is in the NetLog, which a failed heavy path keeps beside this trace (netlog.mjs).
      await browser.startTracing(own, { path: trace, categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink", "v8.execute", "loading", "disabled-by-default-network"] });
    }
    // This path's window, from a little before it starts, for the request log and the NetLog if it fails.
    heavyUnderWay = { label, from: Date.now() };
    // Each body's step, by number and time only, so a slow one is named even when the path passes.
    const steps = [];
    let passed = false;
    try {
      const started = Date.now();
      await own.goto(`${app}${path}`);
      await (tab === SHEET_STREAM ? bodiesOf(own, tab) : own.getByRole("dialog").getByRole("tab", { name: tab })).waitFor({ timeout: 30_000 });
      await hydrated(own);
      await own.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
      const opened = Date.now() - started;
      ok(opened < 10_000, `${label} took ${opened}ms to open`);
      // What's on the page before the screen's own work starts isn't this code's cost, such as hydrating the shell.
      const startup = await own.evaluate(() => {
        const was = window.longestBlock;
        window.longestBlock = 0;
        return Math.round(was);
      });
      const switched = Date.now();
      if (tab !== SHEET_STREAM) await own.getByRole("dialog").getByRole("tab", { name: tab }).click();
      await bodiesOf(own, tab).locator("article").first().waitFor({ timeout: 30_000 });
      await own.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
      const shown = Date.now() - switched;
      ok(shown < 10_000, `${label}'s tab took ${shown}ms to show`);
      // Reading to the end pays for each body once, a body at a time, and input can get in between them. One script in the
      // page used to walk all 50, waiting 50 ms and then for an animation frame after each. It reached the bound on a
      // script in a page with nothing saying how far it had got, and it never looked at whether a body it had passed was
      // laid out. Now each body is a step of its own, with that bound to itself and its number in a stall, and a step
      // ends on what it's for: the body is no longer skipped, and reading its box has laid it out. There's no clock in
      // it and no callback to miss. The page is asked again, and the message scrolled to again, until it's so, because
      // the app moves the view when a body above changes, and swaps a body's plain text for the formatted.
      const messages = bodiesOf(own, tab).locator("article");
      const count = await messages.count();
      const reading = Date.now();
      for (let index = 0; index < count; index++) {
        const reached = async () => {
          while (!stopping) {
            const laidOut = await messages.nth(index).evaluate((article) => {
              article.scrollIntoView();
              const body = article.querySelector(":scope > div");
              // The body's own box is there while its contents are skipped, so what's inside it is asked.
              const inside = body?.firstElementChild ?? body;
              if (inside && !inside.checkVisibility({ contentVisibilityAuto: true })) return false;
              body?.getBoundingClientRect();
              return true;
            });
            if (laidOut) return;
          }
        };
        const step = Date.now();
        try {
          await mustFinish(`message ${index + 1} of ${count} to be laid out on ${label}`, SCRIPT_IN_PAGE_MS, reached());
        } finally {
          steps.push([index + 1, Date.now() - step]);
        }
      }
      const read = Date.now() - reading;
      const blocked = await own.evaluate(() => Math.round(window.longestBlock));
      ok(blocked < longest, `${label} blocked the main thread for ${blocked}ms`);
      // What's really on the page, not what the seed's source says: every script in the messages' text, and whether this
      // browser draws it with a real glyph. Text drawn as "missing" boxes is never shaped, so a timing over it means nothing.
      judgeGlyphs(label, await realGlyphs(own, await bodiesOf(own, tab).evaluate(pageScripts)));
      // Let what's idle finish, then switch away and back: whatever stayed laid out is laid out again, all at once.
      await own.waitForTimeout(idleWait);
      const [kept, total] = await bodiesOf(own, tab).evaluate((sheet) => {
        const bodies = [...sheet.querySelectorAll("article > div")];
        return [bodies.filter((body) => body.style.contentVisibility === "visible").length, bodies.length];
      });
      const stayed = `${kept} of ${total}`;
      if (minStayed === ALL_STAY) {
        ok(kept === total && total > 0, `${label}: only ${stayed} stayed laid out, and every body here must, so tabbing back measures them`);
      } else if (kept < minStayed) {
        console.log(`SKIP tab-back not measured: ${stayed} stayed laid out (${label}; ${minStayed} needed for the measurement to mean anything)`);
        results.push({ measurement: `${label}: tab-back`, status: "skipped", detail: `${stayed} stayed laid out, under ${minStayed}` });
      }
      if (tab === SHEET_STREAM) {
        // Discussion is the tab the Sheet opens on, so what's measured in place of tabbing back is closing it and opening it again with Back: every body is
        // built and laid out again at once, under the same budget as tabbing back.
        await own.keyboard.press("Escape");
        await own.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
        await own.waitForURL((url) => !url.search.includes("task="), { timeout: 15_000 });
        await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));
        await own.evaluate(() => (window.longestBlock = 0));
        const reopening = Date.now();
        await own.goBack();
        await bodiesOf(own, tab).locator("article").last().waitFor({ timeout: 30_000 });
        await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 200))));
        const reopened = await own.evaluate(() => Math.round(window.longestBlock));
        console.log(`     ${label}: ${stayed} stayed laid out, reopened in ${Date.now() - reopening}ms, longest block on reopening ${reopened}ms`);
        ok(reopened < TAB_BACK_BLOCK_MS, `${label} blocked for ${reopened}ms on closing and reopening the Sheet`);
      } else {
        await own.evaluate(() => (window.longestBlock = 0));
        await own.getByRole("dialog").getByRole("tab", { name: /^(Details)$/ }).click();
        await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));
        await own.getByRole("dialog").getByRole("tab", { name: tab }).click();
        await own.getByRole("dialog").locator("article").last().waitFor({ timeout: 30_000 });
        await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 200))));
        const tabBack = await own.evaluate(() => Math.round(window.longestBlock));
        console.log(`     ${label}: ${stayed} stayed laid out, longest block on tabbing back ${tabBack}ms`);
        ok(tabBack < TAB_BACK_BLOCK_MS, `${label} blocked for ${tabBack}ms on tabbing back`);
      }
      console.log(`     ${label}: opened in ${opened}ms (longest block ${startup}ms), tab showed in ${shown}ms, read to the end in ${read}ms, longest block ${blocked}ms`);
      passed = true;
    } finally {
      const slowest = [...steps].sort((a, b) => b[1] - a[1]).slice(0, 3);
      console.log(`     ${label}: ${steps.length} body steps, slowest ${slowest.map(([at, ms]) => `#${at} ${ms}ms`).join(", ") || "none"}`);
      if (trace) {
        await browser.stopTracing().catch((error) => console.log(`     ${label}: the trace didn't stop: ${error.message}`));
        if (passed) rmSync(trace, { force: true });
        else console.log(`     ${label}: trace kept at results/traces/${trace.split("/").pop()}`);
      }
      // The Workers' request log for this window is written by run-a11y.mjs when the run ends, and the NetLog's part once the
      // browser has closed. Both only for a path that failed.
      if (!passed && !stopping) {
        const window = { label, from: heavyUnderWay.from - 5_000, to: Date.now() + 5_000 };
        heavyFailures.push(window);
        await askForRequestLog(window);
        console.log(`     ${label}: request log and NetLog for this window kept in results/traces/`);
      }
      heavyUnderWay = null;
      // A stalled run asks each open page what it's doing, so the page that stalled stays open for that.
      if (!stopping) await own.close().catch(() => {});
    }
  };
  await keyboardPath("a heavy thread on the Task Sheet (the latest 20 messages)", () => openHeavy("the Task Sheet", contextFor(s.owner), `/w/${s.room}/tasks?task=${s.heavyThread.id}`, SHEET_STREAM));
  await keyboardPath("a heavy thread on oversight (50 messages)", () => openHeavy("oversight", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.heavyThread.id}`, "Thread"));
  await keyboardPath("unbroken scripts on the Task Sheet (the latest 20 messages)", () => openHeavy("the Task Sheet, unbroken scripts", contextFor(s.owner), `/w/${s.room}/tasks?task=${s.scriptThread.id}`, SHEET_STREAM, LONGEST_BLOCK_SCRIPTS_MS, undefined, MIN_STAYED_SCRIPTS.sheet));
  await keyboardPath("unbroken scripts on oversight (50 messages)", () => openHeavy("oversight, unbroken scripts", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.scriptThread.id}`, "Thread", LONGEST_BLOCK_SCRIPTS_MS, undefined, MIN_STAYED_SCRIPTS.oversight));
  await keyboardPath("unbroken Arabic on oversight (50 messages)", () => openHeavy("oversight, unbroken Arabic", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.arabicThread.id}`, "Thread", LONGEST_BLOCK_SCRIPTS_MS, undefined, MIN_STAYED_SCRIPTS.oversight));
  await keyboardPath("alternating directions on oversight (50 messages)", () => openHeavy("oversight, alternating directions", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.hebrewLatinThread.id}`, "Thread", LONGEST_BLOCK_SCRIPTS_MS, undefined, MIN_STAYED_SCRIPTS.oversight));
  await keyboardPath("scripts that stay laid out on the Task Sheet (the latest 20 messages)", () => openHeavy("the Task Sheet, scripts that stay laid out", contextFor(s.owner), `/w/${s.room}/tasks?task=${s.keptThread.id}`, SHEET_STREAM, LONGEST_BLOCK_SCRIPTS_MS, undefined, ALL_STAY));
  await keyboardPath("scripts that stay laid out on oversight (50 messages)", () => openHeavy("oversight, scripts that stay laid out", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.keptThread.id}`, "Thread", LONGEST_BLOCK_SCRIPTS_MS, undefined, ALL_STAY));
  await keyboardPath("Arabic that stays laid out on oversight (50 messages)", () => openHeavy("oversight, Arabic that stays laid out", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.keptArabicThread.id}`, "Thread", LONGEST_BLOCK_SCRIPTS_MS, undefined, ALL_STAY));
  await keyboardPath("a heavy short thread on oversight (50 messages)", () => openHeavy("oversight, short messages", contextFor(s.partner), `/oversight/${s.room}/${s.guest.id}?task=${s.shortThread.id}`, "Thread"));

  await keyboardPath("a long brief formats in a worker, under the real CSP", async () => {
    const own = await contextFor(s.owner).newPage();
    const refused = [];
    own.on("console", (message) => {
      if (/Content Security Policy|Worker/.test(message.text())) refused.push(message.text());
    });
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.longBrief.id}`);
    const bold = own.getByRole("dialog").locator("article strong").filter({ hasText: "A bold start" });
    await bold.waitFor({ timeout: 15_000 }).catch(() => {});
    ok(await bold.isVisible(), `a long brief never formatted${refused.length ? `: ${refused[0]}` : ""}`);
    // An agent wrote this brief, so its link shows its address as text and isn't a link (DEMO-TO-WEB slice 6).
    const brief = own.getByRole("dialog").locator("article").first();
    ok((await brief.locator("a").count()) === 0, "an agent's brief has a link you can follow");
    ok((await brief.innerText()).includes("a link (https://example.com/brief)"), "a long brief's link address didn't format as text");
    ok((await own.getByRole("dialog").locator("article").first().innerText()).includes("café"), "a long brief's entity wasn't decoded");
    ok(await own.evaluate(() => window.find("A bold start and")), "find-in-page can't match text that spans markup");
    await own.close();
  });

  await keyboardPath("Mermaid diagrams draw inert, from a sandboxed frame, and only from the app (MERMAID.md MM-01, MM-07 to MM-14, MM-17 to MM-21)", async () => {
    const own = await contextFor(s.owner).newPage();
    const requested = [];
    const dialogs = [];
    own.on("request", (request) => requested.push({ url: request.url(), body: request.postData() ?? "" }));
    own.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });
    const opened = await own.goto(`${app}/w/${s.room}/tasks?task=${s.diagrams.id}`);
    const sheet = own.getByRole("dialog");
    const er = sheet.getByRole("img", { name: "Entity relationship diagram: Orders schema" });
    // Where the frame shares the page's thread (WebKit, and Chromium's headless shell), diagrams wait for the reader's click
    // (security review M1). Either way, every diagram here gets drawn.
    const askButtons = sheet.getByRole("button", { name: "Draw diagram" });
    // By keyboard, as this part of the run is about. A pressed button goes; others can appear as panels come near the view.
    const drawAsked = async () => {
      for (let round = 0; round < 12 && (await askButtons.count()) > 0; round += 1) {
        const pressed = await askButtons.first().elementHandle();
        await pressed.focus();
        await own.keyboard.press("Enter");
        await own.waitForFunction((button) => !button.isConnected || button.textContent !== "Draw diagram", pressed, { timeout: 15_000, polling: 250 });
      }
    };
    await askButtons.or(er).first().waitFor({ timeout: 30_000 });
    const askedHere = (await askButtons.count()) > 0;
    console.log(`     diagrams here are ${askedHere ? "drawn when asked: the frame shares the page's thread" : "drawn at once: the frame has its own thread"}`);
    await drawAsked();
    await er.waitFor({ timeout: 30_000 });
    // MM-14, while the frame is there (it goes after a minute with nothing to draw): inside it, nothing of the page, no
    // cookie, no network, no navigating the page.
    const frame = own.frames().find((one) => one.url().endsWith("/frames/mermaid"));
    ok(frame, "no renderer frame");
    const inside = await frame.evaluate(async () => {
      const answer = {};
      try {
        answer.parent = window.parent.document ? "read" : "none";
      } catch {
        answer.parent = "threw";
      }
      try {
        answer.cookie = document.cookie === "" ? "empty" : "read";
      } catch {
        answer.cookie = "threw";
      }
      try {
        await fetch("/api/v1/me");
        answer.fetch = "allowed";
      } catch {
        answer.fetch = "refused";
      }
      try {
        window.top.location.href = "/attention";
        answer.top = "allowed";
      } catch {
        answer.top = "threw";
      }
      return answer;
    });
    ok(inside.parent === "threw" && inside.cookie !== "read" && inside.fetch === "refused", `the frame reached the page: ${JSON.stringify(inside)}`);
    await own.waitForTimeout(500);
    ok(new URL(own.url()).pathname === `/w/${s.room}/tasks`, "the frame navigated the page");
    // MM-01, MM-19: the alt text and the description.
    ok((await er.getAttribute("aria-describedby")) && (await sheet.getByText("Each customer places orders, and each order holds items.").isVisible()), "the ER diagram's accDescr isn't shown and pointed to");
    // MM-09, MM-12: the hostile labels draw, and their image holds nothing that can act or load.
    const hostile = sheet.getByRole("img", { name: "Flowchart: Hostile labels" });
    await hostile.or(askButtons).first().waitFor({ timeout: 30_000 });
    await drawAsked();
    await hostile.waitFor({ timeout: 30_000 });
    // The CSS one may draw or not be read; either way nothing of it may reach the page or load anything.
    const styles = sheet.getByRole("img", { name: "Flowchart: Hostile styles" });
    await styles.or(askButtons).first().waitFor({ timeout: 30_000 }).catch(() => {});
    await drawAsked();
    await styles.waitFor({ timeout: 30_000 }).catch(() => {});
    const between = sheet.getByText("Between the diagrams.");
    ok((await between.evaluate((el) => getComputedStyle(el).display)) === "block" && (await own.evaluate(() => getComputedStyle(document.body).display)) !== "none", "a diagram's CSS reached the page");
    for (const image of [er, hostile, ...((await styles.count()) ? [styles] : [])]) {
      const svg = await image.evaluate((el) => new TextDecoder().decode(Uint8Array.from(atob(el.getAttribute("src").split(",")[1]), (c) => c.charCodeAt(0))));
      ok((await image.getAttribute("src")).startsWith("data:image/svg+xml;base64,"), "a diagram isn't a data: image");
      ok(!/<script|<foreignObject|\son\w+=|href=|<a[\s>]|@import|@font-face/i.test(svg), "a diagram's SVG kept something that can act or load");
      ok(!/url\((?!#)/i.test(svg), "a diagram's SVG kept a url() that isn't a local reference");
    }
    ok(dialogs.length === 0, `a diagram opened a dialog: ${dialogs.join(", ")}`);
    // MM-07, MM-10, D2.4: refused and unreadable ones show a fixed note and their source.
    for (const note of [/^Mermaid couldn’t read (line \d+|this diagram)\.$/, /^Diagrams can’t have clicks or links, so this one isn’t drawn\. Line 3 has click\.$/, /^Podster doesn’t draw this kind of diagram yet\.$/]) await sheet.getByText(note).first().waitFor({ timeout: 30_000 });
    ok(await sheet.getByText("After the diagrams.").isVisible(), "the text after the diagrams is gone");
    // MM-13: everything came from the app, and no request carried the diagrams' text.
    const origin = new URL(app).origin;
    ok(requested.some(({ url }) => new URL(url).pathname === "/frames/mermaid"), "the renderer frame was never loaded");
    ok(requested.some(({ url }) => /^\/_next\/static\/frames\/mermaid-frame-[0-9a-f]{16}\.js$/.test(new URL(url).pathname)), "the frame's script wasn't the app's own");
    for (const { url, body } of requested) {
      if (url.startsWith("data:")) continue;
      ok(new URL(url).origin === origin, `a diagram page asked another host: ${new URL(url).host}`);
      ok(!/order_items|Hostile labels|Step number/.test(decodeURIComponent(url) + body), "a request carried a diagram's text");
    }
    // MM-21, through the built Worker: the frame's own headers, and the dashboard's CSP with frame-src.
    // From the page itself: Node can't resolve app.localhost, and the browser can.
    const headers = await own.evaluate(() => fetch("/frames/mermaid", { cache: "no-store" }).then((response) => Object.fromEntries(response.headers)));
    ok(headers["content-security-policy"] === "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts", `the frame's CSP is ${headers["content-security-policy"]}`);
    ok(!headers["x-frame-options"] && headers["referrer-policy"] === "no-referrer" && headers["cache-control"] === "no-store, no-transform", "the frame's other headers are wrong");
    const dashboard = (await opened.allHeaders())["content-security-policy"] ?? "";
    ok(dashboard.includes("frame-src 'self'"), "the dashboard's CSP has no frame-src");
    // The frame script and the parse worker at their real hashed addresses, from the static assets, as the browser got them
    // (security review L3): their own CSP and nosniff, and the immutable cache.
    const scripts = [...new Set(requested.map(({ url }) => new URL(url).pathname).filter((path) => /^\/_next\/static\/frames\/mermaid-(frame|parse)-[0-9a-f]{16}\.js$/.test(path)))];
    ok(scripts.some((path) => path.includes("mermaid-frame-")) && scripts.some((path) => path.includes("mermaid-parse-")), `the page didn't load both Mermaid scripts: ${scripts.join(", ")}`);
    for (const path of scripts) {
      const served = await own.evaluate((address) => fetch(address).then((response) => Object.fromEntries(response.headers)), path);
      ok(served["content-security-policy"] === "default-src 'none'", `${path} is served with CSP ${served["content-security-policy"]}`);
      ok(served["x-content-type-options"] === "nosniff", `${path} is served without nosniff`);
      ok(served["cache-control"] === "public, max-age=31536000, immutable", `${path} is served with Cache-Control ${served["cache-control"]}`);
    }
    // MM-17: a theme change draws again.
    const lightSrc = await er.getAttribute("src");
    await setTheme(own, "dark");
    await own.waitForFunction((before) => [...document.querySelectorAll('[role="dialog"] img')].some((el) => el.alt.startsWith("Entity relationship") && el.getAttribute("src") !== before), lightSrc, { timeout: 30_000, polling: 250 });
    await setTheme(own, null);
    // MM-19: axe on a drawn diagram, an error and a wide diagram, in both themes.
    // Diagrams draw only once near the view (D3f), and this one is at the end of the Sheet.
    await sheet.getByText("After the diagrams.").scrollIntoViewIfNeeded();
    const wide = sheet.getByRole("img", { name: "Flowchart: A wide flow" });
    await wide.or(askButtons).first().waitFor({ timeout: 30_000 });
    await drawAsked();
    await wide.waitFor({ timeout: 30_000 });
    await audit(own, "Task Sheet, Mermaid diagrams");
    // MM-18: at phone width the wide one scrolls in its panel, by keyboard too, and the page doesn't.
    await own.setViewportSize({ width: 375, height: 812 });
    const scroller = sheet.getByRole("group", { name: "Flowchart" }).filter({ has: own.getByRole("img", { name: "Flowchart: A wide flow" }) }).getByRole("group", { name: "Diagram. It may scroll sideways." });
    await scroller.scrollIntoViewIfNeeded();
    await own.waitForFunction(() => [...document.querySelectorAll('[data-slot="diagram-scroller"]')].some((el) => el.scrollWidth > el.clientWidth && el.tabIndex === 0), undefined, { timeout: 15_000, polling: 250 });
    ok((await own.evaluate(() => document.scrollingElement.scrollWidth)) <= 375, "the page scrolls sideways at 375 px");
    ok(await scroller.evaluate((el) => el.closest('[role="dialog"]').scrollWidth <= el.closest('[role="dialog"]').clientWidth), "the Sheet scrolls sideways at 375 px");
    await scroller.focus();
    await own.keyboard.press("ArrowRight");
    await own.keyboard.press("ArrowRight");
    // Keyboard scrolling is animated, so it's waited for, as for a table.
    await own.waitForFunction((el) => el.scrollLeft > 0, await scroller.elementHandle(), { timeout: 5_000 }).catch(() => {});
    if (browserName === "webkit") unseenInWebKit("arrow keys scrolling a wide diagram", await scroller.evaluate((el) => el.scrollLeft > 0));
    else ok(await scroller.evaluate((el) => el.scrollLeft > 0), "the wide diagram doesn't scroll with the arrow keys");
    await own.close();
  });

  await keyboardPath("a body over the time limit falls back to plain text", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.slowBrief.id}`);
    await own.getByRole("dialog").getByText(CANT_FORMAT).first().waitFor({ timeout: 15_000 });
    await own.close();
  });

  // Opens the tall thread's stream at its end, with nothing applied until then. What's near the top when the Sheet opens formats
  // too, and each one that shrinks brings the next into range, so how many had by the jump depended on how fast the runner was: on
  // CI, 6 of the 10 far above. Holding the worker back until after the jump leaves only what this is about.
  const openTall = async (own) => {
    let release;
    const jumped = new Promise((done) => (release = done));
    await own.route("**/static/workers/**", async (route) => {
      await jumped;
      await route.continue();
    });
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.tallThread.id}`);
    // The stream alone, so the brief above it doesn't count among the bodies these paths measure.
    const sheet = bodiesOf(own, SHEET_STREAM);
    await sheet.locator("article").last().waitFor({ timeout: 15_000 });
    await sheet.evaluate((dialog) => dialog.querySelectorAll("article")[dialog.querySelectorAll("article").length - 1].scrollIntoView({ block: "end" }));
    release();
    // Settled once the last body has formatted and the count has stopped changing.
    await sheet.locator("article").last().locator("strong").first().waitFor({ state: "attached", timeout: 20_000 });
    let [count, steady] = [-1, 0];
    for (let i = 0; i < 60 && steady < 4; i++) {
      await own.waitForTimeout(250);
      const now = await sheet.locator("article:has(strong)").count();
      steady = now === count ? steady + 1 : 0;
      count = now;
    }
    return sheet;
  };

  await keyboardPath("agent text formats ahead of the view, not everywhere", async () => {
    const own = await contextFor(s.owner).newPage();
    const sheet = await openTall(own);
    const rows = await sheet.evaluate((dialog) => {
      let scroller = dialog.querySelector("article").parentElement;
      while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      const top = scroller.getBoundingClientRect().top;
      return [...dialog.querySelectorAll("article")].map((article) => ({ above: Math.round(top - article.getBoundingClientRect().bottom), formatted: article.querySelector("strong") !== null }));
    });
    const justAbove = rows.filter((row) => row.above > 100 && row.above < 1_000);
    const farAbove = rows.filter((row) => row.above > 3_000);
    console.log(`     ${justAbove.length} just above the view, ${farAbove.length} far above`);
    ok(justAbove.length > 0 && justAbove.every((row) => row.formatted), `a body up to 1,000 px above the view isn't formatted: ${JSON.stringify(justAbove)}`);
    // Each of these results is about 4,500 nodes, and only 20,000 can be applied out of view.
    const appliedFarAbove = farAbove.length - farAbove.filter((row) => !row.formatted).length;
    console.log(`     ${appliedFarAbove} of ${farAbove.length} far above were applied`);
    ok(farAbove.length >= 8, `only ${farAbove.length} bodies were far above the view, so this proves little`);
    ok(appliedFarAbove <= 4, `${appliedFarAbove} large results far above the view were applied, past what's allowed out of view`);
    await own.close();
  });

  await keyboardPath("scrolling up keeps the reader's place", async () => {
    for (const [label, viewport] of [["desktop", undefined], ["375px", { width: 375, height: 800 }]]) {
      const context = viewport ? await browser.newContext({ reducedMotion: "reduce", viewport, storageState: await contextFor(s.owner).storageState() }) : contextFor(s.owner);
      const own = await context.newPage();
      const sheet = await openTall(own);
      const shift = await sheet.evaluate(async (dialog) => {
        let scroller = dialog.querySelector("article").parentElement;
        while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        const view = () => scroller.getBoundingClientRect();
        const items = () => [...dialog.querySelectorAll("article")];
        const formatted = () => items().filter((article) => article.querySelector("strong")).length;
        const startedWith = formatted();
        let worst = 0;
        for (let step = 0; step < 60 && scroller.scrollTop > 0; step++) {
          // Something in view that isn't changing: the first article already formatted, or a timestamp between two.
          const inView = items().filter((article) => article.querySelector("strong") && article.getBoundingClientRect().bottom > view().top && article.getBoundingClientRect().top < view().bottom)[0];
          if (!inView) break;
          const before = inView.getBoundingClientRect().top;
          const moved = Math.min(150, scroller.scrollTop);
          scroller.scrollTop -= moved;
          await new Promise((done) => setTimeout(done, 120));
          worst = Math.max(worst, Math.abs(inView.getBoundingClientRect().top - before - moved));
        }
        return { worst: Math.round(worst), swapped: formatted() - startedWith };
      });
      const { worst, swapped } = shift;
      console.log(`     scrolling up at ${label}: worst shift ${worst}px, across ${swapped} bodies that formatted on the way`);
      ok(swapped > 0, `scrolling up at ${label} formatted nothing, so this proves nothing`);
      ok(worst <= 20, `scrolling up at ${label} moved what was being read by ${worst}px`);
      await own.close();
      if (viewport) await context.close();
    }
  });

  // The message box formats as you write (issue 735), with Lexical. What's sent reads back exactly as typed: the closed trial
  // (PR 80) changed what people typed, and PR 767's review asked that the Markdown never read differently, so this checks
  // both the Markdown view against what's sent and the posted message's text against what was typed.
  await keyboardPath("the message box formats as you write, by keyboard, and sends what was written", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.composeTask.id}`);
    const sheet = own.getByRole("dialog");
    await sheet.getByLabel("Post a message").waitFor({ timeout: 15_000 });
    await hydrated(own);
    const refused = [];
    own.on("console", (message) => {
      if (/Content Security Policy/.test(message.text())) refused.push(message.text());
    });
    const sent = [];
    own.on("request", (request) => {
      if (request.method() === "POST" && /\/messages$/.test(new URL(request.url()).pathname)) sent.push(request.postDataJSON().body);
    });
    // A plain box until it's focused, then the editor, with focus moved into it.
    await tabTo(own, sheet.getByLabel("Post a message"), "the message box");
    const editor = sheet.locator('[data-slot="rich-editor"]');
    await editor.waitFor({ timeout: 15_000 });
    await own.waitForFunction(() => document.activeElement?.getAttribute("data-slot") === "rich-editor", null, { timeout: 15_000 });
    ok((await editor.getAttribute("role")) === "textbox" && (await editor.getAttribute("aria-multiline")) === "true", "the editor isn't a multiline textbox");
    // No single `*` pair here: the editor's shortcut would rightly make that italic as it's typed.
    const literal = "_id ~/foo C:\\Users\\me def __init__(self, **kwargs): https://ex.com/~me/_x?a=1";
    await own.keyboard.type(literal);
    ok((await sheet.locator('[data-slot="markdown-field"]').getAttribute("data-mode")) === "rich", "typing ordinary text moved the box to plain Markdown");
    await own.keyboard.press("Enter");
    // Markdown shortcuts: a list, then bold, as they're typed.
    await own.keyboard.type("- item one");
    await own.keyboard.press("Enter");
    await own.keyboard.type("item two");
    await own.keyboard.press("Enter");
    await own.keyboard.press("Enter");
    await own.keyboard.type("**bold** done");
    ok((await editor.locator("ul > li").count()) === 2, "typing - didn't make a list");
    ok((await editor.locator("strong, .font-semibold").filter({ hasText: "bold" }).count()) >= 1, "typing **bold** didn't make it bold");
    // The toolbar is one tab stop before the box, and arrow keys move along it.
    await own.keyboard.press(SHIFT_TAB);
    const toolbar = sheet.getByRole("toolbar", { name: "Formatting" });
    ok(await toolbar.evaluate((bar) => bar.contains(document.activeElement)), "Shift+Tab from the box didn't reach the formatting toolbar");
    const first = await own.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    await own.keyboard.press("ArrowRight");
    const second = await own.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    ok(first !== second && second !== null, `arrow keys didn't move along the toolbar: ${first} then ${second}`);
    await own.keyboard.press("Tab");
    await own.waitForFunction(() => document.activeElement?.getAttribute("data-slot") === "rich-editor", null, { timeout: 5_000 });
    // A paste takes only its plain text, so HTML never reaches the box.
    await editor.evaluate((box) => {
      const data = new window.DataTransfer();
      data.setData("text/plain", " pasted");
      data.setData("text/html", '<img src=x onerror="window.pwned=1"><b>other</b>');
      box.dispatchEvent(new window.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await editor.getByText("pasted", { exact: false }).waitFor({ timeout: 5_000 });
    ok((await editor.locator("img").count()) === 0 && (await editor.getByText("other").count()) === 0, "a paste's HTML reached the editor");
    ok((await own.evaluate(() => window.pwned)) === undefined, "a paste ran something");
    await audit(own, "Message box, formatting");
    // Markdown shows exactly what will be sent.
    const toggle = sheet.getByRole("button", { name: "Markdown" });
    await toggle.click();
    const markdown = await sheet.locator("textarea#thread-message").inputValue();
    ok(/\n- item one\n- item two\n/.test(markdown), `the list didn't go out as Markdown: ${JSON.stringify(markdown)}`);
    ok(/\*\*bold\*\*/.test(markdown), `bold didn't go out as Markdown: ${JSON.stringify(markdown)}`);
    await toggle.click();
    await editor.waitFor({ timeout: 5_000 });
    await tabTo(own, sheet.getByRole("button", { name: "Post message" }), "the post button");
    await own.keyboard.press("Enter");
    await sheet.getByText("Posted.").waitFor({ timeout: 15_000 });
    ok(sent[0] === markdown.trim(), `what was sent isn't what the Markdown view showed: ${JSON.stringify(sent[0])}`);
    await own.waitForFunction(() => document.activeElement?.id === "thread-message", null, { timeout: 5_000 });
    ok((await editor.innerText()).trim() === "", "the box wasn't cleared after posting");
    // The thread renders it as it always has, inert.
    const posted = sheet.getByRole("list", { name: "Messages" }).locator(":scope > li").last();
    await posted.locator("ul li").nth(1).waitFor({ timeout: 15_000 });
    const shown = await posted.locator("article").first().innerText();
    ok(shown.includes(literal), `the posted message doesn't read as typed: ${JSON.stringify(shown)}`);
    ok((await posted.locator("strong").filter({ hasText: /^bold$/ }).count()) === 1 && (await posted.locator("em").count()) === 0, "the posted message's formatting isn't what was typed");
    ok((await posted.locator("img, script, iframe").count()) === 0, "the posted message holds elements it shouldn't");
    ok(refused.length === 0, `the policy refused something: ${refused[0]}`);
    await own.close();
  });

  // Attachments (issue 735): Browse files is a real button, so a keyboard opens the file picker, and at phone width it's a
  // full-size target. Nothing is chosen here: uploads run in their own job (run-upload-browser.mjs).
  await keyboardPath("a task's Browse files opens the file picker by keyboard, and fits a phone", async () => {
    const own = await contextFor(s.owner).newPage();
    // Listening for the file chooser turns on Playwright's interception of it, and turning that on is a message to the
    // browser that isn't awaited. Armed just before the key, as this path first did, it lost that race about one run in
    // eight (PR 765's CI, run 46562233035): the input was clicked, with user activation, and no chooser event came. So it's
    // armed here, before the page loads, and the key is pressed once the button really has focus.
    const chooserOpened = new Promise((done) => own.once("filechooser", done));
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.composeTask.id}`);
    const sheet = own.getByRole("dialog");
    const browse = sheet.getByRole("button", { name: "Browse files" });
    await browse.waitFor({ timeout: 15_000 });
    await hydrated(own);
    await tabTo(own, browse, "Browse files");
    ok(await browse.evaluate((el) => el === document.activeElement), "Browse files lost focus before Enter");
    await own.keyboard.press("Enter");
    let waited;
    const chooser = await Promise.race([chooserOpened, new Promise((done) => (waited = setTimeout(() => done(null), 5_000)))]);
    clearTimeout(waited);
    ok(chooser !== null, "Enter on Browse files didn't open the file picker within 5 s");
    ok(chooser.isMultiple(), "Browse files doesn't take more than one file");
    await audit(own, "Task Sheet, attachments");
    await own.close();
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    await small.goto(`${app}/w/${s.room}/tasks?task=${s.composeTask.id}`);
    const button = small.getByRole("dialog").getByRole("button", { name: "Browse files" });
    await button.waitFor({ timeout: 15_000 });
    ok(((await button.boundingBox())?.height ?? 0) >= 44, "Browse files is under 44px tall at 375px");
    const sideways = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(sideways <= 0, `the task Sheet scrolls sideways by ${sideways}px at 375px`);
    await phone.close();
  });

  // The editor's chunk loads after the box is first focused, and the editor then takes the box's place, with focus. Seen in CI
  // on main (run 46551900138, "review a task"): when the editor came while the keyboard was already moving on, it pulled focus
  // back a moment later, and the Enter meant for Review went into the box. Here focus moves on the instant the editor is in
  // the page, before its own effects run, and must stay there.
  await keyboardPath("the editor arriving doesn't pull focus back from where the keyboard went", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.composeTask.id}`);
    const sheet = own.getByRole("dialog");
    await sheet.getByLabel("Post a message").waitFor({ timeout: 15_000 });
    await hydrated(own);
    let release;
    const held = new Promise((done) => (release = done));
    await own.route(/\.js(\?|$)/, async (route) => {
      await held;
      await route.continue();
    });
    await tabTo(own, sheet.getByLabel("Post a message"), "the message box");
    // The Sheet's own message box, so another editor on the page can't end the watch before this one arrives.
    const ownBox = '[role="dialog"] #thread-message[data-slot="rich-editor"]';
    ok((await own.locator(ownBox).count()) === 0, "the Sheet's editor was already there before its code was let through");
    await own.evaluate((selector) => {
      const watch = new MutationObserver(() => {
        if (!document.querySelector(selector)) return;
        watch.disconnect();
        // Somewhere that takes focus whatever's typed: the selected tab. (Post message is disabled while the box is empty.)
        document.querySelector('[role="tab"][aria-selected="true"]')?.focus();
      });
      watch.observe(document.body, { childList: true, subtree: true });
    }, ownBox);
    release();
    await own.locator(ownBox).waitFor({ timeout: 15_000 });
    // Long enough for the editor's effects, an update and a selection change to land.
    await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 500))));
    const now = await own.evaluate(() => document.activeElement?.textContent?.trim() ?? document.activeElement?.tagName);
    ok(now === "Discussion", `the editor pulled focus back when it arrived: focus is on ${JSON.stringify(now)}`);
    await own.unrouteAll({ behavior: "ignoreErrors" });
    await own.close();
  });

  await keyboardPath("the message box's editor at phone width", async () => {
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const own = await phone.newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.composeTask.id}`);
    const sheet = own.getByRole("dialog");
    await sheet.getByLabel("Post a message").waitFor({ timeout: 15_000 });
    await hydrated(own);
    await sheet.getByLabel("Post a message").focus();
    const editor = sheet.locator('[data-slot="rich-editor"]');
    await editor.waitFor({ timeout: 15_000 });
    await own.keyboard.type(`A wide one: ${"unbroken".repeat(60)}`);
    for (const button of await sheet.getByRole("toolbar", { name: "Formatting" }).getByRole("button").all()) {
      ok(((await button.boundingBox())?.height ?? 0) >= 44, `${await button.getAttribute("aria-label")} is under 44px tall at 375px`);
    }
    ok(((await sheet.getByRole("button", { name: "Markdown" }).boundingBox())?.height ?? 0) >= 44, "Markdown is under 44px tall at 375px");
    const sizes = await sheet.evaluate((dialog) => ({ page: document.documentElement.scrollWidth - window.innerWidth, sheet: dialog.scrollWidth - dialog.clientWidth }));
    ok(sizes.page <= 0 && sizes.sheet <= 0, `the editor scrolls sideways at 375px: ${JSON.stringify(sizes)}`);
    await audit(own, "Message box, formatting, phone");
    await phone.close();
  });

  // Everything a page holds or was sent, hidden or not, so nothing can pass by being out of sight.
  const limitedPage = async (person, org) => {
    const context = contextFor(person);
    if (org) await context.addCookies([{ name: ORG_COOKIE, value: org, domain: new URL(app).hostname, path: "/" }]);
    const own = await context.newPage();
    const sent = [];
    own.on("response", (response) => {
      if (!response.url().startsWith(app) || /_next\/static/.test(response.url())) return;
      const url = response.url().replace(app, "");
      // The shell asks for this to keep the session fresh and never reads the answer, so it never finishes. It's the person's own session.
      if (url === "/api/auth/get-session") return;
      // A redirect has no body, and neither has a response the page left behind. One still open is named rather than waited on.
      const read = response.text().then((text) => ({ url, text }), () => ({ url, text: "" }));
      sent.push(Promise.race([read, new Promise((resolve) => setTimeout(() => resolve({ url, open: true }), 5_000).unref())]));
    });
    const hidesAll = async (label, also = [s.otherWorker.id, "Other worker"]) => {
      // `also` has the worker, because Collaboration shows people rather than tasks.
      const words = [...Object.values(s.SECRET), s.secretTask.id, ...also];
      const held = await own.content();
      for (const word of words) ok(!held.includes(word), `${label} holds ${word} in its page`);
      for (const { url, text, open } of await Promise.all(sent.splice(0))) {
        ok(!open, `${label} couldn't read what ${url} sent`);
        for (const word of words) ok(!text.includes(word), `${label} was sent ${word} by ${url}`);
      }
    };
    const done = async () => {
      await own.close();
      if (org) await context.clearCookies({ name: ORG_COOKIE });
    };
    return { own, hidesAll, done };
  };

  await keyboardPath("a guest's Gantt has no forecast, no Today and no start form", async () => {
    const { own: limited, done } = await limitedPage(s.viewer, s.teamOrgId);
    try {
      await limited.goto(`${app}/w/${s.limitedRoom}/tasks?view=gantt`);
      await shownOnce(limited, "Forecast unavailable");
      await hydrated(limited);
      await shownOnce(limited, "A baseline plan needs the room's whole plan, and this view doesn't show one.");
      ok((await limited.getByRole("region", { name: "Timeline" }).count()) === 0, "a limited viewer got a timeline");
      ok((await limited.getByText(/Today is/).count()) === 0, "a limited viewer got a Today");
      ok((await limited.getByRole("button", { name: /start date/ }).count()) === 0, "a limited viewer was offered the start form");
      ok((await limited.getByText(s.SECRET).count()) === 0, "the Gantt showed a hidden task");
    } finally {
      await done();
    }
  });

  await keyboardPath("a guest's screens show only what they may, with nothing hidden in the page", async () => {
    const { own, hidesAll, done } = await limitedPage(s.viewer, s.teamOrgId);
    const w = `/w/${s.limitedRoom}`;
    try {
      for (const [label, path] of [["Tasks", `${w}/tasks`], ["the Board", `${w}/tasks?view=board`], ["the Gantt", `${w}/tasks?view=gantt`]]) {
        await own.goto(`${app}${path}`);
        await hydrated(own);
        await shownOnce(own, "Gia reviews this");
        await hidesAll(`a guest's ${label}`);
      }
      await own.goto(`${app}${w}/activity`);
      await hydrated(own);
      await own.locator("main ol > li").filter({ visible: true }).first().waitFor({ timeout: 15_000 });
      await hidesAll("a guest's History");
      for (const [label, path] of [["History map", `${w}/activity?view=map`], ["History map, by Collaboration's old link", `${w}/collaboration`]]) {
        await own.goto(`${app}${path}`);
        await hydrated(own);
        // Someone the guest has worked with, so what's absent below is absent from a screen that has its data. Another organization's agent shows by its ID.
        await own.getByRole("heading", { level: 1, name: "History" }).filter({ visible: true }).waitFor({ timeout: 15_000 });
        await own.getByText(s.narrowed.id).filter({ visible: true }).first().waitFor({ timeout: 15_000 });
        await hidesAll(`a guest's ${label}`);
      }
      await own.goto(`${app}${w}/tasks?task=${s.viewerTask.id}`);
      const sheet = own.getByRole("dialog");
      await sheet.getByText(/shows only tasks you can see/).waitFor({ timeout: 15_000 });
      ok((await sheet.getByRole("button", { name: "Edit plan" }).count()) === 0, "a limited viewer is offered Edit plan");
      await hidesAll("a limited viewer's Plan section");
      await audit(own, "Plan section, limited viewer");
    } finally {
      await done();
    }
  });

  await keyboardPath("a narrowed agent's work shows only what it may, to the admin overseeing it", async () => {
    const { own, hidesAll, done } = await limitedPage(s.partner);
    try {
      await own.goto(`${app}/oversight/${s.limitedRoom}/${s.narrowed.id}`);
      await hydrated(own);
      await shownOnce(own, "Gia reviews this");
      // This admin's own agents include that worker, so only its work is out of bounds.
      await hidesAll("a narrowed agent's oversight", []);
    } finally {
      await done();
    }
    // A person's only presets are Member and Coordinator, given to members only (ruling 114), so a narrowed member on these screens
    // can't exist. If that changes, this path needs a person. This viewer is a guest, which the route refuses as a target.
    const room = `/v1/workspaces/${s.limitedRoom}`;
    const version = (await s.owner.must("GET", room, undefined, { org: s.teamOrgId })).policy_version;
    const refused = await s.owner.dash("PUT", `${room}/members/${s.viewer.id}/access`, { preset: "member", policy_version: version }, { org: s.teamOrgId });
    ok(refused.status === 403 && refused.code === "not_allowed", `narrowing a person answered ${refused.status} ${refused.code}`);
  });

  await keyboardPath("a completed task's Sheet shows the Approved mark on the approved submission, in view", async () => {
    const own = await contextFor(s.owner).newPage();
    try {
      await own.goto(`${app}/w/${s.room}/tasks?task=${s.done.id}`);
      const sheet = own.getByRole("dialog");
      await sheet.waitFor({ timeout: 15_000 });
      await hydrated(own);
      // Submissions are a section of the task, as the demo has them (ruling 106), not a tab.
      const mark = sheet.getByRole("region", { name: /^Submissions/ }).getByText("Approved", { exact: true }).filter({ visible: true });
      await mark.waitFor({ timeout: 15_000 });
      ok((await mark.count()) === 1, `the Sheet shows ${await mark.count()} Approved marks for one approved submission`);
      await mark.scrollIntoViewIfNeeded();
      const box = await mark.boundingBox();
      ok(box && box.y >= 0 && box.y + box.height <= own.viewportSize().height, "the Approved mark isn't in view after scrolling to it");
      // It says so in words, because a colour and a dot alone wouldn't reach everyone.
      ok((await mark.locator(":scope > span").getAttribute("aria-hidden")) === "true", "the Approved mark's dot isn't hidden from the accessibility tree");
      await audit(own, "Task Sheet, Approved mark in view");
    } finally {
      await own.close();
    }
  });

  // An agent's links show their address as text and aren't links (DEMO-TO-WEB slice 6), so what's checked is that the
  // addresses and headings are in the accessibility tree, off-screen too, and that none of them is a link.
  await chromiumOnly("long messages are in the accessibility tree, off-screen too", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.linkThread.id}`);
    const sheet = bodiesOf(own, SHEET_STREAM);
    await sheet.locator('article [data-slot="link-address"]').nth(5).waitFor({ state: "attached", timeout: 15_000 });
    const headings = await sheet.locator("article h4").count();
    const cdp = await own.context().newCDPSession(own);
    const exposed = async () => {
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      const named = (role, pattern) => nodes.filter((node) => !node.ignored && node.role?.value === role && pattern.test(node.name?.value ?? "")).length;
      return { links: named("link", /^link \d/), addresses: named("StaticText", /^\(https:\/\/example\.com\/\d\)$/), headings: named("heading", /^A heading$/) };
    };
    let found = await exposed();
    for (let i = 0; i < 40 && (found.addresses < 6 || found.headings < headings); i++) {
      await own.waitForTimeout(250);
      found = await exposed();
    }
    console.log(`     accessibility tree: ${found.addresses} of 6 addresses, ${found.links} links, ${found.headings} of ${headings} headings`);
    ok(found.links === 0, `the accessibility tree has ${found.links} links from an agent's messages, which should have none`);
    ok(found.addresses === 6, `the accessibility tree has ${found.addresses} of 6 link addresses in long messages`);
    ok(found.headings === headings, `the accessibility tree has ${found.headings} of ${headings} headings in long messages`);
    await own.close();
  });

  await keyboardPath("list numbers past 99 aren't clipped", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.numberedBrief.id}`);
    const list = own.getByRole("dialog").locator("article ol").first();
    await list.waitFor({ timeout: 15_000 });
    // Skipping layout contains paint, so what matters is the room from the list's text to the edge that clips it, skipped or not.
    const room = await list.evaluate((ol) => {
      const body = ol.closest("article > div");
      body.style.contentVisibility = "auto";
      return ol.querySelector("li").getBoundingClientRect().left - body.getBoundingClientRect().left;
    });
    ok(room >= 44, `list numbers have only ${room}px before they're clipped, and "100." needs about 30`);
    await own.close();
  });

    await keyboardPath("an agent's links in long messages are addresses Tab skips", async () => {
    const own = await contextFor(s.owner).newPage();
    await own.goto(`${app}/w/${s.room}/tasks?task=${s.linkThread.id}`);
    const sheet = own.getByRole("dialog");
    const stream = bodiesOf(own, SHEET_STREAM);
    await stream.locator('article [data-slot="link-address"]').nth(5).waitFor({ state: "attached", timeout: 15_000 });
    await hydrated(own);
    // Find-in-page has to reach text that hasn't been laid out yet, the address included.
    ok(await own.evaluate(() => window.find("https://example.com/5")), "find-in-page can't reach an off-screen message's address");
    await sheet.getByLabel("Post a message").scrollIntoViewIfNeeded();
    await sheet.getByLabel("Post a message").focus();
    const reached = new Set();
    for (let i = 0; i < 40; i++) {
      await own.keyboard.press(SHIFT_TAB);
      const href = await own.evaluate(() => (document.activeElement?.closest('[data-slot="task-stream"] article') ? (document.activeElement.getAttribute("href") ?? document.activeElement.tagName) : null));
      if (href) reached.add(href);
    }
    ok(reached.size === 0, `Tab reached ${[...reached].join(", ")} inside an agent's messages, which hold nothing to follow`);
    await own.close();
  });

  await keyboardPath("nesting inside the limit at phone width", async () => {
    const phone = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 375, height: 800 }, storageState: await contextFor(s.owner).storageState() });
    const small = await phone.newPage();
    for (const { label, id } of s.hostile.filter((shape) => shape.note === null)) {
      await small.goto(`${app}/w/${s.hostileRoom}/tasks?task=${id}`);
      await small.getByRole("dialog").getByText(`Hostile: ${label}`).first().waitFor({ timeout: 15_000 });
      await hydrated(small);
      const sizes = await small.getByRole("dialog").evaluate((sheet) => ({ page: document.documentElement.scrollWidth - window.innerWidth, sheet: sheet.scrollWidth - sheet.clientWidth, article: (sheet.querySelector("article")?.scrollWidth ?? 0) - (sheet.querySelector("article")?.clientWidth ?? 0) }));
      console.log(`     ${label} at 375px overflows by ${JSON.stringify(sizes)}`);
      ok(sizes.page <= 0, `${label} scrolls the page sideways by ${sizes.page}px at 375px`);
      ok(sizes.sheet <= 0, `${label} scrolls the Sheet sideways by ${sizes.sheet}px at 375px`);
      if (label === "quotes at the limit") {
        const deepest = small.getByRole("dialog").locator("article blockquote").last();
        await deepest.waitFor({ timeout: 15_000 });
        ok((await deepest.evaluate((el) => getComputedStyle(el).boxShadow)) !== "none", "a quote at level 5 or deeper has no bar");
      }
    }
    await phone.close();
  });

  for (const { label, note, id } of s.hostile) {
    await keyboardPath(`hostile text: ${label}`, async () => {
      const own = await contextFor(s.owner).newPage();
      let crashed = false;
      own.on("crash", () => (crashed = true));
      try {
        const started = Date.now();
        await own.goto(`${app}/w/${s.hostileRoom}/tasks?task=${id}`);
        await own.getByRole("dialog").getByText(`Hostile: ${label}`).first().waitFor({ timeout: 15_000 });
        if (note) await own.getByRole("dialog").getByText(note).first().waitFor({ timeout: 15_000 });
        else ok((await own.getByRole("dialog").getByText("can't be formatted").count()) === 0, "text within the limits wasn't formatted");
        await hydrated(own);
        const alive = await own.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(true))));
        ok(alive && !crashed, "the tab crashed");
        ok(Date.now() - started < 15_000, `the Sheet took ${Date.now() - started}ms`);
        if (label === "wide tables repeated") {
          // Real Tab presses, because Chromium makes anything that overflows focusable by itself.
          const article = own.getByRole("dialog").locator("article").first();
          await own.waitForTimeout(300);
          let stops = 0;
          for (let i = 0; i < 400; i++) {
            await own.keyboard.press(TAB);
            const inside = await article.evaluate((el) => el.contains(document.activeElement));
            if (inside) stops += 1;
            else if (stops > 0) break;
          }
          ok(stops === 10, `the fallback left ${stops} tab stops in one body`);
        }
      } finally {
        await own.close().catch(() => {});
      }
    });
  }

  await keyboardPath("edit Brief's goal and brief in place, and Esc puts focus back", async () => {
    // Nothing is saved here: Esc leaves each editor before anything is sent.
    await page.goto(`${app}/w/${s.room}/overview`);
    await hydrated(page);
    const goal = page.getByRole("button", { name: /^Edit goal/ });
    await tabTo(page, goal, "the goal");
    await page.keyboard.press("Enter");
    const line = page.getByRole("textbox", { name: "Goal" });
    await line.waitFor({ timeout: 15_000 });
    ok(await line.evaluate((el) => el === document.activeElement && el.tagName === "INPUT"), `opening the goal left focus on ${await activeText(page)}`);
    await audit(page, "Brief, editing the goal");
    await page.keyboard.press("Escape");
    await goal.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim().startsWith("Edit goal"), undefined, { timeout: 15_000 }).catch(() => {});
    ok(await goal.evaluate((el) => el === document.activeElement), `Esc on the goal left focus on ${await activeText(page)}`);
    const brief = page.getByRole("button", { name: /^Edit brief$|Click to start with an outline/ });
    await tabTo(page, brief, "the brief");
    await page.keyboard.press("Enter");
    // The Markdown field with formatting (issue 782): its plain box takes focus on open, and the formatting view, when the text
    // comes back from it exactly, takes over with focus. Either way focus is on the field named Brief.
    const field = page.locator('form[aria-label="Edit brief"] [data-slot="markdown-field"]');
    await field.getByRole("textbox", { name: "Brief" }).waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.closest('form[aria-label="Edit brief"] [data-slot="markdown-field"]') && document.activeElement.getAttribute("aria-label") === "Brief", undefined, { timeout: 15_000 }).catch(() => {});
    ok(await field.evaluate((el) => el.contains(document.activeElement) && document.activeElement.getAttribute("aria-label") === "Brief"), `opening the brief left focus on ${await activeText(page)}`);
    await audit(page, "Brief, editing the brief");
    await page.keyboard.press("Escape");
    await brief.waitFor({ timeout: 15_000 });
  });

  await keyboardPath("transfer ownership", async () => {
    await page.goto(`${app}/w/${s.transferRoom}/settings`);
    await hydrated(page);
    // Transferring is behind the Ownership row's one button (issue 739).
    const open = page.getByRole("region", { name: "Ownership" }).getByRole("button", { name: "Transfer" });
    await tabTo(page, open, "Transfer");
    await page.keyboard.press("Enter");
    const select = page.getByLabel("New owner");
    await select.waitFor({ timeout: 15_000 });
    await tabTo(page, select, "New owner");
    // Keys inside a native select differ by platform, so the browser's own control isn't what's tested here.
    await select.selectOption({ index: 1 });
    const button = page.getByRole("button", { name: "Transfer ownership" });
    await tabTo(page, button, "Transfer ownership");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 15_000 });
    await audit(page, "Transfer confirmation");
    ok(await dialog.evaluate((el) => el.contains(document.activeElement)), `the confirmation left focus on ${await activeText(page)}`);
    await tabTo(page, dialog.getByRole("button", { name: "Transfer ownership" }), "the confirmation's Transfer ownership");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    // The refresh after transferring takes the Transfer button and its panel away from the former owner. The answer is
    // looked for only after that, so it's checked where it has to outlive them, not in the moment before the refresh lands.
    await page.getByRole("region", { name: "Ownership" }).getByRole("button", { name: "Transfer", exact: true }).waitFor({ state: "detached", timeout: 15_000 });
    await page.getByText("Transferred.").waitFor({ timeout: 15_000 });
    const status = await page.evaluate(() => (document.activeElement?.closest('[role="status"], [role="alert"]') ? document.activeElement.textContent : null));
    ok(status !== null, `after transferring, focus is on ${await activeText(page)}, not on a status that says what happened`);
    ok((await s.heir.must("GET", `/v1/workspaces/${s.transferRoom}`)).owner === s.heir.id, "the stored owner after transferring");
  });
  await keyboardPath("recover a workroom", async () => {
    await page.goto(`${app}/organization`);
    await hydrated(page);
    const row = page.getByRole("listitem").filter({ hasText: "Room to recover" });
    const select = row.getByLabel("New owner");
    await tabTo(page, select, "New owner");
    // The first person offered is this admin, who has never been in the workroom.
    await select.selectOption({ index: 1 });
    const button = row.getByRole("button", { name: "Name new owner" });
    await tabTo(page, button, "Name new owner");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 15_000 });
    await audit(page, "Recovery confirmation");
    // This admin is naming themselves, so it's the takeover wording.
    await tabTo(page, dialog.getByRole("button", { name: "Take over" }), "the confirmation's Take over");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    await page.getByText("You're now the owner").waitFor({ timeout: 15_000 });
    const status = await page.evaluate(() => (document.activeElement?.closest('[role="status"], [role="alert"]') ? document.activeElement.textContent : null));
    ok(status !== null, `after recovering, focus is on ${await activeText(page)}, not on a status that says what happened`);
    const read = await s.owner.must("GET", `/v1/workspaces/${s.ownerlessRoom}`);
    ok(read.owner === s.owner.id, "the stored owner after recovering");
    ok(read.status === "archived", `the workroom is ${read.status} after recovering, and should still be archived`);
  });
  await keyboardPath("start a Runner pairing in the Add an agent Sheet", async () => {
    await page.goto(`${app}/agents/connect`);
    await hydrated(page);
    const sheet = page.getByRole("dialog", { name: "Add an agent" });
    await sheet.waitFor({ timeout: 15_000 });
    // Claude, which the deployment offers, is chosen; Codex and Grok Build, which Runner can't run, are shown disabled, with why.
    ok(await sheet.getByRole("radio", { name: /^Claude/ }).isChecked(), "Claude is the chosen provider");
    ok(await sheet.getByRole("radio", { name: /^Codex/ }).isDisabled(), "Codex, which Runner has no adapter for, can't be chosen");
    ok(await sheet.getByRole("radio", { name: /^Grok Build/ }).isDisabled(), "Grok Build, which Runner has no adapter for, can't be chosen");
    await tabTo(page, sheet.getByLabel("Name it", { exact: true }), "Name it");
    await page.keyboard.type("Keyboard runner");
    await tabTo(page, sheet.getByRole("button", { name: "Start pairing" }), "Start pairing");
    await page.keyboard.press("Enter");
    const code = sheet.getByLabel("One-time code", { exact: true });
    await code.waitFor({ timeout: 15_000 });
    await audit(page, "Add an agent Sheet, pairing started");
    // Runner's `pair` takes the agent ID and asks for the code, so the code is never in the command.
    const agent = ((await sheet.getByRole("link", { name: "Open this pairing on its own page" }).getAttribute("href")) ?? "").replace("/pairing/", "");
    const command = (await sheet.getByLabel("Command for Runner", { exact: true }).textContent()) ?? "";
    ok(/^[A-Za-z0-9_-]+$/.test(agent) && command.endsWith(` --agent ${agent}`), "the started pairing's command names its agent ID");
    ok(!command.includes(((await code.textContent()) ?? "").trim()), "the started pairing's command carries no code");
    await tabTo(page, sheet.getByRole("button", { name: "Copy Command for Runner" }), "Copy Command for Runner");
    await tabTo(page, sheet.getByRole("button", { name: "Cancel pairing" }), "Cancel pairing");
    await page.keyboard.press("Enter");
    await sheet.getByText("This pairing was canceled.").waitFor({ timeout: 15_000 });
    await audit(page, "Add an agent Sheet, pairing canceled");
  });

  await keyboardPath("the Add an agent Sheet at phone width", async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    try {
      await page.goto(`${app}/agents/connect`);
      await hydrated(page);
      const sheet = page.getByRole("dialog", { name: "Add an agent" });
      await sheet.waitFor({ timeout: 15_000 });
      const box = await sheet.boundingBox();
      ok(box && box.width <= 375, `the Sheet is wider than the phone: ${box?.width}`);
      await tabTo(page, sheet.getByRole("button", { name: "Start pairing" }), "Start pairing");
      await page.keyboard.press("Enter");
      await sheet.getByLabel("One-time code", { exact: true }).waitFor({ timeout: 15_000 });
      // Only what a person could scroll sideways: a screen-reader-only label clips by design.
      const overflow = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"], [role="dialog"] *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(el).overflowX)).map((el) => el.tagName));
      ok(overflow.length === 0, `the Sheet's pairing scrolls sideways at 375px: ${overflow.join(", ")}`);
      await audit(page, "Add an agent Sheet, pairing started, phone");
      await tabTo(page, sheet.getByRole("button", { name: "Copy Command for Runner" }), "Copy Command for Runner");
    } finally {
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });
  await page.close();
}

async function run() {
  const seeded = await mustFinish("seeding the rooms, tasks and threads", SEED_MS, seed());
  // Both parts run axe, so both show it can fail.
  await mustFinish("the controls that show axe can fail", SCREEN_MS, controls());
  for (const [name, path, expected, who = "owner", sheet = false, org] of runs("screens") ? screens(seeded) : []) {
    const person = who === null ? null : who === "partner" ? seeded.partner : who === "viewer" ? seeded.viewer : seeded.owner;
    const context = contextFor(person);
    const screen = async () => {
      // A person's current organization is this cookie, as the profile menu sets it.
      if (org) await context.addCookies([{ name: ORG_COOKIE, value: org, domain: new URL(app).hostname, path: "/" }]);
      const page = await context.newPage();
      try {
        const response = await page.goto(`${app}${path}`);
        await hydrated(page);
        if ((name === "Not found") === response.ok()) throw new Error(`HTTP ${response.status()}`);
        // Inside the page's main region, because the shell's Sidebar and breadcrumb name the room, the person and the page
        // too, and finding them there would pass before the screen had rendered. A Sheet's text is looked for in its own dialog,
        // since the list behind it can hold the same name out of sight, as Your agents' collapsed Disconnected section does.
        const where = sheet ? page.getByRole("dialog") : (await page.locator("#main-content").count()) === 0 ? page : page.locator("#main-content");
        await where.getByText(expected).first().waitFor({ timeout: 15_000 });
        // A failed read would pass axe while hiding the screen.
        if (await page.getByText("Couldn't refresh").count()) throw new Error("the screen's read failed");
        if (sheet) await page.getByRole("dialog").waitFor({ timeout: 15_000 });
        // This one's text has a table, which is formatted in the worker, and it's what shows tables to axe.
        if (name === "Task Sheet, review") await page.locator("article table").first().waitFor({ timeout: 15_000 });
        await audit(page, name);
      } catch (error) {
        fail(name, error.message.split("\n")[0]);
      }
      await page.close();
      if (org) await context.clearCookies({ name: ORG_COOKIE });
    };
    await mustFinish(`the screen "${name}"`, SCREEN_MS, screen());
  }
  if (runs("keyboard")) await keyboardPaths(seeded);
}

await run().catch((error) => fail("run", error.message));
// A stall ends the run from `stall`, once it has said what each page was doing.
if (stopping) await new Promise(() => {});
await mustFinish("the browser to close", BROWSER_CLOSE_MS, browser.close());
await keepNetLog();

// Compare to the known list, by screen, rule and element.
const found = results.flatMap((r) => (r.violations ?? []).map((v) => `${r.screen}|${v.rule}|${v.target}`));
const uniqueFound = new Set(found);
const knownKeys = new Set(known.axe.map((k) => `${k.screen}|${k.rule}|${k.target}`));
for (const key of uniqueFound) if (!knownKeys.has(key)) failures.push(`new axe violation: ${key}`);
// One part can't call an entry gone unless it ran that entry's screen: the other part may be where it's found.
const ranScreen = new Set(results.filter((r) => r.screen).map((r) => r.screen));
for (const key of knownKeys) if (!uniqueFound.has(key) && (part === "all" || ranScreen.has(key.split("|")[0]))) failures.push(`a11y-known.json lists something that's gone, so remove it: ${key}`);
// A known keyboard failure is exempt only with its exact message, so any other break on that path still fails the run.
const knownKeyboard = new Set(known.keyboard.map((k) => `keyboard: ${k.path}: ${k.failure}`));
const unexpected = failures.filter((f) => !knownKeyboard.has(f));
// The keyboard paths all run in one part, so only a run that made them can say one of these is gone.
for (const entry of knownKeyboard) if (!failures.includes(entry) && runs("keyboard")) unexpected.push(`a11y-known.json lists a keyboard failure that's gone, so remove it: ${entry}`);

mkdirSync(join(here, "results"), { recursive: true });
const file = join(here, "results", `a11y-${browserName === "chromium" ? "" : `${browserName}-`}${part === "all" ? "" : `${part}-`}${new Date().toISOString().replaceAll(":", "-").slice(0, 19)}.json`);
writeFileSync(file, `${JSON.stringify({ commit: process.env.GITHUB_SHA ?? null, part, results, failures }, null, 2)}\n`);
// Skipped checks and measurements are counted on their own, so a skipped one is never read as a pass.
const skipped = results.filter((r) => r.status === "skipped");
console.log(`\n${part === "all" ? "" : `part ${part}: `}${results.filter((r) => r.screen).length} axe runs, ${results.filter((r) => r.keyboard && r.status !== "skipped").length} keyboard paths, ${uniqueFound.size} distinct violations, ${unexpected.length} unexpected, ${skipped.length} skipped (not passed). Results: ${file}`);
for (const skip of skipped) console.log(`  SKIP ${skip.keyboard ?? skip.measurement}: ${skip.detail}`);
for (const failure of unexpected) console.log(`  ${failure}`);
process.exit(unexpected.length ? 1 : 0);
