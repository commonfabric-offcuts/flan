/**
 * Benchmark cases for `TextWidth`: measuring a line of ordinary text (ASCII,
 * mixed scripts, text bearing color and hyperlink escapes, and text bearing
 * what `tput` emits for `xterm-256color`'s `sgr0`, `smacs` and `rmacs`, and
 * `sc` and `rc`), and measuring texts made of nothing but unterminated
 * control strings (`ESC ]`, and `ESC P` with a `BEL` that does not end it),
 * at several lengths so that how the time scales with the length shows.
 * `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { TextWidth } from '@this/text-width';

/** @type {string} The escape character. */
const ESC = '\x1b';

/**
 * @type {ReadonlyArray<number>} The lengths the unterminated control strings
 *   are timed at, in strings.
 */
const COUNTS = Object.freeze([10_000, 40_000, 160_000]);

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The ordinary lines,
 *   each about 80 columns, each with its name for the report.
 */
const LINES = Object.freeze([
  {
    name:  'ascii',
    input: 'The quick brown fox jumps over the lazy dog, '
      + 'and then it does that again.'
  },
  {
    name:  'mixed',
    input: 'Größe 字漢字 café\u0301 \u{1F468}\u200D\u{1F469}\u200D\u{1F467} '
      + '\u{1F1EF}\u{1F1F5} Ελληνικά русский 한국어 ｶﾞ \u2764\uFE0F 1\uFE0F\u20E3 end'
  },
  {
    name:  'escapes',
    input: `${ESC}[1;32mkey${ESC}[0m: ${ESC}[34m"value"${ESC}[0m, `
      + `${ESC}]8;;https://example.com/${ESC}\\link${ESC}]8;;${ESC}\\ `
      + `${ESC}[2mdim${ESC}[0m ${ESC}]0;title\x07and more text`
  },
  {
    name:  'terminfo',
    input: `${ESC}[1mbold${ESC}(B${ESC}[m and ${ESC}[4munder${ESC}(B${ESC}[m, `
      + `${ESC}7${ESC}[1;70Hstatus${ESC}8 then ${ESC}(0lqqqk${ESC}(B a box, `
      + `${ESC}[7mreverse${ESC}(B${ESC}[m and more text to end`
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: string }>,
 *   run: (text: string, count: number) => number }>} The cases: each a name,
 *   the texts, and the function that measures one of them the given number
 *   of times and sums the widths. A long text takes milliseconds, so each
 *   timed run of those makes one call.
 */
export const CASES = Object.freeze([
  {
    name:   'text-width-line',
    kind:   'call',
    inputs: LINES,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += TextWidth.of(text);
      }
      return result;
    }
  },
  {
    name:        'text-width-unterminated',
    kind:        'call',
    callsPerRun: 1,
    inputs:      Object.freeze([
      ...COUNTS.map((n) => ({
        name: `osc-${n / 1000}k`, input: `${ESC}]`.repeat(n)
      })),
      ...COUNTS.map((n) => ({
        name: `dcs-${n / 1000}k`, input: `${ESC}P\x07`.repeat(n)
      }))
    ].map((i) => Object.freeze(i))),
    run: (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += TextWidth.of(text);
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
