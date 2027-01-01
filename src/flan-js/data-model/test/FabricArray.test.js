import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricFunction, FabricInt,
  FabricIota, FabricString
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';

const MAX = FabricArray.MAX_LENGTH;

const int = (n) => new FabricInt(BigInt(n));
const str = (s) => new FabricString(s);

const textOf = (value) => ((value === null)
  ? null
  : Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT));

/**
 * Makes an array from items, each an element or `{ holes: <count> }`, through
 * the builder.
 *
 * @param {...*} items The items.
 * @returns {FabricArray} The array.
 */
const build = (...items) => {
  const builder = new FabricArray.Builder();

  for (const item of items) {
    if (item instanceof BaseFabricValue) {
      builder.addElement(item);
    } else {
      builder.addHoles(item.holes);
    }
  }

  return builder.build();
};

/**
 * Lists an array's items, as `[index, element]` and `[index, { holes }]`,
 * each element as its compact FVAL1 text unless asked for as itself. (Jest
 * compares two values by their properties, and a value has none, so the
 * text is what tells them apart.)
 *
 * @param {FabricArray} array The array.
 * @param {boolean} [asValues] Whether to list each element itself.
 * @param {number} [from] The index to start at.
 * @returns {Array<Array<*>>} The items.
 */
const itemsOf = (array, asValues = false, from = 0) => {
  const result = [];
  const items  = array.items(from);

  while (items.next()) {
    const element = items.element;
    result.push((items.holeCount === 0)
      ? [items.index, asValues ? element : textOf(element)]
      : [items.index, { holes: items.holeCount }]);
  }

  // After the last item, the index is the length.
  expect(items.index).toBe(array.length);
  expect(items.next()).toBe(false);
  return result;
};

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('against a dense reference', () => {
  // A deterministic generator: Tommy Ettinger's `mulberry32` (CC0), with
  // bryc's JavaScript arithmetic (public domain, or MIT), as in the benchmark
  // documents (see `src/tester/README.md`).
  const randomFrom = (seed) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // The reference: a plain list with one `HOLE` per hole.
  const HOLE = Symbol('hole');

  // A random shape, as the runs to build it from (adjacent hole runs left
  // separate, as a reader may encounter them) and its reference. Shapes run
  // from dense with a few holes to a few elements among long runs, so that both
  // ways of visiting the storage are used.
  const shapeFrom = (random) => {
    const runs      = [];
    const reference = [];
    const count     = Math.floor(random() * 24);
    const longRuns  = random() < 0.4;

    for (let i = 0; i < count; i++) {
      if (random() < 0.4) {
        const holes = 1 + Math.floor(random() * (longRuns ? 3000 : 3));
        runs.push({ holes });
        for (let j = 0; j < holes; j++) {
          reference.push(HOLE);
        }
      } else {
        const element = int(Math.floor(random() * 5));
        runs.push(element);
        reference.push(element);
      }
    }

    return { runs, reference };
  };

  // The reference's items: each element, and each maximal run of holes.
  const referenceItems = (reference) => {
    const result = [];

    for (let i = 0; i < reference.length; i++) {
      if (reference[i] !== HOLE) {
        result.push([i, reference[i]]);
      } else if ((i === 0) || (reference[i - 1] !== HOLE)) {
        let end = i;
        while ((end < reference.length) && (reference[end] === HOLE)) {
          end++;
        }
        result.push([i, { holes: end - i }]);
      }
    }

    return result;
  };

  // A JS array with holes from the reference.
  const holeyFrom = (reference) => {
    const result = [];

    result.length = reference.length;
    for (let i = 0; i < reference.length; i++) {
      if (reference[i] !== HOLE) {
        result[i] = reference[i];
      }
    }

    return result;
  };

  const shapes = () => {
    const random = randomFrom(0xa77a);
    const result = [];

    for (let i = 0; i < 400; i++) {
      result.push(shapeFrom(random));
    }

    return result;
  };

  test('builds, reads, and visits every shape as the reference does', () => {
    for (const { runs, reference } of shapes()) {
      const built  = build(...runs);
      const copied = new FabricArray(holeyFrom(reference));
      const size   = reference.filter((e) => e !== HOLE).length;
      const want   = referenceItems(reference);

      for (const array of [built, copied]) {
        expect(array.length).toBe(reference.length);
        expect(array.size).toBe(size);

        // The items, each element the very one built from.
        const items = itemsOf(array, true);
        expect(items.length).toBe(want.length);
        const misplaced = items.filter(([index, item], n) => {
          const [wantIndex, wantItem] = want[n];
          return (index !== wantIndex) || ((item instanceof BaseFabricValue)
            ? (item !== wantItem)
            : (item.holes !== wantItem.holes));
        });
        expect(misplaced).toStrictEqual([]);

        // The element or hole at each element's index, and at each run's
        // ends and middle.
        const wrong = [];
        for (const [index, item] of want) {
          const last = (item instanceof BaseFabricValue)
            ? index
            : index + item.holes - 1;
          for (const i of [index, Math.floor((index + last) / 2), last]) {
            const wantAt = (reference[i] === HOLE) ? null : reference[i];
            if (array.getElseNull(i) !== wantAt) {
              wrong.push(i);
            }
          }
        }
        expect(wrong).toStrictEqual([]);
      }

      expect(built.equals(copied)).toBe(true);
      expect(copied.equals(built)).toBe(true);
    }
  });

  test('is unequal to the same shape with one hole or element moved', () => {
    let checked = 0;

    for (const { reference } of shapes()) {
      const holeAt    = reference.indexOf(HOLE);
      const elementAt = reference.findIndex((e) => e !== HOLE);

      if ((holeAt === -1) || (elementAt === -1)) {
        continue;
      }

      const swapped = [...reference];
      swapped[holeAt]    = reference[elementAt];
      swapped[elementAt] = HOLE;

      const a = new FabricArray(holeyFrom(reference));
      const b = new FabricArray(holeyFrom(swapped));

      expect(a.length).toBe(b.length);
      expect(a.size).toBe(b.size);
      expect(a.equals(b)).toBe(false);
      expect(b.equals(a)).toBe(false);
      checked++;
    }

    expect(checked).toBeGreaterThan(100);
  });
});

