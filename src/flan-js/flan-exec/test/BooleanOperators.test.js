import { FabricBoolean, FabricInt } from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Call, FlanAst, If, Intrinsics, Literal, VarRef } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Makes a print sink which records the strings printed with it.
 *
 * @returns {{ printed: Array<string>, sink: object }} The strings printed,
 *   and the sink.
 */
const makeSink = () => {
  const printed = [];

  return {
    printed,
    sink: Object.freeze({
      printStr:   (text) => { printed.push(text); },
      printValue: () => null
    })
  };
};

/**
 * Evaluates an expression in a new vat's standard global environment, with
 * `x` bound to `7`, giving the JS value of the result, or `null` for
 * `void`.
 *
 * @param {string} text The expression.
 * @param {*} [stdout] The vat's `stdout` sink, if any.
 * @returns {*} The result.
 */
const run = (text, stdout = undefined) => {
  const vat    = new Vat(
    StandardImports.of((stdout === undefined) ? {} : { stdout }));
  const result = coreVat.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(vat.globalEnvironment.with('x', new FabricInt(7n)));

  return (result === null) ? null : /** @type {*} */ (result).value;
};

/**
 * Gets the message of the error thrown by a function, and checks its class.
 *
 * @param {function(): *} fn The function.
 * @param {*} errorClass The class the error must be.
 * @returns {string} The message.
 */
const messageOf = (fn, errorClass) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Did not throw.');
};

describe('boolean operators', () => {
  describe('parsing', () => {
    test('`a && b` is an `If` testing `b` in its `then`', () => {
      const node = FlanAst.withoutSpans(FlanParser.parseExpression('a && b'));
      const t    = Literal.of(FabricBoolean.TRUE);
      const f    = Literal.of(FabricBoolean.FALSE);

      expect(node).toEqual(
        If.of(VarRef.of('a'), If.of(VarRef.of('b'), t, f), f));
    });

    test('`a || b` is an `If` testing `b` in its `else`', () => {
      const node = FlanAst.withoutSpans(FlanParser.parseExpression('a || b'));
      const t    = Literal.of(FabricBoolean.TRUE);
      const f    = Literal.of(FabricBoolean.FALSE);

      expect(node).toEqual(
        If.of(VarRef.of('a'), t, If.of(VarRef.of('b'), t, f)));
    });

    test('gives each `If` the span of the operator\'s whole expression', () => {
      const node = /** @type {If} */ (
        FlanParser.parseExpression('a && b', 'test'));

      expect(node.span?.start).toBe(0);
      expect(node.span?.length).toBe(6);
    });

    test('takes an `instanceof` as an operand without parentheses', () => {
      const node = FlanAst.withoutSpans(
        FlanParser.parseExpression('a instanceof b && c || d == e'));
      const t    = Literal.of(FabricBoolean.TRUE);
      const f    = Literal.of(FabricBoolean.FALSE);
      const test = Call.of(Intrinsics.of(), Intrinsics.INSTANCEOF_METHOD,
        [VarRef.of('a'), VarRef.of('b')]);
      const eq   = Call.of(Intrinsics.of(), 'infix ==',
        [VarRef.of('d'), VarRef.of('e')]);

      expect(node).toEqual(
        If.of(If.of(test, If.of(VarRef.of('c'), t, f), f), t,
          If.of(eq, t, f)));
    });

    test.each`
    text                       | mixed
    ${'1 + 1 && true'}         | ${'+'}
    ${'true && 1 + 1 == 2'}    | ${'&&'}
    ${'a && b ?? c'}           | ${'&&'}
    ${'a ?? b || c'}           | ${'??'}
    ${'a as b && c'}           | ${'as` with `&&'}
    ${'a || b as c'}           | ${'||` with `as'}
    ${'a as b instanceof c'}   | ${'as` with `instanceof'}
    ${'a instanceof b as c'}   | ${'instanceof` with `as'}
    `('throws for $text, mixing clusters', ({ text, mixed }) => {
      const message = messageOf(
        () => FlanParser.parseExpression(text), FlanSyntaxError);

      expect(message).toContain(`Cannot mix \`${mixed}\``);
    });

    test('throws for chained comparisons inside a boolean chain', () => {
      const message = messageOf(
        () => FlanParser.parseExpression('1 == 1 == true && false'),
        FlanSyntaxError);

      expect(message).toContain('Cannot chain comparison operators.');
    });

    test.each`
    text
    ${'a instanceof b instanceof c'}
    ${'a && b instanceof c instanceof d'}
    ${'a instanceof b == c'}
    ${'a == b instanceof c'}
    ${'a && b instanceof c < d'}
    `('throws for $text, chaining `instanceof`, a comparison', ({ text }) => {
      const message = messageOf(
        () => FlanParser.parseExpression(text), FlanSyntaxError);

      expect(message).toContain('Cannot chain comparison operators.');
    });
  });

  describe('evaluation', () => {
    test.each`
    text                                  | expected
    ${'true && true'}                     | ${true}
    ${'true && false'}                    | ${false}
    ${'false && true'}                    | ${false}
    ${'false && false'}                   | ${false}
    ${'true || true'}                     | ${true}
    ${'true || false'}                    | ${true}
    ${'false || true'}                    | ${true}
    ${'false || false'}                   | ${false}
    ${'x == 7 && x < 8'}                  | ${true}
    ${'x == 1 || x > 5'}                  | ${true}
    ${'true || false && false'}           | ${true}
    ${'(true || false) && false'}         | ${false}
    ${'!false && true'}                   | ${true}
    ${'true && true && false'}            | ${false}
    `('$text is $expected', ({ text, expected }) => {
      expect(run(text)).toBe(expected);
    });

    test('evaluates the right operand only if it decides the result', () => {
      const { printed, sink } = makeSink();

      expect(run('false && (stdout.printStr("a") == 1)', sink)).toBe(false);
      expect(run('true || (stdout.printStr("b") == 1)', sink)).toBe(true);
      expect(run('false && ((1 / 0) == 1)')).toBe(false);
      expect(printed).toEqual([]);
    });

    test.each`
    text            | message
    ${'true && 5'}  | ${'A test must be a `Boolean`; got a value of class `Int`.'}
    ${'5 || true'}  | ${'A test must be a `Boolean`; got a value of class `Int`.'}
    ${'false || x'} | ${'A test must be a `Boolean`; got a value of class `Int`.'}
    `('throws for a non-boolean operand in $text', ({ text, message }) => {
      expect(messageOf(() => run(text), FlanRuntimeError))
        .toContain(message);
    });
  });
});
