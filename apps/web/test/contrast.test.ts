import { describe, expect, it } from "vitest";
import { block, contrast, DARK_SAVED, DARK_SYSTEM, GLOBALS, LIGHT, themes } from "./tokens";

// Every colour token in app/globals.css is in exactly one of these, so a new one can't skip the check.
const TONES = ["neutral", "amber", "blue", "violet", "green", "danger"];
/** What text sits on. */
const SURFACES = ["background", "surface", "sunk", "need-soft", "card", "popover", "sidebar", "muted", "secondary", "accent", "sidebar-accent", ...TONES.map((t) => `status-${t}-surface`)];
/** Text, which needs 4.5:1 on every surface. */
const TEXT = ["foreground", "muted-foreground", "faint", "primary", "build", "done", "need", "destructive", "card-foreground", "popover-foreground", "secondary-foreground", "accent-foreground", "sidebar-foreground", "sidebar-accent-foreground", ...TONES.map((t) => `status-${t}`)];
/** Text on its own fill: a primary button, a "needs you" button, a done mark. */
const FILLS: [string, string][] = [["primary-foreground", "primary"], ["need-foreground", "need"], ["destructive-foreground", "destructive"], ["done-foreground", "done"], ["sidebar-primary-foreground", "sidebar-primary"]];
/** A control's boundary, a focus ring or a status dot, which needs 3:1 on every surface (WCAG 1.4.11). */
const NON_TEXT = ["input", "control", "ring", "sidebar-ring", "build", "done", "need", "planned", "primary"];
/** Dividers, tints and shadows, which carry no meaning on their own: the demo never uses `--border` for a control. */
const DECORATIVE = ["border", "sidebar-border", "need-line", "shadow", "scrim"];
const NOT_COLOUR = ["radius"];

/**
 * The pairs under the minimum, kept exact so this list can't go stale: a token change that fixes one fails here too. `planned`
 * is a dot on cards and the page, never on a well or a selected row, and never text.
 */
const KNOWN_LOW = ["light: planned on sunk", "light: planned on muted", "light: planned on secondary", "light: planned on accent", "light: planned on sidebar-accent", ...TONES.map((t) => `light: planned on status-${t}-surface`)];

const pairs = () => [
  ...TEXT.flatMap((fore) => SURFACES.map((back) => ({ fore, back, minimum: 4.5 }))),
  ...FILLS.map(([fore, back]) => ({ fore, back, minimum: 4.5 })),
  ...NON_TEXT.flatMap((fore) => SURFACES.map((back) => ({ fore, back, minimum: 3 }))),
];

describe("theme colours", () => {
  const all = themes();

  it("puts every token in a group", () => {
    const named = new Set([...SURFACES, ...TEXT, ...FILLS.flat(), ...NON_TEXT, ...DECORATIVE, ...NOT_COLOUR]);
    expect(Object.keys(block(GLOBALS, LIGHT)).filter((token) => !named.has(token))).toEqual([]);
    for (const token of named) expect(all.light[token], token).toBeDefined();
  });

  it("has the same dark tokens for the system's setting and a saved choice", () => {
    expect(block(GLOBALS, DARK_SYSTEM)).toEqual(block(GLOBALS, DARK_SAVED));
  });

  it("darkens only the demo's own tokens, so every alias follows the theme", () => {
    const literal = Object.entries(block(GLOBALS, LIGHT)).filter(([name, value]) => !value.startsWith("var(") && !NOT_COLOUR.includes(name)).map(([name]) => name);
    expect(Object.keys(block(GLOBALS, DARK_SAVED)).sort()).toEqual(literal.filter((name) => name !== "scrim").sort());
  });

  it.each(["light", "dark"] as const)("meets WCAG 2.2 AA for every pair in %s, but for the known low ones", (theme) => {
    const low = pairs()
      .map((pair) => ({ ...pair, ratio: contrast(all[theme][pair.fore], all[theme][pair.back]) }))
      .filter(({ ratio, minimum }) => ratio < minimum)
      .map(({ fore, back }) => `${theme}: ${fore} on ${back}`);
    expect(low).toEqual(KNOWN_LOW.filter((entry) => entry.startsWith(`${theme}:`)));
  });

  it("holds the figures the spec measured", () => {
    expect(contrast(all.light.faint, all.light.sunk)).toBeCloseTo(4.63, 2);
    expect(contrast(all.dark.faint, all.dark.sunk)).toBeCloseTo(4.89, 2);
    expect(contrast(all.light["need-foreground"], all.light.need)).toBeCloseTo(5.18, 2);
    expect(contrast(all.light.control, all.light.surface)).toBeCloseTo(3.76, 2);
    expect(contrast(all.dark.control, all.dark.surface)).toBeCloseTo(3.38, 2);
  });

  it("can fail: a pale grey on white is under 4.5:1", () => expect(contrast("#999999", "#ffffff")).toBeLessThan(4.5));
});
