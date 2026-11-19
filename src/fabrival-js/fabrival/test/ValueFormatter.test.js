import {
  AnsiRenderer, Expression, FabrivalRuntimeError, Fval1Parser, PrintFormat,
  PrintStyle, SpanKind, TextStreamPort, ValueFormatter, Vat
} from '@this/fabrival';

const parse = (text) => Fval1Parser.parseOne(text);

/** A small whole palette, as the text of its record. */
const PALETTE =
  '{ key: { bold: true, color: "red" }, int: { color: "blue" }, string: { color: "green" } }';

/**
 * Makes a format with a style from the text of a palette record: compact
 * FVAL1.
 *
 * @param {string} depth The depth.
 * @param {string} [palette] The palette record, as FVAL1.
 * @param {number} [width] The width.
 * @returns {PrintFormat} The format.
 */
const styleOf = (depth, palette = PALETTE, width = Infinity) => {
  return new PrintFormat('fval1', false, false,
    new PrintStyle(depth, parse(palette)), width);
};

/**
 * Makes a format with no style, at a width: compact FVAL1.
 *
 * @param {number} width The width.
 * @returns {PrintFormat} The format.
 */
const plainAt = (width) => new PrintFormat('fval1', false, false, null, width);

/**
 * Makes the renderer for a format which has one.
 *
 * @param {PrintFormat} format The format.
 * @returns {AnsiRenderer} The renderer.
 */
const rendererFor = (format) => {
  const renderer = ValueFormatter.rendererFor(format);

  if (renderer === null) {
    throw new Error('No renderer.');
  }

  return renderer;
};

/**
 * Runs a program in a vat whose `stdout` collects text.
 *
 * @param {string} text The program.
 * @returns {string} What it printed.
 */
const printed = (text) => {
  const out = [];
  const vat = new Vat({ stdout: new TextStreamPort((t) => out.push(t)) });

  Expression.parse(text).evaluateElseNull(vat.globalEnvironment);

  return out.join('');
};

describe('rendererFor()', () => {
  test.each(AnsiRenderer.DEPTHS)('makes a renderer at depth %s', (depth) => {
    const renderer = rendererFor(styleOf(depth));

    expect(renderer).toBeInstanceOf(AnsiRenderer);
    expect(renderer.depth).toBe(depth);
    expect(renderer.width).toBe(AnsiRenderer.UNLIMITED_WIDTH);
  });

  test('takes the palette as given, and nothing else', () => {
    const { palette } = rendererFor(styleOf('ansi16'));

    expect(palette.entries.map(([name]) => name))
      .toStrictEqual(['int', 'key', 'string']);
    expect(palette.styleFor(SpanKind.STRING).color?.name).toBe('green');
    expect(palette.styleFor(SpanKind.KEY).bold).toBe(true);
    expect(palette.styleFor(SpanKind.FLOAT).isEmpty).toBe(true);
    expect(palette.styleFor(SpanKind.TYPE).isEmpty).toBe(true);
  });

  test('takes an empty palette, which styles nothing', () => {
    const { palette } = rendererFor(styleOf('ansi16', '{}'));

    expect(palette.entries).toStrictEqual([]);
    expect(palette.styleFor(SpanKind.STRING).isEmpty).toBe(true);
  });

  test('resolves a kind the palette does not name through `default`', () => {
    const { palette } = rendererFor(styleOf('ansi16',
      '{ default: { color: "red" }, int: { bold: true }, string: null }'));

    expect(palette.styleFor(SpanKind.FLOAT).color?.name).toBe('red');
    expect(palette.styleFor(SpanKind.INT).color?.name).toBe('red');
    expect(palette.styleFor(SpanKind.INT).bold).toBe(true);
    expect(palette.has('string')).toBe(false);
    expect(palette.styleFor(SpanKind.STRING).color?.name).toBe('red');
  });

  test.each([
    AnsiRenderer.MIN_WIDTH, 80, AnsiRenderer.MAX_WIDTH,
    AnsiRenderer.UNLIMITED_WIDTH
  ])('takes the width %d', (width) => {
    expect(rendererFor(styleOf('rgb', PALETTE, width)).width)
      .toBe(width);
  });

  test('makes none for a format with no style and no width', () => {
    expect(ValueFormatter.rendererFor(PrintFormat.DEFAULT)).toBeNull();
    expect(ValueFormatter.rendererFor(plainAt(Infinity))).toBeNull();
  });

  test('makes one with an empty palette for a width and no style', () => {
    const renderer = rendererFor(plainAt(72));

    expect(renderer.width).toBe(72);
    expect(renderer.palette.entries).toStrictEqual([]);
  });

  test('takes a border with a width of a number of columns', () => {
    const renderer = rendererFor(
      styleOf('rgb', '{ border: { background: "white" } }', 60));

    expect(renderer.palette.has('border')).toBe(true);
    expect(renderer.width).toBe(60);
  });

  test.each`
    style                                              | message
    ${styleOf('florp')}                                | ${'Unknown print color: `florp`.'}
    ${styleOf('on')}                                   | ${'Unknown print color: `on`.'}
    ${styleOf('auto')}                                 | ${'Unknown print color: `auto`.'}
    ${styleOf('RGB')}                                  | ${'Unknown print color: `RGB`.'}
    ${styleOf('rgb', PALETTE, 49)}                     | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.'}
    ${styleOf('rgb', PALETTE, 10001)}                  | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 10001.'}
    ${styleOf('rgb', PALETTE, 0)}                      | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 0.'}
    ${styleOf('rgb', PALETTE, -80)}                    | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got -80.'}
    ${styleOf('rgb', '{ florp: {} }')}                 | ${'Print option `palette` must be a palette record: Unknown span kind: `florp`.'}
    ${styleOf('rgb', '{ string: 1 }')}                 | ${'Print option `palette` must be a palette record: `style` must be of type `record` or `null`.'}
    ${styleOf('rgb', '{ light: { string: {} } }')}     | ${'Print option `palette` must be a palette record: `style` has unrecognized option `string`.'}
    ${styleOf('rgb', '{ dark: {} }')}                  | ${'Print option `palette` must be a palette record: Unknown span kind: `dark`.'}
    ${styleOf('rgb', '{ border: {} }')}                | ${'Cannot use a `border` palette entry without a print option `width` of a number of columns.'}
  `('refuses a style: $message', ({ style, message }) => {
    expect(() => ValueFormatter.rendererFor(style))
      .toThrow(FabrivalRuntimeError);
    expect(() => ValueFormatter.rendererFor(style)).toThrow(message);
  });
});

