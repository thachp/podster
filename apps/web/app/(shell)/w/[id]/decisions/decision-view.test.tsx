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

// Issue 1380: the page's read stays behind until its refresh lands (here it never does), so a second change sends the version
// our own change answered, and the page shows that answer.
describe("a second change before the page's refresh lands", () => {
  const accepted: Overrides = { status: "accepted", can: { decide: true, archive: true } };
  const answer = (over: Partial<Decision>) => () => new Response(JSON.stringify({ ...base, ...accepted, can: { ...base.can, ...accepted.can }, ...over }), { status: 200 });

  it("sends the version our own change answered", async () => {
    const user = userEvent.setup();
    view(accepted);
    reply = answer({ status: "deprecated", version: 4 });
    await user.click(screen.getByRole("button", { name: "Deprecate" }));
    expect(await screen.findByText("Marked ADR-0001 deprecated.")).toBeInTheDocument();
    expect(screen.getByText("Deprecated", { selector: "[data-slot=badge]" })).toBeInTheDocument();
    reply = answer({ status: "deprecated", version: 5, archived_at: 1 });
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((one) => [one.url, one.body])).toEqual([
      ["/api/v1/workspaces/ws_1/decisions/dec_1/status", { version: 3, status: "deprecated" }],
      ["/api/v1/workspaces/ws_1/decisions/dec_1/archive", { version: 4 }],
    ]);
    expect(await screen.findByText("Archived ADR-0001.")).toBeInTheDocument();
    expect(screen.queryByText(/changed since you opened it/)).toBeNull();
  });

  it("a newer read, after someone else's change, replaces our answer", async () => {
    const user = userEvent.setup();
    const { rerender } = view(accepted);
    reply = answer({ status: "deprecated", version: 4 });
    await user.click(screen.getByRole("button", { name: "Deprecate" }));
    expect(await screen.findByText("Marked ADR-0001 deprecated.")).toBeInTheDocument();
    // Someone else changed it, and the page's refresh lands at version 6.
    rerender(<DecisionView roomId="ws_1" decision={{ ...base, ...accepted, status: "deprecated", version: 6, can: { ...base.can, ...accepted.can } }} author={{ name: "Builder", kind: "agent" }} names={{}} tasks={[]} replacements={[]} archived={false} />);
    reply = answer({ status: "deprecated", version: 7, archived_at: 1 });
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ version: 6 });
  });

  it("still shows someone else's change as a conflict", async () => {
    const user = userEvent.setup();
    view(accepted);
    reply = answer({ status: "deprecated", version: 4 });
    await user.click(screen.getByRole("button", { name: "Deprecate" }));
    expect(await screen.findByText("Marked ADR-0001 deprecated.")).toBeInTheDocument();
    reply = () => new Response(JSON.stringify({ error: { code: "version_conflict", message: "x" } }), { status: 409 });
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect(await screen.findByText(/This decision changed since you opened it/)).toBeInTheDocument();
    expect(sent[1].body).toEqual({ version: 4 });
  });

  it("sends the version an edit answered with the next move", async () => {
    const user = userEvent.setup();
    view({ can: { edit: true, decide: true } });
    reply = answer({ status: "proposed", version: 4, outcome: "D1, with backups", can: { edit: true, decide: true, archive: false } });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("D1, with backups")).toBeInTheDocument();
    reply = answer({ status: "rejected", version: 5, can: { edit: false, decide: true, archive: false } });
    await user.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/decisions/dec_1/status", body: { version: 4, status: "rejected" } });
  });
});
