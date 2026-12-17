import { FabricBoolean, FabricInt } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Call, FreeVariables, Intrinsics } from '@this/flan-ast';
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
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string|Iterator<string>} text The text, or an iterator of chunks
 *   delivering it.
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
 * `x` bound to `7`. There, `intrinsics.iota().name` produces `void`.
 *
 * @param {string} text The expression.
 * @returns {*} The result, or `null` for `void`.
 */
const run = (text) => prepare(text).evaluateElseNull(
  envOf(newVat()).with('x', new FabricInt(7n)));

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

describe('the comparison operators', () => {
  test.each`
    source                          | expected
    ${'1 :==: 1'}                   | ${true}
    ${'1 :==: 2'}                   | ${false}
    ${'1 :!=: 2'}                   | ${true}
    ${'1 :!=: 1'}                   | ${false}
    ${'1 :==: 1.0'}                  | ${false}
    ${'1 :!=: 1.0'}                  | ${true}
    ${'nan :==: nan'}               | ${true}
    ${'-0.0 :==: 0.0'}                | ${false}
    ${'"a" :==: "a"'}               | ${true}
    ${'"a" :==: @a'}                | ${false}
    ${'[1, [2]] :==: [1, [2]]'}     | ${true}
    ${'{ a: 1 } :!=: { a: 2 }'}     | ${true}
    ${'x :==: 7'}                   | ${true}
    ${'7 :!=: x'}                   | ${false}
    ${'stdout :==: stdout'}         | ${true}
    ${'intrinsics.iota() :==: intrinsics.iota()'}         | ${false}
    ${'1:==:1'}                     | ${true}
    ${'x:!=:x'}                     | ${false}
    ${'1\n:==:\n1'}                 | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test('are the calls they are defined as', () => {
    const sugared = /** @type {Call} */ (
      FlanParser.parseExpression('x.class :==: [1][0]'));
    const written = /** @type {Call} */ (
      FlanParser.parseExpression('intrinsics."infix :==:"(x.class, [1][0])'));

    expect(sugared.target).toBeInstanceOf(Intrinsics);
    expect(sugared.name).toBe('infix :==:');
    expect(written.name).toBe('infix :==:');
    expect(FreeVariables.of(written)).toStrictEqual(['intrinsics', 'x']);
    expect(FreeVariables.of(sugared)).toStrictEqual(['x']);
    expect(FreeVariables.of(FlanParser.parseExpression('1 :!=: 2')))
      .toStrictEqual([]);
  });

  test('call the intrinsics object\'s method, with the two operands', () => {
    const env = envOf(newVat());

    expect(prepare('1 :==: [2, 3].length')
      .evaluate(env.with('op :==:', env.lookup('stdout'))))
      .toBe(FabricBoolean.FALSE);
    expect(prepare('1 :==: 1')
      .evaluate(env.with('intrinsics', new FabricInt(5n))))
      .toBe(FabricBoolean.TRUE);
  });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length :==: 2')?.value).toBe(true);
    expect(run('2 :==: [1, 2].length')?.value).toBe(true);
    expect(run('x.class :==: (7).class')?.value).toBe(true);
    expect(run('(1 :==: 1).class.name :==: @Boolean')?.value).toBe(true);
    expect(run('stdout :==: stdout.iota.sequence')?.value).toBe(false);
    expect(run('intrinsics."infix :==:"(1, 1) :==: true')?.value).toBe(true);
  });

  test('are allowed wherever an expression is', () => {
    const value = (source) => run(source)?.value;

    expect(value('[1 :==: 1, 2 :!=: 2][1]')).toBe(false);
    expect(value('{ a: x :==: 7 }["a"]')).toBe(true);
    expect(value('#T@1(1 :==: 1).payload')).toBe(true);
    expect(value('[...[[1] :==: [1]], 3][0]')).toBe(true);
    expect(value('{ ((x :==: 7).class.name.string): 8 }["Boolean"]')).toBe(8n);
    expect(value('[4, 5][[1 :==: 1].length]')).toBe(5n);
    expect(value('(fn () => 0)(...[]) :==: 0')).toBe(true);
    expect(value('((1 :==: 1))')).toBe(true);
    expect(value('(1 :==: 1) :==: (2 :==: 2)')).toBe(true);
    expect(value('(1 :==: 2) :!=: true')).toBe(true);
    expect(value('1 :==: (intrinsics.iota().name ?? 1)')).toBe(true);
    expect(value('(intrinsics.iota().name ?? 1) :==: 1')).toBe(true);
    expect(value('intrinsics.iota().name ?? (1 :==: 1)')).toBe(true);
  });

  test.each`
    source                 | message
    ${'1 :==:'}            | ${'1:7: Expected an expression.'}
    ${':==: 1'}            | ${'1:1: Unexpected token `:==:`; expected an expression.'}
    ${':!=: 1'}            | ${'1:1: Unexpected token `:!=:`; expected an expression.'}
    ${'1 :==: :==: 2'}     | ${'1:8: Unexpected token `:==:`; expected an expression.'}
    ${'[1 :==:]'}          | ${'1:8: Unexpected token `]`; expected an expression.'}
    ${'x(1 :!=:)'}         | ${'1:9: Unexpected token `)`; expected an expression.'}
    ${'1 :==: 2 3'}        | ${'1:10: Unexpected token `3` after the expression.'}
    ${'(1 :==: 2'}         | ${'1:10: Expected `)`.'}
    ${'1 :==: 2 :==: 3'}   | ${'1:10: Cannot chain comparison operators.'}
    ${'1 :==: 2 :!=: 3'}   | ${'1:10: Cannot chain comparison operators.'}
    ${'1 :!=: 2 :==: 3'}   | ${'1:10: Cannot chain comparison operators.'}
    ${'(1 :==: 2) :==: 3 :!=: 4'} | ${'1:19: Cannot chain comparison operators.'}
    ${'1 ?? 2 :==: 3'}     | ${'1:8: Cannot mix `??` with `:==:` without parentheses.'}
    ${'1 :==: 2 ?? 3'}     | ${'1:10: Cannot mix `:==:` with `??` without parentheses.'}
    ${'1 ?? 2 ?? 3 :!=: 4'} | ${'1:13: Cannot mix `??` with `:!=:` without parentheses.'}
    ${'[1 :!=: 2 ?? 3]'}   | ${'1:11: Cannot mix `:!=:` with `??` without parentheses.'}
    ${'1 = 1'}             | ${'1:3: Cannot use `=` in an expression.'}
    ${'1 ! 1'}             | ${'1:3: Unexpected token `!` after the expression.'}
    ${'1 :== 1'}           | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 : ==: 1'}         | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :=: 1'}           | ${'1:3: Unexpected token `:` after the expression.'}
    ${'{ z: 0, a:==: 1 }'}       | ${'1:10: Unexpected token `:==:`; expected `:`.'}
    ${'{ z: 0, "a" :==: "b": 1 }'} | ${'1:13: Unexpected token `:==:`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('leave a `:` what it was where no operator is written', () => {
    expect(run('{ a: 1 }["a"]')?.value).toBe(1n);
    expect(run('{ a:1, b:[2] }["b"][0]')?.value).toBe(2n);
  });

  test('end at a line break in a list, like any expression', () => {
    expect(() => FlanParser.parseTopLevelProgram('1 :==:\n2'))
      .toThrow('1:7: Expected an expression.');
    expect(() => FlanParser.parseTopLevelProgram('1\n:==: 2'))
      .toThrow('2:1: Unexpected token `:==:`; expected an expression.');
    expect(() => FlanParser.parseTopLevelProgram('1 :==: 2 3'))
      .toThrow('1:10: Unexpected token `3`; expected an expression operator '
        + 'or end of statement.');
    expect(FlanParser.parseBlock('(1 :==:\n2)\n3 :!=: 4; 5').statements)
      .toHaveLength(3);
    expect(runProgram('[1 :==:\n1][0]\n2 :!=: [\n2\n].length'))
      .toStrictEqual([true, true]);
  });

  test('call the intrinsics object\'s methods whatever a program binds', () => {
    expect(runProgram(
      'unused const #ident("op :==:") = 5\n'
      + '(fn (unused intrinsics) => 1 :==: 2)(6); '
      + '(fn (unused intrinsics) => 1 :!=: 2)(6)'))
      .toStrictEqual([false, true]);
    expect(runProgram(
      '1 :==: 1\n(fn () { unused const intrinsics = stdout; return 2 })()'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('1 :==: 2; it :!=: 3')))
      .toStrictEqual(['it']);
    expect(/** @type {*} */ (prepare('1 :==: 1')
      .evaluate(coreVat.globalEnvironment)).value).toBe(true);
  });

  test.each`
    source                     | message
    ${'1 :==: intrinsics.iota().name'}    | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'intrinsics.iota().name :!=: 1'}    | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'1 :==: [1][@x]'}         | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'[1][@x] :==: 1'}         | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'1 :==: (y)'}            | ${'`y`: Unbound variable: `y`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FlanRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = 'x.class :==: [1, 2 :!=: 3]';
    const chunks = [...text][Symbol.iterator]();
    const parsed = FlanParser.parseExpression(chunks);

    expect(FreeVariables.of(parsed)).toStrictEqual(['x']);
    expect(coreVat.prepareExpression(parsed).evaluate(
      envOf(newVat()).with('x', new FabricInt(7n))))
      .toBe(FabricBoolean.from(false));
  });
});

describe('the ordering operators', () => {
  test.each`
    source                          | expected
    ${'1 :<: 2'}                    | ${true}
    ${'2 :<: 2'}                    | ${false}
    ${'2 :<=: 2'}                   | ${true}
    ${'3 :<=: 2'}                   | ${false}
    ${'3 :>: 2'}                    | ${true}
    ${'2 :>: 2'}                    | ${false}
    ${'2 :>=: 2'}                   | ${true}
    ${'1 :>=: 2'}                   | ${false}
    ${'1.0 :<: 1'}                   | ${true}
    ${'-0.0 :<: 0.0'}                 | ${true}
    ${'nan :>: infinity'}           | ${true}
    ${'"a" :<: "b"'}                | ${true}
    ${'[1] :<: [1, 0]'}             | ${true}
    ${'{ a: 1 } :>=: { a: 1 }'}     | ${true}
    ${'x :>: 6'}                    | ${true}
    ${'1:<:2'}                      | ${true}
    ${'2:>=:x'}                     | ${false}
    ${'1\n:<=:\n1'}                 | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test.each`
    source                 | expected
    ${'1 :<=>: 2'}         | ${'<'}
    ${'2 :<=>: 2'}         | ${'=='}
    ${'3 :<=>: 2'}         | ${'>'}
    ${'1 :<=>: 1.0'}        | ${'>'}
    ${'nan :<=>: nan'}     | ${'=='}
    ${'-0.0 :<=>: 0.0'}      | ${'<'}
    ${'x:<=>:7'}           | ${'=='}
    ${'[1, 2] :<=>: [1]'}  | ${'>'}
  `('evaluates $source to the symbol $expected', ({ source, expected }) => {
    const result = run(source);

    expect(result?.typeName).toBe('symbol');
    expect(/** @type {*} */ (result).string).toBe(expected);
  });

  test.each([':<:', ':<=:', ':>:', ':>=:', ':<=>:'])(
    '`%s` is the call it is defined as', (operator) => {
      const name    = `infix ${operator}`;
      const sugared = /** @type {Call} */ (
        FlanParser.parseExpression(`x.class ${operator} [1][0]`));
      const written = /** @type {Call} */ (
        FlanParser.parseExpression(`intrinsics."${name}"(x.class, [1][0])`));

      expect(sugared.target).toBeInstanceOf(Intrinsics);
      expect(sugared.name).toBe(name);
      expect(FreeVariables.of(written)).toStrictEqual(['intrinsics', 'x']);
      expect(FreeVariables.of(sugared)).toStrictEqual(['x']);

      const env = envOf(newVat()).with('x', new FabricInt(7n));

      expect(coreVat.prepareExpression(sugared).evaluate(env)
        .equals(coreVat.prepareExpression(written).evaluate(env)))
        .toBe(true);
      expect(prepare(`1 ${operator} 2`)
        .evaluate(env.with('intrinsics', new FabricInt(5n)))
        .equals(prepare(`1 ${operator} 2`).evaluate(env)))
        .toBe(true);
    });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length :<: 3')?.value).toBe(true);
    expect(run('3 :>: [1, 2].length')?.value).toBe(true);
    expect(run('(1 :<=>: 2).class.name :==: @Symbol')?.value).toBe(true);
    expect(run('(1 :<: 2).class.name :==: @Boolean')?.value).toBe(true);
    expect(run('(1 :<=>: 2) :==: @"<"')?.value).toBe(true);
    expect(run('1 :<: (intrinsics.iota().name ?? 2)')?.value).toBe(true);
    expect(run('intrinsics.iota().name ?? (1 :>: 2)')?.value).toBe(false);
  });

  test.each`
    source                 | message
    ${'1 :<:'}             | ${'1:6: Expected an expression.'}
    ${':<: 1'}             | ${'1:1: Unexpected token `:<:`; expected an expression.'}
    ${':<=>: 1'}           | ${'1:1: Unexpected token `:<=>:`; expected an expression.'}
    ${'1 :>=: :>=: 2'}     | ${'1:8: Unexpected token `:>=:`; expected an expression.'}
    ${'1 :<: 2 :<: 3'}     | ${'1:9: Cannot chain comparison operators.'}
    ${'1 :<=: 2 :>: 3'}    | ${'1:10: Cannot chain comparison operators.'}
    ${'1 :<=>: 2 :==: 3'}  | ${'1:11: Cannot chain comparison operators.'}
    ${'1 :!=: 2 :>=: 3'}   | ${'1:10: Cannot chain comparison operators.'}
    ${'1 :<=>: 2 :<=>: 3'} | ${'1:11: Cannot chain comparison operators.'}
    ${'1 ?? 2 :<: 3'}      | ${'1:8: Cannot mix `??` with `:<:` without parentheses.'}
    ${'1 :>=: 2 ?? 3'}     | ${'1:10: Cannot mix `:>=:` with `??` without parentheses.'}
    ${'1 ?? 2 :<=>: 3'}    | ${'1:8: Cannot mix `??` with `:<=>:` without parentheses.'}
    ${'1 :<=> 2'}          | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :< 2'}            | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :<>: 2'}          | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :=>: 2'}          | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :<: 2 < 3'}       | ${'1:9: Cannot chain comparison operators.'}
    ${'1 !< 2'}            | ${'1:3: Unexpected token `!` after the expression.'}
    ${'{ z: 0, a:<: 1 }'}        | ${'1:10: Unexpected token `:<:`; expected `:`.'}
    ${'{ z: 0, a:<=>:1 }'}       | ${'1:10: Unexpected token `:<=>:`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('call the intrinsics object\'s methods whatever a program binds', () => {
    expect(runProgram(
      'unused const #ident("op :<:") = 5\n'
      + '(fn (unused intrinsics) => 1 :<: 2)(6); '
      + '(fn (unused intrinsics) => 1 :>: 2)(6)'))
      .toStrictEqual([true, false]);
    expect(runProgram(
      '1 :<: 2\n(fn () { unused const intrinsics = stdout; return 2 })()'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('1 :<: 2; it :<=>: 3; 4 :>=: 5')))
      .toStrictEqual(['it']);
    expect(/** @type {*} */ (prepare('1 :<=>: 1')
      .evaluate(coreVat.globalEnvironment)).string).toBe('==');
  });

  test.each`
    source                     | message
    ${'1 :<: intrinsics.iota().name'}     | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'intrinsics.iota().name :<=>: 1'}   | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'[1][@x] :>: 1'}          | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FlanRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x :<=>: 7, x:<:8, x :>=: 8, x :<=: 7, x :>: 7]';
    const chunks = [...text][Symbol.iterator]();
    const env    = envOf(newVat()).with('x', new FabricInt(7n));
    const result = prepare(chunks).evaluate(env);

    expect(result.equals(
      prepare('[@"==", true, false, true, false]').evaluate(env)))
      .toBe(true);
  });
});

