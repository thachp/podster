import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { CreateWorkroomForm, landingFor, sendsClaimable } from "./create-form";

const upload = vi.hoisted(() => ({ uploadFile: vi.fn() }));
vi.mock("@/lib/uploads/client", () => upload);

/** The form starts from the Small team preset. Tests about the room alone take its openings out first. */
async function clearRoles() {
  for (let left = screen.queryAllByRole("button", { name: /^Remove / }); left.length > 0; left = screen.queryAllByRole("button", { name: /^Remove / })) await userEvent.click(left[0]!);
  expect(screen.queryAllByRole("group", { name: /^Opening / })).toHaveLength(0);
  // Each removal moves focus to Add an opening on the next frame, which would take it from a field being typed in.
  await new Promise((done) => requestAnimationFrame(() => done(null)));
}

const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));

async function submit() {
  render(<CreateWorkroomForm />);
  await userEvent.type(screen.getByLabelText("Name"), "Launch room");
  await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
}

/** The shell's main region, which outlives the form when the new screen replaces it. */
function shellMain() {
  const main = document.createElement("main");
  main.id = "main-content";
  main.tabIndex = -1;
  document.body.appendChild(main);
  return main;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.getElementById("main-content")?.remove();
});

describe("creating a workroom", () => {
  it("goes to the new room", async () => {
    setUrl("/workrooms/new");
    answer(200, { id: "ws_1" });
    await submit();
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_1/overview"));
  });

  it("starts from the Small team preset, and the room is still all the create command sends", async () => {
    setUrl("/workrooms/new");
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if ((init.method ?? "GET") === "GET") return new Response(JSON.stringify({ policy_version: 1 }), { status: 200 });
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "ws_1" }), { status: 200 });
    });
    render(<CreateWorkroomForm />);
    expect(screen.getByRole("button", { name: "Small team" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "2 · Roles · 3 openings" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_1/overview"));
    expect(sent[0]).toEqual({ url: "/api/v1/workspaces", body: { name: "Launch room" } });
    expect(sent.slice(1).map((r) => r.body)).toEqual([
      { policy_version: 1, title: "Product manager", responsibilities: "Plans the work", is_lead: true, catalog_id: "product_manager" },
      { policy_version: 1, title: "Full-stack engineer", responsibilities: "Builds it", capacity: 1, preset: "member", catalog_id: "full_stack_engineer" },
      { policy_version: 1, title: "Code reviewer", responsibilities: "Reads every change", capacity: 1, preset: "member", catalog_id: "code_reviewer" },
    ]);
  });

  it("shows release as Not configured only where the deployment and organization offer it, and offers no release control or link", () => {
    render(<CreateWorkroomForm release="not-configured" />);
    const release = screen.getByRole("region", { name: "Going live" });
    expect(release).toHaveTextContent("Not configured");
    expect(release).toHaveTextContent("A new workroom starts with release off, which publishes nothing.");
    expect(release).toHaveTextContent("switch it on in the workroom's Settings → Code and releases");
    expect(within(release).queryByRole("button")).toBeNull();
    expect(within(release).queryByRole("link")).toBeNull();
  });

  it("shows release as Unavailable while the deployment has it off, implying nothing is or could be served", () => {
    render(<CreateWorkroomForm release="unavailable" />);
    const release = screen.getByRole("region", { name: "Going live" });
    expect(release).toHaveTextContent("Unavailable");
    expect(release).toHaveTextContent("Release isn't available on this Podster deployment");
    expect(release).not.toHaveTextContent("Not configured");
    expect(release).not.toHaveTextContent(/switch it on|address|served|is live|goes live/i);
    expect(within(release).queryByRole("button")).toBeNull();
    expect(within(release).queryByRole("link")).toBeNull();
  });

  it("shows Needs approval when an operator took release from the organization, and says it couldn't check rather than guessing", () => {
    const first = render(<CreateWorkroomForm release="needs-approval" />);
    expect(screen.getByRole("region", { name: "Going live" })).toHaveTextContent("Needs approval");
    expect(screen.getByRole("region", { name: "Going live" })).toHaveTextContent("A Podster operator has taken release away from this organization");
    first.unmount();
    render(<CreateWorkroomForm />);
    const release = screen.getByRole("region", { name: "Going live" });
    expect(release).toHaveTextContent("Couldn't check");
    expect(release).not.toHaveTextContent("Not configured");
  });

  it("says a refusal created nothing", async () => {
    answer(403, { error: { code: "not_allowed" } });
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("no workroom was created");
    expect(alert).toHaveTextContent("admins");
  });

  it("says when the organization has reached its limit", async () => {
    answer(409, { error: { code: "limit_exceeded" } });
    await submit();
    expect(await screen.findByText(/limit of 20 workrooms, so no workroom was created/)).toBeTruthy();
  });

  it("can't say a server error created nothing, because it may have come after the commit", async () => {
    answer(502, { error: { code: "bad_gateway" } });
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Check My workrooms");
    expect(alert).not.toHaveTextContent("no workroom was created");
  });

  describe("focus", () => {
    it("moves to the main region when the new screen replaces the form", async () => {
      const main = shellMain();
      setUrl("/workrooms/new");
      answer(200, { id: "ws_1" });
      const { unmount } = render(<CreateWorkroomForm />);
      await userEvent.type(screen.getByLabelText("Name"), "Launch room");
      await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_1/overview"));
      expect(main).not.toHaveFocus();
      unmount();
      expect(main).toHaveFocus();
    });

    it("leaves focus alone if someone has already moved on", async () => {
      shellMain();
      const elsewhere = document.body.appendChild(document.createElement("button"));
      setUrl("/workrooms/new");
      answer(200, { id: "ws_1" });
      const { unmount } = render(<CreateWorkroomForm />);
      await userEvent.type(screen.getByLabelText("Name"), "Launch room");
      await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_1/overview"));
      elsewhere.focus();
      unmount();
      expect(elsewhere).toHaveFocus();
      elsewhere.remove();
    });

    it("stays on the button through a refusal, which is announced", async () => {
      const main = shellMain();
      answer(403, { error: { code: "not_allowed" } });
      const { unmount } = render(<CreateWorkroomForm />);
      await userEvent.type(screen.getByLabelText("Name"), "Launch room");
      const button = screen.getByRole("button", { name: "Create workroom" });
      button.focus();
      await userEvent.keyboard("{Enter}");
      expect(await screen.findByRole("alert")).toHaveTextContent("no workroom was created");
      expect(button).toHaveFocus();
      expect(button).not.toHaveAttribute("aria-disabled");
      unmount();
      expect(main).not.toHaveFocus();
    });

    it("stays on the field through a refusal, which is announced", async () => {
      answer(403, { error: { code: "not_allowed" } });
      render(<CreateWorkroomForm />);
      await userEvent.type(screen.getByLabelText("Name"), "Launch room{Enter}");
      expect(await screen.findByRole("alert")).toHaveTextContent("no workroom was created");
      expect(screen.getByLabelText("Name")).toHaveFocus();
    });

    it("keeps focus on the button while sending, and a second press sends nothing", async () => {
      let finish = (_: Response) => {};
      const send = vi.fn(() => new Promise<Response>((done) => (finish = done)));
      vi.stubGlobal("fetch", send);
      render(<CreateWorkroomForm />);
      await userEvent.type(screen.getByLabelText("Name"), "Launch room");
      screen.getByRole("button", { name: "Create workroom" }).focus();
      await userEvent.keyboard("{Enter}");
      const sending = screen.getByRole("button", { name: "Creating…" });
      expect(sending).toHaveFocus();
      expect(sending).toHaveAttribute("aria-disabled", "true");
      await userEvent.keyboard("{Enter}");
      expect(send).toHaveBeenCalledTimes(1);
      finish(new Response(JSON.stringify({ error: { code: "not_allowed" } }), { status: 403 }));
      await screen.findByRole("alert");
    });
  });
});

