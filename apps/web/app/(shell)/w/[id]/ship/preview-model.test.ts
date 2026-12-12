import { describe, expect, it } from "vitest";
import { describeHostname, type HostnameRequest } from "../settings/release-model";
import { commitUrl, describePreviewCheck, describePreviewHostname, dnsAndTls, explainPreviewHostnameRefusal, explainPreviewRefusal, explainPublishRefusal, failureWords, hostLink, HOSTNAME_SETUP_WORDS, mergedCommit, parsePreview, previewHostnameRead, previewRead, previewState, shortBuild, type Preview, type PreviewRelease } from "./preview-model";

// M8 step 11: the preview read, its states and refusals, as the Ship panel says them.

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BUILD_A = `bld_${"1a".repeat(16)}`;
const release = (over: Partial<PreviewRelease> = {}): PreviewRelease => ({ id: `rel_${"0a".repeat(16)}`, task_id: "tsk_a", commit_sha: SHA_A, state: "served", build_id: BUILD_A, storage_warning: false, requested_by: "per_o", requested_at: 1, served_at: Date.UTC(2026, 10, 27, 9), failure_code: null, finished_at: 2, ...over });
const preview = (over: Partial<Preview> = {}): Preview => ({ state: "active", serving: release(), replacement: null, default_host: "p-7f3k2q9m.podster.site", custom_host: null, ...over });

describe("the preview read", () => {
  it("reads each answer by its code, and never takes a failure or an odd shape for no preview", () => {
    expect(previewRead({ ok: true, data: { preview: null } })).toEqual({ kind: "read", preview: null });
    expect(previewRead({ ok: true, data: { preview: preview() } })).toEqual({ kind: "read", preview: preview() });
    expect(previewRead({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "unavailable" });
    expect(previewRead({ ok: false, status: 409, code: "previews_off" })).toEqual({ kind: "off" });
    expect(previewRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "hidden" });
    expect(previewRead({ ok: false, status: 503, code: "standing_unknown" })).toEqual({ kind: "failed" });
    expect(previewRead({ ok: false, status: 0, code: "read_failed" })).toEqual({ kind: "failed" });
    expect(parsePreview({})).toEqual({ kind: "failed" });
    expect(parsePreview({ preview: { ...preview(), state: "serving" } })).toEqual({ kind: "failed" });
    expect(parsePreview({ preview: preview({ serving: release({ build_id: "bld_short" }) }) })).toEqual({ kind: "failed" });
    expect(parsePreview({ preview: preview({ serving: release({ commit_sha: "abc" }) }) })).toEqual({ kind: "failed" });
    expect(parsePreview({ preview: preview({ custom_host: { hostname: "x.example.com", setup_status: "live" as never } }) })).toEqual({ kind: "failed" });
  });

  it("takes the server's merges when present and well formed, and a server without them still reads", () => {
    const merges = { included: [{ task_id: "tsk_a", merge_sha: SHA_A }], excluded: [{ task_id: "tsk_b", merge_sha: SHA_B }] };
    expect(parsePreview({ preview: preview({ serving: release({ merges }) }) })).toEqual({ kind: "read", preview: preview({ serving: release({ merges }) }) });
    expect(parsePreview({ preview: preview() })).toMatchObject({ kind: "read" });
    for (const odd of [null, {}, { included: [], excluded: null }, { included: [{ task_id: "tsk_a", merge_sha: "abc" }], excluded: [] }, { included: [{ merge_sha: SHA_A }], excluded: [] }]) {
      expect(parsePreview({ preview: preview({ serving: release({ merges: odd as never }) }) })).toEqual({ kind: "failed" });
    }
  });
});

describe("the state chip", () => {
  it("says None, Building, Ready, Replacing, Replacement failed, Failed and Deleting from the read alone", () => {
    expect(previewState(null)).toMatchObject({ state: "none", label: "None", meaning: "neutral" });
    expect(previewState(preview({ serving: null, replacement: release({ state: "uploading", build_id: null }) }))).toMatchObject({ state: "building", label: "Building" });
    expect(previewState(preview())).toMatchObject({ state: "ready", label: "Ready", meaning: "done" });
    for (const state of ["queued", "uploading", "uncertain", "live"] as const) expect(previewState(preview({ replacement: release({ state, commit_sha: SHA_B }) })).state).toBe("replacing");
    expect(previewState(preview({ replacement: release({ state: "failed", commit_sha: SHA_B, failure_code: "release_marker_missing" }) }))).toMatchObject({ state: "replacement-failed", label: "Replacement failed", meaning: "failed" });
    expect(previewState(preview({ serving: null, replacement: release({ state: "failed" }) }))).toMatchObject({ state: "first-failed", label: "Failed", meaning: "failed" });
    expect(previewState(preview({ state: "deleting" }))).toMatchObject({ state: "deleting", label: "Deleting" });
  });

  it("is amber only when something failed, the shell's one colour for needing someone", () => {
    const tones = [null, preview(), preview({ replacement: release({ state: "queued" }) }), preview({ state: "deleting" })].map((p) => previewState(p).meaning);
    expect(tones).not.toContain("amber");
  });
});

