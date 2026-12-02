import { describe, expect, it } from "vitest";
import { callbackOutcome, explainLinkRefusal, isGithubInstallUrl, outcomeNotice, refusalLine, sizeText, upstreamOffer } from "./upstream-model";

describe("upstreamOffer", () => {
  it("shows the choice only while the installations read answers", () => {
    expect(upstreamOffer(null)).toEqual({ kind: "hidden" });
    expect(upstreamOffer({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "hidden" });
    expect(upstreamOffer({ ok: false, status: 429, code: "rate_limited" })).toEqual({ kind: "hidden" });
    expect(upstreamOffer({ ok: false, status: 401, code: "upstream_authorization_required" })).toEqual({ kind: "connect" });
    expect(upstreamOffer({ ok: false, status: 503, code: "upstream_unavailable" })).toEqual({ kind: "unavailable" });
    expect(upstreamOffer({ ok: true, data: { installations: [{ id: 7, account_name: "acme" }, { id: 0, account_name: "bad" }] as never, truncated: true } })).toEqual({ kind: "connected", installations: [{ id: 7, account_name: "acme" }], truncated: true });
  });
});

describe("the callback's outcome", () => {
  it("takes only the gateway's four words", () => {
    for (const word of ["connected", "cancelled", "requested", "refused"]) expect(callbackOutcome(word)).toBe(word);
    for (const word of [undefined, "", "Connected", ["connected"], "code=x"]) expect(callbackOutcome(word)).toBeNull();
  });

  it.each([
    ["connected", "Podster can read your repositories now. Pick one."],
    ["cancelled", "Nothing was connected."],
    ["requested", "Your GitHub organization's owner has to approve Podster. Come back once they have."],
    ["refused", "That installation isn't one your GitHub account can use."],
  ] as const)("says %s in section 3's words", (outcome, words) => expect(outcomeNotice(outcome).text).toContain(words));
});

describe("why a repository can't be picked", () => {
  it.each([
    ["private_upstream_not_supported", "Private repositories need a plan Podster doesn't have yet."],
    ["private_upstream_public_room", "A private repository can only be used by a private workroom."],
    ["repository_too_large", "Over the 1 GB size limit."],
    ["upstream_archived", "Archived on GitHub, so it can't be used."],
    ["upstream_is_fork", "A fork already. Use the repository it was forked from."],
  ])("%s", (code, line) => expect(refusalLine(code)).toBe(line));

  it("says nothing for a pickable one, and something plain for a reason it doesn't know", () => {
    expect(refusalLine(null)).toBeNull();
    expect(refusalLine("something_new")).toBe("Can't be used.");
  });
});

describe("the link's refusals", () => {
  it("each says nothing was linked", () => {
    for (const code of ["upstream_authorization_required", "installation_not_yours", "not_found", "upstream_link_unverified", "private_upstream_not_supported", "repository_too_large", "not_delegated", "repository_requests_closed", "repository_request_limit", "not_allowed"]) {
      expect(explainLinkRefusal(code, 403), code).toMatch(/Nothing was linked|Nothing changed/);
    }
    expect(explainLinkRefusal("installation_not_yours", 403)).toContain("That installation isn't one your GitHub account can use.");
  });
});

it("follows only GitHub's own App pages from the install start", () => {
  expect(isGithubInstallUrl("https://github.com/apps/podster/installations/new?state=s")).toBe(true);
  for (const url of ["http://github.com/apps/x", "https://github.com.evil.example/apps/x", "https://github.com/login", "javascript:alert(1)", 5]) expect(isGithubInstallUrl(url)).toBe(false);
});

it("says a size in plain words", () => {
  expect(sizeText(12)).toBe("12 KB");
  expect(sizeText(2048)).toBe("2.0 MB");
  expect(sizeText(2 * 1024 * 1024)).toBe("2.0 GB");
});
