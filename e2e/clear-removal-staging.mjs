// Staging round trip for letting a removed agent back: the room read's `removed` list, a refused accept while the removal
// stands (API and the web app's grey card), Team › Removed's "Let it back" and its invitation locked to the agent's own
// organization (PRs 1337 and 1340), and the agent's return through that link with no wider access than before.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node clear-removal-staging.mjs
//
// People: three takes of staging's test sign-up. The owner makes an organization and a private room; a viewer joins the
// owner's organization and the room as a person member. The partner makes a second organization, of which they are the
// admin, and links one MCP agent, R, which joins the room through an organization invitation the partner accepts.
//
// - removed: the owner removes R. The owner's room read lists it under `removed` (agent, the partner's organization,
//   room_removed); the viewer's read has no `removed` list, and the viewer's clearRemoval is refused not_allowed.
// - refused: a new invitation for the partner's organization. The partner's accept with R is refused 403 not_allowed, and
//   on a second one, in the web app (Playwright, child-env.mjs's environment, 1440x900), the partner sees the grey card
//   saying the room may have removed it or it may be disconnected, and "Nothing joined". R isn't in the room after either.
// - web: as the owner, Team › Removed shows R, "Let it back" and its confirmation clear it, the row reads "Let back",
//   and its invite button opens a form with no organization picker that makes a link for the partner's organization.
// - back: the partner accepts that link with R. R is in the room again with the same role and access as before, and a
//   second clearRemoval on it, now not removed, is refused invalid_argument.
// - cleanup: pending invitations withdrawn, the room deleted, the agent disconnected, the people signed out.
//
// Output: IDs, statuses, codes, counts and booleans only. Invitation tokens stay in memory; every credential is checked
// absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node clear-removal-staging.mjs

