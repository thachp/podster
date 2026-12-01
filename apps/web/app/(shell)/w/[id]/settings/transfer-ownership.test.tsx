import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { explainTransferRefusal, OwnershipRow } from "./transfer-ownership";

type Sent = { method: string; url: string; body: Record<string, unknown>; key: string | null };
const sent: Sent[] = [];
let replies: (() => Response)[];
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const refused = (status: number, code: string) => json(status, { error: { code } });
const lost = () => {
  throw new TypeError("fetch failed");
};

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  replies = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("idempotency-key") });
    return (replies.shift() ?? json(200, { owner: "per_b" }))();
  });
});
afterEach(() => vi.unstubAllGlobals());

type Props = Parameters<typeof OwnershipRow>[0];
const base: Props = { id: "general-ownership", description: "The owner alone makes the workroom public and appoints admins.", roomId: "ws_1", name: "Launch room", policyVersion: 7, archived: false, isOwner: true, candidates: [{ id: "per_b", name: "Bo" }, { id: "per_c", name: null }] };
const row = (props: Partial<Props> = {}) => <OwnershipRow {...base} {...props} />;

/** The Ownership row, with its Transfer panel open as the owner opens it. */
async function show(props: Partial<Props> = {}) {
  const view = render(row(props));
  const open = screen.queryByRole("button", { name: "Transfer" });
  if (open) await userEvent.click(open);
  return view;
}

async function confirmTo(person: string) {
  await userEvent.selectOptions(screen.getByLabelText("New owner"), person);
  await userEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));
  const dialog = await screen.findByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Transfer ownership" }));
}

describe("transferring a workroom", () => {
  it("says what happens before anything is sent, and sends the version it read", async () => {
    await show();
    await userEvent.selectOptions(screen.getByLabelText("New owner"), "per_b");
    await userEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("New owner: per_b · Bo. They become the owner straight away");
    expect(dialog).toHaveTextContent("You become an admin of this workroom");
    expect(sent).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Transfer ownership" }));
    expect(await screen.findByText(/Transferred\. You're now an admin/)).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/v1/workspaces/ws_1/owner/transfer", body: { to: "per_b", policy_version: 7 } });
    expect(routerCalls.refresh).toBe(1);
  });

  it("sends nothing if the person cancels", async () => {
    await show();
    await userEvent.selectOptions(screen.getByLabelText("New owner"), "per_b");
    await userEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(sent).toEqual([]);
  });

  it("can't be started until someone is chosen", async () => {
    await show();
    expect(screen.getByRole("button", { name: "Transfer ownership" })).toBeDisabled();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose an admin", "per_b · Bo", "per_c"]);
  });

  it("says a name that sounds like authority is only what they call themselves", async () => {
    await show({ candidates: [{ id: "per_x", name: "Org Admin" }] });
    expect(screen.getAllByRole("option")[1]).toHaveTextContent("per_x · Org Admin · Name chosen by this person");
  });

  it("drops a choice a refresh took off the list, and can't be started on nobody", async () => {
    const { rerender } = await show();
    await userEvent.selectOptions(screen.getByLabelText("New owner"), "per_b");
    expect(screen.getByRole("button", { name: "Transfer ownership" })).toBeEnabled();
    rerender(row({ candidates: [{ id: "per_c", name: null }] }));
    expect(screen.getByRole("button", { name: "Transfer ownership" })).toBeDisabled();
  });

  it("isn't offered in an archived workroom", async () => {
    await show({ archived: true });
    expect(screen.queryByRole("button", { name: "Transfer ownership" })).toBeNull();
    expect(screen.getByText("Bring this workroom back to transfer it.")).toBeInTheDocument();
  });

  it("isn't offered to anyone but the owner", async () => {
    await show({ isOwner: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("New owner")).toBeNull();
  });

  it("points to Team when nobody can take it", async () => {
    await show({ candidates: [] });
    expect(screen.queryByLabelText("New owner")).toBeNull();
    expect(screen.getByRole("link", { name: "Appoint an admin on Team" })).toHaveAttribute("href", "/w/ws_1/team");
  });

  it.each([
    [400, "not_in_organization", /no longer in this workroom's organization/],
    [400, "invalid_argument", /no longer an active admin/],
    [403, "not_allowed", /Only this workroom's owner/],
    [409, "workspace_archived", /archived/],
  ])("shows a %i %s as a refusal", async (status, code, text) => {
    replies = [refused(status, code)];
    await show();
    await confirmTo("per_b");
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(routerCalls.refresh).toBe(0);
  });

  it("offers the latest after a stale form", async () => {
    replies = [refused(409, "version_conflict")];
    await show();
    await confirmTo("per_b");
    expect(await screen.findByRole("alert")).toHaveTextContent("Your change isn't saved");
    await userEvent.click(screen.getByRole("button", { name: "Review latest" }));
    expect(routerCalls.refresh).toBe(1);
  });

  it("repeats the same attempt after a lost answer, under the same key", async () => {
    replies = [lost];
    await show();
    await confirmTo("per_b");
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Transferred\./)).toBeInTheDocument();
    expect(sent[1].key).toBe(sent[0].key);
    expect(sent[1].body).toEqual(sent[0].body);
  });

  it("uses a new attempt once someone else is chosen", async () => {
    replies = [lost];
    await show();
    await confirmTo("per_b");
    await screen.findByRole("button", { name: "Try again" });
    await confirmTo("per_c");
    expect(sent[1].key).not.toBe(sent[0].key);
    expect(sent[1].body.to).toBe("per_c");
  });

  it("works from the keyboard, and moves focus to the answer", async () => {
    await show();
    expect(screen.getByRole("button", { name: "Transfer" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText("New owner")).toHaveFocus();
    await userEvent.selectOptions(screen.getByLabelText("New owner"), "per_b");
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Transfer ownership" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(sent).toEqual([]);
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Transfer ownership" })).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await screen.findByText(/Transferred\./);
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveFocus());
  });

  it("keeps the answer, and focus on it, after the refresh makes the viewer an admin and takes the panel away", async () => {
    // The refresh after a transfer renders the row again for someone who no longer owns the room. Playwright's keyboard path
    // lost "Transferred." whenever that refresh landed before it looked.
    const { rerender } = await show();
    await confirmTo("per_b");
    await screen.findByText(/Transferred\./);
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveFocus());
    rerender(row({ isOwner: false, policyVersion: 8 }));
    expect(screen.queryByLabelText("New owner")).toBeNull();
    expect(screen.queryByRole("button", { name: "Transfer" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Transferred. You're now an admin of this workroom.");
    expect(screen.getByRole("status")).toHaveFocus();
  });
});

describe("explaining a refused transfer", () => {
  it("can't say nothing changed after a server error", () => expect(explainTransferRefusal("internal", 500)).toMatch(/can't tell/));
});
