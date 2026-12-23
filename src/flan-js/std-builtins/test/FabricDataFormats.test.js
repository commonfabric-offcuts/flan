import {
  FabricArray, FabricBlob, FabricInt, FabricObject, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  FabricDataFormat, FabricDataFormats, FabricDebugFormat,
  FabricFlanCodeFormat, FabricStringFormat, FabricValueFormat
} from '@this/std-builtins';

/**
 * Gets a format by name, as `core:dataFormats` holds it.
 *
 * @param {string} name The name.
 * @returns {*} The format.
 */
const getter = (name) => FabricDataFormats.RECORD.getElseNull(name);

describe('FabricDataFormats', () => {
  test('`RECORD` is `core:dataFormats`, a record', () => {
    expect(FabricDataFormats.RECORD).toBeInstanceOf(FabricRecord);
  });

  test('holds each format by name', () => {
    const payload = FabricDataFormats.RECORD;
    const names   =
      ['debug', 'flanCode', 'fval1', 'fvj1', 'json', 'jsonc', 'string'];

    expect([...payload.keys()]).toStrictEqual(names);

    for (const name of names) {
      const format = getter(name);

      expect(format).toBeInstanceOf(FabricDataFormat);
      expect(format.formatName).toBe(name);
      expect(payload.getElseNull(name)).toBe(format);
      expect(FabricDataFormats.forNameElseNull(name)).toBe(format);
    }

    expect(FabricDataFormats.forNameElseNull('yaml')).toBeNull();
  });

  test.each`
    name          | cls
    ${'debug'}    | ${FabricDebugFormat}
    ${'flanCode'} | ${FabricFlanCodeFormat}
    ${'fval1'}    | ${FabricValueFormat}
    ${'fvj1'}     | ${FabricValueFormat}
    ${'json'}     | ${FabricValueFormat}
    ${'jsonc'}    | ${FabricValueFormat}
    ${'string'}   | ${FabricStringFormat}
  `('`$name` is an object which every vat shares, of a class under `DataFormat`', ({ name, cls }) => {
    const format = getter(name);

    expect(format).toBeInstanceOf(FabricObject);
    expect(format['_model_get class']()).toBe(cls.CLASS);
    expect(cls.CLASS.superclass).toBe(FabricDataFormat.CLASS);
    expect(cls.CLASS.isSealed).toBe(false);
    expect(format['_model_get name']()).toStrictEqual(new FabricSymbol(name));
    expect(format.iota.name).toBe(name);
    expect(format.iota.sequence).toBeLessThan(0n);
  });

  test('a format is equal only to itself', () => {
    const formats = [...FabricDataFormats.RECORD.values()];

    for (const a of formats) {
      expect(formats.filter((b) => a.equals(b))).toStrictEqual([a]);
    }
  });

  test('`FabricDataFormat` is abstract, and its class sealed', () => {
    expect(() => new FabricDataFormat(new IotaFactory().makeIota('x')))
      .toThrow(FlanArgError);
    expect(FabricDataFormat.CLASS.isSealed).toBe(true);
  });

  test.each`
    name          | readToEnd | reader    | write
    ${'debug'}    | ${false}  | ${false}  | ${true}
    ${'flanCode'} | ${true}   | ${false}  | ${false}
    ${'fval1'}    | ${true}   | ${true}   | ${true}
    ${'fvj1'}     | ${true}   | ${true}   | ${true}
    ${'json'}     | ${true}   | ${true}   | ${true}
    ${'jsonc'}    | ${true}   | ${true}   | ${true}
    ${'string'}   | ${true}   | ${true}   | ${false}
  `('`$name` has `readToEnd`, `reader`, `parse`, and `write` as specified', ({ name, readToEnd, reader, write }) => {
    const format = getter(name);

    expect(typeof format._model_read).toBe('undefined');
    expect(typeof format._model_readToEnd === 'function').toBe(readToEnd);
    expect(typeof format._model_reader === 'function').toBe(reader);
    expect(typeof format._model_parse === 'function').toBe(readToEnd);
    expect(typeof format._model_write === 'function').toBe(write);
    expect(format.parser === null)
      .toBe(!readToEnd || ['flanCode', 'string'].includes(name));
  });

  describe('`parse`', () => {
    /**
     * Makes the keyword arguments of a `parse` call.
     *
     * @param {?string} path The `path` keyword's text, or `null` for none.
     * @returns {?Map<string, FabricString>} The keywords, or `null`.
     */
    const pathKeyword = (path) =>
      (path === null) ? null : new Map([['path', new FabricString(path)]]);

    /**
     * Calls a format's `parse`.
     *
     * @param {string} name The format's name.
     * @param {*} text The text argument.
     * @param {?string} [path] The `path` keyword's text, if any.
     * @returns {*} The result.
     */
    const parse = (name, text, path = null) =>
      getter(name)._model_parse(text, pathKeyword(path));

    test('parses a `string` as exactly one value', () => {
      const result = parse('fval1', new FabricString('[1, 2]'));

      expect(result).toBeInstanceOf(FabricArray);
      expect(result.length).toBe(2);
      expect(parse('json', new FabricString('7'))).toStrictEqual(
        parse('fval1', new FabricString('7.0')));
    });

    test('decodes a `blob` as UTF-8 first', () => {
      const bytes = new FabricBlob(new Uint8Array([0x31, 0x32]));

      expect(parse('fval1', bytes)).toStrictEqual(new FabricInt(12n));
    });

    test('`string.parse` gives the text itself', () => {
      const text  = new FabricString('a b');
      const bytes = new FabricBlob(new Uint8Array([0x68, 0xc3, 0xa9]));

      expect(parse('string', text)).toBe(text);
      expect(parse('string', bytes)).toStrictEqual(new FabricString('hé'));
    });

    test('`flanCode.parse` gives a `Block`, with `path` on its spans', () => {
      const ast = parse('flanCode', new FabricString('=> 1'), 'p');

      expect(ast.tag).toStrictEqual(new FabricSymbol('core.flan.ast.Block@1'));
      expect(ast.payload.getElseNull('span').getElseNull('path'))
        .toStrictEqual(new FabricString('p'));
    });

    test.each`
      name       | text           | path          | message
      ${'fval1'} | ${''}          | ${null}       | ${'(text):1:1: Expected a value; found none.'}
      ${'fval1'} | ${'1 2'}       | ${null}       | ${'(text):1:3: Unexpected token `2` after the value.'}
      ${'fval1'} | ${'[1'}        | ${'conf'}     | ${'conf:1:3: Expected `,` or `]`.'}
      ${'json'}  | ${'[1,'}       | ${null}       | ${'(text):1:4: Expected a value.'}
      ${'flanCode'} | ${'x + ]'}  | ${null}       | ${'(text):1:5: Unmatched `]`.'}
    `('a malformed text in `$name` is a syntax error located in it: $message', ({ name, text, path, message }) => {
      expect(() => parse(name, new FabricString(text), path))
        .toThrow(FlanSyntaxError);
      expect(() => parse(name, new FabricString(text), path))
        .toThrow(message);
    });

    test('a `blob` which is not UTF-8 is a syntax error located in it', () => {
      const bytes = new FabricBlob(new Uint8Array([0x5b, 0xff, 0x5d]));

      expect(() => parse('fval1', bytes, 'data'))
        .toThrow('data:1:2: Invalid UTF-8 byte sequence at byte 1.');
    });

    test('a text which is neither a `string` nor a `blob` is an error', () => {
      expect(() => parse('fval1', new FabricInt(5n))).toThrow(
        FlanRuntimeError.methodArgClass(
          'parse', 1, ['String', 'Blob'], 'Int'));
    });

    test('a `path` which is not a `string` is an error', () => {
      const keywords = new Map([['path', new FabricSymbol('p')]]);

      expect(() => getter('fval1')._model_parse(
        new FabricString('1'), keywords)).toThrow(
        FlanRuntimeError.optionClass(
          'path', ['String'], 'Symbol', 'keyword'));
    });
  });
});
