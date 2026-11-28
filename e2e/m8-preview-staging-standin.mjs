// A stand-in for staging, the content domain and GitHub, for m8-preview-staging-selftest.mjs only. Loaded with
// `node --import` before m8-preview-staging.mjs, it replaces fetch, so no request leaves this machine: every one is
// answered here, and none is passed on. At exit it prints how many requests it answered, how many were the test
// sign-up, how many signed a session out, and how many asked /v1/preview-access.
//
// M8_PREVIEW_STANDIN picks what staging does:
// - edge-down: every request answers 502, as Cloudflare's edge does when a Worker is down.
// - off: capabilities discovery doesn't list deploy_release: RELEASES isn't true.
// - no-content: deploy_release is listed, and a host on the content domain answers 200 with no sandbox.
// - not-available: release is on, and a request is refused release_not_available.
// - previews-off: release is on, and the room's preview answers previews_off.
// - access-off: the room's preview answers, and /v1/preview-access is a missing route (no PREVIEW_TICKET_KEY).
// - preview-tool: as previews-off, and capabilities discovery also lists deploy_preview.
// - stall: the room's preview never answers, until the request is aborted: for a stop by a signal or the deadline.
// - hang: the room's first preview read never answers, even when aborted, and holds no timer or socket: as a Playwright
//   call with no timeout of its own does once its browser has gone. Later reads answer as in previews-off.
// - hang-late: as hang, but the stuck read answers (a new room's empty preview) as soon as another request comes, which
//   is clean-up's, and that one is held half a second: the stuck check then goes on while clean-up runs.
//
// M8_PREVIEW_STANDIN_DNS picks what Cloudflare's DNS API does, for a p11 run: unset, it answers 599 like any host
// outside the stand-in; `ok`, the token verifies active and every listing is empty; `clash`, as ok, but a listing finds
// a record at the name. Every create or delete is counted as a DNS write, and answered 599.
//
// It also answers host-request.mjs's requests, which go out through node:https rather than fetch: https.request is
// replaced too, and answered by the fetch below.
import https from "node:https";
import { Readable, Writable } from "node:stream";

const MODES = ["edge-down", "off", "no-content", "not-available", "previews-off", "access-off", "preview-tool", "stall", "hang", "hang-late"];
const mode = process.env.M8_PREVIEW_STANDIN;
if (!MODES.includes(mode)) throw new Error(`M8_PREVIEW_STANDIN must be one of ${MODES.join(", ")}, not ${mode}`);

const counts = { requests: 0, signUps: 0, signOuts: 0, access: 0, dnsWrites: 0 };
const dnsMode = process.env.M8_PREVIEW_STANDIN_DNS;
if (dnsMode !== undefined && !["ok", "clash"].includes(dnsMode)) throw new Error(`M8_PREVIEW_STANDIN_DNS must be ok or clash, not ${dnsMode}`);
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const SANDBOX = "sandbox allow-scripts; default-src https://x.podster.site";
let next = 1;
const id = (prefix) => `${prefix}_standin${next++}`;

