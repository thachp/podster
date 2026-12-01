import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AgentAuthPointer, ConnectChat } from "./connect-chat";

const ADDRESS = "https://gateway.example.test/mcp";

describe("Connect your chat", () => {
  it("shows the gateway's MCP address to copy, and the steps in order", () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy MCP server address" })).toBeInTheDocument();
    const setup = screen.getByRole("region", { name: "Set up" });
    expect(within(setup).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Copy Podster's address",
      "Add it to your assistant",
      "Approve it in Podster",
      "Status",
      "What it can do",
    ]);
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

  it("states the real status: this page tracks no connection, and Your agents shows it once approved", () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    const status = screen.getByRole("region", { name: "Status" });
    expect(status).toHaveTextContent("This page doesn't track a connection.");
    expect(within(status).getByRole("link", { name: "Your agents" })).toHaveAttribute("href", "/agents");
    expect(status).not.toHaveTextContent(/Connected just now|last used/i);
  });

  it("labels the example as an example, keeps it inert, and names the chosen assistant", async () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    const example = screen.getByRole("complementary", { name: "What it looks like" });
    expect(within(example).getByText("Example")).toBeInTheDocument();
    expect(example).toHaveTextContent("An example conversation, not your data.");
    expect(within(example).queryAllByRole("link")).toEqual([]);
    expect(within(example).queryAllByRole("button")).toEqual([]);
    expect(within(example).getAllByText("Claude · using Podster").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "ChatGPT" }));
    expect(within(example).getAllByText("ChatGPT · using Podster").length).toBeGreaterThan(0);
    expect(within(example).queryByText("Claude · using Podster")).toBeNull();
  });

  it("lays out setup and example side by side, stacking into one column on narrow screens", () => {
    render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    const grid = screen.getByRole("region", { name: "Set up" }).parentElement!;
    expect(grid.className).toMatch(/\bgrid\b/);
    expect(grid.className).toContain("min-[901px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]");
    expect(grid.className).not.toMatch(/\bmax-w-/);
  });

  it("shows no token or secret: the only address is the public MCP one", () => {
    const { container } = render(<ConnectChat mcpAddress={ADDRESS} canApprove />);
    expect(container.textContent).not.toMatch(/token|secret|key/i);
    expect(container.querySelectorAll("code")).toHaveLength(1);
  });
});

describe("pointer for an agent you already run", () => {
  it("says Agent Auth still works and links the gateway's discovery address", () => {
    const discovery = "https://gateway.example.test/.well-known/agent-configuration";
    render(<AgentAuthPointer address={discovery} />);
    expect(screen.getByText(/Already run your own agent\? It can connect through Agent Auth\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: discovery })).toHaveAttribute("href", discovery);
  });
});
