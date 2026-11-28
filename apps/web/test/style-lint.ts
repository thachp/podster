/**
 * The style lint from docs/spec/DEMO-TO-WEB.md: colour comes only from app/globals.css's tokens, and "needs you" orange only
 * from the design-system components. It reads source text with regexes, so it's cheap and needs no parser; a finding names
 * its file and line.
 */

/** Where raw colours are allowed: the tokens themselves, and the public page's own stylesheet, which copies them. */
export const COLOUR_FILES = ["app/globals.css", "lib/public/render.ts"];

/** The only folder whose components may use the `need` tokens. */
export const NEED_FOLDER = "components/design-system/";

/** `style` may set geometry and nothing else: the Gantt's bars and grid, a progress bar's width, and the Sidebar's own sizes. */
export const STYLE_PROPERTIES = new Set(["width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "left", "right", "top", "bottom", "marginLeft", "gridColumn", "gridRow", "gridTemplateColumns", "gridTemplateRows", "--sidebar-width", "--sidebar-width-icon", "--skeleton-width"]);

const UTILITY = "(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|shadow|inset-shadow|drop-shadow|caret|accent|placeholder)";
const PALETTE = "(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mauve|olive|mist|taupe)";
const NAMED = "(?:white|black|red|orange|yellow|green|blue|indigo|violet|purple|pink|gray|grey|silver|maroon|navy|teal|aqua|lime|olive|fuchsia)";

const RULES: [string, RegExp][] = [
  ["a colour literal", /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi],
  ["a colour function", /(?<![\w-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color-mix)\(/gi],
  ["a named colour", new RegExp(`\\b(?:fill|stroke|color|stopColor|floodColor|lightingColor)=["']${NAMED}["']`, "g")],
  ["a Tailwind palette class", new RegExp(`(?<![\\w-])${UTILITY}-(?:${PALETTE}-(?:50|[1-9]00|950)|white|black)(?![\\w-])`, "g")],
  ["an arbitrary colour value", new RegExp(`(?<![\\w-])${UTILITY}-\\[(?:color:|#|rgba?\\(|hsla?\\(|oklch\\(|oklab\\(|${NAMED}\\])`, "g")],
];

const NEED = [/(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|divide|decoration|shadow|from|via|to|caret|accent|placeholder)-need(?:-soft|-line|-foreground)?(?![\w-])/g, /--(?:color-)?need(?![\w])/g];

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** The `{…}` that starts at `open`, braces balanced, or null if it never closes. */
function braced(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

function styleFindings(text: string): { line: number; message: string }[] {
  const found: { line: number; message: string }[] = [];
  for (const match of text.matchAll(/\bstyle=\{/g)) {
    const line = lineOf(text, match.index);
    const rest = text.slice(match.index + match[0].length);
    const open = rest.search(/\S/);
    if (rest[open] !== "{") {
      found.push({ line, message: "style takes an object literal, so its properties can be checked" });
      continue;
    }
    const body = braced(rest, open);
    if (body === null) continue;
    // Only the object's own keys: what's inside a nested `${…}` or call isn't one.
    let flat = body;
    for (let previous = ""; previous !== flat; ) [previous, flat] = [flat, flat.replace(/\{[^{}]*\}|\([^()]*\)/g, "")];
    for (const key of flat.matchAll(/(?:^|[,{])\s*(["']?)([-\w]+)\1\s*:/g)) {
      if (!STYLE_PROPERTIES.has(key[2])) found.push({ line, message: `style sets ${key[2]}, which isn't geometry` });
    }
    for (const spread of flat.matchAll(/\.\.\.\s*([\w.]+)/g)) if (spread[1] !== "style") found.push({ line, message: `style spreads ${spread[1]}` });
  }
  return found;
}

/** Every finding in one file's text, as `file:line: what`. `file` is relative to apps/web, with forward slashes. */
export function lintSource(file: string, text: string): string[] {
  const found: { line: number; message: string }[] = [];
  if (!COLOUR_FILES.includes(file)) {
    for (const [name, rule] of RULES) for (const match of text.matchAll(rule)) found.push({ line: lineOf(text, match.index), message: `${name}, ${match[0]}` });
  }
  found.push(...styleFindings(text));
  if (!file.startsWith(NEED_FOLDER)) {
    for (const rule of NEED) for (const match of text.matchAll(rule)) found.push({ line: lineOf(text, match.index), message: `"needs you" orange outside ${NEED_FOLDER}, ${match[0]}` });
  }
  return found.sort((a, b) => a.line - b.line).map(({ line, message }) => `${file}:${line}: ${message}`);
}