describe('arrays made of others', () => {
  /** @typedef {{ array: FabricArray, slots: Array<?number> }} Made */

  /**
   * Makes an array of numbers and holes.
   *
   * @param {Array<?number>} slots The numbers, `null` for a hole.
   * @returns {FabricArray} The array.
   */
  const arrayOf = (slots) =>
    build(...slots.map((n) => (n === null) ? { holes: 1 } : int(n)));

  /**
   * Gives what an array has, by a walk of its items from an index.
   *
   * @param {FabricArray} array The array.
   * @param {number} from The index.
   * @returns {string} What it has.
   */
  const shownOf = (array, from) => {
    const items  = array.items(from);
    const result = [];

    while (items.next()) {
      result.push((items.element === null)
        ? `${items.index}: ${items.holeCount} holes`
        : `${items.index}: ${/** @type {FabricInt} */ (items.element).value}`);
    }

    return result.join();
  };

  /**
   * The same, for slots.
   *
   * @param {Array<?number>} slots The slots.
   * @param {number} from The index.
   * @returns {string} What they have.
   */
  const shownOfSlots = (slots, from) => {
    const result = [];

    for (let i = from; i < slots.length;) {
      if (slots[i] === null) {
        const start = i;

        while (slots[i] === null) {
          i++;
        }

        result.push(`${start}: ${i - start} holes`);
      } else {
        result.push(`${i}: ${slots[i]}`);
        i++;
      }
    }

    return result.join();
  };

  /**
   * Checks an array against what it should have, in each way there is to look
   * at one.
   *
   * @param {string} how How it was made.
   * @param {Made} made The array, and the slots which it should have.
   */
  const check = (how, { array, slots }) => {
    // Not by `expect()` each time, which would take many seconds.
    const size    = slots.filter((n) => (n !== null)).length;
    const again   = arrayOf(slots);
    const partway = Math.floor(slots.length / 3);
    const isRight = (array.length === slots.length)
      && (array.size === size)
      && (shownOf(array, 0) === shownOfSlots(slots, 0))
      && (shownOf(array, partway) === shownOfSlots(slots, partway))
      && slots.every((n, i) => {
        const element = /** @type {?FabricInt} */ (array.getElseNull(i));

        return (element === null)
          ? (n === null)
          : ((n !== null) && (element.value === BigInt(n)));
      })
      && array.equals(again) && again.equals(array)
      && (array.compare(again) === 0);

    // Its pieces are no longer than they may be, nor more than are needed.
    const pieces  = array._testing_pieceLengths();
    const isTight = pieces.every((n, i) => {
      const before = pieces[i - 1] ?? 0;

      return (n <= 32) && ((i === 0) || ((n < 0) !== (before < 0))
        || ((before + n) > 32));
    });

    if (!(isRight && isTight)) {
      throw new Error(
        `${how}: ${shownOf(array, 0)}; not ${shownOfSlots(slots, 0)}`);
    }
  };

  test('are as lists of slots are, after anything', () => {
    let state = 54321;

    const chance = (n) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };

    /** @type {Array<Made>} */
    const all = [{ array: build(), slots: [] }];

    for (let i = 0; i < 6000; i++) {
      const { array, slots } = all[chance(all.length)];
      const other            = all[chance(all.length)];
      const from             = chance(slots.length + 1);
      const to               = from + chance((slots.length + 1) - from);

      /** @type {Array<?number>} */
      const result = [...slots];
      const how    = ['fresh', 'slice', 'append', 'with', 'without', 'overlay',
        'builder', 'concat', 'concat'][chance(9)];
      let   made;

      switch (how) {
        case 'fresh': {
          // Runs of elements and of holes, each of up to three pieces' size.
          result.length = 0;
          for (let run = chance(4); run >= 0; run--) {
            const slot = (((run + i) % 2) === 0) ? i : null;

            result.push(...new Array(chance(100)).fill(slot));
          }

          // From a JS array, where the holes are absent.
          const source = [];

          source.length = result.length;
          result.forEach((n, at) => {
            if (n !== null) {
              source[at] = int(n);
            }
          });
          made = new FabricArray(source);
          break;
        }

        case 'slice': {
          made          = array['_model_op [..!]'](int(from), int(to));
          result.length = to;
          result.splice(0, from);
          break;
        }

        case 'append': {
          const more = Array.from({ length: chance(40) }, (_unused, n) => n);

          made = array._model_append(more.map(int));
          result.push(...more);
          break;
        }

        case 'with':
        case 'without': {
          // Some may be past the end.
          const indices =
            Array.from({ length: 1 + chance(5) }, () => from + chance(8));

          for (const index of indices) {
            while (result.length <= index) {
              result.push(null);
            }

            result[index] = (how === 'with') ? i : null;
          }

          made = (how === 'with')
            ? array._model_with(indices.flatMap((n) => [int(n), int(i)]))
            : array._model_without(indices.map(int));
          break;
        }

        case 'overlay': {
          other.slots.forEach((n, at) => {
            while (result.length <= at) {
              result.push(null);
            }

            result[at] = n ?? result[at];
          });
          made = array._model_overlay([other.array]);
          break;
        }

        default: {
          if ((slots.length + other.slots.length) > 400) {
            continue;
          }

          if (how === 'concat') {
            made = array._model_concat([other.array]);
          } else {
            const builder = new FabricArray.Builder();

            builder.addElement(int(i));
            builder.addArray(array);
            builder.addHoles(i % 3);
            builder.addArray(other.array);
            made = builder.build();
            result.unshift(i);
            result.push(...new Array(i % 3).fill(null));
          }

          result.push(...other.slots);
          break;
        }
      }

      const next = { array: /** @type {FabricArray} */ (made), slots: result };

      check(how, next);

      const place = chance(100);

      if (place < all.length) {
        all[place] = next;
      } else {
        all.push(next);
      }
    }
  });

  test('are never the same as what they are made of, unless equal to it', () => {
    const whole = arrayOf(Array.from({ length: 100 }, (_unused, i) => i));
    const half  = whole['_model_op [..!]'](int(0), int(50));

    expect(whole['_model_op [..!]'](int(0), int(50))).not.toBe(half);
    expect(whole['_model_op [..!]'](int(0), int(100))).toBe(whole);
    expect(whole['_model_op [..!]'](int(0), int(0))).not.toBe(build());
    expect(whole._model_with([int(40), int(40)])).toBe(whole);
    expect(whole._model_with([int(40), int(41), int(40), int(40)])).toBe(whole);
    expect(whole._model_with([int(40), int(41)])).not.toBe(whole);
  });

  test('compare as others do, but without a look at what they share', () => {
    let compared = 0;

    /** An element which counts the times one is compared. */
    class Counted extends FabricInt {
      /** @override */
      equals(other) {
        compared++;
        return super.equals(other);
      }

      /** @override */
      compare(other) {
        compared++;
        return super.compare(other);
      }
    }

    const ints  = Array.from({ length: 10000 }, (_unused, i) =>
      new Counted(BigInt(i)));
    const base  = new FabricArray(ints);
    const holes = base._model_without([int(5000), int(5001)]);

    for (const whole of [base, holes]) {
      /** @type {Array<[FabricArray, number]>} */
      const others = [
        [whole._model_with([int(7001), int(9999)]), -1],
        [whole._model_with([int(7001), int(7)]), 1],
        [whole._model_with([int(7001), int(7), int(9000), int(9001)]), 1],
        [whole._model_with([int(7001), int(7)])._model_with(
          [int(7001), int(7001)]), 0],
        [whole._model_without([int(7001)]), 1],
        [whole._model_append([int(1)]), -1],
        [whole['_model_op [..!]'](int(0), int(9990)), 1]
      ];

      for (const [other, order] of others) {
        compared = 0;

        expect(whole.equals(other)).toBe(order === 0);
        expect(other.equals(whole)).toBe(order === 0);
        expect(Math.sign(whole.compare(other))).toBe(order);
        expect(Math.sign(other.compare(whole)) + order).toBe(0);
        expect(compared).toBeLessThan(200);
      }
    }
  });

  test('compare as others do where they share storage at other places', () => {
    // Each piece of the one is in the other too, one index further on.
    const ones    = new FabricArray(new Array(100).fill(int(1)));
    const shifted =
      build(int(1))._model_concat([ones])['_model_op [..!]'](int(0), int(100));
    const mixed   = arrayOf(Array.from({ length: 100 }, (_unused, i) => i));
    const other   =
      build(int(0))._model_concat([mixed])['_model_op [..!]'](int(0), int(100));

    expect(ones.equals(shifted)).toBe(true);
    expect(ones.compare(shifted)).toBe(0);
    expect(mixed.equals(other)).toBe(false);
    expect(mixed.compare(other)).toBe(1);
  });

  test('are compared by the elements of the first, whatever holes differ', () => {
    /** An element which cannot be compared, as one nested too deep cannot. */
    class Deep extends FabricInt {
      /** @override */
      equals(other) {
        if (other !== this) {
          throw new Error('Compared!');
        }

        return true;
      }
    }

    // The rule is that each element of the first is compared in turn with what
    // is at its index in the other, up to one which differs. So a hole in the
    // first decides nothing, though the two cannot be equal.
    const deep = new Deep(5n);

    for (const count of [1, 40]) {
      const holes = { holes: count };
      const ints  = new Array(count).fill(int(1));
      const first = build(holes, deep, ...ints);
      const other = build(...ints, int(6), holes);

      expect([other.length, other.size]).toStrictEqual(
        [first.length, first.size]);
      expect(() => first.equals(other)).toThrow('Compared!');
      expect(other.equals(first)).toBe(false);
    }
  });

  test('of many holes take no time for each', () => {
    const run   = MAX - 100;
    const array = build(int(1), { holes: run }, int(2), int(3));
    const mid   = array['_model_op [..!]'](int(1000), int(run + 2));

    expect(itemsOf(mid)).toStrictEqual(
      [[0, { holes: run - 999 }], [run - 999, '2']]);
    expect(itemsOf(array._model_with([int(1e9), int(4)]))).toStrictEqual([
      [0, '1'], [1, { holes: 1e9 - 1 }], [1e9, '4'],
      [1e9 + 1, { holes: run - 1e9 }], [run + 1, '2'], [run + 2, '3']
    ]);
    expect(itemsOf(array._model_without([int(run + 1)])))
      .toStrictEqual([[0, '1'], [1, { holes: run + 1 }], [run + 2, '3']]);
    expect(mid._model_locate(int(2)).value).toBe(BigInt(run - 999));
  });
});

