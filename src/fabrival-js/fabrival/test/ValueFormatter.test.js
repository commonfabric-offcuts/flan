import {
  AnsiRenderer, Expression, FabrivalRuntimeError, Fval1Parser, PrintFormat,
  PrintStyle, PrintTextStyle, SpanKind, TextStreamPort, ValueFormatter,
  ValuePrinter, Vat
} from '@this/fabrival';

const parse = (text) => Fval1Parser.parseOne(text);

const printedTextOf = (value, format) => new ValuePrinter(format).textOf(value);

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

describe('ValuePrinter#textOf()', () => {
  const value = parse('{ a: [1, "x"] }');

  test('is the plain text of a format with no style', () => {
    const format = new PrintFormat('fval1', false, true);

    expect(printedTextOf(value, format))
      .toBe(ValueFormatter.textOf(value, format));
    expect(printedTextOf(value, PrintFormat.DEFAULT))
      .toBe('{\n  a: [\n    1,\n    "x"\n  ]\n}');
  });

  test('is the rendering of a format with a style', () => {
    const format = styleOf('ansi16');

    expect(printedTextOf(value, format)).toBe(
      '{\x1b[1;31ma\x1b[0m:[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]}');
  });

  test('is plain text by an empty palette', () => {
    const format = styleOf('ansi16', '{}');

    expect(printedTextOf(value, format)).toBe('{a:[1,"x"]}');
  });

  test.each(PrintFormat.FORMATS)('styles the format %s', (name) => {
    const data   = parse('{ a: [1.5, "x"] }');
    const plain  = new PrintFormat(name, false, false);
    const styled =
      new PrintFormat(name, false, false, styleOf('rgb').style);
    const text   = printedTextOf(data, styled);

    expect(text).toContain('\x1b[');
    // eslint-disable-next-line no-control-regex
    expect(text.replaceAll(/\x1b\[[0-9;]*m/g, ''))
      .toBe(ValueFormatter.textOf(data, plain));
  });

  test('refuses a style before it renders anything', () => {
    const format = styleOf('florp');

    expect(() => printedTextOf(value, format))
      .toThrow('Unknown print color: `florp`.');
  });

  test('lays plain text out at a width, with no escape sequence', () => {
    const long = parse(`"${'x'.repeat(100)}"`);
    const text = printedTextOf(long, plainAt(50));

    expect(text).toBe(
      `"${'x'.repeat(48)}\\\n${'x'.repeat(49)}\\\n${'x'.repeat(3)}"`);
    expect(text).not.toContain('\x1b');
    expect(printedTextOf(long, plainAt(Infinity)))
      .toBe(`"${'x'.repeat(100)}"`);
    expect(printedTextOf(value, plainAt(50)))
      .toBe('{a:[1,"x"]}');
  });

  test('lays plain text out as a styled rendering is, less its styles', () => {
    const data = parse(
      `{ a: [1, "${'y'.repeat(70)}"], wide: "${'\u{3042}'.repeat(40)}" }`);

    for (const indented of [false, true]) {
      const plain  = new PrintFormat('fval1', indented, false, null, 60);
      const styled = new PrintFormat(
        'fval1', indented, false, styleOf('rgb').style, 60);
      const text   = printedTextOf(data, plain);

      expect(text).not.toContain('\x1b');
      expect(text.split('\n').length).toBeGreaterThan(indented ? 6 : 2);
      const colored = printedTextOf(data, styled);

      // eslint-disable-next-line no-control-regex
      expect(colored.replaceAll(/\x1b\[[0-9;]*m/g, '')).toBe(text);
    }
  });

  test('refuses a width out of range, with or without a style', () => {
    expect(() => printedTextOf(value, plainAt(49))).toThrow(
      'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.');
    expect(() => printedTextOf(value, plainAt(10001)))
      .toThrow(FabrivalRuntimeError);
    expect(() => printedTextOf(value, plainAt(-80)))
      .toThrow(FabrivalRuntimeError);
  });
});

describe('ValuePrinter', () => {
  const VALUES = [
    parse('{ a: [1, 2.5, "x", @sym, null, true], b: {}, c: [] }'),
    parse(`"${'long '.repeat(40)}"`),
    parse('"two\\nlines"'),
    parse('[[[[]]]]'),
    parse('7')
  ];
  const FORMATS = [
    PrintFormat.DEFAULT,
    new PrintFormat('fval1', true, true),
    new PrintFormat('fval1', false, false),
    new PrintFormat('fvj1', false, false),
    new PrintFormat('debug', false, false),
    plainAt(50),
    new PrintFormat('fval1', true, false, null, 50),
    styleOf('ansi16'),
    styleOf('rgb', PALETTE, 50),
    styleOf('xterm256',
      '{ border: { background: "white" }, rightMargin: { background: "red" } }',
      60)
  ];

  test('holds its format', () => {
    const format = plainAt(50);

    expect(new ValuePrinter(format).format).toBe(format);
  });

  test('checks its arguments', () => {
    expect(() => new ValuePrinter({ format: 'fval1' })).toThrow(
      '`format` must be of type `PrintFormat`.');
    expect(() => new ValuePrinter(PrintFormat.DEFAULT)
      .writeTo(VALUES[0], null)).toThrow('`write` must be of type `function`.');
  });

  test('refuses a format\'s style or width when it is made', () => {
    expect(() => new ValuePrinter(styleOf('florp')))
      .toThrow('Unknown print color: `florp`.');
    expect(() => new ValuePrinter(plainAt(12))).toThrow(FabrivalRuntimeError);
  });

  test('writes, a piece at a time, the text it makes whole and a newline', () => {
    for (const format of FORMATS) {
      const printer = new ValuePrinter(format);

      for (const value of VALUES) {
        const pieces = [];

        printer.writeTo(value, (text) => pieces.push(text));
        expect(pieces.join('')).toBe(`${printer.textOf(value)}\n`);
      }
    }
  });

  test('writes many values to one function, and to another after', () => {
    const printer = new ValuePrinter(new PrintFormat('fval1', false, false));
    const first   = [];
    const second  = [];

    printer.writeTo(parse('1'), (text) => first.push(text));
    printer.writeTo(parse('2'), (text) => second.push(text));

    const write = (text) => first.push(text);

    printer.writeTo(parse('3'), write);
    printer.writeTo(parse('[4]'), write);
    expect(first.join('')).toBe('1\n3\n[4]\n');
    expect(second.join('')).toBe('2\n');
  });

  test('writes what was made of a value which cannot be written, then throws', () => {
    const vat   = new Vat();
    const value = Expression.parse('[1, iota]')
      .evaluate(vat.globalEnvironment);

    // Plain text goes on as it is made; a rendering, a whole line at a time.
    /** @type {Array<[PrintFormat, string]>} */
    const cases = [
      [new PrintFormat('fval1', false, false), '[1,'],
      [new PrintFormat('fval1', true, false), '[\n  1,\n  '],
      [new PrintFormat('fval1', false, false, null, 50), ''],
      [new PrintFormat('fval1', true, false, null, 50), '[\n  1,\n'],
      [new PrintFormat('fval1', true, false, styleOf('ansi16').style),
        '[\n  1,\n']
    ];

    for (const [format, made] of cases) {
      const printer = new ValuePrinter(format);
      const pieces  = [];

      expect(() => printer.textOf(value)).toThrow(FabrivalRuntimeError);
      expect(() => printer.writeTo(value, (text) => pieces.push(text)))
        .toThrow(FabrivalRuntimeError);
      // eslint-disable-next-line no-control-regex
      expect(pieces.join('').replaceAll(/\x1b\[[0-9;]*m/g, '')).toBe(made);
    }
  });
});

describe('ValueFormatter.printedStringOf()', () => {
  /**
   * Makes a text style from the text of a style record.
   *
   * @param {string} depth The depth.
   * @param {string} style The style record, as FVAL1.
   * @returns {PrintTextStyle} The style.
   */
  const textStyle = (depth, style) => new PrintTextStyle(depth, parse(style));

  test('is the string itself with no style', () => {
    expect(ValueFormatter.printedStringOf('a\nb', null)).toBe('a\nb');
    expect(ValueFormatter.printedStringOf('', null)).toBe('');
  });

  test('is the string as one styled span, reset at its end', () => {
    expect(ValueFormatter.printedStringOf(
      'hi', textStyle('ansi16', '{ bold: true, color: "red" }')))
      .toBe('\x1b[1;31mhi\x1b[0m');
  });

  test.each`
    style                               | expected
    ${'{ bold: true }'}                 | ${'\x1b[1mx\x1b[0m'}
    ${'{ dim: true }'}                  | ${'\x1b[2mx\x1b[0m'}
    ${'{ color: "green" }'}             | ${'\x1b[32mx\x1b[0m'}
    ${'{ background: "white" }'}        | ${'\x1b[47mx\x1b[0m'}
    ${'{ bold: true, dim: true, color: "brightBlue", background: "black" }'} | ${'\x1b[1;2;94;40mx\x1b[0m'}
  `('writes the style $style', ({ style, expected }) => {
    expect(ValueFormatter.printedStringOf('x', textStyle('ansi16', style)))
      .toBe(expected);
  });

  test('writes a color at each depth', () => {
    const at = (depth) => {
      return ValueFormatter.printedStringOf(
        'x', textStyle(depth, '{ color: "#c00" }'));
    };

    expect(at('ansi16')).toBe('\x1b[31mx\x1b[0m');
    expect(at('xterm256')).toBe('\x1b[38;5;160mx\x1b[0m');
    expect(at('rgb')).toBe('\x1b[38;2;204;0;0mx\x1b[0m');
  });

  test('ends the style before each newline, and begins it again after', () => {
    const style = textStyle('ansi16', '{ color: "red" }');
    const on    = '\x1b[31m';
    const off   = '\x1b[0m';

    expect(ValueFormatter.printedStringOf('a\nb', style))
      .toBe(`${on}a${off}\n${on}b${off}`);
    expect(ValueFormatter.printedStringOf('a\n', style))
      .toBe(`${on}a${off}\n`);
    expect(ValueFormatter.printedStringOf('\na', style))
      .toBe(`\n${on}a${off}`);
    expect(ValueFormatter.printedStringOf('a\n\nb\n', style))
      .toBe(`${on}a${off}\n\n${on}b${off}\n`);
    expect(ValueFormatter.printedStringOf('\n\n', style)).toBe('\n\n');
  });

  test('neither wraps nor pads, whatever the length', () => {
    const long = 'x'.repeat(500);

    expect(ValueFormatter.printedStringOf(
      long, textStyle('ansi16', '{ background: "white" }')))
      .toBe(`\x1b[47m${long}\x1b[0m`);
  });

  test('writes other characters as they are', () => {
    expect(ValueFormatter.printedStringOf(
      'a\tb\r \u{3042}\u{1f600}', textStyle('ansi16', '{ bold: true }')))
      .toBe('\x1b[1ma\tb\r \u{3042}\u{1f600}\x1b[0m');
  });

  test.each`
    style
    ${'{}'}
    ${'{ color: null }'}
    ${'{ bold: null, dim: null, color: null, background: null }'}
  `('is the string itself by the style $style', ({ style }) => {
    expect(ValueFormatter.printedStringOf('a\nb', textStyle('rgb', style)))
      .toBe('a\nb');
  });

  test('writes nothing for an empty string', () => {
    expect(ValueFormatter.printedStringOf(
      '', textStyle('ansi16', '{ bold: true }'))).toBe('');
  });

  test.each`
    depth       | style                       | message
    ${'florp'}  | ${'{}'}                     | ${'Unknown print color: `florp`.'}
    ${'auto'}   | ${'{ bold: true }'}         | ${'Unknown print color: `auto`.'}
    ${'rgb'}    | ${'{ florp: 1 }'}           | ${'Print option `style` must be a style record: `style` has unrecognized option `florp`.'}
    ${'rgb'}    | ${'{ bold: 1 }'}            | ${'Print option `style` must be a style record: `bold` must be of type `boolean` or `null`.'}
    ${'rgb'}    | ${'{ color: "reddish" }'}   | ${'Print option `style` must be a style record: Invalid color'}
  `('refuses $depth with $style', ({ depth, style, message }) => {
    expect(() => ValueFormatter.printedStringOf('x', textStyle(depth, style)))
      .toThrow(FabrivalRuntimeError);
    expect(() => ValueFormatter.printedStringOf('x', textStyle(depth, style)))
      .toThrow(message);
  });
});

describe('a stream printing a string in a style', () => {
  test('prints the string styled, with nothing added', () => {
    expect(printed(
      'stdout.printStr("hi", { color: @ansi16, style: { color: "red" } })'))
      .toBe('\x1b[31mhi\x1b[0m');
    expect(printed(
      'stdout.printStr("a\\nb\\n", { color: @ansi16, style: { bold: true } })'))
      .toBe('\x1b[1ma\x1b[0m\n\x1b[1mb\x1b[0m\n');
  });

  test('prints the string plain with no options, `{}`, or `color: @none`', () => {
    expect(printed('stdout.printStr("hi")')).toBe('hi');
    expect(printed('stdout.printStr("hi", {})')).toBe('hi');
    expect(printed(
      'stdout.printStr("hi", { color: @none, style: { bold: true } })'))
      .toBe('hi');
  });

  test('prints nothing for options it refuses', () => {
    const out = [];
    const vat = new Vat({ stdout: new TextStreamPort((t) => out.push(t)) });
    const run = (text) =>
      Expression.parse(text).evaluateElseNull(vat.globalEnvironment);

    expect(() => run('stdout.printStr("x", { color: @rgb })'))
      .toThrow('Cannot use the print option `color` without `style`.');
    expect(() => run('stdout.printStr("x", { color: @florp, style: {} })'))
      .toThrow('Unknown print color: `florp`.');
    expect(() => run('stdout.printStr("x", 1)')).toThrow(
      'Argument 2 of `.printStr()` must be a value of type `record`; got `int`.');
    expect(() => run('stdout.printStr("x", {}, 3)'))
      .toThrow('Method `.printStr()` takes 1 or 2 arguments; got 3.');
    expect(out).toStrictEqual([]);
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
