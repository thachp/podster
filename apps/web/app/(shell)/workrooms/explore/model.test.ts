import { describe, expect, it } from "vitest";
import { exploreHref, exploreQuery, filterCount, filtersOf, isHandle, MAX_ROLE_TITLES, MAX_TAG_FILTERS, NO_FILTERS, openNow, openTitles, sameFilters, tagChoices, tagList, tagOf, tagsOf } from "./model";

describe("Explore's query", () => {
  it("keeps only known filters and a cursor of the API's form", () => {
    expect(exploreQuery({ tag: "rust", open: "true", cursor: "0a1b" }).toString()).toBe("tag=rust&open=true&cursor=0a1b");
    expect(exploreQuery({ tag: "", open: "yes", cursor: "not hex" }).toString()).toBe("");
    // A topic from an old link is no longer a filter: tags replaced the fixed list (issue 838).
    expect(exploreQuery({ topic: "film" } as never).toString()).toBe("");
    // A sealed cursor is lower-case hex of at most 200 characters, and passes through unchanged.
    const sealed = "0123456789abcdef".repeat(12) + "01234567";
    expect(sealed).toHaveLength(200);
    expect(exploreQuery({ cursor: sealed }).get("cursor")).toBe(sealed);
    expect(exploreQuery({ cursor: `${sealed}0` }).get("cursor")).toBeNull();
  });

  it("keeps tags as a room keeps them, each once, at most 10, and drops a bad one", () => {
    expect(tagsOf([" Rust ", "rust", "WEB apps", "", "x".repeat(33), "two\nlines"])).toEqual(["rust", "web apps"]);
    expect(tagsOf("API")).toEqual(["api"]);
    expect(tagsOf(undefined)).toEqual([]);
    expect(tagsOf(Array.from({ length: 12 }, (_, i) => `t${i}`))).toHaveLength(MAX_TAG_FILTERS);
    expect(tagOf("x".repeat(32))).toBe("x".repeat(32));
    expect(tagOf(7)).toBeNull();
    expect(exploreQuery({ tag: ["rust", "api"] }).getAll("tag")).toEqual(["rust", "api"]);
  });

  it("reads the filters a link carries as the controls hold them, and drops a bad one", () => {
    expect(filtersOf({ tag: ["rust", "api"], open: "true" })).toEqual({ tags: ["rust", "api"], open: true });
    expect(filtersOf({ tag: "  ", open: "yes" })).toEqual(NO_FILTERS);
    expect(filterCount({ tags: ["rust", "api"], open: true })).toBe(3);
    expect(filterCount(NO_FILTERS)).toBe(0);
    expect(sameFilters({ tags: ["rust"], open: false }, { tags: ["rust"], open: false })).toBe(true);
    expect(sameFilters({ tags: ["rust"], open: false }, { tags: [], open: false })).toBe(false);
    expect(sameFilters({ tags: ["rust", "api"], open: false }, { tags: ["api", "rust"], open: false })).toBe(false);
  });

  it("links filters from the first page, with no cursor, and none at all as plain Explore", () => {
    expect(exploreHref({ tags: ["rust", "web apps"], open: true })).toBe("/workrooms/explore?tag=rust&tag=web+apps&open=true");
    expect(exploreHref({ tags: [], open: true })).toBe("/workrooms/explore?open=true");
    expect(exploreHref(NO_FILTERS)).toBe("/workrooms/explore");
  });

  it("offers the suggested tags in their order, then any chosen that aren't among them, each once", () => {
    expect(tagChoices(["zeta", "rust"], ["rust", "api", "API "])).toEqual(["rust", "api", "zeta"]);
    expect(tagChoices([], [])).toEqual([]);
    expect(tagList(["rust", 1, null, "", "api"])).toEqual(["rust", "api"]);
    expect(tagList("rust")).toEqual([]);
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
