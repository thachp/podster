// Staging check of an app's plain environment variables (decision 277, docs/spec/APP-ENV.md, stage 1), switched on for
// staging by `APP_ENV` since 2026-11-29 and not checked there until now. It covers what needs no release:
//
// - ENV-03: a person member, a guest person, a member agent, a guest agent and a public-claim agent can't add, change
//   or remove a variable. People get 403 `not_allowed` over the API; agents have no write tool over MCP, only
//   `list_app_env`.
// - ENV-04: a person member and a member agent with the Member preset read names, kinds and plain values; a member
//   agent whose grant was narrowed from that preset reads names and kinds only; nobody's answer has a secret field. A
//   guest person, a guest agent and a public-claim agent read nothing, and someone outside the room gets the room's 404.
// - ENV-12 with APP_ENV_KEY unset, as staging is until the owner runs scripts/wizards/app-env-secrets.sh: `kind: "secret"`
//   is refused 503 `secret_storage_unavailable` and nothing is stored (the secret slice; the architect's ruling Q-B of
//   2026-12-30). Once the key is set the owner's secret is stored instead, which this check then reports as a failure:
//   ENV-02 and ENV-14's secret cases replace it.
// - ENV-13, as built: a 33rd variable (`env_limit`), a 5 KiB value (`env_value_too_large`), `STORE` and `PODSTER_X`
//   (`env_name_reserved`), a lower-case name, and a stale `expected_version` (`version_conflict`). Secret-to-plain and a
//   preview secret equal to production's need secrets, so they aren't run.
// - The web app's Ship › Settings › Environment variables card: the owner edits a plain variable; a person member sees
//   it read-only; a guest person sees neither names nor values. At 375x812 light and dark and 1440x900 dark: no sideways
//   scroll, every text line inside the screen, text contrast at least 4.5:1, and a page that really is light or dark.
// - A public room's public read names no variable, and the audit holds no value.
//
// Not run, since each needs a release with code or a room deletion with a provider read: ENV-01, ENV-05 to ENV-09 and
// ENV-11. ENV-02, ENV-10, ENV-14 and ENV-15 need secrets or an out-of-band script write.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node app-env-staging.mjs
//
// People: four takes of staging's test sign-up. The owner makes an organization and a private room. The member joins
// the owner's organization and the room as a person member. The guest joins the room through a person invitation, as
// their personal organization. The partner makes a second organization and links two MCP agents: G, which joins as a
// guest through an organization invitation, and P, which claims a public opening once the room is made public. The
// owner links M (added as a member) and A (a member whose grant is narrowed from the Member preset).
//
// Output: IDs, statuses, codes, counts, names of test variables, ratios and booleans. Values are test strings that
// stay in memory and are checked absent from the output at the end, with every credential and the guest's address.
//
// Clean-up makes the room private again, deletes it, disconnects the agents and signs the people out.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node app-env-staging.mjs

