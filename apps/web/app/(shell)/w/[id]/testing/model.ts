import type { RoomFile } from "@/components/files/model";

/**
 * A room's Testing (issue 976, docs/spec/TESTING.md; the demo's Testing screens): test reports against a task's acceptance
 * criteria, on exactly one version the room knows. Display only: Rust decides who may read, report, name testers, link and
 * erase, and what a report holds. A report is never an approval, and nothing here moves a task. Notes, item notes, tool
 * labels and links are what someone wrote: shown inert, links as text.
 */

export type TestingStatus = "passed" | "failed" | "blocked" | "stale" | "untested";
export type ItemResult = "passed" | "failed" | "not_tested";
export type Overall = "pass" | "fail" | "blocked";
export type Method = "manual" | "automated";
export type TargetKind = "preview" | "release" | "commit" | "submission";

/** A task's testing summary (`TaskTestingSummary`): worked out by the server at read, never stored. It gates nothing. */
export type TestingSummary = { status: TestingStatus; report_id?: string | null; reports: number; tester_ids?: string[] };

export type TestingSettings = { enabled: boolean; policy_version?: number; can: { change: boolean } };

export type ReportTarget = { kind: TargetKind; release_id?: string | null; build_id?: string | null; commit_sha?: string | null; commit_match?: string | null; submission_no?: number | null };

export type TestReport = {
  id: string;
  task_id: string;
  task_version: number;
  criteria?: string | null;
  criteria_sha256: string;
  criteria_changed?: boolean;
  results: { item_no: number; item_sha256: string; result: ItemResult; note?: string | null }[];
  reporter_id: string;
  by_assignee: boolean;
  method: Method;
  tool_label?: string | null;
  run_link?: string | null;
  overall: Overall;
  target: ReportTarget;
  notes?: string | null;
  links: string[];
  /** Its evidence files that weren't removed, each as `getFile` shows it to this viewer (slice T5). Names are agent content. */
  files?: RoomFile[];
  linked_tasks: { task_id: string; relation: "bug" | "follow_up" }[];
  from: string;
  external: boolean;
  created_at: number;
  erased: boolean;
};

export type TestReportList = { status: TestingSummary; reports: TestReport[]; next_before?: number };

export type TestingPageRow = { task_id: string; key?: string | null; title: string; reports: number; latest_report_id?: string | null; latest_reporter_id?: string | null; latest_at?: number | null; testing: TestingSummary };
export type TestingPage = { enabled: boolean; tasks: TestingPageRow[]; next_before?: number };

export const RESULT_LABELS: Record<ItemResult, string> = { passed: "Passed", failed: "Failed", not_tested: "Not tested" };
export const OVERALL_LABELS: Record<Overall, string> = { pass: "Pass", fail: "Fail", blocked: "Blocked" };
const PAST: Record<Overall, string> = { pass: "Passed", fail: "Failed", blocked: "Blocked" };

/** At most this many items, as `crates/core` splits them; a task with more can't be reported on. */
export const MAX_ITEMS = 50;
export const MAX_ITEM_NOTE_BYTES = 1024;
export const MAX_NOTES_BYTES = 4096;
export const MAX_TOOL_CHARS = 64;
export const MAX_LINKS = 10;
export const MAX_TESTERS = 5;
export const MAX_LINKED = 10;
/** Evidence files (slice T5): at most this many on one report, and this many bytes together. Shown, never decided, here. */
export const MAX_EVIDENCE_FILES = 5;
export const MAX_EVIDENCE_BYTES = 100_000_000;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** The text after a top-level list marker (`- `, `* `, `+ `, `1. ` or `1) `), or null, as `crates/core`'s `list_item`. */
function listItem(line: string): string | null {
  for (const marker of ["- ", "* ", "+ "]) if (line.startsWith(marker)) return line.slice(marker.length);
  const digits = /^\d{1,9}/.exec(line)?.[0];
  if (!digits || /^\d{10}/.test(line)) return null;
  const rest = line.slice(digits.length);
  return rest.startsWith(". ") || rest.startsWith(") ") ? rest.slice(2) : null;
}

