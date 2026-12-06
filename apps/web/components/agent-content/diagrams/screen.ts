/**
 * What a ```mermaid fence may be before anything draws it (docs/spec/MERMAID.md D2.4, D3b, D3f). Diagram text is data, whoever
 * wrote it. These checks are line-based and overcount on purpose: a label that starts a line with `click` is refused too. The
 * notes are fixed text, the demo's, and never repeat the diagram's own words.
 */

export const KINDS = {
  flowchart: "Flowchart",
  graph: "Flowchart",
  sequenceDiagram: "Sequence diagram",
  erDiagram: "Entity relationship diagram",
  classDiagram: "Class diagram",
  "classDiagram-v2": "Class diagram",
  stateDiagram: "State diagram",
  "stateDiagram-v2": "State diagram",
} as const;

export type Kind = (typeof KINDS)[keyof typeof KINDS];

/** D3f, plus the shape limits the S0 spike asked for: layout runs where a hang can freeze the page on some engines. */
export const LIMITS = {
  chars: 8_000,
  lines: 400,
  edges: 300,
  /** Lowered from D3f's 200 after the security review (M1): layout cost grows with the graph, and WebKit runs it on the page's thread. */
  nodes: 100,
  /** One line, a label most likely. Long ones make layout measure and wrap text over and over. */
  lineChars: 500,
  subgraphs: 20,
  /** `subgraph`/composite-state nesting, and brace nesting in class and ER blocks. */
  depth: 6,
  perBody: 10,
  perPage: 30,
} as const;

export const NOTES = {
  settings: "Diagrams can’t change their own settings, so this one isn’t drawn.",
  tooLarge: "This diagram is too large to draw.",
  unsupported: "Podster doesn’t draw this kind of diagram yet.",
  perBody: "Only the first 10 diagrams here are drawn.",
  perPage: "More diagrams on this page are shown as code.",
  timeout: "This diagram took too long to draw.",
  paused: "Diagrams are paused on this page.",
  unavailable: "Diagrams can’t be drawn right now.",
  syntaxNoLine: "Mermaid couldn’t read this diagram.",
} as const;

export const syntaxNote = (line: number) => `Mermaid couldn’t read line ${line}.`;
const settingsNote = (line: number, what: string) => `Diagrams can’t change their own settings, so this one isn’t drawn. Line ${line} ${what}.`;
const clickNote = (line: number, word: string) => `Diagrams can’t have clicks or links, so this one isn’t drawn. Line ${line} has ${word}.`;

export type Screened =
  | { ok: true; kind: Kind; title: string | null; description: string | null; /** Lines before the diagram's own first line, for Mermaid's line numbers. */ offset: number }
  | { ok: false; kind: Kind | null; note: string };

const EDGE = /<?(?:-{2,}|={2,}|-\.+-?|~~~)[>xo|]?|[|}o]{1,2}(?:--|\.\.)[|{o]{1,2}|->>|-->>|-\)|--\)|-x|--x/g;
const KEYWORDS = new Set(["flowchart", "graph", "subgraph", "end", "direction", "TD", "TB", "BT", "LR", "RL", "classDef", "class", "style", "linkStyle", "participant", "actor", "as", "Note", "note", "over", "left", "right", "of", "loop", "alt", "else", "opt", "par", "and", "rect", "critical", "break", "activate", "deactivate", "autonumber", "state", "accTitle", "accDescr", "erDiagram", "sequenceDiagram", "classDiagram", "stateDiagram", "PK", "FK", "UK"]);

/** Labels, quoted text and comments don't name nodes, so they're taken out before counting names. */
const stripLabels = (line: string) => line.replace(/%%.*$/, "").replace(/"[^"]*"/g, " ").replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|>[^\]]*\]/g, " ").replace(/:.*$/, " ");

/** The kind, from the first keyword after blank lines, comments and a title-only front matter. Null for anything else. */
function kindOf(lines: string[], from: number): Kind | null {
  let at = from;
  while (at < lines.length && (!lines[at].trim() || /^\s*%%/.test(lines[at]))) at += 1;
  const word = (lines[at] ?? "").trim().split(/[\s;]+/)[0];
  return Object.hasOwn(KINDS, word) ? KINDS[word as keyof typeof KINDS] : null;
}

