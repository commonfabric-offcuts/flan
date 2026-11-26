import { FabricBoolean, FabricInt } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Call, FreeVariables, VarRef } from '@this/flan-ast';
import { Environment, FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'fabrival-tester/unit/spanText.js';

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string|Iterator<string>} text The text, or an iterator of chunks
 *   delivering it.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text, 'test')));

/**
 * Parses the text of a statement list, from a source named `test`, and
 * prepares it for evaluation; a runtime error from it says, in its message,
 * what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareProgram>} The prepared
 *   program, as `withSpanText()` wraps it.
 */
const prepareProgram = (text) => withSpanText(text,
  FlanRuntime.prepareProgram(FlanParser.parseProgram(text, 'test')));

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
const newVat = () => new Vat({ stdout: QUIET_SINK, stderr: QUIET_SINK });

/**
 * Evaluates an expression in a new vat's standard global environment, with
 * `x` bound to `7`. There, `iota().name` produces no value.
 *
 * @param {string} text The expression.
 * @returns {*} The result, or `null` for no value.
 */
const run = (text) => prepare(text).evaluateElseNull(
  newVat().globalEnvironment.with('x', new FabricInt(7n)));

/**
 * Evaluates a program in a new vat's standard global environment.
 *
 * @param {string} text The program.
 * @returns {Array<*>} The results' JS values.
 */
const runProgram = (text) =>
  [...prepareProgram(text).results(newVat().globalEnvironment)]
    .map((v) => /** @type {*} */ (v).value);

