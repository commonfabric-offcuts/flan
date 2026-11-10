/**
 * Benchmark cases for `AnsiRenderer`: rendering one line far longer than the
 * width, which the renderer wraps into many pieces, at several lengths, so
 * that how the time scales with the length shows. One case is a single long
 * string span, of ASCII text and of mixed text (combining marks, wide
 * characters, emoji sequences, and escapes as a stringifier writes them);
 * the other is a long line of many short spans, as a compact array writes
 * it. `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import {
  AnsiRenderer, Color, Palette, Span, SpanKind, Style
} from '@this/output';

/** @type {AnsiRenderer} The renderer: the default width, a few styles. */
const RENDERER = new AnsiRenderer(AnsiRenderer.DEPTH_ANSI16, new Palette([
  ['continuation', new Style({ dim: true, color: Color.YELLOW })],
  ['integer',      new Style({ color: Color.BLUE })],
  ['string',       new Style({ color: Color.GREEN })]
]));

/** @type {ReadonlyArray<number>} The lengths each case is timed at. */
const LENGTHS = Object.freeze([25_000, 50_000, 100_000, 200_000]);

/**
 * @type {string} The repeated unit of the mixed text: a combining mark, wide
 *   characters, an emoji ZWJ sequence, a flag, escapes, and an astral
 *   character.
 */
const MIXED_UNIT = 'éx字漢\u{1F468}‍\u{1F469}‍\u{1F467}'
  + '\u{1F1EF}\u{1F1F5}\\u{1}\\e\\"\u{10400}é ';

/**
 * Makes a quoted string span of text repeating a unit, about a length.
 *
 * @param {string} unit The unit.
 * @param {number} length The length, in code units.
 * @returns {ReadonlyArray<Span>} The spans: the one string span.
 */
function stringSpans(unit, length) {
  const text = unit.repeat(Math.ceil(length / unit.length));

  return Object.freeze([new Span(SpanKind.STRING, `"${text}"`)]);
}

/**
 * Makes the spans of a compact array of one-digit integers, on one line of
 * about a length: three columns and three spans per element.
 *
 * @param {number} length The length, in columns.
 * @returns {ReadonlyArray<Span>} The spans.
 */
function arraySpans(length) {
  const count = Math.round(length / 3);
  const spans = [new Span(SpanKind.PUNCTUATION, '[')];

  for (let i = 0; i < count; i++) {
    if (i !== 0) {
      spans.push(new Span(SpanKind.PUNCTUATION, ','),
        new Span(SpanKind.WHITESPACE, ' '));
    }

    spans.push(new Span(SpanKind.INTEGER, `${i % 10}`));
  }

  spans.push(new Span(SpanKind.PUNCTUATION, ']'));
  return Object.freeze(spans);
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun: number,
 *   inputs: ReadonlyArray<{ name: string, input: ReadonlyArray<Span> }>,
 *   run: (spans: ReadonlyArray<Span>, count: number) => number }>} The
 *   cases: each a name, the spans it renders, and the function that renders
 *   them the given number of times and sums the lengths of the results. Each
 *   call takes milliseconds, so each timed run makes one.
 */
export const CASES = Object.freeze([
  {
    name:        'ansi-render-long-string',
    kind:        'call',
    callsPerRun: 1,
    inputs:      Object.freeze([
      ...LENGTHS.map((n) => ({
        name: `ascii-${n / 1000}k`, input: stringSpans('abcdefghij', n)
      })),
      ...LENGTHS.map((n) => ({
        name: `mixed-${n / 1000}k`, input: stringSpans(MIXED_UNIT, n)
      }))
    ].map((i) => Object.freeze(i))),
    run: (spans, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += RENDERER.render(spans).length;
      }
      return result;
    }
  },
  {
    name:        'ansi-render-long-line',
    kind:        'call',
    callsPerRun: 1,
    inputs:      Object.freeze(LENGTHS.map((n) => Object.freeze({
      name: `${n / 1000}k`, input: arraySpans(n)
    }))),
    run: (spans, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += RENDERER.render(spans).length;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
