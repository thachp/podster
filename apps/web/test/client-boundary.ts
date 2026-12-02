/// <reference types="vite/client" />
import { isValidElement, type ReactElement } from "react";

/**
 * A guard for the line between a server page and the client components it renders. React sends a client component's
 * props over the wire, and refuses what it can't serialize: a function that isn't a server action, a class instance, an
 * unregistered symbol. A test that calls a server page and renders the result in jsdom never serializes anything, so it
 * misses this, and the page answers 500 for real. This walks the element tree a server page returns and names every such
 * prop.
 *
 * Which components are client components is read from the source: a module under `app/` or `components/` whose first
 * statement is "use client". Server components it meets are expanded when they are plain functions, so a client
 * component rendered inside one is checked too; one that is async, or throws when called outside React, is walked only
 * through the props it was given.
 */
const sources = import.meta.glob<string>(["/app/**/*.tsx", "/components/**/*.tsx", "!/**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
const loaders = import.meta.glob<Record<string, unknown>>(["/app/**/*.tsx", "/components/**/*.tsx", "!/**/*.test.tsx"]);

/**
 * Whether a module's first statement is the "use client" directive. One pass from the start, with no regular expression:
 * whitespace and comments are skipped by `indexOf`, so the time is linear in the file's length whatever it holds.
 */
export function isClientSource(text: string): boolean {
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    if (char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\uFEFF") {
      at += 1;
    } else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at + 2);
      if (end === -1) return false;
      at = end + 1;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      if (end === -1) return false;
      at = end + 2;
    } else {
      return text.startsWith('"use client"', at) || text.startsWith("'use client'", at);
    }
  }
  return false;
}

/** Every exported component of every client module, by reference, with a name for messages. */
export async function clientComponents(): Promise<Map<unknown, string>> {
  const found = new Map<unknown, string>();
  for (const [path, text] of Object.entries(sources)) {
    if (!isClientSource(text)) continue;
    const loaded = await loaders[path]!();
    for (const [name, value] of Object.entries(loaded)) {
      if (typeof value === "function" || (typeof value === "object" && value !== null && "$$typeof" in value)) found.set(value, `${name} (${path.slice(1)})`);
    }
  }
  return found;
}

const SERVER_REFERENCE = Symbol.for("react.server.reference");
const SERIALIZABLE_CLASSES = [Date, Map, Set, ArrayBuffer, DataView, Promise, URLSearchParams] as const;

function checkValue(value: unknown, where: string, clients: Map<unknown, string>, problems: string[], seen: Set<unknown>) {
  if (typeof value === "function") {
    if ((value as { $$typeof?: symbol }).$$typeof !== SERVER_REFERENCE) problems.push(`${where} is a function`);
    return;
  }
  if (typeof value === "symbol") {
    if (Symbol.keyFor(value) === undefined) problems.push(`${where} is a symbol that isn't registered`);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (isValidElement(value)) return visit(value, clients, problems, seen);
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) return value.forEach((item, index) => checkValue(item, `${where}[${index}]`, clients, problems, seen));
  if (value instanceof Map) return [...value].forEach(([key, item], index) => (checkValue(key, `${where} key ${index}`, clients, problems, seen), checkValue(item, `${where} value ${index}`, clients, problems, seen)));
  if (value instanceof Set) return [...value].forEach((item, index) => checkValue(item, `${where} item ${index}`, clients, problems, seen));
  if (ArrayBuffer.isView(value) || SERIALIZABLE_CLASSES.some((kind) => value instanceof kind)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    problems.push(`${where} is an instance of ${(value as { constructor?: { name?: string } }).constructor?.name ?? "a class"}`);
    return;
  }
  for (const [key, item] of Object.entries(value)) checkValue(item, `${where}.${key}`, clients, problems, seen);
}

/** Walks a node's props for nested elements, without judging the props themselves: they stay on the server. */
function walkServerProps(props: Record<string, unknown>, clients: Map<unknown, string>, problems: string[], seen: Set<unknown>) {
  const nodes = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(nodes);
    if (isValidElement(value)) visit(value, clients, problems, seen);
  };
  for (const value of Object.values(props)) nodes(value);
}

function visit(node: unknown, clients: Map<unknown, string>, problems: string[], seen: Set<unknown>): void {
  if (Array.isArray(node)) return node.forEach((child) => visit(child, clients, problems, seen));
  if (!isValidElement(node) || seen.has(node)) return;
  // A server component's children are reached twice, through its props and by expanding it; each is checked once.
  seen.add(node);
  const element = node as ReactElement<Record<string, unknown>>;
  const props = element.props ?? {};
  const client = clients.get(element.type);
  if (client) {
    for (const [prop, value] of Object.entries(props)) checkValue(value, `<${client.split(" ")[0]}> prop ${prop}`, clients, problems, seen);
    return;
  }
  walkServerProps(props, clients, problems, seen);
  // A plain server component: expand it, so the client components it renders are checked too.
  if (typeof element.type === "function") {
    try {
      const out = (element.type as (props: unknown) => unknown)(props);
      if (out && typeof (out as Promise<unknown>).then === "function") (out as Promise<unknown>).catch(() => null);
      else visit(out, clients, problems, seen);
    } catch {
      // Not callable outside React (a hook, a class). Its props were walked above.
    }
  }
}

