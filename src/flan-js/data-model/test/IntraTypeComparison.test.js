import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricFunction, FabricInt,
  FabricIota, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricOutputStream } from '@this/std-core';

const parse = (text) => Fval1Parser.parseOne(text);

/** @type {Array<string>} The two methods' names. */
const METHODS = ['==', '<=>'];

/**
 * Applies the two intra-type methods.
 *
 * @param {BaseFabricValue} a The receiver.
 * @param {BaseFabricValue} b The argument.
 * @returns {Array<*>} What `op ==` returns, as a JS boolean, and what `op <=>`
 *   returns, as the string of its symbol or `null` for `void`.
 */
const answers = (a, b) => {
  const equal = /** @type {*} */ (a)['_model_op =='](b);
  const order = /** @type {*} */ (a)['_model_op <=>'](b);

  expect(equal).toBe(FabricBoolean.from(equal.value));

  if (order !== null) {
    expect(order).toBeInstanceOf(FabricSymbol);
  }

  return [equal.value, (order === null) ? null : order.string];
};

/**
 * What the two methods return for a four-way result.
 *
 * @param {number} way The result of `compareIntraType()`.
 * @returns {Array<*>} The two results, as `answers()` gives them.
 */
const answersFor = (way) =>
  [way === 0, Number.isNaN(way) ? null : ['<', '==', '>'][way + 1]];

