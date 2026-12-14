// Self-tests for gateway-wiring.mjs: what counts as the passthrough refusing a prefix, and as a handler being called.
import { blank, calls, passthroughRefuses } from "./gateway-wiring.mjs";

let failed = 0;
const check = (name, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
};
const passthrough = (body) => `export function allowedPassthrough(path: string) {\n${body}\n}\n`;

check("comments are blanked, strings kept", blank('a // "x"\nb /* c */ "d // e"'), 'a       \nb         "d // e"');
check("a regular expression's quote or slashes start nothing", blank('const r = /[&<>"\']/g; x = /^\\/a\\//.test(y); // gone'), 'const r = /[&<>"\']/g; x = /^\\/a\\//.test(y);        ');
check("division isn't a regular expression", blank("a = b / c; // gone"), "a = b / c;        ");
check("a template's ${…} is code, its text a string's", blank("t = `a ${f(\"x\", { b: `c ${d}` })} e`; // gone", { strings: true }), "t = `  ${f(\" \", { b: `  ${d}` })}  `;        ");
check("a template is kept whole without strings", blank("t = `a ${f(`b`)} // c`;"), "t = `a ${f(`b`)} // c`;");
check("a real refusal passes", passthroughRefuses(passthrough('  return !path.startsWith("/v1/agents") && !path.startsWith("/v1/pairing");'), "/v1/pairing"), true);
check("an array entry passes", passthroughRefuses(passthrough('  return !["/v1/agents", "/v1/pairing"].some((p) => path.startsWith(p));'), "/v1/pairing"), true);
check("a refusal in a line comment doesn't count", passthroughRefuses(passthrough('  // !path.startsWith("/v1/pairing")\n  return true;'), "/v1/pairing"), false);
check("a refusal in a block comment doesn't count", passthroughRefuses(passthrough('  /* !path.startsWith("/v1/pairing") */ return true;'), "/v1/pairing"), false);
check("a longer prefix doesn't count", passthroughRefuses(passthrough('  return !path.startsWith("/v1/pairings");'), "/v1/pairing"), false);
check("a refusal outside the function doesn't count", passthroughRefuses(`const x = !path.startsWith("/v1/pairing");\n${passthrough("  return true;")}`, "/v1/pairing"), false);
check("a string holding the refusal doesn't count", passthroughRefuses(passthrough('  const note = "!path.startsWith(\\"/v1/pairing\\")";\n  return true;'), "/v1/pairing"), false);
check("a template's text holding the refusal doesn't count", passthroughRefuses(passthrough('  const note = `!path.startsWith("/v1/pairing")`;\n  return true;'), "/v1/pairing"), false);
check("a single-quoted string holding the refusal doesn't count", passthroughRefuses(passthrough(`  const note = '!path.startsWith("/v1/pairing")';\n  return true;`), "/v1/pairing"), false);
check("a refusal only rendered through a template's ${…} doesn't count", passthroughRefuses(passthrough('  const note = `refused: ${!path.startsWith("/v1/pairing")}`;\n  return true;'), "/v1/pairing"), false);
check("an array entry only rendered through a template's ${…} doesn't count", passthroughRefuses(passthrough('  const note = `${["/v1/pairing"]}`;\n  return true;'), "/v1/pairing"), false);
check("a refusal in a nested template's ${…} doesn't count", passthroughRefuses(passthrough('  const note = `${`${!path.startsWith("/v1/pairing")}`}`;\n  return true;'), "/v1/pairing"), false);
check("a refusal after an escaped backtick in a template's text doesn't count", passthroughRefuses(passthrough('  const note = `\\` !path.startsWith("/v1/pairing")`;\n  return true;'), "/v1/pairing"), false);
check("an array entry in a single-quoted string doesn't count", passthroughRefuses(passthrough(`  const note = '["/v1/pairing"]';\n  return true;`), "/v1/pairing"), false);
check("a template-quoted prefix in real code passes", passthroughRefuses(passthrough('  return !path.startsWith(`/v1/pairing`);'), "/v1/pairing"), true);
check("a real refusal after a template passes", passthroughRefuses(passthrough('  const note = `a ${b}`;\n  return !path.startsWith("/v1/pairing");'), "/v1/pairing"), true);
check("no function, no refusal", passthroughRefuses('const allowedPassthrough = () => !path.startsWith("/v1/pairing");', "/v1/pairing"), false);
check("a refusal hidden after a regular expression after `)` doesn't count", passthroughRefuses(passthrough(`  if (x) /'/.test(y);\n  const note = '!path.startsWith("/v1/pairing")';\n  if (z) /'/.test(w);\n  return true;`), "/v1/pairing"), false);
check("a regular expression after `)` before the function also fails safe", passthroughRefuses(`if (x) /'/.test(y);\nconst note = '${passthrough('  return !path.startsWith("/v1/pairing");')}';`, "/v1/pairing"), false);
check("a real refusal after a real division after `)` passes", passthroughRefuses(passthrough('  const half = (a + b) / 2;\n  return !path.startsWith("/v1/pairing");'), "/v1/pairing"), true);
check("a real refusal after a real division passes", passthroughRefuses(passthrough('  const half = a / 2;\n  return !path.startsWith("/v1/pairing");'), "/v1/pairing"), true);
const LINK = "/v1/workspaces/{ws}/repository/link";
check("a path with a parameter passes as a regular expression's test", passthroughRefuses(passthrough('  return !path.startsWith("/v1/agents") && !/^\\/v1\\/workspaces\\/[^/]+\\/repository\\/link(?:\\/|$)/.test(path);'), LINK), true);
check("a path with a parameter needs the whole path", passthroughRefuses(passthrough('  return !/^\\/v1\\/workspaces\\/[^/]+\\/repository/.test(path);'), LINK), false);
check("a path with a parameter needs it anchored", passthroughRefuses(passthrough('  return !/\\/v1\\/workspaces\\/[^/]+\\/repository\\/link$/.test(path);'), LINK), false);
check("a path with a parameter needs the refusal negated", passthroughRefuses(passthrough('  return /^\\/v1\\/workspaces\\/[^/]+\\/repository\\/link$/.test(path);'), LINK), false);
check("a path with a parameter in a comment doesn't count", passthroughRefuses(passthrough('  // !/^\\/v1\\/workspaces\\/[^/]+\\/repository\\/link$/.test(path)\n  return true;'), LINK), false);
check("a path with a parameter tested on something else doesn't count", passthroughRefuses(passthrough('  return !/^\\/v1\\/workspaces\\/[^/]+\\/repository\\/link$/.test(other);'), LINK), false);
check("a path with a parameter in a template's ${…} doesn't count", passthroughRefuses(passthrough('  const note = `${!/^\\/v1\\/workspaces\\/[^/]+\\/repository\\/link$/.test(path)}`;\n  return true;'), LINK), false);
check("a path with a parameter in a string doesn't count", passthroughRefuses(passthrough(`  const note = '!/^\\\\/v1\\\\/workspaces\\\\/[^/]+\\\\/repository\\\\/link$/.test(path)';\n  return true;`), LINK), false);
check("a parameter that may span segments doesn't count", passthroughRefuses(passthrough('  return !/^\\/v1\\/workspaces\\/.+\\/repository\\/link$/.test(path);'), LINK), false);
check("a real call passes", calls("const r = await handlePairing(request, url, env, identity);", "handlePairing"), true);
check("an import isn't a call", calls('import { handlePairing } from "./pairing";', "handlePairing"), false);
check("a call in a comment doesn't count", calls("// handlePairing(request)\n/* handlePairing(x) */", "handlePairing"), false);
check("a call in a string doesn't count", calls('const s = "handlePairing(request)";', "handlePairing"), false);
check("a longer name doesn't count", calls("handlePairingRedeem(request, url, env);", "handlePairing"), false);
check("a member of something else doesn't count", calls("other.handlePairing(request);", "handlePairing"), false);
check("a declaration isn't a call", calls("export async function handlePairing(request: Request) {}", "handlePairing"), false);

if (failed) {
  console.error(`gateway-wiring selftest: ${failed} failed`);
  process.exit(1);
}
console.log("gateway-wiring selftest passed");
