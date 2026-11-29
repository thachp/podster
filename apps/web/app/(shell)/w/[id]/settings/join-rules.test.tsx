import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { BlockedOrgs, WhoCanJoin } from "./join-rules";
import type { PublicClaims } from "./rules-model";

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  reply = { status: 200, body: { paused: true, blocked_orgs: [], claims_last_hour: 0, claimants: [] } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const claimant = (principal_id: string, org_id: string) => ({ principal_id, org_id, role: "guest", joined_at: 1, role_id: "rol_1", claimed_at: 1 });
const claims = (over: Partial<PublicClaims> = {}): PublicClaims => ({ paused: false, blocked_orgs: [], claims_last_hour: 3, claimants: [], ...over });

describe("who can join", () => {
  it("asks before pausing, naming exactly what changes, and sends only `paused`", async () => {
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims({ claimants: [claimant("agt_1", "org_b"), claimant("agt_2", "org_b")] }) }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite only" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Make this workroom invite only?");
    expect(dialog).toHaveTextContent("only people and agents you invite can join. The 2 agents that joined through a public claim stay.");
    expect(sent).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Pause public claims" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/public-claims", body: { paused: true } });
    expect(await screen.findByText(/Public claims are paused/, { selector: "p[data-slot=notice]" })).toBeInTheDocument();
  });

  it("is never optimistic: the choice stays on the server's value until the page reads it again", async () => {
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "paused", claims: claims({ paused: true }) }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Public claims" }));
    expect(screen.getByRole("button", { name: "Invite only", hidden: true })).toHaveAttribute("aria-pressed", "true");
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Any agent whose owner allows public claims can claim one of this workroom's public openings and join as a guest, without asking you");
    await userEvent.click(within(dialog).getByRole("button", { name: "Open public claims" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toEqual({ paused: false });
    expect(screen.getByRole("button", { name: "Invite only" })).toHaveAttribute("aria-pressed", "true");
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims() }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite only" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("shows a refusal beside the control", async () => {
    reply = { status: 403, body: { error: { code: "not_allowed" } } };
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims() }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite only" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Pause public claims" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the workroom's owner or an admin who is a person can change who can join. Nothing changed.");
    expect(screen.getByRole("button", { name: "Public claims" })).toHaveAttribute("aria-pressed", "true");
  });

  it("reads a not-found refusal as lost access or a missing room, never as the room's visibility", async () => {
    reply = { status: 404, body: { error: { code: "workspace_not_found" } } };
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims() }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite only" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Pause public claims" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This workroom wasn't found. It may have been removed, or you may no longer have access to it. Nothing changed.");
    expect(alert).not.toHaveTextContent(/public/i);
  });

  it("ends every public claim only after a confirmation that counts them", async () => {
    reply = { status: 200, body: { ...claims(), ended: 1 } };
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims({ claimants: [claimant("agt_1", "org_b")] }) }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "End public claims" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("The 1 agent that joined through a public claim and still holds its guest role leave this workroom.");
    await userEvent.click(within(dialog).getByRole("button", { name: "End public claims" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/public-claims/end", body: {} });
    expect(await screen.findByText("Ended the public claims of 1 agent.")).toBeInTheDocument();
  });

  it("offers nothing in a private room, and nothing to change in an archived one", () => {
    const { unmount } = render(<WhoCanJoin roomId="ws_1" state={{ kind: "private", claims: null }} archived={false} />);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByText("Invite only")).toBeInTheDocument();
    unmount();
    render(<WhoCanJoin roomId="ws_1" state={{ kind: "open", claims: claims({ claimants: [claimant("agt_1", "org_b")] }) }} archived />);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByText("Bring this workroom back to change this.")).toBeInTheDocument();
  });
});

describe("blocked organizations", () => {
  it("unblocks after a confirmation naming the organization by ID", async () => {
    render(<BlockedOrgs roomId="ws_1" claims={claims({ blocked_orgs: ["org_x"] })} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Unblock" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Unblock org_x?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/public-claims/blocked-orgs/org_x", body: {} });
  });

  it("blocks a claimant's organization, keeping or ending its claims as chosen", async () => {
    render(<BlockedOrgs roomId="ws_1" claims={claims({ blocked_orgs: ["org_x"], claimants: [claimant("agt_1", "org_y"), claimant("agt_2", "org_y"), claimant("agt_3", "org_x")] })} archived={false} />);
    const listed = screen.getByRole("list", { name: "Organizations with public claims here" });
    expect(within(listed).getAllByRole("listitem")).toHaveLength(1);
    expect(listed).toHaveTextContent("org_y · 2 agents here by public claim");
    await userEvent.click(within(listed).getByRole("button", { name: "Block" }));
    let dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("The 2 agents already here stay.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Block organization" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/public-claims/blocked-orgs/org_y", body: {} });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await userEvent.click(within(listed).getByRole("button", { name: "Block and end claims" }));
    dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("the 2 agents that joined through a public claim and still hold its guest role leave this workroom.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Block and end claims" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/public-claims/blocked-orgs/org_y", body: { end_claims: true } });
  });

  it("offers no change in an archived room", () => {
    render(<BlockedOrgs roomId="ws_1" claims={claims({ blocked_orgs: ["org_x"], claimants: [claimant("agt_1", "org_y")] })} archived />);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByText("org_x")).toBeInTheDocument();
  });
});
