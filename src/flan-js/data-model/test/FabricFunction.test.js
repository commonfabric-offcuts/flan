import { FabricFunction, FabricInt, FabricIota } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

const ONE = new FabricInt(1n);
const TWO = new FabricInt(2n);

/**
 * Makes a function of two arguments which returns its second.
 *
 * @returns {FabricFunction} The function.
 */
const second = () =>
  new FabricFunction(new FabricIota(-5n, 'second'), 2, ([a_unused, b]) => b);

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
    expect(Object.isFrozen(func)).toBe(true);
  });

  test('has the class `Function`', () => {
    expect(FabricFunction.CLASS_NAME).toBe('Function');
    expect(second().className).toBe('Function');
    expect(second()['_model_get class']()).toBe(FabricFunction.CLASS);
    expect(FabricFunction.CLASS.classNameString).toBe('Function');
    expect(FabricFunction.CLASS.iota.sequence).toBeLessThan(0n);
  });

  test('`call()` passes the arguments and returns the result', () => {
    expect(second().call([ONE, TWO])).toBe(TWO);
  });

  test('the method `()` calls the function with its arguments', () => {
    expect(second()['_model_op ()']([ONE, TWO])).toBe(TWO);
  });

  test.each`
    args             | message
    ${[]}            | ${'Function `second` takes 2 arguments; got 0.'}
    ${[ONE]}         | ${'Function `second` takes 2 arguments; got 1.'}
    ${[ONE, ONE, ONE]} | ${'Function `second` takes 2 arguments; got 3.'}
  `('a call with $args.length argument(s) is a runtime error', ({ args, message }) => {
    expect(() => second().call(args)).toThrow(FlanRuntimeError);
    expect(() => second().call(args)).toThrow(message);
    expect(() => second()['_model_op ()'](args)).toThrow(message);
  });

  test('has no method `apply`', () => {
    expect('_model_apply' in second()).toBe(false);
  });

  test('a function with no name is not named in the message', () => {
    const func = new FabricFunction(new FabricIota(4n), 1, ([a]) => a);

    expect(() => func.call([]))
      .toThrow('Function takes 1 argument; got 0.');
  });

  test('names one argument in the singular', () => {
    const func = new FabricFunction(new FabricIota(0n, 'one'), 1, ([a]) => a);

    expect(() => func.call([]))
      .toThrow('Function `one` takes 1 argument; got 0.');
  });

  test('with a rest argument, takes at least its arity', () => {
    const func = new FabricFunction(new FabricIota(0n, 'r'), 1,
      (args) => ((args.length === 1) ? ONE : TWO), true);

    expect(func.hasRest).toBe(true);
    expect(func.call([ONE])).toBe(ONE);
    expect(func.call([ONE, ONE, ONE])).toBe(TWO);
    expect(() => func.call([]))
      .toThrow('Function `r` takes at least 1 argument; got 0.');
  });

  test('without a rest argument, has `hasRest` false', () => {
    expect(second().hasRest).toBe(false);
  });

  test('with one optional argument, takes its arity or one more', () => {
    const func = new FabricFunction(new FabricIota(0n, 'o'), 1,
      (args) => ((args.length === 1) ? ONE : TWO), false, 1);

    expect(func.optCount).toBe(1);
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

  test('with a rest argument, ignores the optional count for the most', () => {
    const func = new FabricFunction(new FabricIota(0n, 'r'), 1, () => ONE,
      true, 1);

    expect(func.call([ONE, ONE, ONE, ONE])).toBe(ONE);
    expect(() => func.call([]))
      .toThrow('Function `r` takes at least 1 argument; got 0.');
  });

  test('without optional arguments, has `optCount` zero', () => {
    expect(second().optCount).toBe(0);
  });

  test('a body which returns something other than a value is an argument error', () => {
    const func = new FabricFunction(new FabricIota(0n, 'bad'), 0, /** @type {*} */ (() => 1));

    expect(() => func.call([])).toThrow(FlanArgError);
  });

  test('is equal only to itself', () => {
    const iota = new FabricIota(0n);
    const body = () => ONE;
    const func = new FabricFunction(iota, 0, body);

    expect(func.equals(func)).toBe(true);
    expect(func.equals(new FabricFunction(iota, 0, body))).toBe(false);
    expect(func.equals(iota)).toBe(false);
  });

  test('gives its body all the arguments as one array, however many', () => {
    const got  = [];
    const func = new FabricFunction(new FabricIota(0n, 'f'), 0,
      (args, keywords) => {
        got.push([args.length, keywords]);
        return null;
      }, true);
    const many = new Array(1000000).fill(ONE);

    expect(func.call(many)).toBeNull();
    expect(func['_model_op ()'](many)).toBeNull();
    expect(got).toStrictEqual([[1000000, null], [1000000, null]]);
  });

  test('checks its arguments', () => {
    const iota = new FabricIota(0n);
    const body = () => ONE;
    const make = (/** @type {Array<*>} */ ...args) =>
      () => Reflect.construct(FabricFunction, args);

    expect(make(1, iota, 0, body)).toThrow(FlanArgError);
    expect(make('f', 0n, 0, body)).toThrow(FlanArgError);
    expect(make('f', iota, -1, body)).toThrow(FlanArgError);
    expect(make('f', iota, 1.5, body)).toThrow(FlanArgError);
    expect(make('f', iota, 0, null)).toThrow(FlanArgError);
    expect(make(iota, 0, body, 'yes')).toThrow(FlanArgError);
    expect(make(iota, 0, body, false, -1)).toThrow(FlanArgError);
    expect(make(iota, 0, body, false, 0.5)).toThrow(FlanArgError);
  });
});
