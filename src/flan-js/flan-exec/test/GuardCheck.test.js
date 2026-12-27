import { FabricClass, FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  FlanAst, FreeVariables, GuardCheck, Literal, OptionalGuard, UnusedBindings,
  VarRef, VoidGuard
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * What the expressions here are evaluated in: the vat's global environment,
 * with a few classes bound under their names, `n` bound to `5`, and `v` bound
 * to `void`.
 */
const env = ['Int', 'String', 'Value'].reduce(
  (result, name) => result.with(name,
    /** @type {FabricClass} */ (FabricClass.typeClassForNameElseNull(name)
      ?? FabricClass.VALUE)),
  coreVat.globalEnvironment.with('n', new FabricInt(5n)).withVoid('v'));

/** The guard `Int`, as a node. */
const INT = VarRef.of('Int');

/** The guard `?Int`, as a node. */
const OPT_INT = OptionalGuard.of(INT);

/** The expression `1`, as a node. */
const ONE = Literal.of(new FabricInt(1n));

/**
 * Evaluates an expression in {@link env}; a runtime error from it says, in its
 * message, what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The expression.
 * @returns {*} The result's JS value, or `null` for `void`.
 */
const run = (text) => {
  const prepared = withSpanText(text,
    coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));
  const result   = prepared.evaluateElseNull(env);

  return (result === null) ? null : /** @type {*} */ (result).value;
};

describe('GuardCheck', () => {
  describe('the node', () => {
    test('holds its expression, guard, and span', () => {
      const node = GuardCheck.of(ONE, INT, { start: 0, length: 8 });

      expect(node.kind).toBe('guardCheck');
      expect(node.expr).toBe(ONE);
      expect(node.guard).toBe(INT);
      expect(node.guardRef).toBe(INT);
      expect(node.span).toEqual({ start: 0, length: 8 });
    });

    test('has as its `guardRef` what is in an `OptionalGuard`', () => {
      const node = GuardCheck.of(ONE, OPT_INT);

      expect(node.guard).toBe(OPT_INT);
      expect(node.guardRef).toBe(INT);
    });

    test('is the pickle `core.flan.ast.GuardCheck@1`', () => {
      const node    = GuardCheck.of(ONE, INT);
      const payload = /** @type {*} */ (node.payload);

      expect(node.tag.string).toBe('core.flan.ast.GuardCheck@1');
      expect([...payload.keys()]).toEqual(['expr', 'guard']);
      expect(FlanAst.isExpression(node)).toBe(true);
    });

    test('takes only an expression', () => {
      expect(() => GuardCheck.of(/** @type {*} */ (OPT_INT), INT))
        .toThrow(FlanArgError);
    });

    test.each([
      ['a string', 'Int'],
      ['another expression', ONE],
      ['a `VoidGuard`', VoidGuard.of()]
    ])('does not take %s as its guard', (label_unused, guard) => {
      expect(() => GuardCheck.of(ONE, /** @type {*} */ (guard)))
        .toThrow(FlanArgError);
    });

    test('survives `withoutSpans()`', () => {
      const node = FlanParser.parseExpression('x :: ?Int');
      const bare = /** @type {*} */ (FlanAst.withoutSpans(node));

      expect(bare).toBeInstanceOf(GuardCheck);
      expect(bare.span).toBeNull();
      expect(bare.expr.span).toBeNull();
      expect(bare.guard.span).toBeNull();
      expect(bare.guardRef.span).toBeNull();
    });

    test('reads back from data', () => {
      const node = FlanParser.parseExpression('x.y :: ?Int');

      expect(FlanAst.fromValue(node)).toEqual(node);
    });
  });

  describe('the analyses of a tree', () => {
    test('find the variables of its expression and then its guard', () => {
      expect([...FreeVariables.of(FlanParser.parseExpression('x.y :: G'))])
        .toEqual(['x', 'G']);
      expect([...FreeVariables.of(FlanParser.parseExpression('x :: ?G'))])
        .toEqual(['x', 'G']);
    });

    test('find a stated result in it which is not used', () => {
      expect(() => FlanParser.parseExpression('{ { => 1 }; 2 } :: Int'))
        .toThrow('Cannot use a `=>` statement in a block whose value is not '
          + 'used.');
    });

    test('count its guard as a use of a binding', () => {
      expect(UnusedBindings.firstOf(FlanParser.parseExpression(
        '{ const G = Int; => 1 :: G }'))).toBeNull();
      expect(UnusedBindings.firstOf(FlanParser.parseExpression(
        '{ const G = Int; => 1 :: ?G }'))).toBeNull();
    });
  });
});

