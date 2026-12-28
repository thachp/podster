import type { Message } from "./task-model";

/**
 * Earlier messages in a task's Discussion (the demo's "Earlier messages", PR 1404). A task read answers only the thread's
 * latest 20 messages, with no total. `listMessages` pages the whole thread oldest first, 50 a page, after the id of the last
 * message the page before returned. So "Show earlier messages" reads from the thread's first message, one page per press, and
 * the pages land above the latest 20. The words claim only what the reads showed. The server checks access on every read; this
 * decides nothing about who may read.
 */

/** What a task read returns of the thread. */
export const LATEST_MESSAGES = 20;
/** What one `listMessages` page holds at most. */
export const MESSAGE_PAGE = 50;

export type EarlierStatus = "idle" | "loading" | "failed" | "lost";

export type EarlierState = {
  /** Messages the pages returned, oldest first, each once. */
  pages: Message[];
  /** Pages that have arrived. */
  count: number;
  status: EarlierStatus;
  /** A message a link named that isn't shown yet: pages are read until it arrives or the pages meet the latest 20. */
  seek: string | null;
  /** The linked message isn't in this discussion: the pages met the latest 20 without it. */
  missing: boolean;
};

export const NOTHING_EARLIER: EarlierState = { pages: [], count: 0, status: "idle", seek: null, missing: false };

/** Where the next page starts: the last message a page returned, or the start. */
export const cursorOf = (state: EarlierState) => state.pages.at(-1)?.id ?? "";

/** Only a full latest 20 can have messages before it. */
export const hasEarlier = (latest: readonly Message[]) => latest.length >= LATEST_MESSAGES;

/**
 * Whether the pages have met the latest 20: a page held one of them. A page that comes back short ended the thread when it was
 * read, and the task read came before it, so it holds the latest 20 too. If the task is read again after more messages, the
 * latest 20 can move past what the pages hold, and then there's a gap again and the control comes back.
 */
export function metLatest(state: EarlierState, latest: readonly Message[]) {
  if (state.count === 0) return false;
  const ids = new Set(latest.map((message) => message.id));
  return state.pages.some((message) => ids.has(message.id));
}

/** Whether a message is on screen now: on a loaded page, or among the latest 20. */
export const isShown = (state: EarlierState, latest: readonly Message[], id: string) => state.pages.some((message) => message.id === id) || latest.some((message) => message.id === id);

/** What the Discussion shows: the loaded pages without any of the latest 20, then the latest 20. Each message once. */
export function shownMessages(state: EarlierState, latest: readonly Message[]) {
  if (state.status === "lost") return { head: [] as Message[], latest: [] as Message[] };
  const ids = new Set(latest.map((message) => message.id));
  return { head: state.pages.filter((message) => !ids.has(message.id)), latest: [...latest] };
}

/** A read is on its way. A link's seek is kept, and a stale "isn't in this discussion" goes. */
export const startLoad = (state: EarlierState): EarlierState => ({ ...state, status: "loading", missing: false });

/** What to do once a page has landed. */
export type Next = "found" | "missing" | "more" | null;

/**
 * A page arrived. Messages already held aren't added twice. If a link is being followed, says whether it was found, whether
 * the pages met the latest 20 without it, or whether to read on.
 */
export function landPage(state: EarlierState, page: readonly Message[], latest: readonly Message[]): { state: EarlierState; next: Next } {
  const held = new Set(state.pages.map((message) => message.id));
  const added = page.filter((message) => !held.has(message.id) && (held.add(message.id), true));
  const now: EarlierState = { ...state, pages: [...state.pages, ...added], count: state.count + 1, status: "idle" };
  if (now.seek === null) return { state: now, next: null };
  if (isShown(now, latest, now.seek)) return { state: { ...now, seek: null, missing: false }, next: "found" };
  // A short page ended the thread when it was read, so reading on can't find the message either.
  if (metLatest(now, latest) || page.length < MESSAGE_PAGE) return { state: { ...now, seek: null, missing: true }, next: "missing" };
  return { state: now, next: "more" };
}

/** A temporary failure: what's shown stays, and a press tries again. */
export const failPage = (state: EarlierState): EarlierState => ({ ...state, status: "failed" });

/** A refusal (403, or 404 for the task): access may be gone, so nothing loaded stays, the latest 20 included. */
export const losePages = (): EarlierState => ({ ...NOTHING_EARLIER, status: "lost" });

/**
 * A link opened to a message. One already shown, or a thread that's all shown, needs nothing. Once the pages have met the
 * latest 20, a message not among them isn't in this discussion. Otherwise pages are read until it arrives. Answers whether to
 * read now.
 */
export function seekMessage(state: EarlierState, latest: readonly Message[], id: string): { state: EarlierState; read: boolean } {
  if (state.status === "lost" || !hasEarlier(latest)) return { state, read: false };
  if (isShown(state, latest, id)) return { state: { ...state, seek: null, missing: false }, read: false };
  if (metLatest(state, latest)) return { state: { ...state, seek: null, missing: true }, read: false };
  return { state: { ...state, seek: id, missing: false }, read: state.status !== "loading" };
}
