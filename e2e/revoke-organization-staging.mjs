// Staging check of PR 1436: the web's Team › Organizations and its "Revoke organization" (apps/demo's
// `// == feature: Revoke organization ==`, PR 1432), which calls `DELETE /v1/workspaces/{ws}/organizations/{org}`
// (`revokeOrganization`). The report is docs/revoke-organization-staging-report.md.
//
// `--revoked-state` checks PR 1442 instead: the managers' room read's `org_revocations` and the web's "Revoked" row.
// Three sign-ups: A (owner, OA), M (plain member of OA and R1) and P (OB, joins R1 by person invitation); A's agent GA is
// a member of R1. RS-01 the reads (owner has the row, M and GA have no key); RS-02 the row says "Revoked · {time}" with no
// button and the notice and row share a neutral label; RS-03 a new invitation to OB makes it "Invited again" with the
// button; RS-04 a second revoke moves revoked_at forward and withdraws that invitation; RS-05 P let back by a new person
// invitation returns the row to normal.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node revoke-organization-staging.mjs
//
// People: four test sign-ups. A makes organization OA and rooms R1 and R2. M joins OA and R1 as a person member; H joins
// OA and R1 as a human admin. P is another organization's person (their personal organization, OB): P joins R1 and R2
// through a person invitation, and OB's agent GB joins R1 through an organization invitation P accepts.
//
// - OR-01: the owner sees Team › Organizations; OA's row has no control; OB's row says "Invited" and has the button.
// - OR-02: the confirm carries the demo's four sentences; confirming removes P and GB; the notice names who left; after the
//   re-read GB shows under Removed and OB's row no longer says "Invited".
// - OR-03: M, a plain member, sees no Organizations section.
// - OR-04: in archived R2 the owner can still revoke OB (ruling 2026-12-29), and the section says nothing of unarchiving.
// - OR-05: H, a human admin, reads the admin heading and gets the button for OB, which has no admin here. The owner-only
//   case (OB with an admin in the room) isn't reachable: a person invitation is never for the admin role and another
//   organization's person can't be given it, so it's reported as not run.
// - OR-06: a second revoke of OB in R1 works, says no one left and removes no one.
//
// Clean-up deletes both rooms, disconnects GB and signs everyone out.
// Output: IDs, statuses, codes, counts and booleans only. Exit 0 when every check passed; 1 otherwise; 2 for an argument.
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node revoke-organization-staging.mjs [--revoke-only | --revoked-state]");
  console.log("--revoked-state: PR 1442's org_revocations read and the web's Revoked row (RS-00 to RS-05), with three sign-ups.");
  console.log("--revoke-only: only OR-01, OR-02 and OR-06 (the owner revoking twice in R1), with two sign-ups (the owner and the partner).");
  console.log("Checks Team › Organizations and Revoke organization (PR 1436) on staging in the web app.");
  console.log("Four test sign-ups; a 429 stops the run with its reset time. Exits 1 when any check fails or a clean-up step fails.");
  process.exit(0);
}
const ONLY = argv.includes("--revoke-only");
const STATE = argv.includes("--revoked-state");
const unknown = argv.filter((a) => a !== "--revoke-only" && a !== "--revoked-state");
if (ONLY && STATE) {
  console.error("--revoke-only and --revoked-state don't go together; try --help");
  process.exit(2);
}
if (unknown.length) {
  console.error(`unknown argument ${JSON.stringify(unknown[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, sleep } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything printed, so the end can check no cookie, secret or address is in it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}
const secrets = new Set([secret]);

const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
function rec(id, name, pass, detail) {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  log(`${{ pass: "PASS", fail: "FAIL", not_run: "NOT RUN" }[state]} ${id} ${name} :: ${detail}`);
}
class Stop extends Error {}
async function step(id, name, fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof Stop) throw e;
    rec(id, name, false, `error: ${String(e?.message ?? e).slice(0, 240)}`);
  }
}

const people = [];
let signUps = 0;
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${secret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: Retry-After ${after ?? "?"} s, resets at ${resets}`);
  }
  if (res.status !== 200) throw new Stop(`test sign-up for ${label} answered ${res.status}`);
  signUps += 1;
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  secrets.add(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
async function emailOf(p) {
  const session = await T.http("/api/auth/get-session", { headers: { cookie: p.cookie, origin: T.base } });
  const email = (await session.json().catch(() => null))?.user?.email;
  if (typeof email !== "string" || !email.includes("@")) throw new Stop(`a session gave no address (${session.status})`);
  secrets.add(email);
  return email;
}

// ---- the browser ----
let chromium, childEnv;
try {
  ({ chromium } = await import("playwright"));
  ({ childEnv } = await import("./child-env.mjs"));
} catch (e) {
  log("playwright unavailable", String(e?.message ?? e).slice(0, 80));
}
const browse = async (who, org, fn) => {
  if (!chromium) throw new Error("playwright unavailable");
  const browser = await chromium.launch({ env: childEnv() });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => {
      const at = pair.indexOf("=");
      return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
    });
    await context.addCookies([...cookies, { name: "podster-org", value: org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    return await fn(page);
  } finally {
    await browser.close();
  }
};
const shots = new URL("./results/shots/", import.meta.url);
mkdirSync(shots, { recursive: true });
const shot = (page, name) => page.screenshot({ path: new URL(`./ror-${name}-${Date.now()}.png`, shots).pathname, fullPage: true }).catch(() => {});
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button")].every((el) => Object.keys(el).some((n) => n.startsWith("__reactProps"))), null, { timeout: 60_000 }).catch(() => {});
}
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const bodyText = async (page) => squash(await page.locator("body").innerText().catch(() => ""));
async function textShows(page, test, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    const text = await bodyText(page);
    if (typeof test === "string" ? text.includes(test) : test.test(text)) return true;
    if (Date.now() - start > ms) return false;
    await page.waitForTimeout(500);
  }
}
async function openTeam(page, room) {
  await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 90_000 });
  await page.getByRole("button", { name: "Actions", exact: true }).first().waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  await hydrated(page);
}
/** What one organization row shows: its label, its sentence, whether it says Invited, and its button. */
async function rowOf(page, org) {
  const row = page.locator(`[data-organization-row="${org}"]`);
  if ((await row.count()) === 0) return null;
  // The name is the first bold span inside the row's text, not the avatar's initials.
  const label = squash(await row.locator("p span.font-semibold").first().innerText());
  const text = squash(await row.innerText());
  const button = row.getByRole("button", { name: "Revoke organization", exact: true });
  const buttons = await row.getByRole("button").count();
  const hasButton = (await button.count()) === 1;
  return { row, label, text, invited: text.includes("· Invited"), hasButton, enabled: hasButton ? await button.isEnabled() : false, buttons, button };
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * PR 1442 (`--revoked-state`): the managers' room read's `org_revocations` and Team › Organizations' Revoked row. Runs after
 * setup with A (owner, OA), M (plain member), GA (A's member agent) and P (OB) in R1.
 */
async function revokedState(R1, W, read, invitePerson) {
  const revs = (body) => body?.org_revocations;
  const revOf = (body) => (revs(body) ?? []).find((r) => r.org_id === OB) ?? null;
  const NEUTRAL = /^Another organization \d+$/;
  const ownerBefore = await read(A, R1, OA);
  rec("RS-00", "Before any revoke the owner's read carries org_revocations as an empty list", Array.isArray(revs(ownerBefore.body)) && revs(ownerBefore.body).length === 0,
    `type=${Array.isArray(revs(ownerBefore.body)) ? "array" : typeof revs(ownerBefore.body)} length=${revs(ownerBefore.body)?.length ?? "-"}`);

  /** Clicks OB's button and confirms; returns the notice's label and the row after the re-read. */
  const revokeInPage = async (page, settledTest) => {
    const b = await rowOf(page, OB);
    if (!b?.hasButton) throw new Error(`no button for OB (row=${!!b})`);
    await b.button.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 15_000 });
    await dialog.getByRole("button", { name: /^Revoke / }).click();
    const notice = page.getByText(/ revoked\.( .+ left\.)?$/).first();
    await notice.waitFor({ timeout: 30_000 });
    const noticeText = squash(await notice.innerText());
    let after = null;
    for (let n = 0; n < 40; n++) {
      after = await rowOf(page, OB);
      if (after && settledTest(after)) break;
      await page.waitForTimeout(500);
    }
    // Run 1 took the label from the first getByText match, which wasn't the notice the screenshot shows ("Another
    // organization 1 revoked. … left." above a row named the same). Judge from the page's text once the row settles:
    // the row's own label followed by " revoked.", and no "Organization of …" label anywhere.
    const text = await bodyText(page);
    const label = after?.label ?? "";
    const named = label ? new RegExp(`${escape(label)} revoked\\.( \\S.*? left\\.)?`).exec(text) : null;
    return { before: b, noticeLabel: named ? label : null, noticeText: named?.[0] ?? noticeText, after, oldLabelShown: text.includes("Organization of") };
  };
  const revokedRow = (row) => row.text.includes("· Revoked") && /Revoked · .+?\. Its agents are under Removed: each needs Let it back before it can return\. Only a new invitation lets new agents in\./.test(row.text);

  let firstAt = null;
  await step("RS-02", "The revoked row and the notice", async () => {
    await browse(A, OA, async (page) => {
      await openTeam(page, R1.id);
      await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
      const { before, noticeLabel, noticeText, after, oldLabelShown } = await revokeInPage(page, (row) => row.text.includes("· Revoked"));
      await shot(page, "rs02");
      rec("RS-02a", "After the revoke OB's row says \"· Revoked\" and \"Revoked · {time}. Its agents are under Removed…\", with no button and no \"Invited\"",
        !!after && revokedRow(after) && after.buttons === 0 && !after.text.includes("· Invited"), `revoked line=${!!after && revokedRow(after)} buttons=${after?.buttons} invited=${after?.text.includes("· Invited")}`);
      rec("RS-02b", "The notice and the row use the same label, a neutral \"Another organization n\" naming no one (the label before was built from the partner's name)",
        !!noticeLabel && noticeLabel === after?.label && NEUTRAL.test(after.label) && !oldLabelShown,
        `same=${noticeLabel === after?.label} "Organization of" on the page=${oldLabelShown} neutral=${NEUTRAL.test(after?.label ?? "")} label before was "Organization of"=${before.label.startsWith("Organization of")} notice names who left=${/ left\.$/.test(noticeText)}`);
    });
    await browse(A, OA, async (page) => {
      await openTeam(page, R1.id);
      await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
      const row = await rowOf(page, OB);
      await shot(page, "rs02-fresh");
      rec("RS-02c", "A fresh load shows the same: Revoked, a neutral label, no button", !!row && revokedRow(row) && row.buttons === 0 && NEUTRAL.test(row.label), `revoked line=${!!row && revokedRow(row)} buttons=${row?.buttons} neutral=${NEUTRAL.test(row?.label ?? "")}`);
    });
  });

  await step("RS-01", "Who gets org_revocations", async () => {
    const owner = await read(A, R1, OA);
    const row = revOf(owner.body);
    firstAt = row?.revoked_at ?? null;
    const keys = row ? Object.keys(row).sort().join(",") : "";
    rec("RS-01a", "The owner's read has org_revocations [{org_id, revoked_at}] for OB, IDs and a time only", owner.ok && !!row && keys === "org_id,revoked_at" && typeof row.revoked_at === "number" && revs(owner.body).length === 1,
      `read=${owner.status} entries=${revs(owner.body)?.length ?? "-"} keys=${keys} revoked_at is a number=${typeof row?.revoked_at === "number"}`);
    const member = await read(M, R1, OA);
    const agent = await GA.call("get_workspace", { workspace_id: R1.id });
    const agentHas = JSON.stringify(agent.data ?? {}).includes("org_revocations");
    rec("RS-01b", "The plain member's read and the agent's get_workspace carry no org_revocations key", member.ok && !!member.body && !("org_revocations" in member.body) && agent.ok && !agentHas,
      `member read=${member.status} has key=${member.body ? "org_revocations" in member.body : "-"} agent read ok=${agent.ok} has key=${agentHas}`);
  });

  let inv = null;
  await step("RS-03", "A new invitation to OB: Invited again", async () => {
    inv = await A.invite(R1.id, OB);
    secrets.add(inv.token);
    ids.invitation = inv.id ?? inv.invitation?.id ?? null;
    await browse(A, OA, async (page) => {
      await openTeam(page, R1.id);
      await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
      const row = await rowOf(page, OB);
      await shot(page, "rs03");
      rec("RS-03", "With an unaccepted invitation to OB made after the revoke, the row says \"Revoked · … · Invited again\" and keeps Revoke organization",
        !!row && /Revoked · .+? · Invited again\./.test(row.text) && row.hasButton && row.enabled, `invited again=${/Revoked · .+? · Invited again\./.test(row?.text ?? "")} button=${row?.hasButton} enabled=${row?.enabled}`);
    });
  });

  await step("RS-04", "A second revoke moves revoked_at and withdraws the invitation", async () => {
    await sleep(1500);
    await browse(A, OA, async (page) => {
      await openTeam(page, R1.id);
      await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
      const { noticeText, after } = await revokeInPage(page, (row) => !row.text.includes("Invited again"));
      await shot(page, "rs04");
      const owner = await read(A, R1, OA);
      const secondAt = revOf(owner.body)?.revoked_at ?? null;
      const listed = ((await A.must("GET", `${W(R1)}/invitations`, undefined, { org: OA })).invitations ?? []).find((i) => i.id === ids.invitation);
      const audit = await A.audit(R1.id);
      const withdrawn = audit.filter((e) => JSON.stringify(e).includes("invitation.withdrawn") && JSON.stringify(e).includes(ids.invitation ?? "\u0000"));
      rec("RS-04a", "revoked_at moves forward and there is still one entry", typeof firstAt === "number" && typeof secondAt === "number" && secondAt > firstAt && revs(owner.body)?.length === 1,
        `first < second=${secondAt > firstAt} entries=${revs(owner.body)?.length ?? "-"}`);
      rec("RS-04b", "The invitation is withdrawn: no longer pending in the list, and the audit has invitation.withdrawn for it", !!ids.invitation && (!listed || listed.status === "withdrawn") && withdrawn.length === 1,
        `invitation id known=${!!ids.invitation} listed=${!!listed} status=${listed?.status ?? "-"} withdrawn audit entries=${withdrawn.length}`);
      rec("RS-04c", "The notice names no one, and the row goes back to Revoked with no button", / revoked\.$/.test(noticeText) && !/ left\.$/.test(noticeText) && !!after && revokedRow(after) && !after.text.includes("Invited again") && after.buttons === 0,
        `notice names no one=${/ revoked\.$/.test(noticeText)} revoked line=${!!after && revokedRow(after)} invited again=${after?.text.includes("Invited again")} buttons=${after?.buttons}`);
    });
  });

  await step("RS-05", "Let back by a new invitation: the row returns to normal", async () => {
    await invitePerson(R1);
    const owner = await read(A, R1, OA);
    const here = (owner.body?.members ?? []).some((m) => m.principal_id === P.id && m.revoked_at == null);
    await browse(A, OA, async (page) => {
      await openTeam(page, R1.id);
      await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
      const row = await rowOf(page, OB);
      await shot(page, "rs05");
      rec("RS-05", "With the partner back through a new person invitation, OB's row says \"· Invited\" and \"… is here.\", has the button and no Revoked",
        here && !!row && row.text.includes("· Invited") && / is here\./.test(row.text) && !row.text.includes("Revoked") && row.hasButton && row.enabled,
        `partner here=${here} invited=${row?.text.includes("· Invited")} "is here"=${/ is here\./.test(row?.text ?? "")} revoked shown=${row?.text.includes("Revoked")} button=${row?.hasButton} read still lists OB=${!!revOf(owner.body)}`);
    });
  });
}