describe('ValueFormatter.printedTextOf()', () => {
  const value = parse('{ a: [1, "x"] }');

  test('is the plain text of a format with no style', () => {
    const format = new PrintFormat('fval1', false, true);

    expect(ValueFormatter.printedTextOf(value, format))
      .toBe(ValueFormatter.textOf(value, format));
    expect(ValueFormatter.printedTextOf(value, PrintFormat.DEFAULT))
      .toBe('{\n  a: [\n    1,\n    "x"\n  ]\n}');
  });

  test('is the rendering of a format with a style', () => {
    const format = styleOf('ansi16');

    expect(ValueFormatter.printedTextOf(value, format)).toBe(
      '{\x1b[1;31ma\x1b[0m:[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]}');
  });

  test('is plain text by an empty palette', () => {
    const format = styleOf('ansi16', '{}');

    expect(ValueFormatter.printedTextOf(value, format)).toBe('{a:[1,"x"]}');
  });

  test.each(PrintFormat.FORMATS)('styles the format %s', (name) => {
    const data   = parse('{ a: [1.5, "x"] }');
    const plain  = new PrintFormat(name, false, false);
    const styled =
      new PrintFormat(name, false, false, styleOf('rgb').style);
    const text   = ValueFormatter.printedTextOf(data, styled);

    expect(text).toContain('\x1b[');
    // eslint-disable-next-line no-control-regex
    expect(text.replaceAll(/\x1b\[[0-9;]*m/g, ''))
      .toBe(ValueFormatter.textOf(data, plain));
  });

  test('refuses a style before it renders anything', () => {
    const format = styleOf('florp');

    expect(() => ValueFormatter.printedTextOf(value, format))
      .toThrow('Unknown print color: `florp`.');
  });

  test('lays plain text out at a width, with no escape sequence', () => {
    const long = parse(`"${'x'.repeat(100)}"`);
    const text = ValueFormatter.printedTextOf(long, plainAt(50));

    expect(text).toBe(
      `"${'x'.repeat(48)}\\\n${'x'.repeat(49)}\\\n${'x'.repeat(3)}"`);
    expect(text).not.toContain('\x1b');
    expect(ValueFormatter.printedTextOf(long, plainAt(Infinity)))
      .toBe(`"${'x'.repeat(100)}"`);
    expect(ValueFormatter.printedTextOf(value, plainAt(50)))
      .toBe('{a:[1,"x"]}');
  });

  test('lays plain text out as a styled rendering is, less its styles', () => {
    const data = parse(
      `{ a: [1, "${'y'.repeat(70)}"], wide: "${'\u{3042}'.repeat(40)}" }`);

    for (const indented of [false, true]) {
      const plain  = new PrintFormat('fval1', indented, false, null, 60);
      const styled = new PrintFormat(
        'fval1', indented, false, styleOf('rgb').style, 60);
      const text   = ValueFormatter.printedTextOf(data, plain);

      expect(text).not.toContain('\x1b');
      expect(text.split('\n').length).toBeGreaterThan(indented ? 6 : 2);
      const colored = ValueFormatter.printedTextOf(data, styled);

      // eslint-disable-next-line no-control-regex
      expect(colored.replaceAll(/\x1b\[[0-9;]*m/g, '')).toBe(text);
    }
  });

  test('refuses a width out of range, with or without a style', () => {
    expect(() => ValueFormatter.printedTextOf(value, plainAt(49))).toThrow(
      'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.');
    expect(() => ValueFormatter.printedTextOf(value, plainAt(10001)))
      .toThrow(FabrivalRuntimeError);
    expect(() => ValueFormatter.printedTextOf(value, plainAt(-80)))
      .toThrow(FabrivalRuntimeError);
  });
});

describe('a stream printing by a style', () => {
  const STYLE = `color: @ansi16, palette: ${PALETTE}`;

  test('prints plain text with no style options, and with `color: @none`', () => {
    expect(printed('stdout.printValue([1], { layout: @compact })'))
      .toBe('[1]\n');
    expect(printed(
      `stdout.printValue([1], { layout: @compact, color: @none, palette: ${PALETTE}, width: 80 })`))
      .toBe('[1]\n');
  });

  test('prints a styled value, each span reset, and then a newline', () => {
    expect(printed(
      `stdout.printValue([1, "x"], { layout: @compact, ${STYLE} })`))
      .toBe('[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]\n');
  });

  test('prints at each depth', () => {
    const at = (depth) => {
      return printed(
        `stdout.printValue("x", { layout: @compact, color: @${depth}, palette: ${PALETTE} })`);
    };

    expect(at('ansi16')).toBe('\x1b[32m"x"\x1b[0m\n');
    expect(at('xterm256')).toBe('\x1b[38;5;2m"x"\x1b[0m\n');
    expect(at('rgb')).toBe('\x1b[38;2;0;205;0m"x"\x1b[0m\n');
  });

  test('styles only what the palette names', () => {
    const at = (palette) => {
      return printed(
        `stdout.printValue([1, "x"], { layout: @compact, color: @ansi16, palette: ${palette} })`);
    };

    expect(at('{ int: { color: "red" } }')).toBe('[\x1b[31m1\x1b[0m,"x"]\n');
    expect(at('{}')).toBe('[1,"x"]\n');
    expect(at('{ default: { dim: true }, int: null }'))
      .toBe('\x1b[2m[\x1b[0m\x1b[2m1\x1b[0m\x1b[2m,\x1b[0m\x1b[2m"x"\x1b[0m\x1b[2m]\x1b[0m\n');
  });

  test('wraps plain text at a width, with no escape sequence', () => {
    const long = `"${'x'.repeat(100)}"`;
    const text =
      printed(`stdout.printValue(${long}, { layout: @compact, width: 50 })`);

    expect(text.split('\n')).toHaveLength(4);
    expect(text).not.toContain('\x1b');
    expect(text.endsWith('"\n')).toBe(true);
    expect(printed(
      `stdout.printValue(${long}, { layout: @compact, width: @none })`))
      .toBe(`${long}\n`);
    expect(printed(
      `stdout.printValue(${long}, { layout: @compact, color: @none, width: 50 })`))
      .toBe(text);
  });

  test('wraps at a width, and not without one', () => {
    const long    = `"${'x'.repeat(100)}"`;
    const options = `{ layout: @compact, ${STYLE}`;
    const narrow  = printed(`stdout.printValue(${long}, ${options}, width: 50 })`);
    const wide    = printed(`stdout.printValue(${long}, ${options} })`);
    const none    =
      printed(`stdout.printValue(${long}, ${options}, width: @none })`);

    expect(narrow.split('\n')).toHaveLength(4);
    expect(wide).toBe(`\x1b[32m${long}\x1b[0m\n`);
    expect(none).toBe(wide);
  });

  test('prints nothing for a style it refuses', () => {
    const out = [];
    const vat = new Vat({ stdout: new TextStreamPort((t) => out.push(t)) });
    const run = (text) =>
      Expression.parse(text).evaluateElseNull(vat.globalEnvironment);

    expect(() => run('stdout.printValue(1, { color: @florp, palette: {} })'))
      .toThrow('Unknown print color: `florp`.');
    expect(() => run('stdout.printValue(1, { color: @rgb })'))
      .toThrow('Cannot use the print option `color` without `palette`.');
    expect(() => run(
      'stdout.printValue(1, { color: @rgb, palette: {}, width: 12 })'))
      .toThrow(FabrivalRuntimeError);
    expect(() => run('stdout.printValue(1, { width: 12 })'))
      .toThrow(FabrivalRuntimeError);
    expect(out).toStrictEqual([]);
  });
});
