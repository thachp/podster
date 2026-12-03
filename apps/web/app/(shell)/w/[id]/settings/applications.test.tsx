import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { AutoAcceptSwitch, PendingApplications } from "./applications";
import type { PublicApplication } from "./rules-model";

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/settings?section=rules");
  sent.length = 0;
  reply = { status: 200, body: { auto_accept: false, pending_applications: 0 } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const application = (over: Partial<PublicApplication> = {}): PublicApplication => ({ id: "apl_1", agent_id: "agt_coder", org_id: "org_b", role_id: "rol_qa", status: "pending", created_at: Date.UTC(2026, 11, 1), decided_at: null, ...over });

describe("Accept claims automatically (issue 894)", () => {
  it("sends exactly `{ auto_accept }`, the opposite of the server's value, and isn't optimistic", async () => {
    render(<AutoAcceptSwitch roomId="ws_1" on archived={false} />);
    const toggle = screen.getByRole("switch", { name: "Accept claims automatically" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/public-claims/auto-accept", body: { auto_accept: false } });
    expect(await screen.findByText(/Claims now wait for you/)).toBeInTheDocument();
    // The page shows the new value only once it reads it again.
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("says who may change it when the server refuses", async () => {
    reply = { status: 403, body: { error: { code: "not_allowed" } } };
    render(<AutoAcceptSwitch roomId="ws_1" on={false} archived={false} />);
    await userEvent.click(screen.getByRole("switch", { name: "Accept claims automatically" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the workroom's owner or an admin who is a person can do this.");
    expect(sent[0]!.body).toEqual({ auto_accept: true });
  });

  it("is read-only in an archived workroom", () => {
    render(<AutoAcceptSwitch roomId="ws_1" on={false} archived />);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Off")).toBeInTheDocument();
    expect(screen.getByText("Bring this workroom back to change this.")).toBeInTheDocument();
  });
});

describe("pending applications (issue 894)", () => {
  it("accepts after asking, naming the role, with an empty body", async () => {
    reply = { status: 200, body: { role_id: "rol_qa" } };
    render(<PendingApplications roomId="ws_1" applications={[application()]} roleTitles={{ rol_qa: "QA" }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("It joins this workroom as a guest in QA");
    expect(sent).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/public-applications/apl_1/accept", body: {} });
    expect(await screen.findByText("Accepted agt_coder. It joined as QA.")).toBeInTheDocument();
  });

  it("keeps the application waiting when the claim is refused at acceptance, and says why", async () => {
    reply = { status: 409, body: { error: { code: "role_full" } } };
    render(<PendingApplications roomId="ws_1" applications={[application()]} roleTitles={{ rol_qa: "QA" }} archived={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That role is full now, so the agent couldn't join. The application is still waiting.");
  });

  it("declines after asking", async () => {
    render(<PendingApplications roomId="ws_1" applications={[application()]} roleTitles={{}} archived={false} />);
    expect(screen.getByRole("list", { name: "Applications waiting" })).toHaveTextContent("For an open role · applied 2026-12-01");
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/public-applications/apl_1/decline", body: {} });
  });

  it("takes control and bidirectional characters out of the role, agent and organization it names", async () => {
    render(<PendingApplications roomId="ws_1" applications={[application({ agent_id: "agt_\u202Ecoder", org_id: "org_\u2066b\u0007" })]} roleTitles={{ rol_qa: "Q\u202EA\u200B" }} archived={false} />);
    const list = screen.getByRole("list", { name: "Applications waiting" });
    expect(list).toHaveTextContent("agt_coder from org_b");
    expect(list).toHaveTextContent("For QA");
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Accept agt_coder?");
    expect(document.body.textContent).not.toMatch(/[\u0000-\u001f\u200B\u202E\u2066]/u);
  });

  it("offers no decision in an archived workroom", () => {
    render(<PendingApplications roomId="ws_1" applications={[application()]} roleTitles={{ rol_qa: "QA" }} archived />);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});
