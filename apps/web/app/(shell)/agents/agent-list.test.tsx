import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { AgentList, MAX_STATUS_READS, type AgentRow } from "./agent-list";
import { announceStatus } from "./model";

const row = (over: Partial<AgentRow> = {}): AgentRow => ({ agent: { id: "agt_1", org_id: "org_1", name: "Code Agent", description: null, created_at: 1, revoked_at: null, archived_at: null }, organization: "Acme", canOpen: true, ...over });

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
    expect(await screen.findByText("No check-in available")).toBeInTheDocument();
  });

  it("reads status once, however often it renders, and a Sheet's newer answer replaces it", async () => {
    const rows = [row()];
    const { rerender } = render(<AgentList rows={rows} truncated={false} canConnect />);
    await screen.findByText("No check-in available");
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
    expect(screen.queryByText(/^(No check-in available|Never seen|Last seen .*|Paired|Access enabled|Disconnecting|Access revoked)$/)).toBeNull();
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
    const section = () => screen.getByText(/^Access revoked \(\d+\)$/).closest("details") as HTMLDetailsElement;

    const listed = () => within(main()).queryAllByRole("listitem").map((item) => item.textContent ?? "");
    const tucked = () => within(section()).getAllByRole("listitem").map((item) => item.textContent ?? "");

    it("keeps connected agents and ones never disconnected in the main list, and puts disconnecting and disconnected ones in a closed section with a count", async () => {
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_going", "Rex", 3), named("agt_unknown", "Ivy"), named("agt_old", "Gigi", 2)]} truncated={false} canConnect />);
      expect(await screen.findByText("Access revoked (2)")).toBeInTheDocument();
      expect(section().open).toBe(false);
      await waitFor(() => expect(within(main()).getByText("Open for status")).toBeInTheDocument());
      expect(within(main()).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/agents?agent=agt_on", "/agents?agent=agt_unknown"]);
      expect(within(section()).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/agents?agent=agt_going", "/agents?agent=agt_old"]);
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
      expect(within(section()).getByText("Access revoked")).toBeInTheDocument();
    });

    it("puts an agent the directory marks under Disconnected before its read answers, and never guesses its badge", () => {
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(listed()).toHaveLength(1);
      expect(tucked()).toHaveLength(1);
      expect(within(section()).queryByText("Access revoked")).toBeNull();
    });

    it("a disconnected agent a non-admin can't open still goes under Disconnected, with no link, status or read", () => {
      render(<AgentList rows={[row({ canOpen: false, agent: { ...row().agent, id: "agt_other", name: "Theirs", revoked_at: 2 } }), row({ canOpen: false, agent: { ...row().agent, id: "agt_live", name: "Live" } })]} truncated={false} canConnect={false} />);
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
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
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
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
      expect(within(main()).getByText("No check-in available")).toBeInTheDocument();
    });

    it("a read the directory's change contradicts is stale: the row moves at once, drops the old badge and is read again", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("No check-in available");
      answers.agt_on = "disconnecting";
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9)]} truncated={false} canConnect />);
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(screen.queryByText("No check-in available")).toBeNull();
      expect(screen.queryAllByRole("list")).toHaveLength(1);
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
      expect(byStatus).toHaveBeenCalledTimes(2);
    });

    it("a stale disconnected read after a reconnect elsewhere moves the row back and is read again", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      expect(await within(section()).findByText("Access revoked")).toBeInTheDocument();
      answers.agt_old = "active";
      rerender(<AgentList rows={[named("agt_old", "Old")]} truncated={false} canConnect />);
      expect(screen.queryByText(/^Access revoked/)).toBeNull();
      expect(listed()).toEqual([expect.stringContaining("Old")]);
      expect(await within(main()).findByText("No check-in available")).toBeInTheDocument();
    });

    it("a stale read past the cap says how to find out, rather than keep the old badge", async () => {
      const newer = Array.from({ length: MAX_STATUS_READS - 1 }, (_, index) => named(`agt_new${index}`, `New ${index}`));
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi"), ...newer]} truncated={false} canConnect />);
      await screen.findByText("No check-in available");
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
      expect(await within(section()).findByText("Access revoked")).toBeInTheDocument();
      await act(async () => release(Response.json({ id: "agt_on", status: "active" })));
      expect(within(section()).getByText("Access revoked")).toBeInTheDocument();
      expect(screen.queryByText("No check-in available")).toBeNull();
      expect(byStatus).toHaveBeenCalledTimes(2);
    });

    it("a Sheet's answer of active goes stale when the agent is disconnected elsewhere", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      await within(section()).findByText("Access revoked");
      act(() => announceStatus("agt_old", "active"));
      expect(within(main()).getByText("No check-in available")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_old", "Old")]} truncated={false} canConnect />);
      answers.agt_old = "disconnecting";
      rerender(<AgentList rows={[named("agt_old", "Old", 7)]} truncated={false} canConnect />);
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(screen.queryByText("No check-in available")).toBeNull();
      expect(await within(section()).findByText("Disconnecting")).toBeInTheDocument();
    });

    it("a Sheet's answer of disconnected goes stale when the agent is reconnected elsewhere", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("No check-in available");
      act(() => announceStatus("agt_on", "disconnected"));
      rerender(<AgentList rows={[named("agt_on", "Gigi", 3)]} truncated={false} canConnect />);
      expect(within(section()).getByText("Access revoked")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      expect(screen.queryByText(/^Access revoked/)).toBeNull();
      expect(await within(main()).findByText("No check-in available")).toBeInTheDocument();
    });

    it("keeps a Sheet's own answer across the refresh that follows it", async () => {
      const { rerender } = render(<AgentList rows={[named("agt_on", "Gigi")]} truncated={false} canConnect />);
      await screen.findByText("No check-in available");
      act(() => announceStatus("agt_on", "disconnecting"));
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      rerender(<AgentList rows={[named("agt_on", "Gigi", 9)]} truncated={false} canConnect />);
      expect(within(section()).getByText("Disconnecting")).toBeInTheDocument();
    });

    it("counts every disconnected agent, and a Sheet's newer answer moves a row either way", async () => {
      answers.agt_old2 = "disconnected";
      render(<AgentList rows={[named("agt_on", "Gigi"), named("agt_old", "Gigi", 2), named("agt_old2", "Old", 1)]} truncated={false} canConnect />);
      expect(await screen.findByText("Access revoked (2)")).toBeInTheDocument();
      act(() => announceStatus("agt_old", "active"));
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(within(main()).getAllByRole("link").map((link) => link.getAttribute("href"))).toContain("/agents?agent=agt_old");
      act(() => announceStatus("agt_on", "disconnected"));
      expect(screen.getByText("Access revoked (2)")).toBeInTheDocument();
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
      expect(names(/^Access revoked \(/)).toEqual([expect.stringContaining("Old")]);
      const main = screen.getAllByRole("list")[0];
      expect(within(main).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("Gigi"), expect.stringContaining("Back")]);
      // Still opens as itself, where it's restored.
      expect(within(section(/^Archived \(/)).getByRole("link")).toHaveAttribute("href", "/agents?agent=agt_hidden");
      expect(within(section(/^Archived \(/)).getByText(/history are kept/)).toBeInTheDocument();
    });

    const filed = (id: string, name: string, revoked_at: number | null, archived_at: number | null, over: Partial<AgentRow> = {}) => row({ ...over, agent: { ...row().agent, id, name, revoked_at, archived_at } });

    it("groups from the directory's archived_at before any read, and an agent with none stays under Disconnected", () => {
      render(<AgentList rows={[filed("agt_hidden", "Hidden", 3, 4), filed("agt_old", "Old", 2, null)]} truncated={false} canConnect />);
      expect(names(/^Archived \(/)).toEqual([expect.stringContaining("Hidden")]);
      expect(names(/^Access revoked \(/)).toEqual([expect.stringContaining("Old")]);
    });

    it("groups an archived agent past the read cap, with no read of its own", async () => {
      const fetches = vi.fn(async (url: string) => Response.json({ id: decodeURIComponent(url.split("/").pop() ?? ""), status: "active", archived_at: null }));
      vi.stubGlobal("fetch", fetches);
      const connected = Array.from({ length: MAX_STATUS_READS }, (_, index) => filed(`agt_new${index}`, `New ${index}`, null, null));
      // The 13th row and later: newest first, so these are past every read.
      const late = [filed("agt_late", "Late", 3, 4), filed("agt_later", "Later", 3, null)];
      render(<AgentList rows={[...connected, ...late]} truncated={false} canConnect />);
      await waitFor(() => expect(fetches).toHaveBeenCalledTimes(MAX_STATUS_READS));
      expect(fetches.mock.calls.map(([url]) => url)).not.toContainEqual(expect.stringContaining("agt_late"));
      expect(names(/^Archived \(/)).toEqual([expect.stringContaining("Late")]);
      expect(names(/^Access revoked \(/)).toEqual([expect.stringContaining("Later")]);
    });

    it("a member who isn't an admin sees it as Archived, from the directory alone, with no read and no link", () => {
      const fetches = vi.fn();
      vi.stubGlobal("fetch", fetches);
      render(<AgentList rows={[filed("agt_hidden", "Hidden", 3, 4, { canOpen: false }), filed("agt_old", "Old", 2, null, { canOpen: false })]} truncated={false} canConnect={false} />);
      expect(screen.getByText("Archived (1)")).toBeInTheDocument();
      expect(names(/^Archived \(/)).toEqual([expect.stringContaining("Hidden")]);
      expect(names(/^Access revoked \(/)).toEqual([expect.stringContaining("Old")]);
      expect(within(section(/^Archived \(/)).queryByRole("link")).toBeNull();
      expect(fetches).not.toHaveBeenCalled();
    });

    it("a Sheet's restore shows before the refresh, and the refreshed directory then decides", async () => {
      const { rerender } = render(<AgentList rows={[filed("agt_hidden", "Hidden", 3, 5)]} truncated={false} canConnect />);
      await within(section(/^Archived \(/)).findByText("Access revoked");
      act(() => announceStatus("agt_hidden", "disconnected", false));
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Archived/)).toBeNull();
      rerender(<AgentList rows={[filed("agt_hidden", "Hidden", 3, null)]} truncated={false} canConnect />);
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      // Archived again somewhere else: the directory's new value outranks the older read.
      rerender(<AgentList rows={[filed("agt_hidden", "Hidden", 3, 9)]} truncated={false} canConnect />);
      expect(screen.getByText("Archived (1)")).toBeInTheDocument();
    });

    it("never hides a connected agent, whatever the directory's copy says", async () => {
      render(<AgentList rows={[filed("agt_on", "Gigi", null, 4), filed("agt_back", "Back", null, 4, { canOpen: false })]} truncated={false} canConnect />);
      expect(await screen.findByText("No check-in available")).toBeInTheDocument();
      expect(screen.queryByText(/^Archived/)).toBeNull();
      expect(within(screen.getAllByRole("list")[0]).getAllByRole("listitem")).toHaveLength(2);
    });

    it("a Sheet's answer moves a row in and out, and a reconnect brings it back to the list", async () => {
      render(<AgentList rows={[named("agt_old", "Old", 2)]} truncated={false} canConnect />);
      await within(section(/^Access revoked \(/)).findByText("Access revoked");
      act(() => announceStatus("agt_old", "disconnected", true));
      expect(screen.getByText("Archived (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Access revoked \(/)).toBeNull();
      act(() => announceStatus("agt_old", "disconnected", false));
      expect(screen.getByText("Access revoked (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Archived/)).toBeNull();
      act(() => announceStatus("agt_old", "disconnected", true));
      act(() => announceStatus("agt_old", "active", true));
      expect(screen.queryByText(/^Archived/)).toBeNull();
    });
  });

  describe("last seen, apart from access (issue 841)", () => {
    const answer = (body: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "agt_1", ...body })));

    it("replaces Connected on an active row with when it was last seen, exact time on demand, and no Paired badge", async () => {
      const at = Date.now() - 30_000;
      answer({ status: "active", paired: true, last_seen_at: at, presence: "recent" });
      render(<AgentList rows={[row()]} truncated={false} canConnect />);
      const time = await screen.findByText("Last seen 30 seconds ago");
      expect(time).toHaveAttribute("datetime", new Date(at).toISOString());
      expect(time).toHaveAttribute("title", new Date(at).toLocaleString());
      expect(time.closest("[data-slot=status]")).toHaveAttribute("data-meaning", "done");
      expect(screen.queryByText(/^(Paired|Access enabled|Connected)$/)).toBeNull();
    });

    it("says Never seen for a newly paired agent with no check-in", async () => {
      answer({ status: "active", paired: true, last_seen_at: null, presence: "never" });
      render(<AgentList rows={[row()]} truncated={false} canConnect />);
      expect(await screen.findByText("Never seen")).toBeInTheDocument();
      expect(screen.queryByText("Paired")).toBeNull();
    });

    it("shows a stale agent's time without green, and still in the main list", async () => {
      answer({ status: "active", last_seen_at: Date.now() - 2 * 3_600_000, presence: "stale" });
      render(<AgentList rows={[row()]} truncated={false} canConnect />);
      const time = await screen.findByText("Last seen 2 hours ago");
      expect(time.closest("[data-slot=status]")).toHaveAttribute("data-meaning", "neutral");
      expect(screen.queryByText(/^Access revoked/)).toBeNull();
    });

    it("keeps revoked and archived agents' access state, not their last seen", async () => {
      answer({ status: "disconnected", last_seen_at: Date.now() - 60_000, presence: "recent" });
      render(<AgentList rows={[row({ agent: { ...row().agent, revoked_at: 5 } })]} truncated={false} canConnect />);
      expect(await screen.findByText("Access revoked")).toBeInTheDocument();
      expect(screen.queryByText(/^Last seen/)).toBeNull();
      cleanup();
      answer({ status: "disconnected", archived_at: 7, last_seen_at: Date.now() - 60_000, presence: "recent" });
      render(<AgentList rows={[row({ agent: { ...row().agent, revoked_at: 5, archived_at: 7 } })]} truncated={false} canConnect />);
      expect(await screen.findByText("Archived (1)")).toBeInTheDocument();
      expect(screen.queryByText(/^Last seen/)).toBeNull();
    });

    it("shows a member who can't open the agent no last seen, and reads nothing", () => {
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      render(<AgentList rows={[row({ canOpen: false })]} truncated={false} canConnect={false} />);
      expect(screen.queryByText(/^(Last seen|Never seen|No check-in available)/)).toBeNull();
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("takes a Sheet's newer last seen without reading again", async () => {
      answer({ status: "active", last_seen_at: null, presence: "never" });
      render(<AgentList rows={[row()]} truncated={false} canConnect />);
      await screen.findByText("Never seen");
      act(() => announceStatus("agt_1", "active", false, { last_seen_at: Date.now() - 120_000, presence: "recent" }));
      expect(screen.getByText("Last seen 2 minutes ago")).toBeInTheDocument();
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
    await screen.findByText("No check-in available");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when the list was cut", () => {
    render(<AgentList rows={[row()]} truncated canConnect />);
    expect(screen.getByText(/newest 500/)).toBeInTheDocument();
  });
});
