import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ theme: undefined as string | undefined }));
vi.mock("@/lib/gateway/server", () => ({ requireSession: async () => ({ user: { name: "Ada Owner", email: "ada@example.test" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "podster-theme" && state.theme !== undefined ? { name, value: state.theme } : undefined) }) }));

const { default: Account, metadata } = await import("./page");

describe("Account", () => {
  beforeEach(() => {
    state.theme = undefined;
  });

  it("names itself, and shows the person's name and email as read-only rows", async () => {
    render(await Account());
    expect(metadata.title).toBe("Account · Podster");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Account");
    expect(screen.getByRole("region", { name: "Name" })).toHaveTextContent("Ada Owner");
    expect(screen.getByRole("region", { name: "Email" })).toHaveTextContent("ada@example.test");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("starts Appearance at the saved choice, or System without one", async () => {
    const { unmount } = render(await Account());
    expect(screen.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
    unmount();
    state.theme = "dark";
    render(await Account());
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  });

  it("links to Connect your chat, and offers nothing it can't do", async () => {
    render(await Account());
    expect(screen.getByRole("link", { name: "Connect your chat" })).toHaveAttribute("href", "/settings/connect");
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });
});
