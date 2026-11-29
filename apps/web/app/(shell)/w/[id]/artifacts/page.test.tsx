import { describe, expect, it } from "vitest";
import { RedirectSignal } from "@/test/next-navigation";

const { default: Artifacts } = await import("./page");

const landing = async (query: Record<string, string | string[]>) => {
  try {
    await Artifacts({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve(query) });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.message;
    throw error;
  }
  return null;
};

describe("Artifacts' old link", () => {
  it("sends it to the Board, reading nothing", async () => expect(await landing({})).toBe("/w/ws_1/tasks?view=board"));

  it("keeps the task Sheet it named open", async () => expect(await landing({ task: "tsk_9" })).toBe("/w/ws_1/tasks?view=board&task=tsk_9"));

  it.each([["tsk 9"], ["a/b"], [["tsk_1", "tsk_2"]], [""]])("drops a task that isn't an ID: %j", async (task) => expect(await landing({ task })).toBe("/w/ws_1/tasks?view=board"));
});
