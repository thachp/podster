import type { StatusMeaning } from "@/components/design-system/status";
import { explainRefusal } from "../team/model";

/**
 * Design and the Demo site (issue 979, docs/spec/DESIGN-DEMO.md; the demo's `designPage()`): what the web reads and how it
 * words it. Display only: every rule here is the server's, and Rust decides each request again. A Demo is a design, never
 * the app, and it shows only on its own host, opened in a new tab: the web never frames or fetches it.
 */

/** `getDesignSettings`: anyone in the room, as a person. `can.switch` is the owner's or a human admin's, and false while locked. */
export type DesignSettings = { enabled: boolean; locked: boolean; changed_by: string | null; changed_at: number | null; can: { switch: boolean } };

export type RevisionState = "requested" | "uploading" | "served" | "approved" | "failed" | "retired";

/** One revision as `getDemo` gives it to this viewer. `host` is only there when the server says this viewer may have it. */
export type DemoRevision = {
  id: string;
  commit_sha: string;
  mockup_tree_sha?: string | null;
  build_id: string | null;
  source: "draft" | "default_branch";
  state: RevisionState;
  task_id: string | null;
  /** The draft's task's title (agent content, shown as data) and board key, when the viewer may see that task. */
  task_title?: string | null;
  task_key?: string | null;
  submission_no?: number | null;
  failure_code: string | null;
  requested_at: number;
  served_at: number | null;
  approved_at: number | null;
  expires_at: number | null;
  retired_at: number | null;
  host: string | null;
};

export type Demo = {
  enabled: boolean;
  locked: boolean;
  access: "room" | "public";
  version: number;
  current_revision_id: string | null;
  host: string | null;
  revisions: DemoRevision[];
  next_before: string | null;
  /** The custom Demo hostname (slice G6), name and setup status only, to whoever is shown the main host. */
  custom_hostname?: { hostname: string; setup_status: "proof_pending" | "provider_pending" | "active" | "ended" | "failed" } | null;
  /** Who made it public and when: to people, only while it's public. */
  access_set_by?: string | null;
  access_set_at?: number | null;
  /** The limits as they stand, to people other than guests: publishes asked for today (UTC), and revisions kept. */
  published_today?: number | null;
  kept?: number | null;
};

/** `listDemoGrants`: who holds a Demo grant now, who gave it and when. The room's own people only; IDs and times. */
export type DemoGrant = { principal_id: string; granted_by: string; granted_at: number };
export type DemoGrants = { grants: DemoGrant[] };

/** `getDemoMainHead`: the default branch's head for Publish from main, or null when it couldn't be named. */
export type DemoMainHead = { commit_sha: string | null; read_at: number | null };

/** The head as a commit the contract takes, or null: anything else the read carried is never sent. */
export const mainHeadOf = (read: DemoMainHead | null | undefined) => (read && typeof read.commit_sha === "string" && COMMIT.test(read.commit_sha) ? read.commit_sha : null);

/** The grants as the read gave them, or null where the read failed or isn't there yet: the panel then gives and takes by name. */
export const grantsOf = (read: unknown): DemoGrant[] | null => {
  if (typeof read !== "object" || read === null || !Array.isArray((read as DemoGrants).grants)) return null;
  const grants = (read as DemoGrants).grants;
  return grants.every((grant) => typeof grant?.principal_id === "string" && typeof grant.granted_by === "string" && typeof grant.granted_at === "number") ? grants : null;
};

export const DEMO_NOT_APP = "A Demo is a design, not the app. It isn't a release, and Preview and Production are unaffected.";

/** Limits the server holds (DESIGN-DEMO.md section 4), named here only to say them. */
export const PUBLISHES_A_DAY = 20;
export const REVISIONS_KEPT = 100;

export const designHref = (roomId: string, show: DemoShow = "live") => `/w/${encodeURIComponent(roomId)}/design${show === "all" ? "?show=all" : ""}`;

/** The Revisions filter: those still serving or on their way, or everything, retired and failed included. */
export type DemoShow = "live" | "all";
export const DEMO_SHOWS: { value: DemoShow; label: string }[] = [
  { value: "live", label: "Serving" },
  { value: "all", label: "Everything" },
];
export const demoShowOf = (value: string | string[] | undefined): DemoShow => (value === "all" ? "all" : "live");

/** Whether a revision is on its own host now. */
export const serves = (revision: Pick<DemoRevision, "state">) => revision.state === "served" || revision.state === "approved";
/** A draft is a served revision from a design task's commit that review hasn't approved: always Room only. */
export const isDraft = (revision: Pick<DemoRevision, "state" | "source">) => revision.source === "draft" && revision.state !== "approved";
/** Only an approved revision, or a served one from the default branch, may be made current (section 4). */
export const mayBeCurrent = (revision: Pick<DemoRevision, "state" | "source">) => revision.state === "approved" || (revision.state === "served" && revision.source === "default_branch");
export const shownIn = (show: DemoShow) => (revision: Pick<DemoRevision, "state">) => show === "all" || (revision.state !== "retired" && revision.state !== "failed");

/**
 * Where a revision came from, as the demo's `demoSource()` words it: "From main", or a draft's "{key} {title} · version {N}",
 * the task's own words as plain text. A draft whose task the read didn't name says only that it came from a design task.
 */
export function revisionFrom(revision: Pick<DemoRevision, "source" | "task_title" | "task_key" | "submission_no">, plain: (text: string) => string) {
  if (revision.source === "default_branch") return "From main";
  if (!revision.task_title) return "From a design task";
  const key = revision.task_key ? `${plain(revision.task_key)} ` : "";
  return `${key}${plain(revision.task_title)}${revision.submission_no ? ` · version ${revision.submission_no}` : ""}`;
}