describe('equality', () => {
  test.each`
    a                      | b                      | equal
    ${'[1, hole, 2]'}      | ${'[1, 2, hole]'}      | ${false}
    ${'[hole, 1]'}         | ${'[1, hole]'}         | ${false}
    ${'[hole * 2]'}        | ${'[hole, hole]'}      | ${true}
    ${'[hole * 2]'}        | ${'[hole * 3]'}        | ${false}
    ${'[1, hole * 2]'}     | ${'[1, 1, hole]'}      | ${false}
    ${'[1, hole * 2]'}     | ${'[2, hole * 2]'}     | ${false}
    ${'[[hole], 1]'}       | ${'[[hole * 1], 1]'}   | ${true}
    ${'[[hole], 1]'}       | ${'[[1], hole]'}       | ${false}
    ${'[]'}                | ${'[]'}                | ${true}
  `('$a equals $b: $equal', ({ a, b, equal }) => {
    const arrayA = Fval1Parser.parseOne(a);
    const arrayB = Fval1Parser.parseOne(b);

    expect(arrayA.equals(arrayB)).toBe(equal);
    expect(arrayB.equals(arrayA)).toBe(equal);
  });
});

describe('getters', () => {
  test('`.length` and `.size` count elements and holes, and elements', () => {
    const array = build({ holes: 2 }, str('x'), { holes: 1 });

    expect(array['_model_get length']().value).toBe(4n);
    expect(array['_model_get size']().value).toBe(1n);
  });

  test('`getElseNull()` throws an argument error for an index out of range', () => {
    const array = build(int(1), { holes: 1 });

    expect(() => array.getElseNull(2)).toThrow(FlanArgError);
    expect(() => array.getElseNull(-1)).toThrow(FlanArgError);
    expect(() => array.getElseNull(0.5)).toThrow(FlanArgError);
  });
});

describe('the model method `op []`', () => {
  const array = build(str('a'), { holes: 1 }, str('c'));

  test.each`
    label                       | index                       | expected
    ${'an element'}             | ${0}                        | ${'a'}
    ${'the last element'}       | ${2}                        | ${'c'}
    ${'a hole'}                 | ${1}                        | ${null}
    ${'the length'}             | ${3}                        | ${null}
    ${'past the length'}        | ${10}                       | ${null}
    ${'a negative index'}       | ${-1}                       | ${null}
    ${'a huge index'}           | ${2n ** 70n}                | ${null}
  `('gets the element, or `null` (for `void`) for $label', ({ index, expected }) => {
    const got = array['_model_op []'](int(index));

    if (expected === null) {
      expect(got).toBeNull();
    } else {
      expect(/** @type {FabricString} */ (got).value).toBe(expected);
    }
  });

  test('gets the element itself, not a copy', () => {
    expect(array['_model_op []'](int(0))).toBe(array.getElseNull(0));
  });

  test('gives `null` for any index of an empty array', () => {
    expect(build()['_model_op []'](int(0))).toBeNull();
  });

  test('throws for a key that is not an `int`', () => {
    expect(() => array['_model_op []'](str('0'))).toThrow(new FlanRuntimeError(
      'Index must be an `Int`; got a value of class `String`.'));
  });
});

