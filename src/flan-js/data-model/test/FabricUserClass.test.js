import {
  FabricBoolean, FabricClass, FabricFunction, FabricInt, FabricIota,
  FabricObject, FabricSymbol, FabricUserClass, FabricUserObject
} from '@this/data-model';
import {
  FlanArgError, FlanInternalError, FlanRuntimeError, ProblemCatalog
} from '@this/error';

/**
 * Gets the name of the problem of what a function throws.
 *
 * @param {() => *} func The function.
 * @returns {?string} The problem's name, or `null` if it throws none.
 */
const problemNameOf = (func) => {
  try {
    func();
  } catch (e) {
    return (e instanceof FlanRuntimeError) ? (e.problem?.name ?? null) : null;
  }

  return null;
};
const ONE = new FabricInt(1n);
const TWO = new FabricInt(2n);

/**
 * Makes a class whose `op new` makes an object with one slot, `x`, holding
 * the first argument, and a method `get` giving it.
 *
 * @param {Array<*>} [calls] Where to note each call of `op new`'s
 *   arguments and keywords.
 * @returns {FabricUserClass} The class.
 */
const pointClass = (calls = []) => {
  /** @type {?FabricUserClass} */
  let cls = null;

  cls = new FabricUserClass(new FabricIota(10n, 'P'), 'P', ['x'], false,
    (args, keywords) => {
      calls.push([args, keywords]);

      const obj  = new FabricUserObject(new FabricIota(11n, 'P'),
        /** @type {FabricUserClass} */ (cls));
      const slot = { value: args[0] ?? null };

      obj.setUp(new Map([['x', slot]]), new Map([['get',
        new FabricFunction(new FabricIota(12n), 0, () => slot.value)]]));
      obj.markReady();

      return obj;
    }, new FabricIota(13n, 'metaclass P'));

  return cls;
};

