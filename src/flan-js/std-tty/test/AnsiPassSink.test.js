import { FlanArgError } from '@this/error';
import { SpanKind, SpanSink } from '@this/output';
import {
  AnsiPassSink, AnsiRenderer, Color, Palette, Style
} from '@this/std-tty';
import { Utf8 } from '@this/util';

/** @type {Palette} A palette with a few styles, and no border or margin. */
const PLAIN = new Palette([
  ['key',          new Style({ bold: true, color: Color.RED })],
  ['string',       new Style({ color: Color.GREEN })],
  ['int',          new Style({ color: Color.BLUE })],
  ['blob',         new Style({ color: Color.MAGENTA })],
  ['continuation', new Style({ dim: true, color: Color.YELLOW })]
]);

/** @type {Palette} The same, with a right margin and a border. */
const FRAMED = PLAIN.withOverrides(new Palette([
  ['rightMargin', new Style({ background: Color.WHITE })],
  ['border',      new Style({ background: Color.CYAN })]
]));

/**
 * Makes the same calls on a sink: a value with line ends, an indentation, a
 * long line that wraps, and laid-out lines.
 *
 * @param {object} out The sink.
 */
function writeSample(out) {
  out.emit(SpanKind.DELIMITER, '{');
  out.newline('  ');
  out.emit(SpanKind.KEY, 'abc');
  out.emit(SpanKind.PUNCTUATION, ':');
  out.emit(SpanKind.WHITESPACE, ' ');
  out.emit(SpanKind.STRING, `"${'some text, '.repeat(12)}字"`);
  out.emit(SpanKind.PUNCTUATION, ',');
  out.newline('  ');
  out.emit(SpanKind.KEY, 'b');
  out.emit(SpanKind.PUNCTUATION, ':');
  out.emit(SpanKind.KEYWORD, '#0x[');
  out.emitLines(SpanKind.BLOB, '0123456789abcdef'.repeat(9), 64, 8, '    ');
  out.newline('  ');
  out.emit(SpanKind.DELIMITER, ']');
  out.newline('');
  out.emit(SpanKind.DELIMITER, '}');
}

/**
 * Renders the sample through a pass-through sink, logging what it passes on.
 *
 * @param {AnsiRenderer} renderer The renderer.
 * @param {object} [options] The sink's options.
 * @returns {Array<string>} What it passed on.
 */
function passedSample(renderer, options = {}) {
  const writes = [];
  const out    =
    new AnsiPassSink(renderer, (text) => writes.push(text), options);

  writeSample(out);
  out.end();

  return writes;
}

/**
 * Renders the sample whole, from its spans.
 *
 * @param {AnsiRenderer} renderer The renderer.
 * @returns {string} The rendering.
 */
function renderedSample(renderer) {
  const spans = new SpanSink();

  writeSample(spans);

  return renderer.render(spans.spans);
}

/** @type {Palette} One with a color of each form. */
const MIXED = FRAMED.withOverrides(new Palette([
  ['string', new Style({ color: new Color({ index: 28 }) })],
  ['int',    new Style({ color: new Color({ rgb: '5454b4' }) })]
]));

describe('AnsiPassSink', () => {
  test('checks its arguments', () => {
    const renderer = new AnsiRenderer(PLAIN);

    expect(() => new AnsiPassSink(renderer, () => null, { batchLength: -1 }))
      .toThrow(FlanArgError);
  });

  test.each`
    name        | palette   | width
    ${'plain'}  | ${PLAIN}  | ${80}
    ${'plain'}  | ${PLAIN}  | ${50}
    ${'framed'} | ${FRAMED} | ${80}
    ${'framed'} | ${FRAMED} | ${50}
    ${'mixed'}  | ${MIXED}  | ${60}
    ${'plain'}  | ${PLAIN}  | ${Infinity}
  `('passes on what `AnsiRenderer.render()` makes of the same spans, in the $name palette at width $width', ({ palette, width }) => {
    const renderer = new AnsiRenderer(palette, { width });

    expect(passedSample(renderer).join('')).toBe(renderedSample(renderer));
    expect(passedSample(renderer, { batchLength: 4 }).join(''))
      .toBe(renderedSample(renderer));
  });

  test('passes on each finished line by a flush, and the last when the rendering ends', () => {
    const writes = [];
    const out    = new AnsiPassSink(new AnsiRenderer(PLAIN),
      (text) => writes.push(text), { batchLength: 4 });

    out.emit(SpanKind.DELIMITER, '[');
    out.flush();
    expect(writes).toStrictEqual([]);

    out.newline('  ');
    out.flush();
    expect(writes.join('')).toBe('[\n');

    out.emit(SpanKind.INT, '1');
    out.newline('');
    out.flush();
    expect(writes.join('')).toBe('[\n  \x1b[34m1\x1b[0m\n');

    const before = writes.length;

    out.emit(SpanKind.DELIMITER, ']');
    out.flush();
    expect(writes.length).toBe(before);

    out.end();
    expect(writes.join('')).toBe('[\n  \x1b[34m1\x1b[0m\n]');
  });

  test('passes on the top border with the first piece, and the bottom one at the end', () => {
    const writes = [];
    const border = new Palette([['border', new Style({})]]);
    const out    = new AnsiPassSink(new AnsiRenderer(border, { width: 50 }),
      (text) => writes.push(text), { batchLength: 4 });
    const across = ' '.repeat(50);

    out.emit(SpanKind.INT, '1');
    out.flush();
    expect(writes.join('')).toBe(`${across}\n`);

    out.end();
    expect(writes.join(''))
      .toBe(`${across}\n 1${' '.repeat(48)}\n${across}`);
  });

  test('passes on nothing if nothing is written', () => {
    const writes = [];
    const out    = new AnsiPassSink(new AnsiRenderer(FRAMED),
      (text) => writes.push(text));

    out.end();
    expect(writes).toStrictEqual([]);
  });

  test('passes on batches of the rendered text, of the batch length', () => {
    const renderer = new AnsiRenderer(MIXED, { width: 50 });
    const batched  = passedSample(renderer);
    const short    = passedSample(renderer, { batchLength: 16 });

    expect(batched.length).toBe(1);
    expect(short.length).toBeGreaterThan(5);
    expect(short.join('')).toBe(batched[0]);

    for (const batch of short.slice(0, -1)) {
      const { length } = Utf8.encode(batch);

      // A character of up to four bytes may not have fitted.
      expect(length).toBeLessThanOrEqual(16);
      expect(length).toBeGreaterThan(12);
    }
  });

  test('passes on what is to come after the rendering with the end of it', () => {
    const writes = [];
    const out    = new AnsiPassSink(new AnsiRenderer(PLAIN),
      (text) => writes.push(text));

    out.emit(SpanKind.INT, '1');
    out.end('\n');
    expect(writes).toStrictEqual(['\x1b[34m1\x1b[0m\n']);
  });
});