describe('`append`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricArray.prototype._model_append)).toBe(true);
  });

  test('returns the array itself, not a copy, with no arguments', () => {
    const array = build(int(1), { holes: 2 });
    const empty = build();

    expect(array._model_append([])).toBe(array);
    expect(empty._model_append([])).toBe(empty);
    expect(array._model_append([int(2)])).not.toBe(array);
  });

  test('adds each argument as an element, after the holes kept', () => {
    const inner  = build(int(3));
    const result = build({ holes: 1 }, int(1), { holes: 2 })
      ._model_append([int(2), inner]);

    expect(textOf(result)).toBe('[hole,1,hole*2,2,[3]]');
    expect(result.length).toBe(6);
  });

  test('appends past a long run without visiting each hole', () => {
    const result = build({ holes: MAX - 1 })._model_append([int(9)]);

    expect(result.length).toBe(MAX);
    expect(textOf(result.getElseNull(MAX - 1))).toBe('9');
  });

  test('throws a runtime error for a result past the bound', () => {
    const array = build({ holes: MAX });

    expect(() => array._model_append([int(1)])).toThrow(
      new FlanRuntimeError(
        `Array too long: more than ${MAX} elements.`));
  });
});

describe('`concat`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricArray.prototype._model_concat)).toBe(true);
  });

  test('returns an array given, not a copy, where the result is that array', () => {
    const array = build(int(1), { holes: 2 }, str('x'));
    const empty = build();

    expect(array._model_concat([])).toBe(array);
    expect(array._model_concat([empty, build()])).toBe(array);
    expect(empty._model_concat([empty, array, build()])).toBe(array);
    expect(empty._model_concat([])).toBe(empty);
    expect(empty._model_concat([build()])).toBe(empty);
    expect(array._model_concat([array])).not.toBe(array);
  });

  test('keeps holes and joins adjacent runs', () => {
    const a      = build({ holes: 1 }, int(1), { holes: 1 });
    const b      = build({ holes: 2 }, int(2));
    const c      = build({ holes: 1 });
    const result = a._model_concat([b, c]);

    expect(textOf(result)).toBe('[hole,1,hole*3,2,hole]');
    expect(result.length).toBe(7);
    expect(result.size).toBe(2);
  });

  test('does not flatten an array within an argument', () => {
    const inner  = build(int(2));
    const result = build(int(1))._model_concat([build(inner)]);

    expect(textOf(result)).toBe('[1,[2]]');
  });

  test('joins long runs without visiting each hole', () => {
    const result = build({ holes: MAX - 1 })._model_concat([build(int(9))]);

    expect(result.length).toBe(MAX);
    expect(result.size).toBe(1);
    expect(textOf(result.getElseNull(MAX - 1))).toBe('9');
  });

  test('throws a runtime error for an argument that is not an array', () => {
    const array = build(int(1));

    expect(() => array._model_concat([build(int(2)), int(3)])).toThrow(
      new FlanRuntimeError(
        'Argument 2 of `.concat()` must be an `Array`; got a value of class `Int`.'));
  });

  test('throws a runtime error for a result past the bound', () => {
    const array = build({ holes: MAX });

    expect(() => array._model_concat([build(int(1))])).toThrow(
      new FlanRuntimeError(
        `Array too long: more than ${MAX} elements.`));
  });
});

describe('`with`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricArray.prototype._model_with)).toBe(true);
  });

  test('sets each pair, a later pair winning, lengthening with holes', () => {
    const result = build(int(1), int(2))._model_with(
      [int(1), str('a'), int(4), str('b'), int(1), str('c')]);

    expect(textOf(result)).toBe('[1,"c",hole*2,"b"]');
    expect(result.size).toBe(3);
  });

  test('fills a hole, and sets within a long run', () => {
    const result = build({ holes: 2 }, int(1), { holes: 1000 })._model_with(
      [int(0), int(7), int(500), int(8)]);

    expect(textOf(result)).toBe('[7,hole,1,hole*497,8,hole*502]');
  });

  test('takes an index alone as setting nothing', () => {
    const array = build(int(1), int(2));

    expect(array._model_with([int(0)])).toBe(array);
    expect(array._model_with([int(3)])).toBe(array);
    expect(() => array._model_with([int(-1)])).toThrow();
    expect(() => array._model_with([new FabricString('a')])).toThrow();
  });

  test('returns this array, not a copy, where nothing changes', () => {
    const array = build(int(1), { holes: 1 }, int(2));

    expect(array._model_with([])).toBe(array);
    expect(array._model_with([int(0), int(1)])).toBe(array);
    expect(array._model_with([int(1)])).toBe(array);
    expect(array._model_with([int(0), int(2)])).not.toBe(array);
  });

  test('sets far past a long run without visiting each hole', () => {
    const result = build(int(1))._model_with([int(MAX - 1), int(9)]);

    expect(result.length).toBe(MAX);
    expect(result.size).toBe(2);
    expect(textOf(result.getElseNull(MAX - 1))).toBe('9');
  });

  test('throws runtime errors for a bad index or count', () => {
    const array = build(int(1));

    expect(() => array._model_with([int(0), int(1), int(2)])).toThrow(
      new FlanRuntimeError('Method `.with()` takes one argument or an'
        + ' even number of them; got 3.'));
    expect(() => array._model_with([int(-1), int(1)])).toThrow(
      new FlanRuntimeError(
        'Argument 1 of `.with()` must not be negative; got `-1`.'));
    expect(() => array._model_with([int(0), int(1), str('x'), int(1)])).toThrow(
      new FlanRuntimeError('Argument 3 of `.with()` must be an `Int`; got a'
        + ' value of class `String`.'));
    expect(() => array._model_with([int(MAX), int(1)])).toThrow(
      new FlanRuntimeError(`Array too long: more than ${MAX} elements.`));
  });
});

describe('`without`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricArray.prototype._model_without)).toBe(true);
  });

  test('puts a hole at each index, lengthening to include it', () => {
    const result = build(int(1), int(2), int(3))._model_without(
      [int(0), int(5), int(0)]);

    expect(textOf(result)).toBe('[hole,2,3,hole*3]');
    expect(result.size).toBe(2);
  });

  test('returns this array, not a copy, where nothing changes', () => {
    const array = build(int(1), { holes: 1 });

    expect(array._model_without([])).toBe(array);
    expect(array._model_without([int(1)])).toBe(array);
    expect(array._model_without([int(0)])).not.toBe(array);
  });

  test('throws a runtime error for an index of the wrong class', () => {
    expect(() => build()._model_without([str('x')])).toThrow(
      new FlanRuntimeError('Argument 1 of `.without()` must be an `Int`; got a'
        + ' value of class `String`.'));
  });
});

