/**
 * Builds the Mermaid renderer frame's script and the parse worker's (docs/spec/MERMAID.md D2, D3d, S0), and gives the app
 * their addresses through `virtual:podster-mermaid`.
 *
 * Each is ONE classic script: in the frame's opaque origin a module script, and each chunk it imports, would need CORS
 * headers. Only the five allowed diagram types are kept. Every other type, and the ELK, cose-bilkent and swimlane layouts,
 * KaTeX and cytoscape, are replaced with a stub that throws if it's ever reached, which the screening before drawing means it
 * isn't. The parse worker's DOMPurify is a stand-in, because a worker has no window and nothing parsed there is shown.
 *
 * The files land in the client build under `_next/static/frames/`, named by their content's hash, so they're cached as the
 * rest of `_next/static` is. Nothing here is in the dashboard's own chunks.
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";

export const VIRTUAL_ID = "virtual:podster-mermaid";
const RESOLVED = "\0" + VIRTUAL_ID;
const STUB = "\0podster-mermaid-stub";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const FRAME_ENTRY = here("../components/agent-content/diagrams/frame-entry.ts");
const WORKER_ENTRY = here("../components/agent-content/diagrams/parse-worker-entry.ts");
const PURIFY_SHIM = here("../components/agent-content/diagrams/purify-shim.ts");

/** Mermaid's chunks for the allowed types. Every other diagram chunk is stubbed. */
const KEEP = /^(flowDiagram|sequenceDiagram|erDiagram|classDiagram-v2|stateDiagram-v2)-[A-Z0-9]+\.mjs$/;
const DIAGRAM_CHUNK = /^([A-Za-z]+Diagram(-v2)?|[a-z]+-definition|diagram|elk|cose-bilkent|swimlanes)-[A-Z0-9]+\.mjs$/;
const STUBBED_PACKAGES = /^(katex|cytoscape|cytoscape-[\w-]+|elkjs(\/.*)?)$/;

export const STUB_SOURCE = "export default class Unavailable { layout() { throw new Error('unavailable'); } }\nexport const diagram = undefined;\n";

/** Whether an import is one the frame never carries. */
export function stubbed(source: string) {
  if (STUBBED_PACKAGES.test(source)) return true;
  const base = source.split("/").pop() ?? "";
  return DIAGRAM_CHUNK.test(base) && !KEEP.test(base);
}

function stubs(): Plugin {
  return {
    name: "podster-mermaid-stubs",
    enforce: "pre",
    resolveId(source) {
      return stubbed(source) ? STUB : null;
    },
    load(id) {
      return id === STUB ? STUB_SOURCE : null;
    },
  };
}

type Built = { fileName: string; code: string };
export type MermaidAssets = { frame: Built; worker: Built };

async function bundle(entry: string, name: string, shim: boolean): Promise<Built> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    mode: "production",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: { alias: shim ? [{ find: /^dompurify$/, replacement: PURIFY_SHIM }] : [] },
    plugins: [stubs()],
    build: {
      write: false,
      minify: true,
      sourcemap: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: { entry, formats: ["iife"], name: "PodsterMermaid", fileName: () => "out.js" },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as { output: { type: string; code?: string }[] }[];
  const chunks = outputs.flatMap((one) => one.output).filter((item) => item.type === "chunk");
  if (chunks.length !== 1 || !chunks[0].code) throw new Error(`the Mermaid ${name} script should be one chunk, and is ${chunks.length}`);
  const code = chunks[0].code;
  const hash = createHash("sha256").update(code).digest("hex").slice(0, 16);
  return { fileName: `_next/static/frames/${name}-${hash}.js`, code };
}

let built: Promise<MermaidAssets> | null = null;

/** Both scripts, built once per process. */
export function mermaidAssets(): Promise<MermaidAssets> {
  built ??= Promise.all([bundle(FRAME_ENTRY, "mermaid-frame", false), bundle(WORKER_ENTRY, "mermaid-parse", true)]).then(([frame, worker]) => ({ frame, worker }));
  return built;
}

export function mermaidAssetsPlugin(): Plugin {
  return {
    name: "podster-mermaid-assets",
    resolveId(source) {
      return source === VIRTUAL_ID ? RESOLVED : null;
    },
    async load(id) {
      if (id !== RESOLVED) return null;
      const { frame, worker } = await mermaidAssets();
      return `export const FRAME_SCRIPT = ${JSON.stringify("/" + frame.fileName)};\nexport const PARSE_WORKER = ${JSON.stringify("/" + worker.fileName)};\n`;
    },
    async generateBundle() {
      if (this.environment?.name !== "client") return;
      const { frame, worker } = await mermaidAssets();
      for (const file of [frame, worker]) this.emitFile({ type: "asset", fileName: file.fileName, source: file.code });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? "").split("?")[0];
        if (!path.startsWith("/_next/static/frames/")) return next();
        mermaidAssets().then(({ frame, worker }) => {
          const file = [frame, worker].find((one) => "/" + one.fileName === path);
          if (!file) return next();
          response.setHeader("Content-Type", "text/javascript; charset=utf-8");
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.end(file.code);
        }, next);
      });
    },
  };
}
