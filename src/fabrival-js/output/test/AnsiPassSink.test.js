import { FabrivalArgumentError } from '@this/error';
import {
  AnsiPassSink, AnsiRenderer, Color, Palette, SpanKind, SpanSink, Style
} from '@this/output';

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

describe('AnsiPassSink', () => {
  test('checks its arguments', () => {
    const renderer = new AnsiRenderer('ansi16', PLAIN);

    expect(() => new AnsiPassSink(renderer, () => null, { batchLength: -1 }))
      .toThrow(FabrivalArgumentError);
  });

  test.each`
    depth         | palette   | width
    ${'ansi16'}   | ${PLAIN}  | ${80}
    ${'xterm256'} | ${PLAIN}  | ${50}
    ${'rgb'}      | ${PLAIN}  | ${60}
    ${'ansi16'}   | ${FRAMED} | ${80}
    ${'xterm256'} | ${FRAMED} | ${50}
    ${'rgb'}      | ${FRAMED} | ${60}
    ${'ansi16'}   | ${PLAIN}  | ${Infinity}
  `('passes on what `AnsiRenderer.render()` makes of the same spans, at $depth and width $width', ({ depth, palette, width }) => {
    const renderer = new AnsiRenderer(depth, palette, { width });

    expect(passedSample(renderer).join('')).toBe(renderedSample(renderer));
    expect(passedSample(renderer, { batchLength: 1 }).join(''))
      .toBe(renderedSample(renderer));
  });

  test('passes on each line when it ends, and the last when the rendering ends', () => {
    const writes = [];
    const out    = new AnsiPassSink(new AnsiRenderer('ansi16', PLAIN),
      (text) => writes.push(text), { batchLength: 1 });

    out.emit(SpanKind.DELIMITER, '[');
    out.flush();
    expect(writes).toStrictEqual([]);

    out.newline('  ');
    expect(writes).toStrictEqual(['[\n']);

    out.emit(SpanKind.INT, '1');
    out.newline('');
    expect(writes).toStrictEqual(['[\n', '  \x1b[34m1\x1b[0m\n']);

    out.emit(SpanKind.DELIMITER, ']');
    out.flush();
    expect(writes.length).toBe(2);

    out.end();
    expect(writes).toStrictEqual(['[\n', '  \x1b[34m1\x1b[0m\n', ']']);
  });

  test('passes on the top border with the first piece, and the bottom one at the end', () => {
    const writes = [];
    const border = new Palette([['border', new Style({})]]);
    const out    = new AnsiPassSink(new AnsiRenderer('ansi16', border, { width: 50 }),
      (text) => writes.push(text), { batchLength: 1 });
    const across = ' '.repeat(50);

    out.emit(SpanKind.INT, '1');
    expect(writes).toStrictEqual([`${across}\n`]);

    out.end();
    expect(writes)
      .toStrictEqual([`${across}\n`, ` 1${' '.repeat(48)}\n${across}`]);
  });

  test('passes on nothing at all for nothing written', () => {
    const writes = [];
    const out    = new AnsiPassSink(new AnsiRenderer('ansi16', FRAMED),
      (text) => writes.push(text));

    out.end();
    expect(writes).toStrictEqual([]);
  });

  test('passes on batches of the rendered text, one per line when the batch length is short', () => {
    const renderer = new AnsiRenderer('rgb', FRAMED, { width: 50 });
    const batched  = passedSample(renderer);
    const short    = passedSample(renderer, { batchLength: 1 });

    expect(batched.length).toBe(1);
    expect(short.length).toBeGreaterThan(5);
    expect(short.slice(0, -1).every((w) => w.endsWith('\n'))).toBe(true);
  });
});
