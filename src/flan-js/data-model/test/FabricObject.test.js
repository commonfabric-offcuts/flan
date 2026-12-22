import {
  FabricArray, FabricClass, FabricFunction, FabricInt, FabricIota,
  FabricObject, FabricString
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

  test('throws an error for a value which is not an object', () => {
    const error = errorOf(
      () => FabricObject.callerForArg('map', 1, new FabricString('f')));

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toBe('Argument 1 of `.map()` must be a value which'
      + ' can be called; got a value of class `String`.');
    expect(error.problem.name).toBe('ArgWrongValue');
  });

  test('throws an error for an object which cannot be called',
    () => {
      const error = errorOf(() => FabricObject.callerForArg('forEach', 2,
        new Inert(new FabricIota(-5n, 'thing'))));

      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message)
        .toBe('Argument 2 of `.forEach()` must be a value which can be called;'
          + ' got a value of class `Inert`.');
    });

  test('notes that the method is about to call it', () => {
    let count = 0;

    FabricObject.registerCallbackNote(() => { count++; });

    try {
      FabricObject.callerForArg('map', 1,
        new Callable(new FabricIota(-5n, 'c')));
      expect(count).toBe(1);

      expect(() => FabricObject.callerForArg('map', 1, ONE)).toThrow();
      expect(count).toBe(1);
    } finally {
      FabricObject.registerCallbackNote(() => { /* None. */ });
    }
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

describe('the order of objects', () => {
  /**
   * Makes a JS class of objects of a class of the given name, which is made
   * with the given sequence number.
   *
   * @param {string} name The class's name.
   * @param {bigint} sequence The sequence number of the class's `iota`.
   * @returns {new (iota: FabricIota) => FabricObject} The JS class.
   */
  const classOf = (name, sequence) => {
    const cls = new FabricClass(
      new FabricIota(sequence, name), name, FabricClass.OBJECT);

    return class extends FabricObject {
      static CLASS_NAME = name;
      static CLASS      = cls;
    };
  };

  // Each step of the order disagrees with the one after it: `Late`'s class
  // and objects have lower sequence numbers than those of the two classes
  // named `Early`, and of those, `Again`'s class has the lower number and its
  // objects the higher ones.
  const Late  = classOf('Late', 1n);
  const Early = classOf('Early', 2n);
  const Again = classOf('Early', 0n);

  test('is by class name, then by the class\'s `iota`, then by the object\'s', () => {
    const late1  = new Late(new FabricIota(10n));
    const late2  = new Late(new FabricIota(11n));
    const early1 = new Early(new FabricIota(12n));
    const early2 = new Early(new FabricIota(13n));
    const again1 = new Again(new FabricIota(14n));
    const again2 = new Again(new FabricIota(15n));
    const sorted = [early2, late1, again2, early1, late2, again1]
      .sort((a, b) => a.compare(b));

    expect(sorted.map((obj) => obj.iota.sequence))
      .toStrictEqual([14n, 15n, 12n, 13n, 10n, 11n]);
    expect(again1.compareIntraType(late1)).toBe(-1);
    expect(late1.compareIntraType(early2)).toBe(1);
  });

  test('`classIota` is the `iota` of the object\'s class', () => {
    const obj = new Late(new FabricIota(3n));

    expect(obj.classIota).toBe(/** @type {*} */ (Late).CLASS.iota);
  });
});
