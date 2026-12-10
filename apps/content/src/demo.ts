// Demo hosts (issue 979, slice G5; docs/spec/DESIGN-DEMO.md section 6). Pure: no binding, no clock and no log.
//
// **A mirror of `crates/core/src/demo.rs`'s serve entry, which is the rule.** Rust decided what a Demo host serves and
// to whom, and wrote it as `demo:<room|open>:<gate ID>:<epoch>:<script>`; this reads it back, exactly as core does, and
// the package's test holds both to `packages/contracts/serve-entry.fixture.json`'s vectors and to the Rust source.
//
// - **Only through the Demo namespace's binding.** An entry with this mark is never dispatched through production's or
//   the previews', and no production or preview entry reads as one, so no namespace's script is named through another's
//   host.
// - **`room`** is the preview gate unchanged: the same tokens, checked with the same public keys, the room's Demo gate
//   ID standing where a preview's slot stands, and the Demo's access epoch. **`open`** is Anyone with the link: no gate.
// - **Static only:** a Demo script's name is a label and a revision's ID (`drv_` and 32 lower-case hexadecimal
//   characters), never a release's, and carries no code mark.
// - **A custom Demo hostname** (slice G6) holds the same form, then `@` and that very host, as a custom hostname's
//   production entry names its host (`podster_core::demo::demo_custom_entry_value`): so a value written for one name
//   never serves on another, and a default Demo host never reads it.

import { CUSTOM_ENTRY_SEPARATOR, isWrittenHost } from "./names";
import { isSlotId, MAX_ACCESS_EPOCH, previewSandboxPolicy } from "./preview";

/** `podster_core::demo::DEMO_MARK`. */
export const DEMO_MARK = "demo:";

/** A Demo script's name: a label of 1 to 26 lower-case letters and digits, a `.`, then `drv_` and 32 hex digits. */
const DEMO_SCRIPT_NAME = /^[a-z0-9]{1,26}\.drv_[0-9a-f]{32}$/;

/** `podster_core::demo::demo_script_owner`, as a yes or no. */
export function isDemoScriptName(value: string): boolean {
  return DEMO_SCRIPT_NAME.test(value);
}

/** The label a Demo script's name begins with, or null if it isn't one. */
export function demoScriptLabel(script: string): string | null {
  return isDemoScriptName(script) ? script.slice(0, script.indexOf(".")) : null;
}

/** Who a Demo host is for: behind the gate, or open. */
export type DemoGate = "room" | "open";

/** One Demo entry, read back. */
export type DemoEntry = { gate: DemoGate; gateId: string; epoch: number; script: string };

/**
 * `podster_core::demo::demo_entry_script`: the mark once, at the start; `room` or `open`; the gate ID in a slot ID's
 * form; the epoch, `0` or an unpadded decimal of at most 15 digits no larger than the largest access epoch; and a Demo
 * script's name. Null for anything else.
 */
export function demoEntry(value: string): DemoEntry | null {
  if (!value.startsWith(DEMO_MARK)) return null;
  const parts = value.slice(DEMO_MARK.length).split(":");
  if (parts.length !== 4) return null;
  const [gate, gateId, epochText, script] = parts;
  if (gate !== "room" && gate !== "open") return null;
  if (!isSlotId(gateId) || !/^(0|[1-9][0-9]{0,14})$/.test(epochText) || !isDemoScriptName(script)) return null;
  const epoch = Number(epochText);
  if (epoch > MAX_ACCESS_EPOCH) return null;
  return { gate, gateId, epoch, script };
}

/**
 * `podster_core::demo::demo_custom_entry_script`: a custom Demo hostname's entry read for exactly `host`, the Demo form
 * then the separator then that host, and nothing else. Null for anything else.
 */
export function demoCustomEntry(host: string, value: string): DemoEntry | null {
  const at = value.lastIndexOf(CUSTOM_ENTRY_SEPARATOR);
  if (at < 0 || !isWrittenHost(host) || !host.includes(".") || value.slice(at + 1) !== host) return null;
  return demoEntry(value.slice(0, at));
}

/**
 * **The content policy on every Demo host's answer** (DESIGN-DEMO.md section 6), built by its own named function: the
 * preview's sandbox, which gives the page its origin back as the gate needs, and only the host's own origin for scripts,
 * styles, images (and `data:` images), fetches and the rest; no form posts, no framing, no base. A mockup can run its own
 * scripts and read its own files and has no fetch path to another origin. These narrow exfiltration; they don't seal it.
 * The sandbox is the preview's own (`previewSandboxPolicy`), so the word that gives a page its origin back is still
 * written in one place.
 */
export function demoSandboxPolicy(origin: string): string {
  return previewSandboxPolicy([
    "sandbox allow-scripts",
    `default-src ${origin}`,
    `script-src ${origin}`,
    `style-src ${origin} 'unsafe-inline'`,
    `img-src ${origin} data:`,
    `connect-src ${origin}`,
    "frame-ancestors 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; "));
}
