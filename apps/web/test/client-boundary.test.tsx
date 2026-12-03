import { describe, expect, it } from "vitest";
import { ReleaseSection } from "@/app/(shell)/w/[id]/settings/release-section";
import { appModules, boundaryProblems, clientComponents, importedValues, importStatements, isClientSource, resolveImport, serverEntries, serverImportsOfClientCode } from "./client-boundary";

const Client = (_props: Record<string, unknown>) => null;
const Server = ({ children }: { children?: React.ReactNode }) => <section>{children}</section>;
const clients = new Map<unknown, string>([[Client, "Client (test)"]]);
class Thing {}

describe("the client boundary guard", () => {
  it("reads which modules are client components from their first statement", () => {
    expect(isClientSource('"use client";\nimport x from "y";')).toBe(true);
    expect(isClientSource("// a note\n'use client';")).toBe(true);
    expect(isClientSource('import x from "y";\n"use client";')).toBe(false);
    expect(isClientSource('/* a\n block */\n// line\n\uFEFF  "use client"')).toBe(true);
    expect(isClientSource('/* "use client" */ import x from "y";')).toBe(false);
    expect(isClientSource("/* never closed")).toBe(false);
    expect(isClientSource('"use server";')).toBe(false);
    expect(isClientSource("")).toBe(false);
  });

  // No wall-clock margin: the suite's own timeout is the bound, and a backtracking scan would hang it on these.
  it("reads hostile files, CodeQL's alert 23 input among them, to the right answer", () => {
    expect(isClientSource("/*" + "*//*".repeat(50_000))).toBe(false);
    expect(isClientSource("/*" + "*/".repeat(50_000))).toBe(false);
    expect(isClientSource("/**/".repeat(50_000) + "x")).toBe(false);
    expect(isClientSource("//\n".repeat(50_000) + '"use client"')).toBe(true);
    expect(isClientSource("/**/".repeat(50_000) + "'use client'")).toBe(true);
  });

  it("finds this app's client components, and not its server pages", async () => {
    const found = await clientComponents();
    expect(found.has(ReleaseSection)).toBe(true);
    expect([...found.values()].some((name) => name.includes("settings/page.tsx"))).toBe(false);
  });

  it("names a function, a class instance or an unregistered symbol passed to a client component, wherever it sits", () => {
    const tree = (
      <Server>
        <div>
          <Client name="ok" at={new Date(0)} list={[1, "a", null]} nested={{ fine: true }} slot={<Client inner={() => 1} />} onPick={() => 1} />
          <Client thing={new Thing()} tag={Symbol("x")} shared={Symbol.for("x")} />
        </div>
      </Server>
    );
    expect(boundaryProblems(tree, clients)).toEqual(["<Client> prop inner is a function", "<Client> prop onPick is a function", "<Client> prop thing is an instance of Thing", "<Client> prop tag is a symbol that isn't registered"]);
  });

  it("leaves server components' own props alone, and finds a client component a server component renders", () => {
    const Wraps = ({ pick }: { pick: () => number }) => <Client n={pick()} again={pick} />;
    expect(boundaryProblems(<Wraps pick={() => 2} />, clients)).toEqual(["<Client> prop again is a function"]);
    expect(boundaryProblems(<Server>{[<Client key="a" n={1} />]}</Server>, clients)).toEqual([]);
  });
});

describe("the server import guard", () => {
  it("reads import statements, their values and where they come from", () => {
    const text = 'import "./side.css";\nimport type { A } from "./a";\nimport B, { c, type D, e as f } from \'./b\';\nimport * as all from "@/lib/x";\nimport {\n  g,\n  H,\n} from "../g";\nconst s = "import x from \'y\'";';
    expect(importStatements(text)).toEqual([
      { clause: "type { A }", from: "./a" },
      { clause: "B, { c, type D, e as f }", from: "./b" },
      { clause: "* as all", from: "@/lib/x" },
      { clause: "{\n  g,\n  H,\n}", from: "../g" },
    ]);
    expect(importedValues("type { A }")).toEqual([]);
    expect(importedValues("B, { c, type D, e as f }")).toEqual(["default", "c", "e"]);
    expect(importedValues("* as all")).toEqual(["*"]);
    expect(importedValues("{\n  g,\n  H,\n}")).toEqual(["g", "H"]);
  });

  it("resolves relative and @/ specifiers to the app's modules, and leaves packages alone", () => {
    const known = new Set(["/app/w/settings/model.ts", "/app/w/team/grants.tsx", "/lib/x/index.ts"]);
    expect(resolveImport("/app/w/settings/page.tsx", "./model", known)).toBe("/app/w/settings/model.ts");
    expect(resolveImport("/app/w/settings/page.tsx", "../team/grants", known)).toBe("/app/w/team/grants.tsx");
    expect(resolveImport("/app/w/settings/page.tsx", "@/lib/x", known)).toBe("/lib/x/index.ts");
    expect(resolveImport("/app/w/settings/page.tsx", "react", known)).toBeNull();
    expect(resolveImport("/app/w/settings/page.tsx", "./missing", known)).toBeNull();
  });

  // Issue 836: Code and releases' server render called a helper exported from the grant list's "use client" module.
  it("names a helper a server module takes from a client module, and allows components and types", () => {
    const files = {
      "/app/w/settings/page.tsx": 'import { codeSection } from "./code-section";',
      "/app/w/settings/code-section.tsx": 'import { mayGrant, Grants, type Props } from "../team/grants";\nimport type { Only } from "../team/types-only";',
      "/app/w/team/grants.tsx": '"use client";\nimport { helper } from "./helper";\nexport const mayGrant = () => true;\nexport function Grants() { return null; }',
      "/app/w/team/helper.ts": 'import { thing } from "./client-thing";',
      "/app/w/team/types-only.ts": 'import { thing } from "./client-thing";',
      "/app/w/team/client-thing.ts": '"use client";\nexport const thing = 1;',
    };
    expect(serverImportsOfClientCode(files, ["/app/w/settings/page.tsx"])).toEqual(["app/w/settings/code-section.tsx imports mayGrant from client module app/w/team/grants.tsx"]);
  });

  it("finds no server module in this app that calls into a client module", () => {
    expect(serverEntries.some((path) => path.endsWith("/w/[id]/settings/page.tsx"))).toBe(true);
    expect(Object.keys(appModules).length).toBeGreaterThan(serverEntries.length);
    expect(serverImportsOfClientCode(appModules, serverEntries)).toEqual([]);
  });
});
