import { describe, expect, it } from "vitest";
import { RedirectSignal } from "@/test/next-navigation";

const { default: Collaboration } = await import("./page");

const landing = async (query: Record<string, string | string[]>) => {
  try {
    await Collaboration({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve(query) });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.message;
    throw error;
  }
  return null;
};

describe("Collaboration", () => {
  it("sends an old link to History's map, reading nothing", async () => expect(await landing({})).toBe("/w/ws_1/activity?view=map"));

  it("keeps an open line", async () => expect(await landing({ line: "agt_a~per_b" })).toBe("/w/ws_1/activity?view=map&line=agt_a~per_b"));

  it.each([["agt_a"], ["agt_a~b~c"], ["agt_a~x y"], [["agt_a~b", "c~d"]]])("drops a line that isn't a pair of IDs: %j", async (line) => expect(await landing({ line })).toBe("/w/ws_1/activity?view=map"));
});
