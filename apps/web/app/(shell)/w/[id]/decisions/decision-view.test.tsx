import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { DecisionView } from "./decision-view";
import { DECISION_REFUSALS, type Decision } from "./model";

type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent: Sent[] = [];
let reply: () => Response;

beforeEach(() => {
  setUrl("/w/ws_1/decisions/dec_1");
  sent.length = 0;
  reply = () => new Response("{}", { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

const base: Decision = {
  id: "dec_1", key: "ADR-0001", title: "Choose D1", category: "architecture", status: "proposed", superseded_by: null, author_id: "agt_1", version: 3, created_at: 0, updated_at: 0, archived_at: null, archived_by: null,
  context: "We need storage.", drivers: "", options: "", outcome: "D1", rationale: "Beside the Workers.", consequences: "SQLite limits.",
  deciders: ["Owner", "Architect agent"], references: ["https://github.com/o/r/pull/7"], tasks: [], replacement: null, supersedes: [], history: [], can: { edit: false, decide: false, archive: false },
};
type Overrides = Partial<Omit<Decision, "can">> & { can?: Partial<Decision["can"]> };
const view = (decision: Overrides = {}, extra: Partial<Parameters<typeof DecisionView>[0]> = {}) =>
  render(<DecisionView roomId="ws_1" decision={{ ...base, ...decision, can: { ...base.can, ...decision.can } }} author={{ name: "Builder", kind: "agent" }} names={{}} tasks={[]} replacements={[]} archived={false} {...extra} />);

describe("a decision", () => {
  it("offers no status action to someone the server says can't decide, whatever the deciders say", () => {
    view();
    for (const name of ["Accept", "Reject", "Edit"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText(/never an agent/)).toBeInTheDocument();
  });

  it("accepts at the version it read, for someone who may decide", async () => {
    view({ can: { edit: true, decide: true } });
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("Marked ADR-0001 accepted.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/status", body: { version: 3, status: "accepted" } }]);
  });

  it("puts Accept and Reject at the top of a proposed record for someone who may decide, such as its author just after saving", () => {
    view({ author_id: "per_1", can: { edit: true, decide: true } });
    const bar = screen.getByRole("region", { name: "Decide" });
    expect(within(bar).getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Accept" })).toHaveAttribute("data-kind", "need");
  });

  it("gives an author who may only edit no Accept or Reject", () => {
    view({ can: { edit: true, decide: false } });
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Decide" })).toBeNull();
    for (const name of ["Accept", "Reject"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("rejects at the version it read", async () => {
    view({ can: { edit: true, decide: true } });
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    await screen.findByText("Marked ADR-0001 rejected.");
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/status", body: { version: 3, status: "rejected" } }]);
  });

  it("opens what accepting still needs, rather than a disabled Accept, and focuses the first missing field", async () => {
    view({ outcome: "", consequences: "", can: { edit: true, decide: true } });
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(sent).toEqual([]);
    expect(screen.getByRole("form", { name: "Edit decision" })).toBeInTheDocument();
    expect(screen.getByText("To accept it, write Decision outcome, Consequences. Save, then accept it.")).toBeInTheDocument();
    expect(screen.getByText("More details").closest("details")!.open).toBe(true);
    const outcome = screen.getByRole("textbox", { name: "Decision outcome" });
    expect(outcome).toHaveFocus();
    expect(outcome).toHaveAttribute("aria-invalid", "true");
    expect(outcome).toHaveAccessibleDescription(/Accepting needs this/);
    expect(screen.getByRole("textbox", { name: "Consequences" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("textbox", { name: "Why it wins" })).not.toHaveAttribute("aria-invalid");
    await userEvent.type(outcome, "D1");
    expect(outcome).not.toHaveAttribute("aria-invalid");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/decisions/dec_1/update", body: { version: 3, outcome: "D1" } }));
  });

  it("supersedes with an accepted replacement chosen from this room", async () => {
    view({ status: "accepted", can: { edit: false, decide: true } }, { replacements: [{ id: "dec_1", key: "ADR-0001", title: "Choose D1", status: "accepted" }, { id: "dec_2", key: "ADR-0002", title: "Move to PostgreSQL", status: "accepted" }, { id: "dec_3", key: "ADR-0003", title: "Draft", status: "proposed" }] });
    await userEvent.click(screen.getByRole("button", { name: "Supersede…" }));
    const select = screen.getByRole("combobox", { name: "Replaced by" });
    expect(select).toHaveFocus();
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose an accepted decision", "ADR-0002 · Move to PostgreSQL"]);
    await userEvent.selectOptions(select, "dec_2");
    await userEvent.click(screen.getByRole("button", { name: "Supersede" }));
    await screen.findByText("Marked ADR-0001 superseded.");
    expect(sent[0]?.body).toEqual({ version: 3, status: "superseded", superseded_by: "dec_2" });
  });

  it("stays readable once superseded, and links its replacement", () => {
    view({ status: "superseded", superseded_by: "dec_2", replacement: { id: "dec_2", key: "ADR-0002", title: "Move to PostgreSQL", status: "accepted" }, can: { edit: false, decide: true } });
    expect(screen.getByRole("link", { name: "ADR-0002 · Move to PostgreSQL" })).toHaveAttribute("href", "/w/ws_1/decisions/dec_2");
    expect(screen.getByRole("region", { name: "Decision outcome" })).toHaveTextContent("D1");
    expect(screen.queryByRole("button", { name: /Supersede|Accept|Deprecate/ })).toBeNull();
  });

  it("shows references as text, never as links", () => {
    view();
    expect(screen.getByText("https://github.com/o/r/pull/7").tagName).toBe("CODE");
    expect(screen.queryByRole("link", { name: /github/ })).toBeNull();
  });

  it("offers nothing that changes an archived room's decision", () => {
    view({ can: { edit: true, decide: true, archive: true } }, { archived: true });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });
});

describe("reopening and archiving (ruling 12)", () => {
  const history: Decision["history"] = [
    { from: "proposed", to: "rejected", superseded_by: null, actor_id: "per_admin", at: 86_400_000 },
    { from: "rejected", to: "proposed", superseded_by: null, actor_id: "per_coord", at: 2 * 86_400_000 },
  ];

  it("reopens a rejected decision at the version it read, for someone who may decide", async () => {
    view({ status: "rejected", can: { decide: true } });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(await screen.findByText("Reopened ADR-0001. It's proposed again.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/status", body: { version: 3, status: "proposed" } }]);
  });

  it("offers no reopen, archive or restore to someone the server says may not, such as an agent's author", () => {
    view({ status: "rejected", can: { edit: false, decide: false, archive: false } });
    for (const name of ["Reopen", "Archive", "Restore"]) expect(screen.queryByRole("button", { name })).toBeNull();
    view({ status: "accepted", archived_at: 5, can: { decide: false, archive: false } });
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("keeps the rejection in the history and names the reopen", () => {
    view({ status: "proposed", history }, { names: { per_admin: "Ada", per_coord: "Cy" } });
    const items = within(screen.getByRole("region", { name: "Status history" })).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Rejected on 1970-01-02 by Ada", "Reopened on 1970-01-03 by Cy"]);
  });

  it("archives at the version it read, for those the server says may", async () => {
    view({ status: "accepted", can: { decide: true, archive: true } });
    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Archived ADR-0001.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/archive", body: { version: 3 } }]);
  });

  it("says an archived record is archived, offers Restore, and nothing that changes it", async () => {
    view({ status: "proposed", archived_at: 86_400_000, archived_by: "per_coord", can: { edit: false, decide: false, archive: true } }, { names: { per_coord: "Cy" } });
    expect(screen.getByText(/Archived on 1970-01-02 by Cy\./)).toBeInTheDocument();
    for (const name of ["Accept", "Reject", "Edit", "Archive"]) expect(screen.queryByRole("button", { name })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Restored ADR-0001.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/restore", body: { version: 3 } }]);
  });

  it("explains an archived refusal", async () => {
    reply = () => new Response(JSON.stringify({ error: { code: "decision_archived", message: "x" } }), { status: 409 });
    view({ status: "rejected", can: { decide: true } });
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(await screen.findByText(DECISION_REFUSALS.decision_archived)).toBeInTheDocument();
  });
});
