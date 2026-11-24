import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { PrintTextStyle } from '@this/std-print';

const parse = (text) => Fval1Parser.parseOne(text);
const from  = (text) => PrintTextStyle.fromOptions(parse(text));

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
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => new PrintTextStyle(null)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a JS object for a value, on purpose
    expect(() => new PrintTextStyle({})).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a value, on purpose
    expect(() => new PrintTextStyle('rgb')).toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => PrintTextStyle.fromOptions(null))
      .toThrow(FabrivalArgumentError);
    expect(() => PrintTextStyle.fromOptions(parse('[1]')))
      .toThrow(FabrivalArgumentError);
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
    ${'{ style: [] }'}                    | ${'Print option `style` must be a value of type `record`; got `array`.'}
    ${'{ style: null }'}                  | ${'Print option `style` must be a value of type `record`; got `null`.'}
    ${'{ style: 1 }'}                     | ${'Print option `style` must be a value of type `record`; got `int`.'}
    ${'{ color: @rgb, style: {} }'}       | ${'Unknown print option: `color`.'}
    ${'{ color: @none }'}                 | ${'Unknown print option: `color`.'}
    ${'{ width: 80 }'}                    | ${'Unknown print option: `width`.'}
    ${'{ style: {}, palette: {} }'}       | ${'Unknown print option: `palette`.'}
    ${'{ format: @json }'}                | ${'Unknown print option: `format`.'}
  `('refuses the options $text', ({ text, message }) => {
    expect(() => from(text)).toThrow(FabrivalRuntimeError);
    expect(() => from(text)).toThrow(message);
  });
});
