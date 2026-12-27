import { FabricInt } from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanAst, If, VarRef } from '@this/flan-ast';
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

describe('conditional operator', () => {
  describe('parsing', () => {
    test('`c ? a : b` is an `If` of the three', () => {
      const node = FlanAst.withoutSpans(
        FlanParser.parseExpression('c ? a : b'));

      expect(node).toEqual(If.of(VarRef.of('c'), VarRef.of('a'),
        VarRef.of('b')));
    });

    test('joins from the right', () => {
      const node = FlanAst.withoutSpans(
        FlanParser.parseExpression('a ? b : c ? d : e'));

      expect(node).toEqual(If.of(VarRef.of('a'), VarRef.of('b'),
        If.of(VarRef.of('c'), VarRef.of('d'), VarRef.of('e'))));
    });

    test('takes a conditional as its `then` part', () => {
      const node = FlanAst.withoutSpans(
        FlanParser.parseExpression('a ? b ? c : d : e'));

      expect(node).toEqual(If.of(VarRef.of('a'),
        If.of(VarRef.of('b'), VarRef.of('c'), VarRef.of('d')),
        VarRef.of('e')));
    });

    test('takes a whole operator expression as its test', () => {
      const node = FlanAst.withoutSpans(
        FlanParser.parseExpression('a ?? b ? c : d'));

      expect(node).toBeInstanceOf(If);
      expect(/** @type {If} */ (node).test.kind).toBe('voidWrangler');
    });

    test('gives the `If` the span of the whole conditional', () => {
      const node = /** @type {If} */ (
        FlanParser.parseExpression('c ? a : bb', 'test'));

      expect(node.span?.start).toBe(0);
      expect(node.span?.length).toBe(10);
    });

    test.each`
    text                           | message
    ${'c ? a'}                     | ${'Expected `:`.'}
    ${'c ? a :<: b'}               | ${'Expected `:`.'}
    ${'c ? if (c) { => 1 } : 2'}   | ${'Cannot use an `if` as an operand'}
    ${'(c ? a : b'}                | ${'`)`'}
    `('throws for $text', ({ text, message }) => {
      expect(messageOf(
        () => FlanParser.parseExpression(text), FlanSyntaxError))
        .toContain(message);
    });
  });

  describe('evaluation', () => {
    test.each`
    text                          | expected
    ${'true ? 1 : 2'}             | ${1n}
    ${'false ? 1 : 2'}            | ${2n}
    ${'x == 7 ? 10 : 20'}         | ${10n}
    ${'x > 7 ? 10 : x < 7 ? 20 : 30'} | ${30n}
    ${'(true ? 1 : 2) + 5'}       | ${6n}
    ${'void ?? false ? 1 : 2'}    | ${2n}
    `('$text is $expected', ({ text, expected }) => {
      expect(run(text)).toBe(expected);
    });

    test('gives a symbol or `void` as its chosen part does', () => {
      expect(run('(true ? @yes : @no) == @yes')).toBe(true);
      expect(run('false ? 1 : void')).toBeNull();
    });

    test('evaluates only the chosen part', () => {
      const { printed, sink } = makeSink();

      expect(run('true ? 1 : stdout.printStr("a")', sink)).toBe(1n);
      expect(run('false ? (1 / 0) : 2')).toBe(2n);
      expect(printed).toEqual([]);
    });

    test('throws for a non-boolean test', () => {
      expect(messageOf(() => run('x ? 1 : 2'), FlanRuntimeError))
        .toContain('A test must be a `Boolean`; got a value of class `Int`.');
    });
  });
});
