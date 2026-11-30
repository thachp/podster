import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A guard so pages don't drift back to a capped width (owner, 2026-11-29: "it should take the entire width of the page").
 * It reads source only: the first element a component returns under `app/(shell)` may not carry a `max-w-*` class, unless
 * the file is listed below with a reason. A cap on a block inside a page (a field, a figure, a prose panel) isn't its
 * top-level wrapper, so it isn't caught.
 */
const ALLOWED: Record<string, string> = {
  "attention/attention-screen.tsx": "Needs you: not part of the 2026-11-29 widening; its width is still to be ruled",
  "moderation/page.tsx": "Reports: an operator's queue, not part of the 2026-11-29 widening; its width is still to be ruled",
  "organizations/[org]/agents/[agent]/page.tsx": "An organization's agent: not part of the 2026-11-29 widening; its width is still to be ruled",
  "organizations/new/create-organization.tsx": "A form, at the demo's .form width of 640px",
  "organizations/new/page.tsx": "Create an organization: a form page, as the demo lays it out",
  "oversight/[room]/[agent]/page.tsx": "Oversight: not part of the 2026-11-29 widening; its width is still to be ruled",
  "report/page.tsx": "Report a public workroom: a short form with prose, kept at a reading width",
  "settings/connect/connect-chat.tsx": "Connect your chat: steps of prose, as the demo's 720px block",
  "settings/layout.tsx": "Account settings: the demo's panels stop at 640px",
  "w/[id]/team/agents/[agent]/agent-screen.tsx": "An agent's page in a room: not part of the 2026-11-29 widening; its width is still to be ruled",
  "workrooms/page.tsx": "Your workrooms: not part of the 2026-11-29 widening; its width is still to be ruled",
};

/** Pages the owner asked to fill the width, which must never be allowed a cap. */
const FULL_WIDTH = [
  "w/[id]/activity/page.tsx",
  "w/[id]/team/page.tsx",
  "w/[id]/tasks/page.tsx",
  "w/[id]/tasks/tasks-screen.tsx",
  "w/[id]/ship/ship-sections.tsx",
  "w/[id]/settings/settings-sections.tsx",
  "agents/layout.tsx",
  "workrooms/explore/page.tsx",
];

const root = join(process.cwd(), "app", "(shell)");
const walk = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]));
const sources = walk(root)
  .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
  .map((file) => ({ file: relative(root, file).split(sep).join("/"), text: readFileSync(file, "utf8") }));
const TOP_LEVEL_CAP = /return \(\s*<(?:section|div|main|article)\b[^>]*?className=\{?["'`][^"'`]*\bmax-w-/;
const capped = sources.filter(({ text }) => TOP_LEVEL_CAP.test(text)).map(({ file }) => file);

describe("page widths under (shell)", () => {
  it("caps no page's top-level wrapper, except the allowed ones", () => {
    expect(capped.filter((file) => !(file in ALLOWED))).toEqual([]);
  });

  it("keeps the allow-list honest: each entry still caps, and has a reason", () => {
    expect(Object.keys(ALLOWED).filter((file) => !capped.includes(file))).toEqual([]);
    for (const [file, reason] of Object.entries(ALLOWED)) expect(reason.trim(), file).not.toBe("");
  });

  it("never allows a cap on a page the owner asked to fill the width", () => {
    for (const file of FULL_WIDTH) expect(sources.some((source) => source.file === file), file).toBe(true);
    expect(FULL_WIDTH.filter((file) => file in ALLOWED || capped.includes(file))).toEqual([]);
  });
});
