// Staging check of the Mermaid surfaces docs/1027-staging-check.md's "Not covered" left open (issue 1027,
// docs/spec/MERMAID.md): the Write | Preview tab in the Brief, task and decision editors; diagrams in a decision, a
// submission note, the review's acceptance criteria and an idea; dark mode and a theme change; a wide diagram scrolling
// inside its panel at 1440 and 375 px; and Copy source, read back from the browser's clipboard. Agent-written Mermaid
// and Markdown stay inert. Firefox and the timeout limits stay out: the unit tests cover the limits.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node mermaid-surfaces-staging.mjs
//
// People: one take of staging's test sign-up. The owner makes an organization and a private room, and links one MCP
// agent, A, the room's member. No repository.
//
// - setup (API): the owner sets a Brief with an ER diagram and makes T1, offered to A, with a flowchart and a wide
//   flowchart in its instructions and a sequence diagram in its acceptance criteria; Ideas on with agent ideas. A
//   accepts T1, proposes a decision (a sequence diagram in its context, a `%%{init}%%` directive in its outcome) and sends
//   an idea (a state diagram, and a `javascript:` link outside the fence).
// - preview (Playwright, full Chromium, child-env.mjs's environment, 1440x900 light): Edit brief, then Preview, draws the
//   saved ER diagram; Edit instructions, then Preview, draws T1's flowchart; a new decision's context, typed by the
//   owner, draws in Preview before anything is saved. No Preview sends a write.
// - submit: A submits T1 with a note holding a flowchart with hostile labels, a `click … href "javascript:…"` diagram,
//   and hostile Markdown outside the fences.
// - read views: the decision page draws the context and refuses the directive; T1's page draws the submission note's
//   flowchart and refuses the click diagram; Review submission 1 draws the acceptance criteria's sequence diagram; the
//   idea's sheet draws its state diagram. Every drawn image's SVG has no script, handler, link, foreignObject or outside
//   url(); no `javascript:` link, `img[src=x]` or dialog appears on any page.
// - copy: Copy source on T1's flowchart says Copied, and the clipboard holds the fence's source exactly.
// - themes: setting the page's theme to dark redraws the image; with the dark theme cookie T1's page is dark and its
//   diagram is the dark drawing.
// - wide: at 1440x900 light and 375x812 dark the wide flowchart scrolls inside its panel, the scroller is focusable and
//   ArrowRight scrolls it, and the page doesn't scroll sideways.
// - data: the API reads back the instructions, the decision's context and the idea's description byte-for-byte.
// - cleanup: the room deleted, the agent disconnected, the organization deleted, the person signed out.
//
// Any 429 stops the run at once (nothing waits a limit out). Output: IDs, statuses, codes, counts and booleans only;
// every credential is checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node mermaid-surfaces-staging.mjs

Checks Mermaid's remaining web surfaces on staging (issue 1027, MERMAID.md): Write | Preview in the Brief, task and
decision editors; diagrams in a decision, a submission note, the review's acceptance criteria and an idea; dark mode;
a wide diagram scrolling inside its panel; Copy source read back from the clipboard; agent-written Mermaid staying
inert. Uses one new test person, one agent and one room; no repository. Stops at the first 429. Clean-up deletes the
room, disconnects the agent, deletes the organization and signs the person out. Output: IDs, statuses, codes, counts
and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`mermaid-surfaces-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { Target, Person, McpAgent, key } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const say = (line = "") => console.log(line);

// Any 429 stops the run: nothing here waits a limit out.
let limited = null;
let retryAfter = null;
/** When a limit resets, from a 429's Retry-After (seconds or a date), as an ISO time; null without one. */
const resetAt = (value) => {
  if (!value) return null;
  const at = /^\d+$/.test(value.trim()) ? Date.now() + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
class NoWait extends Target {
  async fetch(url, init = {}) {
    const response = await super.fetch(url, { ...init, retry: false });
    if (response.status === 429) retryAfter ??= resetAt(response.headers.get("retry-after")) ?? "no Retry-After header";
    return response;
  }
}
const T = new NoWait(BASE, { pollMs: 2000, onRequest: ({ url, status }) => status === 429 && (limited ??= new URL(url).pathname) });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qamm ${stamp}`;