describe('`overlay`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricArray.prototype._model_overlay)).toBe(true);
  });

  test('lays elements over, a later array winning, holes laying nothing', () => {
    const result = build(int(1), { holes: 1 }, int(3))._model_overlay(
      [build({ holes: 1 }, int(9)), build({ holes: 1 }, int(8), { holes: 2 })]);

    expect(textOf(result)).toBe('[1,8,3,hole]');
  });

  test('returns an array given, not a copy, where nothing else lays any', () => {
    const array = build(int(1), int(2));
    const holes = build({ holes: 2 });
    const empty = build();

    expect(array._model_overlay([])).toBe(array);
    expect(array._model_overlay([empty, holes])).toBe(array);
    expect(empty._model_overlay([array])).toBe(array);
    expect(holes._model_overlay([array])).toBe(array);
    expect(holes._model_overlay([empty])).toBe(holes);
    expect(array._model_overlay([build({ holes: 3 })])).not.toBe(array);
  });

  test('throws a runtime error for an argument that is not an array', () => {
    expect(() => build()._model_overlay([build(), int(3)])).toThrow(
      new FlanRuntimeError('Argument 2 of `.overlay()` must be an `Array`; got'
        + ' a value of class `Int`.'));
  });
});

describe('construction', () => {
  test('makes the same empty array from an empty JS array as the builder',
    () => {
      const array = new FabricArray([]);

      expect(array.length).toBe(0);
      expect(array.size).toBe(0);
      expect(itemsOf(array)).toStrictEqual([]);
      expect(array.equals(new FabricArray.Builder().build())).toBe(true);
      expect(textOf(array)).toBe('[]');
    });

  test('keeps the length of a JS array of holes alone', () => {
    const array = new FabricArray(new Array(3));

    expect(array.length).toBe(3);
    expect(array.size).toBe(0);
    expect(textOf(array)).toBe('[hole*3]');
  });

  test('copies a JS array with holes, by its present indices', () => {
    const source = [];
    source.length = 10;
    source[2]     = int(2);
    source[9]     = int(9);

    const array = new FabricArray(source);
    source[3] = int(3);

    expect(array.length).toBe(10);
    expect(array.size).toBe(2);
    expect(itemsOf(array)).toStrictEqual([
      [0, { holes: 2 }], [2, '2'], [3, { holes: 6 }], [9, '9']
    ]);
    expect(Object.isFrozen(array)).toBe(true);
  });

  test('copies an element just past where it starts visiting by key', () => {
    // Visited by index up to the first hole past `4 * size + 64`: here, index
    // 69, with an element at 70.
    const source = [int(0)];
    source.length = 100;
    source[70]    = int(70);
    source[71]    = int(71);

    expect(itemsOf(new FabricArray(source))).toStrictEqual([
      [0, '0'], [1, { holes: 69 }], [70, '70'], [71, '71'], [72, { holes: 28 }]
    ]);
  });

  test.each([null, undefined, 5, {}, 'abc'])(
    'throws an argument error for what is not a JS array: %j', (value) => {
      expect(() => new FabricArray(/** @type {*} */ (value)))
        .toThrow(FlanArgError.mustBe('elements', 'Array'));
    });

  test('ignores a JS array\'s properties that are not indices', () => {
    const source = [int(0)];
    source.length = 5000;
    source[4000]  = int(1);
    Reflect.set(source, 'extra', int(2));

    expect(itemsOf(new FabricArray(source))).toStrictEqual([
      [0, '0'], [1, { holes: 3999 }], [4000, '1'], [4001, { holes: 999 }]
    ]);
  });

  test('throws an argument error for an element that is not a value, present or `undefined`', () => {
    const sparse = [];
    sparse.length = 10_000;
    sparse[9000]  = 1n;

    expect(() => new FabricArray([int(1), 1n])).toThrow(FlanArgError);
    expect(() => new FabricArray([int(1), undefined]))
      .toThrow(FlanArgError);
    expect(() => new FabricArray(sparse)).toThrow(FlanArgError);
    // @ts-expect-error: a string for an array, on purpose
    expect(() => new FabricArray('abc')).toThrow(FlanArgError);
  });

  test('the builder throws an argument error for what is not an element or a count', () => {
    const builder = new FabricArray.Builder();

    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => builder.addElement(1n)).toThrow(FlanArgError);
    expect(() => builder.addHoles(-1)).toThrow(FlanArgError);
    expect(() => builder.addHoles(1.5)).toThrow(FlanArgError);
    // @ts-expect-error: a bigint for a number, on purpose
    expect(() => builder.addHoles(1n)).toThrow(FlanArgError);
    expect(() => builder.addHoles(2 ** 53)).toThrow(FlanArgError);
    expect(builder.length).toBe(0);
  });

  test('the builder appends an array\'s elements and runs of holes as they are', () => {
    const builder = new FabricArray.Builder();

    builder.addHoles(1);
    builder.addArray(build({ holes: 2 }, int(1), { holes: 3 }));
    builder.addArray(build());
    builder.addArray(build({ holes: 4 }));
    builder.addArray(build(int(2), int(3)));
    builder.addArray(build({ holes: MAX - 13 }));
    expect(builder.length).toBe(MAX);

    const array = builder.build();

    expect(itemsOf(array)).toStrictEqual([
      [0, { holes: 3 }], [3, '1'], [4, { holes: 7 }], [11, '2'], [12, '3'],
      [13, { holes: MAX - 13 }]
    ]);
    expect(array.size).toBe(3);
  });

  test('the builder throws an argument error for an array that is not one or would pass the bound', () => {
    const builder = new FabricArray.Builder();

    // @ts-expect-error: a JS array for a `FabricArray`, on purpose
    expect(() => builder.addArray([int(1)])).toThrow(FlanArgError);
    builder.addHoles(MAX - 1);
    expect(() => builder.addArray(build(int(1), int(2))))
      .toThrow(FlanArgError);
    expect(builder.length).toBe(MAX - 1);
    builder.addArray(build(int(1)));
    expect(builder.length).toBe(MAX);
  });

  test('the builder starts over after building', () => {
    const builder = new FabricArray.Builder();

    builder.addElement(int(1));
    builder.addHoles(2);
    const first = builder.build();

    expect(builder.length).toBe(0);
    builder.addHoles(0);
    builder.addElement(int(2));

    expect(itemsOf(first)).toStrictEqual([[0, '1'], [1, { holes: 2 }]]);
    expect(itemsOf(builder.build())).toStrictEqual([[0, '2']]);

    // Also where it had an array added whole.
    builder.addArray(build(int(1), int(2)));
    builder.build();
    expect(builder.length).toBe(0);
    expect(textOf(builder.build())).toBe('[]');
  });
});

