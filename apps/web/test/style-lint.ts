/**
 * The style lint from docs/spec/DEMO-TO-WEB.md: colour comes only from app/globals.css's tokens, and "needs you" orange only
 * from the design-system components. It reads source text with regexes, so it's cheap and needs no parser; a finding names
 * its file and line.
 */

/**
 * Where raw colours are allowed: the tokens themselves, the public page's own stylesheet, and the diagram renderer's palette
 * (MERMAID.md D5), which draws in a frame that can't read the page's CSS. Both copy the tokens, and tests hold them to it.
 */
export const COLOUR_FILES = ["app/globals.css", "lib/public/render.ts", "components/agent-content/diagrams/config.ts"];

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

/**
 * The colour tones the shell used before the demo's tokens. They're gone: a status takes a meaning through the design
 * system's `Status`, and a message in a well is a `Notice`. Any `status-` name fails, as a utility (`text-status-…`,
 * `hover:bg-status-…`) or bare (`"status-…"`), and so does one built at run time (`status-${tone}`, `"status-" + tone`), whatever its tone. A
 * path such as `/release-status` isn't one: what comes before `status-` must be a utility or nothing.
 */
const STATUS_TONE = /(?<![\w-])(?:(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|shadow|caret|accent|placeholder)-)?status-(?:[a-z0-9][\w-]*|\$\{[^}]*\}[\w-]*|(?=["'`]))/g;

/** `planned` is a dot inside `Status`, never text and never on a well (2.96:1 on `sunk`), so only the design system draws it. */
const PLANNED = /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|divide|decoration|from|via|to)-planned(?![\w-])/g;

const NEED = [/(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|divide|decoration|shadow|from|via|to|caret|accent|placeholder)-need(?:-soft|-line|-foreground)?(?![\w-])/g, /--(?:color-)?need(?![\w])/g];

/** The only files that may colour text `destructive`: the outlined buttons, badge and menu item, as the demo's `.btn.danger`. */
export const DESTRUCTIVE_TEXT_FILES = ["components/ui/button.tsx", "components/ui/badge.tsx", "components/ui/dropdown-menu.tsx", "components/design-system/button.tsx"];

const DESTRUCTIVE: [string, RegExp, (file: string) => boolean][] = [
  ["an orange fill, border or ring, which reads as \"needs you\"", /(?<![\w-])(?:bg|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|divide|decoration|shadow|from|via|to|caret|accent|placeholder)-destructive(?![\w-])/g, () => true],
  ["a token that's gone: destructive actions have no fill", /destructive-foreground/g, () => true],
  ["orange text outside a destructive action: an error is foreground", /(?<![\w-])text-destructive(?![\w-])/g, (file) => !DESTRUCTIVE_TEXT_FILES.includes(file)],
];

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
    // Only the object's own entries: what's inside a nested `${…}`, call or object isn't one. A quoted key reads as a bare one,
    // and other strings go, so a comma inside one doesn't split an entry.
    let flat = body.replace(/(["'])([-\w]+)\1(\s*:)/g, "$2$3");
    for (let previous = ""; previous !== flat; ) [previous, flat] = [flat, flat.replace(/\{[^{}]*\}|\([^()]*\)/g, "")];
    flat = flat.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    for (const entry of flat.split(",").map((part) => part.trim()).filter(Boolean)) {
      const key = entry.match(/^([-\w]+)\s*:/)?.[1] ?? entry.match(/^([A-Za-z_$][\w$]*)$/)?.[1];
      if (entry.startsWith("[")) found.push({ line, message: "style has a computed key, which can't be checked" });
      else if (entry.startsWith("...")) {
        if (entry !== "...style") found.push({ line, message: `style spreads ${entry.slice(3).trim()}` });
      } else if (key === undefined) found.push({ line, message: `style has an entry this can't read: ${entry.slice(0, 40)}` });
      else if (!STYLE_PROPERTIES.has(key)) found.push({ line, message: `style sets ${key}, which isn't geometry` });
    }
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
    for (const match of text.matchAll(PLANNED)) found.push({ line: lineOf(text, match.index), message: `the planned dot outside ${NEED_FOLDER}, ${match[0]}` });
  }
  if (!COLOUR_FILES.includes(file)) {
    for (const match of text.matchAll(STATUS_TONE)) found.push({ line: lineOf(text, match.index), message: `a retired status colour, ${match[0]}: use Status with a meaning, or Notice` });
  }
  for (const [name, rule, applies] of DESTRUCTIVE) {
    if (applies(file)) for (const match of text.matchAll(rule)) found.push({ line: lineOf(text, match.index), message: `${name}, ${match[0]}` });
  }
  return found.sort((a, b) => a.line - b.line).map(({ line, message }) => `${file}:${line}: ${message}`);
}