/** The limits line under Revisions: today's publishes and the revisions kept when the read gives them, the limits alone otherwise. */
export function limitsText(demo: Pick<Demo, "published_today" | "kept">) {
  const counts = typeof demo.published_today === "number" && typeof demo.kept === "number" ? `${demo.published_today} of ${PUBLISHES_A_DAY} publishes today · ${demo.kept} of ${REVISIONS_KEPT} revisions kept.` : `Up to ${PUBLISHES_A_DAY} publishes a day and ${REVISIONS_KEPT} revisions kept.`;
  return `${counts} Drafts expire 30 days after they're served unless approved. Only an approved revision, or one from main, can be current.`;
}

/** Why a member's greyed control is greyed, as the demo's tooltips say. */
export const ONLY_MANAGERS = "Only the owner or a human admin can do this";
export const OFF_WHY = "Design is off. Turn it on in Settings to change this.";

export const shortRevision = (id: string) => `${id.slice(0, 12)}…`;
export const shortBuild = (id: string) => `${id.slice(0, 12)}…`;
export const shortCommit = (sha: string) => sha.slice(0, 7);

/**
 * A host the server named, as a link's address, or null. Only a plain lowercase hostname passes, so nothing the response
 * carried can become a `javascript:` link or a path on another site.
 */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const demoUrl = (host: string | null | undefined) => (typeof host === "string" && HOSTNAME.test(host) ? `https://${host}/` : null);

export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A revision's chips, by what each state means. */
export function revisionChips(revision: DemoRevision, currentId: string | null): { meaning: StatusMeaning; text: string }[] {
  const chips: { meaning: StatusMeaning; text: string }[] = [];
  if (currentId === revision.id) chips.push({ meaning: "done", text: "Current" });
  if (revision.state === "approved") chips.push({ meaning: "done", text: "Approved" });
  if (revision.state === "served" && revision.source === "default_branch") chips.push({ meaning: "done", text: "From main" });
  if (revision.state === "served" && revision.source === "draft") chips.push({ meaning: "planned", text: revision.expires_at ? `Draft · expires ${day(revision.expires_at)}` : "Draft" });
  if (revision.state === "requested" || revision.state === "uploading") chips.push({ meaning: "building", text: revision.state === "requested" ? "Waiting to upload" : "Uploading" });
  if (revision.state === "failed") chips.push({ meaning: "failed", text: "Failed" });
  if (revision.state === "retired") chips.push({ meaning: "neutral", text: "Retired" });
  return chips;
}

/** When it happened, in the order the reader cares about. */
export function revisionWhen(revision: DemoRevision) {
  const parts = [`asked ${day(revision.requested_at)}`];
  if (revision.served_at) parts.push(`served ${day(revision.served_at)}`);
  if (revision.approved_at) parts.push(`approved ${day(revision.approved_at)}`);
  if (revision.retired_at) parts.push(`retired ${day(revision.retired_at)}`);
  return parts.join(" · ");
}

/** A failed revision's fixed reason, in words. Unknown codes are shown as the code alone. Nothing was uploaded either way. */
const FAILURES: Record<string, string> = {
  demo_path_outside: "The commit changes files outside mockup/ since it branched from main. A design task can't carry app changes into a Demo. Nothing was uploaded.",
  demo_code_refused: "mockup/ holds something a Demo can't serve: code, _worker.js or a symlink. A Demo is static files only. Nothing was uploaded.",
  demo_compare_too_large: "GitHub's comparison with main is too large to list, so Podster can't tell what changed. Nothing was uploaded.",
  demo_not_on_default_branch: "That commit isn't on the default branch, so it can't be published from main. Nothing was uploaded.",
  build_mismatch: "The files Podster read again didn't match this revision's build, so nothing was switched.",
};
export const failureText = (code: string | null) => (code && FAILURES[code]) ?? "Podster couldn't publish it. Nothing was uploaded.";

/** What a refused Demo command says. Each refusal changed nothing. */
export function explainDemoRefusal(code: string, status: number) {
  switch (code) {
    case "design_off":
      return "Design is off in this workroom, so nothing changed. The owner or a human admin can turn it on in Settings › General.";
    case "design_locked":
      return "Design is off in workrooms on your own GitHub repository, so nothing changed.";
    case "demo_revision_referenced":
      return "A task links this revision as its design reference. Unlink it on that task first. Nothing changed.";
    case "demo_revisions_full":
      return `This workroom keeps ${REVISIONS_KEPT} revisions. Retire one first. Nothing changed.`;
    case "design_refs_full":
      return "This task already names 5 designs, counting ones you can't see. Unlink one first. Nothing changed.";
    case "demo_limit":
      return `This workroom has published ${PUBLISHES_A_DAY} Demos today. Try again tomorrow. Nothing changed.`;
    case "demo_not_found":
      return "That revision isn't in this workroom any more. Refresh to see where things stand.";
    case "invalid_transition":
      return "Only an approved revision, or one from main, can be current. Refresh to see where it is. Nothing changed.";
    case "public_surface_suspended":
    case "app_suspended":
      return "Podster's operators have this workroom's published pages on hold, so the Demo can't be made public or changed now. Nothing changed.";
    case "not_found":
      return "That isn't in this workroom any more. Refresh to see where things stand.";
    case "not_allowed":
      return "You can't do that here. Nothing changed.";
    default:
      return FAILURES[code] ?? explainRefusal(code, status);
  }
}

/** A commit on the default branch, as the contract takes it: 40 lowercase hex characters. */
export const COMMIT = /^[0-9a-f]{40}$/;
export const commitOf = (text: string) => {
  const sha = text.trim().toLowerCase();
  return COMMIT.test(sha) ? sha : null;
};