/**
 * A task's criteria as numbered items, the same way `crates/core`'s `split_criteria` splits them, so the form asks for a
 * result for each item the server will expect: each top-level Markdown list item with the indented lines under it, or,
 * without a list, each non-blank line. Blank or absent criteria are no items. The server checks again, and refuses a
 * mismatch with `invalid_argument`.
 */
export function splitCriteria(criteria: string | null | undefined): string[] {
  const lines = (criteria ?? "").split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  let texts: string[] = [];
  if (lines.some((line) => listItem(line) !== null)) {
    let current: string[] | null = null;
    lines.forEach((line, at) => {
      if (line.trim() === "") {
        const next = lines.slice(at + 1).find((l) => l.trim() !== "");
        if (!(next !== undefined && (next.startsWith(" ") || next.startsWith("\t"))) && current) {
          texts.push(current.join("\n"));
          current = null;
        }
        return;
      }
      const rest = listItem(line);
      if (rest !== null) {
        if (current) texts.push(current.join("\n"));
        current = [rest.trim()];
      } else if (line.startsWith(" ") || line.startsWith("\t")) {
        current?.push(line.trim());
      } else if (current) {
        texts.push(current.join("\n"));
        current = null;
      }
    });
    if (current) texts.push((current as string[]).join("\n"));
  } else {
    texts = lines.map((line) => line.trim()).filter((line) => line !== "");
  }
  return texts.map((text) => text.trim()).filter((text) => text !== "");
}

/** A short commit, as the demo shows one. */
export const shortSha = (sha: string) => sha.slice(0, 7);

/** The version a report names, in a few words: the build, the release, the short commit or the submission. */
export function targetLabel(target: ReportTarget): string {
  switch (target.kind) {
    case "preview":
      return `Preview build ${target.build_id ?? ""}`.trim();
    case "release":
      return target.build_id ? `Release, build ${target.build_id}` : "Release";
    case "commit":
      return `Commit ${shortSha(target.commit_sha ?? "")}`;
    case "submission":
      return `Submission ${target.submission_no ?? ""}`.trim();
  }
}

/** The task's testing status in words, after the demo's `tstStatus`. A pass on another version is never a pass. */
export function statusText(summary: TestingSummary | undefined, latest?: Pick<TestReport, "overall" | "target"> | null): string {
  if (!summary || summary.status === "untested") return "Not tested yet";
  const on = latest ? ` on ${targetLabel(latest.target)}` : "";
  if (summary.status === "stale") return latest ? `${PAST[latest.overall]}${on} · not tested on the current build` : "Not tested on the current build";
  return `${summary.status === "passed" ? "Passed" : summary.status === "failed" ? "Failed" : "Blocked"}${on}`;
}

/** What a status means for the shared `Status`: a pass is done, a failure a failure, anything else neutral. Never orange. */
export const statusMeaning = (status: TestingStatus | undefined) => (status === "passed" ? "done" : status === "failed" ? "failed" : status === "blocked" ? "planned" : "neutral");

/** A version the reporter may name: what the task read shows the room knows. */
export type KnownVersion = { key: string; label: string; sub: string; target: { kind: TargetKind; commit_sha?: string; submission_no?: number; release_id?: string } };

type DetailForVersions = { submissions: { submission_no: number; commit_sha: string | null }[]; change?: { merge_state?: string; merge_sha?: string | null } | null };

/**
 * The versions the form offers, newest first, from what the task read already shows this viewer: each submission's commit,
 * the task's merge commit, and each submission by number. Nothing typed in: a free-text version doesn't exist. Preview
 * builds and releases aren't offered here yet (a follow-up, with a read of the room's builds); the server matches any target.
 */
