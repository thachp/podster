import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { RoomVersionScope } from "@/lib/room-version";
import { TagsEditor } from "../overview/tags-editor";
import { AutoAcceptSwitch } from "./applications";
import { IdeasLimit } from "./ideas-limit";
import { PlanningSwitch } from "./planning-switch";
import { ReviewPolicy } from "./review-policy";
import { RunnerRulesForm } from "./runner-rules";
import type { RunnerRules, RunnerRulesAnswer } from "./runner-rules-model";
import { ShipSwitch } from "./ship-switch";

// Issue 1386 (staging, after PR 1379): a form that sends a whole value composed from what the page read, such as the room's
// whole tag list, lost our own first change when a second went before the page's refresh landed, because the second now
// carries the version the first left and the server accepts it. The architect's ruling: compose it from our latest known
// state, never absorb someone else's change. Each form here is checked both ways: two of our own changes in a row keep both,
// and someone else's change in between is still refused as stale and leaves their change standing.

const ROOM = "/api/v1/workspaces/ws_1";
const RULES = `${ROOM}/runner-rules`;
const IDEAS = `${ROOM}/ideas/settings`;

const RULES_READ: RunnerRules = { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null };

/** The server: one policy version every accepted change moves by one, as Rust does, and the values it keeps. */
let server: { version: number; tags: string[]; rules: RunnerRules; revision: number };
const sent: { method: string; url: string; body: Record<string, unknown> | null }[] = [];

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  server = { version: 4, tags: ["rust"], rules: { ...RULES_READ }, revision: 1 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    sent.push({ method, url, body });
    if (method === "GET") return Response.json({ policy_version: server.version });
    // Every command here has a body; one without is a mistake in the test.
    if (body === null) return Response.json({ error: { code: "invalid_argument" } }, { status: 400 });
    // The public-claims commands send no version: they're accepted and move it all the same.
    if ("policy_version" in body && body.policy_version !== server.version) return Response.json({ error: { code: "version_conflict" } }, { status: 409 });
    server.version += 1;
    if (url === `${ROOM}/tags`) {
      server.tags = body.tags as string[];
      return Response.json({ tags: server.tags });
    }
    if (url === RULES) {
      const { policy_version: _version, ...rules } = body;
      server.rules = rules as RunnerRules;
      server.revision += 1;
      return Response.json({ workspace_id: "ws_1", revision: server.revision, schema: 1, rules: server.rules, policy_version: server.version } satisfies RunnerRulesAnswer);
    }
    return Response.json({});
  });
});
afterEach(() => vi.unstubAllGlobals());

const commands = () => sent.filter((request) => request.method !== "GET");
const STALE = /changed while you were working/;

describe("the room's tags", () => {
  const show = (tags = ["rust"], version = 4) => <TagsEditor roomId="ws_1" policyVersion={version} canEdit tags={tags} />;
  const add = async (tag: string) => {
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), `${tag}{Enter}`);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "New tag" })).toHaveValue(""));
  };
  const chips = () => within(screen.getByRole("list", { name: "Tags" })).getAllByRole("listitem").map((item) => item.textContent);

  it("keep both of two tags added before the page's refresh lands", async () => {
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    await add("beta");
    expect(screen.queryByText(STALE)).toBeNull();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, tags: ["rust", "alpha"] },
      { policy_version: 5, tags: ["rust", "alpha", "beta"] },
    ]);
    expect(server.tags).toEqual(["rust", "alpha", "beta"]);
    expect(chips()).toEqual(["rust", "alpha", "beta"]);
  });

  it("keep a tag just added when another is removed before the refresh lands", async () => {
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Remove tag rust" }));
    expect(await screen.findByText(/Removed the tag/)).toBeInTheDocument();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, tags: ["rust", "alpha"] },
      { policy_version: 5, tags: ["alpha"] },
    ]);
    expect(server.tags).toEqual(["alpha"]);
  });

  it("are refused as stale when someone else changed them between two of ours, and theirs stands", async () => {
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    // Someone else's change, landing on the server after ours and before our next.
    server.tags = ["go"];
    server.version += 1;
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "beta{Enter}");
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().map((request) => request.body?.policy_version)).toEqual([4, 4]);
    expect(server.tags).toEqual(["go"]);
  });

  it("are refused as stale after a change of ours sent without a version, rather than taking one they can't vouch for", async () => {
    render(
      <RoomVersionScope>
        <AutoAcceptSwitch roomId="ws_1" on archived={false} />
        {show()}
      </RoomVersionScope>,
    );
    await userEvent.click(screen.getByRole("switch", { name: "Accept claims automatically" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    // Nobody else changed anything, but a read couldn't tell ours from theirs, so the tags go at the page's version, unread.
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "beta{Enter}");
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().at(-1)?.body).toEqual({ policy_version: 4, tags: ["rust", "beta"] });
    expect(sent.filter((request) => request.method === "GET")).toHaveLength(0);
    expect(server.tags).toEqual(["rust"]);
  });

  it("keep our first tag when the editor is drawn again from the old read before the refresh lands", async () => {
    const { rerender } = render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    // Another Settings section and back: the editor goes, then comes again with the page's old read.
    rerender(<RoomVersionScope>{null}</RoomVersionScope>);
    rerender(<RoomVersionScope>{show()}</RoomVersionScope>);
    expect(chips()).toEqual(["rust", "alpha"]);
    await add("beta");
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, tags: ["rust", "alpha"] },
      { policy_version: 5, tags: ["rust", "alpha", "beta"] },
    ]);
    expect(server.tags).toEqual(["rust", "alpha", "beta"]);
  });

  it("compose from the page's read once it's newer than our change, someone else's later change included", async () => {
    const { rerender } = render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    // Someone else's change after ours, which the page's refresh shows.
    server.tags = ["go"];
    server.version += 1;
    rerender(<RoomVersionScope>{show(["go"], server.version)}</RoomVersionScope>);
    expect(chips()).toEqual(["go"]);
    await add("beta");
    expect(commands().at(-1)?.body).toEqual({ policy_version: 6, tags: ["go", "beta"] });
  });

  it("keep our answer over a refresh that was read before our change", async () => {
    const { rerender } = render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await add("alpha");
    // A refresh asked for by an earlier change lands late, at the version our tags were sent at.
    rerender(<RoomVersionScope>{show(["rust"], 4)}</RoomVersionScope>);
    expect(chips()).toEqual(["rust", "alpha"]);
  });
});

