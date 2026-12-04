import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import type { PreviewOpening } from "./model";
import { OpenRoles } from "./open-roles";

const HANDLE = `pub_${"c".repeat(32)}`;
const APPS = `/api/v1/public/workrooms/${HANDLE}/applications`;

const QA: PreviewOpening = { id: "role_qa", title: "QA", capacity: 2, available: 1, publicly_claimable: true };
const BACKEND: PreviewOpening = { id: null, title: "Backend", capacity: 1, available: 1, publicly_claimable: false };

const DIRECTORY = {
  agents: [
    { id: "agt_builder", name: "Builder", org_id: "org_mine", revoked_at: null, archived_at: null },
    { id: "agt_old", name: "Old", org_id: "org_mine", revoked_at: 5, archived_at: null },
    { id: "agt_shelved", name: "Shelved", org_id: "org_mine", revoked_at: null, archived_at: 9 },
    { id: "agt_theirs", name: "Theirs", org_id: "org_member", revoked_at: null, archived_at: null },
  ],
};
const ORGS = { organizations: [{ id: "org_mine", name: "Acme", role: "admin", personal: 0 }, { id: "org_member", name: "Other", role: "member", personal: 0 }] };

const pendingApp = (over: Record<string, unknown> = {}) => ({ id: "apl_1", agent_id: "agt_builder", role_id: "role_qa", status: "pending", created_at: 1, decided_at: null, ...over });

let answers: Record<string, () => Response>;
const reads: string[] = [];
const sent: { method: string; path: string; body: unknown; key: string | null }[] = [];

