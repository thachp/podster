import { describe, expect, it } from "vitest";
import { savedTheme, themeCookie } from "./theme";

describe("the theme cookie", () => {
  it("saves Light or Dark for a year on this host's paths", () => {
    expect(themeCookie("dark", true)).toBe("podster-theme=dark; path=/; samesite=lax; secure; max-age=31536000");
    expect(themeCookie("light", false)).toBe("podster-theme=light; path=/; samesite=lax; max-age=31536000");
  });

  it("forgets the choice for System, so the CSS follows the computer", () => {
    expect(themeCookie("system", true)).toBe("podster-theme=; path=/; samesite=lax; secure; max-age=0");
  });

  it("writes only what the layout reads back", () => {
    for (const choice of ["light", "dark"] as const) expect(savedTheme(themeCookie(choice, false).split(";")[0].split("=")[1])).toBe(choice);
  });
});
