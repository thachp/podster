// Spike V (docs/spec/APP-ENV.md, section 12 step 1): inline plain_text and secret_text bindings on a dispatch
// namespace's script, written from a completion token the way apps/api/src/content_provider/upload.rs writes one.
//
// Reads the token, account ID and namespace name from the owner's files into memory and sends them only in a header
// or a URL to api.cloudflare.com. Prints nothing of them: every line goes through redact(). Never prints a secret
// value: secret texts are generated here and redacted too. Writes only to scripts named spike-v-*, and deletes every
// one it made at the end, whatever happened.
//
//   node spikes/spike-v/spike.mjs run       the whole spike, then cleanup
//   node spikes/spike-v/spike.mjs cleanup   delete any spike-v-* script in the namespace, and confirm
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";

const home = homedir();
const read = (f) => readFileSync(`${home}/.podster/${f}`, "utf8").trim();
const TOKEN = read("spike-v.token");
const ACCOUNT = read("cloudflare-account-id.second-account");
const NAMESPACE = read("second-account-dispatch-namespace.txt");
const API = "https://api.cloudflare.com/client/v4";
const NS = `${API}/accounts/${ACCOUNT}/workers/dispatch/namespaces/${encodeURIComponent(NAMESPACE)}/scripts`;
const COMPATIBILITY_DATE = "2026-11-01"; // podster_core::app_code::COMPATIBILITY_DATE
const ASSETS_CONFIG = { html_handling: "auto-trailing-slash", not_found_handling: "none" };
const SPIKE_NAME = /^spike-v-[a-z0-9-]{1,40}$/;

const secrets = new Set();
const fake = (prefix = "not-a-real-secret-") => {
  const v = prefix + randomBytes(8).toString("hex");
  secrets.add(v);
  return v;
};
function redact(text) {
  let s = String(text);
  for (const [v, r] of [[TOKEN, "<token>"], [ACCOUNT, "<account>"], [NAMESPACE, "<namespace>"]]) s = s.split(v).join(r);
  for (const v of secrets) s = s.split(v).join("<secret>");
  s = s.replace(/not-a-real-secret-[0-9a-f]+/g, "<secret>");
  s = s.replace(/eyJ[A-Za-z0-9_\-.]{20,}/g, "<jwt>");
  s = s.replace(/\b[0-9a-f]{32}\b/g, "<hex32>");
  return s;
}
const log = (...a) => console.log(redact(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));

// Every request. A write must be to a spike-v-* script in the namespace, or the assets upload with a session token.
async function cf(method, url, { body, type, bearer = TOKEN } = {}) {
  if (method !== "GET") {
    const ok =
      url.startsWith(`${API}/accounts/${ACCOUNT}/workers/assets/upload?`) ||
      (url.startsWith(`${NS}/`) && SPIKE_NAME.test(url.slice(NS.length + 1).split(/[/?]/)[0]));
    if (!ok) throw new Error(`guard: refused ${method} ${redact(url)}`);
  }
  const headers = { Authorization: `Bearer ${bearer}` };
  if (type) headers["Content-Type"] = type;
  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, bytes: text.length };
}
const errs = (j) => (j?.errors ?? []).map((e) => `${e.code}: ${e.message}`).join(" | ");

// The static file every spike script carries, so each write has a completion token as a release's does.
const FILE = Buffer.from("<!doctype html><title>spike v</title>\n");
const FILE_B64 = FILE.toString("base64");
const FILE_HASH = createHash("sha256").update(FILE_B64 + "html").digest("hex").slice(0, 32);