describe('a guard within an expression', () => {
  test('parses to a `GuardCheck` which spans both', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression(' x.y  ::  Int '));

    expect(node).toBeInstanceOf(GuardCheck);
    expect(node.span).toEqual({ start: 1, length: 12 });
    expect(node.expr.kind).toBe('call');
    expect(node.expr.span).toEqual({ start: 1, length: 3 });
    expect(node.guard).toBeInstanceOf(VarRef);
    expect(node.guard.span).toEqual({ start: 10, length: 3 });
  });

  test('has an `OptionalGuard` which spans from its `?`', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression('x :: ? Int'));

    expect(node.guard).toBeInstanceOf(OptionalGuard);
    expect(node.guard.span).toEqual({ start: 5, length: 5 });
    expect(node.guardRef.span).toEqual({ start: 7, length: 3 });
  });

  test('spans the parentheses around its expression', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression('(1 + n) :: Int'));

    expect(node.span).toEqual({ start: 0, length: 14 });
    expect(node.expr.span).toEqual({ start: 1, length: 5 });
  });

  test.each`
    source                         | expected
    ${'n :: Int'}                  | ${5n}
    ${'n::Int'}                    | ${5n}
    ${'n :: ?Int'}                 | ${5n}
    ${'v :: ?Int'}                 | ${null}
    ${'(v :: ?Int) ?? 3'}          | ${3n}
    ${'(v :: ?Int)?'}              | ${false}
    ${'-1 :: Int'}                 | ${-1n}
    ${'(n + 1) :: Int'}            | ${6n}
    ${'(n :: Int) + 1'}            | ${6n}
    ${'-(n :: Int)'}               | ${-5n}
    ${'(n :: Int) :: Value'}       | ${5n}
    ${'[7, 8][1 :: Int] :: Int'}   | ${8n}
    ${'(fn (x) => x :: Int)(9)'}   | ${9n}
    ${'block k { break k n :: Int }'} | ${5n}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(expected);
  });

  test.each`
    source                 | message
    ${'n :: String'}       | ${'`n :: String`: The value must be accepted by `String`; got a value of class `Int`.'}
    ${'n :: ?String'}      | ${'`n :: ?String`: The value must be accepted by `String`; got a value of class `Int`.'}
    ${'(n + 1) :: String'} | ${'`(n + 1) :: String`: The value must be accepted by `String`; got a value of class `Int`.'}
    ${'v :: Int'}          | ${'`v`: Cannot use an expression which produces `void` as the value which a guard checks.'}
    ${'n :: v'}            | ${'`v`: Cannot use an expression which produces `void` as the receiver of a method call.'}
    ${'v :: ?v'}           | ${'`v`: Cannot use an expression which produces `void` as the receiver of a method call.'}
    ${'n :: nope'}         | ${'`nope`: Unbound variable: `nope`.'}
    ${'nope :: nada'}      | ${'`nope`: Unbound variable: `nope`.'}
    ${'n :: n'}            | ${'`n :: n`: Cannot call `.assertAccepts()` on a value of class `Int`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(message);
  });

  test.each`
    source                   | message
    ${'x + y :: Z'}          | ${'1:7: Cannot mix `+` with `::` without parentheses.'}
    ${'x :: Z + y'}          | ${'1:8: Cannot mix `::` with `+` without parentheses.'}
    ${'!x :: Z'}             | ${'1:4: Cannot mix `!` with `::` without parentheses.'}
    ${'x? :: Z'}             | ${'1:4: Cannot mix `?` with `::` without parentheses.'}
    ${'x :: Z?'}             | ${'1:7: Cannot mix `::` with `?` without parentheses.'}
    ${'x :: Z ? 1 : 2'}      | ${'1:8: Cannot mix `::` with `?` without parentheses.'}
    ${'x ? 1 :: Z : 2'}      | ${'1:7: Cannot mix `?` with `::` without parentheses.'}
    ${'x ? 1 : 2 :: Z'}      | ${'1:11: Cannot mix `?` with `::` without parentheses.'}
    ${'x :: Y :: Z'}         | ${'1:8: Cannot mix `::` with `::` without parentheses.'}
    ${'x :: void'}           | ${'1:6: Cannot use `void` as the guard of an expression.'}
    ${'x :: ?void'}          | ${'1:7: Cannot use `void` as the guard of an expression.'}
    ${'x :: Z.y'}            | ${'1:7: Unexpected token `.` after the expression.'}
    ${'(x :: Z y)'}          | ${'1:9: Unexpected token `y`; expected `)`.'}
    ${'x ::'}                | ${'1:5: Expected an identifier.'}
    ${'fn () => 1 :: 2'}     | ${'1:15: Unexpected token `2`; expected an identifier.'}
    ${'if (x) { 1 } :: Z'}   | ${'1:14: Cannot use an `if` as an operand without parentheses.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });
});
