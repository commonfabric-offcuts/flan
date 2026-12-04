import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricFunction, FabricInstance,
  FabricInt, FabricIota, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';
import { FabricOutputStream } from '@this/std-core';

const parse = (text) => Fval1Parser.parseOne(text);

/** @type {Array<string>} The two methods' names. */
const METHODS = ['==', '<=>'];

/**
 * Applies the two intra-type methods.
 *
 * @param {BaseFabricValue} a The receiver.
 * @param {BaseFabricValue} b The argument.
 * @returns {Array<*>} What `op ==` answers, as a JS boolean, and what
 *   `op <=>` answers, as the string of its symbol or `null` for `void`.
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
 * What the two methods answer for a four-way answer.
 *
 * @param {number} way The answer of `compareIntraType()`.
 * @returns {Array<*>} The two answers, as `answers()` gives them.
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
    ${'-0.'}                | ${'0.'}                 | ${0}
    ${'-infinity'}          | ${'infinity'}           | ${-1}
    ${'nan'}                | ${'nan'}                | ${NaN}
    ${'nan'}                | ${'infinity'}           | ${NaN}
    ${'0.'}                 | ${'nan'}                | ${NaN}
    ${'"a"'}                | ${'"ab"'}               | ${-1}
    ${'"\\u{ffff}"'}        | ${'"\\u{10000}"'}       | ${-1}
    ${'@b'}                 | ${'@a'}                 | ${1}
    ${'#0x[01]'}            | ${'#0x[01 00]'}         | ${-1}
    ${'#0x[h: 02]'}         | ${'#0x[h: 01 ff]'}      | ${1}
    ${'#0x[g: 02]'}         | ${'#0x[h: 01]'}         | ${-1}
    ${'#quant[m: 1]'}       | ${'#quant[m: 2]'}       | ${-1}
    ${'#quant[m: -0.]'}     | ${'#quant[m: 0.]'}      | ${0}
    ${'#quant[m: nan]'}     | ${'#quant[m: nan]'}     | ${NaN}
    ${'[]'}                 | ${'[]'}                 | ${0}
    ${'[1, 2, 3]'}          | ${'[1, 2, 3]'}          | ${0}
    ${'[1, 2, 3]'}          | ${'[1, 3, 0]'}          | ${-1}
    ${'[2, 0]'}             | ${'[1, 9]'}             | ${1}
    ${'[nan]'}              | ${'[nan]'}              | ${NaN}
    ${'[1, nan]'}           | ${'[2, nan]'}           | ${-1}
    ${'[1, nan]'}           | ${'[1, nan]'}           | ${NaN}
    ${'[1, nan, 2]'}        | ${'[1, nan, 1]'}        | ${NaN}
    ${'[nan, 1]'}           | ${'[0., 2]'}            | ${NaN}
    ${'[[1, [nan]]]'}       | ${'[[2, [1.]]]'}        | ${-1}
    ${'[[1, [nan]]]'}       | ${'[[1, [1.]]]'}        | ${NaN}
    ${'[void]'}             | ${'[void]'}             | ${0}
    ${'[void, void, 1]'}    | ${'[void, void, 2]'}    | ${-1}
    ${'[void, 1]'}          | ${'[0, 1]'}             | ${-1}
    ${'[0, 1]'}             | ${'[void, 1]'}          | ${1}
    ${'[void, 2]'}          | ${'[0, 1]'}             | ${-1}
    ${'[void, nan]'}        | ${'[0, nan]'}           | ${-1}
    ${'[void, nan]'}        | ${'[void, nan]'}        | ${NaN}
    ${'[1, void]'}          | ${'[1, undefined]'}     | ${-1}
    ${'{}'}                 | ${'{}'}                 | ${0}
    ${'{ a: 1, b: 2 }'}     | ${'{ b: 2, a: 1 }'}     | ${0}
    ${'{ a: 1, b: 2 }'}     | ${'{ a: 1, b: 3 }'}     | ${-1}
    ${'{ a: 2, b: 0 }'}     | ${'{ a: 1, b: 9 }'}     | ${1}
    ${'{ a: 0, b: nan }'}   | ${'{ a: 1, b: 1. }'}    | ${-1}
    ${'{ a: 1, b: nan }'}   | ${'{ a: 1, b: 1. }'}    | ${NaN}
    ${'{ a: nan, b: 1 }'}   | ${'{ a: 1., b: 2 }'}    | ${NaN}
    ${'#T@1(1)'}            | ${'#T@1(1)'}            | ${0}
    ${'#T@1(1)'}            | ${'#T@1(2)'}            | ${-1}
    ${'#T@1[nan]'}          | ${'#T@1[nan]'}          | ${NaN}
    ${'#T@1{ a: [2] }'}     | ${'#T@1{ a: [1] }'}     | ${1}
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
    one                     | two                     | message
    ${'1'}                  | ${'1.'}                 | ${'Cannot compare values of different types: `int`, `float`.'}
    ${'"1"'}                | ${'@"1"'}               | ${'Cannot compare values of different types: `string`, `symbol`.'}
    ${'null'}               | ${'undefined'}          | ${'Cannot compare values of different types: `null`, `undefined`.'}
    ${'[1]'}                | ${'{ a: 1 }'}           | ${'Cannot compare values of different types: `array`, `record`.'}
    ${'[]'}                 | ${'[1]'}                | ${'Cannot compare arrays of different lengths: 0, 1.'}
    ${'[1, 2, 3]'}          | ${'[1, 2]'}             | ${'Cannot compare arrays of different lengths: 3, 2.'}
    ${'[void]'}             | ${'[]'}                 | ${'Cannot compare arrays of different lengths: 1, 0.'}
    ${'[1]'}                | ${'[1.]'}               | ${'At `[0]`: Cannot compare values of different types: `int`, `float`.'}
    ${'[1, "x"]'}           | ${'[2, 5]'}             | ${'At `[1]`: Cannot compare values of different types: `string`, `int`.'}
    ${'[nan, "x"]'}         | ${'[nan, 5]'}           | ${'At `[1]`: Cannot compare values of different types: `string`, `int`.'}
    ${'[1, [2]]'}           | ${'[2, [2, 3]]'}        | ${'At `[1]`: Cannot compare arrays of different lengths: 1, 2.'}
    ${'{}'}                 | ${'{ a: 1 }'}           | ${'Cannot compare records of different keys: only one has `a`.'}
    ${'{ a: 1 }'}           | ${'{ b: 1 }'}           | ${'Cannot compare records of different keys: only one has `a`.'}
    ${'{ b: 1 }'}           | ${'{ a: 1 }'}           | ${'Cannot compare records of different keys: only one has `a`.'}
    ${'{ a: 1, c: 2 }'}     | ${'{ a: 1, b: 2, c: 3 }'} | ${'Cannot compare records of different keys: only one has `b`.'}
    ${'{ a: 1, b: 2, c: 3 }'} | ${'{ a: 1, b: 2 }'}   | ${'Cannot compare records of different keys: only one has `c`.'}
    ${'{ a: 1, b: "x" }'}   | ${'{ a: 2, b: 5 }'}     | ${'At `[@b]`: Cannot compare values of different types: `string`, `int`.'}
    ${'{ a: { b: 1 } }'}    | ${'{ a: { c: 1 } }'}    | ${'At `[@a]`: Cannot compare records of different keys: only one has `b`.'}
    ${'#T@1(1)'}            | ${'#U@1(1)'}            | ${'Cannot compare instances of different tags: `T@1`, `U@1`.'}
    ${'#T@1(1)'}            | ${'#T@2(1)'}            | ${'Cannot compare instances of different tags: `T@1`, `T@2`.'}
    ${'#T@1(1)'}            | ${'#T@1(1.)'}           | ${'At `.payload`: Cannot compare values of different types: `int`, `float`.'}
    ${'#T@1[1]'}            | ${'#T@1{ a: 1 }'}       | ${'At `.payload`: Cannot compare values of different types: `array`, `record`.'}
    ${'[#T@1(1)]'}          | ${'[#U@1(1)]'}          | ${'At `[0]`: Cannot compare instances of different tags: `T@1`, `U@1`.'}
    ${'#quant[m: 1]'}       | ${'#quant[s: 1]'}       | ${'Cannot compare quants of different units: `m`, `s`.'}
    ${'#quant[m: 1]'}       | ${'#quant[m: 1.]'}      | ${'Cannot compare values of different types: `int`, `float`.'}
    ${'[#quant[m: 1.]]'}    | ${'[#quant[s: 2.]]'}    | ${'At `[0]`: Cannot compare quants of different units: `m`, `s`.'}
    ${'[1, [2, 3]]'}        | ${'[1, [2, "x"]]'}      | ${'At `[1][1]`: Cannot compare values of different types: `int`, `string`.'}
    ${'[{ a: [1, 2] }]'}    | ${'[{ a: [1, @b] }]'}   | ${'At `[0][@a][1]`: Cannot compare values of different types: `int`, `symbol`.'}
    ${'{ "odd key": [1] }'} | ${'{ "odd key": ["x"] }'} | ${'At `[@"odd key"][0]`: Cannot compare values of different types: `int`, `string`.'}
    ${'{ "a\\"b": 1 }'}  | ${'{ "a\\"b": "x" }'}  | ${'At `[@"a\\"b"]`: Cannot compare values of different types: `int`, `string`.'}
    ${'[#T@1{ a: [1] }]'}   | ${'[#T@1{ a: ["s"] }]'} | ${'At `[0].payload[@a][0]`: Cannot compare values of different types: `int`, `string`.'}
    ${'[[void, [1]]]'}      | ${'[[void, [1, 2]]]'}   | ${'At `[0][1]`: Cannot compare arrays of different lengths: 1, 2.'}
  `('of $one and $two is the error $message', ({ one, two, message }) => {
    const a = parse(one);
    const b = parse(two);

    expect(() => a.compareIntraType(b)).toThrow(FabrivalRuntimeError);
    expect(() => a.compareIntraType(b)).toThrow(message);

    // Exactly the message: a mismatch at the top has no path, and one
    // among the parts has just its own.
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
    expect(() => b.compareIntraType(a)).toThrow(FabrivalRuntimeError);
    expect(() => b.equalsIntraType(a)).toThrow(FabrivalRuntimeError);
  });

  test('compares objects of one class by identity and sequence number, and not those of two', () => {
    const noop  = () => FabricBoolean.TRUE;
    const one   = new FabricFunction(new FabricIota(5n), 0, noop);
    const two   = new FabricFunction(new FabricIota(6n), 0, noop);
    const sink  = { printStr: () => null, printValue: () => null };
    const print = new FabricOutputStream(new FabricIota(7n), sink);

    expect(one.compareIntraType(one)).toBe(0);
    expect(one.equalsIntraType(one)).toBe(true);
    expect(one.equalsIntraType(two)).toBe(false);
    expect(one.compareIntraType(two)).toBe(-1);
    expect(two.compareIntraType(one)).toBe(1);
    expect(answers(one, two)).toStrictEqual(answersFor(-1));
    expect(() => one.compareIntraType(print)).toThrow(
      'Cannot compare objects of different classes: `Function`, `OutputStream`.');
    expect(() => print.equalsIntraType(one)).toThrow(
      'Cannot compare objects of different classes: `OutputStream`, `Function`.');
    expect(() => one.compareIntraType(one.iota)).toThrow(
      'Cannot compare values of different types: `object`, `iota`.');
    expect(one.iota.compareIntraType(two.iota)).toBe(-1);
    expect(one.iota.compareIntraType(one.iota)).toBe(0);
  });

  test('does not take a value with a `nan` in it as equal to itself', () => {
    for (const text of ['nan', '[nan]', '{ a: [1, nan] }', '#T@1(nan)', '#quant[m: nan]']) {
      const value = parse(text);

      expect(value.compareIntraType(value)).toBeNaN();
      expect(answers(value, value)).toStrictEqual([false, null]);
      expect(value.equals(value)).toBe(true);
    }
  });

  test('the ordering answers are not methods', () => {
    const one = /** @type {*} */ (parse('1'));

    for (const name of ['<', '<=', '>', '>=', '!=']) {
      expect(one[`_model_op ${name}`]).toBeUndefined();
    }
  });

  test('a value with parts compares each pair of them by the left one\'s own method', () => {
    /** @type {Array<Array<*>>} */
    const calls = [];

    /** Integer whose methods record their calls. */
    class RecorderInt extends FabricInt {
      /** @override */
      ['_model_op =='](other) {
        calls.push(['==', this, other]);
        return super['_model_op =='](other);
      }

      /** @override */
      ['_model_op <=>'](other) {
        calls.push(['<=>', this, other]);
        return super['_model_op <=>'](other);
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
      (a, b) => new FabricInstance(tag, new FabricArray([a, b]))
    ];

    for (const wrap of wraps) {
      const left  = wrap(left1, left2);
      const right = wrap(right1, right2);

      calls.length = 0;
      expect(left.compareIntraType(right)).toBe(-1);
      expect(calls).toStrictEqual(
        [['<=>', left1, right1], ['<=>', left2, right2]]);

      calls.length = 0;
      expect(left.equalsIntraType(right)).toBe(false);
      expect(calls).toStrictEqual(
        [['==', left1, right1], ['==', left2, right2]]);

      // The receiver's parts are the ones asked, not the argument's.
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
      expect(() => method.call(one, 1n)).toThrow(FabrivalArgError);
    }
  });

  describe('over a spread of values', () => {
    const texts = [
      'null', 'undefined', 'false', 'true', '-1', '0', '1', '-infinity',
      '-1.5', '-0.', '0.', '1.5', 'infinity', 'nan', '""', '"a"', '"b"',
      '@a', '@b', '#0x[]', '#0x[01]', '#0x[g: 01]', '#0x[h: 01]',
      '#quant[m: 1]', '#quant[m: 2]', '#quant[m: 1.]', '#quant[m: nan]',
      '#quant[s: 1]', '[]', '[1]', '[2]', '[1.]', '[nan]', '[void]',
      '[1, 2]', '[1, 3]', '[2, 1]', '[void, 1]', '[1, nan]', '[2., nan]',
      '[[1], [2]]', '[[1], [3]]', '[[1], [2.]]', '{}', '{ a: 1 }',
      '{ a: 2 }', '{ b: 1 }', '{ a: 1, b: 2 }', '{ a: 1, b: nan }',
      '{ a: [1] }', '{ a: [2] }', '#T@1(1)', '#T@1(2)', '#U@1(1)',
      '#T@1[1, nan]', '#T@1[1, 2.]'
    ];
    const values = texts.map(parse);

    /**
     * The answer for a pair, or `null` if the pair is an error.
     *
     * @param {BaseFabricValue} a The first value.
     * @param {BaseFabricValue} b The second value.
     * @returns {?number} The answer.
     */
    const way = (a, b) => {
      try {
        return a.compareIntraType(b);
      } catch (e) {
        if (!(e instanceof FabrivalRuntimeError)) {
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

    test('`op ==` is `true` exactly when `op <=>` answers `@"=="`, and both throw where either does', () => {
      for (const a of values) {
        for (const b of values) {
          const result = way(a, b);

          if (result === null) {
            for (const name of METHODS) {
              expect(() => /** @type {*} */ (a)[`_model_op ${name}`](b))
                .toThrow(FabrivalRuntimeError);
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
      ${'instances'} | ${(v) => new FabricInstance(tag, v)}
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
      expect(() => deep.compareIntraType(deep)).toThrow(message);
      // The count is as it was, after an error.
      expect(nested(wrap, max, 1n).compareIntraType(nested(wrap, max, 1n)))
        .toBe(0);
    });
  });
});
