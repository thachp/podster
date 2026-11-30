import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ConnectChat } from "./connect-chat";

const ADDRESS = "https://gateway.example.test/mcp";

describe("Connect your chat", () => {
  it("shows the gateway's MCP address to copy, and the steps in order", () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy MCP server address" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Copy Podster's address", "Add it to your assistant", "Approve it in Podster", "What it can do"]);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("switches the assistant's steps with a button group", async () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    expect(screen.getByRole("button", { name: "Claude" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/In Claude, open Settings/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Grok" }));
    expect(screen.getByRole("button", { name: "Grok" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/In Grok, add a remote MCP server/)).toBeInTheDocument();
    expect(screen.queryByText(/In Claude, open Settings/)).toBeNull();
  });

  it("says who can approve, to someone who isn't an organization admin", () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove={false} />);
    expect(screen.getByRole("note")).toHaveTextContent("Only an organization's admins can approve a connection.");
  });

  it("shows no token or secret: the only address is the public MCP one", () => {
    const { container } = render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    expect(container.textContent).not.toMatch(/token|secret|key/i);
    expect(container.querySelectorAll("code")).toHaveLength(1);
  });
});