async function completionToken(script) {
  const s = await cf("POST", `${NS}/${script}/assets-upload-session`, {
    type: "application/json",
    body: JSON.stringify({ manifest: { "/index.html": { hash: FILE_HASH, size: FILE.length } } }),
  });
  if (s.status !== 200 || !s.json?.success) throw new Error(`session ${s.status} ${errs(s.json)}`);
  const jwt = s.json.result.jwt;
  const buckets = s.json.result.buckets ?? [];
  if (buckets.length === 0) return { token: jwt, buckets: 0 };
  const boundary = "spikev" + randomBytes(8).toString("hex");
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="${FILE_HASH}"; filename="${FILE_HASH}"\r\nContent-Type: text/html\r\n\r\n${FILE_B64}\r\n--${boundary}--\r\n`;
  const b = await cf("POST", `${API}/accounts/${ACCOUNT}/workers/assets/upload?base64=true`, {
    bearer: jwt, type: `multipart/form-data; boundary=${boundary}`, body,
  });
  if (b.status !== 201 || !b.json?.result?.jwt) throw new Error(`bucket ${b.status} ${errs(b.json)}`);
  return { token: b.json.result.jwt, buckets: buckets.length };
}

const MODULE = `export default {
  async fetch(request, env) {
    // Names and types only; the outbound check would read the status of a fetch the outbound Worker refuses.
    const r = await fetch("https://example.com/").catch((e) => ({ status: "threw" }));
    return new Response(JSON.stringify({ names: Object.keys(env).sort(), outbound: r.status }), { headers: { "content-type": "application/json" } });
  },
};
`;

// The script write, as write_script sends it: PUT ?excludeScript=true&bindings_inherit=strict, a metadata part with
// assets {config, jwt}, bindings, compatibility date, no flags, main_module; then the module.
async function writeScript(script, bindings, { query = "excludeScript=true&bindings_inherit=strict", extra = {} } = {}) {
  const { token, buckets } = await completionToken(script);
  const metadata = {
    assets: { config: ASSETS_CONFIG, jwt: token },
    bindings,
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: [],
    main_module: "index.js",
    ...extra,
  };
  const boundary = "spikev" + randomBytes(12).toString("hex");
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="index.js"; filename="index.js"\r\nContent-Type: application/javascript+module\r\n\r\n${MODULE}\r\n--${boundary}--\r\n`;
  const r = await cf("PUT", `${NS}/${script}${query ? "?" + query : ""}`, {
    type: `multipart/form-data; boundary=${boundary}`, body,
  });
  return {
    status: r.status, success: r.json?.success === true, names_script: r.json?.result?.id === script,
    errors: errs(r.json), buckets, metadata_bytes: JSON.stringify(metadata).length,
  };
}

// The bindings read, as read_bindings makes it. Prints each entry's name, type and keys; for a plain_text, whether
// its text equals what was sent; for anything else, never a value.
async function readBindings(script, sentPlain = {}) {
  const r = await cf("GET", `${NS}/${script}/bindings`);
  if (r.status !== 200 || !Array.isArray(r.json?.result)) return { status: r.status, errors: errs(r.json) };
  const entries = r.json.result.map((e) => {
    const out = { name: e.name, type: e.type, keys: Object.keys(e).sort() };
    if (e.type === "plain_text") out.text_matches_sent = e.text === sentPlain[e.name];
    if (e.type === "secret_text") out.has_text = "text" in e;
    return out;
  });
  return { status: r.status, bytes: r.bytes, entries };
}

async function readSettingsBindings(script) {
  const r = await cf("GET", `${NS}/${script}/settings`);
  const b = r.json?.result?.bindings;
  return { status: r.status, entries: Array.isArray(b) ? b.map((e) => ({ name: e.name, type: e.type, keys: Object.keys(e).sort() })) : null };
}

async function listSpike() {
  const r = await cf("GET", NS);
  const all = (r.json?.result ?? []).map((s) => s.id ?? s.script_name ?? s.name);
  return { status: r.status, total: all.length, spike: all.filter((n) => typeof n === "string" && n.startsWith("spike-v-")) };
}

async function cleanup(names) {
  const listed = await listSpike();
  const toDelete = [...new Set([...names, ...listed.spike])].filter((n) => SPIKE_NAME.test(n));
  for (const n of toDelete) {
    const d = await cf("DELETE", `${NS}/${n}?force=true`);
    const g = await cf("GET", `${NS}/${n}/settings`);
    log("delete", n, { delete: d.status, success: d.json?.success, errors: errs(d.json), read_after: g.status, read_errors: errs(g.json) });
  }
  const after = await listSpike();
  log("list after cleanup", { status: after.status, spike_v_scripts: after.spike, total_in_namespace: after.total });
}

