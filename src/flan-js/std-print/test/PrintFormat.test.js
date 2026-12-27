import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { PrintFormat, PrintStyle } from '@this/std-print';

/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */

/**
 * Makes a format from the text of an options record.
 *
 * @param {string} text The record, as FVAL1.
 * @returns {PrintFormat} The format.
 */
const from = (text) =>
  PrintFormat.fromOptions(Fval1Parser.parseOne(text), null, 'print');

/**
 * Gets the style of the format made from the text of an options record,
 * which must have one.
 *
 * @param {string} text The record, as FVAL1.
 * @returns {PrintStyle} The style.
 */
const styleFrom = (text) => {
  const { style } = from(text);

  if (style === null) {
    throw new Error('No style.');
  }

  return style;
};

describe('PrintFormat', () => {
  test('holds a format, a layout, and a prefix flag', () => {
    const format = new PrintFormat('fval1', false, true);

    expect(format.format).toBe('fval1');
    expect(format.indented).toBe(false);
    expect(format.prefixed).toBe(true);
    expect(Object.isFrozen(format)).toBe(true);
    expect(PrintFormat.FORMATS)
      .toStrictEqual(['fval1', 'fvj1', 'json', 'jsonc', 'debug']);
    expect(PrintFormat.LAYOUTS).toStrictEqual(['compact', 'indented']);
  });

  test('checks its arguments', () => {
    expect(() => new PrintFormat('florp', true, false))
      .toThrow(FlanArgError);
    // @ts-expect-error: a number for a boolean, on purpose
    expect(() => new PrintFormat('json', 1, false))
      .toThrow(FlanArgError);
    // @ts-expect-error: a number for a boolean, on purpose
    expect(() => new PrintFormat('json', true, 1))
      .toThrow(FlanArgError);
    expect(() => new PrintFormat('fvj1', true, false))
      .toThrow(FlanArgError);
    expect(() => new PrintFormat('fvj1', false, true))
      .toThrow(FlanArgError);
    expect(() => new PrintFormat('json', true, true))
      .toThrow(FlanArgError);
    expect(() => new PrintFormat('debug', true, true))
      .toThrow(FlanArgError);
    expect(() => PrintFormat.fromOptions(
      Fval1Parser.parseOne('[1]'), null, 'print'))
      .toThrow(FlanArgError);
  });

  test('the default is the `debug` form, indented', () => {
    expect(PrintFormat.DEFAULT.format).toBe('debug');
    expect(PrintFormat.DEFAULT.indented).toBe(true);
    expect(PrintFormat.DEFAULT.prefixed).toBe(false);
    expect(PrintFormat.DEFAULT.incrementalWrites).toBe(false);
  });

  test('holds whether the text is written as it is made, `false` by default', () => {
    expect(new PrintFormat('fval1', true, false).incrementalWrites).toBe(false);
    expect(new PrintFormat('fval1', true, false, null, Infinity, true)
      .incrementalWrites).toBe(true);
    expect(from('{ format: @json }').incrementalWrites).toBe(false);
    expect(from('{ incrementalWrites: false }').incrementalWrites).toBe(false);
    expect(from('{ incrementalWrites: true }').incrementalWrites).toBe(true);
    expect(() => from('{ incrementalWrites: 1 }')).toThrow(
      'Print option `incrementalWrites` must be a `Boolean`; got a value of class `Int`.');
  });

  test.each`
    text                                                    | format     | indented | prefixed
    ${'{}'}                                                 | ${'debug'} | ${true}  | ${false}
    ${'{ format: @fval1 }'}                                 | ${'fval1'} | ${true}  | ${false}
    ${'{ format: @fval1, layout: @compact }'}               | ${'fval1'} | ${false} | ${false}
    ${'{ format: @fval1, layout: @indented }'}              | ${'fval1'} | ${true}  | ${false}
    ${'{ format: @fval1, prefixed: true }'}                 | ${'fval1'} | ${true}  | ${true}
    ${'{ format: @fvj1 }'}                                  | ${'fvj1'}  | ${false} | ${false}
    ${'{ format: @json }'}                                  | ${'json'}  | ${true}  | ${false}
    ${'{ format: @json, layout: @compact }'}                | ${'json'}  | ${false} | ${false}
    ${'{ format: @jsonc, layout: @compact, prefixed: true }'} | ${'jsonc'} | ${false} | ${true}
    ${'{ format: @debug, layout: @compact }'}               | ${'debug'} | ${false} | ${false}
    ${'{ layout: @compact }'}                               | ${'debug'} | ${false} | ${false}
    ${'{ format: @fval1, prefixed: false }'}                | ${'fval1'} | ${true}  | ${false}
  `('reads the options $text', ({ text, format, indented, prefixed }) => {
    const result = from(text);

    expect(result.format).toBe(format);
    expect(result.indented).toBe(indented);
    expect(result.prefixed).toBe(prefixed);
    expect(result.style).toBeNull();
    expect(result.width).toBe(Infinity);
  });

  test('holds a style, or none', () => {
    const style = new PrintStyle(Fval1Parser.parseOne('{}'));

    expect(new PrintFormat('fval1', true, false).style).toBeNull();
    expect(new PrintFormat('fval1', true, false, null).style).toBeNull();
    expect(new PrintFormat('fval1', true, false, style).style).toBe(style);
    expect(PrintFormat.DEFAULT.style).toBeNull();
    // @ts-expect-error: an empty object for a `PrintStyle`, on purpose
    expect(() => new PrintFormat('fval1', true, false, {}))
      .toThrow(FlanArgError);
  });

  test('holds a width, or none', () => {
    expect(new PrintFormat('fval1', true, false).width).toBe(Infinity);
    expect(new PrintFormat('fval1', true, false, null, 80).width).toBe(80);
    expect(new PrintFormat('fval1', true, false, null, 3).width).toBe(3);
    expect(PrintFormat.DEFAULT.width).toBe(Infinity);
    expect(PrintFormat.UNLIMITED_WIDTH).toBe(Infinity);
    expect(PrintFormat.NO_WIDTH_NAME).toBe('none');
    expect(PrintFormat.KEY_WIDTH).toBe('width');
    expect(() => new PrintFormat('fval1', true, false, null, 80.5))
      .toThrow(FlanArgError);
    expect(() => new PrintFormat('fval1', true, false, null, -Infinity))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a number, on purpose
    expect(() => new PrintFormat('fval1', true, false, null, '80'))
      .toThrow(FlanArgError);
  });

  test.each`
    text                                          | width
    ${'{ palette: {} }'}                          | ${Infinity}
    ${'{ palette: {}, width: 80 }'}               | ${80}
    ${'{ palette: {}, width: @none }'}            | ${Infinity}
    ${'{ width: 50, palette: {} }'}               | ${50}
    ${'{ palette: { x: 1 }, width: 3 }'}          | ${3}
    ${'{ palette: {}, width: -1 }'}               | ${-1}
  `('reads the style options $text', ({ text, width }) => {
    const format = from(text);
    const style  = styleFrom(text);

    expect(style.palette.typeName).toBe('record');
    expect(format.width).toBe(width);
  });

  test('reads the palette option as the record it is', () => {
    const style = styleFrom(
      '{ palette: { string: { color: "red" } } }');
    const palette = /** @type {FabricRecord} */ (style.palette);

    expect(palette.getElseNull('string')?.typeName).toBe('record');
  });

  test.each`
    text                                          | width
    ${'{ width: 80 }'}                            | ${80}
    ${'{ width: @none }'}                         | ${Infinity}
    ${'{ format: @json, width: 50 }'}             | ${50}
    ${'{}'}                                       | ${Infinity}
  `('reads $text as no style, at its width', ({ text, width }) => {
    expect(from(text).style).toBeNull();
    expect(from(text).width).toBe(width);
  });

  test.each`
    digits
    ${'9007199254740991'}
    ${'9'.repeat(15)}
    ${'50'}
  `('reads the width $digits, a safe integer, as a `number`', ({ digits }) => {
    expect(from(`{ width: ${digits} }`).width).toBe(Number(digits));
    expect(from(`{ width: -${digits} }`).width).toBe(-Number(digits));
  });

  test.each`
    digits
    ${'9007199254740992'}
    ${'9007199254740993'}
    ${'9'.repeat(400)}
  `('reads the width $digits, past the safe integers, as the `bigint` it is', ({ digits }) => {
    expect(from(`{ width: ${digits} }`).width).toBe(BigInt(digits));
    expect(from(`{ width: -${digits} }`).width).toBe(-BigInt(digits));
  });

  test.each`
    text                                         | message
    ${'{ color: @rgb, palette: {} }'}            | ${'Unknown print option: `color`.'}
    ${'{ color: @none }'}                        | ${'Unknown print option: `color`.'}
    ${'{ color: @rgb }'}                         | ${'Unknown print option: `color`.'}
    ${'{ palette: [] }'}                         | ${'Print option `palette` must be a `Record`; got a value of class `Array`.'}
    ${'{ palette: null }'}                       | ${'Print option `palette` must be a `Record`; got a value of class `Null`.'}
    ${'{ palette: 1 }'}                          | ${'Print option `palette` must be a `Record`; got a value of class `Int`.'}
    ${'{ width: "80" }'}                         | ${'Print option `width` must be an `Int` or a `Symbol`; got a value of class `String`.'}
    ${'{ width: 80.0 }'}                          | ${'Print option `width` must be an `Int` or a `Symbol`; got a value of class `Float`.'}
    ${'{ width: null }'}                         | ${'Print option `width` must be an `Int` or a `Symbol`; got a value of class `Null`.'}
    ${'{ width: @wide }'}                        | ${'Unknown print width: `wide`.'}
    ${'{ palette: {}, width: @wide }'}           | ${'Unknown print width: `wide`.'}
    ${'{ palette: {}, colorMode: @dark }'}       | ${'Unknown print option: `colorMode`.'}
    ${'{ colorPalette: {} }'}                    | ${'Unknown print option: `colorPalette`.'}
  `('refuses the style options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FlanRuntimeError);
    expect(() => from(text)).toThrow(message);
  });

  test.each`
    text                                         | message
    ${'{ florp: 1 }'}                            | ${'Unknown print option: `florp`.'}
    ${'{ zork: 1, layout: @compact, florp: 1 }'} | ${'Unknown print options: `florp` and `zork`.'}
    ${'{ format: "json" }'}                      | ${'Print option `format` must be a `Symbol`; got a value of class `String`.'}
    ${'{ layout: 1 }'}                           | ${'Print option `layout` must be a `Symbol`; got a value of class `Int`.'}
    ${'{ prefixed: @yes }'}                      | ${'Print option `prefixed` must be a `Boolean`; got a value of class `Symbol`.'}
    ${'{ format: @yaml }'}                       | ${'Unknown print format: `yaml`.'}
    ${'{ format: @JSON }'}                       | ${'Unknown print format: `JSON`.'}
    ${'{ layout: @wide }'}                       | ${'Unknown print layout: `wide`.'}
    ${'{ layout: @simpleIndented }'}             | ${'Unknown print layout: `simpleIndented`.'}
    ${'{ format: @fvj1, layout: @compact }'}     | ${'Cannot use the print option `layout` with the format `fvj1`.'}
    ${'{ format: @fvj1, layout: @indented }'}    | ${'Cannot use the print option `layout` with the format `fvj1`.'}
    ${'{ format: @fvj1, prefixed: true }'}       | ${'Cannot use the print option `prefixed` with the format `fvj1`.'}
    ${'{ format: @json, prefixed: true }'}       | ${'Cannot use the print option `prefixed` with the format `json`.'}
    ${'{ format: @debug, prefixed: true }'}      | ${'Cannot use the print option `prefixed` with the format `debug`.'}
    ${'{ prefixed: true }'}                      | ${'Cannot use the print option `prefixed` with the format `debug`.'}
    ${'{ format: @fvj1, prefixed: false }'}      | ${'Cannot use the print option `prefixed` with the format `fvj1`.'}
    ${'{ format: @json, prefixed: false }'}      | ${'Cannot use the print option `prefixed` with the format `json`.'}
    ${'{ prefixed: false }'}                     | ${'Cannot use the print option `prefixed` with the format `debug`.'}
  `('refuses the options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FlanRuntimeError);
    expect(() => from(text)).toThrow(message);
  });

  test.each`
    format     | text                        | indented
    ${'fval1'} | ${'{}'}                     | ${true}
    ${'json'}  | ${'{ layout: @compact }'}   | ${false}
    ${'debug'} | ${'{ width: 40 }'}          | ${true}
  `('with a format given, takes it: $format, $text', ({ format, text, indented }) => {
    const result = PrintFormat.fromOptions(
      Fval1Parser.parseOne(text), format, 'print');

    expect(result.format).toBe(format);
    expect(result.indented).toBe(indented);
  });

  test.each`
    text                                          | indent
    ${'{}'}                                       | ${2}
    ${'{ indent: 4 }'}                            | ${4}
    ${'{ indent: 1, layout: @indented }'}         | ${1}
    ${'{ format: @json, indent: 16 }'}            | ${16}
  `('reads the indent of $text', ({ text, indent }) => {
    expect(from(text).indent).toBe(indent);
  });

  test.each`
    text                                          | message
    ${'{ indent: 0 }'}                            | ${'Print option `indent` must be an integer from 1 through 16; got 0.'}
    ${'{ indent: 17 }'}                           | ${'Print option `indent` must be an integer from 1 through 16; got 17.'}
    ${'{ indent: 4.0 }'}                           | ${'Print option `indent` must be an `Int`; got a value of class `Float`.'}
    ${'{ indent: 4, layout: @compact }'}          | ${'Cannot use the print option `indent` with `layout: @compact`.'}
    ${'{ format: @fvj1, indent: 4 }'}             | ${'Cannot use the print option `indent` with the format `fvj1`.'}
  `('refuses $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FlanRuntimeError);
    expect(() => from(text)).toThrow(message);
  });

  test('keeps its indent through `withDefaults()`', () => {
    const format = from('{ indent: 4 }');

    expect(format.withDefaults(null, 60).indent).toBe(4);
  });

  test('checks its indent', () => {
    expect(new PrintFormat('fval1', true, false).indent).toBe(2);
    expect(() => new PrintFormat('fval1', true, false, null, Infinity,
      false, [], 0)).toThrow(FlanArgError);
    expect(() => new PrintFormat('fval1', true, false, null, Infinity,
      false, [], 17)).toThrow(FlanArgError);
  });

  test('with a format given, throws for a `format` option', () => {
    expect(() => PrintFormat.fromOptions(
      Fval1Parser.parseOne('{ format: @fval1 }'), 'fval1', 'print'))
      .toThrow('Unknown print option: `format`.');
    expect(() => PrintFormat.fromOptions(
      Fval1Parser.parseOne('{ zz: 1, format: @fval1, layout: @compact }'),
      'fval1', 'print'))
      .toThrow('Unknown print options: `format` and `zz`.');
  });

  test('with a format given, checks options against it', () => {
    expect(() => PrintFormat.fromOptions(
      Fval1Parser.parseOne('{ layout: @compact }'), 'fvj1', 'print'))
      .toThrow('Cannot use the print option `layout` with the format `fvj1`.');
  });
});

