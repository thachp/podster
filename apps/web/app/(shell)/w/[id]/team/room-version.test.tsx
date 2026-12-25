import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";

// A second invitation right after the first (docs/887-staging-check.md, "Notes for the architect"). Creating an invitation
// moves the room's policy version, and Team's refresh after Close lands later. The next dialog must send the version the
// server now holds, read again, and never a guess; a change by someone else must still be refused as stale.

const props: TeamProps = {
  roomId: "ws_1",
  roomName: "Launch room",
  owner: "per_owner",
  roomOrg: "org_a",
  policyVersion: 4,
  members: [{ principal_id: "per_sam", kind: "person", org_id: "org_sam", role: "guest", name: "Sam Rivera" }],
  viewer: { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] },
  names: { per_sam: "Sam Rivera" },
  orgNames: { org_a: "Org A" },
  orgs: [{ id: "org_a", name: "Org A" }],
  agents: [],
  invitations: { pending: [], complete: true },
};

const ROOM = "/api/v1/workspaces/ws_1";
const INVITATIONS = `${ROOM}/invitations`;

const sent: { method: string; url: string; body: unknown }[] = [];
/** The room's version on the server, which our own creates move, as Rust does. */
let serverVersion: number;
/** Someone else's change, landing on the server just before our next command. */
let otherChange = false;

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  serverVersion = 4;
  otherChange = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    sent.push({ method, url, body });
    if (method === "GET" && url === ROOM) return Response.json({ id: "ws_1", policy_version: serverVersion });
    if (method === "POST" && url === INVITATIONS) {
      if (otherChange) {
        otherChange = false;
        serverVersion += 1;
      }
      if (body?.policy_version !== serverVersion) return Response.json({ error: { code: "version_conflict" } }, { status: 409 });
      serverVersion += 1;
      return Response.json({ id: `ivt_${serverVersion}`, token: `inv_ws_1.ivt_${serverVersion}.secret`, role: "guest", expires_at: 1 });
    }
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  });
});

afterEach(() => vi.unstubAllGlobals());

const open = async (group: "Invite person" | "Invite agent", title: string) => {
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: group }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "From another organization" }));
  return within(await screen.findByRole("dialog", { name: title }));
};

const invitePerson = async () => {
  const dialog = await open("Invite person", "Invite a person from another organization");
  await userEvent.type(dialog.getByLabelText("Email"), "long@example.com");
  await userEvent.click(dialog.getByRole("button", { name: "Invite person" }));
  await dialog.findByText(/Copy its link now and send it to them yourself/);
  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
};

const inviteAgent = async () => {
  const dialog = await open("Invite agent", "Invite an agent from another organization");
  await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
  return dialog;
};

const posts = () => sent.filter((request) => request.method === "POST");
const reads = () => sent.filter((request) => request.method === "GET" && request.url === ROOM);

describe("a second invitation before Team's refresh lands", () => {
  it("reads the room again and sends the version the first one left, so it isn't refused as stale", async () => {
    render(<TeamScreen {...props} />);
    await invitePerson();
    expect(posts()[0]?.body).toMatchObject({ policy_version: 4 });
    const dialog = await inviteAgent();
    expect(await dialog.findByText(/send it to an admin of that organization/)).toBeInTheDocument();
    expect(dialog.queryByText(/This workroom changed while you were working/)).toBeNull();
    expect(reads()).toHaveLength(1);
    expect(posts()[1]?.body).toMatchObject({ policy_version: 5, role: "guest", invited_org_id: "org_sam" });
  });

  it("still refuses a change someone else made since, and the next command doesn't read past it", async () => {
    render(<TeamScreen {...props} />);
    await invitePerson();
    otherChange = true;
    const dialog = await inviteAgent();
    expect(await dialog.findByText(/This workroom changed while you were working/)).toBeInTheDocument();
    expect(posts()[1]?.body).toMatchObject({ policy_version: 5 });
    // A conflict leaves the version as the page had it: sending again is refused again until the person reviews the latest.
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    expect(await dialog.findByText(/This workroom changed while you were working/)).toBeInTheDocument();
    expect(reads()).toHaveLength(1);
    expect(posts()[2]?.body).toMatchObject({ policy_version: 5 });
  });

  it("refuses someone else's change when nothing of ours went first, without reading the room", async () => {
    render(<TeamScreen {...props} />);
    otherChange = true;
    const dialog = await inviteAgent();
    expect(await dialog.findByText(/This workroom changed while you were working/)).toBeInTheDocument();
    expect(reads()).toHaveLength(0);
    expect(posts()[0]?.body).toMatchObject({ policy_version: 4 });
  });

  it("uses the page's own version once its refresh has landed, with no extra read", async () => {
    const { rerender } = render(<TeamScreen {...props} />);
    await invitePerson();
    rerender(<TeamScreen {...props} policyVersion={serverVersion} />);
    const dialog = await inviteAgent();
    expect(await dialog.findByText(/send it to an admin of that organization/)).toBeInTheDocument();
    expect(reads()).toHaveLength(0);
    expect(posts()[1]?.body).toMatchObject({ policy_version: 5 });
  });
});
