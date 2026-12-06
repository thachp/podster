import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { mermaidAssets, stubbed } from "@/lib/build/mermaid-assets";
import { PALETTE } from "./config";
import { contrast, themes } from "@/test/tokens";

const root = process.cwd();
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? (name === "node_modules" || name === "dist" ? [] : files(join(dir, name))) : [join(dir, name)]));

describe("the Mermaid build (MERMAID.md D2, MM-20, MM-22)", () => {
  it("pins mermaid and dompurify exactly", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.dependencies.mermaid).toBe("12.3.0");
    expect(pkg.dependencies.dompurify).toBe("3.5.0");
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
    expect(lock.packages["node_modules/mermaid"].version).toBe("12.3.0");
    expect(lock.packages["node_modules/dompurify"].version).toBe("3.5.0");
    // Mermaid's own DOMPurify is the pinned one, not a second copy.
    expect(lock.packages["node_modules/mermaid/node_modules/dompurify"]).toBeUndefined();
  });

  it("imports Mermaid only from the frame and parse worker entries, and the renderer only lazily", () => {
    const sources = files(root).filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file));
    const importing = sources.filter((file) => /from\s+["']mermaid["']|import\(["']mermaid["']\)/.test(readFileSync(file, "utf8"))).map((file) => file.slice(root.length + 1));
    expect(importing.sort()).toEqual(["components/agent-content/diagrams/frame-entry.ts", "components/agent-content/diagrams/parse-worker-entry.ts"]);
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      if (file.endsWith("diagram-panel.tsx")) expect(text).toMatch(/import\("\.\/renderer"\)/);
      else if (!/diagrams\/(renderer|renderer\.test)\.ts$/.test(file)) expect(text, file).not.toMatch(/from\s+["'][^"']*diagrams\/renderer["']/);
    }
  });

  it("stubs every diagram type but the five, and the layouts and libraries the frame doesn't carry", () => {
    for (const kept of ["./chunks/mermaid.core/flowDiagram-MALGAFMO.mjs", "./sequenceDiagram-5NDRBG5M.mjs", "./erDiagram-EYBAPDEH.mjs", "./classDiagram-v2-L25IHNXF.mjs", "./stateDiagram-v2-FJ4FJNEA.mjs", "./dagre-SPEB5RXH.mjs", "d3", "dompurify"]) expect(stubbed(kept), kept).toBe(false);
    for (const gone of ["./ganttDiagram-23REXITY.mjs", "./xychartDiagram-GGNKY7IX.mjs", "./architectureDiagram-YGSQEFNW.mjs", "./diagram-3B7GL73J.mjs", "./mindmap-definition-I2QAS2VK.mjs", "./elk-XV6XMXQE.mjs", "./cose-bilkent-JH36ORCC.mjs", "./swimlanes-UMQ2AFYF.mjs", "katex", "cytoscape", "cytoscape-fcose", "elkjs/lib/elk.bundled.js"]) expect(stubbed(gone), gone).toBe(true);
  });

  it("builds the frame and the parse worker as single classic scripts inside the 1 MB gzipped budget", { timeout: 120_000 }, async () => {
    const { frame, worker } = await mermaidAssets();
    for (const file of [frame, worker]) {
      expect(file.fileName).toMatch(/^_next\/static\/frames\/mermaid-(frame|parse)-[0-9a-f]{16}\.js$/);
      // No module syntax: in the frame's opaque origin a module script would need CORS headers (S0).
      expect(file.code).not.toMatch(/\bimport\s*\(|^\s*import\s|^\s*export\s/m);
    }
    const gzipped = gzipSync(frame.code, { level: 9 }).length;
    expect(gzipped).toBeLessThan(1024 * 1024);
    expect(frame.code).toContain("podster-mermaid-frame");
    // The worker has the stand-in, never DOMPurify's own sanitizer.
    expect(worker.code).not.toContain("DOMPurify");
  });
});

describe("diagram colours (MERMAID.md D5, MM-17)", () => {
  it.each(["light", "dark"] as const)("copy app/globals.css's %s tokens", (theme) => {
    const tokens = themes()[theme];
    const c = PALETTE[theme];
    expect([c.text, c.muted, c.fill, c.stroke, c.header, c.surface]).toEqual([tokens.foreground, tokens["muted-foreground"], tokens.sunk, tokens.control, tokens.border, tokens.surface].map((value) => value.toLowerCase()));
  });

  it.each(["light", "dark"] as const)("keep text at 4.5:1 or more on every fill in %s, with no orange", (theme) => {
    const c = PALETTE[theme];
    for (const back of [c.fill, c.header, c.surface]) for (const fore of [c.text, c.muted]) expect(contrast(fore, back), `${fore} on ${back}`).toBeGreaterThanOrEqual(4.5);
    // Lines and boxes need 3:1 against the panel.
    expect(contrast(c.stroke, c.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(c.muted, c.surface)).toBeGreaterThanOrEqual(3);
    // Greys only: orange means "this needs you", and a diagram never does.
    for (const colour of Object.values(c)) {
      const channels = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
      expect(Math.max(...channels) - Math.min(...channels), colour).toBeLessThanOrEqual(24);
    }
  });
});
