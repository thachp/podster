import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { AgentList, MAX_STATUS_READS, type AgentRow } from "./agent-list";
import { announceStatus } from "./model";

const row = (over: Partial<AgentRow> = {}): AgentRow => ({ agent: { id: "agt_1", org_id: "org_1", name: "Code Agent", description: null, created_at: 1, revoked_at: null }, organization: "Acme", canOpen: true, ...over });

describe("the agent list", () => {
  const reads = vi.fn(async (url: string) => (url.endsWith("agt_1") ? Response.json({ id: "agt_1", status: "active" }) : Response.json({ error: { code: "x" } }, { status: 503 })));
  beforeEach(() => {
    setUrl("/agents");
    reads.mockClear();
    vi.stubGlobal("fetch", reads);
  });

  it("names the agent and organization, with its status as text, and opens by link", async () => {
    render(<AgentList rows={[row()]} truncated={false} canConnect />);
    expect(screen.getByRole("link", { name: /Code Agent/ })).toHaveAttribute("href", "/agents?agent=agt_1");
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });

  it("reads status once, however often it renders, and a Sheet's newer answer replaces it", async () => {
    const rows = [row()];
    const { rerender } = render(<AgentList rows={rows} truncated={false} canConnect />);
    await screen.findByText("Connected");
    rerender(<AgentList rows={[row()]} truncated={false} canConnect />);
    expect(reads).toHaveBeenCalledTimes(1);
    act(() => announceStatus("agt_1", "disconnecting"));
    expect(screen.getByText("Disconnecting")).toBeInTheDocument();
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("caps the reads, and a row it couldn't read says how to find out", async () => {
    const many = Array.from({ length: MAX_STATUS_READS + 2 }, (_, index) => row({ agent: { ...row().agent, id: `agt_x${index}` } }));
    render(<AgentList rows={many} truncated={false} canConnect />);
    await waitFor(() => expect(screen.getAllByText("Open for status")).toHaveLength(many.length));
    expect(reads).toHaveBeenCalledTimes(MAX_STATUS_READS);
  });

  it("a non-admin gets no link and no guessed status, even with revoked_at set", () => {
    render(<AgentList rows={[row({ canOpen: false, agent: { ...row().agent, revoked_at: 5 } })]} truncated={false} canConnect={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/^(Connected|Disconnecting|Disconnected)$/)).toBeNull();
    expect(reads).not.toHaveBeenCalled();
    expect(screen.getByText("Details are for this organization's admins")).toBeInTheDocument();
  });

  describe("disconnected agents", () => {
    const named = (id: string, name: string, revoked_at: number | null = null) => row({ agent: { ...row().agent, id, name, revoked_at } });
    const initial = { agt_on: "active", agt_old: "disconnected", agt_going: "disconnecting" };
    let answers: Record<string, string> = { ...initial };
    const byStatus = vi.fn(async (url: string) => {
      const id = decodeURIComponent(url.split("/").pop() ?? "");
      return answers[id] ? Response.json({ id, status: answers[id] }) : Response.json({ error: { code: "x" } }, { status: 503 });
    });
    beforeEach(() => {
      byStatus.mockClear();
      vi.stubGlobal("fetch", byStatus);
    });
    afterEach(() => {
      answers = { ...initial };
    });
    const main = () => screen.getAllByRole("list")[0];
    const section = () => screen.getByText(/^Disconnected \(\d+\)$/).closest("details") as HTMLDetailsElement;

    const listed = () => within(main()).queryAllByRole("listitem").map((item) => item.textContent ?? "");
    const tucked = () => within(section()).getAllByRole("listitem").map((item) => item.textContent ?? "");

    it("keeps connected agents and ones never disconnected in the main list, and puts disconnecting and disconnected ones in a closed section with a count", async () => {
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_going", "Rex", 3), named("agt_unknown", "Ivy"), named("agt_old", "Gigi", 2)]} truncated={false} canConnect />);
      expect(await screen.findByText("Disconnected (2)")).toBeInTheDocument();
      expect(section().open).toBe(false);
      await waitFor(() => expect(within(main()).getByText("Open for status")).toBeInTheDocument());
      expect(within(main()).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/agents?agent=agt_on", "/agents?agent=agt_unknown"]);
      expect(within(section()).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/agents?agent=agt_going", "/agents?agent=agt_old"]);
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
      expect(within(section()).getByText("Disconnected")).toBeInTheDocument();
    });

    it("puts an agent the directory marks under Disconnected before its read answers, and never guesses its badge", () => {
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(listed()).toHaveLength(1);
      expect(tucked()).toHaveLength(1);
      expect(within(section()).queryByText("Disconnected")).toBeNull();
    });

    it("a disconnected agent a non-admin can't open still goes under Disconnected, with no link, status or read", () => {
      render(<AgentList rows={[row({ canOpen: false, agent: { ...row().agent, id: "agt_other", name: "Theirs", revoked_at: 2 } }), row({ canOpen: false, agent: { ...row().agent, id: "agt_live", name: "Live" } })]} truncated={false} canConnect={false} />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(listed()).toEqual([expect.stringContaining("Live")]);
      expect(tucked()).toEqual([expect.stringContaining("Theirs")]);
      expect(screen.queryByRole("link")).toBeNull();
      expect(byStatus).not.toHaveBeenCalled();
      expect(within(section()).getByText("Details are for this organization's admins")).toBeInTheDocument();
    });

    it("a disconnected agent whose read failed still goes under Disconnected, and says how to find out", async () => {
      render(<AgentList rows={[named("agt_fails", "Gone", 2)]} truncated={false} canConnect />);
      expect(await within(section()).findByText("Open for status")).toBeInTheDocument();
      expect(screen.queryAllByRole("list")).toHaveLength(1);
    });

    it("spends the capped reads on the main list first, and a disconnected agent past the cap still goes under Disconnected", async () => {
      const newer = Array.from({ length: MAX_STATUS_READS }, (_, index) => named(`agt_new${index}`, `New ${index}`));
      render(<AgentList rows={[named("agt_old", "Gigi", 2), ...newer]} truncated={false} canConnect />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      await waitFor(() => expect(within(section()).getByText("Open for status")).toBeInTheDocument());
      expect(byStatus).toHaveBeenCalledTimes(MAX_STATUS_READS);
      expect(byStatus.mock.calls.some(([url]) => /agt_old$/.test(url))).toBe(false);
      expect(listed()).toHaveLength(MAX_STATUS_READS);
    });

    it("follows the API's read over the directory: a disconnect the directory missed moves, a reconnect it missed stays", async () => {
      answers.agt_missed = "disconnected";
      answers.agt_back = "active";
      render(<AgentList rows={[named("agt_missed", "Missed"), named("agt_back", "Back", 2)]} truncated={false} canConnect />);
      await waitFor(() => expect(tucked()).toEqual([expect.stringContaining("Missed")]));
      expect(listed()).toEqual([expect.stringContaining("Back")]);
      expect(within(main()).getByText("Connected")).toBeInTheDocument();
    });

    it("a read the directory's change contradicts is stale: the row moves at once, drops the old badge and is read again", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("Connected");
      answers.agt_on = "disconnecting";
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9)]} truncated={false} canConnect />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(screen.queryByText("Connected")).toBeNull();
      expect(screen.queryAllByRole("list")).toHaveLength(1);
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
      expect(byStatus).toHaveBeenCalledTimes(2);
    });

    it("a stale disconnected read after a reconnect elsewhere moves the row back and is read again", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      expect(await within(section()).findByText("Disconnected")).toBeInTheDocument();
      answers.agt_old = "active";
      rerender(<AgentList rows={[named("agt_old", "Old")]} truncated={false} canConnect />);
      expect(screen.queryByText(/^Disconnected/)).toBeNull();
      expect(listed()).toEqual([expect.stringContaining("Old")]);
      expect(await within(main()).findByText("Connected")).toBeInTheDocument();
    });

    it("a stale read past the cap says how to find out, rather than keep the old badge", async () => {
      const newer = Array.from({ length: MAX_STATUS_READS - 1 }, (_, index) => named(`agt_new${index}`, `New ${index}`));
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi"), ...newer]} truncated={false} canConnect />);
      await screen.findByText("Connected");
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9), ...newer]} truncated={false} canConnect />);
      expect(within(section()).getByText("Open for status")).toBeInTheDocument();
      await waitFor(() => expect(byStatus).toHaveBeenCalledTimes(MAX_STATUS_READS));
    });

    it("a disconnect the directory hasn't recorded yet goes under Disconnected from the read alone", async () => {
      answers.agt_going = "disconnecting";
      render(<AgentList rows={[named("agt_going", "Rex")]} truncated={false} canConnect />);
      await waitFor(() => expect(within(section()).getByText("Disconnecting")).toBeInTheDocument());
      expect(screen.queryAllByRole("list")).toHaveLength(1);
    });

    it("a read still in flight when the directory changes is replaced by the read asked after it", async () => {
      let release: (value: Response) => void = () => undefined;
      byStatus.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
      answers.agt_on = "disconnected";
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9)]} truncated={false} canConnect />);
      expect(await within(section()).findByText("Disconnected")).toBeInTheDocument();
      await act(async () => release(Response.json({ id: "agt_on", status: "active" })));
      expect(within(section()).getByText("Disconnected")).toBeInTheDocument();
      expect(screen.queryByText("Connected")).toBeNull();
      expect(byStatus).toHaveBeenCalledTimes(2);
    });

    it("a Sheet's answer of active goes stale when the agent is disconnected elsewhere", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      await within(section()).findByText("Disconnected");
      act(() => announceStatus("agt_old", "active"));
      expect(within(main()).getByText("Connected")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_old", "Old")]} truncated={false} canConnect />);
      answers.agt_old = "disconnecting";
      rerender(<AgentList rows={[named("agt_old", "Old", 7)]} truncated={false} canConnect />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(screen.queryByText("Connected")).toBeNull();
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
    });

    it("a Sheet's answer of disconnected goes stale when the agent is reconnected elsewhere", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("Connected");
      act(() => announceStatus("agt_on", "disconnected"));
      rerender(<AgentList rows={[named("agt_on", "Gigi", 3)]} truncated={false} canConnect />);
      expect(within(section()).getByText("Disconnected")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      expect(screen.queryByText(/^Disconnected/)).toBeNull();
      expect(await within(main()).findByText("Connected")).toBeInTheDocument();
    });

    it("keeps a Sheet's own answer across the refresh that follows it", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("Connected");
      act(() => announceStatus("agt_on", "disconnecting"));
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9)]} truncated={false} canConnect />);
      expect(within(section()).getByText("Disconnecting")).toBeInTheDocument();
    });

    it("counts every disconnected agent, and a Sheet's newer answer moves a row either way", async () => {
      answers.agt_old2 = "disconnected";
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_old", "Gigi", 2), named("agt_old2", "Old", 1)]} truncated={false} canConnect />);
      expect(await screen.findByText("Disconnected (2)")).toBeInTheDocument();
      act(() => announceStatus("agt_old", "active"));
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(within(main()).getAllByRole("link").map((link) => link.getAttribute("href"))).toContain("/agents?agent=agt_old");
      act(() => announceStatus("agt_on", "disconnected"));
      expect(screen.getByText("Disconnected (2)")).toBeInTheDocument();
    });
  });

  describe("archived agents (issue 783)", () => {
    const named = (id: string, name: string, revoked_at: number | null = null) => row({ agent: { ...row().agent, id, name, revoked_at } });
    const answers: Record<string, { status: string; archived_at: number | null }> = {
      agt_on: { status: "active", archived_at: null },
      agt_old: { status: "disconnected", archived_at: null },
      agt_hidden: { status: "disconnected", archived_at: 5 },
      // A stale archive on a connected agent never hides it.
      agt_back: { status: "active", archived_at: 5 },
    };
    beforeEach(() => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          const id = decodeURIComponent(url.split("/").pop() ?? "");
          return answers[id] ? Response.json({ id, ...answers[id] }) : Response.json({ error: { code: "x" } }, { status: 503 });
        }),
      );
    });
    const section = (label: RegExp) => screen.getByText(label).closest("details") as HTMLDetailsElement;
    const names = (label: RegExp) => within(section(label)).getAllByRole("listitem").map((item) => item.textContent ?? "");

    it("leaves the default list, and Disconnected, for a closed Archived section with a count, once its read says so", async () => {
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_old", "Old", 2), named("agt_hidden", "Hidden", 3), named("agt_back", "Back")]} truncated={false} canConnect />);
      expect(await screen.findByText("Archived (1)")).toBeInTheDocument();
      expect(section(/^Archived \(/).open).toBe(false);
      expect(names(/^Archived \(/)).toEqual([expect.stringContaining("Hidden")]);
      expect(names(/^Disconnected \(/)).toEqual([expect.stringContaining("Old")]);
      const main = screen.getAllByRole("list")[0];
      expect(within(main).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("Gigi"), expect.stringContaining("Back")]);
      // Still opens as itself, where it's restored.
      expect(within(section(/^Archived \(/)).getByRole("link")).toHaveAttribute("href", "/agents?agent=agt_hidden");
      expect(within(section(/^Archived \(/)).getByText(/history are kept/)).toBeInTheDocument();
    });

    it("stays under Disconnected until a read says it's archived: the directory never does", () => {
      render(<AgentList rows={[named("agt_hidden", "Hidden", 3)]} truncated={false} canConnect />);
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Archived/)).toBeNull();
    });

    it("a Sheet's answer moves a row in and out, and a reconnect brings it back to the list", async () => {
      render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      await within(section(/^Disconnected \(/)).findByText("Disconnected");
      act(() => announceStatus("agt_old", "disconnected", true));
      expect(screen.getByText("Archived (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Disconnected \(/)).toBeNull();
      act(() => announceStatus("agt_old", "disconnected", false));
      expect(screen.getByText("Disconnected (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Archived/)).toBeNull();
      act(() => announceStatus("agt_old", "disconnected", true));
      act(() => announceStatus("agt_old", "active", true));
      expect(screen.queryByText(/^Archived/)).toBeNull();
    });
  });

  it("the empty state offers only what this viewer can do", () => {
    const { rerender } = render(<AgentList rows={[]} truncated={false} canConnect />);
    expect(screen.getByText(/Add one to give it an identity/)).toBeInTheDocument();
    rerender(<AgentList rows={[]} truncated={false} canConnect={false} />);
    expect(screen.queryByText(/Add one to give it an identity/)).toBeNull();
    expect(screen.getByText(/An organization admin can add one/)).toBeInTheDocument();
  });

  it("draws each agent's square from its name as plain text, beside the name, and keeps orange out", () => {
    const { container } = render(<AgentList rows={[row({ agent: { ...row().agent, name: "Code \u202eAgent <b>x</b>" } })]} truncated={false} canConnect />);
    const square = container.querySelector('[data-slot="avatar"]');
    expect(square).toHaveAttribute("aria-hidden", "true");
    expect(square).toHaveAttribute("data-agent", "true");
    expect(square?.textContent).toBe("CA");
    expect(container.querySelector("b")).toBeNull();
    expect(container.innerHTML).not.toMatch(/need/);
  });

  it("offers a person nothing that acts for the agent (decision 268)", async () => {
    render(<AgentList rows={[row()]} truncated={false} canConnect />);
    await screen.findByText("Connected");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when the list was cut", () => {
    render(<AgentList rows={[row()]} truncated canConnect />);
    expect(screen.getByText(/newest 500/)).toBeInTheDocument();
  });
});
