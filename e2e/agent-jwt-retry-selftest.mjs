// Checks lib.mjs's `AuthAgent` against a local server that answers a rate limit before it answers the call: the retry
// after the wait must carry a newly signed Agent Auth JWT (new `jti`, `iat` and `exp`), since the first has expired or
// would be refused as a replay by then. A token the caller gives, such as a forged or expired one, is sent as given.
import { createServer } from "node:http";
import { generateKeypair } from "@auth/agent";
import { decodeJwt } from "jose";
import { AuthAgent, Target } from "./lib.mjs";

const seen = [];
let limited = 0; // how many of the next requests are answered 429
const server = createServer((req, res) => {
  seen.push({ path: req.url, authorization: req.headers.authorization ?? "" });
  req.resume();
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (limited > 0) {
      limited--;
      res.statusCode = 429;
      res.setHeader("retry-after", "0.01");
      return res.end("{}");
    }
    if (req.url === "/api/auth/agent/register") return res.end(JSON.stringify({ agent_id: "agt_selftest", status: "pending", approval: { user_code: "ABCD-EFGH" } }));
    res.end(JSON.stringify({ data: { ok: true } }));
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const target = new Target(`http://127.0.0.1:${server.address().port}`, { pollMs: 0 });

const said = [];
const log = console.log;
console.log = (...args) => said.push(args.join(" "));

const results = [];
const check = (ok, name) => results.push([ok, name]);
const claims = (authorization) => {
  try {
    return decodeJwt(authorization.replace(/^Bearer /, ""));
  } catch {
    return {};
  }
};
const fresh = (name, tries) => {
  const tokens = tries.map((t) => t.authorization);
  const jtis = tokens.map((t) => claims(t).jti);
  check(tries.length === 2 && said.some((line) => line.includes("rate limited")), `${name}: limited once, then sent again (sent ${tries.length})`);
  check(tokens[0] !== tokens[1], `${name}: the retry carries a different token`);
  check(jtis.every(Boolean) && new Set(jtis).size === jtis.length, `${name}: each try has its own jti`);
};

// Registration's host JWT.
seen.length = 0;
said.length = 0;
limited = 1;
const agent = await AuthAgent.register(target, "selftest");
fresh("registration", seen);
check(agent.pluginId === "agt_selftest", "registration still reads the answer after the retry");

// A capability call that signs its own token.
seen.length = 0;
said.length = 0;
limited = 1;
const answered = await agent.execute("get_identity", {});
fresh("a capability call", seen);
check(answered.ok && answered.status === 200, `a capability call is answered after the retry (status ${answered.status})`);
check(seen.every((t) => (claims(t.authorization).capabilities ?? []).includes("get_identity")), "each try's token names the capability");

// A token the caller gives is sent exactly as given, the retry included, and never swapped for a new one.
const given = await AuthAgent.prototype.token.call({ keypair: await generateKeypair(), pluginId: "agt_other", target }, "get_identity", { expiresInSeconds: -120 });
seen.length = 0;
said.length = 0;
limited = 1;
await agent.execute("get_identity", {}, given);
check(seen.length === 2 && seen.every((t) => t.authorization === `Bearer ${given}`), `a given token is sent as given on every try (sent ${seen.length})`);

// No limit: one request, one token.
seen.length = 0;
said.length = 0;
await agent.execute("get_identity", {});
check(seen.length === 1 && said.length === 0, `without a limit a call is sent once (sent ${seen.length})`);

console.log = log;
server.close();
server.closeAllConnections();

let failed = 0;
for (const [ok, name] of results) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed++;
}
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`);
process.exit(failed ? 1 : 0);
