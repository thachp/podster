import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { Appearance } from "./appearance";

const pressed = () => screen.getAllByRole("button").filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.textContent);

describe("Appearance", () => {
  afterEach(() => {
    document.cookie = "podster-theme=; path=/; max-age=0";
    delete document.documentElement.dataset.theme;
  });

  it("is a named group of System, Light and Dark, showing the saved choice", () => {
    render(<Appearance saved="dark" />);
    expect(screen.getByRole("group", { name: "Appearance" })).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(pressed()).toEqual(["Dark"]);
  });

  it("changes the theme at once and saves it on this browser", async () => {
    render(<Appearance saved="system" />);
    await userEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("podster-theme=dark");
    expect(pressed()).toEqual(["Dark"]);
    await userEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.cookie).toContain("podster-theme=light");
  });

  it("goes back to following the computer for System, with no attribute and no cookie", async () => {
    render(<Appearance saved="light" />);
    document.documentElement.dataset.theme = "light";
    await userEvent.click(screen.getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(document.cookie).not.toContain("podster-theme");
  });
});
