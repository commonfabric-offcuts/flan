import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricBlob, FabricBoolean, FabricInt, FabricIota,
  FabricObject, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricDataFormats } from '@this/std-builtins';
import { FabricOutputStream } from '@this/std-core';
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
    expect(stream.className).toBe('OutputStream');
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
    expect(FabricOutputStream.CLASS.iota.sequence).toBeLessThan(0n);
  });

  test('a subclass which names no class cannot be instantiated', () => {
    /** A kind of object which does not say what it is. */
    class Nameless extends FabricObject {
      // @emptyBlock
    }

    expect(FabricObject.CLASS_NAME).toBeNull();
    expect(() => new Nameless(new FabricIota(1n)))
      .toThrow(FlanArgError);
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
      .toThrow(FlanArgError);
    // @ts-expect-error: `null` for a print sink, on purpose
    expect(() => new FabricOutputStream(iota, null))
      .toThrow(FlanArgError);
    // @ts-expect-error: an empty object for a print sink, on purpose
    expect(() => new FabricOutputStream(iota, {}))
      .toThrow(FlanArgError);
    // @ts-expect-error: a print sink with no `printValue`, on purpose
    expect(() => new FabricOutputStream(iota, { printStr: () => null }))
      .toThrow(FlanArgError);
    expect(() => new FabricObject(iota))
      .toThrow(FlanArgError);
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
      'Argument 1 of `.printStr()` must be a `String`; got a value of class `Int`.');
    expect(() => stream._model_printStr(new FabricString('a\ud800b')))
      .toThrow('Cannot print a string with an unpaired surrogate.');
    expect(() => stream._model_printStr(new FabricString('\udc00')))
      .toThrow(FlanRuntimeError);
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

  test('a data format\'s `write` reads its keyword arguments', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);
    const keywords          = new Map([['layout', new FabricSymbol('compact')]]);

    expect(dataFormat('json')._model_write(stream, value, keywords)).toBeNull();
    expect(calls[0][2].format).toBe('json');
    expect(calls[0][2].indented).toBe(false);
    expect(dataFormat('debug')._model_write(
      stream, value, new Map())).toBeNull();
    expect(calls[1][2].format).toBe('debug');
    expect(calls[1][2].indented).toBe(true);
  });

  test('a data format\'s `write` refuses arguments which are not as needed', () => {
    const { stream, calls } = recording();
    const value             = new FabricInt(1n);
    const debug             = dataFormat('debug');

    expect(() => debug._model_write(
      stream, value, new Map([['layout', new FabricInt(1n)]])))
      .toThrow('Keyword argument `layout` must be a `Symbol`; got a value of '
        + 'class `Int`.');
    expect(() => debug._model_write(value, value))
      .toThrow('Argument 1 of `.write()` must be an `OutputStream`; got a '
        + 'value of class `Int`.');
    expect(calls).toStrictEqual([]);
  });

  test('has no model method `printValue`', () => {
    expect(/** @type {*} */ (FabricOutputStream.prototype)._model_printValue)
      .toBeUndefined();
  });

  test('each method declares the keyword arguments it takes', () => {
    const { stream } = recording();

    expect(dataFormat('debug')._model_write).toHaveLength(2);
    expect(BaseFabricValue.optArgsOf(dataFormat('debug')._model_write))
      .toBe(0);
    expect(BaseFabricValue.keywordArgsOf(dataFormat('debug')._model_write))
      .toStrictEqual(
        ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
          'width', 'maxDepth', 'maxItems', 'maxLength', 'maxText',
          'maxLines']);
    expect(BaseFabricValue.keywordArgsOf(dataFormat('fval1')._model_write))
      .not.toContain('maxDepth');
    expect(stream._model_printStr).toHaveLength(1);
    expect(BaseFabricValue.keywordArgsOf(stream._model_printStr))
      .toStrictEqual(['style']);
  });

  test('`printStr` passes a style on, or `null` for none', () => {
    const calls  = [];
    const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), {
      printStr:   (text, style) => calls.push([text, style]),
      printValue: () => null
    });
    const parse  = (text) => Fval1Parser.parseOne(text);

    stream._model_printStr(new FabricString('a'));
    stream._model_printStr(new FabricString('b'), new Map());
    stream._model_printStr(new FabricString('c'),
      new Map([['style', parse('{ bold: true }')]]));

    expect(calls.slice(0, 2)).toStrictEqual([['a', null], ['b', null]]);
    expect(calls[2][0]).toBe('c');
    expect(calls[2][1]).toBeInstanceOf(PrintTextStyle);
    expect(calls[2][1].style.typeName).toBe('record');
    expect(() => stream._model_printStr(new FabricString('e'),
      new Map([['style', new FabricInt(1n)]]))).toThrow(
      'Keyword argument `style` must be a `Record`; got a value of class `Int`.');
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
      .toThrow(new FlanRuntimeError(
        'Argument 1 of `.writeBytes()` must be a `Blob`; got a value of'
        + ' class `String`.'));
  });

  test('`close` closes the print sink once, and after it every write is an error', () => {
    let   closes = 0;
    const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), {
      ...QUIET_SINK,
      writeBytes: () => null,
      close:      () => { closes++; }
    });
    const closed =
      new FlanRuntimeError('Cannot write to `out`: it is closed.');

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

  test('is closed once its print sink comes to say it is `closed`', () => {
    let   closes = 0;
    const sink   = { ...QUIET_SINK, close: () => { closes++; }, closed: false };
    const stream = new FabricOutputStream(new FabricIota(-7n, 'out'), sink);

    expect(stream.closed).toBe(false);
    sink.closed = true;
    expect(stream.closed).toBe(true);
    expect(() => stream._model_printStr(new FabricString('x')))
      .toThrow(new FlanRuntimeError('Cannot write to `out`: it is closed.'));
    expect(stream._model_close()).toBeNull();
    expect(closes).toBe(0);
  });

  test('`close` of a stream with no name, or a print sink with no `close`, is fine', () => {
    const stream = new FabricOutputStream(new FabricIota(-7n), QUIET_SINK);

    stream._model_close();
    expect(() => stream._model_printStr(new FabricString('x')))
      .toThrow(new FlanRuntimeError(
        'Cannot write to an output stream: it is closed.'));
  });
});

