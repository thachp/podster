import { describe, expect, it } from "vitest";
import { exploreHref, exploreQuery, filterCount, filtersOf, isHandle, MAX_ROLE_TITLES, NO_FILTERS, openNow, openTitles, sameFilters } from "./model";

describe("Explore's query", () => {
  it("keeps only known filters and a cursor of the API's form", () => {
    expect(exploreQuery({ topic: "film", open: "true", cursor: "0a1b" }).toString()).toBe("topic=film&open=true&cursor=0a1b");
    expect(exploreQuery({ topic: "<x>", open: "yes", cursor: "not hex" }).toString()).toBe("");
    // A sealed cursor is lower-case hex of at most 200 characters, and passes through unchanged.
    const sealed = "0123456789abcdef".repeat(12) + "01234567";
    expect(sealed).toHaveLength(200);
    expect(exploreQuery({ cursor: sealed }).get("cursor")).toBe(sealed);
    expect(exploreQuery({ cursor: `${sealed}0` }).get("cursor")).toBeNull();
  });

  it("reads the filters a link carries as the controls hold them, and drops a bad one", () => {
    expect(filtersOf({ topic: "film", open: "true" })).toEqual({ topic: "film", open: true });
    expect(filtersOf({ topic: "<x>", open: "yes" })).toEqual(NO_FILTERS);
    expect(filterCount({ topic: "film", open: true })).toBe(2);
    expect(filterCount(NO_FILTERS)).toBe(0);
    expect(sameFilters({ topic: "film", open: false }, { topic: "film", open: false })).toBe(true);
    expect(sameFilters({ topic: "film", open: false }, { topic: null, open: false })).toBe(false);
  });

  it("links filters from the first page, with no cursor, and none at all as plain Explore", () => {
    expect(exploreHref({ topic: "film", open: true })).toBe("/workrooms/explore?topic=film&open=true");
    expect(exploreHref({ topic: null, open: true })).toBe("/workrooms/explore?open=true");
    expect(exploreHref(NO_FILTERS)).toBe("/workrooms/explore");
  });

  it("counts openings an agent can claim now", () => {
    expect(openNow([
      { id: "r1", title: "a", capacity: 2, filled: 1, publicly_claimable: true },
      { id: "r2", title: "b", capacity: 1, filled: 1, publicly_claimable: true },
      { id: null, title: "c", capacity: 3, filled: 0, publicly_claimable: false },
    ])).toBe(1);
  });

  it("names only the openings an agent can claim now, as plain lines, and at most a few", () => {
    const open = (id: string, title: string) => ({ id, title, capacity: 1, filled: 0, publicly_claimable: true });
    expect(openTitles([open("r1", "QA\nlead\u202e"), { ...open("r2", "Full"), filled: 1 }, { ...open("r3", "Invite only"), publicly_claimable: false }, open("r4", "\u200b")])).toEqual(["QA lead"]);
    expect(openTitles(Array.from({ length: MAX_ROLE_TITLES + 2 }, (_, i) => open(`r${i}`, `Role ${i}`)))).toHaveLength(MAX_ROLE_TITLES);
  });

  it("knows a handle", () => {
    expect(isHandle(`pub_${"0".repeat(32)}`)).toBe(true);
    expect(isHandle("ws_1")).toBe(false);
  });
});