describe('FabricUserClass', () => {
  test('is a class under `Object`, named, with its instance variables', () => {
    const cls = pointClass();

    expect(cls).toBeInstanceOf(FabricClass);
    expect(cls.classNameString).toBe('P');
    expect(cls.superclass).toBe(FabricClass.OBJECT);
    expect(cls['_model_get name']()).toStrictEqual(new FabricSymbol('P'));
    expect(cls['_model_get class']()).toBe(cls.metaclass);
    expect(cls.metaclass.classNameString).toBe('metaclass P');
    expect(cls.metaclass.iota.sequence).toBe(13n);
    expect(cls.metaclass.superclass).toBe(FabricClass.OBJECT.metaclass);
    expect(cls.metaclass['_model_get class']()).toBe(FabricClass.CLASS);
    expect(cls.className).toBe('metaclass P');
    expect(cls.instanceVariableNames).toStrictEqual(['x']);
    expect(Object.isFrozen(cls.instanceVariableNames)).toBe(true);
    expect(cls.isFinal).toBe(false);
    expect(cls.iota.name).toBe('P');
  });

  test('`op new` calls what makes an object, with keywords split off', () => {
    const calls = [];
    const cls   = pointClass(calls);
    const kw    = new Map([['k', TWO]]);
    const obj   = cls['_model_op new'](ONE, kw);

    expect(obj).toBeInstanceOf(FabricUserObject);
    expect(calls).toStrictEqual([[[ONE], kw]]);

    cls['_model_op new'](TWO);
    expect(calls[1][0]).toStrictEqual([TWO]);
    expect(calls[1][1].size).toBe(0);
  });

  test('records `final`', () => {
    const cls = new FabricUserClass(new FabricIota(1n, 'F'), 'F', [], true,
      () => ONE, new FabricIota(2n, 'metaclass F'));

    expect(cls.isFinal).toBe(true);
  });

  /**
   * Makes a class with one static method, `m`, of its own.
   *
   * @param {string} name The class's name.
   * @param {FabricClass} [superclass] Its superclass.
   * @returns {FabricUserClass} The class.
   */
  const staticClass = (name, superclass = FabricClass.OBJECT) =>
    new FabricUserClass(new FabricIota(20n, name), name, [], false,
      () => ONE, new FabricIota(21n, `metaclass ${name}`), superclass, [],
      null, { staticMethodNames: ['m'] });

  /**
   * Makes what makes a class's part of a class: a static variable `k`,
   * holding the receiver's name, and a static method `m` giving it.
   *
   * @param {FabricUserClass} cls The class whose part it makes.
   * @returns {(receiver: FabricUserClass) => *} The maker.
   */
  const partMaker = (cls) => (receiver) => {
    const slot = { value: new FabricSymbol(receiver.classNameString) };

    return {
      cls,
      slots:   new Map([['k', slot]]),
      helpers: new Map(),
      methods: new Map([['m',
        new FabricFunction(new FabricIota(22n), 0, () => slot.value)]]),
      run:     null
    };
  };

  test('has its part, and static methods from it, once set up', () => {
    const cls   = staticClass('P');
    const parts = cls.setUp(partMaker(cls));

    expect(parts.length).toBe(1);
    expect(parts[0].cls).toBe(cls);
    expect(cls.stateEntries).toStrictEqual([['k', new FabricSymbol('P')]]);
    cls.markReady();
    expect(cls.methodElseNull('m')).toBe(parts[0].methods.get('m'));
    expect(cls.methodElseNull('nope')).toBeNull();
    expect(cls.partStateElseNull(cls, 'k')).toBe(parts[0].slots.get('k'));
    expect(() => cls.setUp(partMaker(cls)))
      .toThrow(FlanInternalError);
  });

  test('has a part of each class over it, its own copies', () => {
    const a = staticClass('A');

    a.setUp(partMaker(a));
    a.markReady();

    const b     = new FabricUserClass(new FabricIota(30n, 'B'), 'B', [],
      false, () => ONE, new FabricIota(31n, 'metaclass B'), a);
    const parts = b.setUp(partMaker(b));

    b.markReady();
    expect(parts.map((p) => p.cls)).toStrictEqual([a, b]);
    // `B`'s part of `A` is its own: a copy of `A`'s static variable.
    expect(b.partStateElseNull(a, 'k')).toBe(parts[0].slots.get('k'));
    expect(parts[0].slots.get('k')?.value)
      .toStrictEqual(new FabricSymbol('B'));
    expect(a.partStateElseNull(a, 'k')).not.toBe(parts[0].slots.get('k'));
    // `B` inherits `m`, from its part of `A`.
    expect(b.methodElseNull('m')).toBe(parts[0].methods.get('m'));
    expect(b.superMethodElseNull(a, 'm')).toBe(parts[0].methods.get('m'));
    // The name written before a name a class under it declares again.
    expect(b.stateEntries).toStrictEqual([
      ['A.k', new FabricSymbol('B')], ['k', new FabricSymbol('B')]]);
  });

  test('is ready only once marked so', () => {
    const cls   = staticClass('P');
    const parts = cls.setUp(partMaker(cls));

    expect(cls.objectReady).toBe(false);

    for (const use of [
      () => cls.methodElseNull('m'),
      () => cls.guardedStateElseNull(cls, 'k'),
      () => cls.superMethodElseNull(FabricClass.OBJECT, 'm')
    ]) {
      expect(use).toThrow(
        'Cannot use class `P` before its initialization is complete.');
      expect(problemNameOf(use)).toBe('ObjectNotReady');
    }

    expect(ProblemCatalog.endsRun('ObjectNotReady')).toBe(true);

    cls.markReady();
    expect(cls.objectReady).toBe(true);
    expect(cls.methodElseNull('m')).toBe(parts[0].methods.get('m'));
    expect(cls.guardedStateElseNull(cls, 'k')).toBe(parts[0].slots.get('k'));
    expect(() => cls.markReady()).toThrow(FlanInternalError);
  });

  test('is ready as marked with no static side set up', () => {
    const cls = pointClass();

    cls.markReady();
    expect(cls.objectReady).toBe(true);
    expect(cls.methodElseNull('m')).toBeNull();
    expect(cls.stateEntries).toBeUndefined();
  });

  test('has no state to show with no static variables', () => {
    const cls = pointClass();

    cls.setUp(() => ({
      cls, slots: new Map(), helpers: new Map(), methods: new Map(),
      run: null
    }));
    expect(cls.stateEntries).toBeUndefined();
  });

  const IOTA = new FabricIota(1n);
  const META = new FabricIota(2n);

  test.each([
    ['iota', [null, 'P', [], false, () => ONE, META]],
    ['varNames', [IOTA, 'P', [1], false, () => ONE, META]],
    ['isFinal', [IOTA, 'P', [], 'no', () => ONE, META]],
    ['construct', [IOTA, 'P', [], false, null, META]],
    ['metaclassIota', [IOTA, 'P', [], false, () => ONE, null]]
  ])('rejects a bad `%s`', (name_unused, args) => {
    expect(() => new FabricUserClass(...(/** @type {[*, *, *, *, *, *]} */ (
      args)))).toThrow(FlanArgError);
  });
});

