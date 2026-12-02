/**
 * A guard for forms filled in before the page hydrates. A control someone types into before React arrives shows its text,
 * but a controlled field's state is still the server's, so the text is lost or never sent. `useEarlyInput` hands it over.
 * CI's browser check ("forms filled in before the page is ready keep what they show") finds a form that forgot it, but only
 * in the browser job; this finds it in `npm test`, from the source.
 *
 * In a client module, every `<form` whose body holds a native `input`, `textarea` or `select`, or one of `CONTROL_WRAPPERS`,
 * needs one of:
 * - `ref={x}` on the form, on an element inside it, or on an element around it, where `x` comes from `useEarlyInput()` in
 *   the same file or is named `early…` (a ref handed down from a parent that called the hook);
 * - an `early-input:` comment, with its reason, in the comment lines straight above the `<form` line: for a form that can't
 *   be on the page before it hydrates (behind a click, in a portal, after a client-side load) or holds no React state.
 *
 * It reads the source as text, with linear scans and no backtracking regular expression, so it may misread JSX it has never
 * seen. It leans to reporting, and the marker is the way out.
 */

/** The app's own components that render a native control, so a form holding one has fields too. */
export const CONTROL_WRAPPERS = ["Input", "MarkdownField", "ShowFilter"] as const;

const NATIVE_CONTROLS = ["input", "textarea", "select"] as const;
const MARKER = "early-input:";
/** A reason is at least this long, so a bare marker doesn't pass. */
const MIN_REASON = 12;

const isNameChar = (char: string | undefined) => char !== undefined && /[A-Za-z0-9_$.-]/.test(char);
const isSpace = (char: string | undefined) => char === " " || char === "\t" || char === "\n" || char === "\r";

/** Whether a JSX tag `<name` opens at `at`, with the name ending there. */
function opensTag(text: string, at: number, name: string): boolean {
  return text[at] === "<" && text.startsWith(name, at + 1) && !isNameChar(text[at + 1 + name.length]);
}

/**
 * Where the opening tag that starts at `at` ends (just past its `>`), and whether it closes itself. Braces are counted and
 * quoted attribute values skipped, so an arrow function's `=>` or a `>` in a string doesn't end it.
 */
function openingTagEnd(text: string, at: number): { end: number; selfClosing: boolean } | null {
  let depth = 0;
  for (let i = at + 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (depth === 0 && (char === '"' || char === "'")) {
      const close = text.indexOf(char, i + 1);
      if (close === -1) return null;
      i = close;
    } else if (depth === 0 && char === ">") return { end: i + 1, selfClosing: text[i - 1] === "/" };
  }
  return null;
}

/** The span of the element whose opening tag starts at `at`, to just past its matching closing tag. */
export function elementSpan(text: string, at: number): { start: number; open: number; end: number } | null {
  let name = "";
  for (let i = at + 1; isNameChar(text[i]); i++) name += text[i];
  if (!name) return null;
  const first = openingTagEnd(text, at);
  if (!first) return null;
  if (first.selfClosing) return { start: at, open: first.end, end: first.end };
  let depth = 1;
  let i = first.end;
  while (i < text.length) {
    const next = text.indexOf("<", i);
    if (next === -1) return null;
    if (text.startsWith(`</${name}`, next) && !isNameChar(text[next + 2 + name.length])) {
      depth -= 1;
      const close = text.indexOf(">", next);
      if (close === -1) return null;
      if (depth === 0) return { start: at, open: first.end, end: close + 1 };
      i = close + 1;
    } else if (opensTag(text, next, name)) {
      const inner = openingTagEnd(text, next);
      if (!inner) return null;
      if (!inner.selfClosing) depth += 1;
      i = inner.end;
    } else i = next + 1;
  }
  return null;
}

/** Every index where `<name` opens a tag. */
function tagStarts(text: string, name: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(`<${name}`); at !== -1; at = text.indexOf(`<${name}`, at + 1)) if (opensTag(text, at, name)) found.push(at);
  return found;
}

