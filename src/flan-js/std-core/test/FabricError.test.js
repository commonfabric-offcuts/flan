import {
  FabricArray, FabricFunction, FabricInt, FabricIota, FabricPickle,
  FabricRecord, FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricError, FabricErrors } from '@this/std-core';

/**
 * Makes a pickle.
 *
 * @param {string} tag The tag.
 * @param {Array<[string, *]>} fields The payload's fields.
 * @returns {FabricPickle} The pickle.
 */
const pickle = (tag, fields) =>
  new FabricPickle(new FabricSymbol(tag), new FabricRecord(fields));

const SLICE_PROBLEM = pickle('core.problem.SliceEndBeforeStart@1',
  [['start', new FabricInt(3n)], ['end', new FabricInt(1n)]]);

const iotas = new IotaFactory();

describe('FabricError', () => {
  test('carries its problem, cause, and class', () => {
    const cause = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);
    const error = new FabricError(iotas.makeIota(),
      pickle('my.Oops@1', []), cause, []);

    expect(error.problem).toBe(error['_model_get problem']());
    expect(error.cause).toBe(cause);
    expect(error['_model_get cause']()).toBe(cause);
    expect(cause.cause).toBeNull();
    expect(error.className).toBe('Error');
    expect(error['_model_get class']()).toBe(FabricError.CLASS);
  });

  test('makes its stack from raw frames once, on first read', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, [
      { span: { path: 'p', start: 3, length: 2 }, name: 'f' },
      { span: { start: 9 }, name: null }
    ]);
    const stack = error.stack;

    expect(stack).toBeInstanceOf(FabricArray);
    expect(error.stack).toBe(stack);
    expect(stack.length).toBe(2);

    const first = /** @type {FabricRecord} */ (stack.getElseNull(0));

    expect(first.getElseNull('name')).toEqual(new FabricSymbol('f'));
    expect(first.getElseNull('span')).toEqual(new FabricRecord([
      ['length', new FabricInt(2n)], ['path', FabricString.from('p')],
      ['start', new FabricInt(3n)]
    ]));
    expect(/** @type {FabricRecord} */ (stack.getElseNull(1))
      .getElseNull('name')).toBeNull();
  });

  test('keeps a stack given as a value', () => {
    const given = new FabricArray([]);
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, given);

    expect(error.stack).toBe(given);
  });

  test('has one carrier, with its message and first frame\'s span', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
      [{ span: { path: 'p', start: 3, length: 2 }, name: null }]);
    const carrier = error.carrier;

    expect(carrier).toBeInstanceOf(FlanRuntimeError);
    expect(error.carrier).toBe(carrier);
    expect(carrier.value).toBe(error);
    expect(carrier.catalogMessage).toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(carrier.span).toEqual({ path: 'p', start: 3, length: 2 });
  });

  test('takes its carrier\'s span from a stack given as a value', () => {
    const given = new FabricArray([new FabricRecord([
      ['span', new FabricRecord([['start', new FabricInt(4n)]])]
    ])]);
    const error = new FabricError(iotas.makeIota(),
      pickle('my.Oops@1', []), null, given);

    expect(error.carrier.span).toEqual({ start: 4 });
  });

  test('rejects a problem which is not a pickle, and a bad cause', () => {
    // @ts-expect-error: Deliberately not a pickle.
    expect(() => new FabricError(iotas.makeIota(), 1, null, []))
      .toThrow(FlanArgError);
    expect(() => new FabricError(iotas.makeIota(), SLICE_PROBLEM,
      // @ts-expect-error: Deliberately not an error.
      SLICE_PROBLEM, [])).toThrow(FlanArgError);
  });

  describe('messageOf()', () => {
    test('renders a system problem from the catalog', () => {
      expect(FabricError.messageOf(SLICE_PROBLEM))
        .toBe('Slice end must not be less than its start (`3`); got `1`.');
    });

    test('renders any other pickle in compact `debug` form', () => {
      expect(FabricError.messageOf(
        pickle('my.Oops@1', [['x', new FabricInt(1n)]])))
        .toBe('#my.Oops@1{x:1}');
    });

    test('renders a system problem with a span fact from the catalog', () => {
      const span = new FabricRecord([['path', FabricString.from('p')],
        ['start', new FabricInt(3n)]]);

      expect(FabricError.messageOf(pickle('core.problem.UnboundVariable@1',
        [['reference', FabricString.from('x')], ['span', span]])))
        .toBe('Unbound variable: `x`.');
      expect(FabricError.messageOf(pickle('core.problem.UnboundVariable@1',
        [['reference', FabricString.from('x')], ['span', new FabricInt(1n)]])))
        .toBe('#core.problem.UnboundVariable@1{reference:"x",span:1}');
    });

    test('renders a system problem missing a fact in `debug` form', () => {
      expect(FabricError.messageOf(pickle('core.problem.SliceEndBeforeStart@1',
        [['start', new FabricInt(3n)]])))
        .toBe('#core.problem.SliceEndBeforeStart@1{start:3}');
    });
  });
});

