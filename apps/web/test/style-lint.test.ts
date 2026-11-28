import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { lintSource } from "./style-lint";

const root = process.cwd();
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
const SOURCES = [...["app", "components", "lib", "hooks"].flatMap((dir) => files(join(root, dir))), join(root, "middleware.ts")].filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));

describe("the style lint", () => {
  it("finds no raw colour, palette class, colour style or stray orange in app/, components/, lib/, hooks/ or middleware.ts", () => {
    const found = SOURCES.flatMap((file) => lintSource(relative(root, file).split(sep).join("/"), readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });

  it("scans the app's source", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    for (const file of [join("components", "ui", "button.tsx"), join("hooks", "use-mobile.ts"), "middleware.ts"]) expect(SOURCES.some((source) => source.endsWith(file)), file).toBe(true);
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
    ["<p style={{ width: 1, color }}>", "style sets color, which isn't geometry"],
    ["<p style={{ color, width: 1 }}>", "style sets color, which isn't geometry"],
    ['<p style={{ ["color"]: tone }}>', "style has a computed key"],
    ["<p style={{ [key]: tone, width: 1 }}>", "style has a computed key"],
    ['<p style={{ "background-color": tone }}>', "style sets background-color, which isn't geometry"],
    ['<p style={{ gridTemplateColumns: "1fr, 2fr", color: tone }}>', "style sets color, which isn't geometry"],
    ['<Button className="bg-destructive">', "an orange fill, border or ring"],
    ['<input className="aria-invalid:border-destructive" />', "an orange fill, border or ring"],
    ['<input className="ring-destructive/20" />', "an orange fill, border or ring"],
    ['<b className="text-destructive-foreground" />', "a token that's gone"],
    ['<p role="alert" className="text-sm text-destructive">', "orange text outside a destructive action"],
    ["<p style={looks}>", "style takes an object literal"],
    ["<p style={{ ...looks }}>", "style spreads looks"],
    ['<button className="bg-need text-need-foreground">', '"needs you" orange outside components/design-system/, bg-need'],
    ['<div className="border-need-line bg-need-soft/50">', '"needs you" orange outside components/design-system/, border-need-line'],
    ['<p className="text-[var(--need)]">', '"needs you" orange outside components/design-system/, --need'],
    ['<p className="text-status-amber">', "a retired status colour, text-status-amber"],
    ['<p className="rounded-lg bg-status-danger-surface p-3">', "a retired status colour, bg-status-danger-surface"],
    ['<path className="stroke-status-amber" />', "a retired status colour, stroke-status-amber"],
    ['const TONES = { blue: "status-blue" };', "a retired status colour, status-blue"],
    ['<p className="text-status-warning">', "a retired status colour, text-status-warning"],
    ['<p className={`bg-status-${tone}-surface`}>', "a retired status colour, bg-status-${tone}-surface"],
    ['const tone = "status-" + name;', "a retired status colour"],
    ['<span className="bg-planned" />', "the planned dot outside components/design-system/, bg-planned"],
    ['<span className="text-planned">', "the planned dot outside components/design-system/, text-planned"],
    ['<Button className="text-destructive">', "orange text outside a destructive action"],
  ])("catches %s", (source, finding) => {
    const found = lintSource("components/example.tsx", `// line one\n${source}\n`);
    expect(found.some((line) => line.startsWith("components/example.tsx:2: ") && line.includes(finding)), found.join("\n")).toBe(true);
  });

  it.each([
    '<p className="bg-background text-muted-foreground ring-ring/50 ring-[3px] bg-transparent">',
    '<p role="status">Saved</p>',
    'const path = `/tasks/${id}/release-status`;',
    '<span data-slot="status" />',
    '<a href="#main">Skip</a>',
    "const entity = '&#123;';",
    "<div style={{ width: `${percent}%` }} />",
    "<li style={{ gridTemplateColumns: `${LABEL}px ${width}px`, height: ROW }} />",
    "<div style={{ marginLeft: (start - first) * DAY, width: (finish - start + 1) * DAY }} />",
    '<div style={{ "--sidebar-width": SIDEBAR_WIDTH, ...style } as React.CSSProperties} />',
    '<path fill="none" stroke="transparent" />',
    'const joined = "/join#" + token;',
  ])("leaves %s alone", (source) => expect(lintSource("components/example.tsx", source)).toEqual([]));

  it("lets only the destructive button, badge and menu item colour text orange", () => {
    for (const file of ["components/ui/button.tsx", "components/ui/badge.tsx", "components/ui/dropdown-menu.tsx"]) expect(lintSource(file, '"text-destructive"'), file).toEqual([]);
    expect(lintSource("components/ui/input.tsx", '"text-destructive"')).not.toEqual([]);
  });

  it("lets the design-system folder use orange and the planned dot, and the token files hold colours", () => {
    expect(lintSource("components/design-system/button.tsx", '<b className="bg-need text-need-foreground text-destructive" />')).toEqual([]);
    expect(lintSource("components/design-system/status.tsx", '<i className="bg-planned" />')).toEqual([]);
    expect(lintSource("lib/public/render.ts", 'const STYLESHEET = ":root{--fg:#14161b}";')).toEqual([]);
  });
});
