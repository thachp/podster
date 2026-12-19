/**
 * Text with no break opportunity in it, such as 16 KB of unbroken Arabic, is wrapped by `overflow-wrap: break-word`,
 * which finds each line's end by measuring again from where the last line ended. That cost grows faster than the run's length:
 * one such body took 70 ms to lay out on CI and 230 ms on a Mac throttled fourfold, every time it was laid out, and 50 of them
 * are a thread. A break opportunity every few characters (`<wbr>`, which adds no text, so copying, find and screen readers get
 * the same words) lets lines end at those, and the same body takes 10 ms.
 *
 * No ordinary word is long enough to be touched: a run gets its first break after LONG_RUN_CHARS characters, then one every
 * RUN_BREAK_EVERY. Only characters outside ASCII count for that, since those are what cost (see ASCII). ASCII gets a break of its own,
 * much further apart, every ASCII_BREAK_EVERY characters of unbroken run (see there). A run is counted across the inline elements
 * Markdown makes of it, since brackets and emphasis marks split it into pieces.
 *
 * A break never goes inside an extended grapheme cluster, nor between two letters that join (see CURSIVE). That's decided by the rules in `joinsPrevious`, not by Intl.Segmenter,
 * because a short body is parsed on the server too, and the server's ICU and each browser's can disagree on clusters (Unicode
 * 15.1 changed the rule for Indic conjuncts), which would make the server's tree and the browser's differ when hydrating. The rules
 * are stricter than the standard where that's simpler: they may skip a place the standard allows, never break where it doesn't.
 */
export const LONG_RUN_CHARS = 64;
/** Wider apart wastes more of a line where a run wraps, and closer adds more elements. */
export const RUN_BREAK_EVERY = 32;

const WORD = /\S+/gu;
/**
 * ASCII isn't counted toward RUN_BREAK_EVERY: a run of it is usually cheap to lay out (16 KB of `]` takes 3 ms, of `**` 21 ms, throttled
 * fourfold), and breaks every 32 characters in it only added elements: reopening the Task Sheet's heavy thread blocked for about 210 ms
 * with them and 80 ms without.
 */
const ASCII = /[\x00-\x7f]/g;
const ASCII_END = /[\x00-\x7f]$/;
const UNCOUNTED = /[\x00-\x7f]+/g;
/**
 * But an unbroken ASCII run is only cheap while the shaper can lay it out once and cut lines from that. When it can't, as with a font
 * that kerns the run (`font-kerning: none` is the only thing keeping that off, and it depends on the font), each line is shaped again
 * from where the last ended, so the cost grows with the run's length times its lines. Measured in Chromium with a kerning system font:
 * 16 KB of `*` at 600 px took 303 ms, and at a width of one character per line it grew with the square of the length, 6.9 s for 8 KB,
 * about 28 s for 16 KB on a fast Mac (a CI runner is slower). A `<wbr>` ends the shaping run, so a break every ASCII_BREAK_EVERY
 * characters bounds that at the length times this: the same 16 KB took 477 ms at one character per line, and 8 ms at 600 px. It's
 * eight times further apart than RUN_BREAK_EVERY, so a 16 KB body gets 64 elements, not the 512 that cost the Task Sheet above, and
 * no ordinary word or address is touched. A CI stall on a 16 KB run of `**` (run 47598726118) prompted it; that its trigger was this
 * path isn't proven, but agent text mustn't be able to reach it.
 */
export const ASCII_BREAK_EVERY = 256;
/** Anything that could hold an ASCII run past the limit. Anchored to a run's start, so a body of words just under it isn't rescanned from every position. */
const LONG_WORD = new RegExp(`(?<!\\S)\\S{${ASCII_BREAK_EVERY + 1}}`, "u");
/**
 * What joins the character before it: marks and other extenders (including ZWNJ and the halfwidth sound marks), ZWJ, variation
 * selectors, emoji modifiers, tag characters, and Hangul vowel and final jamo.
 */
const JOINS_BACK = /^[\p{M}\p{Emoji_Modifier}\u200c\u200d\ufe00-\ufe0f\uff9e\uff9f\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}\u1160-\u11ff\ud7b0-\ud7ff]$/u;
/** What joins the character after it: ZWJ, viramas (canonical combining class 9), prepended concatenation marks, and Hangul initial jamo. */
const JOINS_NEXT =
  /^[\u200d\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d3b\u0d3c\u0d4d\u0dca\u0e3a\u0eba\u0f84\u1039\u103a\u1714\u1715\u1734\u17d2\u1a60\u1b44\u1baa\u1bab\u1bf2\u1bf3\u2d7f\ua806\ua82c\ua8c4\ua953\ua9c0\uaaf6\uabed\u{10a3f}\u{11046}\u{11070}\u{1107f}\u{110b9}\u{11133}\u{11134}\u{111c0}\u{11235}\u{112ea}\u{1134d}\u{11442}\u{114c2}\u{115bf}\u{1163f}\u{116b6}\u{1172b}\u{11839}\u{1193d}\u{1193e}\u{119e0}\u{11a34}\u{11a47}\u{11a99}\u{11c3f}\u{11d44}\u{11d45}\u{11d97}\u{11f41}\u{11f42}\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u0d4e\u{110bd}\u{110cd}\u{111c2}\u{111c3}\u{1193f}\u{11941}\u{11a3a}\u{11a84}-\u{11a89}\u{11d46}\u{11f02}\u1100-\u115f\ua960-\ua97f]$/u;
const REGIONAL_INDICATOR = /^[\u{1f1e6}-\u{1f1ff}]$/u;
/**
 * Scripts whose letters join, where a break between two joined letters would change their shapes even where no line ends there:
 * Chromium shapes each side of a `<wbr>` apart. The tatweel and ZWJ join too.
 */
