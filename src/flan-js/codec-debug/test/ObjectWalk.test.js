import {
  FabricArray, FabricInt, FabricIota, FabricMessage, FabricNull, FabricPickle,
  FabricRecord, FabricSymbol, FabricUserClass, FabricUserObject
} from '@this/data-model';

import { ObjectWalk } from '#p/ObjectWalk';

/** @type {FabricInt} A value which is neither structured nor an object. */
const ONE = new FabricInt(1n);

/** @type {FabricUserClass} The class of the objects here. */
const CLS = new FabricUserClass(new FabricIota(1n, 'P'), 'P', [], false,
  () => FabricNull.INSTANCE, new FabricIota(2n, 'metaclass P'));

/**
 * Makes an object of a class a program defines, with slots which can be set.
 *
 * @param {Record<string, *>} state Its instance variables' values.
 * @returns {{ obj: FabricUserObject, slots: * }} The object, and its slots, a
 *   `Map` from each name to a `{ value }`.
 */
const objectWith = (state) => {
  const obj   = new FabricUserObject(new FabricIota(3n, 'P'), CLS);
  const slots = new Map(
    Object.entries(state).map(([name, value]) => [name, { value }]));

  obj.setUp(slots, new Map());
  return { obj, slots };
};

/**
 * Walks a value as for a text which shows the state of objects.
 *
 * @param {*} value The value.
 * @returns {ObjectWalk} The walk.
 */
const walkOf = (value) => new ObjectWalk(value, true);

describe('ObjectWalk', () => {
  test('finds an `iota` or object which comes up more than once, and no data', () => {
    const iota  = new FabricIota(9n);
    const other = new FabricIota(9n);
    const obj   = objectWith({}).obj;
    const data  = new FabricArray([ONE]);
    const walk  = walkOf(
      new FabricArray([iota, obj, data, ONE, data, ONE, iota, other]));

    expect([...walk.repeated]).toStrictEqual([iota]);
    expect(walk.repeated.has(iota)).toBe(true);
    expect(walk.repeated.has(other)).toBe(false);
  });

  test('looks into every kind of structured value', () => {
    const iota = new FabricIota(9n);

    for (const value of [
      new FabricArray([iota]),
      new FabricRecord([['a', iota]]),
      new FabricPickle(new FabricSymbol('T@1'), iota),
      new FabricMessage(new FabricSymbol('m'), new FabricArray([iota]),
        new FabricRecord([])),
      new FabricMessage(new FabricSymbol('m'), new FabricArray([]),
        new FabricRecord([['k', iota]])),
      objectWith({ a: iota }).obj
    ]) {
      expect(walkOf(value).repeated.size).toBe(0);
      expect(walkOf(new FabricArray([iota, value])).repeated.has(iota))
        .toBe(true);
    }
  });

  test('finds an object which is in one array that comes up twice', () => {
    const iota  = new FabricIota(9n);
    const array = new FabricArray([new FabricRecord([['a', iota]])]);
    const walk  = walkOf(new FabricArray([array, array]));

    expect(walk.repeated.has(iota)).toBe(true);
  });

  test('reads the state of each object once, `void`s left out', () => {
    const { obj, slots } = objectWith({ x: ONE, y: null });
    const { obj: outer } = objectWith({ a: obj, b: obj });
    const walk           = walkOf(outer);
    const state          = /** @type {*} */ (walk.states.get(obj));

    slots.get('x').value = FabricNull.INSTANCE;

    expect([...walk.states.keys()]).toStrictEqual([outer, obj]);
    expect([...state.keys()]).toStrictEqual(['x']);
    expect(state.getElseNull('x')).toBe(ONE);
    expect([...walk.repeated]).toStrictEqual([obj]);
  });

  test('looks into no object\'s state for a text which shows none', () => {
    const iota    = new FabricIota(9n);
    const { obj } = objectWith({ a: iota });
    const walk    =
      new ObjectWalk(new FabricArray([obj, iota, obj]), false);

    expect(walk.states.size).toBe(0);
    expect([...walk.repeated]).toStrictEqual([obj]);
  });

  test('has no state for a value with none to show', () => {
    const walk = walkOf(new FabricArray([new FabricIota(9n), CLS]));

    expect(walk.states.size).toBe(0);
    expect(walkOf(ONE).repeated.size).toBe(0);
  });

  test('ends where objects lead back to one another', () => {
    const { obj: one, slots } = objectWith({ next: null });
    const { obj: two }        = objectWith({ next: one });

    slots.get('next').value = two;

    expect([...walkOf(one).repeated]).toStrictEqual([one]);
    expect([...walkOf(two).repeated]).toStrictEqual([two]);
  });

  // Past what the engine's call stack holds, whether the depth is of objects
  // or of data.
  test('walks to any depth', () => {
    const iota = new FabricIota(9n);
    let   objs = /** @type {*} */ (new FabricArray([iota, iota]));
    let   data = objs;

    for (let i = 0; i < 100000; i++) {
      objs = objectWith({ next: objs }).obj;
      data = new FabricArray([data]);
    }

    expect(walkOf(objs).states.size).toBe(100000);
    expect([...walkOf(objs).repeated]).toStrictEqual([iota]);
    expect([...walkOf(data).repeated]).toStrictEqual([iota]);
  });

  // Each level holds the one under it twice, so there are 2^100 ways down, and
  // a walk which took them all would never end.
  test('takes time in proportion to the size of the value, not of its text', () => {
    const iota  = new FabricIota(9n);
    const other = new FabricIota(10n);
    const T     = new FabricSymbol('T@1');
    const none  = new FabricRecord([]);
    let   objs  = /** @type {*} */ (iota);

    for (let i = 0; i < 100; i++) {
      objs = objectWith({ a: objs, b: objs }).obj;
    }

    expect(walkOf(objs).repeated.size).toBe(100);

    for (const twice of [
      (v) => new FabricArray([v, v]),
      (v) => new FabricRecord([['a', v], ['b', v]]),
      (v) => new FabricPickle(T, new FabricArray([v, v])),
      (v) => new FabricMessage(T, new FabricArray([v, v]), none)
    ]) {
      let data = /** @type {*} */ (new FabricArray([iota]));

      for (let i = 0; i < 100; i++) {
        data = twice(data);
      }

      const walk = walkOf(new FabricArray([other, data]));

      expect([...walk.repeated]).toStrictEqual([iota]);
    }
  }, 10000);
});
