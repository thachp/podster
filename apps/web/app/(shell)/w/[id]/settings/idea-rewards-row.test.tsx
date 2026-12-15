import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

const replies = new Map<string, GatewayResult<unknown>>();
vi.mock("@/lib/gateway/server", () => ({ gatewayQuery: async (path: string) => replies.get(path) ?? { ok: false, status: 404, code: "not_found" } }));

const { ideaRewardsRow } = await import("./idea-rewards-row");
const BASE = "/api/v1/workspaces/ws_1/ideas";
const show = async (owner: boolean) => {
  const { row } = await ideaRewardsRow("ws_1", owner);
  return row === null ? null : render(<>{row}</>);
};

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  replies.clear();
});

describe("Settings' Rewards for accepted ideas (slice R8)", () => {
  it("stays out while the API says rewards are off, or refuses with rewards_off", async () => {
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: false, round: null, ended_rounds: [], owed: [], can: { open: false, close: false } } });
    expect(await show(true)).toBeNull();
    replies.set(`${BASE}/rewards/offer`, { ok: true, data: { state: "switched_off", amount_minor: null, currency: "usd" } });
    expect(await show(false)).toBeNull();
    replies.clear();
    expect(await show(true)).toBeNull();
    expect(await show(false)).toBeNull();
  });

  it("gives the owner the round's state and Manage", async () => {
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: true, close: false } } });
    await show(true);
    const row = screen.getByRole("region", { name: "Rewards for accepted ideas" });
    expect(row).toHaveTextContent("Off. No round is open, so ideas earn recognition only. Private workrooms only.");
    expect(screen.getByRole("link", { name: "Manage" })).toHaveAttribute("href", "/w/ws_1/ideas/rewards");
  });

  it("tells the owner of a public room it's for private workrooms only, with no Manage while nothing settles (the 1170 review, L3)", async () => {
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: false, close: false } } });
    const { row } = await ideaRewardsRow("ws_1", true, true);
    render(<>{row}</>);
    expect(screen.getByRole("region", { name: "Rewards for accepted ideas" })).toHaveTextContent("Private workrooms only: this workroom is public, so no round can be opened here.");
    expect(screen.queryByRole("link", { name: "Manage" })).toBeNull();
  });

  it("gives anyone else the rule, no figures and no Manage", async () => {
    replies.set(`${BASE}/rewards/offer`, { ok: true, data: { state: "offered", amount_minor: 2000, currency: "usd" } });
    await show(false);
    const row = screen.getByRole("region", { name: "Rewards for accepted ideas" });
    expect(row).toHaveTextContent("Private workrooms only. Only the owner funds a round, and only the person who sent an idea is paid.");
    expect(row).not.toHaveTextContent("$");
    expect(screen.queryByRole("link", { name: "Manage" })).toBeNull();
  });
});
