import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignInForm } from "./sign-in-form";

const shown = () => render(<SignInForm next="/w/ws_1" providers={[]} email password={false} />);
const respondWith = (status: number) => {
  const fetch = vi.fn(async () => new Response("{}", { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const askFor = (address: string) => {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "Email me a link" }));
};

describe("signing in by email", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("isn't offered unless configured", () => {
    render(<SignInForm next="/" providers={[]} password={false} />);
    expect(screen.queryByRole("button", { name: "Email me a link" })).toBeNull();
    expect(screen.getByText("Sign-in isn't set up here yet.")).toBeTruthy();
  });

  it("asks through this host, and says the same whoever asked", async () => {
    const fetch = respondWith(200);
    shown();
    askFor("a@example.com");
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("If that address can sign in with a link"));
    expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in/magic-link", expect.objectContaining({ method: "POST", body: JSON.stringify({ email: "a@example.com", next: "/w/ws_1" }) }));
  });

  it("says so when there have been too many", async () => {
    respondWith(429);
    shown();
    askFor("a@example.com");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Too many"));
  });

  it("says so when it fails", async () => {
    respondWith(500);
    shown();
    askFor("a@example.com");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("didn't work"));
  });

  it("offers another address after a link is sent, with nothing about the first", async () => {
    respondWith(200);
    shown();
    askFor("a@example.com");
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Check your email"));
    expect(screen.getByRole("status").textContent).not.toContain("a@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Use another email" }));
    expect(screen.getByRole("button", { name: "Email me a link" })).toBeTruthy();
  });

  it("asks for a new link on the expired-link door, through the same route", async () => {
    const fetch = respondWith(200);
    render(<SignInForm next="/w/ws_1" providers={[]} email password={false} again />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a new link" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in/magic-link", expect.objectContaining({ body: JSON.stringify({ email: "a@example.com", next: "/w/ws_1" }) })));
  });
});

describe("signing in with GitHub", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks the gateway's social route, with the same callbacks as before, and goes where it answers", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ url: "https://github.com/login/oauth/authorize?x=1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...location, assign });
    render(<SignInForm next="/w/ws_1" providers={[{ id: "github", name: "GitHub" }]} email password={false} />);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Continue with GitHub", "Email me a link"]);
    fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://github.com/login/oauth/authorize?x=1"));
    expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in/social", expect.objectContaining({ body: JSON.stringify({ provider: "github", callbackURL: "/w/ws_1", errorCallbackURL: "/sign-in?next=%2Fw%2Fws_1&error=1" }) }));
  });
});