describe('the comparison operators', () => {
  test.each`
    source                          | expected
    ${'1 :==: 1'}                   | ${true}
    ${'1 :==: 2'}                   | ${false}
    ${'1 :!=: 2'}                   | ${true}
    ${'1 :!=: 1'}                   | ${false}
    ${'1 :==: 1.'}                  | ${false}
    ${'1 :!=: 1.'}                  | ${true}
    ${'nan :==: nan'}               | ${true}
    ${'-0. :==: 0.'}                | ${false}
    ${'"a" :==: "a"'}               | ${true}
    ${'"a" :==: @a'}                | ${false}
    ${'[1, [2]] :==: [1, [2]]'}     | ${true}
    ${'{ a: 1 } :!=: { a: 2 }'}     | ${true}
    ${'x :==: 7'}                   | ${true}
    ${'7 :!=: x'}                   | ${false}
    ${'iota :==: iota'}             | ${true}
    ${'iota() :==: iota()'}         | ${false}
    ${'1:==:1'}                     | ${true}
    ${'x:!=:x'}                     | ${false}
    ${'1\n:==:\n1'}                 | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test('are the calls they are defined as', () => {
    const sugared = /** @type {Call} */ (
      FlanParser.parseExpression('x.type :==: [1][0]'));
    const written = /** @type {Call} */ (
      FlanParser.parseExpression('#ident("op :==:")(x.type, [1][0])'));

    expect(sugared.target).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (sugared.target).name).toBe('op :==:');
    expect(/** @type {VarRef} */ (written.target).name).toBe('op :==:');
    expect(FreeVariables.of(sugared)).toStrictEqual(FreeVariables.of(written));
    expect(FreeVariables.of(sugared)).toStrictEqual(['op :==:', 'x']);
    expect(FreeVariables.of(FlanParser.parseExpression('1 :!=: 2')))
      .toStrictEqual(['op :!=:']);
  });

  test('call whatever the name is bound to, with the two operands', () => {
    const env = newVat().globalEnvironment;

    expect(() => prepare('1 :==: [2, 3].length')
      .evaluate(env.with('op :==:', env.lookup('iota'))))
      .toThrow('`1 :==: [2, 3].length`: Function `iota` takes 0 '
        + 'arguments; got 2.');
    expect(() => prepare('1 :==: 2')
      .evaluate(env.with('op :==:', new FabricInt(5n))))
      .toThrow('`1 :==: 2`: Cannot call a value of type `int`.');
  });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length :==: 2')?.value).toBe(true);
    expect(run('2 :==: [1, 2].length')?.value).toBe(true);
    expect(run('x.type :==: (7).type')?.value).toBe(true);
    expect(run('(1 :==: 1).type :==: @boolean')?.value).toBe(true);
    expect(run('iota :==: iota.iota.sequence')?.value).toBe(false);
    expect(run('#ident("op :==:")(1, 1) :==: true')?.value).toBe(true);
  });

  test('are allowed wherever an expression is', () => {
    const value = (source) => run(source)?.value;

    expect(value('[1 :==: 1, 2 :!=: 2][1]')).toBe(false);
    expect(value('{ a: x :==: 7 }["a"]')).toBe(true);
    expect(value('#T@1(1 :==: 1).payload')).toBe(true);
    expect(value('[...[[1] :==: [1]], 3][0]')).toBe(true);
    expect(value('{ ((x :==: 7).type.string): 8 }["boolean"]')).toBe(8n);
    expect(value('[4, 5][[1 :==: 1].length]')).toBe(5n);
    expect(value('iota(...[]).sequence :==: 0')).toBe(true);
    expect(value('((1 :==: 1))')).toBe(true);
    expect(value('(1 :==: 1) :==: (2 :==: 2)')).toBe(true);
    expect(value('(1 :==: 2) :!=: true')).toBe(true);
    expect(value('1 :==: (iota().name ?? 1)')).toBe(true);
    expect(value('(iota().name ?? 1) :==: 1')).toBe(true);
    expect(value('iota().name ?? (1 :==: 1)')).toBe(true);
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
    ${'1 = 1'}             | ${'1:3: Unexpected token `=` after the expression.'}
    ${'1 ! 1'}             | ${'1:3: Unexpected token `!` after the expression.'}
    ${'1 :== 1'}           | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 : ==: 1'}         | ${'1:3: Unexpected token `:` after the expression.'}
    ${'1 :=: 1'}           | ${'1:3: Unexpected token `:` after the expression.'}
    ${'void :==: 1'}       | ${'1:1: Unexpected word: `void`.'}
    ${'{ a:==: 1 }'}       | ${'1:4: Unexpected token `:==:`; expected `:`.'}
    ${'{ "a" :==: "b": 1 }'} | ${'1:7: Unexpected token `:==:`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('leave a `:` what it was where no operator is written', () => {
    expect(run('{ a: 1 }["a"]')?.value).toBe(1n);
    expect(run('{ a:1, b:[2] }["b"][0]')?.value).toBe(2n);
  });

  test('end at a line break in a list, like any expression', () => {
    expect(() => FlanParser.parseProgram('1 :==:\n2'))
      .toThrow('1:7: Expected an expression.');
    expect(() => FlanParser.parseProgram('1\n:==: 2'))
      .toThrow('2:1: Unexpected token `:==:`; expected an expression.');
    expect(() => FlanParser.parseProgram('1 :==: 2 3'))
      .toThrow('1:10: Unexpected token `3`; expected an expression operator '
        + 'or end of statement.');
    expect(FlanParser.parseProgram('(1 :==:\n2)\n3 :!=: 4; 5').statements)
      .toHaveLength(3);
    expect(runProgram('[1 :==:\n1][0]\n2 :!=: [\n2\n].length'))
      .toStrictEqual([true, true]);
  });

  test('refer to the variable in scope where they are written', () => {
    expect(runProgram(
      'const #ident("op :==:") = #ident("op :!=:")\n1 :==: 1; 1 :!=: 1'))
      .toStrictEqual([false, false]);
    expect(runProgram('1 :==: 1\nconst #ident("op :==:") = iota\n2'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseProgram('1 :==: 2; it :!=: 3')))
      .toStrictEqual(['op :==:', 'op :!=:', 'it']);
    expect(() => prepare('1 :==: 1').evaluate(Environment.EMPTY))
      .toThrow('Unbound variable: `#ident("op :==:")`.');
  });

  test.each`
    source                     | message
    ${'1 :==: iota().name'}    | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'iota().name :!=: 1'}    | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'1 :==: [1][5]'}         | ${'`[1][5]`: Index 5 out of range (length 1).'}
    ${'[1][5] :==: 1'}         | ${'`[1][5]`: Index 5 out of range (length 1).'}
    ${'1 :==: (y)'}            | ${'`y`: Unbound variable: `y`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FabrivalRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = 'x.type :==: [1, 2 :!=: 3]';
    const chunks = [...text][Symbol.iterator]();
    const parsed = FlanParser.parseExpression(chunks);

    expect(FreeVariables.of(parsed)).toStrictEqual(['op :==:', 'x', 'op :!=:']);
    expect(FlanRuntime.prepareExpression(parsed).evaluate(
      newVat().globalEnvironment.with('x', new FabricInt(7n))))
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
    ${'1. :<: 1'}                   | ${true}
    ${'-0. :<: 0.'}                 | ${true}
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
    ${'1 :<=>: 1.'}        | ${'>'}
    ${'nan :<=>: nan'}     | ${'=='}
    ${'-0. :<=>: 0.'}      | ${'<'}
    ${'x:<=>:7'}           | ${'=='}
    ${'[1, 2] :<=>: [1]'}  | ${'>'}
  `('evaluates $source to the symbol $expected', ({ source, expected }) => {
    const result = run(source);

    expect(result?.typeName).toBe('symbol');
    expect(/** @type {*} */ (result).string).toBe(expected);
  });

  test.each([':<:', ':<=:', ':>:', ':>=:', ':<=>:'])(
    '`%s` is the call it is defined as', (operator) => {
      const name    = `op ${operator}`;
      const sugared = /** @type {Call} */ (
        FlanParser.parseExpression(`x.type ${operator} [1][0]`));
      const written = /** @type {Call} */ (
        FlanParser.parseExpression(`#ident("${name}")(x.type, [1][0])`));

      expect(sugared.target).toBeInstanceOf(VarRef);
      expect(/** @type {VarRef} */ (sugared.target).name).toBe(name);
      expect(FreeVariables.of(sugared))
        .toStrictEqual(FreeVariables.of(written));
      expect(FreeVariables.of(sugared)).toStrictEqual([name, 'x']);

      const env = newVat().globalEnvironment.with('x', new FabricInt(7n));

      expect(FlanRuntime.prepareExpression(sugared).evaluate(env)
        .equals(FlanRuntime.prepareExpression(written).evaluate(env)))
        .toBe(true);
      expect(() => prepare(`1 ${operator} 2`)
        .evaluate(env.with(name, new FabricInt(5n))))
        .toThrow(`\`1 ${operator} 2\`: Cannot call a value of type `
          + '`int`.');
    });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length :<: 3')?.value).toBe(true);
    expect(run('3 :>: [1, 2].length')?.value).toBe(true);
    expect(run('(1 :<=>: 2).type :==: @symbol')?.value).toBe(true);
    expect(run('(1 :<: 2).type :==: @boolean')?.value).toBe(true);
    expect(run('(1 :<=>: 2) :==: @"<"')?.value).toBe(true);
    expect(run('1 :<: (iota().name ?? 2)')?.value).toBe(true);
    expect(run('iota().name ?? (1 :>: 2)')?.value).toBe(false);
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
    ${'{ a:<: 1 }'}        | ${'1:4: Unexpected token `:<:`; expected `:`.'}
    ${'{ a:<=>:1 }'}       | ${'1:4: Unexpected token `:<=>:`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('refer to the variable in scope where they are written', () => {
    expect(runProgram(
      'const #ident("op :<:") = #ident("op :>:")\n1 :<: 2; 1 :>: 2'))
      .toStrictEqual([false, false]);
    expect(runProgram('1 :<: 2\nconst #ident("op :<:") = iota\n2'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseProgram('1 :<: 2; it :<=>: 3; 4 :>=: 5')))
      .toStrictEqual(['op :<:', 'op :<=>:', 'it', 'op :>=:']);
    expect(() => prepare('1 :<=>: 1').evaluate(Environment.EMPTY))
      .toThrow('Unbound variable: `#ident("op :<=>:")`.');
  });

  test.each`
    source                     | message
    ${'1 :<: iota().name'}     | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'iota().name :<=>: 1'}   | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'[1][5] :>: 1'}          | ${'`[1][5]`: Index 5 out of range (length 1).'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FabrivalRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x :<=>: 7, x:<:8, x :>=: 8, x :<=: 7, x :>: 7]';
    const chunks = [...text][Symbol.iterator]();
    const env    = newVat().globalEnvironment.with('x', new FabricInt(7n));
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
    ${'-0. == 0.'}                      | ${true}
    ${'-0. != 0.'}                      | ${false}
    ${'"a" == "a"'}                     | ${true}
    ${'@a != @b'}                       | ${true}
    ${'null == null'}                   | ${true}
    ${'true != false'}                  | ${true}
    ${'#quant[m: 1.] == #quant[m: 1.]'} | ${true}
    ${'#quant[m: nan] != #quant[m: nan]'} | ${true}
    ${'iota == iota'}                   | ${true}
    ${'iota() != iota()'}               | ${true}
    ${'x == 7'}                         | ${true}
    ${'1==1'}                           | ${true}
    ${'x!=x'}                           | ${false}
    ${'1\n==\n1'}                       | ${true}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)).toBe(FabricBoolean.from(expected));
  });

  test.each(['==', '!='])('`%s` is the call it is defined as', (operator) => {
    const name    = `op ${operator}`;
    const sugared = /** @type {Call} */ (
      FlanParser.parseExpression(`x.type ${operator} [@int][0]`));
    const written = /** @type {Call} */ (
      FlanParser.parseExpression(`#ident("${name}")(x.type, [@int][0])`));

    expect(sugared.target).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (sugared.target).name).toBe(name);
    expect(FreeVariables.of(sugared)).toStrictEqual(FreeVariables.of(written));
    expect(FreeVariables.of(sugared)).toStrictEqual([name, 'x']);

    const env = newVat().globalEnvironment.with('x', new FabricInt(7n));

    expect(FlanRuntime.prepareExpression(sugared).evaluate(env)
      .equals(FlanRuntime.prepareExpression(written).evaluate(env)))
      .toBe(true);
    expect(() => prepare(`1 ${operator} 2`)
      .evaluate(env.with(name, new FabricInt(5n))))
      .toThrow(`\`1 ${operator} 2\`: Cannot call a value of type `
        + '`int`.');
  });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length == 2')?.value).toBe(true);
    expect(run('2 != [1, 2].length')?.value).toBe(false);
    expect(run('(1 == 2).type == @boolean')?.value).toBe(true);
    expect(run('(1 == 1) == true')?.value).toBe(true);
    expect(run('1 == (iota().name ?? 1)')?.value).toBe(true);
    expect(run('iota().name ?? (1 != 2)')?.value).toBe(true);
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
    ${'1 = = 2'}           | ${'1:3: Unexpected token `=` after the expression.'}
    ${'1 =! 2'}            | ${'1:3: Unexpected token `=` after the expression.'}
    ${'1 ! = 2'}           | ${'1:3: Unexpected token `!` after the expression.'}
    ${'! = 1'}             | ${'1:3: Unexpected token `=`; expected an expression.'}
    ${'1 =< 2'}            | ${'1:3: Unexpected token `=` after the expression.'}
    ${'1 == 2 < 3'}        | ${'1:8: Cannot chain comparison operators.'}
    ${'{ a == 1 }'}        | ${'1:5: Unexpected token `==`; expected `:`.'}
    ${'{ a: 1 == }'}       | ${'1:11: Unexpected token `}`; expected an expression.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('leave `=` what it was in a `const` declaration', () => {
    expect(runProgram('const a = 1; a')).toStrictEqual([1n]);
    expect(runProgram('const a =1; a')).toStrictEqual([1n]);
    expect(runProgram('const a = 1 == 1; a')).toStrictEqual([true]);
    expect(runProgram('const a = 1 != 1; a')).toStrictEqual([false]);
    expect(() => FlanParser.parseProgram('const a == 1'))
      .toThrow('1:9: Unexpected token `==`; expected `=`.');
    expect(() => FlanParser.parseProgram('const a ==1'))
      .toThrow('1:9: Unexpected token `==`; expected `=`.');
    expect(() => FlanParser.parseProgram('const a != 1'))
      .toThrow('1:9: Unexpected token `!=`; expected `=`.');
  });

  test('refer to the variable in scope where they are written', () => {
    expect(runProgram(
      'const #ident("op ==") = #ident("op !=")\n1 == 2; 1 != 2'))
      .toStrictEqual([true, true]);
    expect(runProgram('1 == 1\nconst #ident("op ==") = iota\n2'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseProgram('1 == 2; it != 3')))
      .toStrictEqual(['op ==', 'op !=', 'it']);
    expect(() => prepare('1 == 1').evaluate(Environment.EMPTY))
      .toThrow('Unbound variable: `#ident("op ==")`.');
  });

  test.each`
    source                             | message
    ${'1 == 1.'}                       | ${'`1 == 1.`: Cannot compare values of different types: `int`, `float`.'}
    ${'1. != 1'}                       | ${'`1. != 1`: Cannot compare values of different types: `float`, `int`.'}
    ${'[1] == [1, 2]'}                 | ${'`[1] == [1, 2]`: Cannot compare arrays of different lengths: 1, 2.'}
    ${'{ a: 1 } != { b: 1 }'}          | ${'`{ a: 1 } != { b: 1 }`: Cannot compare records of different keys: only one has `a`.'}
    ${'#quant[m: 1.] == #quant[s: 1.]'} | ${'`#quant[m: 1.] == #quant[s: 1.]`: Cannot compare quants of different units: `m`, `s`.'}
    ${'1 == iota().name'}              | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'iota().name != 1'}              | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'[1][5] == 1'}                   | ${'`[1][5]`: Index 5 out of range (length 1).'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FabrivalRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x == 7, x!=7, x == 8, x != 8]';
    const chunks = [...text][Symbol.iterator]();
    const env    = newVat().globalEnvironment.with('x', new FabricInt(7n));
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
    ${'nan < 1.'}                       | ${false}
    ${'nan >= 1.'}                      | ${false}
    ${'nan <= nan'}                     | ${false}
    ${'-0. < 0.'}                       | ${false}
    ${'-0. >= 0.'}                      | ${true}
    ${'"a" < "b"'}                      | ${true}
    ${'@b > @a'}                        | ${true}
    ${'[1, 2] < [1, 3]'}                | ${true}
    ${'[1, nan] < [2, nan]'}            | ${true}
    ${'[nan, 1] < [nan, 2]'}            | ${false}
    ${'{ a: 1 } <= { a: 1 }'}           | ${true}
    ${'#quant[m: 1.] < #quant[m: 2.]'}  | ${true}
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
    ${'-0. <=> 0.'}        | ${'=='}
    ${'[1, 2] <=> [1, 1]'} | ${'>'}
    ${'x<=>x'}             | ${'=='}
  `('evaluates $source to the symbol $expected', ({ source, expected }) => {
    const result = run(source);

    expect(result?.typeName).toBe('symbol');
    expect(result?.string).toBe(expected);
  });

  test('the quaternary compare of an unordered pair produces no value', () => {
    expect(run('nan <=> 1.')).toBeNull();
    expect(run('[nan, 1] <=> [nan, 2]')).toBeNull();
    expect(run('(nan <=> 1.) ?? @unordered')?.string).toBe('unordered');
    expect(run('(1. <=> 2.) ?? @unordered')?.string).toBe('<');
    expect(() => run('[nan <=> 1.]')).toThrow(
      'Cannot use an expression which produces no value as an array element.');
    expect(() => run('(nan <=> 1.) == @"<"')).toThrow(
      '`nan <=> 1.`: Cannot use an expression which produces no value '
      + 'as a call argument.');
  });

  test.each(['<', '<=', '>', '>=', '<=>'])(
    '`%s` is the call it is defined as', (operator) => {
      const name    = `op ${operator}`;
      const sugared = /** @type {Call} */ (
        FlanParser.parseExpression(`x.sequence ${operator} [7][0]`));
      const written = /** @type {Call} */ (
        FlanParser.parseExpression(`#ident("${name}")(x.sequence, [7][0])`));

      expect(sugared.target).toBeInstanceOf(VarRef);
      expect(/** @type {VarRef} */ (sugared.target).name).toBe(name);
      expect(FreeVariables.of(sugared))
        .toStrictEqual(FreeVariables.of(written));
      expect(FreeVariables.of(sugared)).toStrictEqual([name, 'x']);

      const env = newVat().globalEnvironment.with('x', newVat().makeIota());

      expect(FlanRuntime.prepareExpression(sugared).evaluate(env)
        .equals(FlanRuntime.prepareExpression(written).evaluate(env)))
        .toBe(true);
      expect(() => prepare(`1 ${operator} 2`)
        .evaluate(env.with(name, new FabricInt(5n))))
        .toThrow(`\`1 ${operator} 2\`: Cannot call a value of type `
          + '`int`.');
    });

  test('bind looser than what follows an expression', () => {
    expect(run('[1, 2].length < 3')?.value).toBe(true);
    expect(run('3 <= [1, 2].length')?.value).toBe(false);
    expect(run('(1 < 2).type == @boolean')?.value).toBe(true);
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
    ${'1 << 2'}            | ${'1:4: Unexpected token `<`; expected an expression.'}
    ${'1 >> 2'}            | ${'1:4: Unexpected token `>`; expected an expression.'}
    ${'1 < = 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 <== 2'}           | ${'1:5: Unexpected token `=`; expected an expression.'}
    ${'1 <=>: 2'}          | ${'1:6: Unexpected token `:`; expected an expression.'}
    ${'1 =< 2'}            | ${'1:3: Unexpected token `=` after the expression.'}
    ${'1 => 2'}            | ${'1:3: Unexpected token `=` after the expression.'}
    ${'{ a < 1 }'}         | ${'1:5: Unexpected token `<`; expected `:`.'}
    ${'{ a <=> 1 }'}       | ${'1:5: Unexpected token `<=>`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('refer to the variable in scope where they are written', () => {
    expect(runProgram(
      'const #ident("op <") = #ident("op >")\n1 < 2; 1 > 2'))
      .toStrictEqual([false, false]);
    expect(runProgram('1 < 2\nconst #ident("op <") = iota\n2'))
      .toStrictEqual([true, 2n]);
    expect(FreeVariables.of(FlanParser.parseProgram('1 < 2; it <=> 3; 4 >= 5; 6 <= 7; 8 > 9')))
      .toStrictEqual(['op <', 'op <=>', 'it', 'op >=', 'op <=', 'op >']);
    expect(() => prepare('1 <=> 1').evaluate(Environment.EMPTY))
      .toThrow('Unbound variable: `#ident("op <=>")`.');
  });

  test.each`
    source                             | message
    ${'1 < 1.'}                        | ${'`1 < 1.`: Cannot compare values of different types: `int`, `float`.'}
    ${'1. <=> 1'}                      | ${'`1. <=> 1`: Cannot compare values of different types: `float`, `int`.'}
    ${'[1] <= [1, 2]'}                 | ${'`[1] <= [1, 2]`: Cannot compare arrays of different lengths: 1, 2.'}
    ${'[1, "x"] > [2, 5]'}             | ${'`[1, "x"] > [2, 5]`: Cannot compare values of different types: `string`, `int`.'}
    ${'{ a: 1 } >= { b: 1 }'}          | ${'`{ a: 1 } >= { b: 1 }`: Cannot compare records of different keys: only one has `a`.'}
    ${'#quant[m: 1.] < #quant[s: 1.]'} | ${'`#quant[m: 1.] < #quant[s: 1.]`: Cannot compare quants of different units: `m`, `s`.'}
    ${'stdout < iota'}                 | ${'`stdout < iota`: Cannot compare objects of different classes: `stream`, `function`.'}
    ${'1 < iota().name'}               | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'iota().name <=> 1'}             | ${'`iota().name`: Cannot use an expression which produces no value as a call argument.'}
    ${'[1][5] > 1'}                    | ${'`[1][5]`: Index 5 out of range (length 1).'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(FabrivalRuntimeError);
    expect(() => run(source)).toThrow(message);
  });

  test('read the same from text delivered a character at a time', () => {
    const text   = '[x < 8, x<=7, x > 7, x>=8, x <=> 7, x<=>8]';
    const chunks = [...text][Symbol.iterator]();
    const env    = newVat().globalEnvironment.with('x', new FabricInt(7n));
    const result = prepare(chunks).evaluate(env);

    expect(result.equals(
      prepare('[true, true, false, false, @"==", @"<"]')
        .evaluate(env)))
      .toBe(true);
  });
});
