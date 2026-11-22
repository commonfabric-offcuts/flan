import {
  FabricFunction, FabricInt, FabricIota, FabricSymbol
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

  test('has the class `function`', () => {
    expect(FabricFunction.CLASS_NAME).toBe('function');
    expect(second().className).toBe('function');
    expect(second()['_model_get class']())
      .toStrictEqual(new FabricSymbol('function'));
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
  });
});