async function run() {
  const v = await cf("GET", `${API}/user/tokens/verify`);
  log("token verify", { status: v.status, token_status: v.json?.result?.status });
  const before = await listSpike();
  log("list before", { status: before.status, spike_v_scripts: before.spike, total_in_namespace: before.total });
  if (before.spike.length) throw new Error("spike-v scripts already exist; run cleanup first");

  const A = "spike-v-a", B = "spike-v-b";
  const made = [A, B];
  try {
    // Q1, Q2: inline plain_text and secret_text with a completion token; read back.
    const plain1 = { SPIKE_PLAIN: "hello-plain-1" };
    const w1 = await writeScript(A, [
      { type: "plain_text", name: "SPIKE_PLAIN", text: plain1.SPIKE_PLAIN },
      { type: "secret_text", name: "SPIKE_SECRET", text: fake() },
    ]);
    log("Q1 write A (plain+secret, strict)", w1);
    log("Q2 bindings A", await readBindings(A, plain1));
    log("Q2 settings A", await readSettingsBindings(A));

    // Q3: a second write with a different set, strict, no keep_bindings: nothing carries over.
    const plain2 = { SPIKE_PLAIN_B: "hello-plain-2" };
    log("Q3 write A (other plain only, strict)", await writeScript(A, [{ type: "plain_text", name: "SPIKE_PLAIN_B", text: plain2.SPIKE_PLAIN_B }]));
    log("Q3 bindings A", await readBindings(A, plain2));

    // Q3b: the same without bindings_inherit=strict: does the default carry a secret over?
    await writeScript(A, [{ type: "plain_text", name: "SPIKE_PLAIN_B", text: "x" }, { type: "secret_text", name: "SPIKE_SECRET", text: fake() }]);
    log("Q3b write A (no strict, plain C only)", await writeScript(A, [{ type: "plain_text", name: "SPIKE_PLAIN_C", text: "c" }], { query: "excludeScript=true" }));
    log("Q3b bindings A", await readBindings(A, { SPIKE_PLAIN_C: "c" }));

    // Q3c: what strict is about: an inherit binding that can't resolve.
    log("Q3c write A (inherit SPIKE_GONE, strict)", await writeScript(A, [{ type: "inherit", name: "SPIKE_GONE" }]));
    log("Q3c write A (inherit SPIKE_GONE, no strict)", await writeScript(A, [{ type: "inherit", name: "SPIKE_GONE" }], { query: "excludeScript=true" }));
    log("Q3c bindings A", await readBindings(A));

    // Q3d: the separate secrets call on a dispatch script, then a strict write without it.
    const sec = await cf("PUT", `${NS}/${A}/secrets`, { type: "application/json", body: JSON.stringify({ name: "SPIKE_SECRET_API", text: fake(), type: "secret_text" }) });
    log("Q3d secrets API put", { status: sec.status, success: sec.json?.success, errors: errs(sec.json) });
    log("Q3d bindings A", await readBindings(A));
    log("Q3d write A (plain D only, strict)", await writeScript(A, [{ type: "plain_text", name: "SPIKE_PLAIN_D", text: "d" }]));
    log("Q3d bindings A", await readBindings(A, { SPIKE_PLAIN_D: "d" }));

    // Q4: limits, by probing at and past the documented 5 KB a value and 128 a Worker.
    for (const [label, bytes, kind, ch] of [
      ["plain 5000 B", 5000, "plain_text", "a"], ["plain 5120 B", 5120, "plain_text", "a"], ["plain 5121 B", 5121, "plain_text", "a"],
      ["secret 5120 B", 5120, "secret_text", "a"], ["secret 5121 B", 5121, "secret_text", "a"],
      ["plain 2560 x 2-byte chars (5120 B)", 2560, "plain_text", "é"], ["plain 2561 x 2-byte chars (5122 B)", 2561, "plain_text", "é"],
    ]) {
      let text = ch.repeat(bytes);
      if (kind === "secret_text") { text = fake("not-a-real-secret-").slice(0, 34); text = text + "a".repeat(bytes - text.length); secrets.add(text); }
      const w = await writeScript(B, [{ type: kind, name: "SPIKE_BIG", text }]);
      log("Q4", label, { status: w.status, success: w.success, errors: w.errors });
    }
    for (const n of [128, 129]) {
      const bs = Array.from({ length: n }, (_, i) => ({ type: i % 2 ? "secret_text" : "plain_text", name: `SPIKE_V_${i}`, text: i % 2 ? fake() : `v${i}` }));
      const w = await writeScript(B, bs);
      log("Q4 count", n, "(half secret)", { status: w.status, success: w.success, errors: w.errors });
      if (w.success) { const r = await readBindings(B); log("Q4 count read", n, { status: r.status, entries: r.entries?.length }); }
    }
    {
      const bs = Array.from({ length: 128 }, (_, i) => ({ type: "plain_text", name: `SPIKE_V_${i}`, text: "a".repeat(5120) }));
      const w = await writeScript(B, bs);
      log("Q4 128 x 5120 B plain", { status: w.status, success: w.success, errors: w.errors, metadata_bytes: w.metadata_bytes });
    }
  } finally {
    await cleanup(made);
  }
}

