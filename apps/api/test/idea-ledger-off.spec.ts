import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// The pilot ledger's idea-reward side with `IDEA_REWARDS` unset and `PAID_TASKS` off, as every environment has them
// (issue 919, slice R4; ruling 97): every reserve, the same one again included, checks the switches first, so a round the
// ledger already counts isn't taken again while rewards are off. Settles and the rooms read still work. The rule is
// crates/core/tests/idea_ledger.rs's; idea-ledger.spec.ts holds the rest with the switches on.

const BINDINGS = env as any;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(principal(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function call(ledger: string, path: "reserve" | "settle" | "rooms", body: unknown) {
  const res = await principal(ledger).fetch(`https://principal/internal/idea-ledger-${path}`, { method: "POST", body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

describe("idea-reward ledger, switched off", () => {
  it("refuses even the same reserve again while rewards are off, and still settles", async () => {
    const ledger = `idea_ledger_off_${hex()}`;
    const id = `ird_${hex()}`;
    // Made the table through a call, then a round as one reserved while the switches were on would stand.
    expect((await call(ledger, "rooms", {})).body).toEqual({ rooms: [] });
    await inPrincipal(ledger, (sql) => sql.exec(
      "INSERT INTO idea_reward_ledger (round_id, workspace_id, reserved_minor, outstanding_minor, seq, reserved_at, settled_at) VALUES (?, 'ws_off', 10000, 10000, 1, 1, NULL)", id));
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_off", budget_minor: 10_000, seq: 1 })).body).toEqual({ reserved: false, reason: "rewards_off" });
    expect((await call(ledger, "reserve", { round_id: `ird_${hex()}`, workspace_id: "ws_off", budget_minor: 10_000, seq: 1 })).body).toEqual({ reserved: false, reason: "rewards_off" });
    expect((await call(ledger, "rooms", {})).body).toEqual({ rooms: ["ws_off"] });
    // Switched off never stops money leaving being recorded (a test key is bound here).
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_off", outstanding_minor: 0, seq: 2 })).body).toEqual({ settled: true });
    expect(await inPrincipal(ledger, (sql) => sql.exec("SELECT outstanding_minor, seq FROM idea_reward_ledger WHERE round_id = ?", id).toArray().map((r: any) => ({ ...r })))).toEqual([{ outstanding_minor: 0, seq: 2 }]);
  });
});
