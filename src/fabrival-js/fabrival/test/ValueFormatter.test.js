import {
  AnsiRenderer, DefaultPalette, Expression, FabrivalRuntimeError, Fval1Parser,
  PrintFormat, PrintStyle, SpanKind, TextStreamPort, ValueFormatter, Vat
} from '@this/fabrival';

const parse = (text) => Fval1Parser.parseOne(text);

/**
 * Makes a style from the text of a palette record, or of none.
 *
 * @param {string} depth The depth.
 * @param {string} mode The mode.
 * @param {?string} palette The palette record, as FVAL1, or `null`.
 * @param {number} width The width.
 * @returns {PrintStyle} The style.
 */
const styleOf = (depth, mode = 'light', palette = null, width = Infinity) => {
  return new PrintStyle(
    depth, mode, (palette === null) ? null : parse(palette), width);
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

describe('ValueFormatter.rendererFor()', () => {
  test.each(AnsiRenderer.DEPTHS)('makes a renderer at depth %s', (depth) => {
    const renderer = ValueFormatter.rendererFor(styleOf(depth));

    expect(renderer).toBeInstanceOf(AnsiRenderer);
    expect(renderer.depth).toBe(depth);
    expect(renderer.width).toBe(AnsiRenderer.UNLIMITED_WIDTH);
    expect(renderer.palette).toBe(DefaultPalette.forMode('light'));
  });

  test('takes the default palette of the mode', () => {
    expect(ValueFormatter.rendererFor(styleOf('rgb', 'dark')).palette)
      .toBe(DefaultPalette.forMode('dark'));
    expect(ValueFormatter.rendererFor(styleOf('rgb', 'light')).palette)
      .toBe(DefaultPalette.forMode('light'));
  });

  test('lays the palette overrides over the default palette', () => {
    const { palette } = ValueFormatter.rendererFor(
      styleOf('ansi16', 'light', '{ string: { color: "red", bold: true } }'));
    const base = DefaultPalette.forMode('light');

    expect(palette.styleFor(SpanKind.STRING).color?.name).toBe('red');
    expect(palette.styleFor(SpanKind.STRING).bold).toBe(true);
    expect(palette.styleFor(SpanKind.KEY))
      .toStrictEqual(base.styleFor(SpanKind.KEY));
  });

  test('takes the override of its own mode from a per-mode record', () => {
    const record =
      '{ light: { string: { color: "red" } }, dark: { string: { color: "blue" } } }';
    const colorIn = (mode) => {
      return ValueFormatter.rendererFor(styleOf('ansi16', mode, record))
        .palette.styleFor(SpanKind.STRING).color?.name;
    };

    expect(colorIn('light')).toBe('red');
    expect(colorIn('dark')).toBe('blue');
    expect(ValueFormatter.rendererFor(
      styleOf('ansi16', 'light', '{ dark: { string: { color: "blue" } } }'))
      .palette).toBe(DefaultPalette.forMode('light'));
  });

  test('removes an entry which the palette gives as `null`', () => {
    const { palette } = ValueFormatter.rendererFor(
      styleOf('ansi16', 'light', '{ string: null }'));

    expect(palette.has('string')).toBe(false);
  });

  test.each([
    AnsiRenderer.MIN_WIDTH, 80, AnsiRenderer.MAX_WIDTH,
    AnsiRenderer.UNLIMITED_WIDTH
  ])('takes the width %d', (width) => {
    expect(ValueFormatter.rendererFor(styleOf('rgb', 'light', null, width))
      .width).toBe(width);
  });

  test('takes a border with a width of a number of columns', () => {
    const renderer = ValueFormatter.rendererFor(
      styleOf('rgb', 'light', '{ border: { background: "white" } }', 60));

    expect(renderer.palette.has('border')).toBe(true);
    expect(renderer.width).toBe(60);
  });

  test.each`
    style                                                   | message
    ${styleOf('florp')}                                     | ${'Unknown print color: `florp`.'}
    ${styleOf('on')}                                        | ${'Unknown print color: `on`.'}
    ${styleOf('auto')}                                      | ${'Unknown print color: `auto`.'}
    ${styleOf('RGB')}                                       | ${'Unknown print color: `RGB`.'}
    ${styleOf('rgb', 'auto')}                               | ${'Unknown print color mode: `auto`.'}
    ${styleOf('rgb', 'florp')}                              | ${'Unknown print color mode: `florp`.'}
    ${styleOf('rgb', 'light', null, 49)}                    | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.'}
    ${styleOf('rgb', 'light', null, 10001)}                 | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 10001.'}
    ${styleOf('rgb', 'light', null, 0)}                     | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 0.'}
    ${styleOf('rgb', 'light', null, -80)}                   | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got -80.'}
    ${styleOf('rgb', 'light', '{ florp: {} }')}             | ${'Print option `colorPalette` must be a palette record: Unknown span kind: `florp`.'}
    ${styleOf('rgb', 'light', '{ string: 1 }')}             | ${'Print option `colorPalette` must be a palette record: `style` must be of type `record` or `null`.'}
    ${styleOf('rgb', 'light', '{ dark: { florp: {} } }')}   | ${'Print option `colorPalette` must be a palette record: In `dark`: Unknown span kind: `florp`.'}
    ${styleOf('rgb', 'light', '{ border: {} }')}            | ${'Cannot use a `border` palette entry without a print option `width` of a number of columns.'}
    ${styleOf('rgb', 'dark', '{ dark: { border: {} } }')}   | ${'Cannot use a `border` palette entry without a print option `width` of a number of columns.'}
  `('refuses a style: $message', ({ style, message }) => {
    expect(() => ValueFormatter.rendererFor(style))
      .toThrow(FabrivalRuntimeError);
    expect(() => ValueFormatter.rendererFor(style)).toThrow(message);
  });

  test('checks a per-mode palette whole, whichever mode is in effect', () => {
    expect(() => ValueFormatter.rendererFor(
      styleOf('rgb', 'light', '{ dark: { florp: {} } }')))
      .toThrow(FabrivalRuntimeError);
  });

  test('takes a border in the other mode at no width limit', () => {
    expect(ValueFormatter.rendererFor(
      styleOf('rgb', 'light', '{ dark: { border: {} } }')).palette.has('border'))
      .toBe(false);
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
    const format =
      new PrintFormat('fval1', false, false, new PrintStyle('ansi16'));

    expect(ValueFormatter.printedTextOf(value, format)).toBe(
      '{\x1b[1;31ma\x1b[0m:[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]}');
  });

  test.each(PrintFormat.FORMATS)('styles the format %s', (name) => {
    const data   = parse('{ a: [1.5, "x"] }');
    const plain  = new PrintFormat(name, false, false);
    const styled = new PrintFormat(name, false, false, new PrintStyle('rgb'));
    const text   = ValueFormatter.printedTextOf(data, styled);

    expect(text).toContain('\x1b[');
    // eslint-disable-next-line no-control-regex
    expect(text.replaceAll(/\x1b\[[0-9;]*m/g, ''))
      .toBe(ValueFormatter.textOf(data, plain));
  });

  test('refuses a style before it renders anything', () => {
    const format =
      new PrintFormat('fval1', false, false, new PrintStyle('florp'));

    expect(() => ValueFormatter.printedTextOf(value, format))
      .toThrow('Unknown print color: `florp`.');
  });
});

describe('a stream printing by a style', () => {
  test('prints plain text with no style options, and with `color: null`', () => {
    expect(printed('stdout.printValue([1], { layout: @compact })'))
      .toBe('[1]\n');
    expect(printed(
      'stdout.printValue([1], { layout: @compact, color: null, width: 80 })'))
      .toBe('[1]\n');
  });

  test('prints a styled value, each span reset, and then a newline', () => {
    expect(printed(
      'stdout.printValue([1, "x"], { layout: @compact, color: @ansi16 })'))
      .toBe('[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]\n');
  });

  test('prints at each depth', () => {
    const at = (depth) => {
      return printed(
        `stdout.printValue("x", { layout: @compact, color: @${depth} })`);
    };

    expect(at('ansi16')).toBe('\x1b[32m"x"\x1b[0m\n');
    expect(at('xterm256')).toBe('\x1b[38;5;28m"x"\x1b[0m\n');
    expect(at('rgb')).toBe('\x1b[38;2;0;135;0m"x"\x1b[0m\n');
  });

  test('prints by the mode\'s palette, and by an override', () => {
    const at = (options) => {
      return printed(
        `stdout.printValue(1, { layout: @compact, color: @ansi16, ${options} })`);
    };

    expect(at('colorMode: @light')).toBe('\x1b[34m1\x1b[0m\n');
    expect(at('colorMode: @dark')).toBe('\x1b[94m1\x1b[0m\n');
    expect(at('colorPalette: { int: { color: "red" } }'))
      .toBe('\x1b[31m1\x1b[0m\n');
    expect(at('colorPalette: { int: null }')).toBe('1\n');
  });

  test('wraps at a width, and not without one', () => {
    const long    = `"${'x'.repeat(100)}"`;
    const options = '{ layout: @compact, color: @ansi16';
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

    expect(() => run('stdout.printValue(1, { color: @florp })'))
      .toThrow('Unknown print color: `florp`.');
    expect(() => run('stdout.printValue(1, { color: @rgb, width: 12 })'))
      .toThrow(FabrivalRuntimeError);
    expect(out).toStrictEqual([]);
  });
});
