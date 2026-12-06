/** What crosses between the page, the parse worker and the renderer frame. Plain strings and numbers only, never markup to run. */

export type DiagramTheme = "light" | "dark";

/** The frame's first word to the page, the only thing it ever posts to `parent`. Everything after goes over the port. */
export const FRAME_HELLO = "podster-mermaid-frame";

export type RenderRequest = { id: number; source: string; theme: DiagramTheme };
export type ErrorCode = "syntax" | "unsupported" | "too_large" | "timeout" | "unavailable";
/** A fixed code, never Mermaid's message, which repeats parts of the source in unpredictable form (D3d). */
export type RenderReply = { ready: true } | { id: number; svg: string } | { id: number; error: ErrorCode; line?: number };

export type ParseRequest = { id: number; source: string };
export type ParseReply = { ready: true } | { id: number; ok: true } | { id: number; ok: false; error: "syntax" | "unsupported"; line?: number };

/** The line Mermaid names in its error, if any. Only the number leaves. */
export function errorLine(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const found = /\bline (\d{1,4})\b/i.exec(message);
  return found ? Number(found[1]) : undefined;
}

/** Mermaid says it this way when it has no diagram type for the text. */
export const isUnknownType = (error: unknown) => error instanceof Error && /no diagram type detected|unknown diagram/i.test(error.message);
