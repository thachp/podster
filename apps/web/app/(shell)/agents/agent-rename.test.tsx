import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { useAgentShortcuts } from "@/components/shell/agent-shortcuts";
import { setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";
import { explainRename } from "./agent-actions-menu";

// Renaming an agent from its Sheet's menu (issue 847): the display name only, decided by the API, never optimistic.

const AGENT = { id: "agt_1", org_id: "org_1", name: "Gigi", generation: 1, status: "active", inbox_unread: 0, wake: null };
type Handler = (url: string, init: RequestInit) => Response | undefined;

const calls: { url: string; method: string; body: string | null }[] = [];
let agent = { ...AGENT };
let special: Handler = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  calls.push({ url, method, body: typeof init.body === "string" ? init.body : null });
  const answered = special(url, init);
  if (answered) return Promise.resolve(answered);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  // The directory, which the Sidebar's agent shortcuts read (issue 893).
  if (url === "/api/agents") return Promise.resolve(Response.json({ agents: [{ id: agent.id, org_id: agent.org_id, name: agent.name, description: null, created_at: 1, revoked_at: null, archived_at: null }], truncated: false }));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: [], truncated: false }));
  if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Promise.resolve(Response.json({ events: [], acked_seq: 0, unread: 0, dropped: 0, next_before: null }));
  return Promise.resolve(Response.json({ error: { code: "agent_not_found" } }, { status: 404 }));
}

beforeEach(() => {
  calls.length = 0;
  agent = { ...AGENT };
  special = () => undefined;
  vi.stubGlobal("fetch", vi.fn(server));
  setUrl("/agents?agent=agt_1");
});

const Screen = () => (
  <>
    <SheetLink param="agent" target="agt_1">
      Open it
    </SheetLink>
    <AgentSheet organizations={[{ id: "org_1", name: "Acme" }]} descriptions={{}} />
  </>
);
const commands = () => calls.filter((call) => call.method !== "GET");

async function openRename() {
  render(<Screen />);
  await screen.findByRole("heading", { name: "Gigi" });
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Rename agent" }));
  return screen.findByRole("alertdialog");
}

describe("renaming an agent from its Sheet", () => {
  it("keeps the menu open when it's opened again before focus has gone back to its button", async () => {
    const dialog = await openRename();
    // Radix gives focus back on a timer after the dialog has gone, and focus landing on the button then would close the menu.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
      act(() => vi.runOnlyPendingTimers());
    } finally {
      vi.useRealTimers();
    }
    const menu = screen.getByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);
    expect(within(menu).getByRole("menuitem", { name: "Rename agent" })).toBeInTheDocument();
  });

  it("sends the trimmed name, then shows the server's answer after the reload", async () => {
    special = (url, init) => {
      if (url === "/api/agents/agt_1/rename" && init.method === "POST") {
        agent = { ...agent, name: JSON.parse(String(init.body)).name };
        return Response.json({ ...agent, name_seq: 1 });
      }
      return undefined;
    };
    const dialog = await openRename();
    expect(dialog).toHaveTextContent("Rename “Gigi”");
    expect(dialog).toHaveTextContent(/workrooms, roles, tasks, pairing and history stay as they are/);
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    expect(field).toHaveValue("Gigi");
    // The name it already has sends nothing.
    expect(within(dialog).getByRole("button", { name: "Rename" })).toBeDisabled();
    await userEvent.clear(field);
    expect(within(dialog).getByRole("button", { name: "Rename" })).toBeDisabled();
    await userEvent.type(field, "  Hari ");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(commands()).toEqual([{ url: "/api/agents/agt_1/rename", method: "POST", body: JSON.stringify({ name: "Hari" }) }]);
    expect(await screen.findByRole("heading", { name: "Hari" })).toBeInTheDocument();
    // Focus goes back to the menu's button.
    await waitFor(() => expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus());
  });

  it("has the Sidebar's agent shortcuts read again once a rename shows, so they name the agent by its new name (issue 893)", async () => {
    special = (url, init) => {
      if (url === "/api/agents/agt_1/rename" && init.method === "POST") {
        agent = { ...agent, name: JSON.parse(String(init.body)).name };
        return Response.json({ ...agent, name_seq: 1 });
      }
      return undefined;
    };
    function Shortcuts() {
      const shortcuts = useAgentShortcuts("org_1");
      return (
        <ul aria-label="Agent shortcuts">
          {shortcuts.map((shortcut) => (
            <li key={shortcut.id}>{shortcut.name}</li>
          ))}
        </ul>
      );
    }
    render(<Shortcuts />);
    const list = screen.getByRole("list", { name: "Agent shortcuts" });
    await waitFor(() => expect(list).toHaveTextContent("Gigi"));
    const dialog = await openRename();
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Hari");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await screen.findByRole("heading", { name: "Hari" });
    await waitFor(() => expect(list).toHaveTextContent("Hari"));
    expect(list).not.toHaveTextContent("Gigi");
  });

  it("keeps the dialog open with the API's refusal beside the field, and changes nothing shown", async () => {
    special = (url, init) => (url === "/api/agents/agt_1/rename" && init.method === "POST" ? Response.json({ error: { code: "invalid_argument" } }, { status: 400 }) : undefined);
    const dialog = await openRename();
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Hari");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(await within(dialog).findByText(explainRename("invalid_argument"))).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Gigi", hidden: true })).toBeInTheDocument();
  });

  it("says a name is too long before sending it, counting bytes as the API does", async () => {
    const dialog = await openRename();
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    // 67 three-byte characters are 201 bytes.
    await userEvent.click(field);
    await userEvent.paste("エ".repeat(67));
    expect(within(dialog).getByText(/too long/)).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByRole("button", { name: "Rename" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(commands()).toEqual([]);
  });

  it("words each refusal without promising anything it didn't do", () => {
    expect(explainRename("not_allowed")).toMatch(/Only an admin/);
    expect(explainRename("agent_not_found")).toMatch(/Only an admin/);
    expect(explainRename("organization_deleted")).toMatch(/deleted/);
    expect(explainRename("something_else")).toMatch(/Nothing changed/);
  });
});
