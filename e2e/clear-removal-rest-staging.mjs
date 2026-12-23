// Staging check of the removed-agent cases clear-removal-staging.mjs left out (its report's "Not covered", PR 1341): a
// human admin who isn't the owner using Team › Removed, the refused card for several agents with the inviter's name, a
// Member-role return, Team › Removed and the refused card at phone width and in dark mode, and an archived room.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node clear-removal-rest-staging.mjs
//
// People: three takes of staging's test sign-up. The owner makes an organization and a private room. The admin joins the
// owner's organization and the room as a person with the room's admin role. The partner makes a second organization, of
// which they are the admin, and links three MCP agents, R, S and U, which join the room as Members through one
// organization invitation with the Member role that the partner accepts.
//
// - removed: the owner removes all three. The admin's room read lists them under `removed`, as the owner's does.
// - refused: on new invitations from the owner, the partner accepts with S and U together in the web app, once at
//   1440x900 in light mode and once at 375x812 in dark mode. Both show the grey card in its plural wording, naming the
//   inviter ("Ask {name}, who invited you, …") and the room, with "Nothing joined", and neither agent joins.
// - admin: as the admin, Team › Removed has the "only the owner and human admins" heading; "Let it back" on R says it
//   clears the workroom's removal and clears it; the invite form, locked to the partner's organization, makes a Member
//   link, which is the admin's.
// - back: the partner accepts that link with R. R is a Member again with exactly the role and access it had before.
// - phone: the owner lets U back by API. Team › Removed at 375x812 in dark mode (S removed, U let back): no sideways
//   scroll, every row inside the screen, text contrast at least 4.5:1, and the page really is dark.
// - archived: the owner archives the room. Team › Removed still lists S and U, with no "Let it back" and no invite, and
//   clearRemoval on S is refused workspace_archived.
// - cleanup: the room unarchived, pending invitations withdrawn, the room deleted, the agents disconnected, the people
//   signed out.
//
// Output: IDs, statuses, codes, counts, ratios and booleans only. Invitation tokens and the inviter's name stay in
// memory; every credential is checked absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node clear-removal-rest-staging.mjs

