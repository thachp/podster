// A static check of the API's, the gateway's and the web app's tests for tests that depend on wall-clock time or on what another
// test left running: rule 1 of docs/review-standards.md. Four such tests reached review or main in one week.
//
//   node test-timing-check.mjs [--self-test] [--json] [file.spec.ts ...]
//
// It reports nine things:
//
// - sleep: a timer used as a wait.
//   - `setTimeout` or `setInterval` inside a `new Promise(...)`, or awaited. That includes reaching it as
//     `globalThis.setTimeout`, `globalThis["setTimeout"]` (and `window`, `self`, `global`), or through a name bound to
//     any of those (`const later = setTimeout`).
//   - `promisify` of a timer; any timer from `timers/promises`, imported by name, as a namespace or dynamically.
//   - `scheduler.wait`; a call with an argument to a function named like a sleep (`sleep`, `delay`, `pause`, `wait`);
//     any call, with arguments or none, to a sleep imported under any name, or to a helper file's export that sleeps.
//     A helper sleeps when its sleep is in it or in a named function inside it (a callback it passes to `vi.waitFor`).
//   - every call to a function in the same file that sleeps, or calls one that does, found where the call is: so a new
//     test calling an allowed helper is a new finding. (One finding per line: two calls on one line are one.)
//   - A timer inside `vi.waitFor`'s callback is still a sleep: `vi.waitFor` already polls, and a sleep inside each try
//     only adds time. Write the try without it.
// - margin: a wall-clock bound in an expectation that real time can use up. A clock reading is `Date.now()`,
//   `performance.now()`, `new Date().getTime()` or `.valueOf()`, `+new Date()`, `Number(new Date())`, or a call through
//   a name bound to `Date.now`. Inside `expect(...)` and its matcher's arguments, it reports:
//   - the difference of two readings, written there or held by a name;
//   - a lower bound read now plus or minus a number (`toBeGreaterThan(Date.now() + 500)`);
//   - an upper bound from an earlier reading plus a number (`toBeLessThan(before + 9_000)`);
//   - an exact match on a reading read now plus a number;
//   - a value minus a reading, compared with a number, written there or held by a const: `stamp - started <= 5 min +
//     2 s` is an upper bound from an earlier reading, and `expires - Date.now() > 1 day` a lower bound read now;
//   - the same bounds inside a comparison (`expect(stamp - started <= 5_000).toBe(true)`), or held by a name that is only ever asserted (`const soon = Date.now() +
//     500`). A name that is also given to the code under test (`far`, set as a due time) holds a value the test set,
//     and comparing with it is no margin.
//   An upper bound read now and a lower bound read earlier only loosen with time, and pass.
// - unquieted: an API spec that makes a room and has no `alarmQuiet` call inside an `afterEach`, an `afterAll` or a
//   `finally`, so a room's alarm can reach a later test. Making a room is a call whose static strings say POST to a
//   path ending `/v1/workspaces` (a literal, a template's fixed tail, a concatenation's last part, or a constant), a `fetch` of that path with
//   `method: "POST"`, or a call to a function, in the file or in a helper file it imports, that does one of those.
//   This is per file: it doesn't follow which rooms reach the quieting call.
// - runtime-alarms: an API spec that makes a room and never calls `manualAlarms` (apps/api/test/alarm.ts), which puts a
//   room's alarms under the test's control: the runtime's own firing does nothing there, and only the test's passes run
//   the job. That is the default a room helper gives; a spec that keeps the runtime's alarms is listed with its reason.
//   Per file too: it doesn't show that every room reaches the call.
// - direct-alarm: a Durable Object's alarm handler called directly in the API's test folder, anywhere but
//   apps/api/test/alarm.ts itself: `x.alarm()`, `x["alarm"]()`, `x.alarm.call(...)`, `.apply` or `.bind`,
//   `runDurableObjectAlarm`, or the handler taken under another name (`const run = x.alarm`, `const { alarm } = x`). In a
//   room whose alarms are the test's that call does nothing; the helpers there run the job through the room's
//   test-only route. It misses a handler reached through a computed name or passed as an argument.
// - runtime-opt-out: each call to `runtimeAlarms`, which gives a room back to the runtime's own alarms, so every
//   opt-out is listed with its reason.
// - bare-alarm-read: a call to `getAlarm` (`state.storage.getAlarm()`, `["getAlarm"]`, or a function of that name) in
//   an API test file whose rooms are the test's (it calls `manualAlarms`, or imports a helper file of the folder that
//   does), anywhere but apps/api/test/alarm.ts. In such a room an alarm due at once is taken by the runtime's own
//   firing, which records when it was due and deletes it: a bare read straight after a command races that firing and
//   reads null. `nextAlarm` reads the stored alarm or, when none is, the one the firing took. A bare read that is right
//   (one in the command's or the pass's own turn, or of an object whose alarms aren't the test's) is listed with its
//   reason. It misses a file whose rooms come from a helper it doesn't import by a relative path.
// - relative-rewind: a string in the API's test folder that moves a room's `schema_version` by arithmetic on itself
//   (`SET version = version - 31`, `(version - 1)`, `1 + version`). Such a rewind counts back from the newest step, so every step appended to
//   `MIGRATIONS` changed what it meant and had to be bumped. Use `rewindTo(sql, step)` from apps/api/test/schema-steps.ts,
//   which names the step the test puts back. Not a timing rule; it lives here because this check already reads every
//   API test, and `npm test` and CI run it. It misses SQL built by concatenation or a template's expressions.
// - split-clock: a token whose `iat` and `exp` each come from their own clock reading: `.setIssuedAt(...)` and
//   `.setExpirationTime(...)` in one chain, or `iat` and `exp` in one object literal, each with a reading written in
//   it. Two readings can fall either side of a second, so a 60-second token is sometimes signed for 61 seconds, which
//   the API refuses. Read the clock once (`const now = Math.floor(Date.now() / 1000)`) and use it for both. It misses
//   readings reached through a name, or a helper that reads the clock for one of the two.
//
// It reads every file under apps/api/test and apps/gateway/test, specs and the helpers and stand-ins beside them, whether a
// spec imports them or not, and the web app's tests: every `*.test.ts` and `*.test.tsx` in apps/web and every file under
// apps/web/test, its router and other stand-ins. The web app's product code beside its tests isn't read, even where a test
// imports it; the room rules (unquieted, runtime-alarms) apply to the API's specs only, direct-alarm,
// runtime-opt-out and bare-alarm-read to the API's folder. An imported helper file's sleeping and room-making exports are followed into the specs that call them;
// a sleeping export is also followed through a default export, a re-export (`export { a as b } from`, `export * from`)
// and a namespace import (`import * as m`, then `m.f()`), to the function and file its sleep is in.
//
// How it reads TypeScript: esbuild (pinned in e2e/package.json, so a bump elsewhere can't change it) strips the types
// with a source map. acorn parses what is left, as static-check.mjs does, and each finding is mapped back to its line.
// So a comment never trips it and a string is only ever a string. Names are resolved by scope: a `const` of the same
// name in another test is another name. Bindings are followed when simple: `const a = b`, never through an object, an
// array, a parameter, a reassignment or another module's export.
//
// KNOWN GAPS. It is a net, not a proof, and these pass it:
// - a timer passed as an argument (`retry(fn, setTimeout)`), taken by destructuring (`const { setTimeout: t } =
//   globalThis`), called with `.call`, `.apply` or `.bind`, reached by a computed name that isn't a literal, called as
//   `(0, setTimeout)(...)`, or held in a `let` that is reassigned;
// - a timer whose resolver is held outside it (`let done; const p = new Promise((r) => (done = r)); setTimeout(done,
//   50); await p`): the timer isn't inside the Promise, and isn't awaited;
// - a busy loop on the clock (`while (Date.now() < until) {}`), which waits without a timer;
// - a margin checked with `if` and `throw`, or with `assert`, rather than `expect`;
// - a sleep inside a package's code, or in a file outside the two test folders;
// - a call to a helper that sleeps, made from another file, unless the export is a function declaration, a function or
//   arrow held by a `const`, or a name bound to one of those (exported by name, as the default, or re-exported with
//   `export { a } from` or `export * from`), and it is imported by name, as the default, or as a namespace whose member
//   is called (`m.f()`). These pass: `export * as m from`; a namespace passed on or destructured; an export wrapped in a
//   higher-order function (`export const poll = wrap(...)`, `export default wrap(...)`); a sleep in an object's method
//   (`helpers.poll()`); and one in a class's static method (`Rooms.poll()`);
// - a clock read inside a helper function and returned to the test;
// - a room made through a Durable Object's own routes (`stub.fetch("https://workspace/internal/...")`), through a
//   `Request` object, or with the method or path computed at run time, or through a helper file's export reached by a
//   default export, a re-export or a namespace (only sleeps are followed those ways);
// - a shared counter or limit key that other tests also spend, and a rate limit's wall-clock window. Two are known:
//   test-timing-allow.json lists them under `known_gaps`.
//
// test-timing-allow.json lists the findings that stay. Each entry has its category (the file's header defines them),
// its reason, `owed: true` where it is a debt rather than right, and `count`, how many findings it covers. An entry
// that isn't owed (a poll, or a stand-in's own failure bound) may say `calls_allowed: true`, which allows the calls to
// the helper its sleep is in, and to helpers that call only such helpers, a helper file's export imported by a spec
// among them, judged in its own file. It is
// reviewed like code, and the check keeps it honest: an entry matches by file, rule, `where` (the enclosing test's
// title path, or the enclosing function's name) and the text of its line, and must match exactly `count` findings. So
// a new copy of an allowed line fails, an entry can't be re-pointed at the same text in another test or function, and
// an entry whose line changed or went away fails. An entry with no reason, no category or no `owed` fails. Every run
// prints how many entries are owed.
//
// With no file named it checks every file under apps/api/test and apps/gateway/test, and the web app's tests.
// Exit 1 if anything is found that isn't allowed, or an entry doesn't match; 2 if esbuild isn't installed.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const ALLOW = join(here, "test-timing-allow.json");
const ROOTS = ["apps/api/test", "apps/gateway/test", "apps/web"];
/** apps/web keeps its tests beside the code, so only its test files and its test folder are read there. */
const WEB = "apps/web";
const isTestFile = (path) => {
  const file = relative(root, path).split(sep).join("/");
  if (!file.startsWith(`${WEB}/`)) return true;
  return file.startsWith(`${WEB}/test/`) || /\.test\.tsx?$/.test(file);
};

/**
 * A package e2e/package.json pins, from e2e's node_modules, or else from the current folder's: apps/api's and
 * apps/gateway's `npm test` run this check, and those packages pin the same acorn and esbuild. Null if neither has it.
 */
async function load(name) {
  const mod = await import(name).catch(() => import(pathToFileURL(createRequire(join(process.cwd(), "package.json")).resolve(name)).href)).catch(() => null);
  return mod && (mod.default ?? mod);
}
const acorn = await load("acorn");
if (!acorn) throw new Error("test-timing-check needs acorn: run `npm ci` in e2e, apps/api or apps/gateway first.");
const { parse } = acorn;

