#!/usr/bin/env node
// Runs as the gateway's postinstall. @better-auth/agent-auth 0.6.2 verifies every agent and host JWT with jose's
// `maxTokenAge` and no `clockTolerance`, and offers no option for one, so a token whose `iat` is a second ahead of the
// Worker's clock is refused. This edits the plugin's one verifier, `verifyJWT`, to allow 5 seconds on `iat` and `nbf`
// only: jose's tolerance applies to `exp` and the maximum age too, so the edited verifier checks those again with none.
// It replaces one exact block in one pinned version and refuses anything else, so an upgrade fails `npm ci` here
// instead of shipping unpatched. Running it again on a patched copy changes nothing.
import { readFileSync, writeFileSync } from "node:fs";

const PACKAGE = new URL("../node_modules/@better-auth/agent-auth/", import.meta.url);
const VERSION = "0.6.2";
const MARKER = "podster: clock tolerance";

const BEFORE = `    const { payload } = await jwtVerify(opts.jwt, key, {
      maxTokenAge: \`\${opts.maxAge}s\`,
      algorithms: [alg]
    });
    return payload;`;

const AFTER = `    const { payload } = await jwtVerify(opts.jwt, key, {
      maxTokenAge: \`\${opts.maxAge}s\`,
      // ${MARKER}: a token issued up to 5 seconds ahead of this clock is accepted.
      clockTolerance: 5,
      algorithms: [alg]
    });
    // jose's tolerance would also stretch \`exp\` and the maximum age, so both are checked again here with none.
    const now = Math.floor(Date.now() / 1e3);
    if (payload.exp !== void 0 && payload.exp <= now) return null;
    if (now - payload.iat > opts.maxAge) return null;
    return payload;`;

const fail = (why) => {
  console.error(`patches/agent-auth-clock-tolerance.mjs: ${why}`);
  process.exit(1);
};

const version = JSON.parse(readFileSync(new URL("package.json", PACKAGE), "utf8")).version;
if (version !== VERSION) fail(`expected @better-auth/agent-auth ${VERSION}, found ${version}; re-check the patch before changing the pin`);
const file = new URL("dist/index.js", PACKAGE);
const source = readFileSync(file, "utf8");
if (source.includes(MARKER)) {
  if (source.split(AFTER).length !== 2) fail("the patched block is not exactly as written");
  process.exit(0);
}
if (source.split(BEFORE).length !== 2) fail("verifyJWT's block was not found exactly once");
// A function, so a `$` in the replacement is never read as a replacement pattern.
writeFileSync(file, source.replace(BEFORE, () => AFTER));
if (readFileSync(file, "utf8").split(AFTER).length !== 2) fail("the patched block was not written exactly once");
