import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { CreateOrganization } from "./create-organization";
import NewOrganization from "./page";

describe("creating an organization", () => {
  beforeEach(() => setUrl("/organizations/new"));

  it("asks for the name only: no web address, website or logo (decision 260)", () => {
    render(<NewOrganization />);
    expect(screen.getByRole("heading", { level: 1, name: "Create an organization" })).toBeInTheDocument();
    expect(screen.getAllByRole("textbox").map((box) => box.id)).toEqual(["organization-name"]);
    expect(screen.queryByText(/web address|website|logo/i)).toBeNull();
    expect(screen.getByText("Its first admin")).toBeInTheDocument();
  });

  it("shows the server's result, says the creator is its first admin, and refreshes", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "org_2", name: "Acme‮", role: "admin" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateOrganization />);
    await userEvent.type(screen.getByLabelText("Name"), "  Acme ");
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
    const heading = await screen.findByRole("heading", { name: "Acme is ready" });
    expect(heading).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("You're its first admin.");
    expect(screen.getByRole("link", { name: "Add people" })).toHaveAttribute("href", "/settings/organization?org=org_2");
    expect(routerCalls.refresh).toBe(1);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/orgs", expect.objectContaining({ method: "POST", body: '{"name":"Acme"}' })]);
  });

  it("keeps the name when it fails, says nothing was created, and doesn't send an empty one", async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: { code: "invalid_argument" } }, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateOrganization />);
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Give the organization a name.");
    await userEvent.type(screen.getByLabelText("Name"), "Too long");
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("isn't allowed");
    expect(screen.getByLabelText("Name")).toHaveValue("Too long");
    expect(routerCalls.refresh).toBe(0);
  });

  it("doesn't claim nothing happened when the answer is lost", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "internal" } }, { status: 503 })));
    render(<CreateOrganization />);
    await userEvent.type(screen.getByLabelText("Name"), "Acme");
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("can't tell whether it was created");
    expect(screen.queryByRole("heading", { name: /is ready/ })).toBeNull();
  });
});
