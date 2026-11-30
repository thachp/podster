/**
 * Text with no break opportunity in it, such as 16 KB of unbroken Arabic or of `**`, is wrapped by `overflow-wrap: break-word`,
 * which finds each line's end by measuring again from where the last line ended. That cost grows faster than the run's length:
 * one such body took 70 ms to lay out on CI and 230 ms on a Mac throttled fourfold, every time it was laid out, and 50 of them
 * are a thread. A break opportunity every few characters (`<wbr>`, which adds no text, so copying, find and screen readers get
 * the same words) lets lines end at those, and the same body takes 10 ms.
 *
 * No ordinary word is long enough to be touched: a run gets its first break after LONG_RUN_CHARS characters, then one every
 * RUN_BREAK_EVERY. A run is counted across the inline elements Markdown makes of it, since `**` and `]` come out of the parser
 * in pieces. A break never goes before a mark, a joiner or a variation selector, nor after a joiner, so a mark never leaves its
 * letter. That rule, not Intl.Segmenter, decides, so the server and the browser cut the same text the same way.
 */
export const LONG_RUN_CHARS = 64;
/** Wider apart wastes more of a line where a run wraps, and closer adds more elements. */
export const RUN_BREAK_EVERY = 32;

const WORD = /\S+/gu;
const JOINS_BACK = /^[\p{M}‍︀-️]$/u;

/**
 * Counts one run of text across the pieces it comes in, in reading order. `end` starts a new run, such as at a block's edge. A word
 * that can't reach the limit is counted by its length in one step, so ordinary text costs a native search and nothing per character.
 */
export class RunBreaker {
  private run = 0;
  private previous = "";

  end() {
    this.run = 0;
    this.previous = "";
  }

  /** The text cut where a break opportunity belongs: one piece when there's none, and a `<wbr>` goes before every later piece. */
  cut(text: string): string[] {
    const pieces: string[] = [];
    let [taken, last] = [0, 0];
    for (const match of text.matchAll(WORD)) {
      const word = match[0];
      if (match.index > last) this.end();
      last = match.index + word.length;
      if (this.run + word.length <= LONG_RUN_CHARS) {
        this.run += word.length;
        this.previous = word[word.length - 1];
        continue;
      }
      let at = match.index;
      for (const char of word) {
        if (!JOINS_BACK.test(char) && this.previous !== "‍") {
          this.run += 1;
          if (this.run > LONG_RUN_CHARS && (this.run - LONG_RUN_CHARS - 1) % RUN_BREAK_EVERY === 0) {
            pieces.push(text.slice(taken, at));
            taken = at;
          }
        }
        at += char.length;
        this.previous = char;
      }
    }
    if (text.length > last) this.end();
    pieces.push(text.slice(taken));
    return pieces;
  }
}

/** One string on its own, such as a body shown as plain text. */
export const longRunPieces = (text: string) => new RunBreaker().cut(text);
