/**
 * The parse step (docs/spec/MERMAID.md D3d, S0): Mermaid parses a diagram here, under the page's 1 second limit, before it
 * goes to the renderer frame, because a diagram that hangs the frame can freeze the page on engines that keep a sandboxed
 * frame in the page's process. Only "parses" or "doesn't, at line N" comes back. In this build DOMPurify is an inert stand-in
 * (a worker has no window), which is safe only because nothing parsed here is ever shown.
 */
import mermaid from "mermaid";
import { mermaidConfig } from "./config";
import { errorLine, isUnknownType, type ParseReply, type ParseRequest } from "./protocol";

const scope = self as unknown as { postMessage(message: ParseReply): void; onmessage: ((event: MessageEvent<ParseRequest>) => void) | null };
mermaid.initialize(mermaidConfig("light"));

scope.onmessage = async ({ data }) => {
  if (typeof data?.id !== "number" || typeof data.source !== "string") return;
  let reply: ParseReply;
  try {
    const parsed = await mermaid.parse(data.source);
    // Settings in the text, however they reached Mermaid, are refused: diagrams can't change their own settings.
    const config = parsed && typeof parsed === "object" ? (parsed as { config?: unknown }).config : undefined;
    reply = config && typeof config === "object" && Object.keys(config).length > 0 ? { id: data.id, ok: false, error: "config" } : { id: data.id, ok: true };
  } catch (error) {
    reply = isUnknownType(error) ? { id: data.id, ok: false, error: "unsupported" } : { id: data.id, ok: false, error: "syntax", line: errorLine(error) };
  }
  scope.postMessage(reply);
};
scope.postMessage({ ready: true });
