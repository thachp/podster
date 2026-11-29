import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";
import { WhenDone } from "./when-done";

type Sent = { method: string; url: string; body: unknown; key: string | null };
const sent: Sent[] = [];
let replies: (() => Response)[];

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const lost = () => {
  throw new TypeError("fetch failed");
};

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  replies = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    return (replies.shift() ?? json(200, {}))();
  });
});

afterEach(() => vi.unstubAllGlobals());

const show = (archived = false) => render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived={archived} policyVersion={7} />);

describe("archiving from Team", () => {
  it("asks first, names the room and says what happens to a live app", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Archive “Launch room”?");
    expect(dialog).toHaveTextContent("archiving takes it down");
    expect(sent).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent).toHaveLength(0);
  });

  it("sends the version it read through the gateway, and changes nothing until the refresh", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Archived. Everything stays readable.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/archive", body: { policy_version: 7 }, key: expect.any(String) }]);
    expect(routerCalls.refresh).toBe(1);
    // Nothing optimistic: the button stays until the server's state comes back on the refresh.
    expect(screen.getByRole("button", { name: "Archive workroom" })).toBeInTheDocument();
  });

  it("shows the server's refusal, and refreshes nothing", async () => {
    replies = [json(403, { error: { code: "forbidden" } })];
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(routerCalls.refresh).toBe(0);
  });

  it("repeats the same attempt after a lost answer", async () => {
    replies = [lost, json(200, {})];
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Archived. Everything stays readable.")).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(sent[1].key).toBe(sent[0].key);
  });
});

describe("unarchiving from Team", () => {
  it("says it's archived and brings it back with one click, as the demo does", async () => {
    show(true);
    expect(screen.getByText("Archived.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(await screen.findByText("Unarchived. Work can start again.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/unarchive", body: { policy_version: 7 }, key: expect.any(String) }]);
    expect(routerCalls.refresh).toBe(1);
  });
});

describe("who sees it", () => {
  const props: TeamProps = {
    roomId: "ws_1",
    roomName: "Launch room",
    owner: "per_owner",
    policyVersion: 4,
    members: [],
    viewer: { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] },
    names: {},
    orgNames: {},
    orgs: [],
    agents: [],
    invitations: { pending: [], complete: true },
  };

  it("is there for someone the server sends a policy version", () => {
    render(<TeamScreen {...props} />);
    expect(screen.getByRole("heading", { name: "When it's done" })).toBeInTheDocument();
  });

  it("is hidden from everyone else, and the server still decides", () => {
    render(<TeamScreen {...props} viewer={{ id: "per_m", orgs: ["org_a"], adminOrgs: [] }} policyVersion={null} invitations={null} />);
    expect(screen.queryByRole("heading", { name: "When it's done" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });
});