describe('the length bound', () => {
  test('is the most a JS array holds', () => {
    expect(MAX).toBe(4294967295);
  });

  test('a run up to the bound is accepted, and nothing past it', () => {
    const builder = new FabricArray.Builder();

    builder.addHoles(MAX - 1);
    builder.addElement(int(1));
    expect(builder.length).toBe(MAX);
    expect(() => builder.addElement(int(2))).toThrow(FlanArgError);
    expect(() => builder.addHoles(1)).toThrow(FlanArgError);
    builder.addHoles(0);

    const array = builder.build();
    expect(array.length).toBe(MAX);
    expect(textOf(array.getElseNull(MAX - 1))).toBe('1');
    expect(array.getElseNull(MAX - 2)).toBeNull();
    expect(() => array.getElseNull(MAX)).toThrow(FlanArgError);
  });

  test('runs whose sum passes the bound are an argument error', () => {
    const builder = new FabricArray.Builder();

    builder.addHoles(2 ** 31);
    expect(() => builder.addHoles(2 ** 31)).toThrow(FlanArgError);
    builder.addHoles((2 ** 31) - 1);
    expect(builder.length).toBe(MAX);
  });

  test.each`
    text                                         | message
    ${'[hole * 4294967296]'}                     | ${'1:9: Array too long: more than 4294967295 elements.'}
    ${'[hole * 2147483648, hole * 2147483648]'}  | ${'1:28: Array too long: more than 4294967295 elements.'}
    ${'[hole * 4294967294, 1, 2]'}               | ${'1:24: Array too long: more than 4294967295 elements.'}
    ${'[hole * 4294967295, hole]'}               | ${'1:21: Array too long: more than 4294967295 elements.'}
    ${'[1, hole * 0x1_0000_0000_0000_0000]'}     | ${'1:12: Array too long: more than 4294967295 elements.'}
  `('FVAL1 throws a syntax error for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test.each`
    text                                                   | message
    ${'fvj1:[{"/hole":2147483648},{"/hole":2147483648}]'}  | ${'1:37: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[{"/hole":4294967294},1,2]'}                   | ${'1:30: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[{"/hole":4294967296}]'}                       | ${'1:16: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[{"/hole":9007199254740993}]'}                 | ${'1:16: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[{"/hole":99999999999999999999}]'}             | ${'1:16: Array too long: more than 4294967295 elements.'}
  `('FVJ1 throws a syntax error for $text', ({ text, message }) => {
    expect(() => Fvj1Parser.parseOne(text)).toThrow(message);
  });

  test.each`
    count
    ${'2.0'}
    ${'2e0'}
    ${'1E1'}
    ${'1e300'}
    ${'4294967295.0000001'}
    ${'1.5'}
    ${'0'}
    ${'-1'}
    ${'-0'}
    ${'"1"'}
    ${'null'}
  `('FVJ1 throws a syntax error for the hole count $count, not written as a positive integer', ({ count }) => {
    expect(() => Fvj1Parser.parseOne(`fvj1:[{"/hole":${count}}]`))
      .toThrow('1:16: `/hole` must be a positive integer.');
  });

  test.each`
    count
    ${1}
    ${4294967295}
  `('FVJ1 reads the hole count $count', ({ count }) => {
    const array = Fvj1Parser.parseOne(`fvj1:[{"/hole":${count}}]`);

    expect(array.equals(Fval1Parser.parseOne(`[hole * ${count}]`))).toBe(true);
  });
});

describe('huge arrays', () => {
  // Each of these would take minutes if anything visited every slot.
  test('one enormous run plus scattered elements', () => {
    const text  = '[1, hole * 4294967292, "x", hole]';
    const array = Fval1Parser.parseOne(text);

    expect(array.length).toBe(MAX);
    expect(array.size).toBe(2);
    expect(itemsOf(array)).toStrictEqual([
      [0, '1'], [1, { holes: 4294967292 }], [4294967293, '"x"'],
      [4294967294, { holes: 1 }]
    ]);
    expect(Fval1Stringifier.stringify(array, Fval1Stringifier.COMPACT))
      .toBe('[1,hole*4294967292,"x",hole]');

    const fvj1 = Fvj1Stringifier.stringify(array);
    expect(fvj1)
      .toBe('fvj1:[{"/BigInt@1":"AQ"},{"/hole":4294967292},"x",{"/hole":1}]');

    const back = Fvj1Parser.parseOne(fvj1);
    expect(back.equals(array)).toBe(true);
    expect(Fid1.digestOf(back)).toStrictEqual(Fid1.digestOf(array));
    expect(back.equals(Fval1Parser.parseOne('[1, hole * 4294967293, "x"]')))
      .toBe(false);
  });

  test('a JS array of the most length, copied', () => {
    const source = [];
    source.length   = MAX;
    source[5]       = int(5);
    source[MAX - 1] = int(6);

    const array = new FabricArray(source);
    expect(array.size).toBe(2);
    expect(itemsOf(array)).toStrictEqual([
      [0, { holes: 5 }], [5, '5'], [6, { holes: MAX - 7 }], [MAX - 1, '6']
    ]);
  });

  test('many elements, each after a short run', () => {
    const builder = new FabricArray.Builder();

    for (let i = 0; i < 20_000; i++) {
      builder.addHoles(1 + (i % 7));
      builder.addElement(int(i));
    }

    const array = builder.build();
    const items = itemsOf(array);

    expect(array.size).toBe(20_000);
    expect(items.length).toBe(40_000);
    expect(items[39_999]).toStrictEqual([array.length - 1, '19999']);
    expect(Fval1Parser.parseOne(Fval1Stringifier.stringify(array))
      .equals(array)).toBe(true);
  });
});

describe('`keys`', () => {
  test('is the indices of the elements, holes skipped', () => {
    const array = build(str('a'), { holes: 2 }, str('b'), { holes: 1 });

    expect(textOf(array._model_keys())).toBe('[0,3]');
  });

  test('is empty for an array of no elements', () => {
    expect(textOf(build()._model_keys())).toBe('[]');
    expect(textOf(build({ holes: 5 })._model_keys())).toBe('[]');
  });

  test('works for a sparse array visited through its present indices', () => {
    const array = build({ holes: 10000 }, int(1), { holes: 10000 }, int(2));

    expect(textOf(array._model_keys())).toBe('[10000,20001]');
  });
});

describe('`forEach`', () => {
  /**
   * Makes a function of two arguments which records each call.
   *
   * @param {Array<Array<?string>>} calls Where to record the calls, as the
   *   text of each argument.
   * @returns {FabricFunction} The function.
   */
  const recorder = (calls) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    ([index, value]) => {
      calls.push([textOf(index), textOf(value)]);
      return null;
    });

  test('calls the function with each index and element, holes skipped', () => {
    const calls = [];
    const array = build(str('a'), { holes: 2 }, str('b'));

    expect(array._model_forEach(recorder(calls))).toBeNull();
    expect(calls).toStrictEqual([['0', '"a"'], ['3', '"b"']]);
  });

  test('calls nothing for an array of no elements', () => {
    const calls = [];

    build({ holes: 3 })._model_forEach(recorder(calls));
    expect(calls).toStrictEqual([]);
  });

  test('throws a runtime error for an argument that cannot be called', () => {
    expect(() => build(int(1))._model_forEach(int(5))).toThrow(
      'Argument 1 of `.forEach()` must be a value which can be called; got a'
        + ' value of class `Int`.');
  });

  test('throws the function\'s count error for one not taking two', () => {
    const one = new FabricFunction(new FabricIota(-5n, 'one'), 1, () => null);

    expect(() => build(int(1))._model_forEach(one)).toThrow(
      new FlanRuntimeError('Function `one` takes 1 argument; got 2.'));
  });

  test('lets an exception from the function pass through', () => {
    const boom = new Error('boom');
    const fn   = new FabricFunction(new FabricIota(-5n, 'f'), 2, () => {
      throw boom;
    });

    expect(() => build(int(1))._model_forEach(fn)).toThrow(boom);
  });
});

describe('the model method `map`', () => {
  /**
   * Makes a function of two arguments from a JS function of the index (a
   * `number`) and the element.
   *
   * @param {function(number, BaseFabricValue): ?BaseFabricValue} body The
   *   body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    ([index, element]) => body(
      Number(/** @type {FabricInt} */ (index).value), element));

  /**
   * Makes an array of `int`s, `null` making a hole.
   *
   * @param {Array<?number>} values The values.
   * @returns {FabricArray} The array.
   */
  const ints = (values) => {
    const elements = [];

    for (let i = 0; i < values.length; i++) {
      const value = values[i];

      if (value !== null) {
        elements[i] = FabricInt.from(value);
      }
    }

    elements.length = values.length;
    return new FabricArray(elements);
  };

  /**
   * Gets an array's elements as `number`s, `null` for each hole.
   *
   * @param {FabricArray} array The array.
   * @returns {Array<?number>} The values.
   */
  const valuesOf = (array) => {
    const result = [];

    for (let i = 0; i < array.length; i++) {
      const element = array.getElseNull(i);

      result.push((element === null)
        ? null
        : Number(/** @type {FabricInt} */ (element).value));
    }

    return result;
  };

  test('maps each element, skipping holes, which stay holes', () => {
    const calls  = [];
    const result = ints([1, null, null, 3])._model_map(
      fn((index, element) => {
        calls.push(index);
        return FabricInt.from(
          /** @type {FabricInt} */ (element).value * 2n);
      }));

    expect(calls).toStrictEqual([0, 3]);
    expect(valuesOf(result)).toStrictEqual([2, null, null, 6]);
  });

  test('makes a hole of a `void` result', () => {
    const result = ints([1, 2, 3])._model_map(
      fn((index, element) => ((index === 1) ? null : element)));

    expect(valuesOf(result)).toStrictEqual([1, null, 3]);
  });

  test('is the array itself when every result is its element', () => {
    const array = ints([1, null, 3]);

    expect(array._model_map(fn((index_unused, element) => element)))
      .toBe(array);
  });

  test('maps the empty array to itself', () => {
    const array = ints([]);

    expect(array._model_map(fn(() => null))).toBe(array);
  });

  test('throws for an argument that cannot be called', () => {
    expect(() => ints([1])._model_map(FabricInt.from(1))).toThrow(
      'Argument 1 of `.map()` must be a value which can be called; got a'
        + ' value of class `Int`.');
  });
});

describe('the model method `filter`', () => {
  /**
   * Makes a function of two arguments from a JS function of the index (a
   * `number`) and the element.
   *
   * @param {function(number, BaseFabricValue): ?BaseFabricValue} body The
   *   body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    ([index, element]) => body(
      Number(/** @type {FabricInt} */ (index).value), element));

  /**
   * Makes an array of `int`s, `null` making a hole.
   *
   * @param {Array<?number>} values The values.
   * @returns {FabricArray} The array.
   */
  const ints = (values) => {
    const elements = [];

    for (let i = 0; i < values.length; i++) {
      const value = values[i];

      if (value !== null) {
        elements[i] = FabricInt.from(value);
      }
    }

    elements.length = values.length;
    return new FabricArray(elements);
  };

  /**
   * Gets an array's elements as `number`s, `null` for each hole.
   *
   * @param {FabricArray} array The array.
   * @returns {Array<?number>} The values.
   */
  const valuesOf = (array) => {
    const result = [];

    for (let i = 0; i < array.length; i++) {
      const element = array.getElseNull(i);

      result.push((element === null)
        ? null
        : Number(/** @type {FabricInt} */ (element).value));
    }

    return result;
  };

  /**
   * Whether an element is an even `int`.
   *
   * @param {BaseFabricValue} element The element.
   * @returns {FabricBoolean} The result.
   */
  const isEven = (element) =>
    FabricBoolean.from((/** @type {FabricInt} */ (element).value % 2n) === 0n);

  test('keeps the elements yielding `true`, compacted, skipping holes', () => {
    const calls  = [];
    const result = ints([1, null, 2, null, null, 3, 4])._model_filter(
      fn((index, element) => {
        calls.push(index);
        return isEven(element);
      }));

    expect(calls).toStrictEqual([0, 2, 5, 6]);
    expect(valuesOf(result)).toStrictEqual([2, 4]);
  });

  test('squeezes holes away even when every element is kept', () => {
    const result =
      ints([1, null, 3])._model_filter(fn(() => FabricBoolean.TRUE));

    expect(valuesOf(result)).toStrictEqual([1, 3]);
  });

  test('is the array itself when nothing is left out and it has no holes', () => {
    const array = ints([1, 2, 3]);

    expect(array._model_filter(fn(() => FabricBoolean.TRUE))).toBe(array);
  });

  test.each`
    result                    | got
    ${null}                   | ${'`void`'}
    ${FabricInt.from(1)}      | ${'a value of class `Int`'}
    ${new FabricString('x')}  | ${'a value of class `String`'}
  `('throws for a result of $got', ({ result, got }) => {
    expect(() => ints([1])._model_filter(fn(() => result))).toThrow(
      new FlanRuntimeError('The result of the function given to'
        + ` \`.filter()\` must be a \`Boolean\`; got ${got}.`));
  });

  test('throws for an argument that cannot be called', () => {
    expect(() => ints([1])._model_filter(FabricInt.from(1))).toThrow(
      'Argument 1 of `.filter()` must be a value which can be called; got a'
        + ' value of class `Int`.');
  });
});

