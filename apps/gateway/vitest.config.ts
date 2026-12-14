import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { assertApiBuild } from "../../scripts/build-api-worker.mjs";

// A throwaway key per run: the gateway signs with it, and the real API verifies with the public half.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "jwk" });
// The real API, as the shipping build: npm's pretest builds it here, never into apps/api/build, which holds the API's own
// test build with failpoints. A build with other features, or changed since it was made, stops the run here.
const API_BUILD = new URL("./build/api/", import.meta.url);
assertApiBuild(API_BUILD, [], "npm run pretest (in apps/gateway)");
// The far end of Runner's nudge endpoint, for runner-core.spec.ts (M7 step 14). The API's requests to NUDGE_HOST are parked
// here instead of reaching the network; the test takes each one through its NUDGE_RELAY binding, answers it with Runner's
// own endpoint code holding the secret Runner was given, and hands the answer back, which the API then reads. Requests to
// any other host go on as they did before this was added.
const NUDGE_HOST = "runner-nudge.example.com";
type Parked = { id: string; url: string; headers: [string, string][]; body: string; answer: (response: Response) => void };
const parked: Parked[] = [];
const waiting: ((item: Parked) => void)[] = [];
const taken = new Map<string, Parked>();
async function nudgeOutbound(request: Request): Promise<Response> {
  if (new URL(request.url).hostname !== NUDGE_HOST) return fetch(request);
  const body = await request.text();
  return new Promise<Response>((answer) => {
    const item: Parked = { id: crypto.randomUUID(), url: request.url, headers: [...request.headers], body, answer };
    const waiter = waiting.shift();
    if (waiter) waiter(item);
    else parked.push(item);
  });
}
async function nudgeRelay(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/next") {
    const item = parked.shift() ?? (await new Promise<Parked | null>((resolve) => {
      const waiter = (found: Parked) => {
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(waiter), 1);
        resolve(null);
      }, 10_000);
      waiting.push(waiter);
    }));
    if (!item) return new Response(null, { status: 204 });
    taken.set(item.id, item);
    return Response.json({ id: item.id, url: item.url, headers: item.headers, body: item.body });
  }
  const answered = /^\/answer\/([\w-]+)$/.exec(url.pathname);
  const item = answered ? taken.get(answered[1]) : undefined;
  if (!item) return new Response(null, { status: 404 });
  taken.delete(item.id);
  item.answer(new Response(await request.arrayBuffer(), { status: Number(request.headers.get("x-status") ?? 500), headers: { "content-type": request.headers.get("content-type") ?? "application/json" } }));
  return new Response(null, { status: 204 });
}

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/--.*$/gm, "");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BASE_URL: "https://gateway.test",
          AUTH_SECRET: "local-test-only-not-a-real-secret-0123456789",
          ASSERTION_SIGNING_JWK: JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "test" }),
          ENABLE_PASSWORD_SIGNIN: "true",
          // Suites make many requests from one address. Limit tests set their own.
          STRICT_PER_MINUTE: "1000000",
          STRICT_PER_DAY: "1000000",
          GITHUB_CLIENT_ID: "test-client-id",
          GITHUB_CLIENT_SECRET: "test-client-secret",
          TEST_DIRECTORY_SCHEMA: read("./migrations/0001_directory.sql") + read("./migrations/0003_one_personal_org.sql") + read("./migrations/0004_org_invitations.sql") + read("./migrations/0005_org_departure.sql") + read("./migrations/0006_pairing_host.sql") + read("./migrations/0007_org_deletion.sql") + read("./migrations/0008_agent_archive.sql") + read("./migrations/0009_agent_rename.sql"),
          TEST_AUTH_SCHEMA: read("./migrations/0002_auth.sql"),
          TEST_API_SCHEMA: read("../api/migrations/0001_membership_index.sql") + read("../api/migrations/0002_room_status.sql") + read("../api/migrations/0003_membership_by_org.sql") + read("../api/migrations/0004_ownerless_rooms.sql") + read("../api/migrations/0005_public_workroom_index.sql") + read("../api/migrations/0006_public_explore_order.sql") + read("../api/migrations/0007_repo_room_index.sql") + read("../api/migrations/0008_app_label_index.sql") + read("../api/migrations/0009_app_label_approved.sql") + read("../api/migrations/0010_app_label_kind.sql") + read("../api/migrations/0011_upstream_repo_routing.sql") + read("../api/migrations/0012_public_index_tags.sql") + read("../api/migrations/0013_stripe_object_index.sql"),
          TEST_WRANGLER: readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8"),
          // Every gateway source file, each after a `// FILE:` line, for the static check that an agent's link ends only by
          // a disconnect (deploy-release.spec.ts).
          TEST_GATEWAY_SOURCES: readdirSync(new URL("./src", import.meta.url), { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).sort().map((f) => `// FILE: ${f}\n${readFileSync(new URL(`./src/${f}`, import.meta.url), "utf8")}`).join("\n"),
          TEST_CAPABILITIES: readFileSync(new URL("../../packages/contracts/capabilities.yaml", import.meta.url), "utf8"),
          TEST_PUBLIC_VIEW_SCHEMA: readFileSync(new URL("../../packages/contracts/public-workroom-view.schema.json", import.meta.url), "utf8"),
          TEST_A2A_PROFILE: readFileSync(new URL("../../docs/spec/A2A-PROFILE.md", import.meta.url), "utf8"),
        },
        d1Databases: { DB: "gateway-db", API_DB: "api-db" },
        // Suites make many requests from one address, so limit tests pass their own limiters.
        ratelimits: { RL_GENERAL: { namespace_id: "9001", simple: { limit: 1_000_000, period: 60 } }, RL_ACCOUNT: { namespace_id: "9002", simple: { limit: 1_000_000, period: 60 } }, RL_SENSITIVE: { namespace_id: "9003", simple: { limit: 1_000_000, period: 60 } }, RL_PERSON: { namespace_id: "9004", simple: { limit: 1_000_000, period: 60 } } },
        serviceBindings: { API: "podster-api", NUDGE_RELAY: nudgeRelay },
        workers: [
          {
            // The real Rust API, as the production build.
            name: "podster-api",
            modules: [
              { type: "ESModule", path: "index.js", contents: readFileSync(new URL("index.js", API_BUILD)) },
              { type: "CompiledWasm", path: "index_bg.wasm", contents: readFileSync(new URL("index_bg.wasm", API_BUILD)) },
            ],
            compatibilityDate: "2026-08-01",
            bindings: { ASSERTION_KEYS: JSON.stringify({ test: pub.x }) },
            durableObjects: {
              WORKSPACE: { className: "Workspace", useSQLite: true },
              PRINCIPAL: { className: "Principal", useSQLite: true },
            },
            d1Databases: { DB: "api-db" },
            queueProducers: { WAKE: { queueName: "podster-wake" } },
            outboundService: nudgeOutbound,
          },
        ],
      },
    }),
  ],
  // runner-core.spec.ts drives apps/runner's core, whose own `@auth/agent` import resolves here, to the gateway's copy of the
  // same pinned version, so this suite needs no install in apps/runner.
  resolve: { alias: { "@auth/agent": fileURLToPath(new URL("./node_modules/@auth/agent/dist/index.js", import.meta.url)) } },
  // bound-meta.ts records each test's time bound for the duration report (e2e/test-durations.mjs).
  // A hook gets the bound a test gets: a CI runner can stall about 21 s, past vitest's 10 s default hook bound (as in apps/api).
  test: { testTimeout: 30000, hookTimeout: 30000, setupFiles: ["./test/bound-meta.ts"] },
});
