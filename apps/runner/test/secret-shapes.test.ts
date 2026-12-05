// One secret-shape fixture for Runner and the server (issue 980, AGENT-WORK-LOG.md section 7): every line of
// crates/core/tests/secret-shapes.txt is found, or not, by Runner's own rule, as crates/core's work_log tests find it, and
// the look-alike table Runner folds with is core's own.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanResult, CONFUSABLES, findsSecret, holdsSecret, redactSecrets } from "../src/core/results.js";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const lines = read("../../../crates/core/tests/secret-shapes.txt")
  .split("\n")
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => {
    const [kind, text] = line.split("\t");
    return { secret: kind === "secret", text: text.replace(/\\n/g, "\n"), kind };
  });

describe("the shared secret-shape fixture", () => {
  it("has only secret and clean lines, enough of each", () => {
    expect(lines.every((l) => l.kind === "secret" || l.kind === "clean")).toBe(true);
    expect(lines.filter((l) => l.secret).length).toBeGreaterThanOrEqual(20);
    expect(lines.filter((l) => !l.secret).length).toBeGreaterThanOrEqual(10);
  });

  it("is found by Runner's rule exactly where it says, alone and inside words", () => {
    for (const { secret, text } of lines) {
      expect([text, findsSecret(text)]).toEqual([text, secret]);
      expect([text, findsSecret(`before ${text} after`)]).toEqual([text, secret]);
    }
  });

  it("is never sent as it was: a plain secret is redacted away, and one only a folded reading shows withholds the words", () => {
    for (const { text } of lines.filter((l) => l.secret)) {
      const words = cleanResult({ status: "completed", summary: `before ${text} after`, files: [] });
      if (holdsSecret(text)) {
        const { text: out, count } = redactSecrets(text);
        expect([text, count > 0, findsSecret(out)]).toEqual([text, true, false]);
        expect(words.ok, text).toBe(true);
      } else {
        expect([text, words]).toEqual([text, { ok: false, reason: "secret_hidden" }]);
      }
    }
    for (const { text } of lines.filter((l) => !l.secret)) {
      expect([text, redactSecrets(text).count]).toEqual([text, 0]);
      expect(cleanResult({ status: "completed", summary: text, files: [] }).ok, text).toBe(true);
    }
  });

  it("folds look-alikes with exactly core's table", () => {
    const core = read("../../../crates/core/src/work_log.rs").match(/pub const CONFUSABLES: &str = "([^"]+)";/)?.[1];
    expect(core).toBe(CONFUSABLES);
  });
});
