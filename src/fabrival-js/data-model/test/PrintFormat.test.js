import { Fval1Parser } from '@this/codec-fval1';
import { PrintFormat, PrintStyle } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */

/**
 * Makes a format from the text of an options record.
 *
 * @param {string} text The record, as FVAL1.
 * @returns {PrintFormat} The format.
 */
const from = (text) => PrintFormat.fromOptions(Fval1Parser.parseOne(text));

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
    expect(PrintFormat.LAYOUTS).toStrictEqual(['compact', 'simpleIndented']);
  });

  test('checks its arguments', () => {
    expect(() => new PrintFormat('florp', true, false))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('json', 1, false))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('json', true, 1))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('fvj1', true, false))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('fvj1', false, true))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('json', true, true))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintFormat('debug', true, true))
      .toThrow(FabrivalArgumentError);
    expect(() => PrintFormat.fromOptions(Fval1Parser.parseOne('[1]')))
      .toThrow(FabrivalArgumentError);
  });

  test('the default is the `debug` form, indented', () => {
    expect(PrintFormat.DEFAULT.format).toBe('debug');
    expect(PrintFormat.DEFAULT.indented).toBe(true);
    expect(PrintFormat.DEFAULT.prefixed).toBe(false);
  });

  test.each`
    text                                                    | format     | indented | prefixed
    ${'{}'}                                                 | ${'debug'} | ${true}  | ${false}
    ${'{ format: @fval1 }'}                                 | ${'fval1'} | ${true}  | ${false}
    ${'{ format: @fval1, layout: @compact }'}               | ${'fval1'} | ${false} | ${false}
    ${'{ format: @fval1, layout: @simpleIndented }'}              | ${'fval1'} | ${true}  | ${false}
    ${'{ format: @fval1, prefixed: true }'}                 | ${'fval1'} | ${true}  | ${true}
    ${'{ format: @fvj1 }'}                                  | ${'fvj1'}  | ${false} | ${false}
    ${'{ format: @fvj1, prefixed: false }'}                 | ${'fvj1'}  | ${false} | ${false}
    ${'{ format: @json }'}                                  | ${'json'}  | ${true}  | ${false}
    ${'{ format: @json, layout: @compact }'}                | ${'json'}  | ${false} | ${false}
    ${'{ format: @jsonc, layout: @compact, prefixed: true }'} | ${'jsonc'} | ${false} | ${true}
    ${'{ format: @debug, layout: @compact }'}               | ${'debug'} | ${false} | ${false}
    ${'{ layout: @compact }'}                               | ${'debug'} | ${false} | ${false}
    ${'{ prefixed: false }'}                                | ${'debug'} | ${true}  | ${false}
  `('reads the options $text', ({ text, format, indented, prefixed }) => {
    const result = from(text);

    expect(result.format).toBe(format);
    expect(result.indented).toBe(indented);
    expect(result.prefixed).toBe(prefixed);
    expect(result.style).toBeNull();
  });

  test('holds a style, or none', () => {
    const style = new PrintStyle('rgb');

    expect(new PrintFormat('fval1', true, false).style).toBeNull();
    expect(new PrintFormat('fval1', true, false, null).style).toBeNull();
    expect(new PrintFormat('fval1', true, false, style).style).toBe(style);
    expect(PrintFormat.DEFAULT.style).toBeNull();
    expect(() => new PrintFormat('fval1', true, false, {}))
      .toThrow(FabrivalArgumentError);
  });

  test.each`
    text                                                     | depth         | mode       | width
    ${'{ color: @ansi16 }'}                                  | ${'ansi16'}   | ${'light'} | ${Infinity}
    ${'{ color: @xterm256, colorMode: @dark }'}              | ${'xterm256'} | ${'dark'}  | ${Infinity}
    ${'{ color: @rgb, width: 80 }'}                          | ${'rgb'}      | ${'light'} | ${80}
    ${'{ color: @rgb, width: @none }'}                       | ${'rgb'}      | ${'light'} | ${Infinity}
    ${'{ width: 50, colorMode: @light, color: @rgb }'}       | ${'rgb'}      | ${'light'} | ${50}
    ${'{ color: @florp, colorMode: @like, width: 3 }'}       | ${'florp'}    | ${'like'}  | ${3}
    ${'{ color: @rgb, width: -1 }'}                          | ${'rgb'}      | ${'light'} | ${-1}
  `('reads the style options $text', ({ text, depth, mode, width }) => {
    const style = styleFrom(text);

    expect(style.depth).toBe(depth);
    expect(style.mode).toBe(mode);
    expect(style.width).toBe(width);
    expect(style.palette).toBeNull();
  });

  test('reads the palette option as the record it is', () => {
    const style = styleFrom(
      '{ color: @rgb, colorPalette: { string: { color: "red" } } }');
    const palette = /** @type {FabricRecord} */ (style.palette);

    expect(palette.typeName).toBe('record');
    expect(palette.getElseNull('string')?.typeName).toBe('record');
  });

  test('reads a width too large to be a number as a finite one', () => {
    const digits = '9'.repeat(400);
    const style  = styleFrom(`{ color: @rgb, width: ${digits} }`);
    const other  = styleFrom(`{ color: @rgb, width: -${digits} }`);

    expect(style.width).toBe(Number.MAX_VALUE);
    expect(other.width).toBe(-Number.MAX_VALUE);
  });

  test.each`
    text
    ${'{ color: null }'}
    ${'{ color: null, colorMode: @dark }'}
    ${'{ color: null, colorMode: @florp, width: 3, colorPalette: {} }'}
    ${'{ format: @json, color: null, width: @none }'}
  `('reads $text as no style', ({ text }) => {
    expect(from(text).style).toBeNull();
  });

  test.each`
    text                                         | message
    ${'{ colorMode: @dark }'}                    | ${'Cannot use the print option `colorMode` without `color`.'}
    ${'{ colorPalette: {} }'}                    | ${'Cannot use the print option `colorPalette` without `color`.'}
    ${'{ width: 80 }'}                           | ${'Cannot use the print option `width` without `color`.'}
    ${'{ width: 80, colorPalette: {} }'}         | ${'Cannot use the print option `colorPalette` without `color`.'}
    ${'{ color: "rgb" }'}                        | ${'Print option `color` must be a value of type `symbol` or `null`; got `string`.'}
    ${'{ color: true }'}                         | ${'Print option `color` must be a value of type `symbol` or `null`; got `boolean`.'}
    ${'{ color: @rgb, colorMode: "dark" }'}      | ${'Print option `colorMode` must be a value of type `symbol`; got `string`.'}
    ${'{ color: @rgb, colorMode: null }'}        | ${'Print option `colorMode` must be a value of type `symbol`; got `null`.'}
    ${'{ color: @rgb, colorPalette: [] }'}       | ${'Print option `colorPalette` must be a value of type `record`; got `array`.'}
    ${'{ color: @rgb, colorPalette: null }'}     | ${'Print option `colorPalette` must be a value of type `record`; got `null`.'}
    ${'{ color: @rgb, width: "80" }'}            | ${'Print option `width` must be a value of type `int` or `symbol`; got `string`.'}
    ${'{ color: @rgb, width: 80. }'}             | ${'Print option `width` must be a value of type `int` or `symbol`; got `float`.'}
    ${'{ color: @rgb, width: null }'}            | ${'Print option `width` must be a value of type `int` or `symbol`; got `null`.'}
    ${'{ color: @rgb, width: @wide }'}           | ${'Unknown print width: `wide`.'}
    ${'{ color: null, width: @wide }'}           | ${'Unknown print width: `wide`.'}
    ${'{ color: null, colorMode: 1 }'}           | ${'Print option `colorMode` must be a value of type `symbol`; got `int`.'}
  `('refuses the style options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FabrivalRuntimeError);
    expect(() => from(text)).toThrow(message);
  });

  test.each`
    text                                         | message
    ${'{ florp: 1 }'}                            | ${'Unknown print option: `florp`.'}
    ${'{ format: "json" }'}                      | ${'Print option `format` must be a value of type `symbol`; got `string`.'}
    ${'{ layout: 1 }'}                           | ${'Print option `layout` must be a value of type `symbol`; got `int`.'}
    ${'{ prefixed: @yes }'}                      | ${'Print option `prefixed` must be a value of type `boolean`; got `symbol`.'}
    ${'{ format: @yaml }'}                       | ${'Unknown print format: `yaml`.'}
    ${'{ format: @JSON }'}                       | ${'Unknown print format: `JSON`.'}
    ${'{ layout: @wide }'}                       | ${'Unknown print layout: `wide`.'}
    ${'{ layout: @indented }'}                   | ${'Unknown print layout: `indented`.'}
    ${'{ format: @fvj1, layout: @compact }'}     | ${'Cannot use the print option `layout` with the format `fvj1`.'}
    ${'{ format: @fvj1, layout: @simpleIndented }'}    | ${'Cannot use the print option `layout` with the format `fvj1`.'}
    ${'{ format: @fvj1, prefixed: true }'}       | ${'Cannot use the print option `prefixed` with the format `fvj1`.'}
    ${'{ format: @json, prefixed: true }'}       | ${'Cannot use the print option `prefixed` with the format `json`.'}
    ${'{ format: @debug, prefixed: true }'}      | ${'Cannot use the print option `prefixed` with the format `debug`.'}
    ${'{ prefixed: true }'}                      | ${'Cannot use the print option `prefixed` with the format `debug`.'}
  `('refuses the options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FabrivalRuntimeError);
    expect(() => from(text)).toThrow(message);
  });
});
