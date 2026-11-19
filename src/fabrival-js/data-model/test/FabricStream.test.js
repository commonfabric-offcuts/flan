import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricInt, FabricIota, FabricObject, FabricStream,
  FabricString, FabricSymbol, PrintFormat, PrintTextStyle
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/**
 * Makes a stream whose port records what it is asked to print.
 *
 * @returns {{ stream: FabricStream, calls: Array<Array<*>> }} The stream and
 *   the record.
 */
const recording = () => {
  const calls  = [];
  const stream = new FabricStream('out', new FabricIota(-7n), {
    printStr:   (text, style) => calls.push(
      (style === null) ? ['str', text] : ['str', text, style]),
    printValue: (value, format) => calls.push(['value', value, format])
  });

  return { stream, calls };
};

describe('FabricStream', () => {
  test('is an object: it has the type `object`, a name, and an `iota`', () => {
    const iota   = new FabricIota(-7n);
    const stream = new FabricStream('out', iota, null);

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

  test('is equal only to itself', () => {
    const iota = new FabricIota(-7n);
    const one  = new FabricStream('out', iota, null);
    const two  = new FabricStream('out', iota, null);

    expect(one.equals(one)).toBe(true);
    expect(one.equals(two)).toBe(false);
    expect(one.equals(iota)).toBe(false);
  });

  test('checks its arguments', () => {
    const iota = new FabricIota(-7n);

    expect(() => new FabricStream(1, iota, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricStream('out', -7n, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricStream('out', iota, {}))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricStream('out', iota, { printStr: () => null }))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricObject('thing', iota))
      .toThrow(FabrivalArgumentError);
  });

  test('`printStr` passes the string\'s content on and produces no value', () => {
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

  test('`printValue` passes the value on with the default format', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);

    expect(stream._model_printValue(value)).toBeNull();
    expect(calls).toStrictEqual([['value', value, PrintFormat.DEFAULT]]);
  });

  test('`printValue` reads its options', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);
    const options           =
      Fval1Parser.parseOne('{ format: @json, layout: @compact }');

    expect(stream._model_printValue(value, options)).toBeNull();
    expect(calls[0][2].format).toBe('json');
    expect(calls[0][2].indented).toBe(false);
    expect(stream._model_printValue(value, Fval1Parser.parseOne('{}')))
      .toBeNull();
    expect(calls[1][2].format).toBe('debug');
    expect(calls[1][2].indented).toBe(true);
  });

  test('`printValue` refuses options which are not a record or not valid', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);

    expect(() => stream._model_printValue(value, new FabricSymbol('json')))
      .toThrow('Argument 2 of `.printValue()` must be a value of type '
        + '`record`; got `symbol`.');
    expect(() => stream._model_printValue(
      value, Fval1Parser.parseOne('{ format: @yaml }')))
      .toThrow('Unknown print format: `yaml`.');
    expect(calls).toStrictEqual([]);
  });

  test('each method declares one optional argument', () => {
    const { stream } = recording();

    expect(stream._model_printValue).toHaveLength(1);
    expect(BaseFabricValue.optionalArgumentsOf(stream._model_printValue))
      .toBe(1);
    expect(stream._model_printStr).toHaveLength(1);
    expect(BaseFabricValue.optionalArgumentsOf(stream._model_printStr))
      .toBe(1);
  });

  test('`printStr` passes a style on, or `null` for none', () => {
    const calls  = [];
    const stream = new FabricStream('out', new FabricIota(-7n), {
      printStr:   (text, style) => calls.push([text, style]),
      printValue: () => null
    });
    const parse  = (text) => Fval1Parser.parseOne(text);

    stream._model_printStr(new FabricString('a'));
    stream._model_printStr(new FabricString('b'), parse('{}'));
    stream._model_printStr(new FabricString('c'), parse('{ color: @none }'));
    stream._model_printStr(new FabricString('d'),
      parse('{ color: @rgb, style: { bold: true } }'));

    expect(calls.slice(0, 3))
      .toStrictEqual([['a', null], ['b', null], ['c', null]]);
    expect(calls[3][0]).toBe('d');
    expect(calls[3][1]).toBeInstanceOf(PrintTextStyle);
    expect(calls[3][1].depth).toBe('rgb');
    expect(calls[3][1].style.typeName).toBe('record');
    expect(() => stream._model_printStr(new FabricString('e'),
      new FabricInt(1n))).toThrow(
      'Argument 2 of `.printStr()` must be a value of type `record`; got `int`.');
    expect(() => stream._model_printStr(new FabricString('e'),
      parse('{ color: @rgb }')))
      .toThrow('Cannot use the print option `color` without `style`.');
    expect(calls).toHaveLength(4);
  });

  test('a stream with no port cannot be printed to', () => {
    const stream = new FabricStream('out', new FabricIota(-7n), null);

    expect(() => stream._model_printStr(new FabricString('a')))
      .toThrow('Cannot print to `out`: this context has no such stream.');
    expect(() => stream._model_printValue(new FabricInt(1n)))
      .toThrow('Cannot print to `out`: this context has no such stream.');
  });
});
