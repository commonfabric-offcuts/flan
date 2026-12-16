import { Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricInt, FabricString
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Call } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses and evaluates an expression in a new vat's standard global
 * environment; a runtime error from it says, in its message, what text its
 * span covers (see `withSpanText()`).
 *
 * @param {string} text The expression.
 * @returns {*} The value.
 */
const run = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')))
  .evaluate(new Vat(ImportSources.CORE).globalEnvironment);

/**
 * Evaluates an expression and gives its value as compact FVAL1 text.
 *
 * @param {string} text The expression.
 * @returns {string} The value's text.
 */
const textOf = (text) =>
  Fval1Stringifier.stringify(run(text), Fval1Stringifier.COMPACT);

const int = (n) => FabricInt.from(n);

describe('slice forms', () => {
  test.each`
    expr                              | expected
    ${'[10, 20, 30, 40][1..2]'}       | ${'[20,30]'}
    ${'[10, 20, 30, 40][1..!2]'}      | ${'[20]'}
    ${'[10, 20, 30, 40][1..!1]'}      | ${'[]'}
    ${'[10, 20, 30, 40][2..]'}        | ${'[30,40]'}
    ${'[10, 20, 30, 40][2..!]'}       | ${'[30,40]'}
    ${'[10, 20, 30, 40][..1]'}        | ${'[10,20]'}
    ${'[10, 20, 30, 40][..!1]'}       | ${'[10]'}
    ${'[10, 20, 30, 40][1..99]'}      | ${'[20,30,40]'}
    ${'[10, 20, 30, 40][4..]'}        | ${'[]'}
    ${'[10, 20, 30, 40][9..!12]'}     | ${'[]'}
    ${'[1, hole * 3, 2][1..2]'}       | ${'[hole*2]'}
    ${'[1, hole * 3, 2][2..]'}        | ${'[hole*2,2]'}
    ${'"abcdef"[1..3]'}               | ${'"bcd"'}
    ${'"abcdef"[..!2]'}               | ${'"ab"'}
    ${'"a\\u{1f600}b"[1..1]'}         | ${'"😀"'}
    ${'"a\\u{1f600}b"[1..]'}          | ${'"😀b"'}
    ${'#0x[010203][1..]'}             | ${'#0x[0203]'}
    ${'#0x[010203][0..!1]'}           | ${'#0x[01]'}
  `('$expr is $expected', ({ expr, expected }) => {
    expect(textOf(expr)).toBe(expected);
  });

  test('takes each bound as a full expression, ended by `..`, `..!`, or `]`', () => {
    expect(textOf('{ const n = 2; => [1, 2, 3, 4, 5][n - 1..n + 1] }'))
      .toBe('[2,3,4]');
    expect(textOf('{ const n = 2; => [1, 2, 3, 4, 5][n..!n * 2] }'))
      .toBe('[3,4]');
    expect(textOf('[1, 2, 3][true ? 1 : 0..2]')).toBe('[2,3]');
    expect(textOf('[1, 2, 3][[0][0]..!1]')).toBe('[1]');
  });

  test('needs no spaces around the separator after a number', () => {
    expect(textOf('[1, 2, 3, 4][0..2]')).toBe('[1,2,3]');
    expect(textOf('{ const n = 1; => [1, 2, 3, 4][0..n] }')).toBe('[1,2]');
    expect(textOf('[1, 2, 3, 4][0..!3]')).toBe('[1,2,3]');
    expect(textOf('[1, 2, 3, 4][2..]')).toBe('[3,4]');
  });

  test('parses to calls of `op [..]` and `op [..!]`', () => {
    const shapeOf = (text) => {
      const call = /** @type {*} */ (FlanParser.parseExpression(text));

      return [call.kind, call.name,
        call.args.map((a) => ((a.kind === 'literal') ? a.value.value : a.kind))];
    };

    expect(shapeOf('x[1..2]')).toStrictEqual(['call', Call.SLICE_METHOD, [1n, 2n]]);
    expect(shapeOf('x[1..!2]'))
      .toStrictEqual(['call', Call.EXCLUSIVE_SLICE_METHOD, [1n, 2n]]);
    expect(shapeOf('x[1..]')).toStrictEqual(['call', Call.SLICE_METHOD, [1n]]);
    expect(shapeOf('x[..!y]'))
      .toStrictEqual(['call', Call.EXCLUSIVE_SLICE_METHOD, [0n, 'varRef']]);
    expect(shapeOf('x[1]')).toStrictEqual(['call', Call.BRACKET_METHOD, [1n]]);
  });

  test.each`
    expr                       | message
    ${'[1, 2, 3][-1..2]'}      | ${'`-1`: Slice start must not be negative; got `-1`.'}
    ${'[1, 2, 3][2..1]'}       | ${'`1`: Slice end must not be less than its start (`2`); got `1`.'}
    ${'"abc"[1..!0]'}          | ${'`0`: Slice end must not be less than its start (`1`); got `0`.'}
    ${'[1, 2, 3]["a"..2]'}     | ${'`"a"`: Slice start must be an `Int`; got a value of class `String`.'}
    ${'#0x[01][0..1.5]'}       | ${'`1.5`: Slice end must be an `Int`; got a value of class `Float`.'}
    ${'(5)[1..2]'}             | ${'`(5)[1..2]`: Cannot slice a value of class `Int`.'}
  `('$expr is the runtime error: $message', ({ expr, message }) => {
    expect(() => run(expr)).toThrow(FlanRuntimeError);
    expect(() => run(expr)).toThrow(message);
  });

  test.each`
    expr                     | message
    ${'x[..]'}               | ${'1:3: A slice needs a start, an end, or both; `x[..]` would be `x` itself.'}
    ${'x[..!]'}              | ${'1:3: A slice needs a start, an end, or both; `x[..!]` would be `x` itself.'}
    ${'x[1..2..3]'}          | ${'1:7: Unexpected token `..`; expected `]`.'}
    ${'x[1...2]'}            | ${'1:4: Unexpected token `...`; expected `]`.'}
    ${'x[...y]'}             | ${'1:3: Cannot use a spread in a bracket form'}
    ${'[0..3]'}              | ${'1:3: Unexpected token `..`; expected `,` or `]`.'}
  `('$expr is the syntax error: $message', ({ expr, message }) => {
    expect(() => FlanParser.parseExpression(expr))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(expr)).toThrow(message);
  });
});