let build;
/** The esbuild e2e/package.json pins; null if it isn't installed. */
async function esbuild() {
  if (build === undefined) build = await load("esbuild");
  return build;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = B64.indexOf(char);
    value += (digit & 31) << shift;
    if (digit & 32) shift += 5;
    else {
      values.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

/** Maps a generated line and column to the original line, from a version 3 source map. */
function lines(map) {
  const out = [];
  let original = 0;
  for (const line of map.mappings.split(";")) {
    const segments = [];
    let column = 0;
    if (line) {
      for (const segment of line.split(",")) {
        const values = vlq(segment);
        column += values[0];
        if (values.length >= 4) {
          original += values[2];
          segments.push([column, original]);
        }
      }
    }
    out.push(segments);
  }
  return (generatedLine, generatedColumn) => {
    for (let at = generatedLine - 1; at >= 0; at--) {
      const segments = out[at] ?? [];
      if (!segments.length) continue;
      let best = segments[0];
      if (at === generatedLine - 1) for (const segment of segments) if (segment[0] <= generatedColumn) best = segment;
      return best[1] + 1;
    }
    return 1;
  };
}

function children(node) {
  const out = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || key === "loc") continue;
    if (Array.isArray(value)) for (const item of value) item && typeof item.type === "string" && out.push(item);
    else if (value && typeof value.type === "string") out.push(value);
  }
  return out;
}
function* every(node) {
  yield node;
  for (const child of children(node)) yield* every(child);
}
function link(node, parent = null) {
  node.parent = parent;
  for (const child of children(node)) link(child, node);
}

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);
const TIMERS = new Set(["setTimeout", "setInterval"]);
const SLEEPY = /^(sleep|delay|pause|nap)(ms|millis|for|seconds)?$|^wait(ms|millis)?$/i;
const TESTS = new Set(["it", "test", "describe", "suite"]);
const SIDES = { toBeGreaterThan: "lower", toBeGreaterThanOrEqual: "lower", toBeLessThan: "upper", toBeLessThanOrEqual: "upper", toBe: "exact", toEqual: "exact", toStrictEqual: "exact", toBeCloseTo: "exact" };
const ROOM_PATH = /(^|\/)v1\/workspaces\/?(\?[^/]*)?$/;
const PROMISES = /^(node:)?timers\/promises$/;
/** The one file that may call an alarm handler, and give a room back to the runtime, by definition. */
const ALARM_HELPERS = "apps/api/test/alarm.ts";

/** A member's property name when it is fixed: `a.b` or `a["b"]`. */
const propertyName = (m) => (!m.computed ? m.property.name : m.property.type === "Literal" && typeof m.property.value === "string" ? m.property.value : null);
const calleeName = (call) => (call.callee.type === "Identifier" ? call.callee.name : call.callee.type === "MemberExpression" ? propertyName(call.callee) : null);
const isMember = (node, object, property) => node.type === "MemberExpression" && node.object.type === "Identifier" && node.object.name === object && propertyName(node) === property;
const isNewDate = (n) => n.type === "NewExpression" && n.callee.type === "Identifier" && n.callee.name === "Date" && n.arguments.length === 0;

/**
 * Reads one file. `helpers` maps an import's resolved path to what that helper file exports: `{ sleepers, rooms }`,
 * the names of its functions that sleep and that make rooms. Returns `{ found, rooms, sleepers }`, `found` as
 * `{ line, rule, text, where }`. Null without esbuild.
 */