/** Every prop that couldn't cross from the server to a client component, anywhere in what a server page returned. */
export function boundaryProblems(tree: unknown, clients: Map<unknown, string>): string[] {
  const problems: string[] = [];
  visit(tree, clients, problems, new Set());
  return problems;
}

/** One `import ... from "..."` statement: what it brings in and from where. Side-effect imports are left out. */
type ImportStatement = { clause: string; from: string };

/**
 * Every static import statement in a module, read with `indexOf` alone, so the time is linear in the file's length. A
 * statement starts at the beginning of a line; its clause runs to the next ` from "` or ` from '`, and a quote that comes
 * first means a side-effect import, which brings in no names.
 */
export function importStatements(text: string): ImportStatement[] {
  const found: ImportStatement[] = [];
  let at = text.startsWith("import ") ? 0 : text.indexOf("\nimport ");
  while (at !== -1) {
    const start = text[at] === "\n" ? at + 1 : at;
    const next = text.indexOf("\nimport ", start);
    const end = next === -1 ? text.length : next;
    const statement = text.slice(start + "import ".length, end);
    const double = statement.indexOf(' from "');
    const single = statement.indexOf(" from '");
    const fromAt = double === -1 ? single : single === -1 ? double : Math.min(double, single);
    const firstQuote = Math.min(...[statement.indexOf('"'), statement.indexOf("'")].map((index) => (index === -1 ? Infinity : index)));
    if (fromAt !== -1 && fromAt + 6 === firstQuote) {
      const quote = statement[firstQuote]!;
      const close = statement.indexOf(quote, firstQuote + 1);
      if (close !== -1) found.push({ clause: statement.slice(0, fromAt).trim(), from: statement.slice(firstQuote + 1, close) });
    }
    at = next;
  }
  return found;
}

/** The values a clause imports, without type-only ones: `default` for a default import, `*` for a namespace. */
export function importedValues(clause: string): string[] {
  if (clause.startsWith("type ")) return [];
  const names: string[] = [];
  const open = clause.indexOf("{");
  const head = (open === -1 ? clause : clause.slice(0, open)).replaceAll(",", " ").trim();
  if (head.startsWith("* as ")) names.push("*");
  else if (head !== "") names.push("default");
  if (open !== -1) {
    const close = clause.indexOf("}", open);
    for (const part of clause.slice(open + 1, close === -1 ? clause.length : close).split(",")) {
      const name = part.trim();
      if (name === "" || name.startsWith("type ")) continue;
      const as = name.indexOf(" as ");
      names.push(as === -1 ? name : name.slice(0, as).trim());
    }
  }
  return names;
}

const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The module a specifier names, among `known`, for relative and `@/` specifiers; null for packages and unknown files. */
export function resolveImport(from: string, specifier: string, known: Set<string>): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = "/" + specifier.slice(2);
  else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parts = from.split("/").slice(0, -1);
    for (const part of specifier.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    base = parts.join("/");
  } else return null;
  for (const extension of EXTENSIONS) if (known.has(base + extension)) return base + extension;
  return null;
}

/** Whether a name is one a server module may take from a client module: a component, which renders as a client reference. */
const isComponentName = (name: string) => name !== "*" && (name === "default" || (name[0]! >= "A" && name[0]! <= "Z"));

/**
 * Every value a server module imports from a client module that isn't a component. In the server build each export of a
 * "use client" module is a client reference: a component renders through it, but a helper called on the server isn't the
 * function its source shows, and the page fails (issue 836). Server modules are those reached from `entries` through
 * value imports that don't cross into a client module.
 */
export function serverImportsOfClientCode(files: Record<string, string>, entries: string[]): string[] {
  const known = new Set(Object.keys(files));
  const problems: string[] = [];
  const seen = new Set<string>();
  const queue = entries.filter((entry) => known.has(entry) && !isClientSource(files[entry]!));
  while (queue.length > 0) {
    const path = queue.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    for (const { clause, from } of importStatements(files[path]!)) {
      // A type-only import is erased: it loads nothing at run time.
      const target = clause.startsWith("type ") ? null : resolveImport(path, from, known);
      if (target === null) continue;
      if (!isClientSource(files[target]!)) {
        queue.push(target);
        continue;
      }
      for (const name of importedValues(clause)) if (!isComponentName(name)) problems.push(`${path.slice(1)} imports ${name} from client module ${target.slice(1)}`);
    }
  }
  return problems.sort();
}

/** This app's modules, as source, and the files the server renders from: pages, layouts, routes and middleware. */
export const appModules = import.meta.glob<string>(["/app/**/*.{ts,tsx}", "/components/**/*.{ts,tsx}", "/lib/**/*.{ts,tsx}", "/hooks/**/*.{ts,tsx}", "/middleware.ts", "!/**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });
const ENTRY_NAMES = ["page.tsx", "layout.tsx", "not-found.tsx", "route.ts"];
export const serverEntries = Object.keys(appModules).filter((path) => path === "/middleware.ts" || ENTRY_NAMES.includes(path.slice(path.lastIndexOf("/") + 1)));
