import {
  FabricClass, FabricFunction, FabricInt, FabricIota, FabricObject,
  FabricSymbol, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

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

  test('has its static variables and static methods once set up', () => {
    const cls  = pointClass();
    const slot = { value: TWO };
    const m    = new FabricFunction(new FabricIota(14n), 0, () => ONE);

    expect(cls.stateEntries).toBeUndefined();
    expect(cls.methodElseNull('m')).toBeNull();

    cls.setUp(new Map([['k', slot]]), new Map([['m', m]]));
    expect(cls.stateEntries).toStrictEqual([['k', TWO]]);
    expect(cls.methodElseNull('m')).toBe(m);
    expect(cls.methodElseNull('nope')).toBeNull();
    expect(() => cls.setUp(new Map(), new Map()))
      .toThrow(FlanInternalError);
  });

  test('has no state to show with no static variables', () => {
    const cls = pointClass();

    cls.setUp(new Map(), new Map());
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

  test('has no state or methods before it is set up, and is set up once', () => {
    const cls = pointClass();
    const obj = new FabricUserObject(new FabricIota(20n), cls);

    expect(obj.stateEntries).toStrictEqual([]);
    expect(obj.methodElseNull('get')).toBeNull();

    obj.setUp(new Map(), new Map());
    expect(() => obj.setUp(new Map(), new Map()))
      .toThrow(FlanInternalError);
  });

  test('needs a class', () => {
    expect(() => new FabricUserObject(new FabricIota(1n),
      /** @type {*} */ (null))).toThrow(FlanArgError);
  });
});
