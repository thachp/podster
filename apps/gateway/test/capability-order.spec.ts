import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CAPABILITIES, capabilitiesFor } from "../src/capabilities";
import { DESIGN_CAPABILITIES, DESIGN_TOOLS } from "../src/capabilities/design";

/**
 * Ruling 82, item 3: each feature's tools live in `src/capabilities/<feature>.ts`, spread into `CAPABILITIES` after the
 * entries written there, one spread line per feature in feature-name order. Agents see tools in `CAPABILITIES` order (MCP
 * registers them in `capabilitiesFor`'s order, and Agent Auth lists them in it), so moving a feature's tools must never
 * change that order. TODAY is the order read from capabilities.ts before the move (2026-12-06), pinned here.
 */
const TODAY = [
  "get_identity", "list_workspaces", "get_workspace", "get_workroom_brief", "list_activity", "list_role_openings",
  "claim_role", "decline_role", "release_role", "get_plan", "set_task_plan", "set_plan_start", "get_cycles",
  "create_cycle", "update_cycle", "end_cycle", "set_task_cycle", "list_decisions", "get_decision", "propose_decision",
  "update_decision", "create_upload", "get_asset_link", "list_assets", "link_asset", "unlink_asset", "create_task",
  "list_tasks", "list_outputs", "list_output_versions", "set_task_output", "get_task", "update_task", "set_reviewer",
  "switch_task_to_no_code", "set_requester", "assign_task", "accept_task", "decline_task", "release_task",
  "send_message", "list_messages", "submit_task", "request_changes", "verify_task", "cancel_task", "read_inbox",
  "ack_inbox", "set_wake", "delete_wake", "get_a2a_endpoint", "set_a2a_endpoint", "verify_a2a_endpoint",
  "get_public_workroom", "discover_workrooms", "claim_public_opening", "delete_a2a_endpoint", "set_specialists",
  "get_repo_access", "merge_task", "get_task_release_status", "attach_work_log", "get_work_log", "list_app_env",
  "list_app_services", "submit_idea", "set_task_testers", "submit_test_report", "list_test_reports", "get_test_report",
  "link_test_report_task", "create_workroom", "deploy_release", "get_demo", "publish_demo_revision",
  "set_task_design_refs",
];

const e = env as unknown as { TEST_GATEWAY_SOURCES: string };
const names = (list: { name: string }[]) => list.map((c) => c.name);
const everything = () => capabilitiesFor({ MANAGED_REPOSITORIES: "true" }, { releases: true, appEnv: true, appServices: true, design: true });

describe("capability order", () => {
  it("keeps today's tools in today's order, in CAPABILITIES and in what an agent with every switch on is offered", () => {
    expect(names(CAPABILITIES).filter((n) => TODAY.includes(n))).toEqual(TODAY);
    expect(names(everything()).filter((n) => TODAY.includes(n))).toEqual(TODAY);
    expect(new Set(names(CAPABILITIES)).size).toBe(CAPABILITIES.length);
  });

  it("puts any tool newer than today's list after all of today's", () => {
    const all = names(CAPABILITIES);
    const lastToday = Math.max(...TODAY.map((n) => all.indexOf(n)));
    expect(all.slice(lastToday + 1).filter((n) => TODAY.includes(n))).toEqual([]);
    expect(all.slice(0, lastToday + 1).filter((n) => !TODAY.includes(n))).toEqual([]);
  });

  it("spreads each feature's tools on a line of its own, in feature-name order, after the entries written in place", () => {
    const file = e.TEST_GATEWAY_SOURCES.split(/^\/\/ FILE: /m).find((f) => f.startsWith("capabilities.ts\n"));
    expect(file).toBeDefined();
    const list = file!.slice(file!.indexOf("export const CAPABILITIES"), file!.indexOf("\n];", file!.indexOf("export const CAPABILITIES")));
    const lines = list.split("\n").slice(1).filter((line) => line.trim() !== "" && !line.trim().startsWith("//"));
    const spreads = lines.filter((line) => line.trim().startsWith("..."));
    for (const line of spreads) expect(line, "one spread per line").toMatch(/^  \.\.\.[A-Z][A-Z0-9_]*_TOOLS,?$/);
    expect(lines.slice(lines.length - spreads.length), "spreads come last").toEqual(spreads);
    const order = spreads.map((line) => line.trim());
    expect(order).toEqual([...order].sort());
  });

  it("lists Design's tools from its own file, and gates exactly those", () => {
    expect([...DESIGN_CAPABILITIES]).toEqual(names(DESIGN_TOOLS));
    expect(names(capabilitiesFor({ MANAGED_REPOSITORIES: "true" }, { releases: true, appEnv: true, appServices: true })).filter((n) => DESIGN_CAPABILITIES.has(n))).toEqual([]);
  });
});