describe('FabricOutputStream terminal facts', () => {
  const streamWith = (facts) => new FabricOutputStream(
    new FabricIota(-7n, 'out'), Object.freeze({ ...QUIET_SINK, ...facts }));

  test.each`
    label                                | facts                                      | isTerminal | columns
    ${'no facts'}                        | ${{}}                                      | ${false}   | ${null}
    ${'not a terminal'}                  | ${{ isTerminal: false, columns: null }}    | ${false}   | ${null}
    ${'a terminal of known width'}       | ${{ isTerminal: true, columns: 80 }}       | ${true}    | ${80}
    ${'a terminal of unknown width'}     | ${{ isTerminal: true, columns: null }}     | ${true}    | ${null}
    ${'a width but not a terminal'}      | ${{ isTerminal: false, columns: 80 }}      | ${false}   | ${null}
    ${'a non-boolean `isTerminal`'}      | ${{ isTerminal: 1, columns: 80 }}          | ${false}   | ${null}
  `('gives $label as `isTerminal` $isTerminal, `columns` $columns', ({ facts, isTerminal, columns }) => {
    const stream = streamWith(facts);
    const gotIs  = stream['_model_get isTerminal']();
    const gotCol = stream['_model_get columns']();

    expect(gotIs).toBe(isTerminal ? FabricBoolean.TRUE : FabricBoolean.FALSE);

    if (columns === null) {
      expect(gotCol).toBeNull();
    } else {
      expect(gotCol?.equals(FabricInt.from(columns))).toBe(true);
    }
  });

  test('reads the facts on a closed stream too', () => {
    const stream = streamWith({ isTerminal: true, columns: 120 });

    stream._model_close();
    expect(stream['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);
    expect(stream['_model_get columns']()?.equals(FabricInt.from(120)))
      .toBe(true);
  });
});

describe('FabricOutputStream#remake() shared state', () => {
  test('writes in order, shares terminal facts, and closes together', () => {
    const events = [];
    let   closes = 0;
    let   width  = 80;
    const sink   = {
      printStr:   (text) => events.push(['str', text]),
      printValue: (value) => events.push(['val', value]),
      writeBytes: (bytes) => events.push(['bytes', [...bytes]]),
      close:      () => { closes++; },
      get isTerminal() { return true; },
      get columns() { return width; }
    };
    const first  = new FabricOutputStream(new FabricIota(-2n, 'stdout'), sink);
    const second = first.remake(new FabricIota(0n, 'stdout'));
    const third  = second.remake(new FabricIota(1n, 'stdout'));

    expect(second).not.toBe(first);
    expect(first.equals(second)).toBe(false);
    expect(Object.isFrozen(second)).toBe(true);
    expect(second.sink).toBe(sink);
    expect(third.sink).toBe(sink);

    first._model_printStr(new FabricString('a'));
    second._model_writeBytes(new FabricBlob(Uint8Array.of(0x62)));
    third.writeValue(new FabricInt(3n), PrintFormat.DEFAULT);
    first._model_printStr(new FabricString('d'));

    expect(events).toStrictEqual([
      ['str', 'a'], ['bytes', [0x62]], ['val', new FabricInt(3n)], ['str', 'd']
    ]);

    expect(second['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);
    expect(second['_model_get columns']()?.equals(FabricInt.from(80)))
      .toBe(true);
    width = 120;
    expect(third['_model_get columns']()?.equals(FabricInt.from(120)))
      .toBe(true);

    second.close();
    expect([first.closed, second.closed, third.closed, closes])
      .toStrictEqual([true, true, true, 1]);
    first.close();
    third.close();
    expect(closes).toBe(1);
    expect(() => first._model_printStr(new FabricString('late')))
      .toThrow('Cannot write to `stdout`: it is closed.');
    expect(third['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);
    expect(third['_model_get columns']()?.equals(FabricInt.from(120)))
      .toBe(true);
  });

  test('closes both sides when the host marks the sink closed', () => {
    let   closes = 0;
    const sink   = { ...QUIET_SINK, closed: false, close: () => { closes++; } };
    const first  = new FabricOutputStream(new FabricIota(-2n, 'stdout'), sink);
    const second = first.remake(new FabricIota(0n, 'stdout'));

    sink.closed = true;
    expect([first.closed, second.closed]).toStrictEqual([true, true]);
    expect(() => second._model_printStr(new FabricString('late')))
      .toThrow('Cannot write to `stdout`: it is closed.');
    first.close();
    second.close();
    expect(closes).toBe(0);
  });
});