/** Whether a form's body holds a field someone could fill in: a native control that isn't hidden, or a wrapper of one. */
function holdsControls(body: string): boolean {
  for (const name of NATIVE_CONTROLS) {
    for (const at of tagStarts(body, name)) {
      const tag = openingTagEnd(body, at);
      const opening = body.slice(at, tag?.end ?? body.length);
      if (!(name === "input" && (opening.includes('type="hidden"') || opening.includes("type='hidden'")))) return true;
    }
  }
  return CONTROL_WRAPPERS.some((name) => tagStarts(body, name).length > 0);
}

/** The names this file gives `useEarlyInput()`'s ref: `const early = useEarlyInput(...)`. */
function earlyNames(text: string): Set<string> {
  const names = new Set<string>();
  for (let at = text.indexOf("useEarlyInput"); at !== -1; at = text.indexOf("useEarlyInput", at + 1)) {
    let i = at - 1;
    while (isSpace(text[i])) i -= 1;
    if (text[i] !== "=") continue;
    i -= 1;
    while (isSpace(text[i])) i -= 1;
    let name = "";
    while (i >= 0 && /[A-Za-z0-9_$]/.test(text[i]!)) name = text[i--] + name;
    if (name) names.add(name);
  }
  return names;
}

/** The start of every element given an early-input ref: `ref={early}`, `ref={agentForm}` where that came from the hook. */
function earlyRefElements(text: string, names: Set<string>): number[] {
  const found: number[] = [];
  for (let at = text.indexOf("ref={"); at !== -1; at = text.indexOf("ref={", at + 1)) {
    if (isNameChar(text[at - 1])) continue;
    const close = text.indexOf("}", at);
    const name = text.slice(at + 5, close).trim();
    if (!(names.has(name) || name.startsWith("early"))) continue;
    const start = text.lastIndexOf("<", at);
    if (start !== -1) found.push(start);
  }
  return found;
}

/** The comment lines straight above `at`'s line, as one string, for the opt-out marker. */
function commentAbove(text: string, at: number): string {
  const lines = text.slice(0, text.lastIndexOf("\n", at) + 1).split("\n");
  lines.pop();
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (line.startsWith("//") || line.startsWith("{/*") || line.startsWith("/*") || line.startsWith("*") || line.endsWith("*/}") || line.endsWith("*/")) kept.unshift(line);
    else break;
  }
  return kept.join(" ");
}

function hasReason(comment: string): boolean {
  const at = comment.indexOf(MARKER);
  if (at === -1) return false;
  const reason = comment.slice(at + MARKER.length).replace(/\*\/\}?/g, "").trim();
  return reason.length >= MIN_REASON;
}

const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;

/** Each form in a client module's source that holds fields and neither uses `useEarlyInput` nor says why it needn't. */
export function earlyInputProblems(path: string, text: string): string[] {
  const names = earlyNames(text);
  const refs = earlyRefElements(text, names)
    .map((start) => elementSpan(text, start))
    .filter((span) => span !== null);
  const problems: string[] = [];
  for (const at of tagStarts(text, "form")) {
    const form = elementSpan(text, at);
    const where = `${path}:${lineOf(text, at)}`;
    if (!form) {
      problems.push(`${where}: a <form> this guard can't read to its end`);
      continue;
    }
    if (!holdsControls(text.slice(form.start, form.end))) continue;
    // On the form, around it, or inside it.
    if (refs.some((ref) => (ref.start <= form.start && ref.end >= form.end) || (ref.start >= form.start && ref.start < form.end))) continue;
    const comment = commentAbove(text, at);
    if (hasReason(comment)) continue;
    problems.push(
      comment.includes(MARKER)
        ? `${where}: its early-input marker gives no reason`
        : `${where}: a <form> with fields that doesn't use useEarlyInput, so what's typed before the page is ready is lost. Put its ref on the form, or say why it can't be filled in early with an "early-input:" comment above it`,
    );
  }
  return problems;
}
