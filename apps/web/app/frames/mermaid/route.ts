import { FRAME_SCRIPT } from "virtual:podster-mermaid";
import { FRAME_PAGE_HEADERS } from "@/lib/security-headers";

/**
 * The Mermaid renderer frame (issue 1027, docs/spec/MERMAID.md D3d, 3e): one static page that loads one script file, the same
 * for everyone. It reads no cookie and calls nothing. Its headers are its own, so next.config's rule leaves it out.
 */
const FRAME_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Diagram renderer</title><script src="${FRAME_SCRIPT}"></script></head><body></body></html>`;

export function GET() {
  return new Response(FRAME_PAGE, { status: 200, headers: FRAME_PAGE_HEADERS });
}
