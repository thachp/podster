// Reads the gateway's TypeScript just enough to check how the pairing routes are wired (M7 step 5(b), ruling L5): that
// the dashboard's passthrough refuses `/v1/pairing` in real code, and that a handler is really called. It's a scanner,
// not a parser: comments are blanked first; strings, template literals and regular expression literals are read whole,
// so a quote or `//` inside one changes nothing; and a match must be a whole expression or array entry, not a substring
// of a longer one.
//
// A template literal's `${…}` is read as code, nested templates included, so a read inside one is seen. A refusal is
// different: it must be real code outside every template literal, so neither a template's text nor a `${…}` whose value
// is only rendered into text can stand in for one.
//
// A `/` after `)` or `]` is read as division, as TypeScript's grammar mostly does, but `if (x) /re/.test(y)` is a regular
// expression, and reading it wrongly can turn a string into code. Such a `/` is division for sure only when no `/` closes
// it as a regular expression on the same line; otherwise the scanner can't tell, and `passthroughRefuses` fails safe.
//
// What it can't see: a call through another name, and a passthrough that refuses `/v1/pairing` in a helper it calls.

/** Characters after which a `/` starts a regular expression rather than dividing. */
const BEFORE_REGEX = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const KEYWORDS_BEFORE_REGEX = /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|yield|await)\s*$/;

/**
 * The source with every comment replaced by spaces, keeping line breaks. With `strings`, string contents are blanked too,
 * but a template literal's `${…}` is code, read as code, so a read inside one counts as a read. With `templates`, all of
 * each template literal but its outer backticks is blanked, `${…}` included. Lengths are kept.
 */
export function blank(source, { strings = false, templates = false } = {}) {
  return scan(source, 0, false, strings, templates).out;
}

/** Where a `/` after `)` or `]` could be either division or a regular expression. */
export function unclear(source) {
  const found = [];
  scan(source, 0, false, false, false, found);
  return found;
}

/** Where a regular expression literal starting at `i` would end (its closing `/`), or -1 if none closes it on its line. */
function regexEnd(source, i) {
  let j = i + 1;
  let inClass = false;
  while (j < source.length && source[j] !== "\n" && (inClass || source[j] !== "/")) {
    if (source[j] === "\\") j += 1;
    else if (source[j] === "[") inClass = true;
    else if (source[j] === "]") inClass = false;
    j += 1;
  }
  return source[j] === "/" ? j : -1;
}

/**
 * Scans code from `start`; inside a `${…}`, stops at its closing brace and answers where that is. Each `/` after `)` or
 * `]` that could also be a regular expression is added to `unclear`.
 */
function scan(source, start, interpolation, strings, templates = false, unclear = []) {
  let out = "";
  let i = start;
  let depth = 0;
  const keep = (text) => (out += text);
  const space = (text) => (out += text.replace(/[^\n]/g, " "));
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      space(source.slice(i, stop));
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      space(source.slice(i, stop));
      i = stop;
    } else if (c === "/" && /[)\]]/.test(out.trimEnd().slice(-1)) && regexEnd(source, i) !== -1) {
      unclear.push(i);
      keep(c);
      i += 1;
    } else if (c === "/" && (BEFORE_REGEX.has(out.trimEnd().slice(-1)) || KEYWORDS_BEFORE_REGEX.test(out))) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && source[j] !== "\n" && (inClass || source[j] !== "/")) {
        if (source[j] === "\\") j += 1;
        else if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        j += 1;
      }
      while (/[a-z]/.test(source[j + 1] ?? "")) j += 1;
      const literal = source.slice(i, j + 1);
      keep(strings ? literal.replace(/[^\n]/g, " ") : literal);
      i = j + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
      const literal = source.slice(i, j + 1);
      if (strings) keep(c + literal.slice(1, -1).replace(/[^\n]/g, " ") + (j < source.length ? c : ""));
      else keep(literal);
      i = j + 1;
    } else if (c === "`") {
      // A template literal: its text is a string's, and each `${…}` in it is code, scanned to its own closing brace.
      keep(c);
      let j = i + 1;
      const text = (part) => (strings || templates ? space(part) : keep(part));
      while (j < source.length && source[j] !== "`") {
        if (source[j] === "\\") {
          text(source.slice(j, j + 2));
          j += 2;
        } else if (source[j] === "$" && source[j + 1] === "{") {
          const inner = scan(source, j + 2, true, strings, false, unclear);
          if (templates) space("${" + inner.out);
          else keep("${" + inner.out);
          j = inner.end;
          if (j < source.length) (templates ? space : keep)("}");
          j += 1;
        } else {
          text(source[j]);
          j += 1;
        }
      }
      if (j < source.length) keep("`");
      i = j + 1;
    } else {
      if (interpolation && c === "{") depth += 1;
      if (interpolation && c === "}") {
        if (depth === 0) return { out, end: i };
        depth -= 1;
      }
      keep(c);
      i += 1;
    }
  }
  return { out, end: source.length };
}