Checks, on staging, letting a removed agent back into a workroom: the owner-only removed list, a refused accept while
the removal stands (API and the web app's grey card), Team > Removed's "Let it back" and its invitation locked to the
agent's organization, and the agent's return with no wider access. Uses three new test people, one agent and one room;
no repository, preview or upload. Clean-up withdraws pending invitations, deletes the room, disconnects the agent and
signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`clear-removal-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check no credential reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const { Target, Person, McpAgent, sleep } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qacr ${stamp}`;
const say = (line = "") => console.log(line);

// ---- results ----
const results = [];
const rec = (id, name, pass, detail = "") => {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  say(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  return pass;
};
class Stop extends Error {}
const step = async (id, name, fn) => {
  try {
    await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 300)}`);
  }
};

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
const tokens = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, signupSecret);
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, viewer, partner, R, team, partnerOrg;
let room, roomName;
const W = () => `/v1/workspaces/${room}`;
const roomRead = (who = owner) => who.must("GET", W());
const memberOf = (read, id) => (read.members ?? []).find((m) => m.principal_id === id) ?? null;
const removedOf = (read, id) => (Array.isArray(read.removed) ? read.removed.find((r) => r.principal_id === id) : undefined) ?? null;
/** Role and access of a member, for comparing before and after; IDs and times left out. */
const grantOf = (m) => (m ? JSON.stringify({ role: m.role, access: m.access ?? null }) : "none");
async function newInvitation() {
  const made = await owner.invite(room, partnerOrg);
  if (made.token) tokens.push(made.token);
  return made;
}
/** Polls `read` until `done` accepts it, for at most `seconds`; answers the last value. */
async function until(seconds, read, done, stepMs = 2000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}

// ---- the web app ----
let browser = null;
async function withPage(who, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", reducedMotion: "reduce" });
  try {
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    return await fn(await context.newPage());
  } finally {
    await context.close().catch(() => {});
  }
}
/** The background colour of `selector`'s nearest painted ancestor, as [r, g, b], or null. */
const paintOf = (page, selector) =>
  page.evaluate((s) => {
    for (let el = document.querySelector(s); el; el = el.parentElement) {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      const x = c.getContext("2d");
      x.fillStyle = "#000";
      x.fillStyle = getComputedStyle(el).backgroundColor;
      x.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = x.getImageData(0, 0, 1, 1).data;
      if (getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)" && a > 0) return [r, g, b];
    }
    return null;
  }, selector);

// ======================================================================================================================
let stopped = null;
let grantBefore = "none";
let linkToken = null;
const R_LABEL = `${RUN} agent R`;
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qacr-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  viewer = await newPerson("qacr-viewer");
  {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    tokens.push(token);
    await viewer.must("POST", "/org-invitations/accept", { token });
    viewer.actingOrg = team;
  }
  partner = await newPerson("qacr-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  await owner.must("POST", `${W()}/members`, { principal_id: viewer.id, kind: "person", org_id: team, role: "member", policy_version: await owner.policyVersion(room) });
  R = await McpAgent.connect(T, partner, R_LABEL);
  agents.push({ agent: R, linker: partner });
  say(`     owner ${owner.id}; viewer ${viewer.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}; R ${R.id}`);
  const first = await newInvitation();
  const joined = await partner.accept(first.token, partnerOrg, [R]);
  if (!joined.ok) throw new Stop(`R joining: ${joined.status} ${joined.code ?? ""}`);
  const before = memberOf(await roomRead(), R.id);
  grantBefore = grantOf(before);
  rec("setup", "R joins the room through an organization invitation the partner accepts", !!before && before.org_id === partnerOrg, `member=${!!before} role=${before?.role} preset=${before?.access?.preset ?? "-"}`);

  // ---------------- removed ----------------
  await step("removed", "the owner removes R", async () => {
    await owner.revoke(room, R.id);
    const read = await roomRead();
    const row = removedOf(read, R.id);
    rec("removed", "The owner's room read lists R under removed: an agent of the partner's organization, room_removed, and not a member", !!row && row.kind === "agent" && row.org_id === partnerOrg && row.revocation_reason === "room_removed" && !memberOf(read, R.id), `listed=${!!row} kind=${row?.kind} partner org=${row?.org_id === partnerOrg} reason=${row?.revocation_reason} member=${!!memberOf(read, R.id)}`);
    const seen = await viewer.dash("GET", W());
    rec("removed", "The viewer, a person member, reads the room with no removed list", seen.ok && seen.body?.removed === undefined && !removedOf(seen.body ?? {}, R.id), `${seen.status} removed key=${seen.body ? "removed" in seen.body : "-"}`);
    const tried = await viewer.dash("POST", `${W()}/members/${R.id}/clear-removal`, { policy_version: await owner.policyVersion(room) });
    const after = removedOf(await roomRead(), R.id);
    rec("removed", "The viewer's clearRemoval is refused not_allowed, and the removal stands", tried.status === 403 && tried.code === "not_allowed" && after?.revocation_reason === "room_removed", `${tried.status} ${tried.code ?? ""} reason=${after?.revocation_reason}`);
  });

  // ---------------- refused while removed ----------------
  await step("refused", "API accept", async () => {
    const inv = await newInvitation();
    const tried = await partner.accept(inv.token, partnerOrg, [R]);
    const read = await roomRead();
    rec("refused", "A new invitation for the partner's organization: accepting with R is refused 403 not_allowed, and R stays out", tried.status === 403 && tried.code === "not_allowed" && !memberOf(read, R.id) && removedOf(read, R.id)?.revocation_reason === "room_removed", `${tried.status} ${tried.code ?? ""} member=${!!memberOf(read, R.id)} reason=${removedOf(read, R.id)?.revocation_reason}`);
  });
  await step("refused", "web accept", async () => {
    const inv = await newInvitation();
    await withPage(partner, async (page) => {
      const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(inv.token)}`, { waitUntil: "load", timeout: 60_000 });
      const select = page.getByLabel("Accept for this organization");
      await select.waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      await select.selectOption(partnerOrg);
      await page.getByRole("checkbox", { name: R_LABEL, exact: true }).check();
      await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
      const cardEl = page.locator("[data-refused-join]");
      await cardEl.waitFor({ state: "visible", timeout: 30_000 });
      const text = await cardEl.innerText();
      const rgb = await paintOf(page, "[data-refused-join]");
      // Grey: the channels close together (no red, orange or green tint).
      const grey = !!rgb && Math.max(...rgb) - Math.min(...rgb) <= 24;
      const wording = text.includes(`${R_LABEL} can't join`) && text.includes("The workroom may have removed it, or it may be disconnected.") && text.includes("Nothing joined.");
      const joinedShown = await page.getByText("Your agents joined the workroom.").isVisible().catch(() => false);
      const read = await roomRead();
      rec("refused", "Web: the partner's accept with R shows the grey refused card, with the may-have-removed wording and Nothing joined, and R stays out", answer?.status() === 200 && wording && grey && !joinedShown && !memberOf(read, R.id), `page=${answer?.status()} wording=${wording} grey=${grey} rgb=${rgb ? rgb.join(",") : "-"} joined shown=${joinedShown} member=${!!memberOf(read, R.id)}`);
    });
  });

  // ---------------- web: Let it back, and the locked invite ----------------
  await step("web", "Team › Removed", async () => {
    await withPage(owner, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
      const row = page.locator(`li[data-removed-row="${R.id}"]`);
      await row.waitFor({ state: "visible", timeout: 60_000 });
      const heading = await page.locator("#removed-agents").innerText().catch(() => "");
      const rowText = await row.innerText();
      const letItBack = row.getByRole("button", { name: "Let it back", exact: true });
      rec("web", "Web: Team › Removed, for the owner only, lists R as Removed with Let it back", answer?.status() === 200 && heading.startsWith("Removed") && rowText.includes("· Removed") && (await letItBack.isVisible()), `page=${answer?.status()} heading=${heading.startsWith("Removed")} removed=${rowText.includes("· Removed")} button=${await letItBack.isVisible()}`);
      // A click before the page hydrates opens nothing, so it's tried again until the confirmation shows.
      const dialog = page.getByRole("alertdialog");
      for (let n = 0; n < 6 && !(await dialog.isVisible()); n++) {
        await letItBack.click();
        await dialog.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
      }
      await dialog.waitFor({ state: "visible", timeout: 5_000 });
      const dialogText = await dialog.innerText();
      await dialog.getByRole("button", { name: "Let it back", exact: true }).click();
      await row.getByText("· Let back").waitFor({ state: "visible", timeout: 30_000 });
      const read = await until(20, () => roomRead(), (r) => removedOf(r, R.id)?.revocation_reason === "removal_cleared");
      const cleared = removedOf(read, R.id);
      rec("web", "Web: the confirmation says it doesn't rejoin by itself; confirming clears the removal and the row reads Let back", dialogText.includes("doesn't rejoin by itself") && cleared?.revocation_reason === "removal_cleared" && !memberOf(read, R.id), `dialog wording=${dialogText.includes("doesn't rejoin by itself")} reason=${cleared?.revocation_reason} member=${!!memberOf(read, R.id)}`);

      const invite = row.getByRole("button", { name: /^Invite / });
      const inviteName = ((await invite.textContent()) ?? "").trim();
      const create = row.getByRole("button", { name: "Create invitation", exact: true });
      for (let n = 0; n < 6 && !(await create.isVisible()); n++) {
        await invite.click();
        await create.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
      }
      await create.waitFor({ state: "visible", timeout: 5_000 });
      const pickers = await row.getByRole("combobox", { name: "Organization" }).count();
      const anyOrg = await row.getByText("Any organization whose admin holds the link").count();
      const byId = await row.getByText(/by its ID/).count();
      const fixedShown = await row.getByText("Organization:", { exact: true }).isVisible().catch(() => false);
      const listedBefore = new Set(((await owner.must("GET", `${W()}/invitations`)).invitations ?? []).map((i) => i.id));
      await create.click();
      const linkInput = row.getByLabel(/Invitation link/);
      await linkInput.waitFor({ state: "visible", timeout: 30_000 });
      const link = await linkInput.inputValue();
      const url = new URL(link);
      linkToken = url.pathname.split("/").filter(Boolean).pop() ?? null;
      if (linkToken) tokens.push(linkToken);
      const listed = (await owner.must("GET", `${W()}/invitations`)).invitations ?? [];
      const made = listed.filter((i) => !listedBefore.has(i.id));
      rec("web", `Web: "${inviteName.startsWith("Invite its") ? "Invite its organization" : "Invite {org}"}" opens a form with no organization picker and makes a link for the partner's organization only`, pickers === 0 && anyOrg === 0 && byId === 0 && fixedShown && url.origin === APP && url.pathname.startsWith("/invitations/") && !!linkToken && made.length === 1 && made[0].invited_org_id === partnerOrg && !made[0].invitee_agent_id, `pickers=${pickers} any-org=${anyOrg} by-id=${byId} fixed org shown=${fixedShown} link=${!!linkToken} new invitations=${made.length} partner org=${made[0]?.invited_org_id === partnerOrg} kind=${made[0]?.invitee_kind ?? "-"} role=${made[0]?.role ?? "-"}`);
      await row.getByRole("button", { name: "Done", exact: true }).click();
      const back = await row.getByText("· Let back").isVisible().catch(() => false);
      rec("web", "Web: Done goes back to the Let back row", back, `let back shown=${back}`);
    });
  });
  if (!linkToken) throw new Stop("the web app's invitation link wasn't made");

  // ---------------- back ----------------
  await step("back", "the partner accepts the link with R", async () => {
    const res = await partner.accept(linkToken, partnerOrg, [R]);
    const read = await roomRead();
    const m = memberOf(read, R.id);
    const after = grantOf(m);
    rec("back", "The partner accepts the web app's link with R, and R is a member of the room again", res.ok && !!m && m.org_id === partnerOrg && !removedOf(read, R.id), `${res.status} ${res.code ?? ""} member=${!!m} still listed removed=${!!removedOf(read, R.id)}`);
    rec("back", "R's role and access are the same as before it was removed, no wider", !!m && after === grantBefore, after === grantBefore ? `role=${m?.role} preset=${m?.access?.preset ?? "-"}` : `before=${grantBefore} after=${after}`);
    const me = await R.call("get_workspace", { workspace_id: room });
    rec("back", "R reads the room again through MCP", me.ok, me.ok ? "ok" : String(me.code ?? "").slice(0, 80));
  });
  await step("back", "a second clearRemoval", async () => {
    const again = await owner.dash("POST", `${W()}/members/${R.id}/clear-removal`, { policy_version: await owner.policyVersion(room) });
    rec("back", "A second clearRemoval on R, now not removed, is refused invalid_argument", again.status === 400 && again.code === "invalid_argument", `${again.status} ${again.code ?? ""}`);
  });
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  if (owner && room) {
    try {
      const pending = (await owner.must("GET", `${W()}/invitations`)).invitations ?? [];
      for (const inv of pending.filter((i) => i.status !== "declined")) {
        const w = await owner.dash("DELETE", `${W()}/invitations/${inv.id}`, { policy_version: await owner.policyVersion(room) });
        say(`cleanup: invitation ${inv.id} withdraw ${w.status} ${w.code ?? ""}`);
        if (!w.ok) cleanupFailed += 1;
      }
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: withdrawing invitations failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    try {
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W());
      say(`cleanup: room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const agentTokens = tokensSeen();
  for (const { agent, linker } of agents) {
    await agent.close().catch(() => null);
    const gone = await linker.dash("POST", `/agents/${agent.id}/disconnect`, {}).catch(() => null);
    say(`cleanup: agent ${agent.id} ${gone?.status === 200 ? "disconnected" : "could NOT be disconnected"}`);
    if (gone?.status !== 200) cleanupFailed += 1;
  }
  for (const p of people) {
    const out = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: ${p.label} sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  rec("cleanup", "Invitations withdrawn, room deleted, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens, ...tokens].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token or invitation token in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
