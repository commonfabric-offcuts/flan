import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricBlob, FabricInt, FabricIota, FabricObject,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FabricDataFormats, FabricOutputStream } from '@this/std-core';
import { PrintFormat, PrintTextStyle } from '@this/std-print';

/**
 * Gets a data format by name.
 *
 * @param {string} name The name.
 * @returns {*} The format.
 */
const dataFormat = (name) => FabricDataFormats.forNameElseNull(name);

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Makes a stream whose print sink records what it is asked to print.
 *
 * @returns {{ stream: FabricOutputStream, calls: Array<Array<*>> }} The
 *   stream and the record.
 */
const recording = () => {
  const calls  = [];
  const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), {
    printStr:   (text, style) => calls.push(
      (style === null) ? ['str', text] : ['str', text, style]),
    printValue: (value, format) => calls.push(['value', value, format])
  });

  return { stream, calls };
};

describe('FabricOutputStream', () => {
  test('is an object: it has the type `object`, and an `iota` and its name', () => {
    const iota   = new FabricIota(-7n, 'out');
    const stream = new FabricOutputStream(iota, QUIET_SINK);

    expect(stream).toBeInstanceOf(FabricObject);
    expect(stream.typeName).toBe('object');
    expect(stream.name).toBe('out');
    expect(stream.iota).toBe(iota);
    expect(stream['_model_get iota']()).toBe(iota);
    expect(stream['_model_get type']().equals(new FabricSymbol('object')))
      .toBe(true);
    expect(stream['_model_get name']).toBeUndefined();
    expect(Object.isFrozen(stream)).toBe(true);
    expect(BaseFabricValue.classForTypeName('object')).toBe(FabricObject);
  });

  test('has the class `OutputStream`', () => {
    const stream =
      new FabricOutputStream(new FabricIota(-7n, 'out'), QUIET_SINK);

    expect(FabricOutputStream.CLASS_NAME).toBe('OutputStream');
    expect(stream.className).toBe('OutputStream');
    expect(stream['_model_get class']()).toBe(FabricOutputStream.CLASS);
    expect(FabricOutputStream.CLASS.iota.sequence).toBe(-9n);
  });

  test('a subclass which names no class cannot be instantiated', () => {
    /** A kind of object which does not say what it is. */
    class Nameless extends FabricObject {
      // @emptyBlock
    }

    expect(FabricObject.CLASS_NAME).toBeNull();
    expect(() => new Nameless(new FabricIota(1n)))
      .toThrow(FabrivalArgumentError);
  });

  test('is equal only to itself', () => {
    const iota = new FabricIota(-7n);
    const one  = new FabricOutputStream(iota, QUIET_SINK);
    const two  = new FabricOutputStream(iota, QUIET_SINK);

    expect(one.equals(one)).toBe(true);
    expect(one.equals(two)).toBe(false);
    expect(one.equals(iota)).toBe(false);
  });

  test('checks its arguments', () => {
    const iota = new FabricIota(-7n);

    // @ts-expect-error: a bigint for an `iota`, on purpose
    expect(() => new FabricOutputStream(-7n, QUIET_SINK))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a print sink, on purpose
    expect(() => new FabricOutputStream(iota, null))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: an empty object for a print sink, on purpose
    expect(() => new FabricOutputStream(iota, {}))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a print sink with no `printValue`, on purpose
    expect(() => new FabricOutputStream(iota, { printStr: () => null }))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricObject(iota))
      .toThrow(FabrivalArgumentError);
  });

  test('`printStr` passes the string\'s content on and produces `void`', () => {
    const { stream, calls } = recording();

    expect(stream._model_printStr(new FabricString('a "b"\n'))).toBeNull();
    expect(stream._model_printStr(new FabricString(''))).toBeNull();
    expect(stream._model_printStr(new FabricString('\u{1f600}'))).toBeNull();
    expect(calls).toStrictEqual([
      ['str', 'a "b"\n'], ['str', ''], ['str', '\u{1f600}']
    ]);
  });

  test('`printStr` takes only a string, and one with no unpaired surrogate', () => {
    const { stream, calls } = recording();

    expect(() => stream._model_printStr(new FabricInt(1n))).toThrow(
      'Argument 1 of `.printStr()` must be a value of type `string`; got `int`.');
    expect(() => stream._model_printStr(new FabricString('a\ud800b')))
      .toThrow('Cannot print a string with an unpaired surrogate.');
    expect(() => stream._model_printStr(new FabricString('\udc00')))
      .toThrow(FabrivalRuntimeError);
    expect(calls).toStrictEqual([]);
  });

  test('a data format\'s `write` passes the value on with its format', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);

    expect(dataFormat('debug')._model_write(stream, value)).toBeNull();
    expect(calls).toStrictEqual([['value', value, PrintFormat.DEFAULT]]);
    expect(dataFormat('fval1')._model_write(stream, value)).toBeNull();
    expect(calls[1][2].format).toBe('fval1');
    expect(calls[1][2].indented).toBe(true);
  });

  test('a data format\'s `write` reads its options', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);
    const options           = Fval1Parser.parseOne('{ layout: @compact }');

    expect(dataFormat('json')._model_write(stream, value, options)).toBeNull();
    expect(calls[0][2].format).toBe('json');
    expect(calls[0][2].indented).toBe(false);
    expect(dataFormat('debug')._model_write(
      stream, value, Fval1Parser.parseOne('{}'))).toBeNull();
    expect(calls[1][2].format).toBe('debug');
    expect(calls[1][2].indented).toBe(true);
  });

  test('a data format\'s `write` refuses arguments which are not as needed', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);
    const debug             = dataFormat('debug');

    expect(() => debug._model_write(stream, value, new FabricSymbol('json')))
      .toThrow('Argument 3 of `.write()` must be a value of type '
        + '`record`; got `symbol`.');
    expect(() => debug._model_write(
      stream, value, Fval1Parser.parseOne('{ format: @json }')))
      .toThrow('Unknown print option: `format`.');
    expect(() => debug._model_write(value, value))
      .toThrow('Argument 1 of `.write()` must be an object of class '
        + '`OutputStream`; got a value of type `int`.');
    expect(calls).toStrictEqual([]);
  });

  test('has no model method `printValue`', () => {
    expect(/** @type {*} */ (FabricOutputStream.prototype)._model_printValue)
      .toBeUndefined();
  });

  test('each method declares one optional argument', () => {
    const { stream } = recording();

    expect(dataFormat('debug')._model_write).toHaveLength(2);
    expect(BaseFabricValue.optionalArgumentsOf(dataFormat('debug')._model_write))
      .toBe(1);
    expect(stream._model_printStr).toHaveLength(1);
    expect(BaseFabricValue.optionalArgumentsOf(stream._model_printStr))
      .toBe(1);
  });

  test('`printStr` passes a style on, or `null` for none', () => {
    const calls  = [];
    const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), {
      printStr:   (text, style) => calls.push([text, style]),
      printValue: () => null
    });
    const parse  = (text) => Fval1Parser.parseOne(text);

    stream._model_printStr(new FabricString('a'));
    stream._model_printStr(new FabricString('b'), parse('{}'));
    stream._model_printStr(new FabricString('c'),
      parse('{ style: { bold: true } }'));

    expect(calls.slice(0, 2)).toStrictEqual([['a', null], ['b', null]]);
    expect(calls[2][0]).toBe('c');
    expect(calls[2][1]).toBeInstanceOf(PrintTextStyle);
    expect(calls[2][1].style.typeName).toBe('record');
    expect(() => stream._model_printStr(new FabricString('e'),
      new FabricInt(1n))).toThrow(
      'Argument 2 of `.printStr()` must be a value of type `record`; got `int`.');
    expect(() => stream._model_printStr(new FabricString('e'),
      parse('{ color: @rgb }')))
      .toThrow('Unknown print option: `color`.');
    expect(calls).toHaveLength(3);
  });

  test('`writeBytes` passes the bytes to the print sink as they are', () => {
    const written = [];
    const stream  = new FabricOutputStream(new FabricIota(-7n, 'out'), {
      ...QUIET_SINK,
      writeBytes: (bytes) => written.push([...bytes])
    });

    expect(stream._model_writeBytes(
      new FabricBlob(Uint8Array.of(0xff, 0, 0x41)))).toBeNull();
    expect(written).toStrictEqual([[0xff, 0, 0x41]]);
  });

  test('`writeBytes` to a print sink with no way to take bytes goes as text, which must be UTF-8', () => {
    const { stream, calls } = recording();

    stream._model_writeBytes(new FabricBlob(Uint8Array.of(0x68, 0x69)));
    expect(calls).toStrictEqual([['str', 'hi']]);
    expect(() => stream._model_writeBytes(
      new FabricBlob(Uint8Array.of(0xff)))).toThrow();
  });

  test('`writeBytes` takes only a `blob`', () => {
    const { stream } = recording();

    expect(() => stream._model_writeBytes(new FabricString('x')))
      .toThrow(new FabrivalRuntimeError(
        'Argument 1 of `.writeBytes()` must be a value of type `blob`;'
        + ' got `string`.'));
  });

  test('`close` closes the print sink once, and after it every write is an error', () => {
    let   closes = 0;
    const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), {
      ...QUIET_SINK,
      writeBytes: () => null,
      close:      () => { closes++; }
    });
    const closed =
      new FabrivalRuntimeError('Cannot write to `out`: it is closed.');

    expect(stream.closed).toBe(false);
    expect(stream._model_close()).toBeNull();
    expect(stream._model_close()).toBeNull();
    expect(stream.closed).toBe(true);
    expect(closes).toBe(1);
    expect(() => stream._model_printStr(new FabricString('x')))
      .toThrow(closed);
    expect(() => dataFormat('debug')._model_write(stream, new FabricInt(1n)))
      .toThrow(closed);
    expect(() => stream._model_writeBytes(new FabricBlob(Uint8Array.of(1))))
      .toThrow(closed);
  });

  test('`close` of a stream with no name, or a print sink with no `close`, is fine', () => {
    const stream = new FabricOutputStream(new FabricIota(-7n), QUIET_SINK);

    stream._model_close();
    expect(() => stream._model_printStr(new FabricString('x')))
      .toThrow(new FabrivalRuntimeError(
        'Cannot write to an output stream: it is closed.'));
  });
});