export async function analyze(source, { api = false, file = "spec.ts", path = null, helpers = new Map() } = {}) {
  const tool = await esbuild();
  if (!tool) return null;
  const out = tool.transformSync(source, { loader: /\.tsx$/.test(file) ? "tsx" : "ts", sourcemap: "external", sourcefile: file, format: "esm", target: "esnext" });
  const at = lines(JSON.parse(out.map));
  const tree = parse(out.code, { ecmaVersion: "latest", sourceType: "module", locations: true });
  link(tree);
  const found = [];

  // Where a node is: the titles of the tests and describes around it, or else the function it's in.
  const where = (node) => {
    const titles = [];
    let named = null;
    for (let up = node.parent, from = node; up; from = up, up = up.parent) {
      if (up.type === "CallExpression" && up.arguments.includes(from) && up.arguments[0] !== from) {
        const base = up.callee.type === "MemberExpression" ? up.callee.object : up.callee;
        const name = base.type === "Identifier" ? base.name : base.type === "CallExpression" && base.callee.type === "MemberExpression" && base.callee.object.type === "Identifier" ? base.callee.object.name : null;
        const title = up.arguments[0];
        if (TESTS.has(name) && title && (title.type === "Literal" || (title.type === "TemplateLiteral" && title.expressions.length === 0))) titles.unshift(title.type === "Literal" ? String(title.value) : title.quasis[0].value.cooked);
      }
      if (!named && FUNCTIONS.has(up.type)) {
        if (up.id) named = up.id.name;
        else if (up.parent?.type === "VariableDeclarator" && up.parent.id.type === "Identifier") named = up.parent.id.name;
        else if (up.parent?.type === "Property" && !up.parent.computed) named = up.parent.key.name ?? up.parent.key.value;
      }
    }
    return titles.length ? titles.join(" > ") : named ? `function ${named}` : "(module)";
  };
  const report = (node, rule, text, more = {}) => found.push({ line: at(node.loc.start.line, node.loc.start.column), rule, text, where: where(node), fn: innermostName(node), ...more });

  // What a name is given where it's declared: the nearest enclosing block, function or module that declares it.
  // `undefined` for a name declared nowhere in the file (a global), null for one that is but can't be followed.
  const declaration = (id) => {
    for (let up = id.parent; up; up = up.parent) {
      const body = up.type === "Program" || up.type === "BlockStatement" || up.type === "StaticBlock" ? up.body : up.type === "ForStatement" && up.init?.type === "VariableDeclaration" ? [up.init] : null;
      if (body) {
        for (const statement of body) {
          const d = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
          if (d?.type === "VariableDeclaration") for (const v of d.declarations) if (v.id.type === "Identifier" && v.id.name === id.name) return { init: v.init ?? null, kind: d.kind, scope: up, id: v.id };
          if (d?.type === "FunctionDeclaration" && d.id?.name === id.name) return { init: null, kind: "function", scope: up, id: d.id };
          if (d?.type === "ImportDeclaration") for (const s of d.specifiers) if (s.local.name === id.name) return { init: null, kind: "import", scope: up, id: s.local, from: d.source.value, imported: s.type === "ImportSpecifier" ? (s.imported.name ?? s.imported.value) : s.type === "ImportNamespaceSpecifier" ? "*" : "default" };
        }
      }
      if (FUNCTIONS.has(up.type) && up.params.some((p) => [...every(p)].some((n) => n.type === "Identifier" && n.name === id.name))) return { init: null, kind: "param", scope: up };
    }
    return undefined;
  };
  const declared = (id) => {
    const d = declaration(id);
    return d && d.kind === "const" ? d.init : null;
  };
  const through = (node, test, seen = new Set()) => {
    if (!node) return false;
    if (test(node)) return true;
    if (node.type === "Identifier" && !seen.has(node.name)) {
      seen.add(node.name);
      return through(declared(node), test, seen);
    }
    return false;
  };

  // Rule 1's references.
  const isTimer = (node) =>
    through(node, (n) => (n.type === "Identifier" && TIMERS.has(n.name) && declaration(n) === undefined) || (n.type === "MemberExpression" && n.object.type === "Identifier" && GLOBAL_OBJECTS.has(n.object.name) && TIMERS.has(propertyName(n))));
  const promisedName = (id) => {
    const d = declaration(id);
    return d?.kind === "import" && PROMISES.test(d.from);
  };
  const helperOf = (from) => (path && from.startsWith(".") ? helpers.get(resolveImport(path, from)) : null);
  /**
   * A helper file's export, when it sleeps: `{ via, viaFile }`, the function and file its sleeps are in, for the
   * allow-list. A helper read by this check says what each export reaches (`exports`), through a default export or a
   * re-export; one given by hand names its sleepers.
   */
  const exportOf = (helper, name) => {
    if (!helper) return null;
    if (helper.exports) return helper.exports.get(name) ?? null;
    return helper.sleepers?.has(name) ? { via: name, viaFile: helper.file } : null;
  };
  /** The helper file's export an imported name is, when that export sleeps. A namespace (`* as m`) is none itself. */
  const sleepyExport = (id) => {
    const d = declaration(id);
    return d?.kind === "import" && d.imported !== "*" ? exportOf(helperOf(d.from), d.imported) : null;
  };
  /** `m.f`, where `m` is a helper file's namespace (`import * as m`) and its export `f` sleeps. */
  const namespaceExport = (callee) => {
    if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return null;
    const d = declaration(callee.object);
    const name = propertyName(callee);
    return d?.kind === "import" && d.imported === "*" && name ? exportOf(helperOf(d.from), name) : null;
  };
  const sleepyImport = (id) => {
    const d = declaration(id);
    if (d?.kind !== "import") return false;
    if (SLEEPY.test(d.imported)) return true;
    return Boolean(sleepyExport(id));
  };
  const isDateNow = (n) => isMember(n, "Date", "now") || isMember(n, "performance", "now");
  const isNow = (node) =>
    (node.type === "CallExpression" && (isDateNow(node.callee) || (node.callee.type === "Identifier" && through(node.callee, (m) => m !== node.callee && isDateNow(m))))) ||
    (node.type === "CallExpression" && node.callee.type === "MemberExpression" && ["getTime", "valueOf"].includes(propertyName(node.callee)) && isNewDate(node.callee.object)) ||
    (node.type === "UnaryExpression" && node.operator === "+" && isNewDate(node.argument)) ||
    (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "Number" && node.arguments.length === 1 && isNewDate(node.arguments[0]));

  const insidePromise = (node) => {
    for (let up = node.parent, fn = null; up; up = up.parent) {
      if (up.type === "ArrowFunctionExpression" || up.type === "FunctionExpression") fn = up;
      if (up.type === "NewExpression" && up.callee.type === "Identifier" && up.callee.name === "Promise" && fn && up.arguments[0] === fn) return true;
    }
    return false;
  };

  // Rule 2's pieces.
  const numeric = (node) => through(node, (n) => (n.type === "Literal" && typeof n.value === "number" && n.value !== 0) || (n.type === "UnaryExpression" && n.operator === "-" && numeric(n.argument)) || (n.type === "BinaryExpression" && "+-*/".includes(n.operator) && numeric(n.left) && numeric(n.right)));
  const plusMinus = (n, kind) => n.type === "BinaryExpression" && (n.operator === "+" || n.operator === "-") && ((kind(n.left) && numeric(n.right)) || (n.operator === "+" && numeric(n.left) && kind(n.right)));
  /** A reading of the clock taken here, plus or minus numbers. */
  const fresh = (n) => isNow(n) || plusMinus(n, fresh);
  /** A name that holds a reading and nothing else, taken earlier (`before`, `started`), plus or minus numbers. */
  const earlier = (n) => (n.type === "Identifier" && through(n, (m) => m !== n && isNow(m))) || plusMinus(n, earlier);
  const holdsReading = (node) => [...every(node)].some((n) => isNow(n) || (n.type === "Identifier" && through(n, (m) => m !== n && [...every(m)].some(isNow))));
  const difference = (n) => n.type === "BinaryExpression" && n.operator === "-" && holdsReading(n.left) && holdsReading(n.right) && !earlier(n) && !fresh(n);

  // Every expectation's arguments, with the side its matcher bounds (null for expect's own), found first so a name can
  // be told apart: one only ever asserted, or one also given to the code under test.
  const expectations = [];
  for (const node of every(tree)) {
    if (node.type !== "CallExpression" || node.callee.type !== "Identifier" || node.callee.name !== "expect") continue;
    for (const arg of node.arguments) expectations.push([arg, null]);
    for (let up = node; up.parent?.type === "MemberExpression" && up.parent.object === up && up.parent.parent?.type === "CallExpression" && up.parent.parent.callee === up.parent; up = up.parent.parent) {
      for (const arg of up.parent.parent.arguments) expectations.push([arg, SIDES[propertyName(up.parent)] ?? "other"]);
    }
  }
  const asserted = new Set();
  for (const [arg] of expectations) for (const n of every(arg)) asserted.add(n);
  /** A const that is only ever read inside expectations: what it holds is part of the assertion. */
  const onlyAsserted = (id) => {
    const d = declaration(id);
    if (!d || d.kind !== "const" || !d.init) return false;
    for (const n of every(d.scope)) {
      if (n.type !== "Identifier" || n.name !== id.name || n === d.id) continue;
      if (n.parent?.type === "MemberExpression" && n.parent.property === n && !n.parent.computed) continue;
      if (n.parent?.type === "Property" && n.parent.key === n && !n.parent.shorthand) continue;
      if (!asserted.has(n)) return false;
    }
    return true;
  };
  // Where an expected value meets the clock, is it a bound that real time can use up? A lower bound from a reading
  // taken now shrinks as the test runs late; an upper bound from one taken earlier does too.
  const usedUp = (bound, side) => {
    if (bound.type === "Identifier" && onlyAsserted(bound)) {
      const init = declared(bound);
      if (init && init.type === "BinaryExpression") return usedUp(init, side);
    }
    return ((side === "lower" || side === "exact") && plusMinus(bound, fresh)) || (side === "upper" && plusMinus(bound, earlier));
  };
  const compared = function* (node) {
    yield node;
    if (["BinaryExpression", "LogicalExpression", "UnaryExpression", "ConditionalExpression"].includes(node.type)) for (const child of children(node)) yield* compared(child);
  };
  // A difference of a value and a reading, compared with a number: `stamp - started <= 5 min + 2 s` bounds the stamp by
  // `started + 5 min + 2 s`, an upper bound from an earlier reading; `expires - Date.now() > 1 day` bounds it below by
  // a reading taken now. Written in the expectation or held by a const.
  const FLIP = { lower: "upper", upper: "lower", exact: "exact" };
  const usedUpReading = (reading, side) => ((side === "lower" || side === "exact") && isNow(reading)) || (side === "upper" && earlier(reading) && !isNow(reading));
  const reads = (n) => isNow(n) || earlier(n);
  // The difference a node is, directly or through a const: `x - started`, or `took` holding it.
  const differenceOf = (n) => {
    const d = n.type === "Identifier" ? (declared(n) ?? n) : n;
    return d.type === "BinaryExpression" && d.operator === "-" && reads(d.left) !== reads(d.right) ? d : null;
  };
  // value - reading OP k: the value has the comparison's side; reading - value OP k: the value has the other.
  const differenceUsedUp = (d, side) => (reads(d.right) ? usedUpReading(d.right, side) : usedUpReading(d.left, FLIP[side]));
  const DIFFERENCE = "a value minus a clock reading, compared with a number: a bound that real time can use up";
  for (const node of every(tree)) {
    if (node.type !== "CallExpression" || node.callee.type !== "Identifier" || node.callee.name !== "expect" || node.arguments.length < 1) continue;
    const actual = differenceOf(node.arguments[0]);
    if (actual) {
      for (let up = node; up.parent?.type === "MemberExpression" && up.parent.object === up && up.parent.parent?.type === "CallExpression" && up.parent.parent.callee === up.parent; up = up.parent.parent) {
        const side = SIDES[propertyName(up.parent)];
        const bound = up.parent.parent.arguments[0];
        if (!side || !bound || !numeric(bound)) continue;
        if (differenceUsedUp(actual, side)) report(node.arguments[0], "margin", DIFFERENCE);
      }
      continue;
    }
    // The same comparison written inside the expectation: `expect(x - started <= k).toBe(true)`.
    for (const inner of compared(node.arguments[0])) {
      if (inner.type !== "BinaryExpression" || ![">", ">=", "<", "<="].includes(inner.operator)) continue;
      // In `d < k` d's upper bound is k; in `k < d` its lower bound is.
      const [smaller, larger] = inner.operator[0] === "<" ? [inner.left, inner.right] : [inner.right, inner.left];
      const below = differenceOf(smaller);
      const above = differenceOf(larger);
      if ((below && numeric(larger) && differenceUsedUp(below, "upper")) || (above && numeric(smaller) && differenceUsedUp(above, "lower"))) report(inner, "margin", DIFFERENCE);
    }
  }

  for (const [arg, side] of expectations) {
    for (const inner of compared(arg)) {
      if (difference(inner)) report(inner, "margin", "the difference of two clock readings in an expectation");
      else if (inner.type === "Identifier" && difference(declared(inner) ?? { type: "None" })) report(inner, "margin", `${inner.name}, the difference of two clock readings, in an expectation`);
      else if (inner === arg && side && side !== "other" && usedUp(inner, side)) report(inner, "margin", `a clock bound that real time can use up, in a ${side === "exact" ? "match" : `${side} bound`}`);
      else if (inner.type === "BinaryExpression" && [">", ">=", "<", "<="].includes(inner.operator)) {
        // In `a > bound` the right side is a's lower bound; in `bound > a` the left is its upper bound.
        const [lowerOfOther, upperOfOther] = inner.operator[0] === ">" ? [inner.right, inner.left] : [inner.left, inner.right];
        if (usedUp(lowerOfOther, "lower") || usedUp(upperOfOther, "upper")) report(inner, "margin", "a comparison with a clock bound that real time can use up");
      }
    }
  }

  // Rule 1.
  const sleeping = new Set();
  for (const node of every(tree)) {
    let what = null;
    if (node.type === "ImportExpression" && node.source.type === "Literal" && PROMISES.test(String(node.source.value))) what = "a dynamic import of timers/promises";
    else if (node.type !== "CallExpression") continue;
    else if (isTimer(node.callee) && (insidePromise(node) || node.parent?.type === "AwaitExpression")) what = "a timer used as a wait";
    else if (node.callee.type === "Identifier" && promisedName(node.callee)) what = `${node.callee.name} from timers/promises`;
    else if (node.callee.type === "MemberExpression" && node.callee.object.type === "Identifier" && promisedName(node.callee.object)) what = `${node.callee.object.name}.${propertyName(node.callee)} from timers/promises`;
    else if (calleeName(node) === "promisify" && node.arguments[0] && isTimer(node.arguments[0])) what = "promisify of a timer";
    else if (isMember(node.callee, "scheduler", "wait")) what = "scheduler.wait";
    // An imported sleep sleeps however it's called; a local name like a sleep is taken as one only with an argument.
    else if (node.callee.type === "Identifier" && sleepyImport(node.callee)) what = `a call to ${node.callee.name}(), imported as a sleep`;
    else if (node.callee.type === "Identifier" && node.arguments.length && SLEEPY.test(node.callee.name)) what = `a call to ${node.callee.name}(), named like a sleep`;
    // `m.f()` through a helper file's namespace, `import * as m`.
    else if (namespaceExport(node.callee)) what = `a call to ${node.callee.object.name}.${propertyName(node.callee)}(), a helper file's export that sleeps`;
    else if (node.callee.type === "MemberExpression" && node.arguments.length && SLEEPY.test(propertyName(node.callee) ?? "")) what = `a call to ${propertyName(node.callee)}(), named like a sleep`;
    if (!what) continue;
    // A helper file's export is named with the function and file its sleeps are in, so the allow-list can judge it as it
    // judges a helper here. A name like a sleep is a sleep whatever its file says, and names nothing.
    const exported = what.endsWith("imported as a sleep") && !SLEEPY.test(declaration(node.callee)?.imported ?? "") ? sleepyExport(node.callee)
      : what.endsWith("export that sleeps") && !SLEEPY.test(propertyName(node.callee)) ? namespaceExport(node.callee)
      : null;
    report(node, "sleep", what, exported?.viaFile ? exported : {});
    // Both the nearest named function and the outermost one sleep: an exported helper whose sleep sits in a named
    // callback inside it is a sleeper where it's imported.
    for (const fn of [innermostName(node), enclosingName(node)]) if (fn) sleeping.add(fn);
  }
  // A function here that sleeps, or calls one that does, sleeps; every call to it is found where it is made, so a new
  // test calling an allowed helper is a new finding. An entry for the helper's own sleep can allow its calls (a poll).
  const localSleeper = (call) => call.type === "CallExpression" && call.callee.type === "Identifier" && sleeping.has(call.callee.name) && ["const", "function"].includes(declaration(call.callee)?.kind);
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of every(tree)) {
      if (!localSleeper(node)) continue;
      for (const fn of [innermostName(node), enclosingName(node)]) {
        if (fn && !sleeping.has(fn)) {
          sleeping.add(fn);
          grew = true;
        }
      }
    }
  }
  for (const node of every(tree)) if (localSleeper(node)) found.push({ line: at(node.loc.start.line, node.loc.start.column), rule: "sleep", text: `a call to ${node.callee.name}(), a helper here that sleeps`, where: where(node), fn: innermostName(node), via: node.callee.name });

  // What each of this file's exports reaches, when it sleeps: `{ via, viaFile }`, the function and file its sleeps are
  // in. Through a named export, a default one, `export { a as b }`, `export { a } from` and `export * from`. (esbuild
  // writes a default export as `export { x as default }`, an anonymous one held by a `var`, and `export { a } from` as
  // an import and an export.)
  const exportsOut = new Map();
  const reaches = (id, seen = new Set()) => {
    const d = declaration(id);
    if (!d || seen.has(id.name)) return null;
    seen.add(id.name);
    if (d.kind === "import") return d.imported === "*" ? null : exportOf(helperOf(d.from), d.imported);
    if (d.init?.type === "Identifier") return reaches(d.init, seen);
    if (d.kind === "function" || (d.init && FUNCTIONS.has(d.init.type))) return sleeping.has(id.name) ? { via: id.name, viaFile: file } : null;
    return null;
  };
  const exportName = (n) => n.name ?? n.value;
  for (const s of tree.body) {
    if (s.type === "ExportNamedDeclaration") {
      const ids = s.declaration?.type === "FunctionDeclaration" ? [s.declaration.id] : s.declaration?.type === "VariableDeclaration" ? s.declaration.declarations.map((v) => v.id).filter((v) => v.type === "Identifier") : [];
      for (const id of ids) {
        const to = reaches(id);
        if (to) exportsOut.set(id.name, to);
      }
      for (const spec of s.specifiers) {
        const to = s.source ? exportOf(helperOf(s.source.value), exportName(spec.local)) : reaches(spec.local);
        if (to) exportsOut.set(exportName(spec.exported), to);
      }
    } else if (s.type === "ExportDefaultDeclaration") {
      const to = s.declaration.type === "Identifier" ? reaches(s.declaration) : s.declaration.id ? reaches(s.declaration.id) : null;
      if (to) exportsOut.set("default", to);
    }
  }
  // `export * from` gives every export but the default, and never one this file names itself.
  for (const s of tree.body) {
    if (s.type !== "ExportAllDeclaration" || s.exported) continue;
    for (const [name, to] of helperOf(s.source.value)?.exports ?? []) if (name !== "default" && !exportsOut.has(name)) exportsOut.set(name, to);
  }

  // Rule 3's room-making calls, and the functions here that make one.
  const staticString = (n) => {
    if (!n) return undefined;
    if (n.type === "Literal" && typeof n.value === "string") return n.value;
    if (n.type === "TemplateLiteral") return n.quasis.at(-1).value.cooked === "" && n.expressions.length ? staticString(n.expressions.at(-1)) : n.quasis.at(-1).value.cooked;
    // A concatenation's fixed tail is what names the path: `BASE + "/v1/workspaces"`.
    if (n.type === "BinaryExpression" && n.operator === "+") return staticString(n.right);
    if (n.type === "Identifier") return staticString(declared(n));
    return undefined;
  };
  const strings = (args) => args.flatMap((a) => (a.type === "ObjectExpression" ? a.properties.filter((p) => p.type === "Property").map((p) => staticString(p.value)) : [staticString(a)])).filter((s) => s !== undefined);
  const directRoom = (n) => {
    if (n.type !== "CallExpression") return false;
    const found = strings(n.arguments);
    return found.includes("POST") && found.some((s) => ROOM_PATH.test(s));
  };
  const makers = new Set();
  for (const node of every(tree)) if (directRoom(node)) makers.add(enclosingName(node));
  const importedMaker = (id) => {
    const d = declaration(id);
    if (d?.kind !== "import" || !path || !d.from.startsWith(".")) return false;
    return Boolean(helpers.get(resolveImport(path, d.from))?.rooms.has(d.imported));
  };
  const roomCall = (n) => directRoom(n) || (n.type === "CallExpression" && n.callee.type === "Identifier" && ((makers.has(n.callee.name) && declaration(n.callee) !== undefined) || importedMaker(n.callee)));
  // A helper that calls a helper that makes a room makes one too.
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of every(tree)) {
      if (!roomCall(node)) continue;
      const fn = enclosingName(node);
      if (fn && !makers.has(fn)) {
        makers.add(fn);
        grew = true;
      }
    }
  }
  if (api) {
    const makes = [...every(tree)].filter(roomCall);
    const quieted = [...every(tree)].some((n) => {
      if (n.type !== "CallExpression" || calleeName(n) !== "alarmQuiet") return false;
      for (let up = n; up.parent; up = up.parent) {
        if (up.parent.type === "TryStatement" && up.parent.finalizer === up) return true;
        if (up.parent.type === "CallExpression" && up.parent.arguments.includes(up) && ["afterEach", "afterAll"].includes(calleeName(up.parent))) return true;
      }
      return false;
    });
    if (makes.length && !quieted) report(makes[0], "unquieted", `makes a room${makes.length > 1 ? ` (and ${makes.length - 1} more calls do)` : ""} and quiets none with alarmQuiet in afterEach, afterAll or finally`);
    // Rule 4: a room's alarms are the test's by default. A spec that makes rooms and never calls `manualAlarms` leaves
    // every room's alarm to the runtime, which runs it beside whatever the test writes.
    const manual = [...every(tree)].some((n) => n.type === "CallExpression" && calleeName(n) === "manualAlarms");
    if (makes.length && !manual) report(makes[0], "runtime-alarms", `makes a room${makes.length > 1 ? ` (and ${makes.length - 1} more calls do)` : ""} and puts none under the test with manualAlarms`);
  }
  // Rule 5: an object's alarm handler called directly, not through `alarm.ts`. In a room whose alarms are the test's it
  // does nothing, and anywhere it can overlap a run the runtime started.
  // Rule 6: a room given back to the runtime's own alarms (`runtimeAlarms`): each call is listed with why.
  // Rule 7: a stored alarm read with a bare `getAlarm()` rather than `nextAlarm`.
  // A file whose rooms are the test's: it calls `manualAlarms`, or imports a helper file of the folder that does.
  const callsManual = [...every(tree)].some((n) => n.type === "CallExpression" && calleeName(n) === "manualAlarms");
  const manualRooms = callsManual || [...helpers.values()].some((h) => h?.manual);
  if (file !== ALARM_HELPERS && !file.startsWith("apps/gateway/")) {
    const isAlarm = (m) => m?.type === "MemberExpression" && propertyName(m) === "alarm";
    for (const node of every(tree)) {
      if (node.type === "CallExpression") {
        const callee = node.callee;
        // `x.alarm()`, `x["alarm"]()`, `x.alarm.call(x)`, `.apply` or `.bind`, and the pool's own runner.
        const direct = (isAlarm(callee) && node.arguments.length === 0)
          || (callee.type === "MemberExpression" && ["call", "apply", "bind"].includes(propertyName(callee)) && isAlarm(callee.object))
          || calleeName(node) === "runDurableObjectAlarm";
        if (direct) report(node, "direct-alarm", "runs an alarm handler directly: use alarmPass, alarmQuiet or runAlarm from alarm.ts");
        if (callee.type === "Identifier" && callee.name === "runtimeAlarms") report(node, "runtime-opt-out", "gives a room back to the runtime's own alarms: list it with its reason");
        // Rule 7: a stored alarm read bare, in a file whose rooms are the test's. There one due at once is taken by the
        // runtime's firing, which records it and deletes it, so the bare read races that firing and can read null.
        if (manualRooms && calleeName(node) === "getAlarm") report(node, "bare-alarm-read", "reads the stored alarm bare, which reads null once the runtime's firing took one due at once: use nextAlarm from alarm.ts");
      }
      // The handler taken under another name: `const run = instance.alarm`, or `const { alarm } = instance` (from a name, not
      // from a call's result, whose `alarm` is a time).
      if (node.type === "VariableDeclarator" && isAlarm(node.init)) report(node, "direct-alarm", "takes an alarm handler under another name: use alarmPass, alarmQuiet or runAlarm from alarm.ts");
      if (node.type === "ObjectPattern" && node.parent?.type === "VariableDeclarator" && ["Identifier", "MemberExpression"].includes(node.parent.init?.type) && node.properties.some((p) => p.type === "Property" && !p.computed && (p.key.name ?? p.key.value) === "alarm")) report(node, "direct-alarm", "takes an alarm handler under another name: use alarmPass, alarmQuiet or runAlarm from alarm.ts");
    }
  }

  // Rule 8: a room's schema moved by arithmetic on its own version counts back from the newest step, so every step
  // appended to MIGRATIONS changes what it means. A rewind names its step with `rewindTo` (apps/api/test/schema-steps.ts).
  if (file.startsWith("apps/api/")) {
    // `version - 31`, `(version - 1)` and `1 + version` alike: the right side reads `version` itself, behind any parentheses.
    const relative = /schema_version\s+SET\s+version\s*=\s*\(*\s*(?:version\s*[-+]|(?:\d+|\?)\s*\+\s*\(*\s*version\b)/i;
    for (const node of every(tree)) {
      const text = node.type === "Literal" && typeof node.value === "string" ? node.value : node.type === "TemplateElement" ? node.value.cooked ?? "" : null;
      if (text !== null && relative.test(text)) report(node, "relative-rewind", "moves schema_version by arithmetic on itself, which a new MIGRATIONS step shifts: use rewindTo(sql, step) from schema-steps.ts");
    }
  }

  // Rule 9: a token's `iat` and `exp` from two readings of the clock, which can fall either side of a second.
  const readsClock = (node) => Boolean(node) && [...every(node)].some(isNow);
  const SPLIT = "a token's iat and exp each read the clock, and two readings can fall either side of a second: read it once for both";
  for (const node of every(tree)) {
    if (node.type === "CallExpression" && calleeName(node) === "setExpirationTime" && node.callee.type === "MemberExpression" && readsClock(node.arguments[0])) {
      // Down the chain this call is made on, for `.setIssuedAt(...)` with its own reading.
      for (let link = node.callee.object; link?.type === "CallExpression"; link = link.callee.type === "MemberExpression" ? link.callee.object : null) {
        if (calleeName(link) === "setIssuedAt" && readsClock(link.arguments[0])) {
          report(node.callee.property, "split-clock", SPLIT);
          break;
        }
      }
    }
    if (node.type === "ObjectExpression") {
      const value = (name) => node.properties.find((p) => p.type === "Property" && !p.computed && (p.key.name ?? p.key.value) === name)?.value;
      if (readsClock(value("iat")) && readsClock(value("exp"))) report(value("exp"), "split-clock", SPLIT);
    }
  }

  makers.delete(null);
  const seen = new Set();
  return {
    found: found.filter((f) => !seen.has(`${f.line}|${f.rule}|${f.text}|${f.where}`) && seen.add(`${f.line}|${f.rule}|${f.text}|${f.where}`)).sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule)),
    rooms: makers,
    sleepers: sleeping,
    exports: exportsOut,
    manual: callsManual,
  };
}

