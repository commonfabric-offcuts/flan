import { Fval1Parser } from '@this/codec-fval1';
import { PrintFormat } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/**
 * Makes a format from the text of an options record.
 *
 * @param {string} text The record, as FVAL1.
 * @returns {PrintFormat} The format.
 */
const from = (text) => PrintFormat.fromOptions(Fval1Parser.parseOne(text));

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
