import { readFileSync } from "node:fs";
import { join } from "node:path";

/** app/globals.css, read as text: the tests that use this check its token values, not how a browser applies them. */
export const GLOBALS = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

export const LIGHT = ":root {";
export const DARK_SYSTEM = ':root:not([data-theme="light"]) {';
export const DARK_SAVED = ':root[data-theme="dark"] {';

/** The custom properties declared directly in the block that opens with `selector`, in order, values as written. */
export function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = css.slice(start + selector.length, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** Each theme's tokens with every `var(--x)` alias followed to a value, as the browser would on `:root`. */
export function themes(css = GLOBALS) {
  const light = block(css, LIGHT);
  const resolve = (tokens: Record<string, string>) => {
    const out: Record<string, string> = {};
    const value = (name: string, seen: string[] = []): string => {
      if (seen.includes(name)) throw new Error(`alias loop: ${[...seen, name].join(" -> ")}`);
      const raw = tokens[name];
      if (raw === undefined) throw new Error(`--${name} isn't defined`);
      const alias = raw.match(/^var\(--([\w-]+)\)$/);
      return alias ? value(alias[1], [...seen, name]) : raw;
    };
    for (const name of Object.keys(tokens)) out[name] = value(name);
    return out;
  };
  return { light: resolve(light), dark: resolve({ ...light, ...block(css, DARK_SAVED) }) };
}

const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** WCAG 2's relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast ratio, from 1 to 21. */
export function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
