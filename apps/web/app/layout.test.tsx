import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_COOKIE } from "@/lib/theme";

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (name === "podster-theme" && jar.value !== undefined ? { name, value: jar.value } : undefined), getAll: () => [] }),
}));

const { default: RootLayout } = await import("./layout");

const html = async () => renderToStaticMarkup(await RootLayout({ children: <p>Hello</p> }));

describe("the root layout's theme", () => {
  beforeEach(() => {
    jar.value = undefined;
  });

  it("reads the cookie this module names", () => expect(THEME_COOKIE).toBe("podster-theme"));

  it.each(["light", "dark"])("renders a saved %s choice on <html>, on the server", async (theme) => {
    jar.value = theme;
    expect(await html()).toMatch(new RegExp(`^<html lang="en" data-theme="${theme}">`));
  });

  it.each([undefined, "", "system", "DARK", "dark;", '"><script>'])("follows the system for %j, with no attribute", async (value) => {
    jar.value = value;
    const markup = await html();
    expect(markup).toMatch(/^<html lang="en">/);
    expect(markup).not.toContain("data-theme");
  });

  it("sets the theme without a script", async () => {
    jar.value = "dark";
    expect(await html()).not.toContain("<script");
  });
});