/** The name of the nearest named function a node is in; null at the top. */
function innermostName(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (up.type === "FunctionDeclaration" && up.id) return up.id.name;
    if (FUNCTIONS.has(up.type) && up.parent?.type === "VariableDeclarator" && up.parent.id.type === "Identifier") return up.parent.id.name;
  }
  return null;
}

/** The name of the outermost-named function a node is in, as another file would import it; null at the top. */
function enclosingName(node) {
  let name = null;
  for (let up = node.parent; up; up = up.parent) {
    if (up.type === "FunctionDeclaration" && up.id) name = up.id.name;
    else if (FUNCTIONS.has(up.type) && up.parent?.type === "VariableDeclarator" && up.parent.id.type === "Identifier") name = up.parent.id.name;
  }
  return name;
}

function resolveImport(from, specifier) {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, join(base, "index.ts")]) if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return base;
}

/** The findings in one file's text, as `{ line, rule, text, where }`. For the self-test and a single file. */
export async function findings(source, options = {}) {
  const result = await analyze(source, options);
  return result && result.found;
}

function specs(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") continue;
    if (statSync(path).isDirectory()) out.push(...specs(path));
    else if (/\.(m?ts|tsx|m?js)$/.test(name) && isTestFile(path)) out.push(path);
  }
  return out;
}

const lineText = (source, line) => (source.split("\n")[line - 1] ?? "").trim().replace(/\s+/g, " ").slice(0, 200);
const relativeImports = (source) => [...source.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+["'](\.[^"']+)["']/gm), ...source.matchAll(/^\s*import\s+["'](\.[^"']+)["']/gm)].map((m) => m[1]);