describe("the Runner rules", () => {
  const show = () => <RunnerRulesForm roomId="ws_1" answer={{ workspace_id: "ws_1", revision: 1, schema: 1, rules: RULES_READ, policy_version: 4, can: { change: true } }} policyVersion={4} />;
  const save = async () => {
    await userEvent.click(screen.getByRole("button", { name: /^Save \d+ changes?$/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved Runner rules" })).toBeNull());
  };

  it("keep both of two saves made before the page's refresh lands", async () => {
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await userEvent.click(screen.getByRole("switch", { name: "Require approval before each run" }));
    await save();
    expect(screen.getByRole("switch", { name: "Require approval before each run" })).toBeChecked();
    await userEvent.click(screen.getByRole("switch", { name: "Owner checks each run before it's sent" }));
    await save();
    expect(screen.queryByText(STALE)).toBeNull();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, ...RULES_READ, require_attended: true },
      { policy_version: 5, ...RULES_READ, require_attended: true, outputs_review: true },
    ]);
    expect(server.rules).toEqual({ ...RULES_READ, require_attended: true, outputs_review: true });
  });

  it("are refused as stale when someone else saved between two of ours, and theirs stands", async () => {
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await userEvent.click(screen.getByRole("switch", { name: "Require approval before each run" }));
    await save();
    server.rules = { ...RULES_READ, max_run_minutes: 30 };
    server.version += 1;
    await userEvent.click(screen.getByRole("switch", { name: "Owner checks each run before it's sent" }));
    await userEvent.click(screen.getByRole("button", { name: /^Save \d+ changes?$/ }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(server.rules).toEqual({ ...RULES_READ, max_run_minutes: 30 });
  });

  it("go at the page's version after an answer that can't be read as the rules, so a stale set is refused", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      sent.push({ method: init.method ?? "GET", url, body });
      if (body?.policy_version !== server.version) return Response.json({ error: { code: "version_conflict" } }, { status: 409 });
      server.version += 1;
      return Response.json({});
    });
    render(<RoomVersionScope>{show()}</RoomVersionScope>);
    await userEvent.click(screen.getByRole("switch", { name: "Require approval before each run" }));
    await save();
    await userEvent.click(screen.getByRole("switch", { name: "Owner checks each run before it's sent" }));
    await userEvent.click(screen.getByRole("button", { name: /^Save \d+ changes?$/ }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().map((request) => request.body?.policy_version)).toEqual([4, 4]);
  });
});

