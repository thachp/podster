import { describe, expect, it } from "vitest";
import { themes } from "@/test/tokens";
import { STYLESHEET } from "./render";

/** The public page's own names, and the dashboard token each one copies. */
const COPIES = { fg: "foreground", muted: "muted-foreground", faint: "faint", bg: "background", surface: "surface", sunk: "sunk", line: "border", ink: "primary", "ink-text": "primary-foreground", accent: "build", done: "done", planned: "planned" };

const declared = (css: string) => Object.fromEntries([...css.matchAll(/--([\w-]+):([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));

describe("the public page's colours", () => {
  const app = themes();
  const [light, dark] = [STYLESHEET.slice(0, STYLESHEET.indexOf("}")), STYLESHEET.slice(STYLESHEET.indexOf("@media (prefers-color-scheme:dark)"))].map(declared);

  it.each(Object.entries(COPIES))("--%s is the dashboard's --%s in both themes", (own, token) => {
    expect(light[own]).toBe(app.light[token]);
    expect(dark[own]).toBe(app.dark[token]);
  });

  it("declares nothing else", () => {
    expect(Object.keys(light).sort()).toEqual(Object.keys(COPIES).sort());
    expect(Object.keys(dark).sort()).toEqual(Object.keys(COPIES).sort());
  });
});