let late = null;
globalThis.fetch = async (input, init = {}) => {
  counts.requests++;
  if (late) {
    late();
    late = null;
    await new Promise((done) => setTimeout(done, 500));
  }
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method ?? "GET").toUpperCase();
  if (mode === "edge-down") return new Response("bad gateway", { status: 502 });
  if (url.hostname.endsWith(".podster.site")) {
    if (mode === "no-content") return new Response("hello", { status: 200, headers: { "content-type": "text/plain" } });
    return new Response("not_found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "content-security-policy": SANDBOX } });
  }
  if (url.origin === "https://api.cloudflare.com" && dnsMode) {
    if (method !== "GET") {
      counts.dnsWrites++;
      return new Response("not here", { status: 599 });
    }
    if (url.pathname === "/client/v4/user/tokens/verify") return json(200, { success: true, result: { status: "active" } });
    const name = url.searchParams.get("name");
    return json(200, { success: true, result: dnsMode === "clash" ? [{ id: "f".repeat(32), type: "CNAME", name, content: "elsewhere.example" }] : [] });
  }
  if (url.origin !== "https://gateway-staging.podster.dev") return new Response("not here", { status: 599 });
  const path = url.pathname;
  if (path === "/.well-known/agent-configuration") return json(200, { name: "stand-in" });
  if (path === "/api/auth/capability/list") {
    const names = ["get_task", ...(mode === "off" ? [] : ["deploy_release", "get_task_release_status"]), ...(mode === "preview-tool" ? ["deploy_preview"] : [])];
    return json(200, { capabilities: names.map((name) => ({ name })), has_more: false });
  }
  const signedIn = /podster_session=/.test(new Headers(init.headers ?? {}).get("cookie") ?? "");
  if (path === "/api/auth/sign-up/e2e" && method === "POST") {
    counts.signUps++;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json", "set-cookie": `podster_session=${"s".repeat(40)}${counts.signUps}; Path=/; HttpOnly; Secure` } });
  }
  if (path === "/api/auth/sign-out" && method === "POST") {
    counts.signOuts++;
    return json(200, {});
  }
  if (!signedIn) return json(401, { error: { code: "sign_in_required" } });
  if (path === "/api/orgs" && method === "GET") return json(200, { organizations: [{ id: "org_standin_personal", personal: true }] });
  if (path === "/api/orgs" && method === "POST") return json(200, { id: id("org") });
  if (path === "/api/v1/me") return json(200, { id: "per_e2e_standin" });
  if (path === "/api/v1/workspaces" && method === "POST") return json(200, { id: id("ws") });
  if (/^\/api\/v1\/workspaces\/[^/]+\/release-config$/.test(path)) return json(200, { enabled: false, approval_policy: "person", environments: ["production"], default_host: null, custom_host: null, version: 0, set_by: null, updated_at: null });
  if (/^\/api\/v1\/workspaces\/[^/]+\/releases$/.test(path) && method === "POST") return mode === "not-available" ? json(409, { error: { code: "release_not_available" } }) : json(409, { error: { code: "release_needs_public_room" } });
  if (/^\/api\/v1\/workspaces\/[^/]+\/preview$/.test(path) && method === "GET" && (mode === "hang" || mode === "hang-late") && !counts.hung) {
    counts.hung = 1;
    console.log("stand-in: hanging");
    if (mode === "hang") return new Promise(() => {});
    return new Promise((done) => {
      late = () => {
        console.log("stand-in: the stuck read answers");
        done(json(200, { preview: null }));
      };
    });
  }
  if (/^\/api\/v1\/workspaces\/[^/]+\/preview$/.test(path) && method === "GET" && mode === "stall") {
    counts.stalled = (counts.stalled ?? 0) + 1;
    console.log("stand-in: stalling");
    return new Promise((_, fail) => {
      const timer = setTimeout(() => fail(new Error("the stand-in's stall ran out")), 50_000);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        fail(init.signal.reason);
      }, { once: true });
    });
  }
  if (/^\/api\/v1\/workspaces\/[^/]+\/preview$/.test(path) && method === "GET") return mode === "access-off" ? json(200, { preview: null }) : json(409, { error: { code: "previews_off" } });
  if (path === "/api/v1/preview-access" && method === "POST") {
    counts.access++;
    return json(404, { error: { code: "not_found" } });
  }
  return json(404, { error: { code: "not_found" } });
};

https.request = (target, options = {}, callback) => {
  const chunks = [];
  const request = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
    final(done) {
      const body = chunks.length ? Buffer.concat(chunks).toString() : undefined;
      globalThis.fetch(String(target), { method: options.method, headers: options.headers, body, signal: options.signal }).then(
        async (answer) => {
          const res = Readable.from([Buffer.from(await answer.arrayBuffer())]);
          res.statusCode = answer.status;
          res.rawHeaders = [...answer.headers].flat();
          callback(res);
        },
        (error) => request.destroy(error),
      );
      done();
    },
  });
  return request;
};

process.on("exit", () => {
  console.log(`stand-in: ${counts.requests} requests, ${counts.signUps} sign-ups, ${counts.signOuts} sign-outs, ${counts.access} preview-access asks, ${counts.dnsWrites} DNS writes`);
});
