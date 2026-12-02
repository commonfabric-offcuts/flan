import {
  FabricArray, FabricFunction, FabricInt, FabricIota, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

const ONE = new FabricInt(1n);
const TWO = new FabricInt(2n);

/**
 * Makes a function of two arguments which returns its second.
 *
 * @returns {FabricFunction} The function.
 */
const second = () =>
  new FabricFunction(new FabricIota(-5n, 'second'), 2, (a_unused, b) => b);

describe('FabricFunction', () => {
  test('holds its `iota` and its arity, and has its `iota`\'s name', () => {
    const iota = new FabricIota(-5n, 'f');
    const func = new FabricFunction(iota, 0, () => ONE);

    expect(func.typeName).toBe('object');
    expect(func.name).toBe('f');
    expect(func.iota).toBe(iota);
    expect(func.arity).toBe(0);
    expect(func['_model_get iota']()).toBe(iota);
    expect(new FabricFunction(new FabricIota(3n), 0, () => ONE).name)
      .toBeNull();
    expect(func['_model_get type']().equals(new FabricSymbol('object'))).toBe(true);
    expect(Object.isFrozen(func)).toBe(true);
  });

  test('has the class `Function`', () => {
    expect(FabricFunction.CLASS_NAME).toBe('Function');
    expect(second().className).toBe('Function');
    expect(second()['_model_get class']()).toBe(FabricFunction.CLASS);
    expect(FabricFunction.CLASS.classNameString).toBe('Function');
    expect(FabricFunction.CLASS.iota.sequence).toBe(-8n);
  });

  test('`call()` passes the arguments and returns the result', () => {
    expect(second().call([ONE, TWO])).toBe(TWO);
  });

  test('the method `()` calls the function with its arguments', () => {
    expect(second()['_model_op ()'](ONE, TWO)).toBe(TWO);
  });

  test.each`
    args             | message
    ${[]}            | ${'Function `second` takes 2 arguments; got 0.'}
    ${[ONE]}         | ${'Function `second` takes 2 arguments; got 1.'}
    ${[ONE, ONE, ONE]} | ${'Function `second` takes 2 arguments; got 3.'}
  `('a call with $args.length argument(s) is a runtime error', ({ args, message }) => {
    expect(() => second().call(args)).toThrow(FabrivalRuntimeError);
    expect(() => second().call(args)).toThrow(message);
    expect(() => second()['_model_op ()'](...args)).toThrow(message);
  });

  test('the method `apply` calls the function with an array\'s elements', () => {
    expect(second()._model_apply(new FabricArray([ONE, TWO]))).toBe(TWO);
  });

  test('`apply` yields no value where the call produces none', () => {
    const func = new FabricFunction(new FabricIota(-6n, 'f'), 0, () => null);

    expect(func._model_apply(new FabricArray([]))).toBeNull();
  });

  test('`apply` leaves the count to the function', () => {
    expect(() => second()._model_apply(new FabricArray([ONE])))
      .toThrow('Function `second` takes 2 arguments; got 1.');
  });

  test('`apply` takes only an array', () => {
    const error = /** @type {FabrivalRuntimeError} */ ((() => {
      try {
        second()._model_apply(ONE);
      } catch (e) {
        return e;
      }

      return null;
    })());

    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error.message).toBe(
      'Argument 1 of `.apply()` must be a value of type `array`; got `int`.');
    expect(error.argument).toStrictEqual({ method: 'apply', index: 1 });
  });

  test.each`
    leading | holes | index
    ${1}    | ${1}  | ${1}
    ${0}    | ${2}  | ${0}
  `('`apply` rejects an array with a hole at $index', ({ leading, holes, index }) => {
    const builder = new FabricArray.Builder();

    for (let i = 0; i < leading; i++) {
      builder.addElement(ONE);
    }

    builder.addHoles(holes);
    builder.addElement(TWO);

    const array = builder.build();

    expect(() => second()._model_apply(array)).toThrow(FabrivalRuntimeError);
    expect(() => second()._model_apply(array)).toThrow(
      `Argument 1 of \`.apply()\` must not have holes; index ${index} is a`
      + ' hole.');
  });

  test('a function with no name is not named in the message', () => {
    const func = new FabricFunction(new FabricIota(4n), 1, (a) => a);

    expect(() => func.call([]))
      .toThrow('Function takes 1 argument; got 0.');
  });

  test('names one argument in the singular', () => {
    const func = new FabricFunction(new FabricIota(0n, 'one'), 1, (a) => a);

    expect(() => func.call([]))
      .toThrow('Function `one` takes 1 argument; got 0.');
  });

  test('with a rest parameter, takes at least its arity', () => {
    const func = new FabricFunction(new FabricIota(0n, 'r'), 1,
      (...args) => ((args.length === 1) ? ONE : TWO), true);

    expect(func.hasRest).toBe(true);
    expect(func.call([ONE])).toBe(ONE);
    expect(func.call([ONE, ONE, ONE])).toBe(TWO);
    expect(() => func.call([]))
      .toThrow('Function `r` takes at least 1 argument; got 0.');
  });

  test('without a rest parameter, has `hasRest` false', () => {
    expect(second().hasRest).toBe(false);
  });

  test('with one optional argument, takes its arity or one more', () => {
    const func = new FabricFunction(new FabricIota(0n, 'o'), 1,
      (...args) => ((args.length === 1) ? ONE : TWO), false, 1);

    expect(func.optionalCount).toBe(1);
    expect(func.call([ONE])).toBe(ONE);
    expect(func.call([ONE, ONE])).toBe(TWO);
    expect(() => func.call([]))
      .toThrow('Function `o` takes 1 or 2 arguments; got 0.');
    expect(() => func.call([ONE, ONE, ONE]))
      .toThrow('Function `o` takes 1 or 2 arguments; got 3.');
  });

  test('with several optional arguments, takes a range of counts', () => {
    const func = new FabricFunction(new FabricIota(0n), 0, () => ONE, false,
      3);

    expect(func.call([])).toBe(ONE);
    expect(func.call([ONE, ONE, ONE])).toBe(ONE);
    expect(() => func.call([ONE, ONE, ONE, ONE]))
      .toThrow('Function takes 0 through 3 arguments; got 4.');
  });

  test('with a rest parameter, ignores the optional count for the most', () => {
    const func = new FabricFunction(new FabricIota(0n, 'r'), 1, () => ONE,
      true, 1);

    expect(func.call([ONE, ONE, ONE, ONE])).toBe(ONE);
    expect(() => func.call([]))
      .toThrow('Function `r` takes at least 1 argument; got 0.');
  });

  test('without optional arguments, has `optionalCount` zero', () => {
    expect(second().optionalCount).toBe(0);
  });

  test('a body which returns something other than a value is an argument error', () => {
    const func = new FabricFunction(new FabricIota(0n, 'bad'), 0, /** @type {*} */ (() => 1));

    expect(() => func.call([])).toThrow(FabrivalArgumentError);
  });

  test('is equal only to itself', () => {
    const iota = new FabricIota(0n);
    const body = () => ONE;
    const func = new FabricFunction(iota, 0, body);

    expect(func.equals(func)).toBe(true);
    expect(func.equals(new FabricFunction(iota, 0, body))).toBe(false);
    expect(func.equals(iota)).toBe(false);
  });

  test('checks its arguments', () => {
    const iota = new FabricIota(0n);
    const body = () => ONE;
    const make = (/** @type {Array<*>} */ ...args) =>
      () => Reflect.construct(FabricFunction, args);

    expect(make(1, iota, 0, body)).toThrow(FabrivalArgumentError);
    expect(make('f', 0n, 0, body)).toThrow(FabrivalArgumentError);
    expect(make('f', iota, -1, body)).toThrow(FabrivalArgumentError);
    expect(make('f', iota, 1.5, body)).toThrow(FabrivalArgumentError);
    expect(make('f', iota, 0, null)).toThrow(FabrivalArgumentError);
    expect(make(iota, 0, body, 'yes')).toThrow(FabrivalArgumentError);
    expect(make(iota, 0, body, false, -1)).toThrow(FabrivalArgumentError);
    expect(make(iota, 0, body, false, 0.5)).toThrow(FabrivalArgumentError);
  });
});