describe('from partway', () => {
  const from = (n) => new Map([['from', int(n)]]);

  // The last two are visited by their present indices alone (see
  // `FabricArray.ItemCursor`).
  const arrays = {
    dense:   build(int(1), int(2), int(1), int(3)),
    holes:   build(
      { holes: 2 }, int(1), { holes: 3 }, int(2), int(1), { holes: 2 }),
    empty:   build(),
    sparse:  build(
      int(1), { holes: 90 }, int(2), int(1), { holes: 90 }, int(3)),
    trailed: build({ holes: 200 }, int(1), { holes: 200 })
  };

  /**
   * Gets the indices to try for an array: each one, its length included.
   *
   * @param {FabricArray} array The array.
   * @returns {Array<number>} The indices.
   */
  const indicesOf = (array) => Array.from({ length: array.length + 1 },
    (_unused, i) => i);

  test.each(Object.entries(arrays))(
    '`items` gives the rest of the items: %s', (label_unused, array) => {
      const all = itemsOf(array);

      for (const start of indicesOf(array)) {
        const expected = [];

        for (const [index, item] of all) {
          const end = index + (item.holes ?? 1);

          if (index >= start) {
            expected.push([index, item]);
          } else if (end > start) {
            expected.push([start, { holes: end - start }]);
          }
        }

        expect(itemsOf(array, false, start)).toStrictEqual(expected);
      }
    });

  test.each(Object.entries(arrays))(
    'a slice has just its own items: %s', (label_unused, array) => {
      const slots = indicesOf(array).slice(0, -1).map((i) =>
        array.getElseNull(i));

      for (const start of indicesOf(array)) {
        for (const length of [0, 1, 2, 50, array.length]) {
          const slice    = array['_model_op [..!]'](
            int(start), int(start + length));
          const expected = slots.slice(start, start + length);

          expect(slice.length).toBe(expected.length);
          expect(expected.map((_unused, i) => textOf(slice.getElseNull(i))))
            .toStrictEqual(expected.map(textOf));
        }
      }
    });

  test.each(Object.entries(arrays))(
    '`locate` and `locateSeq` find what is there: %s', (label_unused, array) => {
      const one   = int(1);
      const slots = indicesOf(array).slice(0, -1).map((i) =>
        array.getElseNull(i));

      for (const start of indicesOf(array)) {
        const at       = slots.findIndex((element, i) =>
          (i >= start) && (element?.equals(one) === true));
        const expected = (at < 0) ? null : at;

        for (const found of [
          array._model_locate(one, from(start)),
          array._model_locateSeq(build(one), from(start))
        ]) {
          expect((found === null) ? null : Number(found.value)).toBe(expected);
        }
      }
    });

  test('does not visit the elements before it', () => {
    const compared = [];

    /** An element which notes that it was compared. */
    class Noted extends FabricInt {
      /** @override */
      equals(other) {
        compared.push(this.value);
        return super.equals(other);
      }
    }

    const array = new FabricArray([1n, 2n, 3n, 4n].map((n) => new Noted(n)));

    expect(array._model_locate(int(3), from(2))?.value).toBe(2n);
    expect(compared).toStrictEqual([3n]);
  });
});

