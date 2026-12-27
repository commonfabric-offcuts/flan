import { FabricInt } from '@this/data-model';
import { FlanParser } from '@this/flan-parse';

import { Block } from '#x/Block';
import { BreakPaths } from '#x/BreakPaths';
import { Call } from '#x/Call';
import { Literal } from '#x/Literal';
import { TailBreaks } from '#x/TailBreaks';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

/**
 * The body of the function a text writes, which binds its breaker under
 * `break return` if the body uses `return`.
 *
 * @param {string} text A function expression's text.
 * @returns {*} Its body.
 */
const bodyOf = (text) =>
  /** @type {*} */ (FlanParser.parseExpression(`(${text})`)).expr;

/**
 * What `BreakPaths.of()` finds in a block, the calls in tail position left
 * out as the translation leaves them.
 *
 * @param {*} block The block.
 * @returns {?BreakPaths} What it finds.
 */
const pathsOf = (block) =>
  BreakPaths.of(block, TailBreaks.of(block, true)?.calls ?? new Set());

// A literal `int`.
const lit = (/** @type {number} */ n) => Literal.of(new FabricInt(BigInt(n)));

// A call of the breaker `break return`, as `return` is written.
const ret = (/** @type {?*} */ value = null) =>
  Call.of(VarRef.of('break return'), 'break', (value === null) ? [] : [value]);

describe('BreakPaths.of()', () => {
  test('finds nothing for a block with no breaker', () => {
    expect(pathsOf(Block.of([], lit(1)))).toBeNull();
  });

  test('finds a `return` inside a loop, needing no breaker', () => {
    const paths = pathsOf(bodyOf(
      'fn f(n) { let i = 0; while (true) { if (i >= n) { return i }; '
      + 'i += 1 } }'));

    expect(paths?.calls.size).toBe(1);
    expect(paths?.needsBreaker).toBe(false);
  });

  test('notes every node on the path, the call included', () => {
    // A statement after it, so that the call is not in tail position.
    const call  = ret(lit(1));
    const inner = Block.of([call], null);
    const body  = Block.of([inner, lit(2)], null, null, 'break return');
    const paths = pathsOf(body);

    expect(paths?.calls.has(call)).toBe(true);
    expect(paths?.onPath.has(inner)).toBe(true);
    expect(paths?.onPath.has(call)).toBe(true);
  });

  test('leaves out the calls in tail position', () => {
    const paths = pathsOf(bodyOf('fn f(x) { if (x) { return 1 }; return 2 }'));

    expect(paths?.calls.size).toBe(1);
    expect(paths?.needsBreaker).toBe(false);
  });

  test('finds calls in a `try`\'s body, handler, and `finally`', () => {
    const paths = pathsOf(bodyOf(
      'fn f(x) { try { if (x) { return 1 }; 2 } catch { if (x) { return 3 }; '
      + '4 } finally { if (x) { return 5 }; 6 }; 7 }'));

    expect(paths?.calls.size).toBe(3);
  });

  test('keeps the breaker for a call in an argument', () => {
    const paths = pathsOf(
      bodyOf('fn f(g) { g(#ident("break return")); return 1 }'));

    expect(paths?.calls.size).toBe(0);
    expect(paths?.needsBreaker).toBe(true);
  });

  test('keeps the breaker for a call in a nested function', () => {
    const paths = pathsOf(bodyOf(
      'fn f() { const g = fn () => #ident("break return").break(1); g(); '
      + 'return 2 }'));

    expect(paths?.calls.size).toBe(0);
    expect(paths?.needsBreaker).toBe(true);
  });

  test('finds no breaker needed for one nothing refers to', () => {
    const paths = pathsOf(Block.of([lit(1)], null, null, 'break k'));

    expect(paths?.calls.size).toBe(0);
    expect(paths?.needsBreaker).toBe(false);
  });

  test('keeps the breaker for an assignment to it, though none can reach it', () => {
    const body  = Block.of([VarSet.of('break k', lit(1))], null, null,
      'break k');
    const paths = pathsOf(body);

    expect(paths?.needsBreaker).toBe(true);
    expect(paths?.isReachable).toBe(false);

    // Not for one to a variable which hides it.
    const inner = Block.of([VarSet.of('break k', lit(1))], null, null, null,
      [VarDef.of('break k', lit(0), null, false, true)]);

    expect(pathsOf(Block.of([inner], null, null, 'break k'))?.needsBreaker)
      .toBe(false);
  });

  test('takes no call whose name a declaration inside hides', () => {
    const inner = Block.of([ret(lit(1))], null, null, null,
      [VarDef.of('break return', lit(2))]);
    const paths = pathsOf(Block.of([inner], null, null, 'break return'));

    expect(paths?.calls.size).toBe(0);
    expect(paths?.needsBreaker).toBe(false);
  });

  test('takes only calls of the form the parser makes', () => {
    const twoArgs = Call.of(VarRef.of('break return'), 'break',
      [lit(1), lit(2)]);
    const paths   = pathsOf(Block.of([twoArgs], null, null, 'break return'));

    expect(paths?.calls.size).toBe(0);
    expect(paths?.needsBreaker).toBe(true);
  });
});