describe('PrintFormat limits', () => {
  const formatOf = (text, format = PrintFormat.DEBUG) =>
    PrintFormat.fromOptions(Fval1Parser.parseOne(text), format, 'keyword');
  const limitsOf = (text) => {
    const { maxDepth, maxItems, maxLength, maxText, maxLines } =
      formatOf(text).limits;

    return [maxDepth, maxItems, maxLength, maxText, maxLines];
  };

  test('are the default ones of the layout where the options do not give them', () => {
    expect(limitsOf('{}')).toStrictEqual([50, 100, 1000, Infinity, 1000]);
    expect(limitsOf('{ layout: @compact }'))
      .toStrictEqual([50, 100, 1000, 100000, Infinity]);
    expect(limitsOf('{ maxItems: 7 }'))
      .toStrictEqual([50, 7, 1000, Infinity, 1000]);
    expect(PrintFormat.DEFAULT.limits).toBe(formatOf('{}').limits);
    expect(new PrintFormat(PrintFormat.DEBUG, false, false).limits)
      .toBe(formatOf('{ layout: @compact }').limits);
  });

  test('on the whole text are alternatives, and either given is without the default of the other', () => {
    const wholeOf = (text) => limitsOf(text).slice(3);

    expect(wholeOf('{ maxText: 5 }')).toStrictEqual([5, Infinity]);
    expect(wholeOf('{ maxText: @none }')).toStrictEqual([Infinity, Infinity]);
    expect(wholeOf('{ maxLines: 5 }')).toStrictEqual([Infinity, 5]);
    expect(wholeOf('{ maxLines: @none }')).toStrictEqual([Infinity, Infinity]);
    expect(wholeOf('{ maxText: 5, maxLines: 6 }')).toStrictEqual([5, 6]);
    expect(wholeOf('{ layout: @compact, maxText: 5 }'))
      .toStrictEqual([5, Infinity]);
  });

  test('take no `maxLines` in the compact layout', () => {
    for (const lines of ['5', '@none']) {
      expect(() => formatOf(`{ layout: @compact, maxLines: ${lines} }`)).toThrow(
        'Cannot use the keyword argument `maxLines` with `layout: @compact`.');
    }
  });

  test('are read from the options, each a positive `int` or `@none`', () => {
    expect(limitsOf(
      '{ maxDepth: 1, maxItems: 2, maxLength: 3, maxText: 4, maxLines: 5 }'))
      .toStrictEqual([1, 2, 3, 4, 5]);
    expect(limitsOf('{ maxDepth: @none, maxItems: @none, maxLength: @none }')
      .slice(0, 3)).toStrictEqual([Infinity, Infinity, Infinity]);
    expect(limitsOf('{ maxDepth: 1267650600228229401496703205376 }')[0])
      .toBe(Infinity);
  });

  test('are checked', () => {
    expect(() => formatOf('{ maxItems: 0 }')).toThrow(
      'Keyword argument `maxItems` must be a positive integer or `@none`; got 0.');
    expect(() => formatOf('{ maxDepth: -3 }')).toThrow(
      'Keyword argument `maxDepth` must be a positive integer or `@none`; got -3.');
    expect(() => formatOf('{ maxLength: @all }')).toThrow(
      'Keyword argument `maxLength` must be a positive integer or `@none`; got `@all`.');
    expect(() => formatOf('{ maxItems: 1.0 }')).toThrow(FlanRuntimeError);
    expect(() => new PrintFormat(PrintFormat.DEBUG, true, false, null,
      PrintFormat.UNLIMITED_WIDTH, false, [], PrintFormat.DEFAULT_INDENT,
      false, /** @type {*} */ (5))).toThrow(FlanArgError);
  });

  test('are only for the `debug` format', () => {
    expect(() => formatOf('{ maxItems: 5 }', PrintFormat.FVAL1)).toThrow(
      'Cannot use the keyword argument `maxItems` with the format `fval1`.');
  });

  test('are kept by `withState()` and `withDefaults()`, and compared by `sameAs()`', () => {
    const format = formatOf('{ maxItems: 5 }');

    expect(format.withState().limits).toBe(format.limits);
    expect(format.withDefaults(null, 60).limits).toBe(format.limits);
    expect(format.sameAs(formatOf('{ maxItems: 5 }'))).toBe(true);
    expect(format.sameAs(formatOf('{ maxItems: 6 }'))).toBe(false);
  });
});