describe('spans as values', () => {
  test('makes a span a record, each field absent where the span has none', () => {
    const value = FabricError.spanValueOf({ path: 'p', start: 3, length: 4 });

    expect(value).toStrictEqual(new FabricRecord([
      ['length', new FabricInt(4n)], ['path', FabricString.from('p')],
      ['start', new FabricInt(3n)]
    ]));
    expect(FabricError.spanValueOf({ start: 1 }))
      .toStrictEqual(new FabricRecord([['start', new FabricInt(1n)]]));
  });

  test('gets a span back from its value, leaving out a malformed field', () => {
    expect(FabricError.spanOfValue(
      FabricError.spanValueOf({ path: 'p', start: 3, length: 4 })))
      .toEqual({ path: 'p', start: 3, length: 4 });
    expect(FabricError.spanOfValue(new FabricRecord([
      ['start', new FabricInt(-1n)], ['path', new FabricInt(1n)],
      ['length', new FabricInt(2n)]
    ]))).toEqual({ length: 2 });
  });
});

describe('FabricErrors', () => {
  const functionOf = (/** @type {string} */ name) =>
    /** @type {FabricFunction} */ (FabricErrors.RECORD.getElseNull(name));
  const call = (/** @type {string} */ name, ...args) =>
    /** @type {*} */ (functionOf(name).call(args));

  test('holds `messageOf` and `locationOf`, with their numbers', () => {
    expect([...FabricErrors.RECORD.keys()])
      .toEqual(['locationOf', 'messageOf']);
    expect(/** @type {FabricIota} */
      (functionOf('messageOf')['_model_get iota']()).sequence).toBe(-23n);
    expect(/** @type {FabricIota} */
      (functionOf('locationOf')['_model_get iota']()).sequence).toBe(-24n);
  });

  test('`messageOf()` renders a problem, or an error\'s', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);

    expect(call('messageOf', SLICE_PROBLEM).value)
      .toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(call('messageOf', error).value)
      .toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(() => call('messageOf', new FabricInt(1n)))
      .toThrow(/Argument 1 of `messageOf\(\)` must be/);
  });

  test('`locationOf()` renders a span', () => {
    const span = new FabricRecord([['path', FabricString.from('p')],
      ['start', new FabricInt(2n)], ['length', new FabricInt(2n)]]);

    expect(call('locationOf', span).value).toBe('p@2+2');
    expect(call('locationOf', span, FabricString.from('a\nbcd')).value)
      .toBe('p:2:1-2');
    expect(call('locationOf', new FabricRecord([]))).toBeNull();
    expect(() => call('locationOf', span, new FabricInt(1n)))
      .toThrow(/Argument 2 of `locationOf\(\)` must be/);
  });
});
