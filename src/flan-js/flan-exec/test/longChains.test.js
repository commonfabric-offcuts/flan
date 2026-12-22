/**
 * Tests chains of calls, each the target of the next (see `Call.chainOf()` in
 * `@this/flan-ast`), far longer than the engine's stack could go along by
 * recursion: the array and record literals, the argument lists, and the method
 * chains which are such chains are parsed, checked, translated, and evaluated
 * whatever their length, and an error deep in one is the error it is in a
 * short one, located where it is. Each call of a literal's chain makes its
 * value anew from the one before, so that evaluating a chain whose value grows
 * takes time in proportion to the square of its length: the chains evaluated
 * whole keep their values small, and an error is put near the start of a
 * chain's text, deep in the chain, so that little of it is evaluated.
 */

import {
  FabricBoolean, FabricInt, FabricRecord, IotaFactory
} from '@this/data-model';
import { FlanAst } from '@this/flan-ast';
import { StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { spanText } from 'flan-tester/unit/spanText.js';

/** How many entries, elements, arguments, or calls a long chain has. */
const COUNT = 10000;

/** Where in a long chain an error is put: at an even index. */
const BAD_AT = 1000;

/**
 * Parses and evaluates a program, as `flan --eval` does, in a new vat; a
 * runtime error from it says, in its message, what text its span covers (see
 * `spanText()`).
 *
 * @param {string} text The program.
 * @returns {*} The result value.
 */
const run = (text) => {
  const vat     = new Vat(StandardImports.of({}));
  const program = FlanParser.parseEvalProgram(text);

  return spanText(text, () =>
    vat.prepareProgram(program).evaluate(vat.environmentFor(program)));
};

/**
 * Makes a list of `COUNT` items, joined by a separator, with an item of its
 * own at `BAD_AT` if one is given.
 *
 * @param {(i: number) => string} itemAt The text of the item at an index.
 * @param {?string} [bad] The item at `BAD_AT`, or `null` (the default) for
 *   none of its own.
 * @param {string} [separator] What goes between the items (`, ` by default).
 * @returns {string} The list.
 */
const list = (itemAt, bad = null, separator = ', ') =>
  Array.from({ length: COUNT },
    (_unused, i) => (((i === BAD_AT) && (bad !== null)) ? bad : itemAt(i)))
    .join(separator);

/**
 * Makes an item which is one text at an even index and another at an odd one.
 *
 * @param {string|((i: number) => string)} even The text at an even index.
 * @param {string|((i: number) => string)} odd The text at an odd index.
 * @returns {(i: number) => string} The item at an index.
 */
const alternating = (even, odd) => (i) => {
  const text = ((i % 2) === 0) ? even : odd;

  return (typeof text === 'string') ? text : text(i);
};

/**
 * Gets the value of an `int` result, as a JS `number`.
 *
 * @param {*} value The result.
 * @returns {number} Its value.
 */
const intOf = (value) => {
  expect(value).toBeInstanceOf(FabricInt);

  return Number(/** @type {FabricInt} */ (value).value);
};

describe(`chains of ${COUNT} calls`, () => {
  const last = COUNT - 1;

  test.each`
    label                                         | program                                                                                                        | expected
    ${'a record of optional entries'}             | ${() => `=> {${list((i) => `(@a): ?${i}`)}}[@a]`}                                                                | ${last}
    ${'a record of alternating sets and deletes'} | ${() => `=> {${list(alternating('(@a): delete', (i) => `(@a): ${i}`))}}[@a]`}                                   | ${last}
    ${'a record with spreads'}                    | ${() => `const r = {a: 0}; => {${list(alternating('...r', (i) => `(@a): ${i}`))}}[@a]`}                         | ${last}
    ${'optional keyword arguments'}               | ${() => `fn f(...: kw) => kw[@a]; => f(${list((i) => `(@a): ?${i}`)})`}                                          | ${last}
    ${'keyword arguments with spreads'}           | ${() => `fn f(...: kw) => kw[@a]; const r = {a: 0}; => f(${list(alternating('...: r', (i) => `(@a): ${i}`))})`} | ${last}
    ${'a message\'s keyword arguments'}           | ${() => `=> #.m(${list((i) => `(@a): ?${i}`)}).keywords[@a]`}                                                    | ${last}
    ${'an array of optional indexed values'}      | ${() => `=> [${list((i) => `(0): ?${i}`)}][0]`}                                                                | ${last}
    ${'an array of alternating sets and holes'}   | ${() => `=> [${list(alternating('(0): hole', (i) => `(0): ${i}`))}][0]`}                                       | ${last}
    ${'arguments with spreads'}                   | ${() => `fn f(...xs) => xs.length; const n = 1; const a = [1, 2]; => f(${list(alternating('n', '...a'))})`}  | ${(COUNT / 2) * 3}
    ${'a method chain'}                           | ${() => `=> {a: 0}${list((i) => `.with(@a, ${i})`, null, '')}[@a]`}                                            | ${last}
  `('$label gives its value', ({ program, expected }) => {
    expect(intOf(run(program()))).toBe(expected);
  });

  test('a getter chain gives its value', () => {
    expect(run(`=> 1${'.class'.repeat(COUNT)} == 1.class.class.class.class`))
      .toBe(FabricBoolean.TRUE);
  });

  test.each`
    label                                    | program                                                                                                                       | bad                 | message
    ${'a record of optional entries'}        | ${(b) => `const n = 1; => {${list((i) => `k${i}: ?n`, b)}}`}                                                                  | ${'z: ?(1 / 0)'}    | ${'`1 / 0`: Division by zero.'}
    ${'a record of alternating entries'}     | ${(b) => `const n = 1; => {${list(alternating((i) => `k${i}: n`, (i) => `k${i}: ${i}`), b)}}`}                              | ${'(n): n'}         | ${'`n`: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'a record with spreads'}               | ${(b) => `const n = 1; const r = {z: 1}; => {${list(alternating((i) => `k${i}: n`, '...r'), b)}}`}                          | ${'...n'}           | ${'`n`: Cannot convert a value of class `Int` to class `Record`.'}
    ${'a record of computed keys'}           | ${(b) => `const n = 1; => {${list((i) => `(@k${i}): ?n`, b)}}`}                                                               | ${'(n): ?n'}        | ${'`n`: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'optional keyword arguments'}          | ${(b) => `fn f(...: kw) => kw; const n = 1; => f(${list((i) => `k${i}: ?n`, b)})`}                                            | ${'z: ?(1 / 0)'}    | ${'`1 / 0`: Division by zero.'}
    ${'keyword arguments with spreads'}      | ${(b) => `fn f(...: kw) => kw; const n = 1; const r = {z: 1}; => f(${list(alternating((i) => `k${i}: n`, '...: r'), b)})`} | ${'...: n'}         | ${'`n`: Cannot convert a value of class `Int` to class `Record`.'}
    ${'a message\'s keyword arguments'}      | ${(b) => `const n = 1; => #.m(${list((i) => `k${i}: ?n`, b)})`}                                                               | ${'(n): ?n'}        | ${'`n`: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'an array of alternating elements'}    | ${(b) => `const n = 1; => [${list(alternating('n', '1'), b)}]`}                                                               | ${'...n'}           | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'an array with spreads'}               | ${(b) => `const n = 1; const a = [1, 2]; => [${list(alternating('n', '...a'), b)}]`}                                         | ${'hole * (@x)'}    | ${'`@x`: Argument 1 of `.emptyArray()` must be an `Int`; got a value of class `Symbol`.'}
    ${'an array of optional indexed values'} | ${(b) => `const n = 1; => [${list((i) => `(${i}): ?n`, b)}]`}                                                                 | ${'(@x): ?n'}       | ${'`@x`: Argument 1 of `.with()` must be an `Int`; got a value of class `Symbol`.'}
    ${'arguments with spreads'}              | ${(b) => `fn f(...xs) => xs; const n = 1; const a = [1, 2]; => f(${list(alternating('n', '...a'), b)})`}                     | ${'...n'}           | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'a message\'s arguments with spreads'} | ${(b) => `const n = 1; const a = [1, 2]; => #.m(${list(alternating('n', '...a'), b)})`}                                      | ${'...n'}           | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'a method chain'}                      | ${(b) => `const n = 1; => []${list(() => '.append(n)', b, '')}`}                                                             | ${'.append(1 / 0)'} | ${'`1 / 0`: Division by zero.'}
  `('an error deep in $label is located where it is', ({ program, bad, message }) => {
    expect(() => run(program(bad))).toThrow(message);
  });

  test('a long literal inside a class\'s code gives its value', () => {
    const result = run(`
      class P {
        static const k = 1
        public m() => ({${list(alternating('(@a): delete',
          (i) => `(@a): class.k + ${i}`))}})
      }
      => new P().m()`);

    expect(result).toBeInstanceOf(FabricRecord);
    expect(intOf(/** @type {FabricRecord} */ (result).getElseNull('a')))
      .toBe(COUNT);
  });

  test('a program with a long literal makes a vat, which gives its value', () => {
    const program = FlanParser.parseProgram(
      `=> {${list(alternating('(@a): delete', (i) => `(@a): ${i}`))}}[@a]`);
    const handle  = VatMaker.STANDARD.make(program, new IotaFactory());

    expect(intOf(handle.init([], null))).toBe(last);
  });

  test.each`
    label                       | after                           | message
    ${'an unused variable'}     | ${'const q = 1;'}               | ${'Unused variable `q`'}
    ${'an ignored result'}      | ${'if (r.size == 0) { => 1 };'} | ${'Cannot use a `=>` statement in an `if`'}
    ${'a `break` with no loop'} | ${'break;'}                     | ${'Cannot use `break` outside a loop.'}
    ${'an own-name use'}        | ${'const z = z;'}               | ${'Cannot use `z` in its own declaration.'}
  `('$label after a long literal is found', ({ after, message }) => {
    const entries = list(alternating((i) => `k${i}: n`, (i) => `k${i}: ${i}`));
    const text    = `const n = 1; const r = {${entries}}; ${after} => r.size`;

    expect(() => FlanParser.parseEvalProgram(text)).toThrow(message);
  });
});

describe('an error in a chain of calls with no spans', () => {
  test('carries the span of the nearest call around it which has one', () => {
    // The parsed chain, with no spans but the outermost call's.
    const text   = '[1].append(1).nope.append(1).append(2)';
    const parsed = FlanParser.parseExpression(text);
    const bare   = FlanAst.withSpan(FlanAst.withoutSpans(parsed),
      parsed.span);
    const vat    = new Vat(StandardImports.of({}));

    expect(() => spanText(text,
      () => vat.prepareExpression(bare).evaluate(vat.globalEnvironment)))
      .toThrow(`\`${text}\`: Cannot get \`.nope\` of a value of class `
        + '`Array`.');
  });
});
