/**
 * When text may open in the formatting editor. Lexical's Markdown import slows down sharply on runs of marks (16 KB of `*_`
 * took about 4 s), and a tab that freezes on open is worse than a plain box, so larger or mark-heavy text stays plain
 * Markdown. Within these, the slowest shapes measured took about 35 ms. No Lexical here: this decides before the editor's
 * chunk is loaded.
 */
export const RICH_MAX_CHARS = 16 * 1024;
export const RICH_MAX_MARKS = 400;
/** A paste larger than this goes to the plain Markdown box rather than into the editor. */
export const RICH_MAX_PASTE_CHARS = 4 * 1024;

const MARKS = /[*_`~[\]\\<&>#|!]/g;
const marksIn = (text: string) => text.match(MARKS)?.length ?? 0;

/** Whether text is small and plain enough to open in the editor at all. The round trip still decides after that. */
export const fitsRich = (text: string) => text.length <= RICH_MAX_CHARS && marksIn(text) <= RICH_MAX_MARKS;

/** Whether pasted text can go into the editor, given what's there already. */
export const pasteFitsRich = (pasted: string, current: string) => pasted.length <= RICH_MAX_PASTE_CHARS && fitsRich(current + pasted);
