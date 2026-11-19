import { Fval1Parser } from '@this/codec-fval1';
import { PrintTextStyle } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

const parse = (text) => Fval1Parser.parseOne(text);
const from  = (text) => PrintTextStyle.fromOptions(parse(text));

describe('PrintTextStyle', () => {
  test('holds a depth and a style record', () => {
    const record = parse('{ bold: true }');
    const style  = new PrintTextStyle('rgb', record);

    expect(style.depth).toBe('rgb');
    expect(style.style).toBe(record);
    expect(Object.isFrozen(style)).toBe(true);
  });

  test('names its option keys', () => {
    expect([PrintTextStyle.KEY_COLOR, PrintTextStyle.KEY_STYLE])
      .toStrictEqual(['color', 'style']);
    expect(PrintTextStyle.NO_COLOR_NAME).toBe('none');
  });

  test('checks its arguments', () => {
    expect(() => new PrintTextStyle(1, parse('{}')))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintTextStyle('rgb', parse('[1]')))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintTextStyle('rgb', null))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintTextStyle('rgb', {}))
      .toThrow(FabrivalArgumentError);
    expect(() => PrintTextStyle.fromOptions(null))
      .toThrow(FabrivalArgumentError);
    expect(() => PrintTextStyle.fromOptions(parse('[1]')))
      .toThrow(FabrivalArgumentError);
  });

  test.each`
    text                                              | depth
    ${'{ color: @ansi16, style: {} }'}                | ${'ansi16'}
    ${'{ style: { bold: true }, color: @rgb }'}       | ${'rgb'}
    ${'{ color: @florp, style: { x: 1 } }'}           | ${'florp'}
  `('reads the options $text', ({ text, depth }) => {
    const style = from(text);

    expect(style?.depth).toBe(depth);
    expect(style?.style.typeName).toBe('record');
  });

  test.each`
    text
    ${'{}'}
    ${'{ color: @none }'}
    ${'{ color: @none, style: {} }'}
    ${'{ color: @none, style: { florp: 1 } }'}
  `('reads $text as plain text', ({ text }) => {
    expect(from(text)).toBeNull();
  });

  test.each`
    text                                  | message
    ${'{ color: @rgb }'}                  | ${'Cannot use the print option `color` without `style`.'}
    ${'{ style: {} }'}                    | ${'Cannot use the print option `style` without `color`.'}
    ${'{ color: "rgb", style: {} }'}      | ${'Print option `color` must be a value of type `symbol`; got `string`.'}
    ${'{ color: null, style: {} }'}       | ${'Print option `color` must be a value of type `symbol`; got `null`.'}
    ${'{ color: @rgb, style: [] }'}       | ${'Print option `style` must be a value of type `record`; got `array`.'}
    ${'{ color: @rgb, style: null }'}     | ${'Print option `style` must be a value of type `record`; got `null`.'}
    ${'{ color: @none, style: 1 }'}       | ${'Print option `style` must be a value of type `record`; got `int`.'}
    ${'{ width: 80 }'}                    | ${'Unknown print option: `width`.'}
    ${'{ color: @rgb, palette: {} }'}     | ${'Unknown print option: `palette`.'}
    ${'{ format: @json }'}                | ${'Unknown print option: `format`.'}
  `('refuses the options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FabrivalRuntimeError);
    expect(() => from(text)).toThrow(message);
  });
});
