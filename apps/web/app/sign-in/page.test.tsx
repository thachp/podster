import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ providers: "github,email", session: null as object | null, redirected: null as string | null }));
vi.mock("@/lib/gateway/env", () => ({ webEnv: () => ({ SIGN_IN_PROVIDERS: state.providers, LOCAL_PASSWORD_SIGNIN: "false" }) }));
vi.mock("@/lib/gateway/server", () => ({ getSession: async () => state.session }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    state.redirected = to;
    throw new Error("redirected");
  },
}));

const { default: SignIn, metadata } = await import("./page");

const show = async (query: Record<string, string | string[]>) => render(await SignIn({ searchParams: Promise.resolve(query) }));
const buttons = () => screen.getAllByRole("button").map((button) => button.textContent);

describe("the sign-in page", () => {
  beforeEach(() => {
    state.providers = "github,email";
    state.session = null;
    state.redirected = null;
  });

  it("names itself in the tab", () => expect(metadata.title).toBe("Sign in · Podster"));

  it("offers GitHub and an emailed link, and nothing else", async () => {
    await show({});
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sign in or create an account");
    expect(buttons()).toEqual(["Continue with GitHub", "Email me a link"]);
  });

  it("offers no Google or X, even where the gateway lists them (decision 262)", async () => {
    state.providers = "google,x,github,email";
    await show({});
    expect(buttons()).toEqual(["Continue with GitHub", "Email me a link"]);
    expect(screen.queryByText(/Google|\bX\b/)).toBeNull();
  });

  it("says a used or expired link has expired, and offers a new one by email", async () => {
    await show({ next: "/w/ws_1", error: "INVALID_TOKEN" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This link has expired");
    expect(buttons()).toEqual(["Email me a new link"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["1", "EXPIRED", "<b>hi</b>"])("keeps one fixed sentence for any other failure (%s)", async (error) => {
    await show({ error });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sign in or create an account");
    expect(screen.getByRole("alert")).toHaveTextContent("That sign-in didn't finish.");
    expect(screen.queryByText(error)).toBeNull();
  });

  it("treats a repeated error as any other failure", async () => {
    await show({ error: ["INVALID_TOKEN", "INVALID_TOKEN"] });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sign in or create an account");
  });

  it("sends a signed-in person on, only to a path on this host", async () => {
    state.session = { user: {} };
    await expect(show({ next: "https://evil.test/" })).rejects.toThrow("redirected");
    expect(state.redirected).toBe("/attention");
  });
});