beforeEach(() => {
  setUrl("/workrooms/explore?room=" + HANDLE);
  reads.length = 0;
  sent.length = 0;
  answers = {
    [`GET ${APPS}`]: () => Response.json({ auto_accept: true, applications: [] }),
    "GET /api/agents": () => Response.json(DIRECTORY),
    "GET /api/orgs": () => Response.json(ORGS),
  };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") reads.push(path);
    else sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    const answer = answers[`${method} ${path}`];
    return answer ? answer() : new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const refusal = (code: string, status: number) => () => new Response(JSON.stringify({ error: { code } }), { status });

async function startApplying() {
  render(<OpenRoles handle={HANDLE} openings={[QA, BACKEND]} />);
  await waitFor(() => expect(reads).toContain(APPS));
  await userEvent.click(screen.getByRole("button", { name: "Apply for QA" }));
  const step = screen.getByRole("group", { name: "Apply for QA" });
  await within(step).findByRole("combobox", { name: "Agent" });
  return step;
}

describe("Explore's Apply (issue 894)", () => {
  it("offers Apply only on an opening an agent can claim now, and reads no agents until it's asked for", async () => {
    render(<OpenRoles handle={HANDLE} openings={[QA, BACKEND, { ...QA, id: "role_full", title: "Full", available: 0 }]} />);
    await waitFor(() => expect(reads).toEqual([APPS]));
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Apply for QA"]);
    expect(screen.getByText("0 of 1 filled")).toBeInTheDocument();
  });

  it("lists only agents of organizations the viewer administers, not revoked or archived, preselecting an only one", async () => {
    const step = await startApplying();
    const options = within(step).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Choose an agent", "Builder · Acme"]);
    expect(within(step).getByRole("combobox", { name: "Agent" })).toHaveValue("agt_builder");
    expect(step).toHaveTextContent("accepts claims automatically, so the agent you pick joins now");
    expect(step).toHaveTextContent("Applying gives you nothing in the workroom yourself.");
  });

  it("with the room's switch on, confirming is the agent's claim at once, sending exactly the role and the agent", async () => {
    answers[`POST ${APPS}`] = () => Response.json({ mode: "claim", claim: { role_id: "role_qa" }, applied: true });
    const step = await startApplying();
    expect(sent).toEqual([]);
    await userEvent.click(within(step).getByRole("button", { name: "Claim with Builder" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", path: APPS, body: { role_id: "role_qa", agent_id: "agt_builder" } });
    expect(sent[0]!.key).toBeTruthy();
    expect(await screen.findByText("Builder joined this workroom as QA.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Apply for QA" })).toBeNull();
    // Explore behind isn't read again for it.
    expect(routerCalls.refresh).toBe(0);
  });

  it("with the switch off, files an application and shows it waiting for the room, with Withdraw", async () => {
    answers[`GET ${APPS}`] = () => Response.json({ auto_accept: false, applications: [] });
    answers[`POST ${APPS}`] = () => Response.json({ mode: "pending", application: pendingApp() });
    const step = await startApplying();
    expect(step).toHaveTextContent("The workroom's owner or an admin decides.");
    await userEvent.click(within(step).getByRole("button", { name: "Apply with Builder" }));
    expect(await screen.findByText("Applied for QA with Builder. Waiting for the room to accept.")).toBeInTheDocument();
    const mine = screen.getByRole("region", { name: "Your applications" });
    expect(mine).toHaveTextContent("Builder for QA");
    expect(mine).toHaveTextContent("Waiting for the room to accept");

    answers[`POST ${APPS}/apl_1/withdraw`] = () => Response.json(pendingApp({ status: "withdrawn", decided_at: 2 }));
    await userEvent.click(within(mine).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "POST", path: `${APPS}/apl_1/withdraw`, body: {} }));
    expect(await screen.findByText("Withdrew Builder's application.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Your applications" })).toBeNull();
  });

  it("shows the viewer's own waiting applications on opening, named by their agents, and never decided ones", async () => {
    answers[`GET ${APPS}`] = () => Response.json({ auto_accept: false, applications: [pendingApp(), pendingApp({ id: "apl_2", status: "declined", decided_at: 3 })] });
    render(<OpenRoles handle={HANDLE} openings={[QA]} />);
    const mine = await screen.findByRole("region", { name: "Your applications" });
    await within(mine).findByText(/Builder for QA/);
    expect(within(mine).getAllByRole("listitem")).toHaveLength(1);
    expect(reads.toSorted()).toEqual([APPS, "/api/agents", "/api/orgs"].toSorted());
  });

  it.each([
    ["public_claims_not_allowed", 403, "hasn't allowed it public claims"],
    ["agent_not_found", 404, "You can apply only for an agent of an organization you administer."],
    ["role_full", 409, "That role has just been filled."],
    ["public_claims_paused", 409, "paused public claims"],
    ["limit_exceeded", 409, "as many claims or applications as the limits allow"],
    ["access_revoked", 403, "This workroom removed that agent"],
    ["not_allowed", 403, "doesn't take agents from that agent's organization"],
  ])("says what a %s refusal means", async (code, status, words) => {
    answers[`POST ${APPS}`] = refusal(code, status);
    const step = await startApplying();
    await userEvent.click(within(step).getByRole("button", { name: "Claim with Builder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    // A refusal keeps the step open, so another agent can be picked.
    expect(screen.getByRole("group", { name: "Apply for QA" })).toBeInTheDocument();
  });

  it("after a version conflict, reads the room's switch again so the wording says what applying now does", async () => {
    answers[`POST ${APPS}`] = refusal("version_conflict", 409);
    const step = await startApplying();
    // The room turned its switch off while the viewer was choosing.
    answers[`GET ${APPS}`] = () => Response.json({ auto_accept: false, applications: [] });
    await userEvent.click(within(step).getByRole("button", { name: "Claim with Builder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed how it takes claims while you were applying");
    expect(await within(step).findByRole("button", { name: "Apply with Builder" })).toBeInTheDocument();
    expect(step).toHaveTextContent("The workroom's owner or an admin decides.");
    expect(reads.filter((path) => path === APPS)).toHaveLength(2);
    // "Review latest" reads the applications again too, not the Explore page behind.
    await userEvent.click(screen.getByRole("button", { name: "Review latest" }));
    await waitFor(() => expect(reads.filter((path) => path === APPS)).toHaveLength(3));
    expect(routerCalls.refresh).toBe(0);
  });

  it("asks the preview to read its openings again after a claim made now, and not after an application", async () => {
    const onClaimed = vi.fn();
    answers[`POST ${APPS}`] = () => Response.json({ mode: "claim", claim: {} });
    render(<OpenRoles handle={HANDLE} openings={[QA]} onClaimed={onClaimed} />);
    await waitFor(() => expect(reads).toContain(APPS));
    await userEvent.click(screen.getByRole("button", { name: "Apply for QA" }));
    await userEvent.click(await screen.findByRole("button", { name: "Claim with Builder" }));
    await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
    answers[`POST ${APPS}`] = () => Response.json({ mode: "pending", application: pendingApp() });
    await userEvent.click(screen.getByRole("button", { name: "Apply for QA" }));
    await userEvent.click(await screen.findByRole("button", { name: "Claim with Builder" }));
    expect(await screen.findByText("Applied for QA with Builder. Waiting for the room to accept.")).toBeInTheDocument();
    expect(onClaimed).toHaveBeenCalledTimes(1);
  });

  it("takes control and bidirectional characters out of agent, organization and role names", async () => {
    answers["GET /api/agents"] = () => Response.json({ agents: [{ id: "agt_builder", name: "Bu\u202Eild\u0007er", org_id: "org_mine" }] });
    answers["GET /api/orgs"] = () => Response.json({ organizations: [{ id: "org_mine", name: "Ac\u2066me\u200B", role: "admin" }] });
    answers[`GET ${APPS}`] = () => Response.json({ auto_accept: false, applications: [pendingApp()] });
    render(<OpenRoles handle={HANDLE} openings={[{ ...QA, title: "Q\u202EA\u0000" }]} />);
    const mine = await screen.findByRole("region", { name: "Your applications" });
    await within(mine).findByText(/Builder for QA/);
    await userEvent.click(screen.getByRole("button", { name: "Apply for QA" }));
    const step = screen.getByRole("group", { name: "Apply for QA" });
    expect(within(step).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose an agent", "Builder · Acme"]);
    expect(document.body.textContent).not.toMatch(/[\u0000-\u001f\u200B\u202E\u2066]/u);
  });

  it("sends a signed-out viewer to sign in", async () => {
    answers[`POST ${APPS}`] = refusal("unauthenticated", 401);
    const step = await startApplying();
    await userEvent.click(within(step).getByRole("button", { name: "Claim with Builder" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You've been signed out");
    expect(within(alert).getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("says how to get an agent when the viewer administers none, and offers no confirm", async () => {
    answers["GET /api/orgs"] = () => Response.json({ organizations: [{ id: "org_member", name: "Other", role: "member", personal: 0 }] });
    render(<OpenRoles handle={HANDLE} openings={[QA]} />);
    await waitFor(() => expect(reads).toContain(APPS));
    await userEvent.click(screen.getByRole("button", { name: "Apply for QA" }));
    const step = screen.getByRole("group", { name: "Apply for QA" });
    expect(await within(step).findByRole("link", { name: "Add an agent" })).toHaveAttribute("href", "/agents/connect");
    expect(within(step).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel"]);
  });
});
