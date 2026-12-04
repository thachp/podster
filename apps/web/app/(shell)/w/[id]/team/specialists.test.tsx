import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpecialistsPanel } from "./specialists-panel";
import { assignOptions, runsAs, runsAsWarning, stoppedTasks, toggled, type AgentSpecialists } from "./specialists-model";

// Specialists in a workroom (issue 749, slice 3): apps/demo's Team › agent panel, the assign step's options and the "Runs
// as" note. The server decides every grant and choice; these only show its read and send what the person chose.

const PM = "product_manager";
const FS = "full_stack_engineer";
const read = (over: Partial<AgentSpecialists> = {}): AgentSpecialists => ({ agent_id: "agt_coder", advertised: [PM, FS], granted: [PM, FS], tasks: [], ...over });

describe("the specialists model", () => {
  it("offers no specialist, Auto only with one usable, and each advertised one greyed out with its reason", () => {
    expect(assignOptions(read({ granted: [] }), "Coding Agent").map((o) => [o.value, o.enabled, o.detail])).toEqual([
      ["none", true, "Runs as it does today."],
      ["auto", false, "Allow a specialist first."],
      [PM, false, "Not allowed here. Change it in Team › Coding Agent."],
      [FS, false, "Not allowed here. Change it in Team › Coding Agent."],
    ]);
    const options = assignOptions(read({ advertised: [PM], granted: [PM, FS] }), "Coding Agent");
    expect(options.map((o) => [o.value, o.enabled])).toEqual([["none", true], ["auto", true], [PM, true]]);
    expect(options[1]!.detail).toBe("Runs Product manager, in the order it picks.");
    // Only advertised specialists are listed: no other catalog role.
    expect(options.some((o) => o.value === "qa")).toBe(false);
  });

  it("says which running task a draft stops, with no fallback", () => {
    const r = read({ tasks: [{ task_id: "tsk_1", specialist: FS }, { task_id: "tsk_2", specialist: "auto" }, { task_id: "tsk_3", specialist: PM }] });
    expect(stoppedTasks(r, [PM]).map((t) => t.task_id)).toEqual(["tsk_1"]);
    expect(stoppedTasks(r, []).map((t) => t.task_id)).toEqual(["tsk_1", "tsk_2", "tsk_3"]);
    expect(stoppedTasks(r, [PM, FS])).toEqual([]);
    expect(toggled([FS], PM)).toEqual([PM, FS]);
  });

  it("reads what a task runs as and warns when that can't run any more", () => {
    const r = read({ advertised: [PM], granted: [PM], tasks: [{ task_id: "tsk_1", specialist: PM }] });
    expect(runsAs(r, "tsk_1")).toBe(PM);
    expect(runsAs(r, "tsk_9")).toBeNull();
    expect(runsAsWarning(r, PM)).toBe("");
    expect(runsAsWarning(r, FS)).toMatch(/^No longer allowed here/);
    expect(runsAsWarning(read({ advertised: [], granted: [PM] }), PM)).toMatch(/doesn't offer it now/);
    expect(runsAsWarning(read({ granted: [] }), "auto")).toMatch(/Its next run stops/);
    expect(runsAsWarning(r, null)).toBe("");
  });
});

describe("Team › agent › Specialists", () => {
  const sent: { method: string; url: string; body: unknown }[] = [];
  let reply: { status: number; body: unknown };
  let get: AgentSpecialists;

  beforeEach(() => {
    sent.length = 0;
    get = read({ granted: [PM, FS], tasks: [{ task_id: "tsk_19", specialist: FS }] });
    reply = { status: 200, body: read({ granted: [PM] }) };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null });
      return method === "GET" ? new Response(JSON.stringify(get), { status: 200 }) : new Response(JSON.stringify(reply.body), { status: reply.status });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists what the agent offers with a switch each, Auto as a way to run and Never for approvals", async () => {
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    const pm = await screen.findByRole("switch", { name: "Allow Product manager here" });
    expect(pm).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Allow Full-stack engineer here" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("2 to pick from")).toBeInTheDocument();
    expect(screen.getByText("Never")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "GET", url: "/api/v1/workspaces/ws_1/members/agt_coder/specialists", body: null }]);
  });

  it("drafts a change, says which running task stops, and sends the whole list only on Save", async () => {
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    await userEvent.click(await screen.findByRole("switch", { name: "Allow Full-stack engineer here" }));
    const box = screen.getByRole("group", { name: "Pending change" });
    expect(box).toHaveTextContent("Stops allowing: Full-stack engineer");
    expect(box).toHaveTextContent("A task running as Full-stack engineer stops at its Runner's next check");
    expect(sent).toHaveLength(1);
    await userEvent.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/members/agt_coder/specialists", body: { specialists: [PM] } });
    expect(await screen.findByText("Saved. Its owner is told.")).toBeInTheDocument();
  });

  it("cancels a draft without sending anything", async () => {
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    await userEvent.click(await screen.findByRole("switch", { name: "Allow Product manager here" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Pending change" })).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("keeps a choice the Runner no longer offers, which can only be turned off", async () => {
    get = read({ advertised: [PM], granted: [FS] });
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    expect(await screen.findByText(/doesn't offer this now. Your choice is kept/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Allow Full-stack engineer here" })).toBeEnabled();
    expect(screen.getByText("Allow one first")).toBeInTheDocument();
  });

  it("explains a refusal from the server", async () => {
    reply = { status: 409, body: { error: { code: "specialist_not_advertised" } } };
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    await userEvent.click(await screen.findByRole("switch", { name: "Allow Product manager here" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/doesn't offer that specialist now/)).toBeInTheDocument();
  });

  it("shows a member one line, reads nothing and offers no switch", () => {
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages={false} archived={false} />);
    expect(screen.getByText(/Only the owner and human admins see and choose which specialists Coding Agent may run here/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("says when the agent offers none", async () => {
    get = read({ advertised: [], granted: [] });
    render(<SpecialistsPanel roomId="ws_1" agentId="agt_coder" agentName="Coding Agent" manages archived={false} />);
    expect(await screen.findByText(/Coding Agent offers no specialists/)).toBeInTheDocument();
  });
});
