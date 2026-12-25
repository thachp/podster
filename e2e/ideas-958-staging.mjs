// Staging check of the cases issue 958's first staging check left out (docs/958-staging-check.md, "Not covered"):
// the Features error toast on a refused and on a conflicting Ideas change, ⌘K's Ideas entry, a human admin who isn't the
// owner in Ideas, and the Ideas screens at 375px and in dark mode. A real screen reader is still left out.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node ideas-958-staging.mjs
//
// People: three takes of staging's test sign-up. The owner makes an organization and a private room; the admin and the
// member join the owner's organization, and in the room the admin has the admin role and the member the member role.
//
// - palette: with Ideas off, the owner's ⌘K lists no Ideas (ruling 56); once on, ⌘K lists Ideas and choosing it opens
//   the room's Ideas page. The admin's ⌘K does the same.
// - toasts: in Settings › General › Features (1440x900, light), the owner flips Ideas after the room's policy version
//   moved under the page (409 version_conflict), then after the room was archived under the page (409
//   workspace_archived). Each shows one toast in the web's own words (feature-toasts.tsx `failureText`, and
//   planning-switch.tsx's `workspace_archived` wording), nothing else on the page carries them, and the switch and the
//   API keep Ideas on.
// - admin (IDEAS.md sections 2, 5 and 8, ruling 35): the admin can't turn Ideas on or off (API not_allowed; the web
//   shows the state as text with no switch), sees every idea in the inbox, rejects another's idea in the web and by API,
//   archives and restores a decided idea, blocks and unblocks the member (whose submit is refused idea_blocked while
//   blocked), and is refused triaging their own idea (self_triage) and blocking the owner (not_allowed). The sheet of
//   the admin's own idea offers no triage, and the owner's offers no Block. A reject that loses a race with the owner
//   shows the web's "decided first" notice.
// - screens: the owner's Ideas inbox, an idea's sheet and the member's Send an idea form, at 375x812 light, 375x812 dark
//   and 1440x900 dark: no sideways scroll, every text line inside the screen, text contrast at least 4.5:1, and a page
//   that really is light or dark.
// - cleanup: the room unarchived if needed and deleted, the organization deleted, the people signed out.
//
// Output: IDs, statuses, codes, counts, ratios and booleans only. Idea titles and descriptions are random markers that
// are never printed; the sign-up secret and session cookies are checked absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node ideas-958-staging.mjs

Checks, on staging, issue 958's remaining Ideas cases: the Features error toast on a refused and on a conflicting
Ideas change, the command palette's (⌘K) Ideas entry, a human admin who isn't the owner in Ideas (allowed and refused),
and the Ideas screens at 375px and in dark mode with no sideways scroll and readable contrast. Uses three new test
people and one room; no agent, repository, preview or upload. Clean-up deletes the room and the organization and signs
the people out. A sign-up answered 429 stops the run and prints when the window resets. Output: IDs, statuses, codes,
counts, ratios and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`ideas-958-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { randomBytes } = await import("node:crypto");
const { Target, Person } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa958 ${stamp}`;
const say = (line = "") => console.log(line);
const marker = () => `m${randomBytes(6).toString("hex")}`;

// The web's own words (apps/web/app/(shell)/w/[id]/settings/feature-toasts.tsx `failureText`, planning-switch.tsx's
// `explain`, planning-text.ts `IDEAS_WHO`, ideas/model.ts `DECIDED_FIRST`).
const CONFLICT_TOAST = "Couldn't turn Ideas off. This workroom changed while you were working, so the switch now shows where it stands.";
const ARCHIVED_TOAST = "Couldn't turn Ideas off. This workroom is archived, so nothing changed. Bring it back to change this.";
const IDEAS_WHO = "Only the workroom's owner can change this.";
const DECIDED_FIRST = "Someone decided on this idea while you were looking. What you did wasn't saved and no task was made. Here's where it stands now.";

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

// ---- people ----
const sessions = [];
const people = [];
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