describe('the intra-type equality operators', () => {
  test.each`
    source                              | expected
    ${'1 == 1'}                         | ${true}
    ${'1 == 2'}                         | ${false}
    ${'1 != 2'}                         | ${true}
    ${'1 != 1'}                         | ${false}
    ${'nan == nan'}                     | ${false}
    ${'nan != nan'}                     | ${true}
    ${'-0.0 == 0.0'}                      | ${true}
    ${'-0.0 != 0.0'}                      | ${false}
    ${'"a" == "a"'}                     | ${true}
    ${'@a != @b'}                       | ${true}
    ${'null == null'}                   | ${true}
    ${'true != false'}                  | ${true}
    ${'#quant[m: 1.0] == #quant[m: 1.0]'} | ${true}
    ${'#quant[m: nan] != #quant[m: nan]'} | ${true}
    ${'[1, 2] == [1, 2, 3]'}            | ${false}
    ${'[1, 2] == []'}                   | ${false}
    ${'[] == []'}                       | ${true}
    ${'[1, "x"] == [2, 5]'}             | ${false}
    ${'[nan] == [nan]'}                 | ${true}
    ${'[-0.0] == [0.0]'}                  | ${false}
    ${'{ a: 1 } == { b: 1 }'}           | ${false}
    ${'#T@1(1) != #U@1(1)'}             | ${true}
    ${'stdout == stdout'}               | ${true}
    ${'intrinsics.iota() != intrinsics.iota()'}               | ${true}
    ${'stdout == stderr'}               | ${false}
    ${'x == 7'}                         | ${true}
    ${'1==1'}                           | ${true}
    ${'x!=x'}                           | ${false}
    ${'1\n==\n1'}                       | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test.each(['==', '!='])('`%s` is the call it is defined as', (operator) => {
    const name    = `infix ${operator}`;
    const sugared = /** @type {Call} */ (
      FlanParser.parseExpression(`x.class.name ${operator} [@Int][0]`));
    const written = /** @type {Call} */ (
      FlanParser.parseExpression(`intrinsics."${name}"(x.class.name, [@Int][0])`));

    expect(sugared.target).toBeInstanceOf(Intrinsics);
    expect(sugared.name).toBe(name);
    expect(FreeVariables.of(written)).toStrictEqual(['intrinsics', 'x']);
    expect(FreeVariables.of(sugared)).toStrictEqual(['x']);

    const env = envOf(newVat()).with('x', new FabricInt(7n));

    expect(coreVat.prepareExpression(sugared).evaluate(env)
      .equals(coreVat.prepareExpression(written).evaluate(env)))
      .toBe(true);
    expect(prepare(`1 ${operator} 2`)
      .evaluate(env.with('intrinsics', new FabricInt(5n)))
      .equals(prepare(`1 ${operator} 2`).evaluate(env)))
      .toBe(true);
  });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length == 2')?.value).toBe(true);
    expect(run('2 != [1, 2].length')?.value).toBe(false);
    expect(run('(1 == 2).class.name == @Boolean')?.value).toBe(true);
    expect(run('(1 == 1) == true')?.value).toBe(true);
    expect(run('1 == (intrinsics.iota().name ?? 1)')?.value).toBe(true);
    expect(run('intrinsics.iota().name ?? (1 != 2)')?.value).toBe(true);
  });

  test.each`
    source                 | message
    ${'1 =='}              | ${'1:5: Expected an expression.'}
    ${'== 1'}              | ${'1:1: Unexpected token `==`; expected an expression.'}
    ${'!= 1'}              | ${'1:1: Unexpected token `!=`; expected an expression.'}
    ${'1 == == 2'}         | ${'1:6: Unexpected token `==`; expected an expression.'}
    ${'1 == 2 == 3'}       | ${'1:8: Cannot chain comparison operators.'}
    ${'1 == 2 != 3'}       | ${'1:8: Cannot chain comparison operators.'}
    ${'1 != 2 :==: 3'}     | ${'1:8: Cannot chain comparison operators.'}
    ${'1 :<=>: 2 == 3'}    | ${'1:11: Cannot chain comparison operators.'}
    ${'(1 == 2) == 3 != 4'} | ${'1:15: Cannot chain comparison operators.'}
    ${'1 ?? 2 == 3'}       | ${'1:8: Cannot mix `??` with `==` without parentheses.'}
    ${'1 != 2 ?? 3'}       | ${'1:8: Cannot mix `!=` with `??` without parentheses.'}
    ${'1 === 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 !== 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 = = 2'}           | ${'1:3: Cannot use `=` in an expression.'}
    ${'1 =! 2'}            | ${'1:3: Cannot use `=` in an expression.'}
    ${'1 ! = 2'}           | ${'1:3: Unexpected token `!` after the expression.'}
    ${'! = 1'}             | ${'1:3: Unexpected token `=`; expected an expression.'}
    ${'1 =< 2'}            | ${'1:3: Cannot use `=` in an expression.'}
    ${'1 == 2 < 3'}        | ${'1:8: Cannot chain comparison operators.'}
    ${'{ z: 0, a == 1 }'}        | ${'1:11: Unexpected token `==`; expected `:`.'}
    ${'{ a: 1 == }'}       | ${'1:11: Unexpected token `}`; expected an expression.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('leave `=` what it was in a `const` declaration', () => {
    expect(runProgram('const a = 1; a')).toStrictEqual([1n]);
    expect(runProgram('const a =1; a')).toStrictEqual([1n]);
    expect(runProgram('const a = 1 == 1; a')).toStrictEqual([true]);
    expect(runProgram('const a = 1 != 1; a')).toStrictEqual([false]);
    expect(() => FlanParser.parseTopLevelProgram('const a == 1'))
      .toThrow('1:9: Unexpected token `==`; expected `=`.');
    expect(() => FlanParser.parseTopLevelProgram('const a ==1'))
      .toThrow('1:9: Unexpected token `==`; expected `=`.');
    expect(() => FlanParser.parseTopLevelProgram('const a != 1'))
      .toThrow('1:9: Unexpected token `!=`; expected `=`.');
  });

  test('call the intrinsics object\'s methods whatever a program binds', () => {
    expect(runProgram(
      'unused const #ident("op ==") = 5\n'
      + '(fn (unused intrinsics) => 1 == 2)(6); '
      + '(fn (unused intrinsics) => 1 != 2)(6)'))
      .toStrictEqual([false, true]);
    expect(runProgram(
      '1 == 1\n(fn () { unused const intrinsics = stdout; return 2 })()'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('1 == 2; it != 3')))
      .toStrictEqual(['it']);
    expect(/** @type {*} */ (prepare('1 == 1')
      .evaluate(coreVat.globalEnvironment)).value).toBe(true);
  });

  test.each`
    source                             | message
    ${'1 == 1.0'}                       | ${'`1 == 1.0`: Cannot compare a value of class `Int` with one of class `Float`.'}
    ${'1.0 != 1'}                       | ${'`1.0 != 1`: Cannot compare a value of class `Float` with one of class `Int`.'}
    ${'[1] == { a: 1 }'}               | ${'`[1] == { a: 1 }`: Cannot compare a value of class `Array` with one of class `Record`.'}
    ${'#quant[m: 1.0] == #quant[s: 1.0]'} | ${'`#quant[m: 1.0] == #quant[s: 1.0]`: Cannot compare quants of different units: `m`, `s`.'}
    ${'1 == intrinsics.iota().name'}              | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'intrinsics.iota().name != 1'}              | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'[1][@x] == 1'}                   | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FlanRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x == 7, x!=7, x == 8, x != 8]';
    const chunks = [...text][Symbol.iterator]();
    const env    = envOf(newVat()).with('x', new FabricInt(7n));
    const result = prepare(chunks).evaluate(env);

    expect(result.equals(
      prepare('[true, false, false, true]').evaluate(env)))
      .toBe(true);
  });
});