Checks, on staging, an app's plain environment variables (decision 277, stage 1) without a release: who may add,
change, remove and read them over the API and MCP (ENV-03, ENV-04), the secret refusal as built (ENV-12), the name,
value, count and version refusals (ENV-13), the public read and the audit, and Ship's Environment variables card in the
web app for the owner, a member and a guest, at 375px and in dark mode. Uses four new test people, four agents and one
room, made public for a while for a public claim; no repository, preview, release or upload. Release-dependent cases
are recorded as not run. Clean-up makes the room private, deletes it, disconnects the agents and signs the people out.
Output: IDs, statuses, codes, variable names, counts, ratios and booleans; never a value.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`app-env-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check no credential or value reached it.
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
const { RoomPublisher } = await import("./room-publisher.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000, sleep });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qaenv ${stamp}`;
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
/** An MCP refusal's code: the tool's text is a code, or JSON holding one. */
const codeOf = (r) => {
  if (r.ok) return "ok";
  if (typeof r.code === "string") {
    try {
      const j = JSON.parse(r.code);
      return j?.error?.code ?? j?.code ?? r.code.slice(0, 60);
    } catch {
      if (/^[a-z_]+$/.test(r.code.trim())) return r.code.trim();
      const m = r.code.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? m[1] : `raw:${r.code.length}ch`;
    }
  }
  return "refused";
};
/** Polls `read` until `done` accepts it, for at most `seconds`; answers the last value. */
async function until(seconds, read, done, stepMs = 2000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
const tokens = [];
const secretsSeen = [];
/** Test values: never printed, and checked absent from the output at the end. */
const values = [];
const testValue = (n) => {
  const v = `qa-value-${n}-${Math.random().toString(36).slice(2, 12)}`;
  values.push(v);
  return v;
};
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
let owner, member, guest, partner, team, partnerOrg, M, A, G, P;
let room, roomName, guestEmail, handle;
const W = () => `/v1/workspaces/${room}`;
const ENV = () => `${W()}/app-env`;
const roomRead = (who = owner) => who.must("GET", W());
const memberOf = (read, id) => (read.members ?? []).find((m) => m.principal_id === id) ?? null;
const envRead = (who = owner) => who.dash("GET", ENV());
/** Sets a plain variable as `who`, at the set's version now unless `version` is given. */
const setVar = async (who, name, value, { kind = "plain", preview, version } = {}) => {
  const expected_version = version ?? (await owner.must("GET", ENV())).version;
  return who.dash("PUT", `${ENV()}/${encodeURIComponent(name)}`, { kind, value, ...(preview ? { preview } : {}), expected_version });
};
const removeVar = async (who, name, version) => who.dash("DELETE", `${ENV()}/${encodeURIComponent(name)}`, { expected_version: version ?? (await owner.must("GET", ENV())).version });
const VARIABLE_KEYS = new Set(["name", "kind", "value", "preview", "set_by", "updated_at"]);
/** Whether every variable in `body` has only the contract's keys, is plain, and has (or lacks) values as `withValues`. */
const shapeOf = (body, withValues) => {
  const vars = body?.variables ?? [];
  const extraKeys = vars.flatMap((v) => Object.keys(v).filter((k) => !VARIABLE_KEYS.has(k)));
  const secretField = vars.some((v) => "secret" in v || "sealed" in v || v.kind !== "plain");
  const valuesShown = vars.filter((v) => typeof v.value === "string").length;
  const previewValues = vars.filter((v) => typeof v.preview?.value === "string").length;
  return { count: vars.length, extraKeys, secretField, valuesShown, previewValues, ok: Array.isArray(body?.variables) && extraKeys.length === 0 && !secretField && (withValues ? valuesShown === vars.length : valuesShown === 0 && previewValues === 0) };
};
const shapeLine = (s) => `variables=${s.count} values shown=${s.valuesShown} preview values=${s.previewValues} extra keys=${s.extraKeys.join(",") || "none"} secret field=${s.secretField}`;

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
/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
const fitsOn = (layout) => !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0;
const shadeOk = (view, layout) => (view.colorScheme === "dark" ? (layout?.pageLuminance ?? 1) < 0.1 : (layout?.pageLuminance ?? 0) > 0.5);
const layoutLine = (l) => `width=${l?.width} page scrolls=${l?.pageScrolls} card scrolls=${l?.elementScrolls} text lines=${l?.texts} outside=${l?.outside} min contrast=${l?.minContrast} page luminance=${l?.pageLuminance}`;
const CARD = 'section[aria-label="Environment variables"]';
/** Opens Ship › Settings as `who` and waits for the Environment variables card; answers the page's status. */
async function openSettings(page) {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/ship?section=settings`, { waitUntil: "load", timeout: 60_000 });
  await page.locator(CARD).waitFor({ state: "visible", timeout: 60_000 });
  await hydrated(page);
  return answer?.status();
}
/** Whether any test value or the given names show in the page's text or its HTML, which carries the server's payload. */
async function leaksIn(page, names) {
  const text = await page.locator("body").innerText().catch(() => "");
  const html = await page.content().catch(() => "");
  return { names: names.filter((n) => text.includes(n) || html.includes(n)).length, values: values.filter((v) => text.includes(v) || html.includes(v)).length };
}

// ======================================================================================================================
let stopped = null;
const NAMES = ["QA_GREETING", "QA_REGION"];
const LABELS = { M: `${RUN} member M`, A: `${RUN} admin-role A`, G: `${RUN} guest G`, P: `${RUN} public P` };
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qaenv-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  member = await newPerson("qaenv-member");
  {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    tokens.push(token);
    await member.must("POST", "/org-invitations/accept", { token });
    member.actingOrg = team;
  }
  guest = await newPerson("qaenv-guest");
  {
    const session = await T.http("/api/auth/get-session", { headers: { cookie: guest.cookie, origin: T.base } });
    guestEmail = (await session.json().catch(() => null))?.user?.email;
    if (typeof guestEmail !== "string" || !guestEmail.includes("@")) throw new Stop(`the guest's session gave no address (${session.status})`);
    secretsSeen.push(guestEmail);
  }
  partner = await newPerson("qaenv-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} shop`;
  room = await owner.createRoom(roomName);
  await owner.must("POST", `${W()}/members`, { principal_id: member.id, kind: "person", org_id: team, role: "member", policy_version: await owner.policyVersion(room) });
  {
    const inv = await owner.must("POST", `${W()}/invitations`, { policy_version: await owner.policyVersion(room), invitee: { kind: "person", email: guestEmail } });
    if (inv.token) tokens.push(inv.token);
    const joined = await guest.dash("POST", "/v1/invitations/accept", { token: inv.token, org_id: guest.personalOrg });
    if (!joined.ok) throw new Stop(`the guest joining: ${joined.status} ${joined.code ?? ""}`);
  }
  M = await McpAgent.connect(T, owner, LABELS.M);
  agents.push({ agent: M, linker: owner });
  A = await McpAgent.connect(T, owner, LABELS.A);
  agents.push({ agent: A, linker: owner });
  G = await McpAgent.connect(T, partner, LABELS.G);
  agents.push({ agent: G, linker: partner });
  P = await McpAgent.connect(T, partner, LABELS.P);
  agents.push({ agent: P, linker: partner });
  await owner.addAgent(room, M, "member");
  await owner.addAgent(room, A, "member");
  // A's grant narrowed from the Member preset (tasks: own), which leaves it a member with no preset: the names-only view.
  const narrowed = await owner.dash("PUT", `${W()}/members/${A.id}/access`, { policy_version: await owner.policyVersion(room), preset: "member", scopes: { tasks: "own" } });
  {
    const inv = await owner.invite(room, partnerOrg);
    tokens.push(inv.token);
    const joined = await partner.accept(inv.token, partnerOrg, [G]);
    if (!joined.ok) throw new Stop(`G joining: ${joined.status} ${joined.code ?? ""}`);
  }
  say(`     owner ${owner.id}; member ${member.id}; guest ${guest.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}; M ${M.id}; A ${A.id}; G ${G.id}; P ${P.id}`);
  const read0 = await roomRead();
  const rows = Object.fromEntries([["member", member], ["guest", guest], ["M", M], ["A", A], ["G", G]].map(([k, who]) => [k, memberOf(read0, who.id)]));
  rec("setup", "The member is a person member; the guest a guest person; M a member agent with the Member preset; G a guest agent; the partner and P aren't in the room", rows.member?.role === "member" && rows.member?.kind === "person" && rows.guest?.role === "guest" && rows.guest?.kind === "person" && rows.M?.role === "member" && rows.M?.access?.preset === "member" && rows.G?.role === "guest" && !memberOf(read0, partner.id) && !memberOf(read0, P.id), `member=${rows.member?.kind}/${rows.member?.role} guest=${rows.guest?.kind}/${rows.guest?.role} M=${rows.M?.role}/${rows.M?.access?.preset} G=${rows.G?.role}/${rows.G?.access?.preset} A narrowed=${narrowed.status} ${narrowed.code ?? ""} A=${rows.A?.role ?? "none"}/${rows.A?.access?.preset ?? "no preset"}`);

  // ---------------- the owner adds variables over the API ----------------
  const v1 = testValue(1);
  const v2 = testValue(2);
  const v2preview = testValue("2p");
  await step("owner", "the owner adds two plain variables", async () => {
    const empty = await envRead();
    const first = await setVar(owner, NAMES[0], v1, { version: 0 });
    const second = await setVar(owner, NAMES[1], v2, { preview: { mode: "different", value: v2preview }, version: first.body?.version });
    const read = await envRead();
    const byName = Object.fromEntries((read.body?.variables ?? []).map((v) => [v.name, v]));
    const values1 = byName[NAMES[0]]?.value === v1 && byName[NAMES[0]]?.preview?.mode === "same";
    const values2 = byName[NAMES[1]]?.value === v2 && byName[NAMES[1]]?.preview?.mode === "different" && byName[NAMES[1]]?.preview?.value === v2preview;
    rec("owner", "Before any change the set is version 0 and empty; the owner's two PUTs answer 200 and raise the version to 2; the owner reads both values and preview modes back, set by the owner", empty.ok && empty.body?.version === 0 && (empty.body?.variables ?? []).length === 0 && first.ok && second.ok && read.body?.version === 2 && values1 && values2 && byName[NAMES[0]]?.set_by === owner.id, `empty=${empty.status} v${empty.body?.version} first=${first.status} ${first.code ?? ""} second=${second.status} ${second.code ?? ""} version=${read.body?.version} values match=${values1 && values2} set_by owner=${byName[NAMES[0]]?.set_by === owner.id}`);
    const same = await setVar(owner, NAMES[0], v1);
    rec("owner", "Asking for exactly what is stored answers 200 and writes nothing (version unchanged)", same.ok && same.body?.version === read.body?.version, `${same.status} version=${same.body?.version}`);
  });
  const ver = async () => (await owner.must("GET", ENV())).version;

  // ---------------- ENV-03: who may not write, over the API ----------------
  await step("ENV-03", "people who may not write", async () => {
    const before = await ver();
    const tries = [];
    for (const [label, who] of [["member", member], ["guest", guest]]) {
      const add = await setVar(who, "QA_NEW", testValue(`${label}-add`), { version: before });
      const change = await setVar(who, NAMES[0], testValue(`${label}-change`), { version: before });
      const remove = await removeVar(who, NAMES[0], before);
      tries.push([label, add, change, remove]);
    }
    const outside = await setVar(partner, "QA_NEW", testValue("partner"), { version: before });
    const outsideRemove = await removeVar(partner, NAMES[0], before);
    const after = await envRead();
    const unchanged = after.body?.version === before && (after.body?.variables ?? []).length === 2 && after.body.variables.find((v) => v.name === NAMES[0])?.value === v1;
    rec("ENV-03", "API: the person member's and the guest person's add, change and remove are each refused 403 not_allowed", tries.every(([, ...r]) => r.every((x) => x.status === 403 && x.code === "not_allowed")), tries.map(([l, ...r]) => `${l}: ${r.map((x) => `${x.status} ${x.code ?? ""}`).join(" / ")}`).join("; "));
    rec("ENV-03", "API: the partner, outside the room, gets the room's 404 workspace_not_found for add and remove", [outside, outsideRemove].every((x) => x.status === 404 && x.code === "workspace_not_found"), `add=${outside.status} ${outside.code ?? ""} remove=${outsideRemove.status} ${outsideRemove.code ?? ""}`);
    rec("ENV-03", "No refused request changed the set (same version, two variables, value unchanged)", unchanged, `version before=${before} after=${after.body?.version} variables=${(after.body?.variables ?? []).length}`);
  });

  // ---------------- ENV-03 and ENV-04 over MCP ----------------
  await step("ENV-03", "agents have no write tool", async () => {
    const lists = {};
    for (const [label, agent] of [["M", M], ["A", A], ["G", G], ["P", P]]) lists[label] = await agent.tools();
    const envTools = Object.fromEntries(Object.entries(lists).map(([l, t]) => [l, t.filter((n) => /env/i.test(n))]));
    const writers = Object.values(lists).flat().filter((n) => /env/i.test(n) && n !== "list_app_env");
    rec("ENV-03", "MCP: the only tool touching app variables is list_app_env, for every agent; none sets or removes one", writers.length === 0 && envTools.M.includes("list_app_env"), Object.entries(envTools).map(([l, t]) => `${l}=${t.join(",") || "none"} (${lists[l].length} tools)`).join(" "));
    const tried = await M.call("set_app_env_var", { workspace_id: room, name: "QA_NEW", kind: "plain", value: testValue("M-try"), expected_version: await ver() });
    const tried2 = await M.call("remove_app_env_var", { workspace_id: room, name: NAMES[0], expected_version: await ver() });
    const after = await envRead();
    rec("ENV-03", "MCP: M calling set_app_env_var or remove_app_env_var by name is refused as an unknown tool, and the set is unchanged", !tried.ok && !tried2.ok && (after.body?.variables ?? []).length === 2, `set=${codeOf(tried)} remove=${codeOf(tried2)} variables=${(after.body?.variables ?? []).length}`);
  });
  await step("ENV-04", "who reads what", async () => {
    const mem = await envRead(member);
    const ms = shapeOf(mem.body, true);
    const memValues = (mem.body?.variables ?? []).find((v) => v.name === NAMES[0])?.value === v1;
    rec("ENV-04", "API: the person member reads both names, kinds and plain values, and no secret field", mem.ok && ms.ok && ms.count === 2 && memValues, `${mem.status} ${shapeLine(ms)} value matches=${memValues}`);
    const m = await M.call("list_app_env", { workspace_id: room });
    const mShape = shapeOf(m.data, true);
    const mValues = (m.data?.variables ?? []).find((v) => v.name === NAMES[1])?.preview?.value === v2preview;
    rec("ENV-04", "MCP: M, a member agent with the Member preset, reads names, kinds, plain values and preview values, and no secret field", m.ok && mShape.ok && mShape.count === 2 && mValues, `${codeOf(m)} ${shapeLine(mShape)} preview value matches=${mValues}`);
    const aRow = memberOf(await roomRead(), A.id);
    if (aRow?.role === "member" && !["member", "coordinator"].includes(aRow?.access?.preset)) {
      const a = await A.call("list_app_env", { workspace_id: room });
      const aShape = shapeOf(a.data, false);
      rec("ENV-04", "MCP: A, a member agent whose grant was narrowed from the Member preset, reads names, kinds and preview modes only: no value field at all", a.ok && aShape.ok && aShape.count === 2, `${codeOf(a)} preset=${aRow?.access?.preset ?? "none"} tasks=${aRow?.access?.tasks} ${shapeLine(aShape)}`);
    } else rec("ENV-04", "MCP: a member agent with a narrowed grant reads names and kinds only", null, `A's row is ${aRow?.role ?? "none"}/${aRow?.access?.preset ?? "no preset"}, so this view wasn't reached`);
    const g = await envRead(guest);
    rec("ENV-04", "API: the guest person reads nothing: 403 not_allowed", g.status === 403 && g.code === "not_allowed" && !JSON.stringify(g.body ?? "").includes(NAMES[0]), `${g.status} ${g.code ?? ""}`);
    const ga = await G.call("list_app_env", { workspace_id: room });
    rec("ENV-04", "MCP: G, a guest agent, reads nothing", !ga.ok && !NAMES.some((n) => String(ga.code ?? "").includes(n)), codeOf(ga));
    const out = await envRead(partner);
    const pa = await P.call("list_app_env", { workspace_id: room });
    rec("ENV-04", "Outside the room: the partner gets 404 workspace_not_found; P, not yet in the room, is refused", out.status === 404 && out.code === "workspace_not_found" && !pa.ok, `partner=${out.status} ${out.code ?? ""} P=${codeOf(pa)}`);
  });

  // ---------------- ENV-12 with APP_ENV_KEY unset: a secret is refused 503 ----------------
  await step("ENV-12", "secret refused", async () => {
    const before = await ver();
    const secret = await setVar(owner, "QA_SECRET", testValue("not-a-secret"), { kind: "secret", version: before });
    const after = await envRead();
    rec("ENV-12", "API: the owner's kind secret (a test string, not a real secret) is refused 503 secret_storage_unavailable while APP_ENV_KEY is unset, and nothing is stored", secret.status === 503 && secret.code === "secret_storage_unavailable" && after.body?.version === before && !(after.body?.variables ?? []).some((v) => v.name === "QA_SECRET"), `${secret.status} ${secret.code ?? ""} version before=${before} after=${after.body?.version}`);
    const secretToPlainMember = await setVar(member, "QA_SECRET", testValue("member-secret"), { kind: "secret", version: before });
    rec("ENV-12", "API: the person member's kind secret is refused 403 not_allowed (who is asked first)", secretToPlainMember.status === 403 && secretToPlainMember.code === "not_allowed", `${secretToPlainMember.status} ${secretToPlainMember.code ?? ""}`);
  });

  // ---------------- the web app: owner edits, member reads, guest sees nothing ----------------
  const edited = testValue("web");
  await step("web", "the owner edits a plain variable in Ship › Settings", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      const status = await openSettings(page);
      const cardEl = page.locator(CARD);
      const listed = await cardEl.getByText(NAMES[0], { exact: true }).isVisible();
      await cardEl.getByRole("button", { name: `Edit ${NAMES[0]}`, exact: true }).click();
      const form = cardEl.getByRole("form", { name: `Edit ${NAMES[0]}` });
      await form.waitFor({ state: "visible", timeout: 15_000 });
      const field = form.getByLabel("Value on the live site", { exact: true });
      await field.fill(edited);
      await form.getByRole("button", { name: "Save", exact: true }).click();
      const saved = cardEl.getByText("Saved. The live site gets it with the next release.");
      await saved.waitFor({ state: "visible", timeout: 30_000 });
      const shown = await cardEl.getByText(edited, { exact: true }).isVisible();
      const read = await envRead();
      const now = (read.body?.variables ?? []).find((v) => v.name === NAMES[0]);
      rec("web", "Web (owner, 1440x900 light): Ship › Settings lists the variable; Edit › Value on the live site › Save says Saved; the row and the API read show the new value, set by the owner, version raised", status === 200 && listed && shown && now?.value === edited && now?.set_by === owner.id && read.body?.version === 3, `page=${status} listed=${listed} row shows new=${shown} API matches=${now?.value === edited} version=${read.body?.version}`);
    });
  });
  await step("web", "the member sees the card read-only", async () => {
    await withPage(member, DESKTOP, async (page) => {
      const status = await openSettings(page);
      const cardEl = page.locator(CARD);
      const names = await Promise.all(NAMES.map((n) => cardEl.getByText(n, { exact: true }).isVisible()));
      const valueShown = await cardEl.getByText(edited, { exact: true }).isVisible();
      const editButtons = await cardEl.getByRole("button", { name: /^(Edit|Remove)\b/ }).count();
      const addButton = await cardEl.getByRole("button", { name: "Add a variable" }).count();
      const readOnly = await cardEl.getByText("Only this workroom's owner and admins change them.").isVisible();
      rec("web", "Web (member, 1440x900 light): the card lists both names and the plain value, says only the owner and admins change them, and offers no Edit, Remove or Add", status === 200 && names.every(Boolean) && valueShown && editButtons === 0 && addButton === 0 && readOnly, `page=${status} names=${names.filter(Boolean).length}/2 value shown=${valueShown} edit/remove buttons=${editButtons} add=${addButton} read-only note=${readOnly}`);
    });
  });
  await step("web", "the guest sees nothing of the variables", async () => {
    await withPage(guest, DESKTOP, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/ship?section=settings`, { waitUntil: "load", timeout: 60_000 });
      await page.locator("main").first().waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      const cardShown = await page.locator(CARD).isVisible();
      const hiddenNote = cardShown ? await page.locator(CARD).getByText("Only people in this workroom, and its member agents, see the app's variables.").isVisible() : false;
      const leaks = await leaksIn(page, NAMES);
      rec("web", "Web (guest, 1440x900 light): Ship › Settings shows no variable name or value, in its text or its HTML; the card, if shown, says only people in the room and member agents see them", leaks.names === 0 && leaks.values === 0 && (!cardShown || hiddenNote), `page=${answer?.status()} card shown=${cardShown} hidden note=${hiddenNote} names found=${leaks.names} values found=${leaks.values}`);
    });
  });
  for (const view of [PHONE_LIGHT, PHONE, DESKTOP_DARK]) {
    await step("screens", `the owner's card at ${view.name}`, async () => {
      await withPage(owner, view, async (page) => {
        const status = await openSettings(page);
        const l = await layoutOf(page, CARD);
        rec("screens", `Web (owner) at ${view.name}: the Environment variables card fits with no sideways scroll on a ${view.colorScheme} page`, status === 200 && fitsOn(l) && shadeOk(view, l), `page=${status} ${layoutLine(l)}`);
        rec("screens", `Web (owner) at ${view.name}: the card's text contrast is at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast}`);
        await page.locator(CARD).getByRole("button", { name: "Add a variable", exact: true }).click();
        const form = page.locator(CARD).getByRole("form", { name: "Add a variable" });
        await form.waitFor({ state: "visible", timeout: 15_000 });
        await form.getByRole("button", { name: "A different value", exact: true }).click().catch(() => {});
        const f = await layoutOf(page, CARD);
        rec("screens", `Web (owner) at ${view.name}: with the Add a variable form open (previews: a different value), the card still fits, contrast at least 4.5:1`, fitsOn(f) && (f?.minContrast ?? 0) >= 4.5, layoutLine(f));
      });
    });
  }
  await step("screens", "the member's card at 375x812 dark", async () => {
    await withPage(member, PHONE, async (page) => {
      const status = await openSettings(page);
      const l = await layoutOf(page, CARD);
      rec("screens", "Web (member) at 375x812 dark: the read-only card fits with no sideways scroll on a dark page, contrast at least 4.5:1", status === 200 && fitsOn(l) && shadeOk(PHONE, l) && (l?.minContrast ?? 0) >= 4.5, `page=${status} ${layoutLine(l)}`);
    });
  });

  // ---------------- ENV-13 as built: each refusal by its own code ----------------
  await step("ENV-13", "refusals", async () => {
    const v = await ver();
    const big = await setVar(owner, "QA_BIG", "x".repeat(5 * 1024), { version: v });
    const bigPreview = await setVar(owner, "QA_BIG", "small", { preview: { mode: "different", value: "y".repeat(5 * 1024) }, version: v });
    const store = await setVar(owner, "STORE", testValue("store"), { version: v });
    const assets = await setVar(owner, "ASSETS", testValue("assets"), { version: v });
    const podster = await setVar(owner, "PODSTER_X", testValue("podster"), { version: v });
    const cf = await setVar(owner, "CF_X", testValue("cf"), { version: v });
    const lower = await setVar(owner, "qa_lower", testValue("lower"), { version: v });
    const stale = await setVar(owner, "QA_STALE", testValue("stale"), { version: v - 1 });
    const goneRemove = await removeVar(owner, "QA_NOT_THERE", v);
    const line = (r) => `${r.status} ${r.code ?? ""}`;
    rec("ENV-13", "A 5 KiB value, live or preview, is refused 400 env_value_too_large", [big, bigPreview].every((r) => r.status === 400 && r.code === "env_value_too_large"), `live=${line(big)} preview=${line(bigPreview)}`);
    rec("ENV-13", "STORE, ASSETS, PODSTER_X and CF_X are each refused 400 env_name_reserved", [store, assets, podster, cf].every((r) => r.status === 400 && r.code === "env_name_reserved"), `STORE=${line(store)} ASSETS=${line(assets)} PODSTER_X=${line(podster)} CF_X=${line(cf)}`);
    rec("ENV-13", "A lower-case name is refused 400 (env_name_invalid, or the gateway's path check)", lower.status === 400 && ["env_name_invalid", "invalid_argument"].includes(lower.code), line(lower));
    rec("ENV-13", "A stale expected_version is refused 409 version_conflict; removing a name the room doesn't have is 404 not_found", stale.status === 409 && stale.code === "version_conflict" && goneRemove.status === 404 && goneRemove.code === "not_found", `stale=${line(stale)} remove missing=${line(goneRemove)}`);
    const after = await envRead();
    rec("ENV-13", "None of the refusals changed the set", after.body?.version === v && (after.body?.variables ?? []).length === 2, `version before=${v} after=${after.body?.version} variables=${(after.body?.variables ?? []).length}`);
  });
  await step("ENV-13", "the 33rd variable", async () => {
    // A remove and an add back first, so removing works too; then fill to 32 with short values, under the 64 KiB total.
    const removed = await removeVar(owner, NAMES[1]);
    const back = await setVar(owner, NAMES[1], v2, { preview: { mode: "different", value: v2preview } });
    let version = back.body?.version ?? (await ver());
    let failedAdd = null;
    for (let n = 3; n <= 32 && !failedAdd; n++) {
      const r = await setVar(owner, `QA_FILL_${String(n).padStart(2, "0")}`, `fill-${n}`, { version });
      if (!r.ok) failedAdd = `${n}: ${r.status} ${r.code ?? ""}`;
      else version = r.body.version;
    }
    const count = ((await envRead()).body?.variables ?? []).length;
    const thirtyThird = await setVar(owner, "QA_FILL_33", "fill-33", { version });
    const after = await envRead();
    rec("ENV-13", "The owner removes a variable (200, gone) and adds it back; the set fills to 32; the 33rd is refused 409 env_limit and not stored", removed.ok && back.ok && !failedAdd && count === 32 && thirtyThird.status === 409 && thirtyThird.code === "env_limit" && (after.body?.variables ?? []).length === 32, `remove=${removed.status} back=${back.status} fill failure=${failedAdd ?? "none"} count=${count} 33rd=${thirtyThird.status} ${thirtyThird.code ?? ""} after=${(after.body?.variables ?? []).length}`);
  });

  // ---------------- the audit holds no value ----------------
  await step("audit", "names, never values", async () => {
    const entries = await owner.audit(room);
    const envEntries = entries.filter((e) => /app_env/.test(JSON.stringify(e.action ?? e.type ?? e.kind ?? "")) || /app_env/.test(JSON.stringify(e)));
    const text = JSON.stringify(entries);
    const found = values.filter((v) => text.includes(v)).length;
    rec("audit", "The room's audit has app-variable entries and none holds a test value", envEntries.length > 0 && found === 0, `audit entries=${entries.length} app-variable entries=${envEntries.length} values found=${found}`);
  });

  // ---------------- a public claim, and the public read ----------------
  await step("public", "a public-claim participant", async () => {
    // A public room needs a person's review (decision 213).
    await owner.must("PUT", `${W()}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    const role = await owner.must("POST", `${W()}/roles`, { publicly_claimable: true, title: "Reviewer", responsibilities: "Review the shop", preset: "public_participant", capacity: 1, policy_version: await owner.policyVersion(room) });
    const published = await publisher.publish(owner, room);
    if (!published.ok) throw new Stop(`making the room public: ${published.status} ${published.code ?? ""}`);
    handle = published.body?.public_handle;
    await partner.must("PUT", `/agents/${P.id}/participation-policy`, { policy: "public_claims" });
    const claimed = await until(45, () => P.call("claim_public_opening", { handle, role_id: role.id }), (r) => r.ok, 3000);
    const inRoom = await P.call("get_workspace", { workspace_id: room });
    rec("public", "The room is public; P, another organization's agent, claims its public opening and reads the room", published.body?.visibility === "public" && claimed.ok && inRoom.ok, `visibility=${published.body?.visibility} claim=${codeOf(claimed)} reads room=${codeOf(inRoom)}`);
    if (!claimed.ok) return;
    const pa = await P.call("list_app_env", { workspace_id: room });
    const tools = (await P.tools()).filter((n) => /env/i.test(n));
    rec("ENV-04", "MCP: P, here only through a public claim, reads nothing of the variables", !pa.ok && !NAMES.some((n) => String(pa.code ?? "").includes(n)), `${codeOf(pa)} env tools=${tools.join(",") || "none"}`);
    rec("ENV-03", "MCP: P has no tool that sets or removes a variable", tools.every((n) => n === "list_app_env"), `env tools=${tools.join(",") || "none"}`);
    const pub = await partner.dash("GET", `/v1/public/workrooms/${encodeURIComponent(handle)}`);
    const body = JSON.stringify(pub.body ?? "");
    const named = NAMES.filter((n) => body.includes(n)).length + (body.includes("QA_FILL_") ? 1 : 0);
    const valued = values.filter((v) => body.includes(v)).length;
    rec("public", "The public room's public read, for someone outside it, names no variable and holds no value", pub.status === 200 && named === 0 && valued === 0, `${pub.status} names found=${named} values found=${valued}`);
    const g = await envRead(guest);
    rec("ENV-04", "API: in the public room the guest person still reads nothing: 403 not_allowed", g.status === 403 && g.code === "not_allowed", `${g.status} ${g.code ?? ""}`);
  });

  // ---------------- not run here ----------------
  const notRun = [
    ["ENV-01", "Owner adds a plain variable and releases an app that returns it", "needs a release of an app with code"],
    ["ENV-02", "A secret canary appears nowhere", "secrets aren't built"],
    ["ENV-05", "A value change between request and approval, and between approval and upload, ends the release", "needs a release"],
    ["ENV-06", "A value change with no release leaves the live app's old value", "needs a live release with code"],
    ["ENV-07", "A preview reading a secret gets the placeholder or the preview value", "needs a preview and secrets"],
    ["ENV-08", "Rollback after a plain change and after a secret Replace", "needs two releases and secrets"],
    ["ENV-09", "A static release in a room with variables is given no bindings", "needs a release"],
    ["ENV-10", "A secret binding put on a script out of band is reported foreign", "needs a provider write outside Podster"],
    ["ENV-11", "Room deletion removes the rows and the scripts, confirmed by Cloudflare's read", "needs released scripts and a provider read"],
    ["ENV-13", "Secret to plain, and a preview secret equal to production's", "secrets aren't built"],
    ["ENV-14", "An idempotent retry with a different secret value", "secrets aren't built"],
    ["ENV-15", "Cloudflare's read of a released script", "needs a release and a provider read"],
  ];
  for (const [id, name, why] of notRun) rec(id, name, null, why);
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
  const { left } = await publisher.stop();
  say(`cleanup: ${left ? `${left} room(s) could NOT be made private again` : "no room left public"}`);
  if (left) cleanupFailed += 1;
  if (owner && room) {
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
  rec("cleanup", "Room made private and deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens, ...tokens, ...secretsSeen].filter((s) => s && output.includes(s)).length;
  const valuesLeaked = values.filter((v) => output.includes(v)).length;
  rec("cleanup", "No sign-up secret, session, agent token, invitation token, address or test value in this run's output", leaked === 0 && valuesLeaked === 0, `credentials found=${leaked} values found=${valuesLeaked}`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
