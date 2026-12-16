import {
  FabricArray, FabricFunction, FabricInt, FabricIota, FabricObject,
  FabricString
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

const ONE = new FabricInt(1n);

/**
 * An object of a class whose objects can be called, though they are not
 * functions: each call is recorded, and yields the second argument.
 */
class Callable extends FabricObject {
  /** @type {Array<ReadonlyArray<*>>} The arguments of each call. */
  #calls = [];

  //
  // Instance members
  //

  /** @returns {Array<ReadonlyArray<*>>} The arguments of each call. */
  get calls() {
    return this.#calls;
  }

  /** @override */
  callerElseNull() {
    return (args) => {
      this.#calls.push(args);
      return args[1];
    };
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Callable';
}

/** An object of a class whose objects cannot be called. */
class Inert extends FabricObject {
  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Inert';
}

/**
 * Gets the error a function throws.
 *
 * @param {() => *} fn The function.
 * @returns {*} What it throws, or `null` if it throws nothing.
 */
const errorOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }

  return null;
};

describe('callerElseNull()', () => {
  test('is `null` for an object which cannot be called', () => {
    expect(new Inert(new FabricIota(-5n, 'x')).callerElseNull()).toBeNull();
  });

  test('calls a function as a call of it does', () => {
    const func   = new FabricFunction(new FabricIota(-5n, 'f'), 1, (x) => x);
    const caller = /** @type {*} */ (func.callerElseNull());

    expect(caller([ONE])).toBe(ONE);
    expect(() => caller([])).toThrow(
      new FlanRuntimeError('Function `f` takes 1 argument; got 0.'));
  });
});

describe('callerForArg()', () => {
  test('gives what calls an object which can be called', () => {
    const obj    = new Callable(new FabricIota(-5n, 'c'));
    const caller = FabricObject.callerForArg('map', 1, obj);

    expect(caller([ONE, ONE])).toBe(ONE);
    expect(obj.calls).toStrictEqual([[ONE, ONE]]);
  });

  test('throws the error of a call of a value which is not an object', () => {
    const error = errorOf(
      () => FabricObject.callerForArg('map', 1, new FabricString('f')));

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toBe('Cannot call a value of class `String`.');
    expect(error.problem.name).toBe('NotCallable');
    expect(error.arg).toStrictEqual({ method: 'map', index: 1 });
  });

  test('throws the error of a call of an object which cannot be called',
    () => {
      const error = errorOf(() => FabricObject.callerForArg('forEach', 2,
        new Inert(new FabricIota(-5n, 'thing'))));

      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message)
        .toBe('Cannot call `thing`: it has no method `op ()`.');
      expect(error.arg).toStrictEqual({ method: 'forEach', index: 2 });
    });

  test('lets a built-in method call any object which can be called', () => {
    const obj   = new Callable(new FabricIota(-5n, 'c'));
    const array = new FabricArray([ONE, new FabricString('a')]);

    expect(array._model_map(obj)).toBe(array);
    expect(obj.calls).toStrictEqual([
      [new FabricInt(0n), ONE], [new FabricInt(1n), new FabricString('a')]
    ]);
  });
});