// The second run, after the first showed a secret_text outliving writes that didn't name it.
async function followup() {
  const before = await listSpike();
  log("list before", { status: before.status, spike_v_scripts: before.spike, total_in_namespace: before.total });
  if (before.spike.length) throw new Error("spike-v scripts already exist; run cleanup first");
  const C = "spike-v-c", D = "spike-v-d";
  try {
    const secretThenPlain = async (label, opts) => {
      await writeScript(C, [{ type: "secret_text", name: "SPIKE_SECRET", text: fake() }]);
      const w = await writeScript(C, [{ type: "plain_text", name: "SPIKE_PLAIN", text: "p" }], opts);
      const r = await readBindings(C, { SPIKE_PLAIN: "p" });
      log("F1", label, { status: w.status, success: w.success, errors: w.errors }, r.entries?.map((e) => `${e.name}:${e.type}`));
    };
    // F1: what drops a secret a later write doesn't name.
    await secretThenPlain("strict, keep_bindings []", { extra: { keep_bindings: [] } });
    await secretThenPlain("strict, keep_bindings [plain_text]", { extra: { keep_bindings: ["plain_text"] } });
    await secretThenPlain("no query at all", { query: "" });
    // F2: the secrets API's delete.
    await writeScript(C, [{ type: "secret_text", name: "SPIKE_SECRET", text: fake() }]);
    const d = await cf("DELETE", `${NS}/${C}/secrets/SPIKE_SECRET`);
    log("F2 secrets API delete", { status: d.status, success: d.json?.success, errors: errs(d.json) });
    const l = await cf("GET", `${NS}/${C}/secrets`);
    log("F2 secrets list", { status: l.status, names: (l.json?.result ?? []).map((e) => `${e.name}:${e.type}:${Object.keys(e).sort().join(",")}`) });
    log("F2 bindings C", await readBindings(C));
    // F3: a script deleted and written again under the same name starts clean.
    await writeScript(C, [{ type: "secret_text", name: "SPIKE_SECRET", text: fake() }]);
    const del = await cf("DELETE", `${NS}/${C}?force=true`);
    const w3 = await writeScript(C, [{ type: "plain_text", name: "SPIKE_PLAIN", text: "p" }]);
    log("F3 delete then rewrite", { delete: del.status, write: w3.status, success: w3.success }, (await readBindings(C)).entries?.map((e) => `${e.name}:${e.type}`));
    // F4: an explicit secret_text of the same name replaces the value (no read of it; only that the write is taken).
    const w4 = await writeScript(C, [{ type: "secret_text", name: "SPIKE_PLAIN", text: fake() }]);
    log("F4 plain to secret, same name", { status: w4.status, success: w4.success, errors: w4.errors }, (await readBindings(C)).entries?.map((e) => `${e.name}:${e.type}`));
    // F5: the count limit on this account's plan: 64 and 65, half secret.
    for (const n of [64, 65]) {
      const bs = Array.from({ length: n }, (_, i) => ({ type: i % 2 ? "secret_text" : "plain_text", name: `SPIKE_V_${i}`, text: i % 2 ? fake() : `v${i}` }));
      const w = await writeScript(D, bs);
      log("F5 count", n, { status: w.status, success: w.success, errors: w.errors });
      if (w.success) log("F5 read", n, { entries: (await readBindings(D)).entries?.length });
    }
    // F6: 64 values at 5120 B each (plain), the largest set this plan takes.
    const w6 = await writeScript(D, Array.from({ length: 64 }, (_, i) => ({ type: "plain_text", name: `SPIKE_V_${i}`, text: "a".repeat(5120) })));
    log("F6 64 x 5120 B plain", { status: w6.status, success: w6.success, errors: w6.errors, metadata_bytes: w6.metadata_bytes });
  } finally {
    await cleanup([C, D]);
  }
}

const cmd = process.argv[2];
if (cmd === "run") await run();
else if (cmd === "followup") await followup();
else if (cmd === "cleanup") await cleanup([]);
else { console.error("usage: node spike.mjs run|cleanup"); process.exit(2); }
