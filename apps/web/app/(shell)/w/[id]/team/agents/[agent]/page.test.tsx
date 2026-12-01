import { describe, expect, it, vi } from "vitest";
import { NotFoundSignal, RedirectSignal } from "@/test/next-navigation";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    asked.push(path);
    return { ok: false, status: 404, code: "not_found" };
  },
}));

const { default: AgentInRoom } = await import("./page");
const open = (agent: string) => AgentInRoom({ params: Promise.resolve({ id: "ws_1", agent }) });

describe("an agent's old page in the room (issue 784)", () => {
  it("goes to the agent's one profile, naming this room to read first, and reads nothing on the way", async () => {
    await expect(open("agt_1")).rejects.toEqual(new RedirectSignal("/profiles/agents/agt_1?room=ws_1"));
    expect(asked).toEqual([]);
  });

  it("is the not-found page for an ID of another shape", async () => {
    await expect(open("agt_1.x")).rejects.toBeInstanceOf(NotFoundSignal);
  });
});