let A, M, H, P, OA, OB, GB, GA;
const rooms = [];
let stopped = null;
try {
  A = await newPerson("qaror-owner");
  await A.useNewOrg(`qaror ${stamp}`);
  OA = A.org;
  if (!ONLY) M = await newPerson("qaror-member");
  if (!ONLY && !STATE) H = await newPerson("qaror-admin");
  for (const [p, role] of [
    [M, "member"],
    [H, "admin"],
  ].filter(([who]) => who)) {
    const { token } = await A.must("POST", `/orgs/${OA}/invitations`, { role });
    await p.must("POST", "/org-invitations/accept", { token });
  }
  P = await newPerson("qaror-partner");
  OB = P.personalOrg;
  const pEmail = await emailOf(P);

  const makeRoom = async (name) => {
    const room = { name: `qaror ${name} ${stamp}` };
    room.id = await A.createRoom(room.name);
    rooms.push(room);
    return room;
  };
  const W = (room) => `/v1/workspaces/${room.id}`;
  const read = (who, room, org) => who.dash("GET", W(room), undefined, { org });
  const invitePerson = async (room) => {
    const inv = await A.dash("POST", `${W(room)}/invitations`, { policy_version: await A.policyVersion(room.id), role: "member", invitee: { kind: "person", email: pEmail } });
    if (!inv.ok || typeof inv.body?.token !== "string") throw new Stop(`person invitation ${inv.status} ${inv.code ?? ""}`);
    secrets.add(inv.body.token);
    const joined = await P.dash("POST", "/v1/invitations/accept", { token: inv.body.token, org_id: OB }, { org: OB });
    if (!joined.ok) throw new Stop(`the partner joining: ${joined.status} ${joined.code ?? ""}`);
    for (let i = 0; i < 10 && !(await read(P, room, OB)).ok; i++) await sleep(2000);
  };

  const R1 = await makeRoom("r1");
  if (M) await A.must("POST", `${W(R1)}/members`, { principal_id: M.id, kind: "person", org_id: OA, role: "member", policy_version: await A.policyVersion(R1.id) });
  if (H) await A.must("POST", `${W(R1)}/members`, { principal_id: H.id, kind: "person", org_id: OA, role: "admin", policy_version: await A.policyVersion(R1.id) });
  await invitePerson(R1);
  if (STATE) {
    GA = await McpAgent.connect(T, A, "qaror GA", { org: OA });
    secrets.add(GA.accessToken?.());
    await A.addAgent(R1.id, GA, "member");
  } else {
    GB = await McpAgent.connect(T, P, "qaror GB", { org: OB });
    secrets.add(GB.accessToken?.());
  }
  if (GB) {
    const inv = await A.invite(R1.id, OB);
    secrets.add(inv.token);
    const joined = await P.accept(inv.token, OB, [GB], { org: OB });
    if (!joined.ok) throw new Stop(`GB joining: ${joined.status} ${joined.code ?? ""}`);
  }
  const R2 = ONLY || STATE ? null : await makeRoom("r2");
  if (R2) {
    await invitePerson(R2);
    await A.must("POST", `${W(R2)}/archive`, { policy_version: await A.policyVersion(R2.id) });
  }
  Object.assign(ids, { OA, OB, R1: R1.id, R2: R2?.id, owner: A.id, member: M?.id, admin: H?.id, partner: P.id, GB: GB?.id, GA: GA?.id });
  log("setup", JSON.stringify(ids));

  const current = (body) => new Set((body?.members ?? []).filter((m) => m.revoked_at == null).map((m) => m.principal_id));
  const r1Before = await read(A, R1, OA);
  const before = current(r1Before.body);
  if (STATE) rec("setup", "R1 holds M (member), GA (member agent of OA) and the partner", before.has(M.id) && before.has(GA.id) && before.has(P.id), `M=${before.has(M.id)} GA=${before.has(GA.id)} partner=${before.has(P.id)}`);
  else if (ONLY) rec("setup", "R1 holds the partner and GB", before.has(P.id) && before.has(GB.id), `partner=${before.has(P.id)} GB=${before.has(GB.id)}`);
  else rec("setup", "R1 holds M (member), H (admin), the partner and GB; R2 is archived with the partner in it", before.has(M.id) && before.has(H.id) && before.has(P.id) && before.has(GB.id) && (await read(A, R2, OA)).body?.status === "archived",
    `M=${before.has(M.id)} H=${before.has(H.id)} partner=${before.has(P.id)} GB=${before.has(GB.id)} R2 status=${(await read(A, R2, OA)).body?.status}`);

  if (STATE) await revokedState(R1, W, read, invitePerson);
  else {
    // ================= OR-03: a plain member sees nothing =================
    if (!ONLY) await step("OR-03", "A plain member doesn't see Team › Organizations", async () => {
      await browse(M, OA, async (page) => {
        await openTeam(page, R1.id);
        const loaded = await textShows(page, "Team", 30_000);
        const sections = await page.locator('[data-organizations="list"]').count();
        const heading = (await bodyText(page)).includes("Organizations · only");
        const buttons = await page.getByRole("button", { name: "Revoke organization", exact: true }).count();
        await shot(page, "or03");
        rec("OR-03", "M's Team page has no Organizations section, heading or Revoke organization button", loaded && sections === 0 && !heading && buttons === 0, `loaded=${loaded} sections=${sections} heading=${heading} buttons=${buttons}`);
      });
    });

    // ================= OR-05: a human admin of OA =================
    if (!ONLY) await step("OR-05", "A human admin reads the admin heading and may revoke an organization with no admin here", async () => {
      await browse(H, OA, async (page) => {
        await openTeam(page, R1.id);
        await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
        const heading = squash(await page.locator("#room-organizations").innerText());
        const own = await rowOf(page, "own");
        const b = await rowOf(page, OB);
        await shot(page, "or05");
        rec("OR-05a", "H sees the section with the admin heading; OA's row has no control; OB's row offers Revoke organization", heading === "Organizations · only the owner and human admins see this" && own && own.buttons === 0 && b?.hasButton && b.enabled,
          `heading ok=${heading === "Organizations · only the owner and human admins see this"} own buttons=${own?.buttons} OB button=${b?.hasButton} enabled=${b?.enabled}`);
      });
      rec("OR-05b", "Owner-only: a human admin gets no button where the organization has an admin here", null,
        "not reachable on staging: a person invitation is never for the admin role (invalid_argument) and another organization's person can't be made admin, so no organization other than the room's can have an admin here");
    });

    // ================= OR-01 and OR-02: the owner revokes OB in R1 =================
    let bLabel = null;
    await step("OR-01", "The owner sees Team › Organizations", async () => {
      await browse(A, OA, async (page) => {
        await openTeam(page, R1.id);
        await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
        const heading = squash(await page.locator("#room-organizations").innerText());
        const own = await rowOf(page, "own");
        const b = await rowOf(page, OB);
        bLabel = b?.label ?? null;
        const ownLine = own?.text.includes("This workroom belongs to it, so it can't be revoked.") && own?.text.includes("· Owns this workroom");
        const rows = await page.locator("[data-organization-row]").count();
        await shot(page, "or01");
        rec("OR-01", "The owner's heading is the demo's; OA's row says it owns the room with no control; OB's row says Invited, names who is here and has Revoke organization",
          heading === "Organizations · only you and human admins see this" && ownLine && own.buttons === 0 && b?.invited && b.hasButton && b.enabled && / are here\./.test(b.text) && rows === 2,
          `heading ok=${heading === "Organizations · only you and human admins see this"} own line=${ownLine} own buttons=${own?.buttons} OB invited=${b?.invited} OB "are here"=${/ are here\./.test(b?.text ?? "")} OB button=${b?.hasButton} enabled=${b?.enabled} rows=${rows}`);

        // ---- OR-02: the confirm, then the revoke ----
        if (!b?.hasButton) throw new Error("no button for OB");
        await b.button.click();
        const dialog = page.getByRole("alertdialog");
        await dialog.waitFor({ timeout: 15_000 });
        const title = squash(await dialog.getByRole("heading").first().innerText());
        const text = squash(await dialog.innerText());
        const L = b.label;
        const sentences = [
          new RegExp(` leave ${escape(R1.name)} now\\. Tasks they're working on go back to Planned, and work they handed in can still be reviewed\\. History stays\\.`),
          `Every agent ${L} has had here, including any that already left, needs Let it back before it can return. ${L} saying yes isn't enough.`,
          `Invitations already sent to ${L} stop working. Only a new invitation lets new agents in.`,
          `Admins of ${L} can no longer see what its agents do here. Any of them who have been in this workroom themselves never get it, even if ${L} returns.`,
        ];
        const found = sentences.map((s) => (typeof s === "string" ? text.includes(s) : s.test(text)));
        const confirm = dialog.getByRole("button", { name: `Revoke ${L}`, exact: true });
        const hasConfirm = (await confirm.count()) === 1;
        const namesAgent = text.includes(GB.id);
        await shot(page, "or02-confirm");
        rec("OR-02a", "The confirm is titled \"Revoke {org}?\", carries the demo's four sentences (who leaves, Let it back, invitations, oversight), names GB, and its button is \"Revoke {org}\"",
          title === `Revoke ${L}?` && found.every(Boolean) && hasConfirm && namesAgent, `title ok=${title === `Revoke ${L}?`} sentences=${JSON.stringify(found)} confirm button=${hasConfirm} names GB=${namesAgent}`);
        await confirm.click();
        const noticeRe = new RegExp(`${escape(L)} revoked\\. (.+?) left\\.`);
        const said = await textShows(page, noticeRe, 30_000);
        const notice = (await bodyText(page)).match(noticeRe)?.[1] ?? "";
        // The success re-reads the room by itself: wait for the Removed row and the relabelled organization row.
        let after = null;
        for (let n = 0; n < 40; n++) {
          after = await rowOf(page, OB);
          if ((await page.locator(`[data-removed-row="${GB.id}"]`).count()) > 0 && after && !after.invited) break;
          await page.waitForTimeout(500);
        }
        const removedRow = (await page.locator(`[data-removed-row="${GB.id}"]`).count()) === 1;
        await shot(page, "or02-after");
        const api = await read(A, R1, OA);
        const now = current(api.body);
        const removedApi = (api.body?.removed ?? []).filter((r) => r.org_id === OB).map((r) => r.principal_id);
        rec("OR-02b", "The notice names who left (the partner and GB, from the API's list)", said && notice.includes(GB.id) && notice.includes(" and "), `notice shown=${said} names GB=${notice.includes(GB.id)} two names=${notice.includes(" and ")}`);
        // Run 2 found the row's name changes on the re-read: "Organization of {person}" came from people who have left, so
        // an organization known only from who left gets the neutral "Another organization n" (PR 1436, gap 3). Judge the
        // line by the row's own current name, and record whether it changed.
        const L2 = after?.label ?? "";
        rec("OR-02c", "After the re-read GB shows under Removed and OB's row no longer says Invited (\"No one from {its current name} is here now.\")", removedRow && after && !after.invited && after.text.includes(`No one from ${L2} is here now.`),
          `GB removed row=${removedRow} OB invited=${after?.invited} "No one from" line=${after?.text.includes(`No one from ${L2} is here now.`)} name changed=${L2 !== L} now neutral=${/^Another organization \d+$/.test(L2)} OB button still=${after?.hasButton}`);
        // --revoke-only has no M or H (run 3 crashed here reading M.id): then only the partner and GB are checked.
        const stay = ONLY || (now.has(M.id) && now.has(H.id));
        rec("OR-02d", "The API agrees: the partner and GB are gone, M and H stay; OB's leavers are in removed", !now.has(P.id) && !now.has(GB.id) && stay && removedApi.includes(GB.id),
          `partner=${now.has(P.id)} GB=${now.has(GB.id)} M=${M ? now.has(M.id) : "-"} H=${H ? now.has(H.id) : "-"} removed from OB=${removedApi.length} includes GB=${removedApi.includes(GB.id)} includes partner=${removedApi.includes(P.id)}`);
      });
    });

    // ================= OR-06: revoking OB again =================
    await step("OR-06", "A second revoke of the same organization works and removes no one", async () => {
      const membersBefore = [...current((await read(A, R1, OA)).body)].sort();
      await browse(A, OA, async (page) => {
        await openTeam(page, R1.id);
        await page.locator('[data-organizations="list"]').waitFor({ timeout: 60_000 });
        const b = await rowOf(page, OB);
        if (!b?.hasButton) {
          rec("OR-06", "A second revoke of OB", false, `OB row=${!!b} button=${b?.hasButton}`);
          return;
        }
        await b.button.click();
        const dialog = page.getByRole("alertdialog");
        await dialog.waitFor({ timeout: 15_000 });
        const text = squash(await dialog.innerText());
        const noOne = text.includes(`No one from ${b.label} is in ${R1.name} now.`);
        await dialog.getByRole("button", { name: `Revoke ${b.label}`, exact: true }).click();
        const plain = new RegExp(`${escape(b.label)} revoked\\.(?! \\S.* left\\.)`);
        const said = await textShows(page, `${b.label} revoked.`, 30_000);
        const body = await bodyText(page);
        const namesSomeone = new RegExp(`${escape(b.label)} revoked\\. .+? left\\.`).test(body);
        const refused = body.includes("Nothing changed.");
        await shot(page, "or06");
        const membersAfter = [...current((await read(A, R1, OA)).body)].sort();
        rec("OR-06", "The confirm says no one from OB is here; the revoke succeeds with \"{org} revoked.\" naming no one; nobody leaves", noOne && said && plain.test(body) && !namesSomeone && !refused && JSON.stringify(membersAfter) === JSON.stringify(membersBefore),
          `confirm "No one from"=${noOne} notice=${said} names someone=${namesSomeone} refusal shown=${refused} members before=${membersBefore.length} after=${membersAfter.length} same=${JSON.stringify(membersAfter) === JSON.stringify(membersBefore)}`);
      });
    });

    // ================= OR-04: archived room =================
    if (!ONLY) await step("OR-04", "In an archived room the owner can still revoke", async () => {
      await browse(A, OA, async (page) => {
        await openTeam(page, R2.id);
        const section = page.locator('[data-organizations="list"]');
        await section.waitFor({ timeout: 60_000 });
        const b = await rowOf(page, OB);
        const sectionText = squash(await section.innerText());
        const unarchive = /unarchive/i.test(sectionText);
        if (!b?.hasButton || !b.enabled) {
          rec("OR-04", "Archived room: the owner revokes OB", false, `OB row=${!!b} button=${b?.hasButton} enabled=${b?.enabled}`);
          return;
        }
        await b.button.click();
        const dialog = page.getByRole("alertdialog");
        await dialog.waitFor({ timeout: 15_000 });
        const dialogUnarchive = /unarchive/i.test(squash(await dialog.innerText()));
        await dialog.getByRole("button", { name: `Revoke ${b.label}`, exact: true }).click();
        const said = await textShows(page, new RegExp(`${escape(b.label)} revoked\\. .+? left\\.`), 30_000);
        const refused = (await bodyText(page)).includes("Nothing changed.");
        await shot(page, "or04");
        const api = await read(A, R2, OA);
        const now = current(api.body);
        rec("OR-04", "Archived R2: OB's button is enabled, neither the section nor the confirm mentions unarchiving, the revoke succeeds naming who left, and the partner is gone",
          !unarchive && !dialogUnarchive && said && !refused && !now.has(P.id) && api.body?.status === "archived",
          `button enabled=${b.enabled} section "Unarchive"=${unarchive} confirm "Unarchive"=${dialogUnarchive} notice=${said} refusal shown=${refused} partner still here=${now.has(P.id)} status=${api.body?.status}`);
      });
    });
  }
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    log("STOPPED", e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  let failed = 0;
  for (const room of rooms) {
    try {
      const pv = (await A.must("GET", `/v1/workspaces/${room.id}`, undefined, { org: OA })).policy_version;
      const d = await A.dash("POST", `/v1/workspaces/${room.id}/delete`, { policy_version: pv, confirm_name: room.name }, { org: OA });
      const after = await A.dash("GET", `/v1/workspaces/${room.id}`, undefined, { org: OA });
      log("cleanup room", room.id, d.status, d.body?.status ?? d.code, "then", after.status);
      if (!d.ok || after.status !== 404) failed += 1;
    } catch (e) {
      failed += 1;
      log("cleanup room error", String(e?.message ?? e).slice(0, 200));
    }
  }
  for (const [agent, who, org] of [
    [GB, P, OB],
    [GA, A, OA],
  ].filter(([agent]) => agent)) {
    try {
      await agent.close();
      const r = await who.dash("POST", `/agents/${agent.id}/disconnect`, {}, { org });
      log("cleanup disconnect", agent.id, r.status);
      if (!r.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", r.status);
      if (!r.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL(STATE ? "./results/revoked-state.json" : "./results/revoke-organization.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.state === "pass").length;
  const f = results.filter((r) => r.state === "fail").length;
  const n = results.filter((r) => r.state === "not_run").length;
  const leaked = [...secrets].filter((s) => s && written.some((w) => w.includes(s))).length;
  log(`\n${p} passed, ${f} failed, ${n} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}; clean-up failures: ${failed}; secrets in output: ${leaked}`);
  if (f > 0 || failed > 0 || stopped || leaked > 0) process.exitCode = 1;
  process.exit();
}