/**
 * Every finding in these specs and in the helper files they import from the specs' folders, as `{ file, line, rule,
 * text, where, code }`, `file` relative to the repository. Null without esbuild.
 */
export async function check(files) {
  const folders = ROOTS.map((dir) => join(root, dir));
  const inFolders = (path) => folders.some((dir) => path.startsWith(dir + sep)) && isTestFile(path);
  const results = new Map();
  const visit = async (path, stack = new Set()) => {
    if (results.has(path) || stack.has(path)) return results.get(path);
    stack.add(path);
    const source = readFileSync(path, "utf8");
    const helpers = new Map();
    for (const specifier of relativeImports(source)) {
      const target = resolveImport(path, specifier);
      if (inFolders(target) && existsSync(target) && !/\.(spec|test)\.tsx?$/.test(target)) helpers.set(target, await visit(target, stack));
    }
    const file = relative(root, path).split(sep).join("/");
    let result;
    try {
      result = await analyze(source, { api: file.startsWith("apps/api/") && file.endsWith(".spec.ts"), file, path, helpers: new Map([...helpers].filter(([, v]) => v)) });
    } catch (error) {
      result = { found: [{ line: error?.loc?.line ?? 0, rule: "parse", text: `doesn't parse: ${String(error?.message ?? error).slice(0, 120)}`, where: "(module)" }], rooms: new Set(), sleepers: new Set(), exports: new Map(), manual: false };
    }
    if (result === null) return null;
    results.set(path, { ...result, file, source });
    return results.get(path);
  };
  for (const path of files) if ((await visit(path)) === null) return null;
  const all = [];
  for (const { found, file, source } of results.values()) for (const f of found) all.push({ file, ...f, code: lineText(source, f.line) });
  return all.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * Splits findings into those an entry allows and those it doesn't. `stale` names each entry that doesn't match exactly
 * its `count` (1 if absent) of findings; `unreasoned`, each without a reason, a known category, `owed` or `where`.
 */
export function judge(all, allow, categories = null) {
  const matches = (entry, f) => entry.file === f.file && entry.rule === f.rule && entry.where === f.where && entry.code === f.code;
  // A call to a helper here that sleeps is allowed by its own entry, or by the helper's entry when that says its calls
  // are allowed, which only an entry that isn't owed (a poll) may say.
  // Every sleep inside the helper must be allowed that way: by such an entry, or as a call to a helper that is.
  const callsAllowed = (g) => allow.some((entry) => entry.calls_allowed === true && entry.owed === false && matches(entry, g));
  // A helper is named by its file and name: one in this file (`via`), or a helper file's export (`via` and `viaFile`).
  const helperOk = (file, name, seen) => {
    const inside = all.filter((g) => g.file === file && g.rule === "sleep" && g.fn === name);
    return inside.length > 0 && inside.every((g) => {
      if (callsAllowed(g)) return true;
      if (!g.via) return false;
      const key = `${g.viaFile ?? file}#${g.via}`;
      return !seen.has(key) && helperOk(g.viaFile ?? file, g.via, new Set([...seen, key]));
    });
  };
  const viaHelper = (f) => Boolean(f.via) && helperOk(f.viaFile ?? f.file, f.via, new Set([`${f.viaFile ?? f.file}#${f.via}`]));
  const allowed = all.filter((f) => allow.some((entry) => matches(entry, f)) || viaHelper(f));
  const failing = all.filter((f) => !allowed.includes(f));
  const stale = allow.filter((entry) => all.filter((f) => matches(entry, f)).length !== (entry.count ?? 1));
  const unreasoned = allow.filter((entry) => typeof entry.reason !== "string" || entry.reason.trim().length < 20 || typeof entry.owed !== "boolean" || typeof entry.where !== "string" || (entry.calls_allowed !== undefined && (entry.calls_allowed !== true || entry.owed !== false)) || typeof entry.category !== "string" || (categories && !(entry.category in categories)));
  return { allowed, failing, stale, unreasoned };
}

async function selfTest() {
  // Every case reads only its own text, and the checker keeps nothing between cases, so a case can fail differently from
  // run to run only through esbuild. Its absence is said once, as the check itself says it, not as a failure per case.
  const tool = await esbuild();
  if (!tool) {
    console.error("test-timing-check self-test needs esbuild: run `npm ci` in e2e, apps/api or apps/gateway first. No case was run.");
    return 2;
  }
  /** The titles of the cases that failed, named again at the end so a cut-off log still places them. */
  const failures = [];
  const expect = async (title, text, wanted, options = { api: true }) => {
    let got;
    try {
      got = (await findings(text, options)).map((f) => `${f.line}: ${f.rule}`);
    } catch (error) {
      // A throw (esbuild's service, a parse) fails this case alone, with what was thrown, and the rest still run.
      failures.push(title);
      console.log(`FAIL ${title}\n     threw ${error?.stack ?? error}`);
      return;
    }
    const passed = JSON.stringify(got) === JSON.stringify(wanted);
    if (!passed) failures.push(title);
    console.log(`${passed ? "ok  " : "FAIL"} ${title}${passed ? "" : `\n     wanted ${JSON.stringify(wanted)}\n     got    ${JSON.stringify(got)}`}`);
  };
  const quiet = 'import { afterEach } from "vitest";\nimport { alarmQuiet } from "./alarm.ts";\nconst made: string[] = [];\nafterEach(async () => { for (const id of made.splice(0)) await alarmQuiet(stub(id)); });\n';
  // Rule 1, each form found, then the fixed form: wait for the thing itself.
  await expect("sleep: a timer wrapped in a Promise and awaited", 'it("x", async () => {\n  await go();\n  await new Promise((r) => setTimeout(r, 50));\n  expect(await seen()).toBe(true);\n});\n', ["3: sleep"]);
  await expect("sleep: a helper whose body is a timer Promise is found where the timer is", "const waitForRun = (): Promise<void> => new Promise((done) => setTimeout(done, 700));\nawait waitForRun();\n", ["1: sleep", "2: sleep"]);
  await expect("sleep: a poll with a timer between tries", "for (let i = 0; i < 100 && !(await ready()); i++) await new Promise<void>((next) => setTimeout(next, 2));\n", ["1: sleep"]);
  await expect("sleep: timers/promises, scheduler.wait and a helper named like a sleep", 'import { setTimeout as later } from "node:timers/promises";\nawait later(10);\nawait scheduler.wait(10);\nawait sleep(10);\nawait delay(5);\n', ["2: sleep", "3: sleep", "4: sleep", "5: sleep"]);
  await expect("sleep: globalThis.setTimeout and globalThis[\"setTimeout\"]", 'await new Promise((r) => globalThis.setTimeout(r, 50));\nawait new Promise((r) => globalThis["setTimeout"](r, 50));\nawait new Promise((r) => window.setInterval(r, 50));\n', ["1: sleep", "2: sleep", "3: sleep"]);
  await expect("sleep: a timer under another name, through simple bindings", "const later = setTimeout;\nconst again = later;\nconst fromGlobal = globalThis.setTimeout;\nawait new Promise((r) => again(r, 50));\nawait new Promise((r) => fromGlobal(r, 50));\n", ["4: sleep", "5: sleep"]);
  await expect("sleep: a local function named setTimeout is not the timer", "const setTimeout = (f: () => void) => f();\nawait new Promise<void>((r) => setTimeout(r));\n", []);
  await expect("sleep: sleep imported under another name", 'import { sleep as nap2 } from "./helpers";\nimport { delay as soon } from "some-package";\nawait nap2(10);\nawait soon(10);\n', ["3: sleep", "4: sleep"]);
  await expect("sleep: timers/promises as a namespace, or imported dynamically", 'import * as timers from "node:timers/promises";\nawait timers.setTimeout(10);\nconst { setTimeout: later } = await import("timers/promises");\n', ["2: sleep", "3: sleep"]);
  await expect("sleep: promisify of a timer", 'import { promisify } from "node:util";\nconst later = promisify(setTimeout);\nconst also = util.promisify(globalThis.setTimeout);\n', ["2: sleep", "3: sleep"]);
  {
    // An exported helper whose sleep sits in a named function passed as a callback is a sleeper at its importers, called
    // with arguments or with none; a local name like a sleep is taken as one only with an argument.
    const helper = await analyze("export async function waitForRun(id: string) {\n  async function tick() {\n    await new Promise((r) => setTimeout(r, 50));\n  }\n  await vi.waitFor(tick);\n}\nexport const settle = () => new Promise((r) => setTimeout(r, 10));\n", { file: "run.ts" });
    const sleepers = [...helper.sleepers].sort();
    const helpers = new Map([["/t/run.ts", { sleepers: helper.sleepers, rooms: new Set() }]]);
    await expect(`sleep: an exported helper whose sleep is in a named callback sleeps where it's imported (sleepers ${JSON.stringify(sleepers)})`, 'import { waitForRun, settle as calm } from "./run.ts";\nimport { sleep as nap } from "./other.ts";\nit("a", async () => { await waitForRun("x"); });\nit("b", async () => { await waitForRun(); await calm(); });\nit("c", async () => { await nap(); });\nit("d", async () => { await sleep(); });\n', ["3: sleep", "4: sleep", "4: sleep", "5: sleep"], { api: true, path: "/t/x.spec.ts", helpers });
    // A call to a helper file's export that sleeps names the export and its file, so its entries can be read there.
    const named = await analyze('import { settle } from "./run.ts";\nawait settle();\n', { path: "/t/y.spec.ts", helpers: new Map([["/t/run.ts", { sleepers: helper.sleepers, rooms: new Set(), file: "t/run.ts" }]]) });
    const viaOk = named.found.length === 1 && named.found[0].via === "settle" && named.found[0].viaFile === "t/run.ts";
    if (!viaOk) failures.push("sleep: a call to an imported helper's export names the export and its file");
    console.log(`${viaOk ? "ok  " : "FAIL"} sleep: a call to an imported helper's export names the export and its file${viaOk ? "" : `: got ${JSON.stringify(named.found)}`}`);
    const has = sleepers.includes("waitForRun") && sleepers.includes("tick") && sleepers.includes("settle");
    if (!has) failures.push("sleep: both the named callback and the exported helper around it are sleepers");
    console.log(`${has ? "ok  " : "FAIL"} sleep: both the named callback and the exported helper around it are sleepers${has ? "" : `: got ${JSON.stringify(sleepers)}`}`);
  }
  await expect("sleep: every call to a helper here that sleeps is found where it is made (once per line), through helpers that call it", 'const waitForRun = () => new Promise((done) => setTimeout(done, 700));\nconst twice = async () => { await waitForRun(); await waitForRun(); };\nit("a", async () => { await waitForRun(); });\nit("b", async () => { await twice(); });\n', ["1: sleep", "2: sleep", "3: sleep", "4: sleep"]);
  await expect("sleep: a timer inside vi.waitFor's callback is still a sleep: the poll needs none", "await vi.waitFor(async () => {\n  await new Promise((r) => setTimeout(r, 50));\n  expect(await seen()).toBe(true);\n});\n", ["2: sleep"]);
  await expect("sleep: the fixed form waits for the thing itself, and a timer that isn't a wait is fine", 'it("x", async () => {\n  const held = hold();\n  await go();\n  await held.arrived;\n  const timer = setTimeout(() => controller.abort(), 1000);\n  clearTimeout(timer);\n  await vi.waitFor(() => expect(seen()).toBe(true));\n});\n', []);
  await expect("sleep: a comment or a string that names a timer isn't one", '// await new Promise((r) => setTimeout(r, 50));\nconst text = "await sleep(100)";\nexpect(text).toContain("sleep");\n', []);
  // Rule 2.
  await expect("margin: the difference of two readings in an expectation", "const started = Date.now();\nawait go();\nexpect(Date.now() - started).toBeLessThan(1000);\n", ["3: margin"]);
  await expect("margin: a difference stored in a name, then asserted", "const start = Date.now();\nawait go();\nconst took = Date.now() - start;\nexpect(took).toBeLessThan(1000);\n", ["4: margin"]);
  await expect("margin: a value minus an earlier reading under an upper bound, as in email-sign-in", "const started = Date.now();\nawait ask();\nexpect(new Date(row.expiresAt).getTime() - started).toBeLessThanOrEqual(5 * 60 * 1000 + 2000);\n", ["3: margin"]);
  await expect("margin: a value minus a reading taken now over a lower bound, as in gateway, and held by a const", "expect(new Date(after).getTime() - Date.now()).toBeGreaterThan(24 * 60 * 60 * 1000);\nconst left = expiry - Date.now();\nexpect(left).toBeGreaterThan(1000);\n", ["1: margin", "3: margin"]);
  await expect("margin: a value minus a reading compared inside the expectation, either way round, and through a const", "const started = Date.now();\nawait go();\nexpect(stamp - started <= 5_000).toBe(true);\nexpect(5_000 >= stamp - started).toBe(true);\nexpect(expiry - Date.now() > 1000).toBe(true);\nconst took = stamp - started;\nexpect(took < 5_000).toBeTruthy();\n", ["3: margin", "4: margin", "5: margin", "7: margin"]);
  await expect("margin: the safe directions of a difference inside the expectation pass", "const started = Date.now();\nawait go();\nexpect(stamp - started >= 5_000).toBe(true);\nexpect(stamp - Date.now() <= 5_000).toBe(true);\nexpect(count - other < 5).toBe(true);\n", []);
  await expect("margin: the safe directions of a difference pass: a value minus an earlier reading over a lower bound", "const started = Date.now();\nawait go();\nexpect(stamp - started).toBeGreaterThanOrEqual(60_000);\nexpect(stamp - Date.now()).toBeLessThanOrEqual(60_000);\n", []);
  await expect("margin: a reading plus a number in a matcher", "expect(row.next_at).toBeGreaterThan(Date.now() + 60_000);\n", ["1: margin"]);
  await expect("margin: now plus a margin stored in a name that is only asserted", "it(\"x\", async () => {\n  await go();\n  const soon = Date.now() + 500;\n  expect(row.at).toBeGreaterThan(soon);\n});\n", ["4: margin"]);
  await expect("margin: a value the test gives to the code under test is no margin", "it(\"x\", async () => {\n  const far = Date.now() + 3_600_000;\n  await setDue(far);\n  expect(await due()).toBe(far);\n  expect(await next()).toBeGreaterThan(far);\n});\n", []);
  await expect("margin: new Date().getTime(), +new Date() and Number(new Date()) are readings", "expect(a).toBeGreaterThan(new Date().getTime() + 500);\nexpect(b).toBeGreaterThan(+new Date() + 500);\nexpect(c).toBeGreaterThan(Number(new Date()) + 500);\nconst started = new Date().valueOf();\nexpect(+new Date() - started).toBeLessThan(5);\n", ["1: margin", "2: margin", "3: margin", "5: margin"]);
  await expect("margin: a call through a name bound to Date.now is a reading", "const now = Date.now;\nexpect(a).toBeGreaterThan(now() + 500);\n", ["2: margin"]);
  await expect("margin: an upper bound from an earlier reading plus a named number", "const HOUR = 60 * 60 * 1000;\nconst before = performance.now();\nawait go();\nexpect(row.at).toBeLessThan(before + HOUR);\n", ["4: margin"]);
  await expect("margin: a comparison inside expect against a lower bound read now", "expect(next === null || next > Date.now() + 30 * 60_000).toBe(true);\n", ["1: margin"]);
  await expect("margin: the safe directions only loosen with time: an upper bound read now, a lower bound read earlier", "const before = Date.now();\nawait go();\nexpect(row.at).toBeGreaterThanOrEqual(before + 60_000);\nexpect(row.at).toBeLessThanOrEqual(Date.now() + 60_000);\n", []);
  await expect("margin: a name that is a count in one test isn't a reading because another test's is", 'it("a", () => {\n  const before = Date.now();\n  expect(at()).toBeGreaterThanOrEqual(before);\n});\nit("b", async () => {\n  const before = (await reads()).length;\n  expect((await reads()).length).toBe(before + 1);\n});\n', []);
  await expect("margin: a time built as an input inside expect(...) is no expectation of time", 'expect((await depart({ left_at: Date.now() - 600_000 })).status).toBe(200);\nexpect(await send(a, { org_a: Date.now() + 60_000 })).toBe("not_in_organization");\n', []);
  await expect("margin: a reading plus a number outside any expectation is fine", 'await sql("UPDATE t SET at = ?", Date.now() - 1);\nconst far = Date.now() + 60_000;\nawait setDue(far);\n', []);
  // Rule 3.
  await expect("unquieted: an API spec that makes rooms and never quiets one", 'it("a", async () => {\n  const id = (await api(OWNER, "POST", "/v1/workspaces", { name: "A" })).body.id;\n  await alarmQuiet(stub(id));\n  await manualAlarms(stub(id));\n});\n', ["2: unquieted"]);
  await expect("unquieted: through a local helper, a constant path, a template's tail, or fetch", 'const ROOMS = "/v1/workspaces";\nconst newRoom = async () => (await api(OWNER, "POST", ROOMS, {})).body.id;\nit("a", async () => { await newRoom(); });\n', ["2: runtime-alarms", "2: unquieted"]);
  await expect("unquieted: a path by concatenation with a constant", 'const BASE = "https://api.test";\nit("a", async () => {\n  await fetch(BASE + "/v1/workspaces", { method: "POST" });\n});\n', ["3: runtime-alarms", "3: unquieted"]);
  await expect("unquieted: fetch with method POST", 'it("a", async () => {\n  await fetch(`${BASE}/v1/workspaces`, { method: "POST", body: "{}" });\n});\n', ["2: runtime-alarms", "2: unquieted"]);
  await expect("unquieted: a helper imported from a helper file that makes rooms", 'import { room } from "./rooms.ts";\nit("a", async () => { await room(); });\n', ["2: runtime-alarms", "2: unquieted"], { api: true, path: "/t/x.spec.ts", helpers: new Map([["/t/rooms.ts", { rooms: new Set(["room"]), sleepers: new Set() }]]) });
  await expect("unquieted: quieted in afterEach", `${quiet}it("a", async () => {\n  const id = (await api(OWNER, "POST", "/v1/workspaces", { name: "A" })).body.id;\n  made.push(id);\n  await manualAlarms(stub(id));\n});\n`, []);
  await expect("unquieted: quieted in finally", 'it("a", async () => {\n  const id = (await api(OWNER, "POST", `/v1/workspaces`, {})).body.id;\n  await manualAlarms(stub(id));\n  try {\n    await go(id);\n  } finally {\n    await alarmQuiet(stub(id));\n  }\n});\n', []);
  await expect("unquieted: another path under /v1/workspaces doesn't make a room", 'await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, {});\nawait api(OWNER, "GET", "/v1/workspaces");\nawait fetch("https://x/v1/workspaces");\n', []);
  await expect("unquieted: a gateway spec is outside the room rule", 'await api(OWNER, "POST", "/v1/workspaces", {});\n', [], { api: false });
  // Rule 4: a room's alarms are the test's by default.
  await expect("runtime-alarms: a spec that makes rooms, quiets them, and puts none under the test", `${quiet}const room = async () => {\n  const id = (await api(OWNER, "POST", "/v1/workspaces", {})).body.id;\n  made.push(id);\n  await alarmQuiet(stub(id));\n  return id;\n};\n`, ["6: runtime-alarms"]);
  await expect("runtime-alarms: a room helper that ends with manualAlarms", `${quiet}const room = async () => {\n  const id = (await api(OWNER, "POST", "/v1/workspaces", {})).body.id;\n  made.push(id);\n  await manualAlarms(stub(id));\n  return id;\n};\n`, []);
  // Rule 5: an alarm handler called directly.
  await expect("direct-alarm: instance.alarm() and runDurableObjectAlarm, in a spec or a helper", 'await runInDurableObject(room, (instance: any) => instance.alarm());\nawait runInDurableObject(room, async (i: any) => { await i.alarm(); });\nawait runDurableObjectAlarm(room);\n', ["1: direct-alarm", "2: direct-alarm", "3: direct-alarm"], { api: false });
  await expect("direct-alarm: the helpers, and a call named alarm with an argument, aren't", 'await alarmPass(room);\nawait runInDurableObject(room, (instance: any, state: any) => runAlarm(instance, state));\nschedule.alarm(5);\nawait alarm();\n', [], { api: false });
  await expect("direct-alarm: alarm.ts itself may call the handler, and give a room back", "export const pass = (instance: any) => instance.alarm();\nexport const back = (room: any) => runtimeAlarms(room);\n", [], { api: false, file: "apps/api/test/alarm.ts" });
  await expect("direct-alarm: another file named alarm.ts may not", "export const pass = (instance: any) => instance.alarm();\n", ["1: direct-alarm"], { api: false, file: "apps/api/test/other/alarm.ts" });
  await expect("direct-alarm: a computed name, call, apply, bind, and the handler under another name", 'await i["alarm"]();\nawait i.alarm.call(i);\nawait i.alarm.apply(i, []);\nconst bound = i.alarm.bind(i);\nconst run = i.alarm;\nconst { alarm } = i;\nconst { alarm: due } = await pending();\n', ["1: direct-alarm", "2: direct-alarm", "3: direct-alarm", "4: direct-alarm", "5: direct-alarm", "6: direct-alarm"], { api: false });
  await expect("direct-alarm: a gateway test is outside the rule", "await i.alarm();\n", [], { api: false, file: "apps/gateway/test/x.spec.ts" });
  await expect("relative-rewind: a room's schema moved by arithmetic on its own version, in a string or a template", 'sql.exec("UPDATE schema_version SET version = version - 31");\nstate.storage.sql.exec(`update schema_version set version=version + ${n}`);\n', ["1: relative-rewind", "2: relative-rewind"], { api: false, file: "apps/api/test/x.spec.ts" });
  await expect("relative-rewind: rewindTo, an absolute version, another table's counter and a comment aren't", '// UPDATE schema_version SET version = version - 1\nrewindTo(sql, 47);\nsql.exec("UPDATE schema_version SET version = ?", 46);\nsql.exec("UPDATE schema_version SET version = 0");\nsql.exec("UPDATE serve_state SET version = version + 1");\n', [], { api: false, file: "apps/api/test/x.spec.ts" });
  await expect("relative-rewind: arithmetic behind parentheses, or with the number first", 'sql.exec("UPDATE schema_version SET version = (version - 1)");\nsql.exec("UPDATE schema_version SET version = 1 + version");\nsql.exec("update schema_version set version=( 12+version )");\nsql.exec("UPDATE schema_version SET version = ? + version", 2);\n', ["1: relative-rewind", "2: relative-rewind", "3: relative-rewind", "4: relative-rewind"], { api: false, file: "apps/api/test/x.spec.ts" });
  await expect("relative-rewind: a parenthesized absolute version, a number added to another column and another table's counter aren't", 'sql.exec("UPDATE schema_version SET version = (?)", 46);\nsql.exec("UPDATE schema_version SET version = (40)");\nsql.exec("UPDATE schema_version SET version = 1 + versions_seen");\nsql.exec("UPDATE serve_state SET version = 1 + version");\nsql.exec("UPDATE serve_state SET version = (version - 1)");\n', [], { api: false, file: "apps/api/test/x.spec.ts" });
  await expect("split-clock: iat and exp from two readings, in a jose chain and in an object literal, as PR 967 fixed", 'const signed = await new SignJWT({ kind: "person" })\n  .setIssuedAt(Math.floor(Date.now() / 1000)).setExpirationTime(Math.floor(Date.now() / 1000) + 60).sign(key);\nconst claims = { sub: "per_a", iat: Math.floor(Date.now() / 1000),\n  exp: Math.floor(Date.now() / 1000) + 60 };\n', ["2: split-clock", "4: split-clock"]);
  await expect("split-clock: one reading used for both, a fixed time and a reading for exp alone aren't", 'const now = Math.floor(Date.now() / 1000);\nconst signed = await new SignJWT({}).setIssuedAt(now).setExpirationTime(now + 60).sign(key);\nconst old = await new SignJWT({}).setIssuedAt(1_700_000_000).setExpirationTime(Math.floor(Date.now() / 1000) - 1).sign(key);\nconst claims = { iat: now, exp: now + 60 };\n', []);
  await expect("relative-rewind: a gateway test is outside the rule", 'sql.exec("UPDATE schema_version SET version = version - 1");\n', [], { api: false, file: "apps/gateway/test/x.spec.ts" });
  await expect("sleep: a web test in TSX, with JSX in it, is read", 'it("a", async () => {\n  render(<p>x</p>);\n  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));\n});\n', ["3: sleep"], { api: false, file: "apps/web/components/x.test.tsx" });
  await expect("margin: a web test's wall-clock budget is a margin", 'const started = performance.now();\nshow(<p>x</p>);\nexpect(performance.now() - started).toBeLessThan(50);\n', ["3: margin"], { api: false, file: "apps/web/lib/x.test.tsx" });
  {
    const read = [join(root, "apps/web/components/x.test.tsx"), join(root, "apps/web/test/next-navigation.ts"), join(root, "apps/web/components/x.tsx"), join(root, "apps/web/lib/x.ts"), join(root, "apps/api/test/x.ts")].map(isTestFile);
    const passed = JSON.stringify(read) === JSON.stringify([true, true, false, false, true]);
    if (!passed) failures.push("files: the web app's tests and test folder are read, and its product code isn't");
    console.log(`${passed ? "ok  " : "FAIL"} files: the web app's tests and test folder are read, and its product code isn't${passed ? "" : `: got ${JSON.stringify(read)}`}`);
  }
  // Rule 6: every room given back to the runtime is listed.
  await expect("runtime-opt-out: each runtimeAlarms call is a finding", 'it("a", async () => {\n  await runtimeAlarms(stub(a));\n  await manualAlarms(stub(a));\n});\n', ["2: runtime-opt-out"], { api: false });
  // Rule 7: a stored alarm read bare where rooms are the test's.
  const manualRoom = "await manualAlarms(stub(id));\n";
  await expect("bare-alarm-read: getAlarm() in a file whose rooms are the test's, by name or computed", `${manualRoom}const at = await runInDurableObject(stub(id), (_: any, state: any) => state.storage.getAlarm());\nconst too = await inRoom(id, (_sql, state) => state.storage["getAlarm"]());\n`, ["2: bare-alarm-read", "3: bare-alarm-read"], { api: false });
  await expect("bare-alarm-read: nextAlarm is the read to use", `${manualRoom}const at = await nextAlarm(stub(id));\n`, [], { api: false });
  await expect("bare-alarm-read: alarm.ts itself reads the stored alarm", `${manualRoom}export const nextAlarm = (room: any) => runInDurableObject(room, (_: any, state: any) => state.storage.getAlarm());\n`, [], { api: false, file: "apps/api/test/alarm.ts" });
  await expect("bare-alarm-read: a file whose rooms keep the runtime's alarms is outside the rule", "const at = await runInDurableObject(stub(id), (_: any, state: any) => state.storage.getAlarm());\n", [], { api: false });
  await expect("bare-alarm-read: a gateway test is outside the rule", `${manualRoom}const at = await state.storage.getAlarm();\n`, [], { api: false, file: "apps/gateway/test/x.spec.ts" });
  await expect("bare-alarm-read: a file whose rooms come from a helper file that calls manualAlarms", "import { room } from \"./rooms.ts\";\nconst at = await runInDurableObject(stub(await room()), (_: any, state: any) => state.storage.getAlarm());\n", ["2: bare-alarm-read"], { api: false, file: "apps/api/test/x.spec.ts", path: "/r/apps/api/test/x.spec.ts", helpers: new Map([["/r/apps/api/test/rooms.ts", { rooms: new Set(["room"]), sleepers: new Set(), manual: true }]]) });
  {
    // A bare read that is right passes with its entry, and only with it.
    const text = `${manualRoom}it("reads in its turn", async () => {\n  await runInDurableObject(stub(id), async (_: any, state: any) => {\n    const at = await state.storage.getAlarm();\n  });\n});\n`;
    const got = ((await findings(text, { api: false })) ?? []).map((f) => ({ file: "a.spec.ts", ...f, code: lineText(text, f.line) }));
    const listed = { file: "a.spec.ts", rule: "bare-alarm-read", where: "reads in its turn", code: "const at = await state.storage.getAlarm();", category: "P", reason: "read in the command's own turn, before any firing can take it", owed: false };
    const withEntry = judge(got, [listed], { P: "a bare read" });
    const without = judge(got, [], { P: "a bare read" });
    const passed = got.length === 1 && withEntry.allowed.length === 1 && withEntry.failing.length === 0 && withEntry.stale.length === 0 && without.failing.length === 1;
    if (!passed) failures.push("bare-alarm-read: an allowed entry passes, and the read fails without it");
    console.log(`${passed ? "ok  " : "FAIL"} bare-alarm-read: an allowed entry passes, and the read fails without it${passed ? "" : `: got ${JSON.stringify(got)}`}`);
  }
  // Where a finding is, for the allow-list's key.
  const wheres = ((await findings('describe("rooms", () => {\n  it("waits", async () => {\n    await new Promise((r) => setTimeout(r, 5));\n  });\n});\nconst poll = async () => {\n  await new Promise((r) => setTimeout(r, 5));\n};\n')) ?? []).map((f) => f.where);
  const whereOk = JSON.stringify(wheres) === JSON.stringify(["rooms > waits", "function poll"]);
  if (!whereOk) failures.push("a finding's where is its test's title path, or its function's name");
  console.log(`${whereOk ? "ok  " : "FAIL"} a finding's where is its test's title path, or its function's name${whereOk ? "" : `: got ${JSON.stringify(wheres)}`}`);
  // The allow-list.
  const categories = { A: "a poll", B: "a sleep before asserting nothing happened" };
  const entry = (more) => ({ file: "a.spec.ts", rule: "sleep", where: "function poll", code: "await x();", category: "A", reason: "a bound that only detects a failure", owed: false, ...more });
  const all = [{ file: "a.spec.ts", line: 3, rule: "sleep", where: "function poll", code: "await x();" }, { file: "a.spec.ts", line: 9, rule: "margin", where: "t", code: "expect(y);" }];
  const allowCase = (title, allow, wanted, findingsHere = all) => {
    const v = judge(findingsHere, allow, categories);
    const got = { allowed: v.allowed.length, failing: v.failing.length, stale: v.stale.length, unreasoned: v.unreasoned.length };
    const passed = JSON.stringify(got) === JSON.stringify(wanted);
    if (!passed) failures.push(`allow-list: ${title}`);
    console.log(`${passed ? "ok  " : "FAIL"} allow-list: ${title}${passed ? "" : `\n     wanted ${JSON.stringify(wanted)}\n     got    ${JSON.stringify(got)}`}`);
  };
  allowCase("an entry allows the finding it names and nothing else", [entry()], { allowed: 1, failing: 1, stale: 0, unreasoned: 0 });
  allowCase("an entry whose line changed or went away fails", [entry(), entry({ code: "gone();" })], { allowed: 1, failing: 1, stale: 1, unreasoned: 0 });
  allowCase("an entry with no reason fails", [entry({ reason: "" })], { allowed: 1, failing: 1, stale: 0, unreasoned: 1 });
  allowCase("an entry with no owed, no where, no category, or one the header doesn't define, fails", [entry({ owed: undefined }), entry({ where: undefined }), entry({ category: undefined }), entry({ category: "Z" })], { allowed: 1, failing: 1, stale: 1, unreasoned: 4 });
  allowCase("a new copy of an allowed line fails: the entry covers exactly its count", [entry()], { allowed: 2, failing: 1, stale: 1, unreasoned: 0 }, [...all, { ...all[0], line: 5 }]);
  allowCase("an entry with count 2 covers two copies of a line", [entry({ count: 2 })], { allowed: 2, failing: 1, stale: 0, unreasoned: 0 }, [...all, { ...all[0], line: 5 }]);
  all[0].fn = "poll";
  const call = { file: "a.spec.ts", line: 12, rule: "sleep", where: "t2", fn: null, code: "await poll();", via: "poll" };
  const outer = { file: "a.spec.ts", line: 20, rule: "sleep", where: "function room", fn: "room", code: "await poll();", via: "poll" };
  const callOuter = { file: "a.spec.ts", line: 30, rule: "sleep", where: "t3", fn: null, code: "await room();", via: "room" };
  allowCase("calls are allowed through a helper that calls an allowed poll, and through it alone", [entry({ calls_allowed: true })], { allowed: 4, failing: 1, stale: 0, unreasoned: 0 }, [...all, call, outer, callOuter]);
  allowCase("a helper with another sleep besides the allowed poll doesn't pass its calls", [entry({ calls_allowed: true })], { allowed: 3, failing: 3, stale: 0, unreasoned: 0 }, [...all, call, outer, callOuter, { file: "a.spec.ts", line: 21, rule: "sleep", where: "function room", fn: "room", code: "await nap(5);" }]);
  allowCase("a call to a helper that sleeps is allowed by the helper's entry only when it says calls_allowed and isn't owed", [entry({ calls_allowed: true })], { allowed: 2, failing: 1, stale: 0, unreasoned: 0 }, [...all, call]);
  allowCase("an owed helper's entry can't allow its calls: each call is listed or fails", [entry({ owed: true, calls_allowed: true })], { allowed: 1, failing: 2, stale: 0, unreasoned: 1 }, [...all, call]);
  allowCase("without calls_allowed, a new call to an allowed helper fails", [entry()], { allowed: 1, failing: 2, stale: 0, unreasoned: 0 }, [...all, call]);
  allowCase("an entry can't be re-pointed: the allowed poll gone, the same text in a test fails", [entry()], { allowed: 0, failing: 2, stale: 1, unreasoned: 0 }, [{ ...all[0], where: "rooms > waits" }, all[1]]);
  // An imported helper's export, as an in-file helper: its calls are allowed only when every sleep inside it, in its own
  // file, is allowed by an entry that says calls_allowed and isn't owed, or is a call to a helper that is.
  const pollThere = { file: "h.ts", line: 3, rule: "sleep", where: "function poll", fn: "poll", code: "await x();" };
  const serveThere = { file: "h.ts", line: 9, rule: "sleep", where: "function serve", fn: "serve", code: "await poll();", via: "poll" };
  const imported = { file: "a.spec.ts", line: 4, rule: "sleep", where: "t4", fn: null, code: "await serve();", via: "serve", viaFile: "h.ts" };
  const thereEntry = (more) => entry({ file: "h.ts", ...more });
  allowCase("a call to an imported export is allowed when the export's only sleep is a calls_allowed poll in its own file", [thereEntry({ calls_allowed: true })], { allowed: 3, failing: 0, stale: 0, unreasoned: 0 }, [pollThere, serveThere, imported]);
  allowCase("without calls_allowed on the export's poll, a call to the imported export fails", [thereEntry()], { allowed: 1, failing: 2, stale: 0, unreasoned: 0 }, [pollThere, serveThere, imported]);
  allowCase("an owed poll in the export's file doesn't allow the imported call", [thereEntry({ owed: true, calls_allowed: true })], { allowed: 1, failing: 2, stale: 0, unreasoned: 1 }, [pollThere, serveThere, imported]);
  allowCase("an imported export with another sleep besides the allowed poll fails where it's imported", [thereEntry({ calls_allowed: true })], { allowed: 2, failing: 2, stale: 0, unreasoned: 0 }, [pollThere, serveThere, imported, { file: "h.ts", line: 10, rule: "sleep", where: "function serve", fn: "serve", code: "await nap(5);" }]);
  allowCase("the same export name in the spec's own file doesn't stand in for the imported one", [entry({ calls_allowed: true })], { allowed: 1, failing: 3, stale: 0, unreasoned: 0 }, [all[0], { ...pollThere }, serveThere, imported]);
  {
    // A helper file's export reached through a default export, a re-export or a namespace import, read file by file as
    // check() reads them: helpers first, each seeing what the files it imports export. The spec's call is a sleep, and
    // is allowed only when the export's one sleep is a poll whose entry says calls_allowed and isn't owed.
    const project = async (files) => {
      const results = new Map();
      const got = [];
      for (const [name, text] of files) {
        const r = await analyze(text, { file: name, path: `/t/${name}`, helpers: new Map([...results].map(([n, v]) => [`/t/${n}`, v])) });
        results.set(name, { ...r, file: name });
        for (const f of r.found) got.push({ file: name, ...f, code: lineText(text, f.line) });
      }
      return got;
    };
    const tries = "  for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 5));\n";
    const named = `export async function poll(ready: () => boolean) {\n${tries}}\n`;
    const routes = [
      ["a default export, imported under another name", [["h.ts", `export default async function poll(ready: () => boolean) {\n${tries}}\n`]], 'import until from "./h.ts";\nit("a", async () => { await until(ready); });\n'],
      ["an anonymous default export", [["h.ts", `export default async (ready: () => boolean) => {\n${tries}};\n`]], 'import until from "./h.ts";\nit("a", async () => { await until(ready); });\n'],
      ["a default export of a name declared before it", [["h.ts", `async function poll(ready: () => boolean) {\n${tries}}\nexport default poll;\n`]], 'import until from "./h.ts";\nit("a", async () => { await until(ready); });\n'],
      ["export { a } from", [["h.ts", named], ["b.ts", 'export { poll } from "./h.ts";\n']], 'import { poll } from "./b.ts";\nit("a", async () => { await poll(ready); });\n'],
      ["export { a as b } from", [["h.ts", named], ["b.ts", 'export { poll as until } from "./h.ts";\n']], 'import { until } from "./b.ts";\nit("a", async () => { await until(ready); });\n'],
      ["export { a as b } of a local function", [["h.ts", `async function poll(ready: () => boolean) {\n${tries}}\nexport { poll as until };\n`]], 'import { until } from "./h.ts";\nit("a", async () => { await until(ready); });\n'],
      ["export { default as a } from", [["h.ts", `export default async function poll(ready: () => boolean) {\n${tries}}\n`], ["b.ts", 'export { default as until } from "./h.ts";\n']], 'import { until } from "./b.ts";\nit("a", async () => { await until(ready); });\n'],
      ["export * from", [["h.ts", named], ["b.ts", 'export * from "./h.ts";\n']], 'import { poll } from "./b.ts";\nit("a", async () => { await poll(ready); });\n'],
      ["a namespace import", [["h.ts", named]], 'import * as h from "./h.ts";\nit("a", async () => { await h.poll(ready); });\n'],
      ["a namespace import of a file that re-exports with export *", [["h.ts", named], ["b.ts", 'export * from "./h.ts";\n']], 'import * as b from "./b.ts";\nit("a", async () => { await b["poll"](ready); });\n'],
      ["a namespace import's default", [["h.ts", `export default async function poll(ready: () => boolean) {\n${tries}}\n`]], 'import * as h from "./h.ts";\nit("a", async () => { await h.default(ready); });\n'],
    ];
    for (const [route, helperFiles, spec] of routes) {
      const got = await project([...helperFiles, ["x.spec.ts", spec]]);
      const atSpec = got.filter((f) => f.file === "x.spec.ts").map((f) => `${f.line}: ${f.rule}`);
      const reported = JSON.stringify(atSpec) === JSON.stringify(["2: sleep"]);
      if (!reported) failures.push(`sleep: a call through ${route} is found`);
      console.log(`${reported ? "ok  " : "FAIL"} sleep: a call through ${route} is found${reported ? "" : `\n     wanted ["2: sleep"]\n     got    ${JSON.stringify(got)}`}`);
      // The poll's own finding in h.ts, listed as a poll whose calls are allowed: then the spec's call passes, and not
      // when the entry is owed or doesn't say calls_allowed.
      const poll = got.filter((f) => f.file === "h.ts");
      const listed = (more) => poll.map((f) => ({ file: "h.ts", rule: "sleep", where: f.where, code: f.code, category: "A", reason: "a bounded poll for the state itself", owed: false, calls_allowed: true, ...more }));
      const ok = judge(got, listed({}), categories);
      const owedPoll = judge(got, listed({ owed: true }), categories);
      const notCalls = judge(got, listed({ calls_allowed: undefined }), categories);
      const passed = poll.length === 1 && ok.failing.length === 0 && ok.stale.length === 0 && ok.unreasoned.length === 0 && owedPoll.failing.length === 1 && notCalls.failing.length === 1;
      if (!passed) failures.push(`allow-list: a call through ${route} passes only by a calls_allowed poll that isn't owed`);
      console.log(`${passed ? "ok  " : "FAIL"} allow-list: a call through ${route} passes only by a calls_allowed poll that isn't owed${passed ? "" : `: got ${JSON.stringify({ poll: poll.length, ok: ok.failing.length, owed: owedPoll.failing.length, notCalls: notCalls.failing.length })}`}`);
    }
    // The same routes to exports that don't sleep find nothing.
    const quietHelper = 'export default async function go() { await fetch("https://x"); }\nexport async function run() {}\nconst idle = () => 1;\nexport { idle as rest };\n';
    const none = await project([["h.ts", quietHelper], ["b.ts", 'export * from "./h.ts";\nexport { default as go } from "./h.ts";\n'], ["x.spec.ts", 'import go from "./h.ts";\nimport * as h from "./h.ts";\nimport { run, rest, go as again } from "./b.ts";\nawait go();\nawait h.run();\nawait h.default();\nawait run();\nawait rest();\nawait again();\n']]);
    const quietOk = none.length === 0;
    if (!quietOk) failures.push("sleep: a default export, a re-export or a namespace's member that doesn't sleep isn't found");
    console.log(`${quietOk ? "ok  " : "FAIL"} sleep: a default export, a re-export or a namespace's member that doesn't sleep isn't found${quietOk ? "" : `: got ${JSON.stringify(none)}`}`);
  }
  if (!failures.length) {
    console.log("\ntest-timing-check self-test: all passed");
    return 0;
  }
  console.log(`\n${failures.length} failed, on node ${process.version} and esbuild ${tool.version}:\n${failures.map((title) => `  - ${title}`).join("\n")}`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) {
    // A throw outside any case still ends with what was thrown and exit 1, never an unhandled rejection with no summary.
    const code = await selfTest().catch((error) => {
      console.error(`\ntest-timing-check self-test stopped outside a case: ${error?.stack ?? error}`);
      return 1;
    });
    process.exit(code);
  }
  const json = argv.includes("--json");
  const named = argv.filter((a) => !a.startsWith("--"));
  const files = named.length ? named.map((name) => resolve(process.cwd(), name)) : ROOTS.flatMap((dir) => specs(join(root, dir)));
  const all = await check(files);
  if (all === null) {
    console.error("test-timing-check needs esbuild: run `npm ci` in e2e, apps/api or apps/gateway first.");
    process.exit(2);
  }
  const list = JSON.parse(readFileSync(ALLOW, "utf8"));
  const allow = list.entries;
  const { allowed, failing, stale, unreasoned } = judge(all, named.length ? allow.filter((e) => all.some((f) => f.file === e.file)) : allow, list.categories);
  if (json) {
    console.log(JSON.stringify(failing, null, 1));
    process.exit(failing.length ? 1 : 0);
  }
  for (const f of failing) console.log(`${f.file}:${f.line}: ${f.rule}: ${f.text} [${f.where}]\n    ${f.code}`);
  for (const entry of stale) console.log(`test-timing-allow.json: an entry doesn't match exactly ${entry.count ?? 1} finding(s): ${entry.file} ${entry.rule} [${entry.where}] ${JSON.stringify(entry.code)}`);
  for (const entry of unreasoned) console.log(`test-timing-allow.json: an entry needs a reason, a where, a category the header defines, and owed true or false: ${entry.file} ${entry.rule} ${JSON.stringify(entry.code)}`);
  const owed = allow.filter((entry) => entry.owed);
  const owedFindings = owed.reduce((n, entry) => n + (entry.count ?? 1), 0);
  const scanned = new Set(all.map((f) => f.file)).size;
  console.log(`\n${files.length} files under the test folders (${scanned} with findings); ${all.length} found, ${allowed.length} allowed by test-timing-allow.json: OWED ${owed.length} of its ${allow.length} entries, covering ${owedFindings} findings`);
  if (failing.length || stale.length || unreasoned.length) process.exit(1);
  console.log("test-timing-check: passed");
}