describe("what the card shows", () => {
  it("shortens a build to bld_ and 8 characters, and says failures in words, or as a code only when it is one", () => {
    expect(shortBuild(BUILD_A)).toBe("bld_1a1a1a1a");
    expect(failureWords("release_marker_missing")).toMatch(/didn't answer on the preview host/);
    expect(failureWords("some_new_code")).toBe("reason code some_new_code");
    expect(failureWords("<b>no</b>")).toBe("Podster didn't say why");
    expect(failureWords(null)).toBe("Podster didn't say why");
  });

  it("links a host only when it is a plain DNS name, and a commit only in a well-formed repository", () => {
    expect(hostLink("p-7f3k2q9m.podster.site")).toBe("https://p-7f3k2q9m.podster.site/");
    for (const bad of [null, "javascript:alert(1)", "evil.example/x", "a b.example", "localhost", "EVIL.example", "x.example:8080"]) expect(hostLink(bad)).toBeNull();
    expect(commitUrl("podsterdev/hello", SHA_A)).toBe(`https://github.com/podsterdev/hello/commit/${SHA_A}`);
    expect(commitUrl("not a repo", SHA_A)).toBeNull();
    expect(commitUrl(null, SHA_A)).toBeNull();
    expect(commitUrl("podsterdev/hello", "abc")).toBeNull();
  });

  it("offers a task's commit only once Podster's merge succeeded with one", () => {
    expect(mergedCommit({ change: { merge_state: "succeeded", merge_sha: SHA_A } })).toBe(SHA_A);
    expect(mergedCommit({ change: { merge_state: "requested", merge_sha: null } })).toBeNull();
    expect(mergedCommit({ change: { merge_state: "succeeded", merge_sha: "abc" } })).toBeNull();
    expect(mergedCommit({ change: null })).toBeNull();
    expect(mergedCommit({})).toBeNull();
  });
});

describe("refusals, each saying nothing changed", () => {
  it.each([
    ["not_allowed", /owner and admins, as people/],
    ["previews_off", /switched off/],
    ["preview_in_flight", /still being made/],
    ["preview_limit", /15 of its 20 asks for a day, where previews stop\. The last 5 are kept for releases and rollbacks/],
    ["commit_not_releasable", /merge confirmed/],
    ["reviewer_rule_changed", /review rule changed/],
    ["release_off", /Release is off in this workroom, and a preview is made through release\. The owner or an admin switches it on in Settings → Code and releases\./],
    ["workspace_archived", /archived/],
    ["standing_unknown", /couldn't check/],
    ["access_revoked", /place in this workroom has ended/],
    ["workspace_not_found", /isn't there, or you can no longer see it/],
    ["requester_lost_authority", /no longer hold what this needs/],
  ])("preview %s", (code, words) => {
    expect(explainPreviewRefusal(code, 409)).toMatch(words);
    expect(explainPreviewRefusal(code, 409)).toMatch(/Nothing changed\./);
  });

  it.each([
    ["release_needs_public_room", /Only a public workroom can publish/],
    ["grant_required", /deployment grant/],
    ["preview_not_served", /never reached the preview/],
    ["preview_build_missing", /didn't record a build/],
    ["preview_commit_mismatch", /isn't the one asked for/],
    ["release_pending", /already waiting/],
    ["release_candidate_stale", /isn't the newest build any more/],
    ["release_would_discard_live", /doesn't include what customers have now/],
    ["release_branch_unverified", /couldn't check the release branch on GitHub/],
    ["release_branch_unexpected", /isn't where Podster left it/],
    ["release_limit", /20 asks/],
    ["preview_in_flight", /still being made/],
    ["access_revoked", /place in this workroom has ended/],
    ["workspace_not_found", /isn't there, or you can no longer see it/],
    ["requester_lost_authority", /no longer hold release authority/],
  ])("publish %s", (code, words) => {
    expect(explainPublishRefusal(code, 409)).toMatch(words);
    expect(explainPublishRefusal(code, 409)).toMatch(/Nothing (new )?was asked for\.$/);
  });
});

// M8 step 10: the preview's custom hostname, as `getPreviewHostname` answers its owner and admins, and its refusals.
const hostRequest = (over: Partial<HostnameRequest> = {}): HostnameRequest => ({
  id: "hr_1",
  hostname: "preview.example.com",
  state: "pending",
  setup_status: "proof_pending",
  challenge_name: "_podster-challenge.preview.example.com",
  challenge_value: "c2b1f0e9d8",
  cname_target: "fallback.apps.example",
  requested_by: "per_o",
  requested_at: 1,
  expires_at: 2,
  end_reason: null,
  checked_at: null,
  next_check_at: null,
  provider_status: null,
  ...over,
});

describe("the preview hostname read", () => {
  it("reads each answer by its code: a refusal is read-only, and a failure or odd shape is never none", () => {
    expect(previewHostnameRead({ ok: true, data: { request: null } })).toEqual({ kind: "read", request: null });
    expect(previewHostnameRead({ ok: true, data: { request: hostRequest() } })).toEqual({ kind: "read", request: hostRequest() });
    expect(previewHostnameRead({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "unavailable" });
    expect(previewHostnameRead({ ok: false, status: 409, code: "previews_off" })).toEqual({ kind: "off" });
    expect(previewHostnameRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "refused" });
    expect(previewHostnameRead({ ok: false, status: 403, code: "not_a_participant" })).toEqual({ kind: "refused" });
    for (const failure of [{ status: 404, code: "workspace_not_found" }, { status: 403, code: "access_revoked" }, { status: 0, code: "read_failed" }, { status: 503, code: "standing_unknown" }])
      expect(previewHostnameRead({ ok: false, ...failure })).toEqual({ kind: "failed" });
    for (const body of [{}, { request: "x" }, { request: { ...hostRequest(), state: "live" } }, { request: { ...hostRequest(), setup_status: "live" } }, { request: { ...hostRequest(), challenge_value: 1 } }])
      expect(previewHostnameRead({ ok: true, data: body })).toEqual({ kind: "failed" });
  });

  it("says DNS proof and TLS apart, only for a request that holds or waits for the name", () => {
    expect(dnsAndTls(hostRequest())).toEqual({ dns: "waiting", tls: "waiting" });
    expect(dnsAndTls(hostRequest({ state: "claimed", setup_status: "provider_pending" }))).toEqual({ dns: "proved", tls: "waiting" });
    expect(dnsAndTls(hostRequest({ state: "claimed", setup_status: "active" }))).toEqual({ dns: "proved", tls: "active" });
    expect(dnsAndTls(hostRequest({ state: "ending", setup_status: "ended" }))).toBeNull();
    expect(dnsAndTls(hostRequest({ state: "refused", setup_status: "failed" }))).toBeNull();
  });

  it("speaks of the preview, not the app, once the name is active or being removed", () => {
    const active = describePreviewHostname(hostRequest({ state: "claimed", setup_status: "active" }));
    expect(active).toMatchObject({ label: "Active", meaning: "done" });
    expect(active.text).toMatch(/preview answers here/);
    expect(active.text).not.toMatch(/app/);
    expect(describePreviewHostname(hostRequest({ state: "ending" })).text).toMatch(/one preview hostname/);
    expect(describePreviewHostname(hostRequest()).label).toBe("Waiting for DNS");
    const check = describePreviewCheck(hostRequest({ state: "claimed", setup_status: "active" }), "provider_pending");
    expect(check.text).toBe("Cloudflare reports the name active. The preview answers here, to people with access to this room.");
    expect(describePreviewCheck(hostRequest()).notFound).toBe(true);
  });

  it("explains each refusal of its commands plainly, saying nothing changed", () => {
    const cases: Record<string, RegExp> = {
      not_allowed: /Only this workroom's owner and admins, as people, can change its preview hostname/,
      not_a_participant: /Only this workroom's owner and admins/,
      preview_none: /no preview yet/,
      previews_off: /Previews are switched off/,
      hostname_unavailable: /app's own domain/,
      hostname_limit: /already has its one preview hostname/,
      release_off: /Release is off in this workroom/,
      workspace_archived: /archived.*Disconnecting still works/,
      app_suspended: /suspended this workroom's app/,
      hostname_suspended: /suspended that name/,
      hostname_check_too_soon: /less than 30 seconds ago/,
      hostname_not_pending: /isn't waiting for proof/,
      standing_unknown: /couldn't check/,
    };
    for (const [code, words] of Object.entries(cases)) {
      const said = explainPreviewHostnameRefusal(code, 409);
      expect(said).toMatch(words);
      expect(said).toMatch(/Nothing changed\./);
      expect(said).not.toMatch(/switched on\./);
    }
    // Never "release_needs_public_room": a private room may have one (decision 251). Any other code still reads plainly.
    expect(explainPreviewHostnameRefusal("hostname_reserved")).toMatch(/Podster's own domains/);
  });
});

describe("a hostname's badge and its viewer line", () => {
  it("agree for each setup status, on the app's card and the preview's", () => {
    const cases: [Partial<HostnameRequest>, keyof typeof HOSTNAME_SETUP_WORDS, string][] = [
      [{ state: "pending", setup_status: "proof_pending" }, "proof_pending", "Waiting for DNS"],
      [{ state: "claimed", setup_status: "provider_pending" }, "provider_pending", "Waiting for HTTPS"],
      [{ state: "claimed", setup_status: "active" }, "active", "Active"],
    ];
    for (const [over, setup, badge] of cases) {
      for (const describe of [describeHostname, describePreviewHostname]) expect(describe(hostRequest(over)).label).toBe(badge);
      expect(HOSTNAME_SETUP_WORDS[setup].toLowerCase()).toContain(badge.toLowerCase());
    }
  });
});
