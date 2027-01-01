import {
  BaseFabricValue, FabricArray, FabricBlob, FabricHash, FabricInt, FabricIota,
  FabricPickle, FabricQuant, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { IdentifierUtil } from '@this/text-syntax';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Makes a vat with both of its streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () => new Vat(
  StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  prepare(text).evaluate(envOf(vat));

/**
 * Gets one of the intrinsics object's comparison methods, as a function of
 * its two arguments.
 *
 * @param {Vat} vat The vat whose standard global environment binds the
 *   intrinsics object.
 * @param {string} operator The comparison's operator.
 * @returns {(a: BaseFabricValue, b: BaseFabricValue) => *} The method.
 */
const intrinsic = (vat, operator) => {
  const object = /** @type {*} */ (evaluate(vat, 'intrinsics'));

  return (a, b) => object[`_model_infix ${operator}`](a, b);
};

/**
 * Values in the total order, least first: each entry is the texts of values
 * which are equal to each other, and the values of an entry are before those
 * of every later entry. The types are in the order of their classes' names,
 * but for objects, which are after all the others; the `iota`s are in the
 * order of their sequence numbers, and the objects in the order of their
 * classes' names, and then of their sequence numbers (the built-in objects'
 * being before any other).
 */
const IN_ORDER = [
  // array
  ['[]'], ['[hole]'], ['[hole, hole]', '[hole * 2]'], ['[hole * 3]'],
  ['[hole, 1]'], ['[[]]'], ['[[], 1]'], ['[[1]]'], ['[#0x[]]'], ['[1.5]'],
  ['[1]'], ['[1, hole]'], ['[1, 1]'], ['[1, 2]'], ['[2]'], ['["a"]'],
  ['[undefined]'],
  // blob
  ['#0x[]'], ['#0x[00]'], ['#0x[0001]'], ['#0x[01]'], ['#0x[7f]'],
  ['#0x[80]'], ['#0x[ff]'],
  // boolean
  ['false'], ['true'],
  // char
  ['#char(0)', '#char("\\u{0}")'], ['#char("Z")'], ['#char("a")', '#char(97)'],
  ['#char("\\u{d800}")'], ['#char("\\u{ffff}")'], ['#char("\\u{1f600}")'],
  // float
  ['-infinity'], ['-1e300'], ['-1.5'], ['-5e-324'], ['-0.0'], ['0.0', '0.0'],
  ['5e-324'], ['1.0', '1.0', '1e0'], ['1e300'], ['infinity', '+infinity'],
  ['nan'],
  // hash
  ['#0x[g: 02]'], ['#0x[h: 01]'], ['#0x[h: 0100]'], ['#0x[h: 02]'],
  // int
  ['-1180591620717411303424'], ['-5'], ['0', '-0'], ['1'], ['2'],
  ['1180591620717411303424'],
  // iota
  ['intrinsics.iota'], ['stderr.iota'], ['stdout.iota'],
  // message
  ['#.(@"")()'], ['#.a()', 'intrinsics.message(@a, [])'],
  ['#.a(j: 1, k: 2)', '#.a(k: 2, j: 1)'], ['#.a(k: 1)'], ['#.a(k: 2)'],
  ['#.a([])'], ['#.a(1)', 'intrinsics.message(@a, [1], {})'],
  ['#.a(1, k: 0)'], ['#.a(1, 2)'], ['#.a(2)'], ['#.b()'], ['#."op +"()'],
  // null
  ['null'],
  // pickle
  ['#A@1(2)'], ['#B@1(1)'], ['#B@1(2)'], ['#B@1("a")'], ['#B@2(0)'],
  // quant
  ['#quant(m: nan)'], ['#quant(m: 1)'], ['#quant(m: 2)'], ['#quant(s: -1.0)'],
  ['#quant(s: 0)'],
  // record
  ['{}'], ['{ a: 1 }'], ['{ a: 1, b: 0 }', '{ b: 0, a: 1 }'], ['{ a: 2 }'],
  ['{ a: "x" }'], ['{ b: 0 }'], ['{ "\\u{e000}": 0 }'], ['{ "\\u{1f600}": 0 }'],
  // string
  ['""'], ['"a"'], ['"ab"'], ['"b"'], ['"\\u{d800}"'], ['"\\u{d800}a"'],
  ['"\\u{dfff}"'], ['"\\u{e000}"'], ['"\\u{ffff}"'], ['"\\u{10000}"'],
  ['"\\u{1f600}"'], ['"\\u{1f600}a"'],
  // symbol
  ['@a'], ['@ab'], ['@b'],
  // undefined
  ['undefined'],
  // object: of the classes `Function`, `Intrinsics`, `OutputStream`,
  // `metaclass Int`, and `metaclass OutputStream`
  ['fn () => 1'], ['intrinsics'], ['stderr'], ['stdout'], ['(1).class'],
  ['stdout.class']
];

describe('the total order', () => {
  const vat = newVat();

  /** @type {Array<{ text: string, rank: number, value: BaseFabricValue }>} */
  const items = [];

  IN_ORDER.forEach((texts, rank) => {
    for (const text of texts) {
      items.push({ text, rank, value: evaluate(vat, text) });
    }
  });

  const lt  = intrinsic(vat, ':<:');
  const le  = intrinsic(vat, ':<=:');
  const gt  = intrinsic(vat, ':>:');
  const ge  = intrinsic(vat, ':>=:');
  const cmp = intrinsic(vat, ':<=>:');

  test('lists a value of every type', () => {
    const types = new Set(items.map(({ value }) => value.typeName));

    expect([...types].sort()).toStrictEqual(BaseFabricValue.typeNames);
  });

  test('has the types in the order of their classes\' names, objects last', () => {
    const types = [];

    for (const { value } of items) {
      if (types.at(-1) !== value.typeName) {
        types.push(value.typeName);
      }
    }

    expect(types).toStrictEqual([
      'array', 'blob', 'boolean', 'char', 'float', 'hash', 'int', 'iota',
      'message', 'null', 'pickle', 'quant', 'record', 'string', 'symbol',
      'undefined', 'object'
    ]);
  });

  test('`compare()` puts every pair of the values in the order listed', () => {
    for (const a of items) {
      for (const b of items) {
        const expected = Math.sign(a.rank - b.rank);
        const got      = a.value.compare(b.value);

        if (got !== expected) {
          throw new Error(`${a.text} against ${b.text}: ${got}`);
        }
      }
    }
  });

  test('`compare()` is `0` exactly when `equals()` is `true`', () => {
    for (const a of items) {
      for (const b of items) {
        const equal = a.value.equals(b.value);

        if ((a.value.compare(b.value) === 0) !== equal) {
          throw new Error(`${a.text} against ${b.text}: equals() ${equal}`);
        }
      }
    }
  });

  test('`compare()` of a pair is the opposite of that of the pair reversed', () => {
    for (const a of items) {
      for (const b of items) {
        // `0 - x`, since `-0` is not `0` to the comparison below.
        if (a.value.compare(b.value) !== (0 - b.value.compare(a.value))) {
          throw new Error(`${a.text} against ${b.text}`);
        }
      }
    }
  });

  test('`compare()` is transitive over triples of the values', () => {
    // Every triple of a spread of the values, one or two of each type.
    const some = items.filter((item_unused, at) => (at % 3) === 0);

    for (const a of some) {
      for (const b of some) {
        for (const c of some) {
          const ab = a.value.compare(b.value);
          const bc = b.value.compare(c.value);

          if ((ab <= 0) && (bc <= 0)) {
            const ac       = a.value.compare(c.value);
            const expected = ((ab === 0) && (bc === 0)) ? 0 : -1;

            if (ac !== expected) {
              throw new Error(`${a.text}, ${b.text}, ${c.text}: ${ac}`);
            }
          }
        }
      }
    }
  });

  test('the four functions return what the order gives, for every pair', () => {
    for (const a of items) {
      for (const b of items) {
        const sign = Math.sign(a.rank - b.rank);
        const got  = [lt, le, gt, ge].map((func) => {
          return func(a.value, b.value).value;
        });

        if ((got[0] !== (sign < 0)) || (got[1] !== (sign <= 0))
            || (got[2] !== (sign > 0)) || (got[3] !== (sign >= 0))) {
          throw new Error(`${a.text} against ${b.text}: ${got}`);
        }
      }
    }
  });

  test('the trinary compare returns what the order gives, for every pair', () => {
    for (const a of items) {
      for (const b of items) {
        const expected = ['<', '==', '>'][Math.sign(a.rank - b.rank) + 1];
        const got      = cmp(a.value, b.value);

        if ((got.typeName !== 'symbol') || (got.string !== expected)) {
          throw new Error(`${a.text} against ${b.text}: ${got.string}`);
        }

        if (a.value.typeName === b.value.typeName) {
          const direct =
            /** @type {*} */ (a.value['_model_op :<=>:'](b.value));
          const equal  =
            /** @type {*} */ (a.value['_model_op :==:'](b.value));

          expect(direct.typeName).toBe('symbol');
          expect(direct.string).toBe(expected);
          // `@"=="` exactly when the method `op :==:` returns `true`.
          expect(equal.value).toBe(expected === '==');
        }
      }
    }
  });

  test('`op :<=:` is `op :<:` or `op :==:`, for every pair', () => {
    for (const a of items) {
      for (const b of items) {
        const before = lt(a.value, b.value).value;
        const equal  = a.value.equals(b.value);

        expect(le(a.value, b.value).value)
          .toBe(before || equal);
        expect(before && equal).toBe(false);
      }
    }
  });

  test('no value has a method `op :<:`, `op :<=:`, `op :>:`, or `op :>=:`', () => {
    for (const { value } of items) {
      for (const name of ['op :<:', 'op :<=:', 'op :>:', 'op :>=:']) {
        expect(/** @type {*} */ (value)[`_model_${name}`]).toBeUndefined();
      }
    }

    expect(() => evaluate(vat, '(1)."op :<:"(2)')).toThrow(
      'Cannot call `."op :<:"()` on a value of class `Int`.');
  });

  test('the method throws for an argument of another type', () => {
    for (const a of items) {
      for (const b of items) {
        if (a.value.typeName !== b.value.typeName) {
          const message = 'Cannot compare a value of class'
            + ` \`${IdentifierUtil.loneNameTextOf(a.value.className)}\` with one`
            + ` of class \`${IdentifierUtil.loneNameTextOf(b.value.className)}\`.`;

          expect(() => a.value['_model_op :<=>:'](b.value)).toThrow(message);
          expect(() => a.value['_model_op :<=>:'](b.value))
            .toThrow(FlanRuntimeError);
        }
      }
    }
  });

  test('orders the `iota`s and objects a program makes by sequence number', () => {
    const own   = newVat();
    const first = evaluate(own, 'intrinsics.iota()');
    const next  = evaluate(own, 'intrinsics.iota()');
    const built = evaluate(own, 'stdout.iota');

    expect(first.compare(next)).toBe(-1);
    expect(next.compare(first)).toBe(1);
    expect(built.compare(first)).toBe(-1);
    expect(first.compare(first)).toBe(0);
    expect(new FabricIota(5n, 'z').compare(new FabricIota(6n, 'a'))).toBe(-1);
  });

  test('orders long arrays with runs of holes by their items', () => {
    /**
     * Makes an array of a length with `int`s at some indices.
     *
     * @param {number} length The length.
     * @param {Array<Array<number>>} pairs Each index and its `int`.
     * @returns {FabricArray} The array.
     */
    const sparse = (length, pairs) => {
      const elements = [];

      elements.length = length;

      for (const [index, n] of pairs) {
        elements[index] = new FabricInt(BigInt(n));
      }

      return new FabricArray(elements);
    };

    const big = 1_000_000_000;

    expect(sparse(big, []).compare(sparse(big, []))).toBe(0);
    expect(sparse(big, []).compare(sparse(big + 1, []))).toBe(-1);
    expect(sparse(big, [[big - 1, 1]]).compare(sparse(big, []))).toBe(1);
    expect(sparse(big, [[5, 1]]).compare(sparse(big, [[6, 1]]))).toBe(1);
    expect(sparse(big, [[5, 1], [big - 1, 2]])
      .compare(sparse(big, [[5, 1], [big - 1, 3]]))).toBe(-1);
    expect(sparse(big, [[5, 1], [big - 1, 2]])
      .compare(sparse(big, [[5, 1], [big - 1, 2]]))).toBe(0);
    expect(sparse(big, [[5, 1]]).compare(sparse(7, [[5, 1]]))).toBe(1);
  });

  test('the methods check their argument count', () => {
    expect(() => evaluate(vat, 'intrinsics."infix :<:"(1)')).toThrow(
      'Method `."infix :<:"()` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics."infix :>=:"(1, 2, 3)')).toThrow(
      'Method `."infix :>=:"()` takes 2 arguments; got 3.');
    expect(() => evaluate(vat, 'intrinsics."infix :<=>:"()')).toThrow(
      'Method `."infix :<=>:"()` takes 2 arguments; got 0.');
  });
});

describe('a value with parts orders each pair of them by the left one\'s method `op :<=>:`', () => {
  /** @type {Array<Array<BaseFabricValue>>} */
  let calls = [];

  /** Integer whose method records its calls. */
  class RecorderInt extends FabricInt {
    /** @override */
    ['_model_op :<=>:'](other) {
      calls.push([this, other]);
      return super['_model_op :<=>:'](other);
    }
  }

  /** Symbol whose method records its calls. */
  class RecorderSymbol extends FabricSymbol {
    /** @override */
    ['_model_op :<=>:'](other) {
      calls.push([this, other]);
      return super['_model_op :<=>:'](other);
    }
  }

  /** Integer whose method finds it to be after any integer. */
  class LastInt extends FabricInt {
    /** @override */
    ['_model_op :<=>:'](other_unused) {
      return new FabricSymbol('>');
    }
  }

  const int = (/** @type {number} */ n) => new FabricInt(BigInt(n));
  const sym = (/** @type {string} */ s) => new FabricSymbol(s);

  beforeEach(() => {
    calls = [];
  });

  test.each`
    label                   | make
    ${'an array'}           | ${(part) => new FabricArray([int(0), part])}
    ${'a record'}           | ${(part) => new FabricRecord([['a', int(0)], ['b', part]])}
    ${'a pickle'}           | ${(part) => new FabricPickle(sym('T@1'), part)}
    ${'a quant'}            | ${(part) => new FabricQuant(sym('u'), part)}
    ${'containers in turn'} | ${(part) => new FabricArray([new FabricRecord([['a', new FabricPickle(sym('T@1'), part)]])])}
  `('$label calls the method of its own part, with the other\'s', ({ make }) => {
    const mine   = new RecorderInt(1n);
    const theirs = int(1);
    const more   = int(2);

    expect(make(mine).compare(make(theirs))).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(mine);
    expect(calls[0][1]).toBe(theirs);

    expect(make(mine).compare(make(more))).toBe(-1);
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toBe(more);

    // The other way round, the method called is the other's own.
    expect(make(more).compare(make(mine))).toBe(1);
    expect(calls).toHaveLength(2);

    // Through the method and through `compare()` alike.
    expect(make(mine)['_model_op :<=>:'](make(more)).string).toBe('<');
    expect(calls).toHaveLength(3);
  });

  test.each`
    label            | make
    ${'a pickle'}    | ${(tag) => new FabricPickle(tag, int(1))}
    ${'a quant'}     | ${(tag) => new FabricQuant(tag, int(1))}
    ${'a hash'}      | ${(tag) => new FabricHash(tag, new FabricBlob(new Uint8Array([1])))}
  `('$label calls the method of its own tag or unit', ({ make }) => {
    const mine = new RecorderSymbol('t');

    expect(make(mine).compare(make(sym('t')))).toBe(0);
    expect(make(mine).compare(make(sym('u')))).toBe(-1);
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe(mine);
  });

  test('does not call the method for a part of another type', () => {
    const mine = new RecorderInt(1n);

    expect(new FabricArray([mine]).compare(new FabricArray([new FabricString('1')])))
      .toBe(-1);
    expect(mine.compare(new FabricString('1'))).toBe(-1);
    expect(calls).toStrictEqual([]);
  });

  test('takes the result of a part\'s method, whatever it is', () => {
    const last = new LastInt(1n);

    expect(new FabricArray([last]).compare(new FabricArray([int(5)]))).toBe(1);
    expect(last.compare(int(5))).toBe(1);
  });
});

describe('the total order of deeply nested values', () => {
  const DEPTH   = BaseFabricValue.MAX_EQUALS_DEPTH;
  const TAG     = new FabricSymbol('T@1');
  const MESSAGE =
    'Cannot compare the values: nesting too deep: more than 512 levels.';

  /**
   * Makes a value nested to a depth around an `int`.
   *
   * @param {string} kind The kind of every level: `array`, `record`, or
   *   `pickle`.
   * @param {number} inner The `int` at the bottom.
   * @param {number} depth The depth.
   * @returns {BaseFabricValue} The value.
   */
  const nest = (kind, inner, depth) => {
    let value = /** @type {BaseFabricValue} */ (new FabricInt(BigInt(inner)));

    for (let i = 0; i < depth; i++) {
      switch (kind) {
        case 'array': {
          value = new FabricArray([value]);
          break;
        }

        case 'record': {
          value = new FabricRecord([['a', value]]);
          break;
        }

        default: {
          value = new FabricPickle(TAG, value);
        }
      }
    }

    return value;
  };

  test.each([['array'], ['record'], ['pickle']])(
    'compares %ss at the limit, and throws one level past it', (kind) => {
      const vat = newVat();
      const lt  = intrinsic(vat, ':<:');
      const ge  = intrinsic(vat, ':>=:');

      expect(nest(kind, 1, DEPTH).compare(nest(kind, 2, DEPTH))).toBe(-1);
      expect(nest(kind, 2, DEPTH).compare(nest(kind, 1, DEPTH))).toBe(1);
      expect(nest(kind, 1, DEPTH).compare(nest(kind, 1, DEPTH))).toBe(0);

      const one = nest(kind, 1, DEPTH + 1);
      const two = nest(kind, 2, DEPTH + 1);

      expect(() => one.compare(two)).toThrow(FlanRuntimeError);
      expect(() => one.compare(two)).toThrow(MESSAGE);
      expect(() => one['_model_op :<=>:'](two)).toThrow(MESSAGE);
      expect(() => lt(one, two)).toThrow(MESSAGE);
      expect(() => ge(one, two)).toThrow(MESSAGE);

      // The count of levels is as it was after an error, for the order and
      // for equality, which share it.
      expect(nest(kind, 1, DEPTH).compare(nest(kind, 2, DEPTH))).toBe(-1);
      expect(nest(kind, 1, DEPTH).equals(nest(kind, 1, DEPTH))).toBe(true);
    });

  test('does not throw when the comparison is settled above the limit', () => {
    const deep   = nest('array', 1, DEPTH * 2);
    const deeper = nest('array', 1, DEPTH * 2);

    expect(new FabricArray([new FabricInt(1n), deep])
      .compare(new FabricArray([new FabricInt(2n), deeper]))).toBe(-1);
    expect(deep.compare(new FabricRecord([['a', deeper]]))).toBe(-1);
    expect(deep.compare(deep)).toBe(0);
    expect(new FabricArray([deep]).compare(new FabricArray([deep]))).toBe(0);
  });
});
