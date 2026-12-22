import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { PrintTextStyle } from '@this/std-print';

const parse = (text) => Fval1Parser.parseOne(text);
const from  = (text) => PrintTextStyle.fromOptions(parse(text), 'print');

describe('PrintTextStyle', () => {
  test('holds a style record', () => {
    const record = parse('{ bold: true }');
    const style  = new PrintTextStyle(record);

    expect(style.style).toBe(record);
    expect(Object.isFrozen(style)).toBe(true);
  });

  test('names its option key', () => {
    expect(PrintTextStyle.KEY_STYLE).toBe('style');
  });

  test('checks its arguments', () => {
    expect(() => new PrintTextStyle(parse('[1]')))
      .toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => new PrintTextStyle(null)).toThrow(FlanArgError);
    // @ts-expect-error: a JS object for a value, on purpose
    expect(() => new PrintTextStyle({})).toThrow(FlanArgError);
    // @ts-expect-error: a string for a value, on purpose
    expect(() => new PrintTextStyle('rgb')).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => PrintTextStyle.fromOptions(null, 'print'))
      .toThrow(FlanArgError);
    expect(() => PrintTextStyle.fromOptions(parse('[1]'), 'print'))
      .toThrow(FlanArgError);
  });

  test.each`
    text
    ${'{ style: {} }'}
    ${'{ style: { bold: true } }'}
    ${'{ style: { color: "red", background: "#fff" } }'}
    ${'{ style: { x: 1 } }'}
  `('reads the options $text', ({ text }) => {
    const style = from(text);

    expect(style?.style.typeName).toBe('record');
    expect(style?.style.equals(parse(text).getElseNull('style'))).toBe(true);
  });

  test('reads no options as plain text', () => {
    expect(from('{}')).toBeNull();
  });

  test.each`
    text                                  | message
    ${'{ style: [] }'}                    | ${'Print option `style` must be a `Record`; got a value of class `Array`.'}
    ${'{ style: null }'}                  | ${'Print option `style` must be a `Record`; got a value of class `Null`.'}
    ${'{ style: 1 }'}                     | ${'Print option `style` must be a `Record`; got a value of class `Int`.'}
    ${'{ color: @rgb, style: {} }'}       | ${'Unknown print option: `color`.'}
    ${'{ color: @none }'}                 | ${'Unknown print option: `color`.'}
    ${'{ width: 80 }'}                    | ${'Unknown print option: `width`.'}
    ${'{ style: {}, palette: {} }'}       | ${'Unknown print option: `palette`.'}
    ${'{ format: @json }'}                | ${'Unknown print option: `format`.'}
    ${'{ width: 1, style: {}, color: 2 }'} | ${'Unknown print options: `color` and `width`.'}
  `('refuses the options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FlanRuntimeError);
    expect(() => from(text)).toThrow(message);
  });
});
