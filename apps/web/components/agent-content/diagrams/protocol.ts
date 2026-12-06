/** What crosses between the page, the parse worker and the renderer frame. Plain strings and numbers only, never markup to run. */

export type DiagramTheme = "light" | "dark";

/** The frame's first word to the page, the only thing it ever posts to `parent`. Everything after goes over the port. */
export const FRAME_HELLO = "podster-mermaid-frame";

export type RenderRequest = { id: number; source: string; theme: DiagramTheme };
/** Asks the frame to keep its thread busy for `spin` ms, so the page can tell whether that blocks the page too (M1). */
export type ProbeRequest = { id: number; spin: number };
export type ErrorCode = "syntax" | "unsupported" | "too_large" | "timeout" | "unavailable";
/** A fixed code, never Mermaid's message, which repeats parts of the source in unpredictable form (D3d). */
export type RenderReply = { ready: true } | { id: number; spun: true } | { id: number; svg: string } | { id: number; error: ErrorCode; line?: number };

export type ParseRequest = { id: number; source: string };
/** `config`: Mermaid found settings in the text however they were spelt, which the screening missed (L2). */
export type ParseReply = { ready: true } | { id: number; ok: true } | { id: number; ok: false; error: "syntax" | "unsupported" | "config"; line?: number };

/** A line number is taken only as a whole number from 1 to 9999 (L4). */
export const validLine = (line: unknown): number | undefined => (typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= 9_999 ? line : undefined);

/** The line Mermaid names in its error, if any. Only the number leaves. */
export function errorLine(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const found = /\bline (\d{1,4})\b/i.exec(message);
  return found ? validLine(Number(found[1])) : undefined;
}

/** Mermaid says it this way when it has no diagram type for the text. */
export const isUnknownType = (error: unknown) => error instanceof Error && /no diagram type detected|unknown diagram/i.test(error.message);