describe("the goal and context", () => {
  const sent: unknown[] = [];
  const stub = () => {
    sent.length = 0;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit = {}) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
    });
  };

  it("sends them trimmed, and leaves out what's empty", async () => {
    stub();
    render(<CreateWorkroomForm />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.type(screen.getByLabelText("Goal (optional)"), "  Ship it ");
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    await vi.waitFor(() => expect(sent).toEqual([{ name: "Launch room", goal: "Ship it" }]));
  });

  it("won't create with a goal that's too long", async () => {
    stub();
    render(<CreateWorkroomForm />);
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.click(screen.getByLabelText("Goal (optional)"));
    await userEvent.paste("x".repeat(2049));
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    expect(screen.getByText(/A goal can be up to/)).toBeInTheDocument();
  });
});

describe("role openings when creating a workroom", () => {
  const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
  let failRole: number;
  let repoAnswer: () => Response;
  const stub = () => {
    sent.length = 0;
    failRole = 0;
    repoAnswer = () => new Response("{}", { status: 200 });
    let roleCalls = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") return new Response(JSON.stringify({ policy_version: 3 + roleCalls }), { status: 200 });
      sent.push({ method, url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("idempotency-key") });
      if (url.endsWith("/roles")) {
        roleCalls += 1;
        if (roleCalls === failRole) return new Response(JSON.stringify({ error: { code: "invalid_argument" } }), { status: 400 });
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/repository")) return repoAnswer();
      return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
    });
  };
  const fill = async (group: HTMLElement, title: string, responsibilities: string) => {
    await userEvent.type(within(group).getByLabelText("Title"), title);
    await userEvent.type(within(group).getByLabelText("Responsibilities"), responsibilities);
  };

  it("fills the Full team preset, and a changed row leaves neither preset pressed", async () => {
    render(<CreateWorkroomForm />);
    await userEvent.click(screen.getByRole("button", { name: "Full team" }));
    expect(screen.getByRole("button", { name: "Full team" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("group", { name: /^Opening \d+$/ })).toHaveLength(6);
    expect(screen.getByRole("heading", { name: "2 · Roles · 7 openings" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More openings for Backend engineer" }));
    expect(screen.getByRole("heading", { name: "2 · Roles · 8 openings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Full team" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Small team" })).toHaveAttribute("aria-pressed", "false");
    // The lead is the one opening with Coordinator access, and has no stepper or access choice.
    const lead = screen.getByRole("group", { name: "Opening 1" });
    expect(lead).toHaveTextContent("Coordinator access");
    expect(within(lead).queryByRole("combobox")).toBeNull();
    expect(within(lead).queryByRole("button", { name: /openings for/ })).toBeNull();
  });

  it("adds a suggested role from the picker, and offers the lead only while there's none", async () => {
    render(<CreateWorkroomForm />);
    await userEvent.click(screen.getByRole("button", { name: "+ Add a role" }));
    const picks = screen.getByRole("group", { name: "Roles to add" });
    expect(within(picks).queryByRole("button", { name: /Product manager/ })).toBeNull();
    expect(within(picks).queryByRole("button", { name: /Full-stack engineer/ })).toBeNull();
    await userEvent.click(within(picks).getByRole("button", { name: /Security reviewer/ }));
    const added = screen.getByRole("group", { name: "Opening 4" });
    expect(within(added).getByLabelText("Title")).toHaveValue("Security reviewer");
    expect(within(added).getByLabelText("Access for Security reviewer")).toHaveValue("guest");
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Remove Product manager" }));
    expect(within(screen.getByRole("group", { name: "Roles to add" })).getByRole("button", { name: /Product manager/ })).toBeInTheDocument();
  });

  it("adds openings after the room, each against the version it read, including one lead", async () => {
    setUrl("/workrooms/new");
    stub();
    render(<CreateWorkroomForm />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.click(screen.getByRole("button", { name: "+ Add a role" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Roles to add" })).getByRole("button", { name: /Product manager/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add an opening" }));
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    await fill(screen.getByRole("group", { name: "Opening 2" }), "Engineer", "Builds it");
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
    expect(sent.map((r) => r.url)).toEqual(["/api/v1/workspaces", "/api/v1/workspaces/ws_new/roles", "/api/v1/workspaces/ws_new/roles"]);
    // A suggestion carries its catalog ID; a blank row the person filled in carries none, whatever its title.
    expect(sent[1]?.body).toEqual({ policy_version: 3, title: "Product manager", responsibilities: "Plans the work", is_lead: true, catalog_id: "product_manager" });
    expect(sent[2]?.body).toEqual({ policy_version: 4, title: "Engineer", responsibilities: "Builds it", capacity: 1, preset: "member" });
  });

  it("offers the public-claim switch only for a public room and a preset that can take it, and goes to Settings, General to publish", async () => {
    setUrl("/workrooms/new");
    stub();
    render(<CreateWorkroomForm />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.click(screen.getByRole("button", { name: "Add an opening" }));
    await userEvent.click(screen.getByRole("button", { name: "Add an opening" }));
    const [first, second] = [screen.getByRole("group", { name: "Opening 1" }), screen.getByRole("group", { name: "Opening 2" })];
    const claimable = (group: HTMLElement) => within(group).queryByRole("checkbox", { name: /Claimable from the public page/ });
    await fill(first, "Helper", "Helps");
    await fill(second, "Engineer", "Builds it");
    // A private room offers neither Public participant nor the switch.
    expect(within(first).queryByRole("option", { name: "Public participant access" })).toBeNull();
    await userEvent.selectOptions(within(second).getByLabelText("Access for Engineer"), "guest");
    expect(claimable(second)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Public" }));
    expect(screen.getByRole("note")).toHaveTextContent(/nothing is public until you confirm it there/);
    await userEvent.selectOptions(within(first).getByLabelText("Access for Helper"), "public_participant");
    await userEvent.click(claimable(first)!);
    await userEvent.click(claimable(second)!);
    // Moved back to a preset that can't take it, so it isn't offered or sent.
    await userEvent.selectOptions(within(second).getByLabelText("Access for Engineer"), "member");
    expect(claimable(second)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    // The test router keeps no hash; `landingFor` below checks it.
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/settings"));
    // Creating sends nothing about visibility: the room starts private.
    expect(sent[0]?.body).toEqual({ name: "Launch room" });
    expect(sent[1]?.body).toEqual({ policy_version: 3, title: "Helper", responsibilities: "Helps", capacity: 1, preset: "public_participant", publicly_claimable: true });
    expect(sent[2]?.body).toEqual({ policy_version: 4, title: "Engineer", responsibilities: "Builds it", capacity: 1, preset: "member" });
  });

  it("never sends the switch for the lead", () => {
    expect(sendsClaimable({ claimable: true, preset: "guest", isLead: true }, "public")).toBe(false);
    expect(sendsClaimable({ claimable: true, preset: "guest", isLead: false }, "public")).toBe(true);
    expect(sendsClaimable({ claimable: true, preset: "guest", isLead: false }, "private")).toBe(false);
    expect(landingFor("ws_1", "private")).toBe("/w/ws_1/overview");
    expect(landingFor("ws_1", "public")).toBe("/w/ws_1/settings#general-visibility");
  });

  const setUp = async (titles: string[], props: Parameters<typeof CreateWorkroomForm>[0] = {}, before?: () => Promise<void>) => {
    render(<CreateWorkroomForm {...props} />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    let n = 0;
    for (const title of titles) {
      n += 1;
      await userEvent.click(screen.getByRole("button", { name: "Add an opening" }));
      await fill(screen.getByRole("group", { name: `Opening ${n}` }), title, "x");
    }
    await before?.();
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
  };

  it("says a refused opening wasn't added, keeps the room, and won't make a second", async () => {
    setUrl("/workrooms/new");
    stub();
    failRole = 2;
    await setUp(["One", "Two"]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("1 of 2 openings are confirmed");
    expect(alert).toHaveTextContent("These weren't added: Two");
    expect(within(alert).getByRole("link", { name: "Go to Team" })).toHaveAttribute("href", "/w/ws_new/team");
    expect(within(alert).queryByRole("button", { name: "Try those again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    expect(screen.getByRole("group", { name: "Opening 1" }).closest("fieldset")).toBeDisabled();
    expect(sent.filter((r) => r.url === "/api/v1/workspaces")).toHaveLength(1);
    await vi.waitFor(() => expect(alert.parentElement).toHaveFocus());
  });

  it("says check Team after an unknown outcome, and retries only those with the same key", async () => {
    setUrl("/workrooms/new");
    const keys: (string | null)[] = [];
    let failing = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") return new Response(JSON.stringify({ policy_version: 3 }), { status: 200 });
      if (url.endsWith("/roles")) {
        keys.push(new Headers(init.headers).get("idempotency-key"));
        if (failing) return new Response(JSON.stringify({ error: { code: "bad_gateway" } }), { status: 502 });
        // The first attempt had landed, so the same key with a newer version is a different request.
        return new Response(JSON.stringify({ error: { code: "idempotency_mismatch" } }), { status: 422 });
      }
      return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
    });
    await setUp(["One"]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("check Team before adding them yourself: One");
    failing = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Try those again" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  const scripted = (answers: (() => Response)[]) => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") return new Response(JSON.stringify({ policy_version: 3 }), { status: 200 });
      if (url.endsWith("/roles")) return (answers.shift() ?? (() => new Response("{}", { status: 200 })))();
      return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
    });
  };
  const refusal = (status: number, code: string) => () => new Response(JSON.stringify({ error: { code } }), { status });

  it("keeps an opening unknown when a retry is refused, because the first attempt may have gone through", async () => {
    setUrl("/workrooms/new");
    scripted([refusal(502, "bad_gateway"), refusal(401, "unauthorized")]);
    await setUp(["One"]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("check Team before adding them yourself: One");
    await userEvent.click(within(alert).getByRole("button", { name: "Try those again" }));
    await vi.waitFor(() => expect(within(alert).getByRole("button", { name: "Try those again" })).toHaveTextContent("Try those again"));
    expect(alert).toHaveTextContent("check Team before adding them yourself: One");
    expect(alert).not.toHaveTextContent("weren't added");
  });

  it("says to wait after too many requests, stops sending, and offers what wasn't tried", async () => {
    setUrl("/workrooms/new");
    scripted([refusal(429, "rate_limited")]);
    await setUp(["One", "Two"]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("wait a minute");
    expect(alert).toHaveTextContent("haven't been tried yet: One, Two");
    expect(within(alert).getByRole("button", { name: "Try those again" })).toBeInTheDocument();
  });

  it("never sends a public-claim choice hidden by switching back to Private", async () => {
    setUrl("/workrooms/new");
    stub();
    render(<CreateWorkroomForm />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    await userEvent.click(screen.getByRole("button", { name: "Public" }));
    await userEvent.click(screen.getByRole("button", { name: "Add an opening" }));
    const group = screen.getByRole("group", { name: "Opening 1" });
    await fill(group, "Helper", "Helps");
    await userEvent.selectOptions(within(group).getByLabelText("Access for Helper"), "guest");
    await userEvent.click(within(group).getByRole("checkbox", { name: /Claimable from the public page/ }));
    await userEvent.click(screen.getByRole("button", { name: "Private" }));
    expect(within(group).queryByRole("checkbox", { name: /Claimable from the public page/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Create workroom" }));
    await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
    expect(sent[1]?.body).toEqual({ policy_version: 3, title: "Helper", responsibilities: "Helps", capacity: 1, preset: "guest" });
  });

  it("keeps the room, and never offers Create again, when something after it throws", async () => {
    setUrl("/workrooms/new");
    stub();
    // The create request takes the first key; the opening's key, inside the steps after the room exists, throws.
    const real = crypto.randomUUID.bind(crypto);
    const spy = vi
      .spyOn(crypto, "randomUUID")
      .mockImplementationOnce(() => real())
      .mockImplementationOnce(() => {
        throw new Error("no randomness");
      });
    try {
      await setUp(["One"]);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Your workroom was created");
      expect(alert).toHaveTextContent("haven't been tried yet: One");
      expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
      fireEvent.submit(screen.getByRole("button", { name: "Create workroom" }).closest("form")!);
      expect(sent.filter((r) => r.url === "/api/v1/workspaces")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  describe("trying again after the room exists", () => {
    const ok = () => new Response("{}", { status: 200 });
    const routed = (answers: { roles?: (() => Response)[]; repository?: (() => Response)[] }) => {
      sent.length = 0;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? "GET";
        if (method === "GET") return new Response(JSON.stringify({ policy_version: 3 }), { status: 200 });
        sent.push({ method, url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("idempotency-key") });
        if (url.endsWith("/roles")) return (answers.roles?.shift() ?? ok)();
        if (url.endsWith("/repository")) return (answers.repository?.shift() ?? ok)();
        return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
      });
    };
    const sends = (end: string) => sent.filter((r) => r.url.endsWith(end));
    const uploaded = { ok: true, data: { id: "file_1", state: "scanning", size: 1, sha256: "x" } };
    const withRepoAndFile = async () => {
      await userEvent.click(screen.getByRole("radio", { name: /New repository/ }));
      await userEvent.click(screen.getByRole("checkbox", { name: /Create it public on GitHub/ }));
      await userEvent.upload(screen.getByLabelText("Files agents should read"), new File(["a"], "spec.md"));
    };
    const tryAgain = async () => userEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Try those again" }));

    it("after too many requests on the openings, sends what wasn't added and goes to the room", async () => {
      setUrl("/workrooms/new");
      routed({ roles: [refusal(429, "rate_limited")] });
      await setUp(["One", "Two"]);
      await tryAgain();
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(sends("/roles").map((r) => (r.body as { title: string }).title)).toEqual(["One", "One", "Two"]);
    });

    it("sends only the unknown opening again, never the file or the repository that succeeded", async () => {
      setUrl("/workrooms/new");
      routed({ roles: [refusal(502, "bad_gateway"), refusal(422, "idempotency_mismatch")] });
      upload.uploadFile.mockReset().mockResolvedValue(uploaded);
      await setUp(["One"], { repo: "available" }, withRepoAndFile);
      expect(await screen.findByRole("alert")).toHaveTextContent("check Team before adding them yourself: One");
      await tryAgain();
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(sends("/roles")).toHaveLength(2);
      expect(sends("/roles")[1]?.key).toBe(sends("/roles")[0]?.key);
      expect(sends("/repository")).toHaveLength(1);
      expect(upload.uploadFile).toHaveBeenCalledTimes(1);
    });

    it("after too many requests on the repository, asks again and only then uploads the file", async () => {
      setUrl("/workrooms/new");
      routed({ repository: [refusal(429, "rate_limited")] });
      upload.uploadFile.mockReset().mockResolvedValue(uploaded);
      await setUp([], { repo: "available" }, withRepoAndFile);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("wait a minute");
      expect(alert).toHaveTextContent("haven't been tried yet: the repository, spec.md");
      expect(upload.uploadFile).not.toHaveBeenCalled();
      await tryAgain();
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(sends("/repository")).toHaveLength(2);
      expect(sends("/repository")[1]?.key).toBe(sends("/repository")[0]?.key);
      expect(upload.uploadFile).toHaveBeenCalledTimes(1);
    });

    it("after too many requests on a file, uploads it again, and asks for nothing else again", async () => {
      setUrl("/workrooms/new");
      routed({});
      upload.uploadFile.mockReset().mockResolvedValueOnce({ ok: false, status: 429, code: "rate_limited" }).mockResolvedValue(uploaded);
      await setUp(["One"], { repo: "available" }, withRepoAndFile);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("haven't been tried yet: spec.md");
      await tryAgain();
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(upload.uploadFile).toHaveBeenCalledTimes(2);
      expect(sends("/roles")).toHaveLength(1);
      expect(sends("/repository")).toHaveLength(1);
    });

    it("never uploads a file whose arrival is unknown again, while another step is tried again", async () => {
      setUrl("/workrooms/new");
      routed({ roles: [refusal(502, "bad_gateway"), refusal(422, "idempotency_mismatch")] });
      upload.uploadFile.mockReset().mockResolvedValueOnce({ ok: false, status: 0, code: "upload_outcome_unknown" }).mockResolvedValue(uploaded);
      await setUp(["One"], {}, async () => {
        await userEvent.upload(screen.getByLabelText("Files agents should read"), new File(["a"], "spec.md"));
      });
      expect(await screen.findByRole("alert")).toHaveTextContent("check Brief before uploading them again: spec.md");
      await tryAgain();
      await vi.waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("1 of 1 openings are confirmed"));
      expect(sends("/roles")).toHaveLength(2);
      expect(upload.uploadFile).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert")).toHaveTextContent("check Brief before uploading them again: spec.md");
      expect(currentUrl()).toBe("/workrooms/new");
    });
  });

  it("locks every field while sending, and says where to change them after", async () => {
    setUrl("/workrooms/new");
    let release: (value: Response) => void = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if ((init.method ?? "GET") === "GET") return new Response(JSON.stringify({ policy_version: 3 }), { status: 200 });
      if (url.endsWith("/roles")) return new Promise<Response>((resolve) => (release = resolve));
      return new Response(JSON.stringify({ id: "ws_new" }), { status: 200 });
    });
    await setUp(["One"]);
    const title = within(screen.getByRole("group", { name: "Opening 1" })).getByLabelText("Title");
    await vi.waitFor(() => expect(screen.getByText(/Adding opening 1 of 1/)).toBeInTheDocument());
    expect(title).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    await userEvent.type(title, "changed");
    expect(title).toHaveValue("One");
    // The controls that can't be read-only say so, and do nothing. Each matters, so press each.
    const group = within(screen.getByRole("group", { name: "Opening 1" }));
    const preset = group.getByLabelText("Access for One");
    const more = group.getByRole("button", { name: "More openings for One" });
    const remove = group.getByRole("button", { name: "Remove One" });
    for (const control of [preset, more, remove]) expect(control).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(preset, { target: { value: "guest" } });
    expect(preset).toHaveValue("member");
    fireEvent.click(more);
    expect(group.getByText("1 opening")).toBeInTheDocument();
    fireEvent.click(remove);
    expect(screen.getByRole("group", { name: "Opening 1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Full team" }));
    expect(screen.queryByRole("group", { name: "Opening 2" })).toBeNull();
    release(new Response(JSON.stringify({ error: { code: "invalid_argument" } }), { status: 400 }));
    await screen.findByRole("alert");
    expect(screen.getByText(/Change its goal and brief on its Brief, and its name in its settings/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
  });

  it("caps what it will send at once", async () => {
    render(<CreateWorkroomForm />);
    await clearRoles();
    const add = screen.getByRole("button", { name: "Add an opening" });
    for (let i = 0; i < 20; i++) await userEvent.click(add);
    expect(add).toHaveAttribute("aria-disabled", "true");
    // Marked rather than disabled, so focus stays, and pressing it adds nothing.
    expect(add).toHaveFocus();
    await userEvent.click(add);
    expect(screen.queryByRole("group", { name: "Opening 21" })).toBeNull();
    expect(screen.getByText(/You can add 20 here/)).toBeInTheDocument();
  });

  it("explains why a blank opening stops creating, and keeps focus when one is removed", async () => {
    render(<CreateWorkroomForm />);
    await clearRoles();
    await userEvent.type(screen.getByLabelText("Name"), "Launch room");
    const add = screen.getByRole("button", { name: "Add an opening" });
    await userEvent.click(add);
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    expect(screen.getByText("Finish or remove each opening above to create this workroom.")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Opening 1" })).getByText("Give it a title.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove opening 1" }));
    await vi.waitFor(() => expect(add).toHaveFocus());
    expect(screen.getByRole("button", { name: "Create workroom" })).toBeEnabled();
    expect(screen.getByText(/Creating this doesn't launch agents/)).toBeInTheDocument();
  });

  describe("a new repository", () => {
    const choose = async () => {
      await userEvent.click(screen.getByRole("radio", { name: /New repository/ }));
    };

    it("isn't offered while managed repositories are off, or taken back from the organization", () => {
      const first = render(<CreateWorkroomForm repo="off" />);
      expect(screen.getByRole("radio", { name: /New repository/ })).toBeDisabled();
      expect(screen.getByRole("radio", { name: /No repository for now/ })).toBeChecked();
      expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("Not available on this Podster deployment");
      first.unmount();
      render(<CreateWorkroomForm repo="taken-back" />);
      expect(screen.getByRole("radio", { name: /New repository/ })).toBeDisabled();
      expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("taken managed repositories away");
      // "Use my GitHub repository" only while the gateway answers its installations read, which this page has no answer from.
      expect(screen.queryByText(/my GitHub repository/i)).toBeNull();
    });

    it("suggests a name, won't create until it's confirmed public, then asks for it after the openings", async () => {
      setUrl("/workrooms/new");
      stub();
      await setUp(["One"], { repo: "available" }, async () => {
        await choose();
        expect(screen.getByLabelText("Repository name")).toHaveValue("launch-room");
        expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("public on GitHub");
        expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("The owner and admins grant push or merge in the workroom's Settings → Code and releases.");
        expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
        await userEvent.click(screen.getByRole("checkbox", { name: /Create it public on GitHub/ }));
        expect(screen.getByRole("heading", { name: "3 · Results and review" }).closest("section")).toHaveTextContent("code in the new repository");
      });
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(sent.map((r) => r.url)).toEqual(["/api/v1/workspaces", "/api/v1/workspaces/ws_new/roles", "/api/v1/workspaces/ws_new/repository"]);
      expect(sent[2]?.body).toEqual({ name: "launch-room", visibility: "public" });
      expect(sent[2]?.key).toBeTruthy();
    });

    it("says plainly why it wasn't asked for, keeps the room, and points to Code and releases", async () => {
      setUrl("/workrooms/new");
      stub();
      repoAnswer = () => new Response(JSON.stringify({ error: { code: "name_reserved" } }), { status: 409 });
      await setUp([], { repo: "available" }, async () => {
        await choose();
        await userEvent.click(screen.getByRole("checkbox", { name: /Create it public on GitHub/ }));
      });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Your workroom was created. Don't create it again.");
      expect(alert).toHaveTextContent("The repository wasn't asked for. That name is reserved");
      expect(within(alert).queryByRole("button", { name: "Try those again" })).toBeNull();
      expect(within(alert).getByRole("link", { name: "Go to Code and releases" })).toHaveAttribute("href", "/w/ws_new/settings?section=code");
      expect(sent.filter((r) => r.url === "/api/v1/workspaces")).toHaveLength(1);
    });

    it("asks again with the same key after an unknown outcome", async () => {
      setUrl("/workrooms/new");
      stub();
      repoAnswer = () => new Response(JSON.stringify({ error: { code: "bad_gateway" } }), { status: 502 });
      await setUp([], { repo: "unknown" }, async () => {
        await choose();
        expect(screen.getByRole("region", { name: "Code" })).toHaveTextContent("We couldn't check whether managed repositories are available");
        await userEvent.click(screen.getByRole("checkbox", { name: /Create it public on GitHub/ }));
      });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("We can't tell whether the repository was asked for");
      repoAnswer = () => new Response(JSON.stringify({ error: { code: "repo_request_exists" } }), { status: 409 });
      await userEvent.click(within(alert).getByRole("button", { name: "Try those again" }));
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      const asks = sent.filter((r) => r.url.endsWith("/repository"));
      expect(asks).toHaveLength(2);
      expect(asks[1]?.key).toBe(asks[0]?.key);
    });
  });

  describe("files agents should read", () => {
    const choose = async (...files: File[]) => userEvent.upload(screen.getByLabelText("Files agents should read"), files);

    it("uploads each after the room, and goes to it once all arrived", async () => {
      setUrl("/workrooms/new");
      stub();
      upload.uploadFile.mockReset().mockResolvedValue({ ok: true, data: { id: "file_1", state: "scanning", size: 3, sha256: "x" } });
      await setUp([], {}, async () => {
        await choose(new File(["abc"], "spec.md"), new File(["def"], "menu.pdf"));
        expect(screen.getByRole("list", { name: "Files to upload" })).toHaveTextContent("spec.md");
        await userEvent.click(screen.getByRole("button", { name: "Remove menu.pdf" }));
        await new Promise((done) => requestAnimationFrame(() => done(null)));
      });
      await vi.waitFor(() => expect(currentUrl()).toBe("/w/ws_new/overview"));
      expect(upload.uploadFile).toHaveBeenCalledTimes(1);
      expect(upload.uploadFile.mock.calls[0]?.[0]).toBe("ws_new");
      expect((upload.uploadFile.mock.calls[0]?.[1] as File).name).toBe("spec.md");
    });

    it("won't create with a file over 100 MB", async () => {
      render(<CreateWorkroomForm />);
      await clearRoles();
      await userEvent.type(screen.getByLabelText("Name"), "Launch room");
      const big = new File(["x"], "huge.zip");
      Object.defineProperty(big, "size", { value: 100_000_001 });
      await choose(big);
      expect(screen.getByText(/Remove it to create this workroom/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Create workroom" })).toBeDisabled();
    });

    it("says which weren't uploaded and why, and never sends one whose arrival is unknown again", async () => {
      setUrl("/workrooms/new");
      stub();
      upload.uploadFile
        .mockReset()
        .mockResolvedValueOnce({ ok: false, status: 400, code: "executable_refused" })
        .mockResolvedValueOnce({ ok: false, status: 0, code: "upload_outcome_unknown" });
      await setUp([], {}, async () => {
        await choose(new File(["a"], "setup.exe"), new File(["b"], "notes.txt"));
      });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("setup.exe wasn't uploaded. Podster doesn't take programs");
      expect(alert).toHaveTextContent("check Brief before uploading them again: notes.txt");
      expect(within(alert).queryByRole("button", { name: "Try those again" })).toBeNull();
      expect(within(alert).getByRole("link", { name: "Go to Brief" })).toHaveAttribute("href", "/w/ws_new/overview");
      expect(upload.uploadFile).toHaveBeenCalledTimes(2);
    });
  });
});
