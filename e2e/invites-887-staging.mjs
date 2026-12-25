// Staging check of the cross-organization invitation cases issue 887's first staging check left out
// (docs/887-staging-check.md, "Not covered"): a room admin who isn't the owner creating invitations in the web app, the
// people the spec forbids refused, a person invitation accepted in the web app, an unbound "Any organization" agent link
// accepted in the web app by another organization's admin with one of its agents, and the invitation screens at 375px and
// in dark mode with no sideways scroll. The 7-day expiry and the daily limits are left out.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node invites-887-staging.mjs
//
// People: five takes of staging's test sign-up. The owner makes an organization and a private room. The admin and the
// member join the owner's organization; in the room the admin has the admin role and the member the member role. The
// visitor has only their personal organization. The partner makes a second organization, of which they are the admin,
// and links two MCP agents, P and Q.
//
// - refused (ACCESS-CONTROL.md AC-34 and the createInvitation contract): the member's organization and person
//   invitations are refused not_allowed, the partner (outside the room) gets workspace_not_found, the admin's person
//   invitation with the admin role is invalid_argument, the member can't list invitations, and no row is written.
// - admin: in the web app (1440x900, light), the admin opens Team › Actions › Invite person › From another organization
//   and makes the visitor's link, then Invite agent › From another organization › "Any organization whose admin holds
//   the link". The owner's list shows both as the admin's, guest, the second naming no organization and no agent.
// - links: the partner can't preview or accept the visitor's person link (invitation_not_found); the partner's preview
//   of the any-organization link names no organization and no inviter; the visitor, an admin of an organization without
//   P, is refused accepting it with P (not_allowed).
// - screens: the visitor's invitation page, the partner's invitation page and the admin's two invite dialogs, at
//   375x812 light, 375x812 dark and 1440x900 dark: no sideways scroll, every text line inside the screen, text contrast
//   at least 4.5:1, and a page that really is light or dark.
// - person: the visitor accepts in the web app as their personal organization and joins as a guest person.
// - agent: the partner accepts the any-organization link in the web app for their organization with P alone. P joins as
//   a guest of the partner's organization, Q doesn't, the partner isn't added, and the link is used.
// - after: the visitor, now a guest, is refused not_allowed; P has no tool that invites.
// - cleanup: pending invitations withdrawn, the room deleted, the agents disconnected, the people signed out.
//
// Output: IDs, statuses, codes, counts, ratios and booleans only. Invitation tokens and the visitor's address stay in
// memory; every credential and the address are checked absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node invites-887-staging.mjs

