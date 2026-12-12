import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { RunnerRulesForm } from "./runner-rules";
import type { RunnerRulesAnswer } from "./runner-rules-model";

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/settings?section=rules");
  sent.length = 0;
  reply = { status: 200, body: { workspace_id: "ws_1", revision: 5, schema: 1, rules: {} } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const ANSWER: RunnerRulesAnswer = { workspace_id: "ws_1", revision: 4, schema: 1, rules: { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null }, policy_version: 9, can: { change: true } };
const show = (answer: RunnerRulesAnswer = ANSWER) => render(<RunnerRulesForm roomId="ws_1" answer={answer} policyVersion={answer.policy_version as number} />);
const saveButton = () => screen.getByRole("button", { name: /^Save \d+ changes?$/ });

describe("the Podster Runner rules form", () => {
  it("has nothing to save until something changes", () => {
    show();
    expect(screen.queryByRole("region", { name: "Unsaved Runner rules" })).toBeNull();
    expect(screen.getByText("Any site each machine allows. Add one to limit runs here to the sites you list.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Longest run you accept" })).toHaveValue("");
  });

  it("saves every change as one whole set at the policy version, and says machines apply it at their next check-in", async () => {
    show();
    await userEvent.click(screen.getByRole("switch", { name: "Require approval before each run" }));
    await userEvent.click(screen.getByRole("switch", { name: "Allow commands (shell)" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Longest run you accept" }), "30");
    await userEvent.type(screen.getByLabelText("Add a site"), "https://Registry.npmjs.org/package");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.type(screen.getByLabelText("Add a site"), "github.com{Enter}");
    const bar = screen.getByRole("region", { name: "Unsaved Runner rules" });
    expect(bar).toHaveTextContent("Require approval before each run: on · Allow commands (shell): off · Longest run you accept: 30 minutes · Websites agents can reach: 2 sites");
    expect(bar).toHaveTextContent("Machines apply it when they next check in.");
    await userEvent.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: "PUT",
      url: "/api/v1/workspaces/ws_1/runner-rules",
      body: { policy_version: 9, require_attended: true, tools: ["read", "search", "write", "edit"], network: ["github.com", "registry.npmjs.org"], outputs_review: false, max_run_minutes: 30 },
    });
    expect(await screen.findByText("Saved revision 5. Machines apply it when they next check in.")).toBeInTheDocument();
  });

  it("refuses an obvious typo in a site before saving, and keeps the rest", async () => {
    show();
    await userEvent.type(screen.getByLabelText("Add a site"), "not a site");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Type one exact site, like api.example.com.");
    expect(screen.queryByRole("region", { name: "Unsaved Runner rules" })).toBeNull();
  });

  it("removes a site, and can stop limiting sites again", async () => {
    show({ ...ANSWER, rules: { ...ANSWER.rules, network: ["github.com", "pypi.org"] } });
    await userEvent.click(screen.getByRole("button", { name: "Remove pypi.org" }));
    expect(within(screen.getByRole("list", { name: "Sites" })).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Don't limit sites" }));
    expect(screen.getByRole("region", { name: "Unsaved Runner rules" })).toHaveTextContent("Websites agents can reach: no limit from this workroom");
  });

  it("turning shell back on keeps the room's other tools", async () => {
    show({ ...ANSWER, rules: { ...ANSWER.rules, tools: ["read", "search"] } });
    await userEvent.click(screen.getByRole("switch", { name: "Allow commands (shell)" }));
    await userEvent.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect((sent[0].body as { tools: string[] }).tools).toEqual(["read", "search", "shell"]);
  });

  it("keeps the draft and offers the latest on a version conflict", async () => {
    reply = { status: 409, body: { error: { code: "version_conflict" } } };
    show();
    await userEvent.click(screen.getByRole("switch", { name: "Owner checks each run before it's sent" }));
    await userEvent.click(saveButton());
    expect(await screen.findByRole("button", { name: "Review latest" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Owner checks each run before it's sent" })).toHaveAttribute("aria-checked", "true");
  });

  it("explains a refused site list without naming what was sent", async () => {
    reply = { status: 400, body: { error: { code: "invalid_argument", message: "network" } } };
    show();
    await userEvent.type(screen.getByLabelText("Add a site"), "localhost.example");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.click(saveButton());
    expect(await screen.findByText("Check the sites: exact names like api.example.com, at most 50. Nothing changed.")).toBeInTheDocument();
  });

  it("Cancel drops the draft", async () => {
    show();
    await userEvent.click(screen.getByRole("switch", { name: "Require approval before each run" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Unsaved Runner rules" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Require approval before each run" })).toHaveAttribute("aria-checked", "false");
    expect(sent).toHaveLength(0);
  });
});
