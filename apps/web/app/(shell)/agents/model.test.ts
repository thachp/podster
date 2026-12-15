import { describe, expect, it } from "vitest";
import { accessLabel, lastSeenText, offeredSpecialists, relativeTime, seenOf } from "./model";

const NOW = 1_800_000_000_000;

describe("access and last seen (issue 841)", () => {
  it("names access, never whether the agent is running", () => {
    expect(accessLabel("active", true)).toBe("Paired");
    expect(accessLabel("active", false)).toBe("Access enabled");
    expect(accessLabel("active")).toBe("Access enabled");
    expect(accessLabel("disconnecting", true)).toBe("Disconnecting");
    expect(accessLabel("disconnected", true)).toBe("Access revoked");
  });

  it("reads last seen only from a well-formed answer", () => {
    expect(seenOf({})).toBeNull();
    expect(seenOf({ presence: "recent" })).toBeNull();
    expect(seenOf({ presence: "bogus" as never, last_seen_at: NOW })).toBeNull();
    expect(seenOf({ presence: "never", last_seen_at: null })).toEqual({ last_seen_at: null, presence: "never" });
    expect(seenOf({ presence: "stale", last_seen_at: NOW })).toEqual({ last_seen_at: NOW, presence: "stale" });
  });

  it("says it in words", () => {
    expect(lastSeenText({ last_seen_at: null, presence: "never" }, NOW)).toBe("Never seen");
    expect(lastSeenText({ last_seen_at: NOW - 30_000, presence: "recent" }, NOW)).toBe("Last seen 30 seconds ago");
    expect(relativeTime(NOW, NOW)).toBe("just now");
    expect(relativeTime(NOW + 60_000, NOW)).toBe("just now");
    expect(relativeTime(NOW - 90_000, NOW)).toBe("1 minute ago");
    expect(relativeTime(NOW - 5 * 3_600_000, NOW)).toBe("5 hours ago");
    expect(relativeTime(NOW - 86_400_000, NOW)).toBe("yesterday");
    expect(relativeTime(NOW - 3 * 86_400_000, NOW)).toBe("3 days ago");
  });
});

describe("specialists it offers (issue 749, ruling 116)", () => {
  it("keeps catalog roles in catalog order, and tolerates a read without a list", () => {
    expect(offeredSpecialists({})).toBeNull();
    expect(offeredSpecialists({ specialists: "product_manager" as never })).toBeNull();
    expect(offeredSpecialists({ specialists: [] })).toEqual([]);
    expect(offeredSpecialists({ specialists: ["full_stack_engineer", "nope", "product_manager", "product_manager"] })?.map((role) => role.catalog_id)).toEqual(["product_manager", "full_stack_engineer"]);
  });
});