Checks, on staging, issue 887's remaining invitation cases: a room admin who isn't the owner creating a person
invitation and an "Any organization" agent link in the web app, the people the spec forbids refused, the person
invitation accepted in the web app, the any-organization link accepted in the web app by another organization's admin
with one of its agents, and the invitation screens at 375px and in dark mode with no sideways scroll. Uses five new test
people, two agents and one room; no repository, preview or upload. Leaves out the 7-day expiry. Clean-up withdraws
pending invitations, deletes the room, disconnects the agents and signs the people out. Output: IDs, statuses, codes,
counts, ratios and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`invites-887-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { Target, Person, McpAgent } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa887 ${stamp}`;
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
/**
 * A new test person, from staging's test sign-up. It isn't retried on a 429: the limit is a 24-hour window from its first
 * sign-up, and a refused request doesn't count, so the run stops at once and says when the window resets, from the answer's
 * Retry-After. The secret goes only in the header, and nothing of the answer but its status and that header is printed.
 */
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    await res.body?.cancel().catch(() => {});
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: the sign-up limit's window resets in ${after ?? "?"} s, at ${resets}; nothing more was signed up`);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Stop(`test sign-up for ${label} answered ${res.status}. A 404 means it's off on this deployment, or PODSTER_E2E_SIGNUP_SECRET is wrong.`);
  }
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, admin, member, visitor, partner, team, partnerOrg, P, Q;
let room, roomName, visitorEmail;
const W = () => `/v1/workspaces/${room}`;
const roomRead = (who = owner) => who.must("GET", W());
const memberOf = (read, id) => (read.members ?? []).find((m) => m.principal_id === id) ?? null;
const listInvitations = async () => (await owner.must("GET", `${W()}/invitations`)).invitations ?? [];
const tokenOf = (link) => {
  const url = new URL(link);
  const token = url.origin === APP && url.pathname.startsWith("/invitations/") ? decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "") : "";
  if (token) tokens.push(token);
  return token || null;
};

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

const PHONE_LIGHT = { ...PHONE, name: "375x812 light", colorScheme: "light" };
const DESKTOP_DARK = { ...DESKTOP, name: "1440x900 dark", colorScheme: "dark" };

/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
/**
 * Opens Team › Actions › `group` › `item` by keyboard, as a11y.mjs does: a pointer click on a submenu item can be taken by
 * the page (the first 887 run). Answers the dialog named `title`.
 */
async function openAction(page, group, item, title, keyTimeout = 30_000) {
  await hydrated(page);
  const dialog = page.getByRole("dialog", { name: title });
  const menu = page.getByRole("button", { name: "Actions", exact: true });
  for (let n = 0; n < 3 && !(await dialog.isVisible()); n++) {
    await menu.press("Enter", { timeout: keyTimeout });
    const trigger = page.getByRole("menuitem", { name: group, exact: true });
    await trigger.waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", null, { timeout: 15_000 }).catch(() => {});
    // Each key goes to the element it names, focused first, so a key sent before Radix moves focus can't land elsewhere.
    await trigger.press("ArrowRight", { timeout: keyTimeout });
    const entry = page.getByRole("menuitem", { name: item, exact: true });
    await entry.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    if (await entry.isVisible()) await entry.press("Enter", { timeout: keyTimeout });
    await dialog.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    if (!(await dialog.isVisible())) {
      const seen = await page.evaluate(() => ({ items: [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent?.trim()), active: document.activeElement?.getAttribute("role") ?? document.activeElement?.tagName, dialogs: [...document.querySelectorAll('[role="dialog"]')].length }));
      say(`     open ${group} › ${item}, try ${n + 1}: menu items=${JSON.stringify(seen.items)} active=${seen.active} dialogs=${seen.dialogs}`);
      for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
    }
  }
  await dialog.waitFor({ state: "visible", timeout: 5_000 });
  return dialog;
}
/**
 * Waits for `locator`; if it never shows, throws with what the page shows instead: its path with the token taken out, the
 * statuses of the app's invitation calls, and its main text with every token and address taken out.
 */
async function showsOrExplain(page, locator, calls) {
  try {
    await locator.waitFor({ state: "visible", timeout: 60_000 });
  } catch {
    const scrub = (text) => [...tokens, ...secretsSeen].reduce((t, s) => (s ? t.split(s).join("<redacted>") : t), text);
    const path = scrub(new URL(page.url()).pathname);
    const text = scrub(((await page.locator("main").first().innerText().catch(() => "")) || "").replace(/\s+/g, " ")).slice(0, 400);
    throw new Error(`not shown: path=${path} calls=${JSON.stringify(calls)} main=${JSON.stringify(text)}`);
  }
}
/** Records the status of each of the page's calls to the invitation routes, by route name only. */
function invitationCalls(page) {
  const calls = [];
  page.on("response", (res) => {
    const m = new URL(res.url()).pathname.match(/\/api\/v1\/invitations\/(preview|accept|decline)$/);
    if (m) calls.push(`${m[1]} ${res.status()}`);
  });
  return calls;
}
const fitsOn = (layout) => !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0;
const shadeOk = (view, layout) => (view.colorScheme === "dark" ? (layout?.pageLuminance ?? 1) < 0.1 : (layout?.pageLuminance ?? 0) > 0.5);
const layoutLine = (l) => `width=${l?.width} page scrolls=${l?.pageScrolls} part scrolls=${l?.elementScrolls} text lines=${l?.texts} outside=${l?.outside} min contrast=${l?.minContrast} page luminance=${l?.pageLuminance}`;

// ======================================================================================================================
let stopped = null;
let personToken = null;
let anyToken = null;
const LABELS = { P: `${RUN} agent P`, Q: `${RUN} agent Q` };
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qa887-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  admin = await newPerson("qa887-admin");
  member = await newPerson("qa887-member");
  for (const who of [admin, member]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    tokens.push(token);
    await who.must("POST", "/org-invitations/accept", { token });
    who.actingOrg = team;
  }
  visitor = await newPerson("qa887-visitor");
  {
    const session = await T.http("/api/auth/get-session", { headers: { cookie: visitor.cookie, origin: T.base } });
    visitorEmail = (await session.json().catch(() => null))?.user?.email;
    if (typeof visitorEmail !== "string" || !visitorEmail.includes("@")) throw new Stop(`the visitor's session gave no address (${session.status})`);
    secretsSeen.push(visitorEmail);
  }
  partner = await newPerson("qa887-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  await owner.must("POST", `${W()}/members`, { principal_id: admin.id, kind: "person", org_id: team, role: "admin", policy_version: await owner.policyVersion(room) });
  await owner.must("POST", `${W()}/members`, { principal_id: member.id, kind: "person", org_id: team, role: "member", policy_version: await owner.policyVersion(room) });
  P = await McpAgent.connect(T, partner, LABELS.P);
  agents.push({ agent: P, linker: partner });
  Q = await McpAgent.connect(T, partner, LABELS.Q);
  agents.push({ agent: Q, linker: partner });
  say(`     owner ${owner.id}; admin ${admin.id}; member ${member.id}; visitor ${visitor.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}; P ${P.id}; Q ${Q.id}`);
  const read0 = await roomRead();
  const adminRow = memberOf(read0, admin.id);
  const memberRow = memberOf(read0, member.id);
  rec("setup", "The admin is a person with the room's admin role, not the owner; the member a person member; the visitor and the partner aren't in the room", adminRow?.role === "admin" && adminRow?.kind === "person" && read0.owner !== admin.id && memberRow?.role === "member" && !memberOf(read0, visitor.id) && !memberOf(read0, partner.id), `admin role=${adminRow?.role} admin is owner=${read0.owner === admin.id} member role=${memberRow?.role}`);

  // ---------------- refused ----------------
  await step("refused", "who may not create an invitation", async () => {
    const before = (await listInvitations()).length;
    const v = await owner.policyVersion(room);
    const mOrg = await member.dash("POST", `${W()}/invitations`, { policy_version: v, role: "guest" });
    const mPerson = await member.dash("POST", `${W()}/invitations`, { policy_version: v, invitee: { kind: "person", email: visitorEmail } });
    const mAgent = await member.dash("POST", `${W()}/invitations`, { policy_version: v, invitee: { kind: "agent", agent_id: P.id } });
    rec("refused", "A person member's organization, person and agent invitations are each refused 403 not_allowed", [mOrg, mPerson, mAgent].every((r) => r.status === 403 && r.code === "not_allowed"), `org=${mOrg.status} ${mOrg.code ?? ""} person=${mPerson.status} ${mPerson.code ?? ""} agent=${mAgent.status} ${mAgent.code ?? ""}`);
    const outOrg = await partner.dash("POST", `${W()}/invitations`, { policy_version: v, role: "guest" });
    const outPerson = await visitor.dash("POST", `${W()}/invitations`, { policy_version: v, invitee: { kind: "person", email: visitorEmail } });
    rec("refused", "People outside the room (the partner, the visitor) get 404 workspace_not_found", [outOrg, outPerson].every((r) => r.status === 404 && r.code === "workspace_not_found"), `partner=${outOrg.status} ${outOrg.code ?? ""} visitor=${outPerson.status} ${outPerson.code ?? ""}`);
    const asAdmin = await admin.dash("POST", `${W()}/invitations`, { policy_version: v, role: "admin", invitee: { kind: "person", email: visitorEmail } });
    rec("refused", "The admin's person invitation with the admin role is refused 400 invalid_argument (never admin)", asAdmin.status === 400 && asAdmin.code === "invalid_argument", `${asAdmin.status} ${asAdmin.code ?? ""}`);
    const mList = await member.dash("GET", `${W()}/invitations`);
    const aList = await admin.dash("GET", `${W()}/invitations`);
    rec("refused", "Pending invitations are listed for the admin and refused to the member (not_allowed)", aList.ok && mList.status === 403 && mList.code === "not_allowed", `admin=${aList.status} member=${mList.status} ${mList.code ?? ""}`);
    const after = (await listInvitations()).length;
    rec("refused", "No invitation was written by any refused request", after === before, `before=${before} after=${after}`);
  });

  // ---------------- admin: creating both links in the web app ----------------
  await step("admin", "the admin creates a person invitation and an any-organization link in the web app", async () => {
    await withPage(admin, DESKTOP, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
      await page.getByRole("button", { name: "Actions", exact: true }).waitFor({ state: "visible", timeout: 60_000 });
      const known = new Set((await listInvitations()).map((i) => i.id));

      const personDialog = await openAction(page, "Invite person", "From another organization", "Invite a person from another organization");
      await personDialog.getByLabel("Email", { exact: true }).fill(visitorEmail);
      await personDialog.getByRole("button", { name: "Invite person", exact: true }).click();
      const personLink = personDialog.getByLabel(/invitation link/i);
      await personLink.waitFor({ state: "visible", timeout: 30_000 });
      personToken = tokenOf(await personLink.inputValue());
      const afterPerson = await listInvitations();
      const madePerson = afterPerson.filter((i) => !known.has(i.id));
      const p = madePerson[0];
      rec("admin", "Web: the admin's Team › Actions › Invite person › From another organization makes a link; the owner's list shows one new person invitation for the visitor's address, guest, created by the admin", answer?.status() === 200 && !!personToken && madePerson.length === 1 && p.invitee_kind === "person" && p.invitee_email?.toLowerCase() === visitorEmail.toLowerCase() && p.role === "guest" && p.created_by === admin.id && !p.invited_org_id, `page=${answer?.status()} link=${!!personToken} new=${madePerson.length} kind=${p?.invitee_kind} address matches=${p?.invitee_email?.toLowerCase() === visitorEmail.toLowerCase()} role=${p?.role} by admin=${p?.created_by === admin.id} org=${p?.invited_org_id ?? "none"}`);
      await personDialog.getByRole("button", { name: "Close" }).click();
      await personDialog.waitFor({ state: "hidden", timeout: 10_000 });

      for (const i of afterPerson) known.add(i.id);
      // The new invitation raised the room's policy version, and the page's own refresh after Close may not have landed
      // yet: a second create sent with the old one is refused version_conflict ("This workroom changed…"). Reload first.
      await page.reload({ waitUntil: "load", timeout: 60_000 });
      await page.getByRole("button", { name: "Actions", exact: true }).waitFor({ state: "visible", timeout: 60_000 });
      const agentDialog = await openAction(page, "Invite agent", "From another organization", "Invite an agent from another organization");
      // The label wraps the select, so its name carries the chosen option's text: found by position, not by name.
      await agentDialog.locator("select").first().selectOption({ label: "Any organization whose admin holds the link" });
      const anyHint = await agentDialog.getByText("Without an organization, an admin of any organization holding the link can accept it.").isVisible();
      await agentDialog.getByRole("button", { name: "Create invitation", exact: true }).click();
      const agentLink = agentDialog.getByLabel(/Invitation link/);
      await agentLink.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      if (!(await agentLink.isVisible())) {
        // Our own UI wording only: the notice the dialog shows, and the organization choice, to say why no link came.
        const notice = ((await agentDialog.getByRole("status").first().innerText().catch(() => "")) || "").replace(/\s+/g, " ").slice(0, 240);
        const choice = await agentDialog.locator("select").first().inputValue().catch(() => "?");
        const direct = await admin.dash("POST", `${W()}/invitations`, { policy_version: await owner.policyVersion(room), role: "guest", guest_can_create: false });
        if (direct.body?.token) tokens.push(direct.body.token);
        throw new Error(`no link in the agent dialog: choice=${JSON.stringify(choice)} any hint=${anyHint} notice=${JSON.stringify(notice)}; the admin's same request by API answered ${direct.status} ${direct.code ?? ""}`);
      }
      anyToken = tokenOf(await agentLink.inputValue());
      const madeAny = (await listInvitations()).filter((i) => !known.has(i.id));
      const a = madeAny[0];
      rec("admin", "Web: Invite agent › From another organization › Any organization makes a link; the owner's list shows one new organization invitation naming no organization and no agent, guest, created by the admin", !!anyToken && anyHint && madeAny.length === 1 && a.invitee_kind === "organization" && a.invited_org_id === null && !a.invitee_agent_id && a.role === "guest" && a.created_by === admin.id, `link=${!!anyToken} hint=${anyHint} new=${madeAny.length} kind=${a?.invitee_kind} org=${a?.invited_org_id ?? "none"} agent=${a?.invitee_agent_id ?? "none"} role=${a?.role} by admin=${a?.created_by === admin.id}`);
      await agentDialog.getByRole("button", { name: "Close" }).click();
    });
  });
  if (!personToken || !anyToken) throw new Stop("the admin's links weren't made");

  // ---------------- links: who may preview and accept them ----------------
  await step("links", "previews and refused accepts", async () => {
    const pPreview = await partner.dash("POST", "/v1/invitations/preview", { token: personToken });
    const pAccept = await partner.dash("POST", "/v1/invitations/accept", { token: personToken, org_id: partnerOrg });
    rec("links", "The visitor's person link, forwarded to the partner: preview and accept both answer 404 invitation_not_found", pPreview.status === 404 && pPreview.code === "invitation_not_found" && pAccept.status === 404 && pAccept.code === "invitation_not_found", `preview=${pPreview.status} ${pPreview.code ?? ""} accept=${pAccept.status} ${pAccept.code ?? ""}`);
    const vPreview = await visitor.dash("POST", "/v1/invitations/preview", { token: personToken });
    const vb = vPreview.body ?? {};
    rec("links", "The visitor's own preview: a person invitation as guest, offering their personal organization and not the room's", vPreview.ok && vb.invitee_kind === "person" && vb.role === "guest" && Array.isArray(vb.orgs) && vb.orgs.includes(visitor.personalOrg) && !vb.orgs.includes(team) && vb.workspace_id === room, `${vPreview.status} kind=${vb.invitee_kind} role=${vb.role} personal offered=${vb.orgs?.includes(visitor.personalOrg)} room's offered=${vb.orgs?.includes(team)}`);
    const aPreview = await partner.dash("POST", "/v1/invitations/preview", { token: anyToken });
    const ab = aPreview.body ?? {};
    rec("links", "The partner's preview of the any-organization link: an organization invitation for no named organization, guest, with no inviter name", aPreview.ok && ab.invitee_kind === undefined && ab.invited_org_id === null && ab.invited_by_name === null && ab.role === "guest" && ab.agent_id === undefined, `${aPreview.status} kind=${ab.invitee_kind ?? "organization"} org=${ab.invited_org_id ?? "none"} inviter name=${ab.invited_by_name === null ? "null" : typeof ab.invited_by_name} role=${ab.role}`);
    const vAccept = await visitor.accept(anyToken, visitor.personalOrg, [P]);
    const read = await roomRead();
    rec("links", "The visitor, an admin of their own organization only, accepting the any-organization link with the partner's agent P is refused 403 not_allowed; P stays out", vAccept.status === 403 && vAccept.code === "not_allowed" && !memberOf(read, P.id), `${vAccept.status} ${vAccept.code ?? ""} P member=${!!memberOf(read, P.id)}`);
  });

  // ---------------- screens at 375px and in dark mode ----------------
  for (const view of [PHONE_LIGHT, PHONE, DESKTOP_DARK]) {
    await step("screens", `the person invitation page at ${view.name}`, async () => {
      await withPage(visitor, view, async (page) => {
        const calls = invitationCalls(page);
        const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(personToken)}`, { waitUntil: "load", timeout: 60_000 });
        await showsOrExplain(page, page.getByRole("button", { name: "Join workroom", exact: true }), calls);
        const l = await layoutOf(page, "main");
        rec("screens", `Web at ${view.name}: the visitor's person invitation page fits with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && fitsOn(l) && shadeOk(view, l), `page=${answer?.status()} ${layoutLine(l)}`);
        rec("screens", `Web at ${view.name}: the person invitation page's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
      });
    });
    await step("screens", `the any-organization invitation page at ${view.name}`, async () => {
      await withPage(partner, view, async (page) => {
        const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(anyToken)}`, { waitUntil: "load", timeout: 60_000 });
        await page.getByRole("button", { name: "Accept invitation", exact: true }).waitFor({ state: "visible", timeout: 60_000 });
        const forAny = await page.getByText("Any organization whose admin holds this link").isVisible();
        const l = await layoutOf(page, "main");
        rec("screens", `Web at ${view.name}: the partner's any-organization invitation page says it's for any organization and fits with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && forAny && fitsOn(l) && shadeOk(view, l), `page=${answer?.status()} for any=${forAny} ${layoutLine(l)}`);
        rec("screens", `Web at ${view.name}: the agent invitation page's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
      });
    });
    await step("screens", `the admin's invite dialogs at ${view.name}`, async () => {
      await withPage(admin, view, async (page) => {
        const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/team`, { waitUntil: "load", timeout: 60_000 });
        await page.getByRole("button", { name: "Actions", exact: true }).waitFor({ state: "visible", timeout: 60_000 });
        for (const [group, title, button] of [["Invite person", "Invite a person from another organization", "Invite person"], ["Invite agent", "Invite an agent from another organization", "Create invitation"]]) {
          let dialog;
          if (group === "Invite agent") {
            // Team's menu again after the first dialog was closed, with no reload, as a person would. Run 9 found the
            // submenu's trigger wouldn't take a key here; if it fails, what the page was in is recorded, then the page is
            // reloaded so the dialog itself is still measured.
            try {
              dialog = await openAction(page, group, "From another organization", title, 10_000);
              rec("screens", `Web at ${view.name}: Team's menu opens Invite agent's dialog again after Invite person's dialog is closed, with no reload`, true, "opened");
            } catch (error) {
              const state = await page.evaluate(() => ({ active: `${document.activeElement?.tagName}/${document.activeElement?.getAttribute("role") ?? "-"}/${(document.activeElement?.textContent ?? "").trim().slice(0, 30)}`, bodyPointer: getComputedStyle(document.body).pointerEvents, menus: document.querySelectorAll('[role="menu"]').length, dialogs: document.querySelectorAll('[role="dialog"]').length, overlays: document.querySelectorAll("[data-radix-popper-content-wrapper]").length, ariaHidden: document.querySelectorAll("body > [aria-hidden=true]").length })).catch(() => null);
              rec("screens", `Web at ${view.name}: Team's menu opens Invite agent's dialog again after Invite person's dialog is closed, with no reload`, false, `${String(error?.message ?? error).replace(/\s+/g, " ").slice(0, 700)} state=${JSON.stringify(state)}`);
              await page.reload({ waitUntil: "load", timeout: 60_000 });
              await page.getByRole("button", { name: "Actions", exact: true }).waitFor({ state: "visible", timeout: 60_000 });
              dialog = await openAction(page, group, "From another organization", title);
            }
          } else dialog = await openAction(page, group, "From another organization", title);
          await dialog.getByRole("button", { name: button, exact: true }).waitFor({ state: "visible", timeout: 10_000 });
          const l = await layoutOf(page, '[role="dialog"]');
          const dialogBox = await dialog.boundingBox();
          const inside = !!dialogBox && dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= view.viewport.width + 0.5;
          rec("screens", `Web at ${view.name}: the admin's "${title}" dialog fits inside the screen with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && fitsOn(l) && inside && shadeOk(view, l), `page=${answer?.status()} dialog inside=${inside} ${layoutLine(l)}`);
          rec("screens", `Web at ${view.name}: the "${title}" dialog's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
          await dialog.getByRole("button", { name: "Close" }).click();
          await dialog.waitFor({ state: "hidden", timeout: 10_000 });
        }
      });
    });
  }

  // ---------------- person: the visitor accepts in the web app ----------------
  await step("person", "the visitor accepts the person invitation in the web app", async () => {
    await withPage(visitor, DESKTOP, async (page) => {
      const calls = invitationCalls(page);
      const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(personToken)}`, { waitUntil: "load", timeout: 60_000 });
      const join = page.getByRole("button", { name: "Join workroom", exact: true });
      await showsOrExplain(page, join, calls);
      await hydrated(page);
      const joinAs = await page.locator("select").first().inputValue();
      const guestShown = await page.getByText(/^Guest: you see only tasks you're part of/).isVisible();
      const onlyYou = await page.getByText("This brings in you only, never your agents.", { exact: false }).isVisible();
      const done = page.getByText("You joined the workroom.");
      await clickUntil(join, done);
      const openLink = await page.getByRole("link", { name: "Open the workroom" }).getAttribute("href");
      rec("person", "Web: the visitor's page offers their personal organization first, says Guest and that it brings in them only; Join workroom shows You joined", answer?.status() === 200 && joinAs === visitor.personalOrg && guestShown && onlyYou && openLink === `/w/${encodeURIComponent(room)}`, `page=${answer?.status()} join as personal=${joinAs === visitor.personalOrg} guest shown=${guestShown} you only=${onlyYou} open link=${openLink === `/w/${encodeURIComponent(room)}`}`);
    });
    const read = await roomRead();
    const row = memberOf(read, visitor.id);
    const theirs = await visitor.dash("GET", W());
    const pending = (await listInvitations()).some((i) => i.invitee_kind === "person");
    rec("person", "The visitor is in the room as a guest person of their personal organization, reads it, and the person invitation is no longer pending", row?.kind === "person" && row?.role === "guest" && row?.org_id === visitor.personalOrg && theirs.ok && !pending, `kind=${row?.kind} role=${row?.role} personal org=${row?.org_id === visitor.personalOrg} read=${theirs.status} still pending=${pending}`);
    const again = await visitor.dash("POST", "/v1/invitations/accept", { token: personToken, org_id: visitor.personalOrg });
    rec("person", "The visitor's identical accept again gets the stored first answer, and nothing changes", again.ok && again.body?.principal_id === visitor.id && memberOf(await roomRead(), visitor.id)?.role === "guest", `${again.status} ${again.code ?? again.body?.status ?? ""}`);
  });

  // ---------------- agent: the partner accepts the any-organization link in the web app ----------------
  await step("agent", "the partner accepts the any-organization link with P in the web app", async () => {
    await withPage(partner, DESKTOP, async (page) => {
      const answer = await page.goto(`${APP}/invitations/${encodeURIComponent(anyToken)}`, { waitUntil: "load", timeout: 60_000 });
      const select = page.getByLabel("Accept for this organization");
      await select.waitFor({ state: "visible", timeout: 60_000 });
      await hydrated(page);
      const offered = await select.locator("option").evaluateAll((options) => options.map((o) => o.value).filter(Boolean));
      await select.selectOption(partnerOrg);
      const pBox = page.getByRole("checkbox", { name: LABELS.P, exact: true });
      const qBox = page.getByRole("checkbox", { name: LABELS.Q, exact: true });
      await pBox.waitFor({ state: "visible", timeout: 15_000 });
      const qListed = await qBox.isVisible();
      await pBox.check();
      await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
      const done = page.getByText("Your agents joined the workroom.");
      await done.waitFor({ state: "visible", timeout: 30_000 });
      const listedJoined = await page.getByRole("listitem").filter({ hasText: LABELS.P }).count();
      rec("agent", "Web: the page offers the partner's admin organizations, lists P and Q unchecked; accepting with P alone shows Your agents joined, naming P", answer?.status() === 200 && offered.includes(partnerOrg) && qListed && listedJoined === 1, `page=${answer?.status()} partner org offered=${offered.includes(partnerOrg)} orgs offered=${offered.length} Q listed=${qListed} P named=${listedJoined}`);
    });
    const read = await roomRead();
    const p = memberOf(read, P.id);
    rec("agent", "P is in the room as a guest agent of the partner's organization with the Guest preset; Q isn't, and the partner isn't added", p?.kind === "agent" && p?.role === "guest" && p?.org_id === partnerOrg && p?.access?.preset === "guest" && !memberOf(read, Q.id) && !memberOf(read, partner.id), `kind=${p?.kind} role=${p?.role} partner org=${p?.org_id === partnerOrg} preset=${p?.access?.preset} Q member=${!!memberOf(read, Q.id)} partner member=${!!memberOf(read, partner.id)}`);
    const pRead = await P.call("get_workspace", { workspace_id: room });
    const qRead = await Q.call("get_workspace", { workspace_id: room });
    const partnerRead = await partner.dash("GET", W());
    rec("agent", "P reads the room through MCP; Q is refused; the partner's own room read is still 404 workspace_not_found", pRead.ok && !qRead.ok && partnerRead.status === 404 && partnerRead.code === "workspace_not_found", `P=${pRead.ok ? "ok" : String(pRead.code ?? "").slice(0, 60)} Q=${qRead.ok ? "ok" : "refused"} partner=${partnerRead.status} ${partnerRead.code ?? ""}`);
    const pending = (await listInvitations()).filter((i) => i.invitee_kind === "organization").length;
    const reuse = await partner.accept(anyToken, partnerOrg, [Q]);
    const afterReuse = memberOf(await roomRead(), Q.id);
    rec("agent", "The used link is no longer pending, and accepting it again with Q is refused invitation_not_found; Q stays out", pending === 0 && reuse.status === 404 && reuse.code === "invitation_not_found" && !afterReuse, `pending org invitations=${pending} reuse=${reuse.status} ${reuse.code ?? ""} Q member=${!!afterReuse}`);
  });

  // ---------------- after: a guest and an agent still can't invite ----------------
  await step("after", "a guest and an agent can't invite", async () => {
    const before = (await listInvitations()).length;
    const v = await owner.policyVersion(room);
    const asGuest = await visitor.dash("POST", `${W()}/invitations`, { policy_version: v, role: "guest" });
    const asGuestPerson = await visitor.dash("POST", `${W()}/invitations`, { policy_version: v, invitee: { kind: "person", email: visitorEmail } });
    rec("after", "The visitor, now a guest person, is refused 403 not_allowed for organization and person invitations", [asGuest, asGuestPerson].every((r) => r.status === 403 && r.code === "not_allowed"), `org=${asGuest.status} ${asGuest.code ?? ""} person=${asGuestPerson.status} ${asGuestPerson.code ?? ""}`);
    const tools = await P.tools();
    const inviting = tools.filter((name) => /invit/i.test(name));
    rec("after", "P, now in the room, has no MCP tool that creates an invitation", tools.length > 0 && inviting.length === 0, `tools=${tools.length} inviting=${inviting.join(",") || "none"}`);
    const after = (await listInvitations()).length;
    rec("after", "No invitation was written by the refused requests", after === before, `before=${before} after=${after}`);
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
      const pending = await listInvitations();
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
  rec("cleanup", "Invitations withdrawn, room deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens, ...tokens, ...secretsSeen].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token, invitation token or address in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
