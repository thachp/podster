import { afterEach, describe, expect, it } from "vitest";
import { callbackOutcome, dropReturn, explainLinkRefusal, isGithubInstallUrl, keepReturn, linkRefusedHref, outcomeNotice, refusalLine, returnHref, sizeText, takeReturn, upstreamOffer, upstreamRepositories } from "./upstream-model";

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

describe("upstreamRepositories", () => {
  const good = { id: 11, full_name: "acme/site", visibility: "public", default_branch: "main", size_kb: 10, archived: false, fork: false, pickable: true, refusal: null };
  it("keeps entries of the contract's shape and drops the rest, so one bad entry can't break the search", () => {
    const list = upstreamRepositories({ installation_id: 7, truncated: false, repositories: [good, { ...good, id: 12, full_name: 5 }, { ...good, id: 13, full_name: null }, { ...good, id: 0 }, { ...good, id: 14, default_branch: {} }, { ...good, id: 15, visibility: "secret" }, { ...good, id: 16, pickable: "yes" }, { ...good, id: 17, refusal: 3 }, null, "acme/x", { ...good, id: 18, refusal: "upstream_archived", pickable: false }] });
    expect(list?.repositories.map((repo) => repo.id)).toEqual([11, 18]);
    expect(list?.truncated).toBe(false);
  });
  it("is null when there's no list at all", () => {
    expect(upstreamRepositories(null)).toBeNull();
    expect(upstreamRepositories({ repositories: "x" })).toBeNull();
    expect(upstreamRepositories("x")).toBeNull();
  });
});

describe("the room to go back to after GitHub", () => {
  afterEach(() => window.sessionStorage.clear());
  it("is given back once, within GitHub's 10 minutes", () => {
    keepReturn("ws_1", 1_000);
    expect(takeReturn(1_000 + 10 * 60 * 1000)).toBe("ws_1");
    expect(takeReturn(1_000)).toBeNull();
  });
  it("is dropped once it's older than that, or dropped by Start a workroom's own trip", () => {
    keepReturn("ws_1", 1_000);
    expect(takeReturn(1_000 + 10 * 60 * 1000 + 1)).toBeNull();
    keepReturn("ws_1", 1_000);
    dropReturn();
    expect(takeReturn(1_000)).toBeNull();
  });
  it("is never anything but a room ID's shape", () => {
    for (const room of ["../../evil", "//evil.example", "ws 1", "", "x".repeat(129)]) {
      window.sessionStorage.setItem("podster-upstream-return", JSON.stringify({ room, at: 1_000 }));
      expect(takeReturn(1_000)).toBeNull();
    }
    window.sessionStorage.setItem("podster-upstream-return", "{not json");
    expect(takeReturn(1_000)).toBeNull();
  });
  it("leads to this site's own pages only", () => {
    expect(returnHref("ws_1", "connected")).toBe("/w/ws_1/settings?section=code&github=connected");
    expect(linkRefusedHref("ws_1")).toBe("/w/ws_1/settings?section=code&repository=link-refused");
  });
});