describe('compareIntraType()', () => {
  test.each`
    one                     | two                     | expected
    ${'null'}               | ${'null'}               | ${0}
    ${'undefined'}          | ${'undefined'}          | ${0}
    ${'false'}              | ${'true'}               | ${-1}
    ${'2'}                  | ${'10'}                 | ${-1}
    ${'10'}                 | ${'2'}                  | ${1}
    ${'2.5'}                | ${'2.5'}                | ${0}
    ${'-0.0'}                | ${'0.0'}                 | ${0}
    ${'-infinity'}          | ${'infinity'}           | ${-1}
    ${'nan'}                | ${'nan'}                | ${NaN}
    ${'nan'}                | ${'infinity'}           | ${NaN}
    ${'0.0'}                 | ${'nan'}                | ${NaN}
    ${'"a"'}                | ${'"ab"'}               | ${-1}
    ${'"\\u{ffff}"'}        | ${'"\\u{10000}"'}       | ${-1}
    ${'@b'}                 | ${'@a'}                 | ${1}
    ${'#0x[01]'}            | ${'#0x[01 00]'}         | ${-1}
    ${'#0x[h: 02]'}         | ${'#0x[h: 01 ff]'}      | ${1}
    ${'#0x[g: 02]'}         | ${'#0x[h: 01]'}         | ${-1}
    ${'#quant(m: 1)'}       | ${'#quant(m: 2)'}       | ${-1}
    ${'#quant(m: -0.0)'}     | ${'#quant(m: 0.0)'}      | ${0}
    ${'#quant(m: nan)'}     | ${'#quant(m: nan)'}     | ${NaN}
    ${'[]'}                 | ${'[]'}                 | ${0}
    ${'[1, 2, 3]'}          | ${'[1, 2, 3]'}          | ${0}
    ${'[1, 2, 3]'}          | ${'[1, 3, 0]'}          | ${-1}
    ${'[2, 0]'}             | ${'[1, 9]'}             | ${1}
    ${'[]'}                 | ${'[1]'}                | ${-1}
    ${'[1, 2, 3]'}          | ${'[1, 2]'}             | ${1}
    ${'[1]'}                | ${'[1, 0]'}             | ${-1}
    ${'[hole]'}             | ${'[]'}                 | ${1}
    ${'[1]'}                | ${'[1.0]'}               | ${1}
    ${'[1, "x"]'}           | ${'[2, 5]'}             | ${-1}
    ${'[nan, "x"]'}         | ${'[nan, 5]'}           | ${1}
    ${'[1, [2]]'}           | ${'[2, [2, 3]]'}        | ${-1}
    ${'[nan]'}              | ${'[nan]'}              | ${0}
    ${'[-0.0]'}              | ${'[0.0]'}               | ${-1}
    ${'[1, nan]'}           | ${'[2, nan]'}           | ${-1}
    ${'[1, nan]'}           | ${'[1, nan]'}           | ${0}
    ${'[1, nan, 2]'}        | ${'[1, nan, 1]'}        | ${1}
    ${'[nan, 1]'}           | ${'[0.0, 2]'}            | ${1}
    ${'[[1, [nan]]]'}       | ${'[[2, [1.0]]]'}        | ${-1}
    ${'[[1, [nan]]]'}       | ${'[[1, [1.0]]]'}        | ${1}
    ${'[hole]'}             | ${'[hole]'}             | ${0}
    ${'[hole, hole, 1]'}    | ${'[hole, hole, 2]'}    | ${-1}
    ${'[hole, 1]'}          | ${'[0, 1]'}             | ${-1}
    ${'[0, 1]'}             | ${'[hole, 1]'}          | ${1}
    ${'[hole, 2]'}          | ${'[0, 1]'}             | ${-1}
    ${'[hole, nan]'}        | ${'[0, nan]'}           | ${-1}
    ${'[hole, nan]'}        | ${'[hole, nan]'}        | ${0}
    ${'[1, hole]'}          | ${'[1, undefined]'}     | ${-1}
    ${'{}'}                 | ${'{}'}                 | ${0}
    ${'{ a: 1, b: 2 }'}     | ${'{ b: 2, a: 1 }'}     | ${0}
    ${'{ a: 1, b: 2 }'}     | ${'{ a: 1, b: 3 }'}     | ${-1}
    ${'{ a: 2, b: 0 }'}     | ${'{ a: 1, b: 9 }'}     | ${1}
    ${'{}'}                 | ${'{ a: 1 }'}           | ${-1}
    ${'{ a: 1 }'}           | ${'{ b: 1 }'}           | ${-1}
    ${'{ a: 1, c: 2 }'}     | ${'{ a: 1, b: 2, c: 3 }'} | ${1}
    ${'{ a: 1, b: "x" }'}   | ${'{ a: 2, b: 5 }'}     | ${-1}
    ${'{ a: 0, b: nan }'}   | ${'{ a: 1, b: 1.0 }'}    | ${-1}
    ${'{ a: 1, b: nan }'}   | ${'{ a: 1, b: 1.0 }'}    | ${1}
    ${'{ a: nan, b: 1 }'}   | ${'{ a: 1.0, b: 2 }'}    | ${1}
    ${'#T@1(1)'}            | ${'#T@1(1)'}            | ${0}
    ${'#T@1(1)'}            | ${'#T@1(2)'}            | ${-1}
    ${'#T@1(1)'}            | ${'#U@1(1)'}            | ${-1}
    ${'#T@1(1)'}            | ${'#T@2(1)'}            | ${-1}
    ${'#T@1(1)'}            | ${'#T@1(1.0)'}           | ${1}
    ${'#T@1[nan]'}          | ${'#T@1[nan]'}          | ${0}
    ${'#T@1{ a: [2] }'}     | ${'#T@1{ a: [1] }'}     | ${1}
    ${'[#quant(m: 1.0)]'}    | ${'[#quant(s: 2.0)]'}    | ${-1}
    ${'[#quant(m: 1)]'}     | ${'[#quant(m: 1.0)]'}    | ${1}
  `('of $one and $two is $expected', ({ one, two, expected }) => {
    const a = parse(one);
    const b = parse(two);

    expect(a.compareIntraType(b)).toBe(expected);
    expect(b.compareIntraType(a))
      .toBe(Number.isNaN(expected) ? NaN : -expected + 0);
    expect(answers(a, b)).toStrictEqual(answersFor(expected));
    expect(a.equalsIntraType(b)).toBe(expected === 0);
    expect(b.equalsIntraType(a)).toBe(expected === 0);
  });

  test.each`
    one                     | two                     | expected
    ${'[]'}                 | ${'[1]'}                | ${-1}
    ${'[1, "x"]'}           | ${'[2, 5]'}             | ${-1}
    ${'{ a: 1 }'}           | ${'{ b: 1 }'}           | ${-1}
    ${'#T@1(1)'}            | ${'#U@1(1)'}            | ${-1}
    ${'[nan]'}              | ${'[nan]'}              | ${0}
    ${'[-0.0]'}              | ${'[0.0]'}               | ${-1}
    ${'{ a: [nan, "x"] }'}  | ${'{ a: [nan, 5] }'}    | ${1}
  `('of the array, record, or pickle $one and $two is the inter-type result, $expected', ({ one, two, expected }) => {
    const a = parse(one);
    const b = parse(two);

    expect(a.compareIntraType(b)).toBe(a.compare(b));
    expect(a.compareIntraType(b)).toBe(expected);
    expect(a.equalsIntraType(b)).toBe(a.equals(b));
  });

  test.each`
    one                     | two                     | message
    ${'1'}                  | ${'1.0'}                 | ${'Cannot compare a value of class `Int` with one of class `Float`.'}
    ${'"1"'}                | ${'@"1"'}               | ${'Cannot compare a value of class `String` with one of class `Symbol`.'}
    ${'null'}               | ${'undefined'}          | ${'Cannot compare a value of class `Null` with one of class `Undefined`.'}
    ${'[1]'}                | ${'{ a: 1 }'}           | ${'Cannot compare a value of class `Array` with one of class `Record`.'}
    ${'#T@1(1)'}            | ${'[1]'}                | ${'Cannot compare a value of class `Pickle` with one of class `Array`.'}
    ${'#quant(m: 1)'}       | ${'#quant(s: 1)'}       | ${'Cannot compare quants of different units: `m`, `s`.'}
    ${'#quant(m: 1)'}       | ${'#quant(m: 1.0)'}      | ${'Cannot compare a value of class `Int` with one of class `Float`.'}
  `('of $one and $two is the error $message', ({ one, two, message }) => {
    const a = parse(one);
    const b = parse(two);

    expect(() => a.compareIntraType(b)).toThrow(FlanRuntimeError);

    // Exactly the message.
    try {
      a.equalsIntraType(b);
    } catch (e) {
      expect(/** @type {Error} */ (e).message).toBe(message);
    }

    for (const name of METHODS) {
      expect(() => /** @type {*} */ (a)[`_model_op ${name}`](b))
        .toThrow(message);
    }

    expect(() => a.equalsIntraType(b)).toThrow(message);

    // The other way is an error too.
    expect(() => b.compareIntraType(a)).toThrow(FlanRuntimeError);
    expect(() => b.equalsIntraType(a)).toThrow(FlanRuntimeError);
  });

  test('compares objects by identity, and orders them by class and sequence number, of any classes', () => {
    const noop  = () => FabricBoolean.TRUE;
    const one   = new FabricFunction(new FabricIota(5n), 0, noop);
    const two   = new FabricFunction(new FabricIota(6n), 0, noop);
    const sink  = { printStr: () => null, printValue: () => null };
    const print = new FabricOutputStream(new FabricIota(4n), sink);

    expect(one.compareIntraType(one)).toBe(0);
    expect(one.equalsIntraType(one)).toBe(true);
    expect(one.equalsIntraType(two)).toBe(false);
    expect(one.compareIntraType(two)).toBe(-1);
    expect(two.compareIntraType(one)).toBe(1);
    expect(answers(one, two)).toStrictEqual(answersFor(-1));

    // `Function` is before `OutputStream`, whatever the sequence numbers.
    expect(one.compareIntraType(print)).toBe(-1);
    expect(print.compareIntraType(one)).toBe(1);
    expect(print.equalsIntraType(one)).toBe(false);
    expect(answers(print, one)).toStrictEqual(answersFor(1));
    expect(() => one.compareIntraType(one.iota)).toThrow(
      'Cannot compare a value of class `Function` with one of class `Iota`.');
    expect(one.iota.compareIntraType(two.iota)).toBe(-1);
    expect(one.iota.compareIntraType(one.iota)).toBe(0);
  });

  test('does not take a `float` or `quant` with a `nan` as equal to itself, but does a value which holds one', () => {
    for (const text of ['nan', '#quant(m: nan)']) {
      const value = parse(text);

      expect(value.compareIntraType(value)).toBeNaN();
      expect(answers(value, value)).toStrictEqual([false, null]);
      expect(value.equals(value)).toBe(true);
    }

    for (const text of ['[nan]', '{ a: [1, nan] }', '#T@1(nan)', '[#quant(m: nan)]']) {
      const value = parse(text);
      const same  = parse(text);

      expect(value.compareIntraType(value)).toBe(0);
      expect(value.compareIntraType(same)).toBe(0);
      expect(answers(value, same)).toStrictEqual([true, '==']);
    }
  });

  test('there are no methods for the other ordering operators', () => {
    const one = /** @type {*} */ (parse('1'));

    for (const name of ['<', '<=', '>', '>=', '!=']) {
      expect(one[`_model_op ${name}`]).toBeUndefined();
    }
  });

  test('a value with parts compares its parts by the inter-type comparisons, each by the left one\'s own method', () => {
    /** @type {Array<Array<*>>} */
    const calls = [];

    /** Integer whose methods record their calls. */
    class RecorderInt extends FabricInt {
      /** @override */
      ['_model_op :==:'](other) {
        calls.push([':==:', this, other]);
        return super['_model_op :==:'](other);
      }

      /** @override */
      ['_model_op :<=>:'](other) {
        calls.push([':<=>:', this, other]);
        return super['_model_op :<=>:'](other);
      }
    }

    const tag    = new FabricSymbol('T@1');
    const left1  = new RecorderInt(1n);
    const left2  = new RecorderInt(2n);
    const right1 = new FabricInt(1n);
    const right2 = new FabricInt(3n);
    const wraps  = [
      (a, b) => new FabricArray([a, b]),
      (a, b) => new FabricRecord([['a', a], ['b', b]]),
      (a, b) => new FabricPickle(tag, new FabricArray([a, b]))
    ];

    for (const wrap of wraps) {
      const left  = wrap(left1, left2);
      const right = wrap(right1, right2);

      calls.length = 0;
      expect(left.compareIntraType(right)).toBe(-1);
      expect(calls).toStrictEqual(
        [[':<=>:', left1, right1], [':<=>:', left2, right2]]);

      calls.length = 0;
      expect(left.equalsIntraType(right)).toBe(false);
      expect(calls).toStrictEqual(
        [[':==:', left1, right1], [':==:', left2, right2]]);

      // The methods called are those of the receiver's parts, not the
      // argument's.
      calls.length = 0;
      expect(right.compareIntraType(left)).toBe(1);
      expect(right.equalsIntraType(left)).toBe(false);
      expect(calls).toStrictEqual([]);
    }
  });

  test('each method takes one argument, which must be a value', () => {
    const one = parse('1');

    for (const name of METHODS) {
      const method = /** @type {*} */ (one)[`_model_op ${name}`];

      expect(method).toHaveLength(1);
      expect(() => method.call(one, 1n)).toThrow(FlanArgError);
    }
  });

  describe('over a spread of values', () => {
    const texts = [
      'null', 'undefined', 'false', 'true', '-1', '0', '1', '-infinity',
      '-1.5', '-0.0', '0.0', '1.5', 'infinity', 'nan', '""', '"a"', '"b"',
      '@a', '@b', '#0x[]', '#0x[01]', '#0x[g: 01]', '#0x[h: 01]',
      '#quant(m: 1)', '#quant(m: 2)', '#quant(m: 1.0)', '#quant(m: nan)',
      '#quant(s: 1)', '[]', '[1]', '[2]', '[1.0]', '[nan]', '[hole]',
      '[1, 2]', '[1, 3]', '[2, 1]', '[hole, 1]', '[1, nan]', '[2.0, nan]',
      '[[1], [2]]', '[[1], [3]]', '[[1], [2.0]]', '{}', '{ a: 1 }',
      '{ a: 2 }', '{ b: 1 }', '{ a: 1, b: 2 }', '{ a: 1, b: nan }',
      '{ a: [1] }', '{ a: [2] }', '#T@1(1)', '#T@1(2)', '#U@1(1)',
      '#T@1[1, nan]', '#T@1[1, 2.0]'
    ];
    const values = texts.map(parse);

    /**
     * The result for a pair, or `null` if the pair is an error.
     *
     * @param {BaseFabricValue} a The first value.
     * @param {BaseFabricValue} b The second value.
     * @returns {?number} The result.
     */
    const way = (a, b) => {
      try {
        return a.compareIntraType(b);
      } catch (e) {
        if (!(e instanceof FlanRuntimeError)) {
          throw e;
        }

        return null;
      }
    };

    test('every pair is an error both ways, or mirrors itself', () => {
      for (const a of values) {
        for (const b of values) {
          const forward  = way(a, b);
          const backward = way(b, a);

          if (forward === null) {
            expect(backward).toBeNull();
          } else if (Number.isNaN(forward)) {
            expect(backward).toBeNaN();
          } else {
            expect([-1, 0, 1]).toContain(forward);
            expect(backward).toBe(-forward + 0);
          }
        }
      }
    });

    test('`op ==` is `true` exactly when `op <=>` returns `@"=="`, and both throw where either does', () => {
      for (const a of values) {
        for (const b of values) {
          const result = way(a, b);

          if (result === null) {
            for (const name of METHODS) {
              expect(() => /** @type {*} */ (a)[`_model_op ${name}`](b))
                .toThrow(FlanRuntimeError);
            }
          } else {
            const [equal, order] = answers(a, b);

            expect([equal, order]).toStrictEqual(answersFor(result));
            expect(equal).toBe(order === '==');
            expect(a.equalsIntraType(b)).toBe(result === 0);
          }
        }
      }
    });

    test('equal by the rule means equal in the total order, but for the zeros', () => {
      for (const a of values) {
        for (const b of values) {
          if (way(a, b) === 0) {
            const zeros = /-0\./.test(texts[values.indexOf(a)])
              !== /-0\./.test(texts[values.indexOf(b)]);

            expect(a.equals(b)).toBe(!zeros);
          }
        }
      }
    });

    test('only `float`s and `quant`s differ from the inter-type order, and only they are errors within a type', () => {
      for (const a of values) {
        for (const b of values) {
          if ((a.typeName !== b.typeName)
              || (a.typeName === 'float') || (a.typeName === 'quant')) {
            continue;
          }

          expect(way(a, b)).toBe(a.compare(b));
          expect(a.equalsIntraType(b)).toBe(a.equals(b));
        }
      }
    });

    test('the order is transitive among the ordered', () => {
      for (const a of values) {
        for (const b of values) {
          if (way(a, b) !== -1) {
            continue;
          }

          for (const c of values) {
            if (way(b, c) === -1) {
              expect(way(a, c)).toBe(-1);
            }
          }
        }
      }
    });
  });

  describe('of deeply nested values', () => {
    const max = BaseFabricValue.MAX_EQUALS_DEPTH;
    const tag = new FabricSymbol('T@1');

    /**
     * Makes a value nested to a depth around an `int`.
     *
     * @param {(value: BaseFabricValue) => BaseFabricValue} wrap Function
     *   which makes one level.
     * @param {number} depth The depth.
     * @param {bigint} core The `int` at the bottom.
     * @returns {BaseFabricValue} The value.
     */
    const nested = (wrap, depth, core) => {
      let value = /** @type {BaseFabricValue} */ (new FabricInt(core));

      for (let i = 0; i < depth; i++) {
        value = wrap(value);
      }

      return value;
    };

    test.each`
      label          | wrap
      ${'arrays'}    | ${(v) => new FabricArray([v])}
      ${'records'}   | ${(v) => new FabricRecord([['a', v]])}
      ${'pickles'}   | ${(v) => new FabricPickle(tag, v)}
    `('goes $label deep to the limit, and throws past it', ({ wrap }) => {
      const message =
        `Cannot compare the values: nesting too deep: more than ${max} levels.`;

      expect(nested(wrap, max, 1n).compareIntraType(nested(wrap, max, 2n)))
        .toBe(-1);
      expect(nested(wrap, max, 1n).equalsIntraType(nested(wrap, max, 1n)))
        .toBe(true);

      const deep  = nested(wrap, max + 1, 1n);
      const other = nested(wrap, max + 1, 1n);

      expect(() => deep.compareIntraType(other)).toThrow(message);
      expect(() => deep.equalsIntraType(other)).toThrow(message);
      // A value is equal to itself without going through it, as by the
      // inter-type comparisons.
      expect(deep.compareIntraType(deep)).toBe(0);
      // A difference above the limit settles it, as by the inter-type
      // comparisons.
      expect(new FabricArray([new FabricInt(1n), deep])
        .compareIntraType(new FabricArray([new FabricInt(2n), other])))
        .toBe(-1);
      // The count is as it was, after an error.
      expect(nested(wrap, max, 1n).compareIntraType(nested(wrap, max, 1n)))
        .toBe(0);
    });
  });
});