// ---- the web app ----
const DESKTOP = { name: "1440x900 light", viewport: { width: 1440, height: 900 }, colorScheme: "light" };
const PHONE = { name: "375x812 dark", viewport: { width: 375, height: 812 }, colorScheme: "dark", isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const PHONE_LIGHT = { ...PHONE, name: "375x812 light", colorScheme: "light" };
const DESKTOP_DARK = { ...DESKTOP, name: "1440x900 dark", colorScheme: "dark" };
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
/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
/** Clicks `button` until `shown` is visible: a click before the page hydrates opens nothing. */
async function clickUntil(button, shown) {
  for (let n = 0; n < 6 && !(await shown.isVisible()); n++) {
    await button.click();
    await shown.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await shown.waitFor({ state: "visible", timeout: 5_000 });
}
/**
 * How `selector` sits on the screen: whether the page or the element scrolls sideways, whether every element under it with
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
const fitsOn = (layout) => !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0;
const shadeOk = (view, layout) => (view.colorScheme === "dark" ? (layout?.pageLuminance ?? 1) < 0.1 : (layout?.pageLuminance ?? 0) > 0.5);
const layoutLine = (l) => `width=${l?.width} page scrolls=${l?.pageScrolls} part scrolls=${l?.elementScrolls} text lines=${l?.texts} outside=${l?.outside} min contrast=${l?.minContrast} page luminance=${l?.pageLuminance}`;

/** Opens ⌘K (Control or Meta + K) and types "ideas". Answers the listed options' labels. */
async function paletteFor(page) {
  await hydrated(page);
  const box = page.getByRole("combobox", { name: "Jump to" });
  for (let n = 0; n < 4 && !(await box.isVisible()); n++) {
    await page.keyboard.press("ControlOrMeta+k");
    await box.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await box.waitFor({ state: "visible", timeout: 5_000 });
  await box.fill("ideas");
  await page.waitForTimeout(800);
  const labels = await page.getByRole("option").evaluateAll((els) => els.map((e) => e.querySelector("span")?.textContent?.trim() ?? ""));
  return labels;
}
/** The toast's words once one shows, or null. */
async function toastOf(page) {
  const shown = page.locator('[data-slot="toast"] p');
  await shown.first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
  return (await shown.count()) > 0 ? (await shown.first().innerText()).trim() : null;
}

// ======================================================================================================================
let stopped = null;
let owner, admin, member, team, room;
let archived = false;
const W = () => `/v1/workspaces/${room}`;
const titles = {};
const ideas = {};
const settingsOf = (who) => who.dash("GET", `${W()}/ideas/settings`);
const readIdea = (who, id) => who.dash("GET", `${W()}/ideas/${id}`);
const act = (who, id, verb, body) => who.dash("POST", `${W()}/ideas/${id}/${verb}`, body, { retry: false });
async function send(who, name) {
  titles[name] = marker();
  const r = await who.dash("POST", `${W()}/ideas`, { title: titles[name], description: `What I tried: ${marker()}` }, { retry: false });
  if (!r.ok) throw new Error(`submit ${name}: ${r.status} ${r.code}`);
  ideas[name] = r.body;
  return r.body;
}
const hasAll = (text, names) => names.every((n) => text.includes(titles[n]));

try {
  owner = await newPerson("qa958-owner");
  await owner.useNewOrg(RUN);
  team = owner.org;
  admin = await newPerson("qa958-admin");
  member = await newPerson("qa958-member");
  for (const p of [admin, member]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await p.must("POST", "/org-invitations/accept", { token });
    p.actingOrg = team;
  }
  room = await owner.createRoom(RUN);
  const addPerson = async (p, role) => owner.must("POST", `${W()}/members`, { principal_id: p.id, kind: "person", org_id: team, role, policy_version: await owner.policyVersion(room) });
  await addPerson(admin, "admin");
  await addPerson(member, "member");
  say(`setup: owner=${owner.id} admin=${admin.id} member=${member.id} org=${team} room=${room}`);
  const roomUrl = `${APP}/w/${room}`;
  const ideasPath = `/w/${room}/ideas`;

  // ---- ⌘K while Ideas is off ----
  await step("palette", "Ideas off: no Ideas in ⌘K", async () => {
    const s = await settingsOf(owner);
    await withPage(owner, DESKTOP, async (page) => {
      const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/ideas/settings"), { timeout: 30_000 }).catch(() => null);
      await page.goto(`${roomUrl}/tasks`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await asked;
      await page.waitForTimeout(1000);
      const labels = await paletteFor(page);
      const sidebar = await page.locator(`a[href="${ideasPath}"]`).count();
      rec("palette", "With Ideas off, the owner's ⌘K lists no Ideas and the Sidebar has none", s.ok && s.body?.enabled === false && !labels.includes("Ideas") && sidebar === 0, `enabled=${s.body?.enabled} options=${labels.length} Ideas listed=${labels.includes("Ideas")} sidebar links=${sidebar}`);
    });
  });

  // ---- Ideas on, and ideas from each person ----
  const on = await owner.dash("PUT", `${W()}/ideas/settings`, { policy_version: await owner.policyVersion(room), enabled: true, monthly_limit: 10 });
  if (!on.ok || on.body?.enabled !== true) throw new Error(`turning Ideas on: ${on.status} ${on.code}`);
  await send(owner, "o");
  await send(admin, "a1");
  for (const n of ["m1", "m2", "m3"]) await send(member, n);
  say(`ideas: ${Object.entries(ideas).map(([n, i]) => `${n}=${i.id} ${i.key}`).join(" ")}`);

  // ---- ⌘K while Ideas is on ----
  const paletteOpens = async (who, label) => {
    await withPage(who, DESKTOP, async (page) => {
      await page.goto(`${roomUrl}/tasks`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.locator(`a[href="${ideasPath}"]`).first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      const sidebar = await page.locator(`a[href="${ideasPath}"]`).count();
      const labels = await paletteFor(page);
      const option = page.getByRole("option").filter({ has: page.locator("span", { hasText: /^Ideas$/ }) }).first();
      let path = null;
      let tabs = false;
      if (labels.includes("Ideas")) {
        await option.click();
        await page.waitForURL((u) => u.pathname === ideasPath, { timeout: 30_000 }).catch(() => {});
        path = new URL(page.url()).pathname;
        tabs = await page.getByText("Your ideas", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
      }
      rec("palette", `With Ideas on, the ${label}'s ⌘K lists Ideas and choosing it opens the room's Ideas page`, sidebar > 0 && labels.includes("Ideas") && path === ideasPath && tabs, `sidebar links=${sidebar} options=${labels.length} Ideas listed=${labels.includes("Ideas")} opened Ideas=${path === ideasPath} page shown=${tabs}`);
    });
  };
  await step("palette", "Ideas on: owner's ⌘K", () => paletteOpens(owner, "owner"));
  await step("palette", "Ideas on: admin's ⌘K", () => paletteOpens(admin, "admin"));

  // ---- Features' error toasts ----
  const toastRun = async (what, expected, before) => {
    await withPage(owner, DESKTOP, async (page) => {
      const puts = [];
      page.on("response", (r) => {
        if (r.request().method() === "PUT" && new URL(r.url()).pathname.endsWith("/ideas/settings")) puts.push(r);
      });
      await page.goto(`${roomUrl}/settings`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      const sw = page.getByRole("switch", { name: "Ideas", exact: true });
      await sw.waitFor({ state: "visible", timeout: 60_000 });
      await hydrated(page);
      const checkedBefore = await sw.getAttribute("aria-checked");
      const made = await before();
      await sw.click();
      const toast = await toastOf(page);
      await page.waitForFunction(() => !document.querySelector('[role="switch"][aria-label="Ideas"]')?.hasAttribute("disabled"), null, { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const answer = puts[0] ? { status: puts[0].status(), code: (await puts[0].json().catch(() => null))?.error?.code } : null;
      const copies = toast ? await page.getByText(toast, { exact: true }).count() : 0;
      const alerts = await page.locator('#general-features [role="alert"]').count();
      const checkedAfter = await sw.getAttribute("aria-checked");
      const api = await settingsOf(owner);
      const want = what === "conflict" ? { status: 409, code: "version_conflict" } : { status: 409, code: "workspace_archived" };
      rec("toasts", `A ${what === "conflict" ? "conflicting" : "refused"} Ideas change shows one toast in the web's words, and Ideas stays on`, made && checkedBefore === "true" && answer?.status === want.status && answer?.code === want.code && toast === expected && copies === 1 && alerts === 0 && checkedAfter === "true" && api.body?.enabled === true, `set up=${made} PUT=${answer?.status} ${answer?.code} toast words match=${toast === expected} copies on page=${copies} alerts in Features=${alerts} switch before=${checkedBefore} after=${checkedAfter} API enabled=${api.body?.enabled}`);
      if (toast !== expected) say(`     toast seen: ${JSON.stringify(toast)}`);
    });
  };
  await step("toasts", "Conflict toast", () =>
    toastRun("conflict", CONFLICT_TOAST, async () => {
      // The room's policy version moves under the page: the owner changes the monthly limit by API.
      const r = await owner.dash("PUT", `${W()}/ideas/settings`, { policy_version: await owner.policyVersion(room), monthly_limit: 11 });
      return r.ok && r.body?.monthly_limit === 11;
    }),
  );
  await step("toasts", "Refused toast", () =>
    toastRun("refused", ARCHIVED_TOAST, async () => {
      const r = await owner.dash("POST", `${W()}/archive`, { policy_version: await owner.policyVersion(room) });
      archived = r.ok;
      return r.ok;
    }),
  );
  if (archived) {
    const back = await owner.dash("POST", `${W()}/unarchive`, { policy_version: await owner.policyVersion(room) });
    say(`room unarchived: ${back.status}`);
    if (back.ok) archived = false;
    else throw new Error(`unarchive ${back.status} ${back.code}`);
  }

  // ---- A human admin who isn't the owner ----
  await step("admin", "Admin by API", async () => {
    const sw = await admin.dash("PUT", `${W()}/ideas/settings`, { policy_version: await owner.policyVersion(room), enabled: false });
    const still = await settingsOf(owner);
    rec("admin", "The admin can't turn Ideas off", sw.status === 403 && sw.code === "not_allowed" && still.body?.enabled === true, `switch=${sw.status} ${sw.code} enabled after=${still.body?.enabled}`);
    const inbox = await admin.dash("GET", `${W()}/ideas?view=inbox`);
    const listed = new Set((inbox.body?.ideas ?? []).map((i) => i.id));
    const every = Object.values(ideas).every((i) => listed.has(i.id));
    rec("admin", "The admin's inbox lists every idea, the owner's and the member's included", inbox.ok && every, `inbox=${inbox.status} listed=${listed.size} all five=${every}`);
    const m1 = await readIdea(admin, ideas.m1.id);
    const rj = await act(admin, ideas.m1.id, "reject", { version: m1.body?.version });
    const a1 = await readIdea(admin, ideas.a1.id);
    const self = await act(admin, ideas.a1.id, "reject", { version: a1.body?.version });
    rec("admin", "The admin rejects another's idea, and is refused their own (self_triage)", rj.ok && rj.body?.status === "rejected" && self.status === 403 && self.code === "self_triage", `reject member's=${rj.status} ${rj.body?.status ?? rj.code} reject own=${self.status} ${self.code}`);
    const ar = await act(admin, ideas.m1.id, "archive", { version: rj.body?.version });
    const rs = await act(admin, ideas.m1.id, "restore", { version: ar.body?.version });
    rec("admin", "The admin archives and restores a decided idea", ar.ok && ar.body?.archived_at !== null && rs.ok && rs.body?.archived_at === null, `archive=${ar.status} ${ar.code ?? ""} restore=${rs.status} ${rs.code ?? ""}`);
    const bOwner = await admin.dash("PUT", `${W()}/ideas/blocks/${owner.id}`, {}, { retry: false });
    const bMember = await admin.dash("PUT", `${W()}/ideas/blocks/${member.id}`, {}, { retry: false });
    const refused = await member.dash("POST", `${W()}/ideas`, { title: marker(), description: marker() }, { retry: false });
    const ub = await admin.dash("DELETE", `${W()}/ideas/blocks/${member.id}`, {}, { retry: false });
    const again = await member.dash("POST", `${W()}/ideas`, { title: (titles.m4 = marker()), description: marker() }, { retry: false });
    if (again.ok) ideas.m4 = again.body;
    rec("admin", "The admin can't block the owner (not_allowed)", bOwner.status === 403 && bOwner.code === "not_allowed", `block owner=${bOwner.status} ${bOwner.code}`);
    rec("admin", "The admin blocks the member (submit refused idea_blocked) and unblocks them (submit works)", bMember.ok && bMember.body?.blocked === true && refused.status === 403 && refused.code === "idea_blocked" && ub.ok && ub.body?.blocked === false && again.ok, `block=${bMember.status} blocked submit=${refused.status} ${refused.code} unblock=${ub.status} submit after=${again.status} ${again.code ?? ""}`);
  });

  await step("admin", "Admin in the web", async () => {
    await withPage(admin, DESKTOP, async (page) => {
      await page.goto(`${roomUrl}/settings`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText(IDEAS_WHO, { exact: true }).first().waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
      const switches = await page.getByRole("switch", { name: "Ideas", exact: true }).count();
      const who = await page.getByText(IDEAS_WHO, { exact: true }).count();
      rec("admin", "Web: the admin's Features show Ideas as text with who may change it, and no switch", switches === 0 && who >= 1, `Ideas switches=${switches} owner-only line=${who}`);

      await page.goto(`${APP}${ideasPath}?show=all`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText(titles.o).first().waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
      const inbox = await page.locator("main").innerText();
      rec("admin", "Web: the admin's inbox lists the owner's, the admin's and the member's ideas", hasAll(inbox, ["o", "a1", "m1", "m2", "m3"]), `all listed=${hasAll(inbox, ["o", "a1", "m1", "m2", "m3"])}`);

      const sheet = page.getByRole("dialog");
      const buttons = async (id) => {
        await page.goto(`${APP}${ideasPath}?show=all&idea=${id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await sheet.waitFor({ state: "visible", timeout: 60_000 });
        await hydrated(page);
        await page.waitForTimeout(1000);
        const names = await sheet.getByRole("button").evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? ""));
        return { triage: ["Accept…", "Reject…", "Duplicate…"].every((n) => names.includes(n)), block: names.some((n) => /^Block .+ from sending ideas…$/.test(n)) };
      };
      const ofMember = await buttons(ideas.m2.id);
      const ofOwner = await buttons(ideas.o.id);
      const ofOwn = await buttons(ideas.a1.id);
      rec("admin", "Web: the admin's sheet offers triage and Block on the member's idea, triage but no Block on the owner's, and no triage on their own", ofMember.triage && ofMember.block && ofOwner.triage && !ofOwner.block && !ofOwn.triage, `member's: triage=${ofMember.triage} block=${ofMember.block}; owner's: triage=${ofOwner.triage} block=${ofOwner.block}; own: triage=${ofOwn.triage}`);

      // Reject the member's second idea in the web.
      await page.goto(`${APP}${ideasPath}?show=all&idea=${ideas.m2.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await sheet.waitFor({ state: "visible", timeout: 60_000 });
      await hydrated(page);
      const rejectBtn = sheet.getByRole("button", { name: "Reject", exact: true });
      await clickUntil(sheet.getByRole("button", { name: "Reject…", exact: true }), rejectBtn);
      await rejectBtn.click();
      const done = await sheet.getByText(/^Rejected\. .+ is told\.$/).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
      const m2 = await readIdea(owner, ideas.m2.id);
      rec("admin", "Web: the admin rejects the member's idea, and the API shows it rejected", done && m2.body?.status === "rejected", `confirmation shown=${done} status=${m2.body?.status}`);

      // A reject that loses to the owner's.
      const posts = [];
      page.on("response", (r) => {
        if (r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/ideas/${ideas.m3.id}/reject`)) posts.push(r);
      });
      await page.goto(`${APP}${ideasPath}?show=all&idea=${ideas.m3.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await sheet.waitFor({ state: "visible", timeout: 60_000 });
      await hydrated(page);
      const rejectBtn3 = sheet.getByRole("button", { name: "Reject", exact: true });
      await clickUntil(sheet.getByRole("button", { name: "Reject…", exact: true }), rejectBtn3);
      const m3 = await readIdea(owner, ideas.m3.id);
      const first = await act(owner, ideas.m3.id, "reject", { version: m3.body?.version });
      await rejectBtn3.click();
      const raced = await sheet.getByText(DECIDED_FIRST).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
      await page.waitForTimeout(500);
      const answer = posts[0] ? { status: posts[0].status(), code: (await posts[0].json().catch(() => null))?.error?.code } : null;
      const after = await readIdea(owner, ideas.m3.id);
      rec("admin", "Web: the admin's reject after the owner's shows \"decided first\" and changes nothing", first.ok && answer?.status === 409 && answer?.code === "version_conflict" && raced && after.body?.status === "rejected" && after.body?.version === first.body?.version, `owner's reject=${first.status} admin's POST=${answer?.status} ${answer?.code} notice shown=${raced} status=${after.body?.status} version unchanged=${after.body?.version === first.body?.version}`);
    });
  });

  // ---- Screens at 375px and in dark mode ----
  for (const view of [PHONE_LIGHT, PHONE, DESKTOP_DARK]) {
    await step("screens", `Owner's inbox at ${view.name}`, async () => {
      await withPage(owner, view, async (page) => {
        const answer = await page.goto(`${APP}${ideasPath}?show=all`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.getByText(titles.o).first().waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
        await hydrated(page);
        await page.waitForTimeout(1000);
        const listed = hasAll(await page.locator("main").innerText(), ["o", "a1", "m4"]);
        const l = await layoutOf(page, "main");
        rec("screens", `Web at ${view.name}: the owner's Ideas inbox lists the ideas and fits with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && listed && fitsOn(l) && shadeOk(view, l), `page=${answer?.status()} listed=${listed} ${layoutLine(l)}`);
        rec("screens", `Web at ${view.name}: the Ideas inbox's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
      });
    });
    await step("screens", `Owner's idea sheet at ${view.name}`, async () => {
      await withPage(owner, view, async (page) => {
        const answer = await page.goto(`${APP}${ideasPath}?show=all&idea=${ideas.a1.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const sheet = page.getByRole("dialog");
        await sheet.waitFor({ state: "visible", timeout: 60_000 });
        await hydrated(page);
        await page.waitForTimeout(1000);
        const shown = (await sheet.innerText()).includes(titles.a1);
        const l = await layoutOf(page, '[role="dialog"]');
        const box = await sheet.boundingBox();
        const inside = !!box && box.x >= -0.5 && box.x + box.width <= view.viewport.width + 0.5;
        rec("screens", `Web at ${view.name}: an idea's sheet shows the idea, sits inside the screen and fits with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && shown && inside && fitsOn(l) && shadeOk(view, l), `page=${answer?.status()} idea shown=${shown} sheet inside=${inside} ${layoutLine(l)}`);
        rec("screens", `Web at ${view.name}: the idea sheet's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
      });
    });
    await step("screens", `Member's Send an idea at ${view.name}`, async () => {
      await withPage(member, view, async (page) => {
        const answer = await page.goto(`${APP}${ideasPath}?tab=mine`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await hydrated(page);
        const form = page.getByRole("form", { name: "Send an idea" });
        await clickUntil(page.getByRole("button", { name: "Send an idea", exact: true }).first(), form);
        await page.waitForTimeout(800);
        const l = await layoutOf(page, '[role="dialog"]');
        const box = await page.getByRole("dialog").boundingBox();
        const inside = !!box && box.x >= -0.5 && box.x + box.width <= view.viewport.width + 0.5;
        rec("screens", `Web at ${view.name}: the member's Send an idea form sits inside the screen and fits with no sideways scroll on a ${view.colorScheme} page`, answer?.status() === 200 && inside && fitsOn(l) && shadeOk(view, l), `page=${answer?.status()} form inside=${inside} ${layoutLine(l)}`);
        rec("screens", `Web at ${view.name}: the Send an idea form's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
      });
    });
  }
} catch (error) {
  if (error instanceof Stop) stopped = error.message;
  else rec("run", "harness", false, `error: ${String(error?.message ?? error).slice(0, 300)}`);
  if (stopped) say(`STOPPED: ${stopped}`);
} finally {
  let cleanupFailed = 0;
  if (browser) await browser.close().catch(() => {});
  if (room && owner) {
    try {
      if (archived) {
        const back = await owner.dash("POST", `${W()}/unarchive`, { policy_version: await owner.policyVersion(room) });
        say(`cleanup: unarchive ${back.status}`);
      }
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: RUN });
      const after = await owner.dash("GET", W());
      say(`cleanup: room delete ${d.status} ${d.body?.status ?? d.code ?? ""}, then ${after.status} ${after.code ?? ""}`);
      if (!d.ok || after.status !== 404) cleanupFailed += 1;
    } catch (error) {
      cleanupFailed += 1;
      say(`cleanup: room error ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  if (team && owner) {
    const o = await owner.dash("POST", `/orgs/${team}/delete`, { confirm_name: RUN }).catch(() => null);
    say(`cleanup: organization delete ${o?.status ?? "failed"} ${o?.code ?? ""}`);
    if (!o?.ok) cleanupFailed += 1;
  }
  for (const p of people) {
    const out = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: ${p.label} sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  const text = written.join("");
  const leaks = [signupSecret, ...sessions.flatMap((c) => c.split("; ").map((pair) => pair.slice(pair.indexOf("=") + 1)))].filter((s) => s && s.length > 8 && text.includes(s)).length;
  const titleLeaks = Object.values(titles).filter((t) => text.includes(t)).length;
  rec("output", "No secret, session or idea text in the output", leaks === 0 && titleLeaks === 0, `credential hits=${leaks} idea text hits=${titleLeaks}`);
  const pass = results.filter((r) => r.state === "pass").length;
  const fail = results.filter((r) => r.state === "fail").length;
  const notRun = results.filter((r) => r.state === "not_run").length;
  say(`\nsign-ups used: ${sessions.length}`);
  say(`${pass} passed, ${fail} failed, ${notRun} not run${stopped ? " (stopped)" : ""}${cleanupFailed ? `; ${cleanupFailed} clean-up step(s) failed` : ""}`);
  process.exitCode = fail > 0 || stopped || cleanupFailed > 0 ? 1 : 0;
}