describe('the methods `op [..]` and `op [..!]`', () => {
  const array  = new FabricArray([int(1), int(2), int(3)]);
  const string = new FabricString('abc');
  const blob   = new FabricBlob(new Uint8Array([1, 2, 3]));

  test.each([array, string, blob])('give the receiver itself for a slice of the whole of %s', (value) => {
    expect(value['_model_op [..]'](int(0))).toBe(value);
    expect(value['_model_op [..]'](int(0), int(2))).toBe(value);
    expect(value['_model_op [..]'](int(0), int(99))).toBe(value);
    expect(value['_model_op [..!]'](int(0), int(3))).toBe(value);
    expect(value['_model_op [..]'](int(1))).not.toBe(value);
  });

  test('give an empty value for a start at or past the length', () => {
    expect(array['_model_op [..]'](int(3)).length).toBe(0);
    expect(string['_model_op [..!]'](int(5), int(9)).length).toBe(0);
    expect(blob['_model_op [..]'](int(3), int(3)).length).toBe(0);
  });

  test('keep holes, renumbered, and take time by elements, not length', () => {
    const builder = new FabricArray.Builder();

    builder.addElement(int(1));
    builder.addHoles(FabricArray.MAX_LENGTH - 2);
    builder.addElement(int(2));

    const sparse = builder.build();
    const tail   = sparse['_model_op [..]'](int(FabricArray.MAX_LENGTH - 3));

    // The last three indexes: two holes, then the `2`.
    expect(tail.length).toBe(3);
    expect(tail.size).toBe(1);
    expect(tail.getElseNull(1)).toBeNull();
    expect(/** @type {FabricInt} */ (tail.getElseNull(2)).value).toBe(2n);
  });

  test('locate a bound\'s error at that bound, by argument index', () => {
    const errorOf = (fn) => {
      try {
        fn();
      } catch (e) {
        return /** @type {*} */ (e).arg;
      }

      throw new Error('Did not throw.');
    };

    expect(errorOf(() => array['_model_op [..]'](int(-1))))
      .toStrictEqual({ method: 'op [..]', index: 1 });
    expect(errorOf(() => array['_model_op [..!]'](int(2), int(1))))
      .toStrictEqual({ method: 'op [..!]', index: 2 });
    expect(errorOf(() => string['_model_op [..]'](int(0), string)))
      .toStrictEqual({ method: 'op [..]', index: 2 });
  });
});
