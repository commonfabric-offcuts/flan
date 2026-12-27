import { Fval1Parser } from '@this/codec-fval1';
import { FlanRuntimeError } from '@this/error';
import { Import } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { SpanKind } from '@this/output';
import { FabricDataFormats } from '@this/std-builtins';
import {
  PrintFormat, PrintStyle, PrintTextStyle, TextPrintSink, ValueFormatter,
  ValuePrinter
} from '@this/std-print';
import { AnsiRenderer } from '@this/std-tty';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from its vat's grant, and from `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

const parse = (text) => Fval1Parser.parseOne(text);

const printedTextOf = (value, format) => new ValuePrinter(format).textOf(value);

/** A small whole palette, as the text of its record. */
const PALETTE =
  '{ key: { bold: true, color: "red" }, int: { color: "blue" }, string: { color: "green" } }';

/**
 * Makes a format with a style from the text of a palette record: compact
 * FVAL1.
 *
 * @param {string} [palette] The palette record, as FVAL1.
 * @param {number} [width] The width.
 * @returns {PrintFormat} The format.
 */
const styleOf = (palette = PALETTE, width = Infinity) => {
  return new PrintFormat('fval1', false, false,
    new PrintStyle(parse(palette)), width);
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
 * The prelude of the programs {@link printed} runs: `debug`, from
 * `core:dataFormats`, imported by a program which refers to it.
 */
const PRELUDE = Object.freeze([
  Import.of('core:dataFormats', [{ key: 'debug', name: 'debug' }])
]);

/**
 * Runs a program, after {@link PRELUDE}, in a vat whose `stdout` collects
 * text.
 *
 * @param {string} text The program.
 * @returns {string} What it printed.
 */
const printed = (text) => {
  const out     = [];
  const vat     = new Vat(
    StandardImports.of({ stdout: new TextPrintSink((t) => out.push(t)) }));
  const program = FlanParser.parseEvalProgram(text, null, PRELUDE);

  vat.prepareProgram(program).evaluateElseNull(vat.environmentFor(program));

  return out.join('');
};

describe('rendererFor()', () => {
  test('makes a renderer for a style', () => {
    const renderer = rendererFor(styleOf());

    expect(renderer).toBeInstanceOf(AnsiRenderer);
    expect(renderer.width).toBe(AnsiRenderer.UNLIMITED_WIDTH);
  });

  test('takes the palette as given, and nothing else', () => {
    const { palette } = rendererFor(styleOf());

    expect(palette.entries.map(([name]) => name))
      .toStrictEqual(['int', 'key', 'string']);
    expect(palette.styleFor(SpanKind.STRING).color?.name).toBe('green');
    expect(palette.styleFor(SpanKind.KEY).bold).toBe(true);
    expect(palette.styleFor(SpanKind.FLOAT).isEmpty).toBe(true);
    expect(palette.styleFor(SpanKind.TYPE).isEmpty).toBe(true);
  });

  test('takes an empty palette, which styles nothing', () => {
    const { palette } = rendererFor(styleOf('{}'));

    expect(palette.entries).toStrictEqual([]);
    expect(palette.styleFor(SpanKind.STRING).isEmpty).toBe(true);
  });

  test('resolves a kind the palette does not name through `default`', () => {
    const { palette } = rendererFor(styleOf(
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
    expect(rendererFor(styleOf(PALETTE, width)).width)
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
      styleOf('{ border: { background: "white" } }', 60));

    expect(renderer.palette.has('border')).toBe(true);
    expect(renderer.width).toBe(60);
  });

  test.each`
    style                                              | message
    ${styleOf(PALETTE, 49)}                     | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.'}
    ${styleOf(PALETTE, 10001)}                  | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 10001.'}
    ${styleOf(PALETTE, 0)}                      | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got 0.'}
    ${styleOf(PALETTE, -80)}                    | ${'Print option `width` must be an integer from 50 through 10000, or `@none`; got -80.'}
    ${styleOf('{ florp: {} }')}                 | ${'Print option `palette` must be a palette record: Unknown span kind: `florp`.'}
    ${styleOf('{ string: 1 }')}                 | ${'Print option `palette` must be a palette record: `style` must be a `Record` or a `Null`.'}
    ${styleOf('{ light: { string: {} } }')}     | ${'Print option `palette` must be a palette record: Unknown span kind: `light`.'}
    ${styleOf('{ florp: {} }', 49)}             | ${'Print option `palette` must be a palette record: Unknown span kind: `florp`.'}
    ${styleOf('{ dark: {} }')}                  | ${'Print option `palette` must be a palette record: Unknown span kind: `dark`.'}
    ${styleOf('{ border: {} }')}                | ${'Cannot use a `border` palette entry without a print option `width` of a number of columns.'}
    ${styleOf('{ string: { color: { ansi16: "red", rgb: "#c00" } } }')} | ${'Print option `palette` must be a palette record: Invalid color: must be one color, as a string; got a value of class `Record`.'}
    ${styleOf('{ string: { background: { rgb: "#c00" } } }')} | ${'Print option `palette` must be a palette record: Invalid color: must be one color, as a string; got a value of class `Record`.'}
    ${styleOf('{ string: { color: "reddish" } }')} | ${'Print option `palette` must be a palette record: Invalid color: `"reddish"` is not a standard color name'}
  `('refuses a style: $message', ({ style, message }) => {
    expect(() => ValueFormatter.rendererFor(style))
      .toThrow(FlanRuntimeError);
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
    const format = styleOf();

    expect(printedTextOf(value, format)).toBe(
      '{\x1b[1;31ma\x1b[0m:[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]}');
  });

  test('is plain text by an empty palette', () => {
    const format = styleOf('{}');

    expect(printedTextOf(value, format)).toBe('{a:[1,"x"]}');
  });

  test.each(PrintFormat.FORMATS)('styles the format %s', (name) => {
    const data   = parse('{ a: [1.5, "x"] }');
    const plain  = new PrintFormat(name, false, false);
    const styled =
      new PrintFormat(name, false, false, styleOf().style);
    const text   = printedTextOf(data, styled);

    expect(text).toContain('\x1b[');
    // eslint-disable-next-line no-control-regex
    expect(text.replaceAll(/\x1b\[[0-9;]*m/g, ''))
      .toBe(ValueFormatter.textOf(data, plain));
  });

  test('throws for an invalid style before it renders anything', () => {
    const format = styleOf('{ florp: {} }');

    expect(() => printedTextOf(value, format))
      .toThrow('Unknown span kind: `florp`.');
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
        'fval1', indented, false, styleOf().style, 60);
      const text   = printedTextOf(data, plain);

      expect(text).not.toContain('\x1b');
      expect(text.split('\n').length).toBeGreaterThan(indented ? 6 : 2);
      const colored = printedTextOf(data, styled);

      // eslint-disable-next-line no-control-regex
      expect(colored.replaceAll(/\x1b\[[0-9;]*m/g, '')).toBe(text);
    }
  });

  test('throws for a width out of range, with or without a style', () => {
    expect(() => printedTextOf(value, plainAt(49))).toThrow(
      'Print option `width` must be an integer from 50 through 10000, or `@none`; got 49.');
    expect(() => printedTextOf(value, plainAt(10001)))
      .toThrow(FlanRuntimeError);
    expect(() => printedTextOf(value, plainAt(-80)))
      .toThrow(FlanRuntimeError);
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
    styleOf(),
    styleOf(PALETTE, 50),
    styleOf(
      '{ border: { background: "white" }, rightMargin: { background: "red" } }',
      60)
  ];

  test('holds its format', () => {
    const format = plainAt(50);

    expect(new ValuePrinter(format).format).toBe(format);
  });

  test('checks its arguments', () => {
    // @ts-expect-error: a plain object for a `PrintFormat`, on purpose
    expect(() => new ValuePrinter({ format: 'fval1' })).toThrow(
      '`format` must be of type `PrintFormat`.');
    expect(() => new ValuePrinter(PrintFormat.DEFAULT)
      // @ts-expect-error: `null` for a function, on purpose
      .writeTo(VALUES[0], null)).toThrow('`write` must be of type `function`.');
  });

  test('throws for a format\'s invalid style or width when it is made', () => {
    expect(() => new ValuePrinter(styleOf('{ florp: {} }')))
      .toThrow('Unknown span kind: `florp`.');
    expect(() => new ValuePrinter(plainAt(12))).toThrow(FlanRuntimeError);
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
    const vat   = new Vat(ImportSources.CORE);
    const value = prepare('[1, fn () => 1]')
      .evaluate(envOf(vat));

    // Plain text goes on as it is made; a rendering, a whole line at a time.
    /** @type {Array<[PrintFormat, string]>} */
    const cases = [
      [new PrintFormat('fval1', false, false), '[1,'],
      [new PrintFormat('fval1', true, false), '[\n  1,\n  '],
      [new PrintFormat('fval1', false, false, null, 50), ''],
      [new PrintFormat('fval1', true, false, null, 50), '[\n  1,\n'],
      [new PrintFormat('fval1', true, false, styleOf().style),
        '[\n  1,\n']
    ];

    for (const [format, made] of cases) {
      const printer = new ValuePrinter(format);
      const pieces  = [];

      expect(() => printer.textOf(value)).toThrow(FlanRuntimeError);
      expect(() => printer.writeTo(value, (text) => pieces.push(text)))
        .toThrow(FlanRuntimeError);
      // eslint-disable-next-line no-control-regex
      expect(pieces.join('').replaceAll(/\x1b\[[0-9;]*m/g, '')).toBe(made);
    }
  });
});

describe('ValueFormatter.printedStringOf()', () => {
  /**
   * Makes a text style from the text of a style record.
   *
   * @param {string} style The style record, as FVAL1.
   * @returns {PrintTextStyle} The style.
   */
  const textStyle = (style) => new PrintTextStyle(parse(style));

  test('is the string itself with no style', () => {
    expect(ValueFormatter.printedStringOf('a\nb', null)).toBe('a\nb');
    expect(ValueFormatter.printedStringOf('', null)).toBe('');
  });

  test('is the string as one styled span, reset at its end', () => {
    expect(ValueFormatter.printedStringOf(
      'hi', textStyle('{ bold: true, color: "red" }')))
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
    expect(ValueFormatter.printedStringOf('x', textStyle(style)))
      .toBe(expected);
  });

  test('writes each color in the form it is given in', () => {
    const of = (style) => {
      return ValueFormatter.printedStringOf('x', textStyle(style));
    };

    expect(of('{ color: "red" }')).toBe('\x1b[31mx\x1b[0m');
    expect(of('{ color: "xterm160" }')).toBe('\x1b[38;5;160mx\x1b[0m');
    expect(of('{ color: "#c00" }')).toBe('\x1b[38;2;204;0;0mx\x1b[0m');
    expect(of('{ color: "xterm160", background: "#fff" }'))
      .toBe('\x1b[38;5;160;48;2;255;255;255mx\x1b[0m');
    expect(of('{ color: "#c00", background: "brightWhite" }'))
      .toBe('\x1b[38;2;204;0;0;107mx\x1b[0m');
  });

  test('ends the style before each newline, and begins it again after', () => {
    const style = textStyle('{ color: "red" }');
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
      long, textStyle('{ background: "white" }')))
      .toBe(`\x1b[47m${long}\x1b[0m`);
  });

  test('writes other characters as they are', () => {
    expect(ValueFormatter.printedStringOf(
      'a\tb\r \u{3042}\u{1f600}', textStyle('{ bold: true }')))
      .toBe('\x1b[1ma\tb\r \u{3042}\u{1f600}\x1b[0m');
  });

  test.each`
    style
    ${'{}'}
    ${'{ color: null }'}
    ${'{ bold: null, dim: null, color: null, background: null }'}
  `('is the string itself by the style $style', ({ style }) => {
    expect(ValueFormatter.printedStringOf('a\nb', textStyle(style)))
      .toBe('a\nb');
  });

  test('writes nothing for an empty string', () => {
    expect(ValueFormatter.printedStringOf(
      '', textStyle('{ bold: true }'))).toBe('');
  });

  test.each`
    style                       | message
    ${'{ florp: 1 }'}           | ${'Print option `style` must be a style record: `style` has unrecognized option `florp`.'}
    ${'{ bold: 1 }'}            | ${'Print option `style` must be a style record: `bold` must be a `Boolean` or a `Null`.'}
    ${'{ color: "reddish" }'}   | ${'Print option `style` must be a style record: Invalid color'}
    ${'{ color: { ansi16: "red", rgb: "#c00" } }'} | ${'Print option `style` must be a style record: Invalid color: must be one color, as a string; got a value of class `Record`.'}
    ${'{ background: { rgb: "#c00" } }'} | ${'Print option `style` must be a style record: Invalid color: must be one color, as a string; got a value of class `Record`.'}
  `('refuses the style $style', ({ style, message }) => {
    expect(() => ValueFormatter.printedStringOf('x', textStyle(style)))
      .toThrow(FlanRuntimeError);
    expect(() => ValueFormatter.printedStringOf('x', textStyle(style)))
      .toThrow(message);
  });
});

describe('a stream printing a string in a style', () => {
  test('prints the string styled, with nothing added', () => {
    expect(printed(
      'stdout.printStr("hi", style: { color: "red" })'))
      .toBe('\x1b[31mhi\x1b[0m');
    expect(printed(
      'stdout.printStr("a\\nb\\n", style: { bold: true })'))
      .toBe('\x1b[1ma\x1b[0m\n\x1b[1mb\x1b[0m\n');
  });

  test('prints the string plain with no options, `{}`, or an empty style', () => {
    expect(printed('stdout.printStr("hi")')).toBe('hi');
    expect(printed('stdout.printStr("hi")')).toBe('hi');
    expect(printed('stdout.printStr("hi", style: {})')).toBe('hi');
  });

  test('prints nothing where its options are an error', () => {
    const out = [];
    const vat = new Vat(
      StandardImports.of({ stdout: new TextPrintSink((t) => out.push(t)) }));
    const run = (text) =>
      prepare(text).evaluateElseNull(envOf(vat));

    expect(() => run('stdout.printStr("x", color: @rgb)'))
      .toThrow('Method `.printStr()` does not take the keyword argument `color`.');
    expect(() => run('stdout.printStr("x", color: @none, style: {})'))
      .toThrow('Method `.printStr()` does not take the keyword argument `color`.');
    expect(() => run(
      'stdout.printStr("x", style: { color: { rgb: "#c00" } })'))
      .toThrow('Invalid color: must be one color, as a string');
    expect(() => run('stdout.printStr("x", style: 1)')).toThrow(
      'Keyword argument `style` must be a `Record`; got a value of class `Int`.');
    expect(() => run('stdout.printStr("x", 3)'))
      .toThrow('Method `.printStr()` takes 1 argument; got 2.');
    expect(out).toStrictEqual([]);
  });
});

describe('a stream printing by a style', () => {
  const STYLE = `palette: ${PALETTE}`;

  test('prints plain text with no palette, and by an empty one', () => {
    expect(printed('debug.write(stdout, [1], layout: @compact)'))
      .toBe('[1]\n');
    expect(printed(
      'debug.write(stdout, [1], layout: @compact, palette: {}, width: 80)'))
      .toBe('[1]\n');
  });

  test('prints a styled value, each span reset, and then a newline', () => {
    expect(printed(
      `debug.write(stdout, [1, "x"], layout: @compact, ${STYLE})`))
      .toBe('[\x1b[34m1\x1b[0m,\x1b[32m"x"\x1b[0m]\n');
  });

  test('prints each color in the form the palette gives it in', () => {
    const by = (color) => {
      return printed(
        `debug.write(stdout, "x", layout: @compact, palette: { string: { color: "${color}" } })`);
    };

    expect(by('green')).toBe('\x1b[32m"x"\x1b[0m\n');
    expect(by('xterm2')).toBe('\x1b[38;5;2m"x"\x1b[0m\n');
    expect(by('#00cd00')).toBe('\x1b[38;2;0;205;0m"x"\x1b[0m\n');
    expect(printed(
      'debug.write(stdout, { a: [1, "x"] }, layout: @compact, palette: {'
      + ' key: { color: "red" }, int: { color: "xterm28" },'
      + ' string: { color: "#a6e22e", background: "brightBlack" } })'))
      .toBe('{\x1b[31ma\x1b[0m:[\x1b[38;5;28m1\x1b[0m,'
        + '\x1b[38;2;166;226;46;100m"x"\x1b[0m]}\n');
  });

  test('styles only what the palette names', () => {
    const at = (palette) => {
      return printed(
        `debug.write(stdout, [1, "x"], layout: @compact, palette: ${palette})`);
    };

    expect(at('{ int: { color: "red" } }')).toBe('[\x1b[31m1\x1b[0m,"x"]\n');
    expect(at('{}')).toBe('[1,"x"]\n');
    expect(at('{ default: { dim: true }, int: null }'))
      .toBe('\x1b[2m[\x1b[0m\x1b[2m1\x1b[0m\x1b[2m,\x1b[0m\x1b[2m"x"\x1b[0m\x1b[2m]\x1b[0m\n');
  });

  test('wraps plain text at a width, with no escape sequence', () => {
    const long = `"${'x'.repeat(100)}"`;
    const text =
      printed(`debug.write(stdout, ${long}, layout: @compact, width: 50)`);

    expect(text.split('\n')).toHaveLength(4);
    expect(text).not.toContain('\x1b');
    expect(text.endsWith('"\n')).toBe(true);
    expect(printed(
      `debug.write(stdout, ${long}, layout: @compact, width: @none)`))
      .toBe(`${long}\n`);
    expect(printed(
      `debug.write(stdout, ${long}, layout: @compact, palette: {}, width: 50)`))
      .toBe(text);
  });

  test('wraps at a width, and not without one', () => {
    const long    = `"${'x'.repeat(100)}"`;
    const options = `layout: @compact, ${STYLE}`;
    const write   = 'debug.write';
    const narrow  = printed(`${write}(stdout, ${long}, ${options}, width: 50)`);
    const wide    = printed(`${write}(stdout, ${long}, ${options})`);
    const none    =
      printed(`${write}(stdout, ${long}, ${options}, width: @none)`);

    expect(narrow.split('\n')).toHaveLength(4);
    expect(wide).toBe(`\x1b[32m${long}\x1b[0m\n`);
    expect(none).toBe(wide);
  });

  test('prints nothing where its style is an error', () => {
    const out = [];
    const vat = new Vat(
      StandardImports.of({ stdout: new TextPrintSink((t) => out.push(t)) }));
    const run = (text) =>
      prepare(text).evaluateElseNull(envOf(vat)
        .with('debug', /** @type {import('@this/std-builtins').FabricDataFormat} */ (
          FabricDataFormats.forNameElseNull('debug'))));

    expect(() => run('debug.write(stdout, 1, color: @rgb, palette: {})'))
      .toThrow('Method `.write()` does not take the keyword argument `color`.');
    expect(() => run('debug.write(stdout, 1, color: @none)'))
      .toThrow('Method `.write()` does not take the keyword argument `color`.');
    expect(() => run(
      'debug.write(stdout, 1, palette: { int: { color: { rgb: "#c00" } } })'))
      .toThrow('Invalid color: must be one color, as a string');
    expect(() => run(
      'debug.write(stdout, 1, palette: {}, width: 12)'))
      .toThrow(FlanRuntimeError);
    expect(() => run('debug.write(stdout, 1, width: 12)'))
      .toThrow(FlanRuntimeError);
    expect(out).toStrictEqual([]);
  });
});

describe('ValueFormatter, indent', () => {
  const value = Fval1Parser.parseOne('[[1]]');

  test.each`
    name       | indent | text
    ${'fval1'} | ${3}   | ${'[\n   [\n      1\n   ]\n]'}
    ${'debug'} | ${1}   | ${'[\n [\n  1\n ]\n]'}
    ${'json'}  | ${4}   | ${'[\n    [\n        1.5\n    ]\n]'}
  `('writes $name by the format\'s indent, $indent', ({ name, indent, text }) => {
    const v = (name === 'json') ? Fval1Parser.parseOne('[[1.5]]') : value;
    const format = new PrintFormat(name, true, false, null, Infinity, false,
      [], indent);

    expect(ValueFormatter.textOf(v, format)).toBe(text);
    expect(ValueFormatter.spansOf(v, format).map((s) => s.text).join(''))
      .toBe(text);
  });

  test('takes a format with no `indent` as indented by 2', () => {
    expect(ValueFormatter.textOf(value,
      { format: 'fval1', indented: true, prefixed: false }))
      .toBe('[\n  [\n    1\n  ]\n]');
  });
});