const CURSIVE = /^[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Sogdian}\p{Script=Old_Sogdian}\p{Script=Manichaean}\p{Script=Psalter_Pahlavi}\p{Script=Phags_Pa}\p{Script=Old_Uyghur}\p{Script=Chorasmian}\u0640\u200d]$/u;
/** Arabic letters that join only the letter before them, and the hamza, which joins neither, so the next letter starts a new shape. */
const ENDS_JOINING = /^[\u0621-\u0625\u0627\u0629\u062f-\u0632\u0648\u0671-\u0673\u0675-\u0677\u0688-\u0699\u06c0\u06c3-\u06cb\u06cd\u06cf\u06d2\u06d3\u06d5\u06ee\u06ef\u0759-\u075b\u076b\u076c\u0771\u0773\u0774\u0778\u0779]$/u;
/**
 * A due break waits for a place that changes no shapes, and is made anyway once this many letters have joined without one. No
 * script writes a joined word anywhere near this long; 16 KB of one letter does, and it's what's slow.
 */
export const JOINED_RUN_MAX = 256;

/** A word with none of these can't hold a cluster the length check below would miscount. */
const SPECIAL = /[\u{1f1e6}-\u{1f1ff}]/u;

/** Counts one run of text across the pieces it comes in, in reading order. `end` starts a new run, such as at a block's edge. */
export class RunBreaker {
  private run = 0;
  private previous = "";
  /** Regional indicators pair up into flags, so one after an odd number of them belongs to the flag before it. */
  private oddIndicators = false;
  /** The last character that started a cluster, which is what a letter after it joins to or not. */
  private base = "";
  /** Clusters since the last place a break wouldn't change shapes. */
  private joined = 0;
  /** A break was due and is waiting for such a place. */
  private due = false;
  /** Characters of any kind since the run started or last had a break, for ASCII_BREAK_EVERY. */
  private sinceBreak = 0;

  end() {
    this.run = 0;
    this.previous = "";
    this.oddIndicators = false;
    this.base = "";
    this.joined = 0;
    this.due = false;
    this.sinceBreak = 0;
  }

  /** Whether a break before `char`, which starts a cluster, leaves every letter's shape as it was. */
  private keepsShapes(char: string) {
    return !(CURSIVE.test(this.base) && CURSIVE.test(char)) || ENDS_JOINING.test(this.base);
  }

  /** Whether `char` belongs to the cluster before it, so no break can go between them. */
  private joinsPrevious(char: string) {
    if (this.previous === "") return false;
    if (JOINS_BACK.test(char) || JOINS_NEXT.test(this.previous)) return true;
    return REGIONAL_INDICATOR.test(char) && this.oddIndicators;
  }

  private step(char: string) {
    this.oddIndicators = REGIONAL_INDICATOR.test(char) ? !this.oddIndicators : false;
    this.previous = char;
  }

  /** The text cut where a break opportunity belongs: one piece when there's none, and a `<wbr>` goes before every later piece. */
  cut(text: string): string[] {
    const pieces: string[] = [];
    let [taken, last] = [0, 0];
    for (const match of text.matchAll(WORD)) {
      const word = match[0];
      if (match.index > last) this.end();
      last = match.index + word.length;
      // A word that can't reach the limit is counted in one step, so ordinary text costs a native search and nothing per character.
      const counted = word.replace(ASCII, "").length;
      if (this.run + counted <= LONG_RUN_CHARS && this.sinceBreak + word.length <= ASCII_BREAK_EVERY && !SPECIAL.test(word)) {
        const chars = [...word];
        this.run += counted;
        this.sinceBreak += chars.length;
        this.joined = ASCII_END.test(word) ? 0 : this.joined + counted;
        this.previous = chars.at(-1) ?? "";
        this.base = chars.findLast((char) => !JOINS_BACK.test(char)) ?? this.base;
        this.oddIndicators = false;
        continue;
      }
      let at = match.index;
      for (const char of word) {
        if (char.charCodeAt(0) < 0x80) {
          // Not counted toward RUN_BREAK_EVERY, and joins nothing, so a break before it changes no shapes.
          if (this.sinceBreak >= ASCII_BREAK_EVERY && !this.joinsPrevious(char)) {
            pieces.push(text.slice(taken, at));
            taken = at;
            this.sinceBreak = 0;
          }
          this.joined = 0;
          this.base = char;
        } else if (!this.joinsPrevious(char)) {
          this.run += 1;
          if (this.run > LONG_RUN_CHARS && (this.run - LONG_RUN_CHARS - 1) % RUN_BREAK_EVERY === 0) this.due = true;
          const keeps = this.keepsShapes(char);
          if (keeps) this.joined = 0;
          if (this.due && (keeps || this.joined >= JOINED_RUN_MAX)) {
            pieces.push(text.slice(taken, at));
            taken = at;
            this.due = false;
            this.joined = 0;
            this.sinceBreak = 0;
          }
          this.joined += 1;
          this.base = char;
        }
        this.sinceBreak += 1;
        this.step(char);
        at += char.length;
      }
    }
    if (text.length > last) this.end();
    pieces.push(text.slice(taken));
    return pieces;
  }
}

/** One string on its own, such as a body shown as plain text. One that can't hold a counted run or a long ASCII run is returned at once, by native searches. */
export const longRunPieces = (text: string) => (text.replace(UNCOUNTED, "").length <= LONG_RUN_CHARS && !LONG_WORD.test(text) ? [text] : new RunBreaker().cut(text));
