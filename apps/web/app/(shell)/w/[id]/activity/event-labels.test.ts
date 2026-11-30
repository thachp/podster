import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_LABELS, eventLabel, isKnownEventType, UNKNOWN_EVENT_LABEL } from "./event-labels";

/**
 * The Rust source is the list of event types. Every dotted string constant in it (`"task.completed"`) is either a type a
 * room records, which must have a label, or something else, listed below by why. A new constant fails here until it's
 * one or the other, so History never shows a type the API can record as a raw key. A log key, a constant used only as
 * `"event": …`, `"at": …` or `log("…"`, is skipped on its own.
 */
const repo = join(__dirname, "../../../../../../..");
const SOURCES = ["apps/api/src", "crates/core/src", "crates/policy/src"];

/** Types the room makes from another rather than writing out: `release_commit::names_for` turns these release events into a preview's. */
const DERIVED = ["preview.failed", "preview.served", "preview.replaced"];

/** Dotted constants that are never a room's event type. */
const NOT_ROOM_EVENTS = [
  // What someone may do (crates/policy's actions and capabilities), and the audit log's own actions.
  `a2a.read invitation.accept invitation.create invitation.withdraw member.add member.change_access
   member.change_role member.clear_removal member.leave member.owner_consent member.revoke member.withdraw organization.revoke
   output.define output.remove output.update owner.recover owner.transfer relationship.plan relationship.remove repo_grant.give
   repo_grant.revoke role.claim role.close role.create role.decline role.end_claim role.invite role.release role.update
   role.withdraw_invite room.archive room.block_public_claims room.change_brief room.change_review_policy room.create_cycle
   room.delete room.end_cycle room.pause_public_claims room.rename room.set_cycles room.set_plan_start room.set_topic
   room.set_visibility room.unarchive room.update_cycle task.accept task.assign task.cancel task.create task.decline
   task.release task.request_changes task.set_cycle task.set_output task.set_plan task.set_requester task.set_reviewer
   task.submit task.update task.verify upload.create`,
  // Audit records only, never an event.
  `invitation.created invitation.withdrawn member.joined_publicly member.owner_consented member.removal_cleared
   member.removal_recorded object.upload_abandoned object.upload_dropped owner.left_organization owner.set role.invite_withdrawn
   release.rollback_uploads repository.linked visibility.published visibility.unpublished visibility.unpublished_claims_ended
   workspace.renamed`,
  // An organization's or an agent owner's own records, kept by the Principal object, not a room.
  `organization.revoked pairing.activated pairing.canceled pairing.linked pairing.redeemed pairing.refused pairing.started
   provisioning_delegation.granted provisioning_delegation.revoked release_switch.granted release_switch.revoked`,
  // Log lines, refusal codes and counters named some other way than a log key.
  `a2a.token_key_invalid explore.cursor_key_invalid explore.cursor_key_unset merge.app_not_distinct provision.app_not_distinct
   public_claims.agent_active public_claims.agent_hourly public_claims.ended public_claims.org_blocked public_claims.org_hourly
   public_claims.org_unblocked public_claims.paused public_claims.person_active public_claims.person_hourly
   public_claims.resumed public_claims.room_hourly public_index.check_record_failed repo_token.app_not_distinct
   scan.resend_mark_clear_failed scan.resend_mark_failed upload.scan_not_queued
   upload.scan_turns_not_taken`,
  // File names, hosts and browser APIs that an app's code is checked for.
  `androidmanifest.xml appxmanifest.xml caches.open classes.dex document.cookie index.html podster.dev podster.site
   wrangler.json wrangler.jsonc wrangler.toml`,
]
  .join(" ")
  .split(/\s+/)
  .filter(Boolean);

function rustFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? rustFiles(path) : entry.name.endsWith(".rs") ? [path] : [];
  });
}

/** Every dotted constant in the Rust source, but for those used only as a log key. */
function dottedConstants() {
  const seen = new Map<string, { all: number; logged: number }>();
  for (const file of SOURCES.flatMap((dir) => rustFiles(join(repo, dir)))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/"([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)"/g)) {
      const count = seen.get(match[1]) ?? { all: 0, logged: 0 };
      count.all += 1;
      if (/(?:"(?:event|at)":\s*|\blog\()$/.test(text.slice(Math.max(0, match.index - 12), match.index))) count.logged += 1;
      seen.set(match[1], count);
    }
  }
  return [...seen].filter(([, count]) => count.logged < count.all).map(([constant]) => constant);
}

describe("event labels", () => {
  const constants = dottedConstants();

  it("reads the Rust source it checks", () => {
    // Guards the guard: a moved folder would otherwise find nothing and pass.
    expect(constants).toContain("task.completed");
    expect(constants).toContain("app_hostname.claimed");
    expect(constants.length).toBeGreaterThan(200);
  });

  it("labels every event type the API can record", () => {
    const unlabelled = constants.filter((type) => !isKnownEventType(type) && !NOT_ROOM_EVENTS.includes(type));
    // A failure here names a new constant: label it in event-labels.ts, or list it above if a room never records it.
    expect(unlabelled).toEqual([]);
    for (const type of DERIVED) expect(isKnownEventType(type), type).toBe(true);
  });

  it("lists nothing as not an event that it also labels, and nothing the source no longer has", () => {
    expect(NOT_ROOM_EVENTS.filter(isKnownEventType)).toEqual([]);
    expect(NOT_ROOM_EVENTS.filter((type) => !constants.includes(type))).toEqual([]);
    expect(Object.keys(EVENT_LABELS).filter((type) => !constants.includes(type) && !DERIVED.includes(type))).toEqual([]);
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