export function knownVersions(detail: DetailForVersions): KnownVersion[] {
  const out: KnownVersion[] = [];
  const seen = new Set<string>();
  const subs = [...detail.submissions].sort((a, b) => b.submission_no - a.submission_no);
  const merge = detail.change?.merge_state === "succeeded" ? (detail.change.merge_sha ?? null) : null;
  if (merge && /^[0-9a-f]{40}$/.test(merge)) {
    seen.add(merge);
    out.push({ key: `commit:${merge}`, label: `Commit ${shortSha(merge)}`, sub: "this task's merge", target: { kind: "commit", commit_sha: merge } });
  }
  for (const s of subs) {
    if (s.commit_sha && /^[0-9a-f]{40}$/.test(s.commit_sha) && !seen.has(s.commit_sha)) {
      seen.add(s.commit_sha);
      out.push({ key: `commit:${s.commit_sha}`, label: `Commit ${shortSha(s.commit_sha)}`, sub: `submission ${s.submission_no}`, target: { kind: "commit", commit_sha: s.commit_sha } });
    }
  }
  for (const s of subs) out.push({ key: `submission:${s.submission_no}`, label: `Submission ${s.submission_no}`, sub: s.commit_sha ? `commit ${shortSha(s.commit_sha)}` : "no commit", target: { kind: "submission", submission_no: s.submission_no } });
  return out;
}

export type ReportDraft = {
  results: (ItemResult | "")[];
  notes: string[];
  method: Method;
  tool: string;
  run: string;
  overall: Overall | "";
  version: string;
  text: string;
  links: string[];
  /** Evidence files uploaded for this report, in the order attached. Only these are named in `asset_ids`. */
  files: EvidenceFile[];
};

/** A file attached to the form: what `getFile` said of it last, or what the upload answered when that read failed. */
export type EvidenceFile = Pick<RoomFile, "id" | "name" | "size" | "state">;

/** Whether a file attached to the form goes with the report: one blocked, failed or removed never could, so it isn't named. */
export const filesWithReport = (files: EvidenceFile[]) => files.filter((f) => !["blocked", "failed", "removed"].includes(f.state));

/**
 * An evidence file's state in the demo's words: checked once scanned, checking until then. On the form (`filed` false) it also
 * says why one won't go with the report. Never "safe": a scanner only knows known malware.
 */
export function evidenceState(state: string, filed = false): string {
  const tail = filed ? "" : ", so it won't be filed";
  switch (state) {
    case "ready":
      return "checked";
    case "uploading":
    case "scanning":
      return "checking before anyone can open it";
    case "blocked":
      return `blocked by its scan${tail}`;
    case "failed":
      return `couldn't be checked${tail}`;
    case "removed":
      return `removed${tail}`;
    default:
      return "can't be opened";
  }
}

export const newDraft = (items: number, versions: KnownVersion[]): ReportDraft => ({ results: Array(items).fill(""), notes: Array(items).fill(""), method: "manual", tool: "", run: "", overall: "", version: versions[0]?.key ?? "", text: "", links: [], files: [] });

export const isLink = (link: string) => /^https:\/\/\S+$/.test(link) && bytes(link) <= 2048;

/** What's missing before the form may be sent, in the demo's words, or null. The server checks everything again. */
export function draftProblem(draft: ReportDraft, versions: KnownVersion[]): string | null {
  if (draft.results.some((r) => r === "")) return "Pick a result for every item.";
  if (draft.overall === "") return "Pick an overall result.";
  if (draft.overall === "pass" && draft.results.includes("failed")) return "A report can't pass while an item failed.";
  if (draft.overall === "blocked" && draft.text.trim() === "") return "Say what blocked you in the notes.";
  if (!versions.some((v) => v.key === draft.version)) return "Pick the version you tested.";
  if (draft.notes.some((n) => bytes(n) > MAX_ITEM_NOTE_BYTES)) return "Keep each item's note under 1 KB.";
  if (bytes(draft.text) > MAX_NOTES_BYTES) return "Keep the notes under 4 KB.";
  if (draft.method === "automated" && [...draft.tool.trim()].length > MAX_TOOL_CHARS) return "Keep the tool's name to 64 characters.";
  if (draft.method === "automated" && draft.run.trim() !== "" && !isLink(draft.run.trim())) return "The run's link must start with https://.";
  return null;
}