/** The body of a top-level `function name(...) {...}`, braces balanced over blanked text, or null. */
export function functionBody(source, name) {
  const range = functionRange(source, name);
  return range === null ? null : blank(source).slice(range.start, range.end);
}

/** Where the body of a top-level `function name(...) {...}` starts and ends in `source`, or null. */
function functionRange(source, name) {
  const shape = blank(source, { strings: true });
  const start = new RegExp(`(?:^|[^\\w$.])function\\s+${name}\\s*\\(`).exec(shape);
  if (!start) return null;
  const open = shape.indexOf("{", start.index);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < shape.length; i++) {
    if (shape[i] === "{") depth++;
    else if (shape[i] === "}" && --depth === 0) return { start: open + 1, end: i };
  }
  return null;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Whether `allowedPassthrough` refuses `prefix`: `!path.startsWith("prefix")` in its body, or `prefix` as an array entry
 * there. A path with a parameter, such as `/v1/workspaces/{ws}/repository/link`, is refused only by a negated regular
 * expression literal tested on `path` that is exactly that path, anchored at its start, with each parameter as one
 * segment (`[^/]+`), ending the path (`$`) or anything under it (`(?:\/|$)`).
 *
 * Only real code counts. Each match is read again over the body with strings, regular expression literals and whole
 * template literals blanked: everything but the literal (group `lit`) must still be there, and the literal must have been
 * blanked as one, so a match inside a string, a template's text or a template's `${…}` doesn't count.
 *
 * It fails safe: if any `/` before the function's end could be division or a regular expression (see `unclear`), what
 * looks like code may be a string, so nothing counts and the answer is false.
 */
export function passthroughRefuses(source, prefix) {
  const range = functionRange(source, "allowedPassthrough");
  if (range === null) return false;
  if (unclear(source).some((at) => at < range.end)) return false;
  const body = blank(source).slice(range.start, range.end);
  const real = blank(source, { strings: true, templates: true }).slice(range.start, range.end);
  const counts = (pattern) => {
    for (const match of body.matchAll(new RegExp(pattern, "gd"))) {
      const [start, end] = match.indices[0];
      const [litStart, litEnd] = match.indices.groups.lit;
      const outside = (from, to) => body.slice(from, to) === real.slice(from, to);
      if (outside(start, litStart) && outside(litEnd, end) && real.slice(litStart, litEnd).trim() === "") return true;
    }
    return false;
  };
  if (prefix.includes("{")) {
    const path = prefix.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("[^/]+");
    return counts(`!\\s*(?<lit>/${escapeRegExp(`^${path}`)}(?:${escapeRegExp("$")}|${escapeRegExp("(?:\\/|$)")})/[a-z]*)\\.test\\(\\s*path\\s*\\)`);
  }
  const quoted = `(?<q>["'\`])(?<lit>${prefix.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")})\\k<q>`;
  return counts(`!\\s*path\\.startsWith\\(\\s*${quoted}\\s*\\)`) || counts(`[\\[,]\\s*${quoted}\\s*[,\\]]`);
}

/** Whether `name(` is called in real code: not in a comment or a string, not a declaration, and not a member of something else. */
export function calls(source, name) {
  const code = blank(source, { strings: true });
  const call = new RegExp(`(?<![\\w$.])${name}\\s*\\(`, "g");
  for (const match of code.matchAll(call)) {
    if (/\bfunction\s*$/.test(code.slice(Math.max(0, match.index - 20), match.index))) continue;
    return true;
  }
  return false;
}