describe('FabricUserObject', () => {
  test('is an object of its class, its state its slots', () => {
    const cls = pointClass();
    const obj = /** @type {FabricUserObject} */ (cls['_model_op new'](ONE));

    expect(obj).toBeInstanceOf(FabricObject);
    expect(obj.typeName).toBe('object');
    expect(obj['_model_get class']()).toBe(cls);
    expect(FabricClass.classOf(obj)).toBe(cls);
    expect(obj.className).toBe('P');
    expect(obj.stateEntries).toStrictEqual([['x', ONE]]);
    expect(obj.methodElseNull('get')?.call([], null)).toBe(ONE);
    expect(obj.methodElseNull('nope')).toBeNull();
  });

  test('has no state before it is set up, and is set up once', () => {
    const cls = pointClass();
    const obj = new FabricUserObject(new FabricIota(20n), cls);

    expect(obj.stateEntries).toStrictEqual([]);

    obj.setUp(new Map(), new Map());
    expect(() => obj.setUp(new Map(), new Map()))
      .toThrow(FlanInternalError);
  });

  test('is not ready until marked so, its methods refused until then', () => {
    const cls = pointClass();
    const obj = new FabricUserObject(new FabricIota(21n), cls);
    const get = new FabricFunction(new FabricIota(22n), 0, () => ONE);

    expect(obj.objectReady).toBe(false);
    expect(obj['_model_get objectReady']()).toBe(FabricBoolean.FALSE);
    expect(() => obj.markReady()).toThrow(FlanInternalError);

    obj.setUp(new Map(), new Map([['get', get]]));
    expect(obj.objectReady).toBe(false);
    expect(() => obj.methodElseNull('get')).toThrow(FlanRuntimeError);
    expect(() => obj.methodElseNull('nope')).toThrow(FlanRuntimeError);
    expect(() => obj.superMethodElseNull(FabricClass.OBJECT, 'get'))
      .toThrow(FlanRuntimeError);
    expect(problemNameOf(() => obj.methodElseNull('get')))
      .toBe('ObjectNotReady');
    expect(ProblemCatalog.endsRun('ObjectNotReady')).toBe(true);

    obj.markReady();
    expect(obj.objectReady).toBe(true);
    expect(obj['_model_get objectReady']()).toBe(FabricBoolean.TRUE);
    expect(obj.methodElseNull('get')).toBe(get);
    expect(obj.methodElseNull('nope')).toBeNull();
    expect(obj.superMethodElseNull(FabricClass.OBJECT, 'get')).toBeNull();
  });

  test('needs a class', () => {
    expect(() => new FabricUserObject(new FabricIota(1n),
      /** @type {*} */ (null))).toThrow(FlanArgError);
  });
});
