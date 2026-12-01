import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { ConnectSheet } from "./connect-sheet";

const fetchMock = vi.fn(async (_url: string) => Response.json({}));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  setUrl("/agents/connect");
});

const sheet = (canConnect = true) => (
  <>
    <a href="/agents/connect" data-connect-launcher>
      launcher
    </a>
    <ConnectSheet gatewayUrl="https://gateway.example.test" canConnect={canConnect} />
  </>
);

describe("adding an agent", () => {
  it("UI-04: has the Sheet's title focus, a short description, and the footer's exact words", async () => {
    render(sheet());
    expect(await screen.findByRole("heading", { name: "Add an agent" })).toHaveFocus();
    expect(screen.getByText("Pair Podster Runner on your machine. Your model key never leaves it, and Podster never runs your agent.")).toBeInTheDocument();
    expect(screen.getByText("Adding an agent gives it no workroom access. That's set separately.")).toBeInTheDocument();
  });

  it("is one compact picker of Claude, Codex and Grok Build, then Runner's pairing steps", () => {
    render(sheet());
    expect(screen.getByRole("group", { name: "Agent" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("radio", { name: /^Claude/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Codex/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Grok Build/ })).toBeDisabled();
    expect(screen.getByRole("list", { name: "Add an agent with Runner" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start pairing" })).toBeEnabled();
  });

  it("has no section for connecting an agent you already run: Connect your chat is its own flow", () => {
    render(sheet());
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByText(/already run/)).toBeNull();
    expect(screen.queryByText("https://gateway.example.test/mcp")).toBeNull();
    expect(screen.queryByText(/agent-configuration/)).toBeNull();
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("watches nothing while it waits: only a started pairing is read", () => {
    render(sheet());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("UI-10: Escape returns focus to the launcher", async () => {
    render(sheet());
    await screen.findByRole("heading", { name: "Add an agent" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(currentUrl()).toBe("/agents"));
    await waitFor(() => expect(screen.getByText("launcher")).toHaveFocus());
  });

  it("a person who can't add an agent isn't shown steps that would fail, and nothing is polled", () => {
    render(sheet(false));
    expect(screen.getByText(/Only an organization's admins/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start pairing" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