describe('PrintFormat#withState()', () => {
  test('shows state, `false` by default and from no option', () => {
    const format = PrintFormat.DEFAULT;
    const shown  = format.withState();

    expect(format.showsState).toBe(false);
    expect(shown.showsState).toBe(true);
    expect(shown.format).toBe(format.format);
    expect(shown.indented).toBe(format.indented);
    expect(shown.withState()).toBe(shown);
    expect(shown.withDefaults(null, 40).showsState).toBe(true);
  });

  test('checks `showsState`', () => {
    expect(() => new PrintFormat(PrintFormat.DEBUG, true, false, null,
      PrintFormat.UNLIMITED_WIDTH, false, [], PrintFormat.DEFAULT_INDENT,
      /** @type {*} */ ('yes'))).toThrow(FlanArgError);
  });
});

describe('PrintFormat#sameAs()', () => {
  test('is `true` for two formats made from the same options', () => {
    const options = Fval1Parser.parseOne(
      '{ format: @fval1, layout: @compact, width: 40 }');
    const one = PrintFormat.fromOptions(options, null, 'print');
    const two = PrintFormat.fromOptions(options, null, 'print');

    expect(one).not.toBe(two);
    expect(one.sameAs(two)).toBe(true);
    expect(one.sameAs(one)).toBe(true);
  });

  test('is `true` for two formats styled by the very same palette', () => {
    const palette = Fval1Parser.parseOne('{ string: @red }');
    const one     = new PrintFormat(PrintFormat.FVAL1, true, false,
      new PrintStyle(palette));
    const two     = new PrintFormat(PrintFormat.FVAL1, true, false,
      new PrintStyle(palette));

    expect(one.sameAs(two)).toBe(true);
  });

  test('is `false` for two formats styled by palettes which are only equal', () => {
    const text = '{ string: @red }';
    const one  = new PrintFormat(PrintFormat.FVAL1, true, false,
      new PrintStyle(Fval1Parser.parseOne(text)));
    const two  = new PrintFormat(PrintFormat.FVAL1, true, false,
      new PrintStyle(Fval1Parser.parseOne(text)));

    expect(one.sameAs(two)).toBe(false);
  });

  test.each`
    text
    ${'{ format: @json }'}
    ${'{ layout: @compact }'}
    ${'{ indent: 4 }'}
    ${'{ format: @fval1, prefixed: true }'}
    ${'{ width: 40 }'}
    ${'{ incrementalWrites: true }'}
    ${'{ palette: {} }'}
  `('is `false` against the default for $text', ({ text }) => {
    const base = from('{}');

    expect(from(text).sameAs(base)).toBe(false);
    expect(base.sameAs(from(text))).toBe(false);
  });

  test('is `false` for a format and itself showing state', () => {
    const format = from('{}');

    expect(format.sameAs(format.withState())).toBe(false);
  });

  test('is `false` for formats which differ in the style options given', () => {
    const given = from('{ width: @none }');
    const not   = from('{}');

    expect(given.width).toBe(not.width);
    expect(given.sameAs(not)).toBe(false);
  });
});