/** `accTitle: …`, or null. Plain text, at most 120 characters. */
function accTitle(source: string) {
  const found = /^\s*accTitle\s*:\s*(.+)$/m.exec(source)?.[1].trim();
  return found ? found.slice(0, 120) : null;
}

/** `accDescr: …` or `accDescr { … }`, or null. */
function accDescr(source: string) {
  const line = /^\s*accDescr\s*:\s*(.+)$/m.exec(source)?.[1].trim();
  if (line) return line.slice(0, 2_000);
  const block = /^\s*accDescr\s*\{([^}]*)\}/m.exec(source)?.[1].replace(/\s+/g, " ").trim();
  return block ? block.slice(0, 2_000) : null;
}

/** Whether a source may go on to be drawn, and if not, the fixed note that says why. */
export function screen(raw: string): Screened {
  const source = raw.replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const tooLarge = (kind: Kind | null): Screened => ({ ok: false, kind, note: NOTES.tooLarge });
  if (source.length > LIMITS.chars || lines.length > LIMITS.lines) return tooLarge(null);

  // Settings: a directive anywhere, or front matter that sets anything but a title.
  for (let index = 0; index < lines.length; index += 1) {
    if (/%%\s*\{/.test(lines[index])) return { ok: false, kind: null, note: settingsNote(index + 1, /^\s*%%\s*\{/.test(lines[index]) ? "starts with %%{" : "has %%{") };
  }
  let body = 0;
  // Front matter opens on the first line, unindented. A `---` anywhere else, or indented, could open settings Mermaid reads
  // after taking indentation off, so it's refused.
  const fenceLine = (line: string) => line.trim() === "---";
  const opens = lines[0].trimEnd() === "---";
  const end = opens ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---") : -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (fenceLine(lines[index]) && !(opens && (index === 0 || index === end))) return { ok: false, kind: null, note: settingsNote(index + 1, "starts a settings block") };
  }
  if (opens) {
    if (end < 0) return { ok: false, kind: null, note: syntaxNote(1) };
    for (let index = 1; index < end; index += 1) {
      if (lines[index].trim() && !/^title\s*:/i.test(lines[index])) return { ok: false, kind: null, note: settingsNote(index + 1, "sets something other than a title") };
    }
    body = end + 1;
  }
  const kind = kindOf(lines, body);

  // Clicks and links, at the start of a line or after a `;`, and `href` anywhere.
  for (let index = 0; index < lines.length; index += 1) {
    const found = /(?:^|;)\s*(click|links?|callback)\b/i.exec(lines[index]) ?? /\b(href)\b/i.exec(lines[index]);
    if (found) return { ok: false, kind, note: clickNote(index + 1, found[1].toLowerCase()) };
  }
  if (!kind) return { ok: false, kind: null, note: NOTES.unsupported };

  // Shape, roughly, before Mermaid sees it.
  let [edges, subgraphs, depth, deepest] = [0, 0, 0, 0];
  const names = new Set<string>();
  for (const line of lines.slice(body)) {
    if (line.length > LIMITS.lineChars) return tooLarge(kind);
    const text = line.replace(/%%.*$/, "");
    edges += text.match(EDGE)?.length ?? 0;
    if (/^\s*subgraph\b/.test(text)) subgraphs += 1;
    const opens = (/^\s*subgraph\b/.test(text) ? 1 : 0) + (text.match(/\{\s*$/) ? 1 : 0);
    const closes = (/^\s*end\s*$/.test(text) ? 1 : 0) + (/^\s*\}/.test(text) ? 1 : 0);
    depth = Math.max(0, depth + opens - closes);
    deepest = Math.max(deepest, depth);
    for (const name of stripLabels(text).match(/[A-Za-z_]\w*(?:-\w+)*/g) ?? []) if (!KEYWORDS.has(name)) names.add(name);
  }
  if (edges > LIMITS.edges || names.size > LIMITS.nodes || subgraphs > LIMITS.subgraphs || deepest > LIMITS.depth) return tooLarge(kind);
  return { ok: true, kind, title: accTitle(source), description: accDescr(source), offset: body };
}

/** The image's text alternative (D6). */
export const altText = (kind: Kind, title: string | null) => (title ? `${kind}: ${title}` : `${kind}. Choose Source to read it as text.`);
