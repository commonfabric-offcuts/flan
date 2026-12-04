import {
  FabricArray, FabricBlob, FabricInstance, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import {
  FabricCore, FabricDataFormat, FabricDataFormats
} from '@this/std-core';

/**
 * Gets a format by name, as the getter call of the name does.
 *
 * @param {string} name The name.
 * @returns {*} The format.
 */
const getter = (name) =>
  /** @type {*} */ (FabricDataFormats.INSTANCE)[`_model_get ${name}`]();

describe('FabricDataFormats', () => {
  test('is `core.dataFormats`, an instance tagged `core.DataFormats`', () => {
    const core = /** @type {*} */ (FabricCore.INSTANCE);

    expect(core['_model_get dataFormats']()).toBe(FabricDataFormats.INSTANCE);
    expect(FabricDataFormats.INSTANCE).toBeInstanceOf(FabricInstance);
    expect(FabricDataFormats.INSTANCE.tag)
      .toStrictEqual(new FabricSymbol('core.DataFormats'));
  });

  test('holds each format by name, in its payload and by its getter', () => {
    const payload =
      /** @type {FabricRecord} */ (FabricDataFormats.INSTANCE.payload);
    const names   =
      ['debug', 'flanCode', 'fval1', 'fvj1', 'json', 'jsonc', 'string'];

    expect([...payload.keys()]).toStrictEqual(names);

    for (const name of names) {
      const format = getter(name);

      expect(format).toBeInstanceOf(FabricDataFormat);
      expect(format.formatName).toBe(name);
      expect(payload.getElseNull(name)).toBe(format);
      expect(FabricDataFormats.forNameElseNull(name)).toBe(format);
      expect(format.tag).toStrictEqual(new FabricSymbol('core.DataFormat'));
      expect(format.payload).toStrictEqual(
        new FabricRecord([['name', new FabricSymbol(name)]]));
    }

    expect(FabricDataFormats.forNameElseNull('yaml')).toBeNull();
  });

  test.each`
    name        | read     | write
    ${'debug'}    | ${false} | ${true}
    ${'flanCode'} | ${true}  | ${false}
    ${'fval1'}  | ${true}  | ${true}
    ${'fvj1'}   | ${true}  | ${true}
    ${'json'}   | ${true}  | ${true}
    ${'jsonc'}  | ${true}  | ${true}
    ${'string'} | ${true}  | ${false}
  `('`$name` has `read` iff it reads, and `write` iff it writes', ({ name, read, write }) => {
    const format = getter(name);

    expect(typeof format._model_read === 'function').toBe(read);
    expect(typeof format._model_parse === 'function').toBe(read);
    expect(typeof format._model_write === 'function').toBe(write);
    expect(format.parser === null)
      .toBe(!read || ['flanCode', 'string'].includes(name));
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
        parse('fval1', new FabricString('7.')));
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
      ${'fval1'} | ${''}          | ${null}       | ${'text:1:1: Expected a value; found none.'}
      ${'fval1'} | ${'1 2'}       | ${null}       | ${'text:1:3: Unexpected token `2` after the value.'}
      ${'fval1'} | ${'[1'}        | ${'conf'}     | ${'conf:1:3: Expected `,` or `]`.'}
      ${'json'}  | ${'[1,'}       | ${null}       | ${'text:1:4: Expected a value.'}
      ${'flanCode'} | ${'x + ]'}  | ${null}       | ${'text:1:5: Unmatched `]`.'}
    `('a malformed text in `$name` is a syntax error located in it: $message', ({ name, text, path, message }) => {
      expect(() => parse(name, new FabricString(text), path))
        .toThrow(FabrivalSyntaxError);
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
        FabrivalRuntimeError.methodArgType(
          'parse', 1, ['string', 'blob'], 'int'));
    });

    test('a `path` which is not a `string` is an error', () => {
      const keywords = new Map([['path', new FabricSymbol('p')]]);

      expect(() => getter('fval1')._model_parse(
        new FabricString('1'), keywords)).toThrow(
        FabrivalRuntimeError.optionType(
          'path', ['string'], 'symbol', 'keyword'));
    });
  });
});