describe("a switch flipped twice before the page's refresh lands", () => {
  const flip = async (name: string) => {
    await userEvent.click(screen.getByRole("switch", { name }));
    await waitFor(() => expect(screen.getByRole("switch", { name })).toBeEnabled());
  };

  it("sends what the second flip shows, so Cycles ends where we left it", async () => {
    render(
      <RoomVersionScope>
        <PlanningSwitch roomId="ws_1" on={false} policyVersion={4} manages archived={false} />
      </RoomVersionScope>,
    );
    await flip("Cycles");
    expect(screen.getByRole("switch", { name: "Cycles" })).toHaveAttribute("aria-checked", "true");
    await flip("Cycles");
    expect(screen.queryByText(STALE)).toBeNull();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, cycles: true },
      { policy_version: 5, cycles: false },
    ]);
  });

  it("is refused as stale when someone else changed the room in between", async () => {
    render(
      <RoomVersionScope>
        <PlanningSwitch roomId="ws_1" on={false} policyVersion={4} manages archived={false} />
      </RoomVersionScope>,
    );
    await flip("Cycles");
    server.version += 1;
    await userEvent.click(screen.getByRole("switch", { name: "Cycles" }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().map((request) => request.body?.policy_version)).toEqual([4, 4]);
  });

  it("turns Ship off after turning it on, asking first as it does for a Ship that reads on", async () => {
    render(
      <RoomVersionScope>
        <ShipSwitch roomId="ws_1" on={false} locked={false} policyVersion={4} manages archived={false} />
      </RoomVersionScope>,
    );
    await flip("Ship");
    await userEvent.click(screen.getByRole("switch", { name: "Ship" }));
    await userEvent.click(await screen.findByRole("button", { name: "Turn off Ship" }));
    await waitFor(() => expect(commands()).toHaveLength(2));
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, ship: true },
      { policy_version: 5, ship: false },
    ]);
  });

  it("refuses Ship's second change as stale when someone else changed the room in between", async () => {
    render(
      <RoomVersionScope>
        <ShipSwitch roomId="ws_1" on={false} locked={false} policyVersion={4} manages archived={false} />
      </RoomVersionScope>,
    );
    await flip("Ship");
    server.version += 1;
    await userEvent.click(screen.getByRole("switch", { name: "Ship" }));
    await userEvent.click(await screen.findByRole("button", { name: "Turn off Ship" }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, ship: true },
      { policy_version: 4, ship: false },
    ]);
  });
});

describe("person review saved twice before the page's refresh lands", () => {
  const box = () => screen.getByRole("checkbox", { name: /Require a person to review/ });
  const save = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Save review setting" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save review setting" })).toBeDisabled());
  };

  it("shows our first save and can save the second", async () => {
    render(
      <RoomVersionScope>
        <ReviewPolicy roomId="ws_1" requirePerson={false} policyVersion={4} archived={false} isPublic={false} />
      </RoomVersionScope>,
    );
    await userEvent.click(box());
    await save();
    expect(box()).toBeChecked();
    await userEvent.click(box());
    await save();
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, require_person: true },
      { policy_version: 5, require_person: false },
    ]);
  });

  it("is refused as stale when someone else changed the room in between", async () => {
    render(
      <RoomVersionScope>
        <ReviewPolicy roomId="ws_1" requirePerson={false} policyVersion={4} archived={false} isPublic={false} />
      </RoomVersionScope>,
    );
    await userEvent.click(box());
    await save();
    server.version += 1;
    await userEvent.click(box());
    await userEvent.click(screen.getByRole("button", { name: "Save review setting" }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
  });
});

describe("Ideas per person saved twice before the page's refresh lands", () => {
  it("can go back to the number it had, since what it shows is our save", async () => {
    render(
      <RoomVersionScope>
        <IdeasLimit roomId="ws_1" limit={3} policyVersion={4} mayChange archived={false} />
      </RoomVersionScope>,
    );
    const select = screen.getByRole("combobox", { name: "Ideas per person each month" });
    await userEvent.selectOptions(select, "5");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Sav/ })).toBeNull());
    await userEvent.selectOptions(select, "3");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(commands()).toHaveLength(2));
    expect(commands().map((request) => request.body)).toEqual([
      { policy_version: 4, monthly_limit: 5 },
      { policy_version: 5, monthly_limit: 3 },
    ]);
    expect(sent.filter((request) => request.method === "GET").map((request) => request.url)).toEqual([IDEAS]);
  });

  it("is refused as stale when someone else changed the room in between", async () => {
    render(
      <RoomVersionScope>
        <IdeasLimit roomId="ws_1" limit={3} policyVersion={4} mayChange archived={false} />
      </RoomVersionScope>,
    );
    const select = screen.getByRole("combobox", { name: "Ideas per person each month" });
    await userEvent.selectOptions(select, "5");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Sav/ })).toBeNull());
    server.version += 1;
    await userEvent.selectOptions(select, "3");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(commands().map((request) => request.body?.policy_version)).toEqual([4, 4]);
  });
});

describe("person review drawn twice, as Code and Rules both draw it", () => {
  it("keeps our save when the form is drawn again before the refresh lands", async () => {
    const view = (shown: boolean) => (
      <RoomVersionScope>{shown ? <ReviewPolicy roomId="ws_1" requirePerson={false} policyVersion={4} archived={false} isPublic={false} /> : null}</RoomVersionScope>
    );
    const { rerender } = render(view(true));
    await userEvent.click(screen.getByRole("checkbox", { name: /Require a person to review/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save review setting" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    rerender(view(false));
    rerender(view(true));
    expect(screen.getByRole("checkbox", { name: /Require a person to review/ })).toBeChecked();
  });
});
