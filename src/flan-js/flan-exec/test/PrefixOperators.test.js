import { FabricBoolean, FabricInt } from '@this/data-model';
import { FreeVariables } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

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

  for (const name of ['exit', 'fileSystem', 'iota', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

/**
 * Parses the text of a top-level program, from a source named `test`, and
 * prepares it for running; a runtime error from it says, in its message,
 * what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareTopLevelProgram>} The
 *   prepared program, as `withSpanText()` wraps it.
 */
const prepareTopLevelProgram = (text) => withSpanText(text,
  coreVat.prepareTopLevelProgram(
    FlanParser.parseTopLevelProgram(text, 'test')));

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
 * Evaluates an expression in a new vat's standard global environment, with
 * `t` bound to `true` and `n` to `5`. There, `intrinsics.iota().name`
 * produces `void`.
 *
 * @param {string} text The expression.
 * @returns {*} The result, or `null` for `void`.
 */
const run = (text) => prepare(text).evaluateElseNull(
  envOf(newVat())
    .with('t', FabricBoolean.TRUE)
    .with('n', new FabricInt(5n)));

/**
 * Evaluates a program in a new vat's standard global environment.
 *
 * @param {string} text The program.
 * @returns {Array<*>} The results' JS values.
 */
const runProgram = (text) => {
  /** @type {Array<*>} */
  const results = [];

  prepareTopLevelProgram(text).run(envOf(newVat()),
    (v) => { results.push(/** @type {*} */ (v).value); });

  return results;
};

describe('the prefix operators', () => {
  test.each`
    source                 | expected
    ${'!true'}             | ${false}
    ${'!false'}            | ${true}
    ${'!t'}                | ${false}
    ${'!!t'}               | ${true}
    ${'! t'}               | ${false}
    ${'!/* c */t'}         | ${false}
    ${'!\n t'}             | ${false}
    ${'~0'}                | ${-1n}
    ${'~n'}                | ${-6n}
    ${'~-1'}               | ${0n}
    ${'~ -1'}              | ${0n}
    ${'~~n'}               | ${5n}
    ${'~0x10'}             | ${-17n}
    ${'~18446744073709551616'} | ${-18446744073709551617n}
    ${'!((~1) == -2)'}     | ${false}
    ${'-n'}                | ${-5n}
    ${'+n'}                | ${5n}
    ${'- n'}               | ${-5n}
    ${'-/* c */n'}         | ${-5n}
    ${'-\n n'}             | ${-5n}
    ${'- 1'}               | ${-1n}
    ${'+ 1'}               | ${1n}
    ${'-(1)'}              | ${-1n}
    ${'--1'}               | ${1n}
    ${'- -1'}              | ${1n}
    ${'-+1'}               | ${-1n}
    ${'+-1'}               | ${-1n}
    ${'++1'}               | ${1n}
    ${'- 0'}               | ${0n}
    ${'-~n'}               | ${6n}
    ${'~-n'}               | ${4n}
    ${'-(-0x10)'}          | ${16n}
    ${'-18446744073709551616'} | ${-18446744073709551616n}
    ${'- 18446744073709551616'} | ${-18446744073709551616n}
    ${'- 1.5'}             | ${-1.5}
    ${'+ 1.5'}             | ${1.5}
    ${'- 0.5'}              | ${-0.5}
    ${'- 1e3'}             | ${-1000}
    ${'- 0.0'}              | ${-0}
    ${'- -0.0'}             | ${0}
    ${'+ -0.0'}             | ${-0}
    ${'- infinity'}        | ${-Infinity}
    ${'- -infinity'}       | ${Infinity}
    ${'+ -infinity'}       | ${-Infinity}
    ${'- nan'}             | ${NaN}
    ${'+ nan'}             | ${NaN}
    ${'-1 ?? 2'}           | ${-1n}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)?.value).toBe(expected);
  });

  test('are the method calls they are defined as', () => {
    expect(run('!t')).toBe(run('t."op !"()'));
    expect(run('~n')?.value).toBe(run('n."op ~"()')?.value);
    expect(run('~(5)')?.value).toBe(run('(5)."op ~"()')?.value);
    expect(run('-n')?.value).toBe(run('n."op -"()')?.value);
    expect(run('+n')?.value).toBe(run('n."op +"()')?.value);
    expect(run('- 1.5')?.value).toBe(run('(1.5)."op -"()')?.value);
    expect(run('+ 1.5')?.value).toBe(run('(1.5)."op +"()')?.value);
  });

  test('take a sign directly before a number as part of the number', () => {
    const value = (source) => run(source)?.value;

    expect(value('[-1, +1, -1.5, +1.5, -0.5, +0.5, -1e3, +1e+3] :==: '
      + '[(-1), 1, (-1.5), 1.5, (-0.5), 0.5, (-1000.0), 1000.0]')).toBe(true);
    expect(value('[-0x10, +0b11, -1_000] :==: [(-16), 3, (-1000)]'))
      .toBe(true);
    expect(value('[-0.0, +0.0, -infinity, +infinity] :==: '
      + '[(-0.0), 0.0, (-infinity), infinity]')).toBe(true);

    // So what follows applies to the literal, sign and all.
    expect(value('-1 .class.name.string')).toBe('Int');
    expect(value('-1.class.name.string')).toBe('Int');
    expect(value('-1.5 .class.name.string')).toBe('Float');
    expect(value('-1.5.class.name.string')).toBe('Float');
    expect(value('-infinity.class.name.string')).toBe('Float');
    expect(value('[-1][0]')).toBe(-1n);
  });

  test('apply to what follows the operand, where the sign is not part of a number', () => {
    expect(() => run('- 1 .class.name'))
      .toThrow('`- 1 .class.name`: Cannot call `."op -"()` on a value of class `Symbol`.');
    expect(() => run('-n.class.name'))
      .toThrow('`-n.class.name`: Cannot call `."op -"()` on a value of class `Symbol`.');
    expect(run('-[1, 2].length')?.value).toBe(-2n);
    expect(run('-(1).class.name.string.length')?.value).toBe(-3n);
  });

  test('refer to no variable of their own', () => {
    expect(FreeVariables.of(FlanParser.parseExpression('!t'))).toStrictEqual(['t']);
    expect(FreeVariables.of(FlanParser.parseExpression('(~n) == ~m')))
      .toStrictEqual(['n', 'm']);
    expect(FreeVariables.of(FlanParser.parseExpression('!true'))).toStrictEqual([]);
  });

  test('apply to the operand after them, with all that follows it', () => {
    expect(run('~[1, 2].length')?.value).toBe(-3n);
    expect(run('!{ a: true }["a"]')?.value).toBe(false);
    expect(run('~"abc".length')?.value).toBe(-4n);
    expect(run('!(t)')?.value).toBe(false);
    expect(run('~(n).class.name.string.length')?.value).toBe(-4n);
  });

  test('bind tighter than every binary operator', () => {
    expect(run('(~1) == -2')?.value).toBe(true);
    expect(run('-2 == ~1')?.value).toBe(true);
    expect(run('(~1) :<: ~2')?.value).toBe(false);
    expect(run('~1 & 3')?.value).toBe(2n);
    expect(run('-n + 1')?.value).toBe(-4n);
    expect(run('(!t) ?? 1')?.value).toBe(false);
    expect(run('intrinsics.iota().name ?? ~n')?.value).toBe(-6n);
    expect(run('!(intrinsics.iota().name ?? t)')?.value).toBe(false);
  });

  test('are allowed wherever an expression is', () => {
    const value = (source) => run(source)?.value;

    expect(value('[!t, ~n][1]')).toBe(-6n);
    expect(value('{ a: !t }["a"]')).toBe(false);
    expect(value('[hole * ~-3].length')).toBe(2n);
    expect(value('#T@1(!t).payload')).toBe(false);
    expect(value('#T@1 [~n].payload[0]')).toBe(-6n);
    expect(value('[...[!t]][0]')).toBe(false);
    expect(value('[10, 20][~-2]')).toBe(20n);
    expect(value('{ ((!t).class.name.string): 8 }["Boolean"]')).toBe(8n);
    expect(value('intrinsics."infix =="(~n, -6)')).toBe(true);
    expect(value('[-n, +n][0]')).toBe(-5n);
    expect(value('{ a: -n, b: +n }["b"]')).toBe(5n);
    expect(value('[hole * +n].length')).toBe(5n);
    expect(value('[hole * -(-2)].length')).toBe(2n);
    expect(value('[10, 20][-(-1)]')).toBe(20n);
    expect(value('n <- 1')).toBe(false);
    expect(value('(-n) == -5')).toBe(true);
    expect(value('5 == -(-n)')).toBe(true);
  });

  test('are expressions of a top-level program, on one line or in delimiters', () => {
    expect(runProgram('const x = !true; x; ~x.class.name.string.length'))
      .toStrictEqual([false, -8n]);
    expect(runProgram('true\n!false\n~1')).toStrictEqual([true, true, -2n]);
    expect(runProgram('!(\ntrue)\n[~\n1][0]')).toStrictEqual([false, -2n]);
    expect(runProgram('! /* a\n */ true')).toStrictEqual([false]);
    expect(runProgram('const x = -5; -x; +x')).toStrictEqual([5n, -5n]);
    expect(runProgram('-1\n- 1\n[-\n1][0]')).toStrictEqual([-1n, -1n, -1n]);
  });

  test.each`
    source          | message
    ${'!'}          | ${'1:2: Expected an expression.'}
    ${'~'}          | ${'1:2: Expected an expression.'}
    ${'!!'}         | ${'1:3: Expected an expression.'}
    ${'!)'}         | ${'1:2: Unmatched `)`.'}
    ${'(!)'}        | ${'1:3: Unexpected token `)`; expected an expression.'}
    ${'[!]'}        | ${'1:3: Unexpected token `]`; expected an expression.'}
    ${'x(~)'}       | ${'1:4: Unexpected token `)`; expected an expression.'}
    ${'! ?? 1'}     | ${'1:3: Unexpected token `??`; expected an expression.'}
    ${'!t ?? 1'}    | ${'1:4: Cannot mix `!` with `??` without parentheses.'}
    ${'~n ?? 1'}    | ${'1:4: Cannot mix `~` with `??` without parentheses.'}
    ${'!!t ?? 1'}   | ${'1:5: Cannot mix `!` with `??` without parentheses.'}
    ${'[!t ?? 1]'}  | ${'1:5: Cannot mix `!` with `??` without parentheses.'}
    ${'t ?? !t ?? 1'} | ${'1:9: Cannot mix `!` with `??` without parentheses.'}
    ${'t!'}         | ${'1:2: Unexpected token `!` after the expression.'}
    ${'1 ~ 2'}      | ${'1:3: Unexpected token `~` after the expression.'}
    ${'1 !~ 2'}     | ${'1:3: Unexpected token `!` after the expression.'}
    ${'! = 1'}      | ${'1:3: Unexpected token `=`; expected an expression.'}
    ${'~= 1'}       | ${'1:2: Unexpected token `=`; expected an expression.'}
    ${'[1 !]'}      | ${'1:4: Unexpected token `!`; expected `,` or `]`.'}
    ${'{ z: 0, !t: 1 }'}  | ${'1:9: Unexpected token `!`; expected a record key.'}
    ${'-'}          | ${'1:2: Expected an expression.'}
    ${'+'}          | ${'1:2: Expected an expression.'}
    ${'--'}         | ${'1:3: Expected an expression.'}
    ${'-)'}         | ${'1:2: Unmatched `)`.'}
    ${'(-)'}        | ${'1:3: Unexpected token `)`; expected an expression.'}
    ${'x(+)'}       | ${'1:4: Unexpected token `)`; expected an expression.'}
    ${'- ?? 1'}     | ${'1:3: Unexpected token `??`; expected an expression.'}
    ${'-n ?? 1'}    | ${'1:4: Cannot mix `-` with `??` without parentheses.'}
    ${'+n ?? 1'}    | ${'1:4: Cannot mix `+` with `??` without parentheses.'}
    ${'- 1 ?? 1'}   | ${'1:5: Cannot mix `-` with `??` without parentheses.'}
    ${'n ?? -n ?? 1'} | ${'1:9: Cannot mix `-` with `??` without parentheses.'}
    ${'-= 1'}       | ${'1:1: Unexpected token `-=`; expected an expression.'}
    ${'1 -'}        | ${'1:4: Expected an expression.'}
    ${'1e+'}        | ${'1:1: Invalid number: `1e+`.'}
    ${'-nan'}       | ${'1:1: Invalid number: `-nan`.'}
    ${'+nan'}       | ${'1:1: Invalid number: `+nan`.'}
    ${'[1 +]'}      | ${'1:5: Unexpected token `]`; expected an expression.'}
    ${'{ z: 0, -a: 1 }'}  | ${'1:9: Unexpected token `-`; expected a record key.'}
    ${'{ -1: 1 }'}  | ${'1:3: Invalid record key: `-1`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test.each`
    source          | message
    ${'!\ntrue'}    | ${'1:2: Expected an expression.'}
    ${'~ // c\n1'}  | ${'1:7: Expected an expression.'}
    ${'const x = !\ntrue'} | ${'1:12: Expected an expression.'}
    ${'-\n1'}       | ${'1:2: Expected an expression.'}
    ${'+ // c\n1'}  | ${'1:7: Expected an expression.'}
  `('end at a line break in a list, like any expression: $source', ({ source, message }) => {
    expect(() => FlanParser.parseTopLevelProgram(source)).toThrow(message);
  });

  test.each`
    source                     | message
    ${'!1'}                    | ${'`!1`: Cannot call `."op !"()` on a value of class `Int`.'}
    ${'~t'}                    | ${'`~t`: Cannot call `."op ~"()` on a value of class `Boolean`.'}
    ${'!~n'}                   | ${'`!~n`: Cannot call `."op !"()` on a value of class `Int`.'}
    ${'! [1]'}                 | ${'`! [1]`: Cannot call `."op !"()` on a value of class `Array`.'}
    ${'!stdout'}               | ${'`!stdout`: Cannot call `."op !"()` on `stdout`: it has no such method.'}
    ${'(!n) == t'}             | ${'`!n`: Cannot call `."op !"()` on a value of class `Int`.'}
    ${'(~intrinsics.iota().name) ?? 1'}   | ${'`~intrinsics.iota().name`: Cannot use an expression which produces `void` as the receiver of a method call.'}
    ${'![1][@x]'}               | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'t."op !"(1)'}           | ${'`t."op !"(1)`: Method `."op !"()` takes 0 arguments; got 1.'}
    ${'-t'}                    | ${'`-t`: Cannot call `."op -"()` on a value of class `Boolean`.'}
    ${'+t'}                    | ${'`+t`: Cannot call `."op +"()` on a value of class `Boolean`.'}
    ${'-"a"'}                  | ${'`-"a"`: Cannot call `."op -"()` on a value of class `String`.'}
    ${'+@a'}                   | ${'`+@a`: Cannot call `."op +"()` on a value of class `Symbol`.'}
    ${'-null'}                 | ${'`-null`: Cannot call `."op -"()` on a value of class `Null`.'}
    ${'- [1]'}                 | ${'`- [1]`: Cannot call `."op -"()` on a value of class `Array`.'}
    ${'-#quant(m: 1)'}         | ${'`-#quant(m: 1)`: Cannot call `."op -"()` on a value of class `Quant`.'}
    ${'+#quant(m: 1.5)'}       | ${'`+#quant(m: 1.5)`: Cannot call `."op +"()` on a value of class `Quant`.'}
    ${'-stdout'}               | ${'`-stdout`: Cannot call `."op -"()` on `stdout`: it has no such method.'}
    ${'!-n'}                   | ${'`!-n`: Cannot call `."op !"()` on a value of class `Int`.'}
    ${'-!t'}                   | ${'`-!t`: Cannot call `."op -"()` on a value of class `Boolean`.'}
    ${'(-intrinsics.iota().name) ?? 1'}   | ${'`-intrinsics.iota().name`: Cannot use an expression which produces `void` as the receiver of a method call.'}
    ${'n."op -"(1, 2)'}        | ${'`n."op -"(1, 2)`: Method `."op -"()` takes 0 or 1 arguments; got 2.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(message);
  });

  test.each`
    source              | message
    ${'!t == t'}        | ${'Cannot mix `!` with `==` without parentheses.'}
    ${'~n < 1'}         | ${'Cannot mix `~` with `<` without parentheses.'}
    ${'-n :==: -5'}     | ${'Cannot mix `-` with `:==:` without parentheses.'}
    ${'!t instanceof t'} | ${'Cannot mix `!` with `instanceof` without parentheses.'}
    ${'-n as t'}        | ${'Cannot mix `-` with `as` without parentheses.'}
    ${'t && !t != t'}   | ${'Cannot mix `!` with `!=` without parentheses.'}
  `('throws for a prefix form as a comparison\'s or `as`\'s left operand: $source',
    ({ source, message }) => {
      expect(() => FlanParser.parseExpression(source)).toThrow(message);
    });
});