describe('the search methods', () => {
  const asInt = (r) => ((r === null) ? null : Number(r.value));
  const from  = (n) => new Map([['from', int(n)]]);

  test('`locate` and `locateLast` compare by the data model\'s equality', () => {
    const a = new FabricArray([int(1), str('1'), int(2), str('1')]);

    expect(asInt(a._model_locate(str('1')))).toBe(1);
    expect(asInt(a._model_locateLast(str('1')))).toBe(3);
    expect(a._model_locate(int(9))).toBeNull();
  });

  test('holes match nothing', () => {
    const a = build(int(1), { holes: 2 }, int(1));

    expect(asInt(a._model_locate(int(1), from(1)))).toBe(3);
    expect(asInt(a._model_locateLast(int(1), from(2)))).toBe(0);
  });

  test.each`
    label                    | items                              | seq                | from    | first   | last
    ${'plain'}               | ${[1, 2, 1, 2]}                    | ${[1, 2]}          | ${null} | ${0}    | ${2}
    ${'with from'}           | ${[1, 2, 1, 2]}                    | ${[1, 2]}          | ${1}    | ${2}    | ${0}
    ${'empty run'}           | ${[1, 2]}                          | ${[]}              | ${1}    | ${1}    | ${1}
    ${'empty run, no from'}  | ${[1, 2]}                          | ${[]}              | ${null} | ${0}    | ${2}
    ${'not found'}           | ${[1, 2]}                          | ${[2, 1]}          | ${null} | ${null} | ${null}
    ${'longer than it'}      | ${[1]}                             | ${[1, 1]}          | ${null} | ${null} | ${null}
    ${'past the end'}        | ${[1, 2]}                          | ${[2]}             | ${9}    | ${null} | ${1}
  `('`locateSeq` and `locateLastSeq`: $label',
    ({ items, seq, from: f, first, last }) => {
      const a        = new FabricArray(items.map(int));
      const s        = new FabricArray(seq.map(int));
      const keywords = (f === null) ? null : from(f);

      expect(asInt(a._model_locateSeq(s, keywords))).toBe(first);
      expect(asInt(a._model_locateLastSeq(s, keywords))).toBe(last);
    });

  test('a run is never found across a hole', () => {
    const a = build(int(1), { holes: 1 }, int(2), int(1), int(2));
    const s = new FabricArray([int(1), int(2)]);

    expect(asInt(a._model_locateSeq(s))).toBe(3);
    expect(a._model_startsWithSeq(s).value).toBe(false);
    expect(a._model_endsWithSeq(s).value).toBe(true);
  });

  test('the ends', () => {
    const a = new FabricArray([str('a'), str('b')]);

    expect(a._model_startsWith(str('a')).value).toBe(true);
    expect(a._model_endsWith(str('a')).value).toBe(false);
    expect(new FabricArray([])._model_endsWith(str('a')).value).toBe(false);
    expect(build({ holes: 1 }, str('a'))._model_startsWith(str('a')).value).toBe(false);
    expect(a._model_startsWithSeq(new FabricArray([])).value).toBe(true);
  });

  test('a run with a hole, or not an array, is an error', () => {
    const a = new FabricArray([int(1)]);

    expect(() => a._model_locateSeq(build(int(1), { holes: 1 })))
      .toThrow(new FlanRuntimeError(
        'Argument 1 of `.locateSeq()` must not have holes; index 1 is a hole.'));
    expect(() => a._model_endsWithSeq(str('a')))
      .toThrow(FlanRuntimeError);
  });

  test('`from` must be an `int`', () => {
    const a = new FabricArray([int(1)]);

    expect(() => a._model_locate(int(1), new Map([['from', str('x')]])))
      .toThrow(FlanRuntimeError);
  });

  test('`from` must not be negative', () => {
    const a     = new FabricArray([int(1)]);
    const error = new FlanRuntimeError(
      'Keyword argument `from` must not be negative; got `-2`.');

    expect(() => a._model_locate(int(1), from(-2))).toThrow(error);
    expect(() => a._model_locateLastSeq(a, from(-2))).toThrow(error);
  });
});
