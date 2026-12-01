import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_LABELS, eventLabel, isKnownEventType, UNKNOWN_EVENT_LABEL } from "./event-labels";

/**
 * The Rust source is the list of event types. A string constant there is taken as a room's event type when:
 * - it's written inside a `record_event`, `record_event_about` or `record_event_with_id` call, whatever its family; or
 * - its family (the part before the dot) is one a room records, such as `task` or `app_hostname`, and it's used somewhere
 *   other than as a log key (`"event": …`, `"at": …`, inside `log(`, `console_*!(` or `json!(`), an audit action (inside an
 *   `audit*(` call) or a route's action name (`("POST", [...]) => "task.accept"` in crates/policy).
 * A constant made at run time (`format!`, `replacen`) can't be read here, so those are listed in `DERIVED`.
 * The Principal object's own records (apps/api/src/principal*) aren't a room's, so they're not read.
 */
const repo = join(__dirname, "../../../../../../..");
const SOURCES = ["apps/api/src", "crates/core/src", "crates/policy/src"];

/** Types the room makes from another rather than writing out: `release_commit::names_for` turns these release events into a preview's. */
const DERIVED = ["preview.failed", "preview.served", "preview.replaced"];

/** Families a room records, from the labels themselves. A constant in another family counts only inside a `record_event*` call. */
const FAMILIES = new Set(Object.keys(EVENT_LABELS).map((type) => type.split(".")[0]));

const DOTTED = /"([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)"/g;

function rustFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name.startsWith("principal")) return [];
    return entry.isDirectory() ? rustFiles(path) : entry.name.endsWith(".rs") ? [path] : [];
  });
}

/** The name of the call whose argument list `at` sits in, or null when it sits in a block or a statement of its own. */
function enclosingCall(text: string, at: number): string | null {
  let depth = 0;
  for (let i = at - 1; i >= Math.max(0, at - 3000); i--) {
    const c = text[i];
    if (c === ")") depth += 1;
    else if (c === "(") {
      if (depth === 0) return /([A-Za-z_][A-Za-z0-9_]*!?)\s*$/.exec(text.slice(Math.max(0, i - 60), i))?.[1] ?? "";
      depth -= 1;
    } else if (depth === 0 && (c === "{" || c === "}" || c === ";")) return null;
  }
  return null;
}

const isRecordCall = (call: string | null) => call !== null && /^record_event(_about|_with_id)?$/.test(call);
const isLogOrAudit = (call: string | null) => call !== null && (call.startsWith("audit") || call === "log" || call === "json!" || call.startsWith("console_"));

/** Every constant the Rust source can record as a room's event type, by the rules above. */
function eventTypesInSource() {
  const files = SOURCES.flatMap((dir) => rustFiles(join(repo, dir))).map((file) => readFileSync(file, "utf8"));
  const routeActions = new Set(files.flatMap((text) => [...text.matchAll(/\]\)\s*=>\s*"([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)"/g)].map((match) => match[1])));
  const found = new Set<string>();
  for (const text of files) {
    for (const match of text.matchAll(DOTTED)) {
      const constant = match[1];
      const call = enclosingCall(text, match.index);
      if (isRecordCall(call)) found.add(constant);
      else if (FAMILIES.has(constant.split(".")[0]) && !routeActions.has(constant) && !isLogOrAudit(call) && !/"(?:event|at)":\s*$/.test(text.slice(Math.max(0, match.index - 12), match.index))) found.add(constant);
    }
  }
  return [...found].sort();
}

const HOW_TO_FIX =
  "These event types can be recorded by a room but have no History label. Add each to EVENT_LABELS in " +
  "apps/web/app/(shell)/w/[id]/activity/event-labels.ts, worded as what follows the actor's name (\"approved a task\"). " +
  "If one is never a room's event (a log key, an audit action, a route's action name), write it the way those are written, " +
  "or narrow the rules in event-labels.test.ts.";

describe("event labels", () => {
  const types = eventTypesInSource();

  it("reads the Rust source it checks", () => {
    // Guards the guard: a moved folder would otherwise find nothing and pass.
    for (const type of ["task.completed", "task.message", "app_hostname.claimed", "cycle.created", "release.settled"]) expect(types).toContain(type);
  });

  it("labels every event type the API can record", () => {
    expect(types.filter((type) => !isKnownEventType(type)), HOW_TO_FIX).toEqual([]);
    expect(DERIVED.filter((type) => !isKnownEventType(type)), HOW_TO_FIX).toEqual([]);
  });

  it("takes only event types, not every dotted string", () => {
    for (const notAnEvent of ["task.accept", "workspace.renamed", "repo_token.mint_failed", "index.html", "public_claims.paused", "owner.set"]) expect(types).not.toContain(notAnEvent);
  });

  it("labels nothing the API no longer records", () => {
    const stale = Object.keys(EVENT_LABELS).filter((type) => !types.includes(type) && !DERIVED.includes(type));
    expect(stale, "Remove these from EVENT_LABELS, or add them to DERIVED if the API builds them at run time.").toEqual([]);
  });

  it("words every label as plain English, with no raw key in it", () => {
    for (const [type, label] of Object.entries(EVENT_LABELS)) {
      expect(label, type).toMatch(/^[a-z][A-Za-z' ,]*[a-z]$/);
      expect(label, type).not.toMatch(/[._]/);
    }
  });

  it("keeps the demo's words where it has them", () => {
    expect(eventLabel("workspace.created")).toBe("started this workroom");
    expect(eventLabel("task.changes_requested")).toBe("asked for changes on a task");
    expect(eventLabel("task.completed")).toBe("approved a task");
  });

  it("names the issue's preview, workroom and change-link events", () => {
    expect(eventLabel("preview.requested")).toBe("asked for a preview");
    expect(eventLabel("preview.served")).toBe("put a preview live");
    expect(eventLabel("workspace.deleted")).toBe("deleted this workroom");
    expect(eventLabel("workspace.restored")).toBe("restored this workroom");
    expect(eventLabel("task_change.linked")).toBe("linked a pull request to a task");
  });

  it.each(["task.new_thing", "constructor", "__proto__", "toString", "", "<b>x</b>"])("says %j in plain words, never the raw type", (type) => {
    expect(isKnownEventType(type)).toBe(false);
    expect(eventLabel(type)).toBe(UNKNOWN_EVENT_LABEL);
  });
});