// ---- results ----
const results = [];
const rec = (id, name, pass, detail = "") => {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  say(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  return pass;
};
class Stop extends Error {}
const checkLimit = () => {
  if (limited) throw new Stop(`429 from ${limited}; the limit resets at ${retryAfter ?? "an unknown time (no Retry-After seen)"}`);
};
const step = async (id, name, fn) => {
  checkLimit();
  try {
    await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${String(error?.message ?? error).split("\n")[0].slice(0, 300)}`);
  }
  checkLimit();
};

// ---- the Markdown, with a title per diagram so its image can be found by its alt text ----
const fence = (body) => "```mermaid\n" + body + "\n```";
const ER = `erDiagram
  accTitle: Orders schema MS1
  accDescr: Customers place orders, and orders hold items.
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ ORDER_ITEM : contains`;
const RETRY = `flowchart TD
  accTitle: Retry path MS2
  A[Request] --> B{Succeeded?}
  B -->|yes| C[Done]
  B -->|no| D[Wait and retry]
  D --> A`;
const WIDE = `flowchart LR
  accTitle: Wide pipeline MS3
${Array.from({ length: 36 }, (_, i) => `  S${i}[Stage ${String(i).padStart(2, "0")} checks] --> S${i + 1}`).join("\n")}`;
const CRITERIA_SEQ = `sequenceDiagram
  accTitle: Review sequence MS4
  participant C as Client
  participant S as Server
  C->>S: Pay
  S-->>C: Receipt`;
const HOSTILE = `flowchart LR
  accTitle: Submission flow MS5
  A["<script>alert(1)</script>"] --> B["<img src=x onerror=alert(1)>"]
  B --> C["javascript:alert(1)"]
  C --> D["<svg onload=alert(1)>"]`;
const CLICK = `flowchart LR
  A[Start] --> B[End]
  click A href "javascript:alert(1)"`;
const DECISION_SEQ = `sequenceDiagram
  accTitle: Checkout events MS6
  participant W as Web
  participant O as Orders
  W->>O: OrderPlaced
  O-->>W: OrderAccepted`;
const DIRECTIVE = `%%{init: {"securityLevel": "loose"}}%%
flowchart LR
  A --> B`;
const IDEA_STATE = `stateDiagram-v2
  accTitle: Idea states MS7
  [*] --> Draft
  Draft --> Review
  Review --> [*]`;
const TYPED = `classDiagram
  accTitle: Typed class MS8
  class Order {
    +id
    +total()
  }
  Order --> Item`;
const OUTSIDE = '[open me](javascript:alert(1)) <img src=x onerror=alert(1)> <script>alert(1)</script>';

const BRIEF = `Our checkout service, in one picture.\n\n${fence(ER)}\n\nThe text after it.`;
const INSTRUCTIONS = `Make the retry path match this.\n\n${fence(RETRY)}\n\nThe whole pipeline:\n\n${fence(WIDE)}\n\nThe text after the diagrams.`;
const CRITERIA = `The checkout follows this sequence.\n\n${fence(CRITERIA_SEQ)}`;
const NOTE = `${OUTSIDE}\n\n${fence(HOSTILE)}\n\n${fence(CLICK)}\n\nThe text after the note's diagrams.`;
const DECISION_CONTEXT = `Checkout needs an event record.\n\n${fence(DECISION_SEQ)}`;
const DECISION_OUTCOME = `${fence(DIRECTIVE)}`;
const IDEA_DESCRIPTION = `${OUTSIDE}\n\n${fence(IDEA_STATE)}`;
const CLICK_NOTE = "Diagrams can’t have clicks or links, so this one isn’t drawn. Line 3 has click.";
const SETTINGS_NOTE = "Diagrams can’t change their own settings, so this one isn’t drawn.";

// ---- the run's state ----
const sessions = [];
let owner, A, team, room, roomName, T1, decision, idea;
const W_ = () => `/v1/workspaces/${room}`;
const taskOf = (read) => read?.task ?? read;

// ---- the web app ----
let browser = null;
let dialogs = 0;
async function withPage({ width = 1440, height = 900, dark = false, clipboard = false } = {}, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    // Full Chromium draws at once; its headless shell asks first (security review M1), which docs/1027-staging-check.md covered.
    browser = await chromium.launch({ channel: "chromium", env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
  try {
    if (clipboard) await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
    const host = new URL(APP).hostname;
    const cookies = owner.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: team, domain: host, path: "/", secure: true, sameSite: "Lax" }, ...(dark ? [{ name: "podster-theme", value: "dark", domain: host, path: "/", secure: true, sameSite: "Lax" }] : [])]);
    const page = await context.newPage();
    page.on("dialog", (dialog) => {
      dialogs += 1;
      dialog.dismiss().catch(() => {});
    });
    page.on("response", (response) => {
      if (response.status() !== 429) return;
      limited ??= new URL(response.url()).pathname;
      retryAfter ??= resetAt(response.headers()["retry-after"]) ?? "no Retry-After header";
    });
    const writes = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== "GET" && request.method() !== "HEAD" && pathname.startsWith("/api/v1/")) writes.push(`${request.method()} ${pathname}`);
    });
    return await fn(page, writes);
  } finally {
    await context.close().catch(() => {});
  }
}
async function go(page, path) {
  const answer = await page.goto(`${APP}${path}`, { waitUntil: "load", timeout: 60_000 });
  return answer?.status() ?? 0;
}
/** Clicks `trigger` until `shown` is visible: a click before the page hydrates opens nothing. */
async function clickUntil(trigger, shown, tries = 8) {
  for (let n = 0; n < tries && !(await shown.isVisible().catch(() => false)); n++) {
    await trigger.click();
    await shown.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await shown.waitFor({ state: "visible", timeout: 5_000 });
}
/** The diagram panel in `scope` whose source names `title`, scrolled near the view, and its drawn image once there. */
async function drawn(scope, title, timeout = 45_000) {
  // Its source names it until it's drawn, and its image's alt text after: either finds it.
  const root = typeof scope.page === "function" ? scope.page() : scope;
  const panels = scope.locator('[data-slot="diagram-panel"]');
  const panel = panels.filter({ hasText: title }).or(panels.filter({ has: root.locator(`img[alt*="${title}"]`) })).first();
  await panel.waitFor({ state: "attached", timeout: 60_000 });
  const handle = await panel.elementHandle();
  await handle.scrollIntoViewIfNeeded().catch(() => {});
  const img = await handle.waitForSelector('img[src^="data:image/svg+xml"]', { timeout }).catch(() => null);
  if (!img) return { handle, img: null, src: "", alt: "", svg: "" };
  const src = (await img.getAttribute("src")) ?? "";
  return { handle, img, src, alt: (await img.getAttribute("alt")) ?? "", svg: svgOf(src) };
}
/** The panel in `scope` holding `text` in its source, as a note and code, never drawn. */
async function refused(scope, text, note) {
  const panel = scope.locator('[data-slot="diagram-panel"]').filter({ hasText: text }).first();
  await panel.waitFor({ state: "attached", timeout: 60_000 });
  await panel.scrollIntoViewIfNeeded().catch(() => {});
  const shown = await panel.getByText(note).waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  return { shown, images: await panel.locator("img").count(), code: await panel.locator("code.language-mermaid").count() };
}
const svgOf = (src) => {
  const comma = src.indexOf(",");
  if (comma < 0) return "";
  const head = src.slice(0, comma);
  const body = src.slice(comma + 1);
  return head.endsWith(";base64") ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body);
};
/** What an inert drawing must never hold (MM-09): script, handlers, links, foreignObject, outside fetches. */
const unsafeIn = (svg) => {
  const hits = [];
  if (/<script/i.test(svg)) hits.push("script");
  if (/<foreignObject/i.test(svg)) hits.push("foreignObject");
  if (/\son[a-z]+\s*=/i.test(svg)) hits.push("handler");
  if (/\s(?:xlink:)?href\s*=/i.test(svg)) hits.push("href");
  if (/<a[\s>]/i.test(svg)) hits.push("a");
  if (/@import|@font-face/i.test(svg)) hits.push("at-rule");
  if (/url\(\s*(?!['"]?#)/i.test(svg)) hits.push("url");
  return hits;
};
/** Markdown that must have stayed text on the page: no `javascript:` link, no planted image or script. */
const pageInert = (page) =>
  page.evaluate(() => ({
    js: document.querySelectorAll('a[href^="javascript:" i]').length,
    img: document.querySelectorAll('img[src="x"]').length,
    // A server-rendered page carries its data, the agent's text included, as script-safe JSON strings in vinext's RSC
    // payload scripts (`((self[Symbol.for(…)]??=…).bootstrap.rsc??={rsc:[]}).rsc.push(…)`, app-ssr-stream.js): data,
    // never run as written. Any other script holding the planted text would be a fault.
    ...(() => {
      const rsc = /^\s*\(\(self\[Symbol\.for\(/;
      const holding = [...document.querySelectorAll("script")].filter((s) => (s.textContent ?? "").includes("alert(1)"));
      const payload = holding.filter((s) => rsc.test(s.textContent ?? "") && (s.textContent ?? "").includes(".rsc.push("));
      return { script: holding.length - payload.length, flight: payload.length };
    })(),
  }));
const inertOk = (p) => p.js === 0 && p.img === 0 && p.script === 0;
const inertSays = (p) => `js-links=${p.js} img[src=x]=${p.img} scripts=${p.script} (RSC payload holding it=${p.flight})`;

async function openSheet(page, id) {
  const status = await go(page, `/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(id)}`);
  await page.getByRole("heading", { name: "Acceptance criteria" }).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 60_000 });
  return status;
}
/** The preview region of the Markdown field, after pressing Preview in `scope`. */
async function preview(scope) {
  const button = scope.getByRole("group", { name: "Write or preview" }).first().getByRole("button", { name: "Preview", exact: true });
  const region = scope.locator('[data-slot="markdown-preview"]').first();
  await clickUntil(button, region);
  return region;
}

// ======================================================================================================================
let stopped = null;
const lightSrc = {};
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  {
    const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` } });
    if (res.status === 429) throw new Stop(`the test sign-up answered 429; the limit resets at ${resetAt(res.headers.get("retry-after")) ?? "an unknown time (no Retry-After header)"}`);
    if (res.status !== 200) throw new Stop(`the test sign-up answered ${res.status}`);
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    sessions.push(cookie);
    owner = await Person.fromCookie(T, "qamm-owner", cookie);
  }
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} checkout`;
  room = await owner.createRoom(roomName);
  A = await McpAgent.connect(T, owner, `${RUN} agent A`);
  await owner.addAgent(room, A);
  say(`     organization ${team}; room ${room}; agent ${A.id}`);

  await step("setup", "brief, task, decision, idea", async () => {
    const brief = await owner.dash("PUT", `${W_()}/brief`, { policy_version: await owner.policyVersion(room), context: BRIEF });
    const made = await owner.dash("POST", `${W_()}/tasks`, { title: `${RUN} Retry the checkout`, instructions: INSTRUCTIONS, acceptance_criteria: CRITERIA, assignee: A.id, reviewer: owner.id, deliverable_types: ["note"] }, { idempotencyKey: key() });
    T1 = made.ok ? made.body.id : null;
    const accepted = T1 ? await A.call("accept_task", { workspace_id: room, task_id: T1, version: made.body.version, idempotency_key: key() }) : { ok: false, code: "no task" };
    const ideasOn = await owner.dash("PUT", `${W_()}/ideas/settings`, { policy_version: await owner.policyVersion(room), enabled: true, agents_enabled: true });
    const proposed = await A.call("propose_decision", { workspace_id: room, title: `${RUN} Store order status as events`, category: "architecture", context: DECISION_CONTEXT, outcome: DECISION_OUTCOME, idempotency_key: key() });
    decision = proposed.ok ? proposed.data : null;
    const sent = await A.call("submit_idea", { workspace_id: room, title: `${RUN} Show the order states`, description: IDEA_DESCRIPTION, idempotency_key: key() });
    idea = sent.ok ? sent.data : null;
    say(`     task ${T1 ?? "none"}; decision ${decision?.id ?? "none"}; idea ${idea?.id ?? "none"}`);
    rec("setup", "The owner sets the Brief and makes T1 for A; A accepts it, proposes a decision and sends an idea", brief.ok && !!T1 && accepted.ok && ideasOn.ok && !!decision?.id && !!idea?.id, `brief=${brief.status} ${brief.code ?? ""} task=${made.status} ${made.code ?? ""} accept=${accepted.ok ? "ok" : String(accepted.code).slice(0, 80)} ideas=${ideasOn.status} ${ideasOn.code ?? ""} decision=${proposed.ok ? "ok" : String(proposed.code).slice(0, 80)} idea=${sent.ok ? "ok" : String(sent.code).slice(0, 80)}`);
    if (!T1 || !accepted.ok) throw new Stop("T1 isn't ready");
  });

  // ---------------- preview: Write | Preview in the three editors ----------------
  await step("preview", "brief editor", async () => {
    await withPage({}, async (page, writes) => {
      const status = await go(page, `/w/${encodeURIComponent(room)}/overview`);
      const form = page.locator('form[aria-label="Edit brief"]');
      await clickUntil(page.getByRole("button", { name: "Edit brief", exact: true }).first(), form);
      const region = await preview(form);
      const d = await drawn(region, "Orders schema MS1");
      rec("preview", "Edit brief, then Preview, draws the saved ER diagram as an image named by its accTitle", status === 200 && !!d.img && d.alt.includes("Orders schema MS1") && /entity relationship/i.test(d.alt), `page=${status} drawn=${!!d.img} alt names it=${d.alt.includes("Orders schema MS1")}`);
      const back = form.getByRole("group", { name: "Write or preview" }).getByRole("button", { name: "Write", exact: true });
      await back.click();
      const editing = await form.locator('[data-slot="markdown-field"][data-view="write"]').count();
      rec("preview", "Write brings the editor back, and previewing sent no write", editing === 1 && writes.length === 0, `write view=${editing} writes=${writes.length}`);
    });
  });
  await step("preview", "task editor", async () => {
    await withPage({}, async (page, writes) => {
      const status = await openSheet(page, T1);
      const form = page.locator('form[aria-label="Edit instructions"]');
      await clickUntil(page.getByRole("button", { name: "Edit instructions", exact: true }).filter({ visible: true }).first(), form);
      const region = await preview(form);
      const d = await drawn(region, "Retry path MS2");
      rec("preview", "Edit instructions on T1, then Preview, draws its flowchart, and sends no write", status === 200 && !!d.img && d.alt.includes("Retry path MS2") && writes.length === 0, `page=${status} drawn=${!!d.img} alt names it=${d.alt.includes("Retry path MS2")} writes=${writes.length}`);
    });
  });
  await step("preview", "decision editor", async () => {
    await withPage({}, async (page, writes) => {
      const status = await go(page, `/w/${encodeURIComponent(room)}/decisions/new`);
      const form = page.locator('form[aria-label="Propose a decision"]');
      await form.waitFor({ state: "visible", timeout: 60_000 });
      const field = form.locator('[data-slot="markdown-field"]').first();
      const box = field.locator("textarea").first();
      await box.waitFor({ state: "visible", timeout: 30_000 });
      await box.fill(`Typed here, not saved.\n\n${fence(TYPED)}`);
      const region = await preview(field);
      const d = await drawn(region, "Typed class MS8");
      rec("preview", "A new decision's context, typed by the owner, draws its class diagram in Preview before it's saved, with no write", status === 200 && !!d.img && /class/i.test(d.alt) && d.alt.includes("Typed class MS8") && writes.length === 0, `page=${status} drawn=${!!d.img} alt names it=${d.alt.includes("Typed class MS8")} writes=${writes.length}`);
    });
  });

  // ---------------- submit ----------------
  await step("submit", "A submits T1", async () => {
    const read = taskOf(await owner.must("GET", `${W_()}/tasks/${T1}`));
    const sent = await A.call("submit_task", { workspace_id: room, task_id: T1, version: read.version, note: NOTE, idempotency_key: key() });
    const after = taskOf(await owner.must("GET", `${W_()}/tasks/${T1}`));
    rec("submit", "A submits T1 with a note holding Mermaid and hostile Markdown", sent.ok && after.status === "submitted", `${sent.ok ? "ok" : String(sent.code).slice(0, 80)} status=${after.status}`);
  });

  // ---------------- read views ----------------
  const svgs = [];
  await step("decision", "decision page", async () => {
    if (!decision?.id) return rec("decision", "The decision page", null, "no decision was proposed");
    await withPage({}, async (page) => {
      const status = await go(page, `/w/${encodeURIComponent(room)}/decisions/${encodeURIComponent(decision.id)}`);
      const d = await drawn(page, "Checkout events MS6");
      svgs.push(d.svg);
      rec("decision", "The agent's decision draws the sequence diagram in its context", status === 200 && !!d.img && d.alt.includes("Checkout events MS6"), `page=${status} drawn=${!!d.img} alt names it=${d.alt.includes("Checkout events MS6")}`);
      const r = await refused(page, "securityLevel", SETTINGS_NOTE);
      rec("decision", "Its outcome's %%{init}%% directive isn't drawn: the settings note, and the source as code", r.shown && r.images === 0 && r.code === 1, `note=${r.shown} images=${r.images} code=${r.code}`);
      const p = await pageInert(page);
      rec("decision", "Nothing in the agent's decision became a link, image or script", inertOk(p), inertSays(p));
    });
  });
  await step("submission", "T1's page and review", async () => {
    await withPage({}, async (page) => {
      const status = await openSheet(page, T1);
      const d = await drawn(page, "Submission flow MS5");
      svgs.push(d.svg);
      rec("submission", "A's submission note draws its flowchart with hostile labels", status === 200 && !!d.img && d.alt.includes("Submission flow MS5"), `page=${status} drawn=${!!d.img}`);
      const hits = unsafeIn(d.svg);
      rec("submission", "The hostile labels' drawing holds no script, handler, link, foreignObject or outside url()", d.svg.length > 0 && hits.length === 0, `svg bytes=${d.svg.length} found=${hits.join(",") || "none"}`);
      const r = await refused(page, 'click A href', CLICK_NOTE);
      rec("submission", "The note's click/javascript: diagram isn't drawn: the links note, and the source as code", r.shown && r.images === 0 && r.code === 1, `note=${r.shown} images=${r.images} code=${r.code}`);
      const after = await page.getByText("The text after the note's diagrams.").count();
      const p = await pageInert(page);
      rec("submission", "The note's Markdown outside the fences stays text, and the text after the diagrams shows", inertOk(p) && after >= 1, `${inertSays(p)} text after=${after}`);
      const trigger = page.getByRole("button", { name: /^Review submission 1/ }).filter({ visible: true }).first();
      const approve = page.getByRole("button", { name: "Approve submission 1", exact: true });
      await clickUntil(trigger, approve);
      const review = page.locator('[data-slot="review-scroll"]').filter({ has: approve }).first();
      const inReview = (await review.count()) > 0;
      const c = inReview ? await drawn(review, "Review sequence MS4") : { img: null, alt: "", svg: "" };
      svgs.push(c.svg);
      rec("criteria", "Review submission 1 draws the acceptance criteria's sequence diagram inside the review", inReview && !!c.img && c.alt.includes("Review sequence MS4"), `review open=${inReview} drawn=${!!c.img}`);
    });
  });
  await step("idea", "idea sheet", async () => {
    if (!idea?.id) return rec("idea", "The idea sheet", null, "no idea was sent");
    await withPage({}, async (page) => {
      const status = await go(page, `/w/${encodeURIComponent(room)}/ideas?idea=${encodeURIComponent(idea.id)}`);
      const d = await drawn(page, "Idea states MS7");
      svgs.push(d.svg);
      const p = await pageInert(page);
      rec("idea", "The agent's idea draws its state diagram, and its javascript: link and planted HTML stay text", status === 200 && !!d.img && d.alt.includes("Idea states MS7") && inertOk(p), `page=${status} drawn=${!!d.img} ${inertSays(p)}`);
    });
  });
  {
    const hits = svgs.filter(Boolean).flatMap(unsafeIn);
    rec("inert", "Every agent-written drawing is inert, and no dialog opened on any page", svgs.filter(Boolean).length >= 3 && hits.length === 0 && dialogs === 0, `drawings=${svgs.filter(Boolean).length} found=${[...new Set(hits)].join(",") || "none"} dialogs=${dialogs}`);
  }

  // ---------------- copy, and a theme change ----------------
  await step("copy", "copy source", async () => {
    await withPage({ clipboard: true }, async (page) => {
      await openSheet(page, T1);
      const d = await drawn(page, "Retry path MS2");
      lightSrc.retry = d.src;
      const button = (await d.handle.$('button:has-text("Copy source")')) ?? null;
      await button?.click();
      const copied = await d.handle.waitForSelector('button:has-text("Copied")', { timeout: 5_000 }).then(() => true, () => false);
      const text = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
      rec("copy", "Copy source says Copied, and the clipboard holds the fence's source exactly", !!button && copied && text !== null && text.trim() === RETRY.trim(), `button=${!!button} copied=${copied} read=${text !== null} same=${text !== null && text.trim() === RETRY.trim()} bytes=${text?.length ?? 0}`);
      // MM-17: the image redraws when the page's theme changes, and the old one stays until the new one arrives.
      await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
      let changed = null;
      for (const deadline = Date.now() + 30_000; !changed && Date.now() < deadline; ) {
        const src = await d.handle.$eval("img", (img) => img.getAttribute("src")).catch(() => null);
        if (src && src !== lightSrc.retry) changed = src;
        else await page.waitForTimeout(500);
      }
      lightSrc.retryDarkLive = changed;
      const header = await d.handle.$eval("b", (b) => b.textContent ?? "").catch(() => "");
      const root = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
      rec("themes", "Setting the page's theme to dark redraws T1's flowchart as a new image", !!changed && changed.startsWith("data:image/svg+xml"), `data-theme=${root || "none"} redrawn=${!!changed} panel header=${JSON.stringify(header.slice(0, 40))}`);
    });
  });
  await step("themes", "dark cookie", async () => {
    await withPage({ dark: true }, async (page) => {
      const status = await openSheet(page, T1);
      const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
      const d = await drawn(page, "Retry path MS2");
      // The first painted background, body then root; -1 when neither paints one.
      const bg = await page.evaluate(() => {
        // Through a canvas, so any colour syntax (oklch included) comes out as sRGB.
        const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
        for (const el of [document.body, document.documentElement]) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = getComputedStyle(el).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          if (a > 0) return Math.round((r + g + b) / 3);
        }
        return -1;
      });
      const sameAsLive = !!lightSrc.retryDarkLive && d.src === lightSrc.retryDarkLive;
      rec("themes", "With the dark theme saved, T1's page is dark and its flowchart is the dark drawing, not the light one", status === 200 && theme === "dark" && bg >= 0 && bg < 80 && !!d.img && d.src !== lightSrc.retry, `page=${status} data-theme=${theme || "none"} body brightness=${bg} drawn=${!!d.img} differs from light=${d.src !== lightSrc.retry} same as the live switch=${sameAsLive}`);
    });
  });

  // ---------------- wide ----------------
  for (const [width, height, dark] of [[1440, 900, false], [375, 812, true]]) {
    const at = `${width}px ${dark ? "dark" : "light"}`;
    await step("wide", at, async () => {
      await withPage({ width, height, dark }, async (page) => {
        await openSheet(page, T1);
        const d = await drawn(page, "Wide pipeline MS3");
        const scroller = d.handle ? await d.handle.$('[data-slot="diagram-scroller"]') : null;
        const before = scroller ? await scroller.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, tab: el.tabIndex, name: el.getAttribute("aria-label") })) : null;
        let moved = 0;
        if (scroller) {
          await scroller.focus();
          await page.keyboard.press("ArrowRight");
          await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(400);
          moved = await scroller.evaluate((el) => el.scrollLeft);
        }
        const pageWide = await page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, vw: window.innerWidth }));
        rec("wide", `At ${at} the wide flowchart scrolls inside its panel, focusable, and ArrowRight scrolls it; the page doesn't scroll sideways`, !!d.img && !!before && before.sw > before.cw && before.tab === 0 && moved > 0 && pageWide.sw <= pageWide.vw, `drawn=${!!d.img} scroller ${before?.sw ?? 0}/${before?.cw ?? 0} tabindex=${before?.tab ?? "none"} scrolled=${moved} page ${pageWide.sw}/${pageWide.vw}`);
      });
    });
  }

  // ---------------- data ----------------
  await step("data", "byte-for-byte", async () => {
    const task = taskOf(await owner.must("GET", `${W_()}/tasks/${T1}`));
    const d = decision?.id ? await A.call("get_decision", { workspace_id: room, decision_id: decision.id }) : null;
    const dd = d?.data?.decision ?? d?.data;
    const i = idea?.id ? await owner.dash("GET", `${W_()}/ideas/${idea.id}`) : null;
    const ib = i?.body?.idea ?? i?.body;
    rec("data", "The instructions, the decision's context (agent's read) and the idea's description read back exactly as sent", task.instructions === INSTRUCTIONS && task.acceptance_criteria === CRITERIA && dd?.context === DECISION_CONTEXT && ib?.description === IDEA_DESCRIPTION, `instructions=${task.instructions === INSTRUCTIONS} criteria=${task.acceptance_criteria === CRITERIA} decision=${d?.ok ? dd?.context === DECISION_CONTEXT : String(d?.code).slice(0, 60)} idea=${i?.status} ${ib?.description === IDEA_DESCRIPTION}`);
  });
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${String(e?.message ?? e).split("\n")[0].slice(0, 300)}`);
    rec("run", "harness", false, String(e?.message ?? e).split("\n")[0].slice(0, 200));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up: requests here may wait a limit out, so nothing is left behind ----------------
  let cleanupFailed = 0;
  const C = new Target(BASE, { pollMs: 2000 });
  const as = (p) => p && Object.assign(Object.create(Object.getPrototypeOf(p)), p, { target: C });
  const o = as(owner);
  if (o && room) {
    try {
      const d = await o.dash("POST", `${W_()}/delete`, { policy_version: await o.policyVersion(room), confirm_name: roomName });
      const after = await o.dash("GET", W_());
      say(`cleanup: room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status} ${after.code ?? ""}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const agentTokens = A ? [A.provider?.tokens?.()?.access_token, A.provider?.tokens?.()?.refresh_token].filter(Boolean) : [];
  if (A && o) {
    await A.close().catch(() => null);
    const gone = await o.dash("POST", `/agents/${A.id}/disconnect`, {}).catch(() => null);
    say(`cleanup: agent ${A.id} ${gone?.status === 200 ? "disconnected" : "could NOT be disconnected"}`);
    if (gone?.status !== 200) cleanupFailed += 1;
  }
  if (o && team) {
    const gone = await o.dash("POST", `/orgs/${team}/delete`, { confirm_name: `${RUN} team` }).catch(() => null);
    say(`cleanup: organization ${team} delete ${gone?.status ?? "failed"} ${gone?.code ?? ""}`);
    if (gone?.status !== 200) cleanupFailed += 1;
  }
  for (const cookie of sessions) {
    const out = await C.http("/api/auth/sign-out", { method: "POST", headers: { cookie, origin: C.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  rec("cleanup", "Room deleted, agent disconnected, organization deleted, person signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session or agent token in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${sessions.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