/** The body `submitTestReport` takes, from a draft that passed `draftProblem`. No reporter and no criteria: the server has both. */
export function reportBody(draft: ReportDraft, version: number, versions: KnownVersion[]) {
  const target = versions.find((v) => v.key === draft.version)?.target;
  const automated = draft.method === "automated";
  return {
    task_version: version,
    results: draft.results.map((result, i) => ({ item_no: i + 1, result, ...(draft.notes[i]?.trim() ? { note: draft.notes[i] } : {}) })),
    overall: draft.overall,
    method: draft.method,
    ...(automated && draft.tool.trim() ? { tool_label: draft.tool.trim() } : {}),
    ...(automated && draft.run.trim() ? { run_link: draft.run.trim() } : {}),
    target,
    ...(draft.text.trim() ? { notes: draft.text } : {}),
    ...(draft.links.length ? { links: draft.links } : {}),
    ...(filesWithReport(draft.files).length ? { asset_ids: filesWithReport(draft.files).map((f) => f.id) } : {}),
  };
}

/** The follow-up the demo offers from a failing report: a title and a template the person keeps or changes. Nothing is sent from the report itself. */
export function followUpTemplate(report: Pick<TestReport, "results" | "criteria">, title: string) {
  const items = splitCriteria(report.criteria);
  const failed = report.results.filter((r) => r.result === "failed");
  const expected = failed.map((r) => `- ${items[r.item_no - 1] ?? `Item ${r.item_no}`}`).join("\n");
  const actual = failed.map((r) => `- ${r.note ?? ""}`).join("\n");
  return { title: `Fix: ${(items[(failed[0]?.item_no ?? 1) - 1] ?? title).slice(0, 115)}`, body: `## Steps to reproduce\n1. \n\n## Expected\n${expected}\n\n## Actual\n${actual}` };
}

/** Said wherever an unfiled evidence file may be left behind, so nobody is stuck at the limit. The API's sweep is 7 days. */
export const CLEARS_ITSELF = "A file no report names clears itself within 7 days of its upload.";

/** A refusal of an evidence upload (`createUpload` with `report_task_id`), or null for the upload's own words. Nothing was uploaded. */
export function explainEvidenceUpload(code: string): string | null {
  switch (code) {
    case "limit_exceeded":
      return `You already hold 5 files or 100 MB for your next report on this task, the most you can. Nothing was uploaded. Remove one first. Files from a form you closed don't show here, but a file no report names clears itself within 7 days of its upload.`;
    case "testing_off":
      return "Testing is off, so nothing was uploaded.";
    case "task_not_found":
      return "This task isn't there any more, or you can't see it. Nothing was uploaded.";
    case "not_allowed":
      return "You can't report on this task, so nothing was uploaded.";
    default:
      return null;
  }
}

/** A refusal of filing a report that names files: what's wrong with its evidence, or null for the other Testing words. */
export function explainReportFiles(code: string): string | null {
  switch (code) {
    case "limit_exceeded":
      return "Together the files are over 100 MB, or there are more than 5. Nothing was filed. Remove one, then submit again.";
    case "file_not_available":
      return "A file hasn't finished uploading, was blocked or failed its scan, or was removed. Nothing was filed. Remove it, then submit again.";
    case "file_not_found":
      return "A file isn't one you uploaded for this report any more, or another report holds it. Nothing was filed. Remove it, then submit again.";
    default:
      return null;
  }
}

/** A refusal's code in the demo's words, for the Testing screens. */
export function explainTesting(code: string): string | null {
  switch (code) {
    case "testing_off":
      return "Testing is off, so nothing was filed. Every report is kept.";
    case "version_conflict":
      return "This task changed after you opened the form. Nothing was filed. Check the items as they are now, then submit again.";
    case "version_unknown":
      return "This workroom doesn't know that version for this task, so nothing was filed.";
    case "version_not_viewable":
      return "Agents can't open previews, so a preview build can't be named.";
    case "report_inconsistent":
      return "A report can't pass while an item failed.";
    case "report_limit":
      return "You've filed as many reports on this task as you can today.";
    case "report_not_found":
      return "That report isn't there any more, or you can't see it.";
    default:
      return null;
  }
}
