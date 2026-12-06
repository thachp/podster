/**
 * The renderer frame's one script (docs/spec/MERMAID.md D3d). It runs in `<iframe sandbox="allow-scripts">` at /frames/mermaid,
 * an opaque origin with no network, cookies or storage, and draws one diagram at a time with Mermaid. It answers over the port
 * the page hands it, with an SVG string or a fixed error code, and never with DOM or Mermaid's own message. It's built as one
 * classic script, because a module script in an opaque-origin frame needs CORS headers on every chunk (S0).
 */
import mermaid from "mermaid";
import { mermaidConfig } from "./config";
import { errorLine, FRAME_HELLO, isUnknownType, type DiagramTheme, type ProbeRequest, type RenderReply, type RenderRequest } from "./protocol";

let theme: DiagramTheme | null = null;
let port: MessagePort | null = null;
let next = 0;

function use(wanted: DiagramTheme) {
  if (theme === wanted) return;
  mermaid.initialize(mermaidConfig(wanted));
  theme = wanted;
}

async function draw({ id, source, theme: wanted }: RenderRequest): Promise<RenderReply> {
  try {
    use(wanted === "dark" ? "dark" : "light");
    next += 1;
    const { svg } = await mermaid.render(`d${next}`, String(source));
    return { id, svg };
  } catch (error) {
    if (isUnknownType(error)) return { id, error: "unsupported" };
    if (error instanceof Error && /maximum text size|too many edges|edge limit/i.test(error.message)) return { id, error: "too_large" };
    return { id, error: "syntax", line: errorLine(error) };
  } finally {
    // Mermaid leaves its scratch element behind on a failure.
    document.querySelectorAll("body > [id^='dd']").forEach((element) => element.remove());
  }
}

window.addEventListener("message", (event) => {
  if (port || event.source !== window.parent || !event.ports[0]) return;
  port = event.ports[0];
  // One diagram at a time, in order: the page sends the next only after this one's answer.
  port.onmessage = ({ data }: MessageEvent<RenderRequest | ProbeRequest>) => {
    if (typeof data?.id !== "number") return;
    // The page's probe: is this frame's thread the page's thread? It's a short, bounded busy wait.
    if ("spin" in data && typeof data.spin === "number") {
      const until = performance.now() + Math.min(Math.max(data.spin, 0), 200);
      while (performance.now() < until) {
        // Busy on purpose.
      }
      port?.postMessage({ id: data.id, spun: true } satisfies RenderReply);
      return;
    }
    if (!("source" in data) || typeof data.source !== "string") return;
    draw(data).then((reply) => port?.postMessage(reply));
  };
  use("light");
  port.postMessage({ ready: true } satisfies RenderReply);
});

// The frame's origin is opaque, so this can't name the page's. It carries no data.
window.parent.postMessage(FRAME_HELLO, "*");