describe('the intra-type ordering operators', () => {
  test.each`
    source                              | expected
    ${'1 < 2'}                          | ${true}
    ${'2 < 2'}                          | ${false}
    ${'2 <= 2'}                         | ${true}
    ${'3 <= 2'}                         | ${false}
    ${'3 > 2'}                          | ${true}
    ${'2 > 2'}                          | ${false}
    ${'2 >= 2'}                         | ${true}
    ${'1 >= 2'}                         | ${false}
    ${'nan < 1.0'}                       | ${false}
    ${'nan >= 1.0'}                      | ${false}
    ${'nan <= nan'}                     | ${false}
    ${'-0.0 < 0.0'}                       | ${false}
    ${'-0.0 >= 0.0'}                      | ${true}
    ${'"a" < "b"'}                      | ${true}
    ${'@b > @a'}                        | ${true}
    ${'[1, 2] < [1, 3]'}                | ${true}
    ${'[1, nan] < [2, nan]'}            | ${true}
    ${'[nan, 1] < [nan, 2]'}            | ${true}
    ${'[1] < [1, 0]'}                   | ${true}
    ${'[1, "x"] < [2, 5]'}              | ${true}
    ${'[-0.0] < [0.0]'}                   | ${true}
    ${'{ a: 1 } <= { a: 1 }'}           | ${true}
    ${'{ a: 9 } < { b: 0 }'}            | ${true}
    ${'#T@1(9) < #U@1(0)'}              | ${true}
    ${'stderr < stdout'}                | ${true}
    ${'#quant[m: 1.0] < #quant[m: 2.0]'}  | ${true}
    ${'x > 6'}                          | ${true}
    ${'1<2'}                            | ${true}
    ${'x>=x'}                           | ${true}
    ${'1<-2'}                           | ${false}
    ${'1\n<\n2'}                        | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test.each`
    source                 | expected
    ${'1 <=> 2'}           | ${'<'}
    ${'2 <=> 2'}           | ${'=='}
    ${'3 <=> 2'}           | ${'>'}
    ${'-0.0 <=> 0.0'}        | ${'=='}
    ${'[1, 2] <=> [1, 1]'} | ${'>'}
    ${'[nan] <=> [nan]'}   | ${'=='}
    ${'[1, 2] <=> [1]'}    | ${'>'}
    ${'x<=>x'}             | ${'=='}
  `('evaluates $source to the symbol $expected', ({ source, expected }) => {
    const result = run(source);

    expect(result?.typeName).toBe('symbol');
    expect(result?.string).toBe(expected);
  });

  test('the quaternary compare of an unordered pair produces `void`', () => {
    expect(run('nan <=> 1.0')).toBeNull();
    expect(run('#quant[m: nan] <=> #quant[m: 1.0]')).toBeNull();
    expect(run('[nan, 1] <=> [nan, 2]')?.string).toBe('<');
    expect(run('(nan <=> 1.0) ?? @unordered')?.string).toBe('unordered');
    expect(run('(1.0 <=> 2.0) ?? @unordered')?.string).toBe('<');
    expect(() => run('[nan <=> 1.0]')).toThrow(
      'Cannot use an expression which produces `void` as a method argument.');
    expect(() => run('(nan <=> 1.0) == @"<"')).toThrow(
      '`nan <=> 1.0`: Cannot use an expression which produces `void` '
      + 'as a method argument.');
  });

  test.each(['<', '<=', '>', '>=', '<=>'])(
    '`%s` is the call it is defined as', (operator) => {
      const name    = `infix ${operator}`;
      const sugared = /** @type {Call} */ (
        FlanParser.parseExpression(`x.sequence ${operator} [7][0]`));
      const written = /** @type {Call} */ (
        FlanParser.parseExpression(`intrinsics."${name}"(x.sequence, [7][0])`));

      expect(sugared.target).toBeInstanceOf(Intrinsics);
      expect(sugared.name).toBe(name);
      expect(FreeVariables.of(written)).toStrictEqual(['intrinsics', 'x']);
      expect(FreeVariables.of(sugared)).toStrictEqual(['x']);

      const env = envOf(newVat()).with('x', newVat().makeIota());

      expect(coreVat.prepareExpression(sugared).evaluate(env)
        .equals(coreVat.prepareExpression(written).evaluate(env)))
        .toBe(true);
      expect(prepare(`1 ${operator} 2`)
        .evaluate(env.with('intrinsics', new FabricInt(5n)))
        .equals(prepare(`1 ${operator} 2`).evaluate(env)))
        .toBe(true);
    });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length < 3')?.value).toBe(true);
    expect(run('3 <= [1, 2].length')?.value).toBe(false);
    expect(run('(1 < 2).class.name == @Boolean')?.value).toBe(true);
    expect(run('(1 <=> 2).string')?.value).toBe('<');
    expect(run('(1 < 2) == (2 > 1)')?.value).toBe(true);
  });

  test.each`
    source                 | message
    ${'1 <'}               | ${'1:4: Expected an expression.'}
    ${'1 <=>'}             | ${'1:6: Expected an expression.'}
    ${'< 1'}               | ${'1:1: Unexpected token `<`; expected an expression.'}
    ${'>= 1'}              | ${'1:1: Unexpected token `>=`; expected an expression.'}
    ${'<=> 1'}             | ${'1:1: Unexpected token `<=>`; expected an expression.'}
    ${'1 < 2 < 3'}         | ${'1:7: Cannot chain comparison operators.'}
    ${'1 <= 2 > 3'}        | ${'1:8: Cannot chain comparison operators.'}
    ${'1 <=> 2 <=> 3'}     | ${'1:9: Cannot chain comparison operators.'}
    ${'1 >= 2 == 3'}       | ${'1:8: Cannot chain comparison operators.'}
    ${'1 < 2 :<: 3'}       | ${'1:7: Cannot chain comparison operators.'}
    ${'x<y>(1)'}           | ${'1:4: Cannot chain comparison operators.'}
    ${'1 ?? 2 < 3'}        | ${'1:8: Cannot mix `??` with `<` without parentheses.'}
    ${'1 <=> 2 ?? 3'}      | ${'1:9: Cannot mix `<=>` with `??` without parentheses.'}
    ${'1 <> 2'}            | ${'1:4: Unexpected token `>`; expected an expression.'}
    ${'1 < = 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 <== 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 <=>: 2'}          | ${'1:6: Unexpected token `:`; expected an expression.'}
    ${'1 =< 2'}            | ${'1:3: Cannot use `=` in an expression.'}
    ${'1 => 2'}            | ${'1:3: Unexpected token `=>` after the expression.'}
    ${'{ z: 0, a < 1 }'}         | ${'1:11: Unexpected token `<`; expected `:`.'}
    ${'{ z: 0, a <=> 1 }'}       | ${'1:11: Unexpected token `<=>`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('call the intrinsics object\'s methods whatever a program binds', () => {
    expect(runProgram(
      'unused const #ident("op <") = 5\n'
      + '(fn (unused intrinsics) => 1 < 2)(6); '
      + '(fn (unused intrinsics) => 1 > 2)(6)'))
      .toStrictEqual([true, false]);
    expect(runProgram(
      '1 < 2\n(fn () { unused const intrinsics = stdout; return 2 })()'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('1 < 2; it <=> 3; 4 >= 5; 6 <= 7; 8 > 9')))
      .toStrictEqual(['it']);
    expect(/** @type {*} */ (prepare('1 <=> 1')
      .evaluate(coreVat.globalEnvironment)).string).toBe('==');
  });

  test.each`
    source                             | message
    ${'1 < 1.0'}                        | ${'`1 < 1.0`: Cannot compare a value of class `Int` with one of class `Float`.'}
    ${'1.0 <=> 1'}                      | ${'`1.0 <=> 1`: Cannot compare a value of class `Float` with one of class `Int`.'}
    ${'{ a: 1 } >= [1]'}               | ${'`{ a: 1 } >= [1]`: Cannot compare a value of class `Record` with one of class `Array`.'}
    ${'#quant[m: 1.0] < #quant[s: 1.0]'} | ${'`#quant[m: 1.0] < #quant[s: 1.0]`: Cannot compare quants of different units: `m`, `s`.'}
    ${'#quant[m: 1] < #quant[m: 1.0]'}  | ${'`#quant[m: 1] < #quant[m: 1.0]`: Cannot compare a value of class `Int` with one of class `Float`.'}
    ${'1 < intrinsics.iota().name'}               | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'intrinsics.iota().name <=> 1'}             | ${'`intrinsics.iota().name`: Cannot use an expression which produces `void` as a method argument.'}
    ${'[1][@x] > 1'}                    | ${'`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FlanRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x < 8, x<=7, x > 7, x>=8, x <=> 7, x<=>8]';
    const chunks = [...text][Symbol.iterator]();
    const env    = envOf(newVat()).with('x', new FabricInt(7n));
    const result = prepare(chunks).evaluate(env);

    expect(result.equals(
      prepare('[true, true, false, false, @"==", @"<"]')
        .evaluate(env)))
      .toBe(true);
  });
});