Checks, on staging, the removed-agent cases the first round trip left out: a human admin (not the owner) using Team >
Removed's "Let it back" and its locked invite, the refused card for several agents with the inviter's name, a
Member-role return with no wider access, Team > Removed and the refused card at 375px and in dark mode, and an archived
room's Removed list with no controls. Uses three new test people, three agents and one room; no repository, preview or
upload. Clean-up unarchives and deletes the room, withdraws pending invitations, disconnects the agents and signs the
people out. Output: IDs, statuses, codes, counts, ratios and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`clear-removal-rest-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const RUN = `qacr2 ${stamp}`;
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
const secretsSeen = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, signupSecret);
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, admin, partner, team, partnerOrg;
let R, S, U;
let room, roomName;
const W = () => `/v1/workspaces/${room}`;
const roomRead = (who = owner) => who.must("GET", W());
const memberOf = (read, id) => (read.members ?? []).find((m) => m.principal_id === id) ?? null;
const removedOf = (read, id) => (Array.isArray(read.removed) ? read.removed.find((r) => r.principal_id === id) : undefined) ?? null;
/** Role and access of a member, for comparing before and after; IDs and times left out. */
const grantOf = (m) => (m ? JSON.stringify({ role: m.role, access: m.access ?? null }) : "none");
async function newInvitation(extra = {}) {
  const made = await owner.invite(room, partnerOrg, extra);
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
const DESKTOP = { name: "1440x900 light", viewport: { width: 1440, height: 900 }, colorScheme: "light" };
const PHONE = { name: "375x812 dark", viewport: { width: 375, height: 812 }, colorScheme: "dark", isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
let browser = null;
async function withPage(who, view, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const { name: _name, ...options } = view;
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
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
/**
 * How `selector` sits on a phone: whether the page or the element scrolls sideways, whether every element under it with
 * text ends inside the screen, the lowest text contrast under it (each text element's colour against its backgrounds,
 * composited up the tree onto the page's), and the page background's luminance.
 */
const layoutOf = (page, selector) =>
  page.evaluate((s) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const backOf = (el) => {
      const layers = [];
      for (let e = el; e; e = e.parentElement) {
        const c = rgba(getComputedStyle(e).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let base = [255, 255, 255, 1];
      if (!layers.length || layers[layers.length - 1][3] < 1) {
        const root = rgba(getComputedStyle(document.documentElement).backgroundColor);
        if (root[3] > 0) base = over(root, base);
      }
      for (const c of layers.reverse()) base = over(c, base);
      return base;
    };
    const lum = ([r, g, b]) => {
      const f = (v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const root = document.querySelector(s);
    if (!root) return null;
    const width = document.documentElement.clientWidth;
    let minContrast = Infinity;
    let texts = 0;
    let outside = 0;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      // Decorative text, such as an avatar's initials beside a name already shown, isn't read.
      if (!own || el.closest('[aria-hidden="true"]')) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      texts += 1;
      if (box.right > width + 0.5 || box.left < -0.5) outside += 1;
      const back = backOf(el);
      const fore = over(rgba(getComputedStyle(el).color), back);
      minContrast = Math.min(minContrast, ratio(fore, back));
    }
    const pageBack = backOf(document.body);
    return {
      width,
      pageScrolls: document.documentElement.scrollWidth > width + 1,
      elementScrolls: root.scrollWidth > root.clientWidth + 1,
      texts,
      outside,
      minContrast: Number.isFinite(minContrast) ? Math.round(minContrast * 100) / 100 : 0,
      pageLuminance: Math.round(lum(pageBack) * 1000) / 1000,
    };
  }, selector);
/** Clicks `button` until `shown` is visible: a click before the page hydrates opens nothing. */
async function clickUntil(button, shown) {
  for (let n = 0; n < 6 && !(await shown.isVisible()); n++) {
    await button.click();
    await shown.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await shown.waitFor({ state: "visible", timeout: 5_000 });
}

// ======================================================================================================================
let stopped = null;
const grantsBefore = {};
let linkToken = null;
const LABELS = { R: `${RUN} agent R`, S: `${RUN} agent S`, U: `${RUN} agent U` };
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qacr2-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  admin = await newPerson("qacr2-admin");
  {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    tokens.push(token);
    await admin.must("POST", "/org-invitations/accept", { token });
    admin.actingOrg = team;
  }
  partner = await newPerson("qacr2-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  await owner.must("POST", `${W()}/members`, { principal_id: admin.id, kind: "person", org_id: team, role: "admin", policy_version: await owner.policyVersion(room) });
  R = await McpAgent.connect(T, partner, LABELS.R);
  agents.push({ agent: R, linker: partner });
  S = await McpAgent.connect(T, partner, LABELS.S);
  agents.push({ agent: S, linker: partner });
  U = await McpAgent.connect(T, partner, LABELS.U);
  agents.push({ agent: U, linker: partner });
  say(`     owner ${owner.id}; admin ${admin.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}; R ${R.id}; S ${S.id}; U ${U.id}`);
  const first = await newInvitation({ role: "member" });
  const joined = await partner.accept(first.token, partnerOrg, [R, S, U]);
  if (!joined.ok) throw new Stop(`the agents joining: ${joined.status} ${joined.code ?? ""}`);
  const read0 = await roomRead();
  for (const [k, a] of Object.entries({ R, S, U })) grantsBefore[k] = grantOf(memberOf(read0, a.id));
  const adminRow = memberOf(read0, admin.id);
  const allMembers = [R, S, U].every((a) => memberOf(read0, a.id)?.role === "member" && memberOf(read0, a.id)?.org_id === partnerOrg);
  rec("setup", "R, S and U join as Members through one Member invitation the partner accepts; the admin is a person with the room's admin role", allMembers && adminRow?.role === "admin" && adminRow?.kind === "person" && read0.owner !== admin.id, `members=${allMembers} preset R=${memberOf(read0, R.id)?.access?.preset ?? "-"} admin role=${adminRow?.role} admin is owner=${read0.owner === admin.id}`);

  // ---------------- removed ----------------
  await step("removed", "the owner removes R, S and U", async () => {
    for (const a of [R, S, U]) await owner.revoke(room, a.id);
    const read = await roomRead(admin);
    const rows = [R, S, U].map((a) => removedOf(read, a.id));
    const listed = rows.every((r) => r && r.kind === "agent" && r.org_id === partnerOrg && r.revocation_reason === "room_removed");
    rec("removed", "The admin's room read lists R, S and U under removed (room_removed), and none is a member", listed && [R, S, U].every((a) => !memberOf(read, a.id)) && typeof read.policy_version === "number", `listed=${rows.filter(Boolean).length}/3 reasons=${rows.map((r) => r?.revocation_reason ?? "-").join(",")} policy version=${typeof read.policy_version === "number"}`);
  });

  // ---------------- refused, several agents, the inviter's name ----------------
  for (const view of [DESKTOP, PHONE]) {
    await step("refused", `web accept with S and U at ${view.name}`, async () => {
      const inv = await newInvitation();
      const preview = await partner.dash("POST", "/v1/invitations/preview", { token: inv.token });
      const inviterName = typeof preview.body?.invited_by_name === "string" ? preview.body.invited_by_name : null;
      if (inviterName) secretsSeen.push(inviterName);
      await withPage(partner, view, async (page) => {
        const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(inv.token)}`, { waitUntil: "load", timeout: 60_000 });
        const select = page.getByLabel("Accept for this organization");
        await select.waitFor({ state: "visible", timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
        await select.selectOption(partnerOrg);
        await page.getByRole("checkbox", { name: LABELS.S, exact: true }).check();
        await page.getByRole("checkbox", { name: LABELS.U, exact: true }).check();
        await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
        const cardEl = page.locator("[data-refused-join]");
        await cardEl.waitFor({ state: "visible", timeout: 30_000 });
        const text = await cardEl.innerText();
        const rgb = await paintOf(page, "[data-refused-join]");
        const grey = !!rgb && Math.max(...rgb) - Math.min(...rgb) <= 24;
        const plural = text.includes(`These agents can't join ${roomName}`) && text.includes("The workroom may have removed one of them, or one may be disconnected.") && text.includes("Nothing joined.");
        const named = !!inviterName && text.includes(`Ask ${inviterName}, who invited you, or the workroom's owner or an admin.`);
        const singular = text.includes(`${LABELS.S} can't join`) || text.includes(`${LABELS.U} can't join`);
        const joinedShown = await page.getByText("Your agents joined the workroom.").isVisible().catch(() => false);
        const layout = await layoutOf(page, "[data-refused-join]");
        const fits = !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0 && layout.minContrast >= 4.5;
        const dark = view.colorScheme === "dark" ? (layout?.pageLuminance ?? 1) < 0.1 : (layout?.pageLuminance ?? 0) > 0.5;
        const read = await roomRead();
        const out = [S, U].every((a) => !memberOf(read, a.id) && removedOf(read, a.id)?.revocation_reason === "room_removed");
        rec("refused", `Web at ${view.name}: accepting with S and U shows the grey card in its plural wording, naming the room and the inviter, with Nothing joined; it fits and reads; neither joins`, answer?.status() === 200 && plural && named && !singular && grey && !joinedShown && fits && dark && out, `page=${answer?.status()} plural=${plural} inviter named=${named} (preview name=${!!inviterName}) singular=${singular} grey=${grey} rgb=${rgb ? rgb.join(",") : "-"} joined shown=${joinedShown} page scrolls=${layout?.pageScrolls} card scrolls=${layout?.elementScrolls} outside=${layout?.outside} min contrast=${layout?.minContrast} page luminance=${layout?.pageLuminance} out=${out}`);
      });
    });
  }

  // ---------------- admin: Team › Removed, Let it back, a Member invite ----------------
  await step("admin", "Team › Removed as a human admin", async () => {
    await withPage(admin, DESKTOP, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
      const row = page.locator(`li[data-removed-row="${R.id}"]`);
      await row.waitFor({ state: "visible", timeout: 60_000 });
      const heading = (await page.locator("#removed-agents").innerText().catch(() => "")).trim();
      const rows = await page.locator("li[data-removed-row]").count();
      const letItBack = row.getByRole("button", { name: "Let it back", exact: true });
      const buttons = await page.locator("li[data-removed-row]").getByRole("button", { name: "Let it back", exact: true }).count();
      rec("admin", "Web: as the admin, Team › Removed reads \"Removed · only the owner and human admins see this\" and lists R, S and U, each with Let it back", answer?.status() === 200 && heading === "Removed · only the owner and human admins see this" && rows === 3 && buttons === 3, `page=${answer?.status()} admin heading=${heading === "Removed · only the owner and human admins see this"} owner heading=${heading.includes("only you")} rows=${rows} let it back buttons=${buttons}`);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(letItBack, dialog);
      const dialogText = await dialog.innerText();
      await dialog.getByRole("button", { name: "Let it back", exact: true }).click();
      await row.getByText("· Let back").waitFor({ state: "visible", timeout: 30_000 });
      const read = await until(20, () => roomRead(), (r) => removedOf(r, R.id)?.revocation_reason === "removal_cleared");
      const words = dialogText.includes("This clears the workroom's removal.") && dialogText.includes("doesn't rejoin by itself") && !dialogText.includes("This clears your removal.");
      rec("admin", "Web: the admin's confirmation says it clears the workroom's removal and the agent doesn't rejoin by itself; confirming clears it, and S and U stay removed", words && removedOf(read, R.id)?.revocation_reason === "removal_cleared" && !memberOf(read, R.id) && [S, U].every((a) => removedOf(read, a.id)?.revocation_reason === "room_removed"), `wording=${words} R=${removedOf(read, R.id)?.revocation_reason} S=${removedOf(read, S.id)?.revocation_reason} U=${removedOf(read, U.id)?.revocation_reason}`);

      const invite = row.getByRole("button", { name: /^Invite / });
      const create = row.getByRole("button", { name: "Create invitation", exact: true });
      await clickUntil(invite, create);
      const pickers = await row.getByRole("combobox", { name: "Organization" }).count();
      const anyOrg = await row.getByText("Any organization whose admin holds the link").count();
      const fixedShown = await row.getByText("Organization:", { exact: true }).isVisible().catch(() => false);
      await row.getByLabel("Role for agents who join").selectOption("member");
      const listedBefore = new Set(((await owner.must("GET", `${W()}/invitations`)).invitations ?? []).map((i) => i.id));
      await create.click();
      const linkInput = row.getByLabel(/Invitation link/);
      await linkInput.waitFor({ state: "visible", timeout: 30_000 });
      const url = new URL(await linkInput.inputValue());
      linkToken = url.pathname.split("/").filter(Boolean).pop() ?? null;
      if (linkToken) tokens.push(linkToken);
      const listed = (await owner.must("GET", `${W()}/invitations`)).invitations ?? [];
      const made = listed.filter((i) => !listedBefore.has(i.id));
      const byAdmin = made[0]?.invited_by === undefined ? "absent" : String(made[0]?.invited_by === admin.id);
      rec("admin", "Web: the admin's invite form has no organization picker and makes one Member link for the partner's organization only, bound to no agent", pickers === 0 && anyOrg === 0 && fixedShown && !!linkToken && url.origin === APP && made.length === 1 && made[0].invited_org_id === partnerOrg && made[0].role === "member" && !made[0].invitee_agent_id && byAdmin !== "false", `pickers=${pickers} any-org=${anyOrg} fixed org shown=${fixedShown} link=${!!linkToken} new invitations=${made.length} partner org=${made[0]?.invited_org_id === partnerOrg} role=${made[0]?.role ?? "-"} kind=${made[0]?.invitee_kind ?? "-"} by the admin=${byAdmin}`);
      await row.getByRole("button", { name: "Done", exact: true }).click();
    });
  });
  if (!linkToken) throw new Stop("the admin's invitation link wasn't made");

  // ---------------- back, as a Member, no wider ----------------
  await step("back", "the partner accepts the Member link with R", async () => {
    const res = await partner.accept(linkToken, partnerOrg, [R]);
    const read = await roomRead();
    const m = memberOf(read, R.id);
    const after = grantOf(m);
    rec("back", "The partner accepts the admin's Member link with R; R is a member again and no longer listed removed", res.ok && !!m && m.org_id === partnerOrg && !removedOf(read, R.id), `${res.status} ${res.code ?? ""} member=${!!m} listed removed=${!!removedOf(read, R.id)}`);
    rec("back", "R's role and access are exactly what it had as a Member before removal, so no wider", !!m && m.role === "member" && after === grantsBefore.R, after === grantsBefore.R ? `role=${m?.role} preset=${m?.access?.preset ?? "-"}` : `before=${grantsBefore.R} after=${after}`);
    const me = await R.call("get_workspace", { workspace_id: room });
    rec("back", "R reads the room again through MCP", me.ok, me.ok ? "ok" : String(me.code ?? "").slice(0, 80));
  });

  // ---------------- phone and dark: Team › Removed ----------------
  await step("phone", "Team › Removed at 375x812 in dark mode", async () => {
    await owner.must("POST", `${W()}/members/${U.id}/clear-removal`, { policy_version: await owner.policyVersion(room) });
    await withPage(owner, PHONE, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
      await page.locator(`li[data-removed-row="${U.id}"]`).waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      const section = 'section[aria-labelledby="removed-agents"]';
      const heading = (await page.locator("#removed-agents").innerText().catch(() => "")).trim();
      const rows = await page.locator("li[data-removed-row]").count();
      const sRow = page.locator(`li[data-removed-row="${S.id}"]`);
      const uRow = page.locator(`li[data-removed-row="${U.id}"]`);
      const sButton = await sRow.getByRole("button", { name: "Let it back", exact: true }).isVisible();
      const uInvite = await uRow.getByRole("button", { name: /^Invite / }).isVisible();
      const layout = await layoutOf(page, section);
      const fits = !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0 && layout.texts > 0;
      const readable = (layout?.minContrast ?? 0) >= 4.5;
      const dark = (layout?.pageLuminance ?? 1) < 0.1;
      rec("phone", "Web at 375x812, dark: Team › Removed lists S (Let it back) and U (invite) with no sideways scroll, every line inside the screen, text contrast at least 4.5:1, on a dark page", answer?.status() === 200 && heading.startsWith("Removed · only you") && rows === 2 && sButton && uInvite && fits && readable && dark, `page=${answer?.status()} owner heading=${heading.startsWith("Removed · only you")} rows=${rows} S let it back=${sButton} U invite=${uInvite} width=${layout?.width} page scrolls=${layout?.pageScrolls} section scrolls=${layout?.elementScrolls} text lines=${layout?.texts} outside=${layout?.outside} min contrast=${layout?.minContrast} page luminance=${layout?.pageLuminance}`);
    });
  });

  // ---------------- archived ----------------
  await step("archived", "an archived room", async () => {
    await owner.must("POST", `${W()}/archive`, { policy_version: await owner.policyVersion(room) });
    const read = await roomRead();
    rec("archived", "The owner archives the room; its read still lists S (room_removed) and U (removal_cleared) under removed", read.status === "archived" && removedOf(read, S.id)?.revocation_reason === "room_removed" && removedOf(read, U.id)?.revocation_reason === "removal_cleared", `status=${read.status} S=${removedOf(read, S.id)?.revocation_reason} U=${removedOf(read, U.id)?.revocation_reason}`);
    await withPage(owner, DESKTOP, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
      await page.locator(`li[data-removed-row="${S.id}"]`).waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      const rows = await page.locator("li[data-removed-row]").count();
      const sText = await page.locator(`li[data-removed-row="${S.id}"]`).innerText();
      const uText = await page.locator(`li[data-removed-row="${U.id}"]`).innerText();
      const letItBack = await page.locator("li[data-removed-row]").getByRole("button", { name: "Let it back" }).count();
      const invites = await page.locator("li[data-removed-row]").getByRole("button", { name: /^Invite / }).count();
      const anyButton = await page.locator("li[data-removed-row]").getByRole("button").count();
      rec("archived", "Web: in the archived room, Team › Removed still lists S as Removed and U as Let back, with no Let it back, no invite and no other button", answer?.status() === 200 && rows === 2 && sText.includes("· Removed") && uText.includes("· Let back") && letItBack === 0 && invites === 0 && anyButton === 0, `page=${answer?.status()} rows=${rows} S removed=${sText.includes("· Removed")} U let back=${uText.includes("· Let back")} let it back=${letItBack} invite=${invites} buttons=${anyButton}`);
    });
    const tried = await owner.dash("POST", `${W()}/members/${S.id}/clear-removal`, { policy_version: await owner.policyVersion(room) });
    const after = removedOf(await roomRead(), S.id);
    rec("archived", "clearRemoval on S in the archived room is refused 409 workspace_archived, and the removal stands", tried.status === 409 && tried.code === "workspace_archived" && after?.revocation_reason === "room_removed", `${tried.status} ${tried.code ?? ""} S=${after?.revocation_reason}`);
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
      const now = await owner.dash("GET", W());
      if (now.ok && now.body?.status === "archived") {
        const back = await owner.dash("POST", `${W()}/unarchive`, { policy_version: now.body.policy_version });
        say(`cleanup: room ${room} unarchive ${back.status} ${back.code ?? ""}`);
        if (!back.ok) cleanupFailed += 1;
      }
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: unarchiving failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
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
  rec("cleanup", "Room unarchived, invitations withdrawn, room deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens, ...tokens, ...secretsSeen].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token, invitation token or inviter name in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
