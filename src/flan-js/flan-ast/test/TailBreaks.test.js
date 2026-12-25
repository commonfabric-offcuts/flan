import { FabricInt } from '@this/data-model';
import { FlanParser } from '@this/flan-parse';

import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { If } from '#x/If';
import { Literal } from '#x/Literal';
import { TailBreaks } from '#x/TailBreaks';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';

/**
 * The body of the function a text writes, which binds its breaker under
 * `break return` if the body uses `return`.
 *
 * @param {string} text A function expression's text.
 * @returns {*} Its body.
 */
const bodyOf = (text) =>
  /** @type {*} */ (FlanParser.parseExpression(`(${text})`)).expr;

// A literal `int`.
const lit = (/** @type {number} */ n) => Literal.of(new FabricInt(BigInt(n)));

// A call of the breaker `break return`, as `return` is written.
const ret = (/** @type {?*} */ value = null) =>
  Call.of(VarRef.of('break return'), 'break', (value === null) ? [] : [value]);

// What `TailBreaks.of()` finds in a block, whose result may be `void` or not.
const tailOf = (/** @type {Block} */ block, mayBeVoid = true) =>
  TailBreaks.of(block, mayBeVoid);

describe('TailBreaks.of()', () => {
  test('finds nothing for a block with no breaker', () => {
    expect(tailOf(Block.of([], lit(1)))).toBeNull();
  });

  test('finds a `return` at the end of the body, needing no breaker', () => {
    const tail = tailOf(bodyOf('fn f(n) { const m = n + 1; return m }'));

    expect(tail?.calls.size).toBe(1);
    expect(tail?.needsBreaker).toBe(false);
  });

  test('finds one at the end of each branch of an `if` at the end', () => {
    const tail = tailOf(bodyOf(
      'fn f(x) { if (x) { return 1 } else if (x) { return 2 } '
      + 'else { return 3 } }'));

    expect(tail?.calls.size).toBe(3);
    expect(tail?.needsBreaker).toBe(false);
  });

  test('finds one in an `if` with no `else`, or with a branch without one', () => {
    expect(tailOf(bodyOf('fn f(x) { if (x) { return 1 } }'))
      ?.calls.size).toBe(1);
    expect(tailOf(bodyOf(
      'fn f(x) { if (x) { return 1 } else { unused const y = 2 } }'))
      ?.calls.size).toBe(1);
  });

  test('keeps the breaker for a `return` in a loop beside one at the end', () => {
    const tail = tailOf(bodyOf(
      'fn f(n) { let i = 0; while (i < 5) { if (i == n) { return 1 }; '
      + 'i += 1 }; return 2 }'));

    expect(tail?.calls.size).toBe(1);
    expect(tail?.needsBreaker).toBe(true);
  });

  test('finds one at the end of a `try`\'s body and handler', () => {
    expect(tailOf(
      bodyOf('fn f() { try { return 1 } finally { 2 } }'))?.calls.size)
      .toBe(1);
    expect(tailOf(
      bodyOf('fn f() { try { return 1 } catch { return 2 } }'))?.calls.size)
      .toBe(2);
  });

  test('finds nothing in a `finally`, or in a statement before the last', () => {
    expect(tailOf(
      bodyOf('fn f() { try { 1 } finally { return 2 } }'))).toBeNull();
    expect(tailOf(
      bodyOf('fn f(x) { if (x) { return 1 }; unused const y = 2 }'))).toBeNull();
  });

  test('leaves a nested function\'s `return` to it', () => {
    const tail = tailOf(
      bodyOf('fn f() { fn g() { return 2 }; return g() }'));

    expect(tail?.calls.size).toBe(1);
    expect(tail?.needsBreaker).toBe(false);
  });

  test('keeps the breaker if anything else refers to it', () => {
    expect(tailOf(bodyOf(
      'fn f() { const b = #ident("break return"); return b }'))
      ?.needsBreaker).toBe(true);
    expect(tailOf(bodyOf(
      'fn f() { const g = fn () => #ident("break return"); return g }'))
      ?.needsBreaker).toBe(true);
  });

  test('finds nothing if a declaration hides the name at the call', () => {
    const inner = Block.of([ret(lit(1))], null, null, null,
      [VarDef.of('break return', lit(2))]);
    const body  = Block.of([], inner, null, 'break return');

    expect(tailOf(body)).toBeNull();
  });

  test('takes only calls of the form the parser makes', () => {
    const twoArgs = Call.of(VarRef.of('break return'), 'break',
      [lit(1), lit(2)]);

    expect(tailOf(
      Block.of([twoArgs], null, null, 'break return'))).toBeNull();
  });

  test('moves a last statement only if its value would not leak', () => {
    // An `if` whose other branch is not a block: as a statement its value
    // is unused, so it cannot become the result.
    const leaky = If.of(VarRef.of('x'), ret(lit(1)), lit(5));

    expect(tailOf(
      Block.of([leaky], null, null, 'break return'))).toBeNull();

    // As the result, its value is the result already.
    expect(tailOf(
      Block.of([], leaky, null, 'break return'))?.calls.size).toBe(1);
  });

  test('leaves out a `return` with no value where a value must be', () => {
    const bare = Block.of([], ret(), null, 'break return', [], [], true);

    expect(tailOf(bare)?.calls.size).toBe(1);
    expect(tailOf(bare, false)).toBeNull();
    expect(tailOf(Block.of([ret()], null, null, 'break return'))
      ?.calls.size).toBe(1);
  });

  test('leaves one out within an unmarked result, but not one with a value', () => {
    const tailCallsOf = (/** @type {string} */ text) =>
      tailOf(bodyOf(text))?.calls.size ?? 0;

    expect(tailCallsOf('fn f() { => (return) }')).toBe(0);
    expect(tailCallsOf('fn f() { => ?(return) }')).toBe(1);
    expect(tailCallsOf('fn f() { => (return 1) }')).toBe(1);
    expect(tailCallsOf(
      'fn f(x) { => if (x) { return } else { return 1 } }')).toBe(1);
    expect(tailCallsOf(
      'fn f(x) { => ?(if (x) { => (return) } else { => ?(return) }) }'))
      .toBe(1);
  });
});
