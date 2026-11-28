import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { lintSource } from "./style-lint";

const root = process.cwd();
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
const SOURCES = ["app", "components", "lib"].flatMap((dir) => files(join(root, dir))).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));

describe("the style lint", () => {
  it("finds no raw colour, palette class, colour style or stray orange in app/, components/ or lib/", () => {
    const found = SOURCES.flatMap((file) => lintSource(relative(root, file).split(sep).join("/"), readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });

  it("scans the app's source", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.some((file) => file.endsWith(join("components", "ui", "button.tsx")))).toBe(true);
  });

  // Each of these is what the lint exists to stop, so each has to be caught, with its file and line.
  it.each([
    ['<p className="bg-red-500">', "a Tailwind palette class, bg-red-500"],
    ['<p className="hover:text-slate-600">', "a Tailwind palette class, text-slate-600"],
    ['<p className="text-white">', "a Tailwind palette class, text-white"],
    ['const red = "#ff0000";', "a colour literal, #ff0000"],
    ['const red = "#f00";', "a colour literal, #f00"],
    ['<p className="bg-[#ff0000]">', "a colour literal, #ff0000"],
    ['<p className="text-[color:var(--x)]">', "an arbitrary colour value, text-[color:"],
    ['<p className="bg-[red]">', "an arbitrary colour value, bg-[red]"],
    ['const c = "rgb(255, 0, 0)";', "a colour function, rgb("],
    ['const c = "oklch(0.6 0.2 30)";', "a colour function, oklch("],
    ['<path fill="red" />', 'a named colour, fill="red"'],
    ["<p style={{ color: tone }}>", "style sets color, which isn't geometry"],
    ["<p style={{ width: 10, background: tone }}>", "style sets background, which isn't geometry"],
    ["<p style={looks}>", "style takes an object literal"],
    ["<p style={{ ...looks }}>", "style spreads looks"],
    ['<button className="bg-need text-need-foreground">', '"needs you" orange outside components/design-system/, bg-need'],
    ['<div className="border-need-line bg-need-soft/50">', '"needs you" orange outside components/design-system/, border-need-line'],
    ['<p className="text-[var(--need)]">', '"needs you" orange outside components/design-system/, --need'],
  ])("catches %s", (source, finding) => {
    const found = lintSource("components/example.tsx", `// line one\n${source}\n`);
    expect(found.some((line) => line.startsWith("components/example.tsx:2: ") && line.includes(finding)), found.join("\n")).toBe(true);
  });

  it.each([
    '<p className="bg-background text-muted-foreground ring-ring/50 ring-[3px] bg-transparent">',
    '<p className="text-status-neutral bg-status-neutral-surface">',
    '<a href="#main">Skip</a>',
    "const entity = '&#123;';",
    "<div style={{ width: `${percent}%` }} />",
    "<li style={{ gridTemplateColumns: `${LABEL}px ${width}px`, height: ROW }} />",
    "<div style={{ marginLeft: (start - first) * DAY, width: (finish - start + 1) * DAY }} />",
    '<div style={{ "--sidebar-width": SIDEBAR_WIDTH, ...style } as React.CSSProperties} />',
    '<path fill="none" stroke="transparent" />',
    'const joined = "/join#" + token;',
  ])("leaves %s alone", (source) => expect(lintSource("components/example.tsx", source)).toEqual([]));

  it("lets the design-system folder use orange, and the token files hold colours", () => {
    expect(lintSource("components/design-system/button.tsx", '<b className="bg-need text-need-foreground" />')).toEqual([]);
    expect(lintSource("lib/public/render.ts", 'const STYLESHEET = ":root{--fg:#14161b}";')).toEqual([]);
  });
});
