import { FabricBoolean, FabricInt } from '@this/data-model';
import { Expression, Program, Vat } from '@this/expression';

/**
 * Evaluates an expression in a new vat's standard global environment, with
 * `t` bound to `true` and `n` to `5`. There, `iota().name` produces no value.
 *
 * @param {string} text The expression.
 * @returns {*} The result, or `null` for no value.
 */
const run = (text) => Expression.parse(text).evaluateElseNull(
  new Vat().globalEnvironment
    .with('t', FabricBoolean.TRUE)
    .with('n', new FabricInt(5n)));

/**
 * Evaluates a program in a new vat's standard global environment.
 *
 * @param {string} text The program.
 * @returns {Array<*>} The results' JS values.
 */
const runProgram = (text) =>
  [...Program.parse(text).results(new Vat().globalEnvironment)]
    .map((v) => /** @type {*} */ (v).value);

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
    ${'!(~1 == -2)'}       | ${false}
  `('evaluates $source to $expected', ({ source, expected }) => {
    expect(run(source)?.value).toBe(expected);
  });

  test('are the method calls they are defined as', () => {
    expect(run('!t')).toBe(run('t."op !"()'));
    expect(run('~n')?.value).toBe(run('n."op ~"()')?.value);
    expect(run('~(5)')?.value).toBe(run('(5)."op ~"()')?.value);
  });

  test('refer to no variable of their own', () => {
    expect(Expression.parse('!t').freeVariables).toStrictEqual(['t']);
    expect(Expression.parse('~n == ~m').freeVariables)
      .toStrictEqual(['op ==', 'n', 'm']);
    expect(Expression.parse('!true').freeVariables).toStrictEqual([]);
  });

  test('apply to the operand after them, with all that follows it', () => {
    expect(run('~[1, 2].length')?.value).toBe(-3n);
    expect(run('!{ a: true }["a"]')?.value).toBe(false);
    expect(run('~"abc".length')?.value).toBe(-4n);
    expect(run('!(t)')?.value).toBe(false);
    expect(run('~(n).type.string.length')?.value).toBe(-4n);
  });

  test('bind tighter than every binary operator', () => {
    expect(run('~1 == -2')?.value).toBe(true);
    expect(run('-2 == ~1')?.value).toBe(true);
    expect(run('~1 :<: ~2')?.value).toBe(false);
    expect(run('(!t) ?? 1')?.value).toBe(false);
    expect(run('iota().name ?? ~n')?.value).toBe(-6n);
    expect(run('!(iota().name ?? t)')?.value).toBe(false);
  });

  test('are allowed wherever an expression is', () => {
    const value = (source) => run(source)?.value;

    expect(value('[!t, ~n][1]')).toBe(-6n);
    expect(value('{ a: !t }["a"]')).toBe(false);
    expect(value('[void * ~-3].length')).toBe(2n);
    expect(value('#T@1(!t).payload')).toBe(false);
    expect(value('#T@1 [~n].payload[0]')).toBe(-6n);
    expect(value('[...[!t]][0]')).toBe(false);
    expect(value('[10, 20][~-2]')).toBe(20n);
    expect(value('{ ((!t).type.string): 8 }["boolean"]')).toBe(8n);
    expect(value('#ident("op ==")(~n, -6)')).toBe(true);
  });

  test('are expressions of a statement list, on one line or in delimiters', () => {
    expect(runProgram('const x = !true; x; ~x.type.string.length'))
      .toStrictEqual([false, -8n]);
    expect(runProgram('true\n!false\n~1')).toStrictEqual([true, true, -2n]);
    expect(runProgram('!(\ntrue)\n[~\n1][0]')).toStrictEqual([false, -2n]);
    expect(runProgram('! /* a\n */ true')).toStrictEqual([false]);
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
    ${'!void'}      | ${'1:2: Unexpected word: `void`.'}
    ${'t!'}         | ${'1:2: Unexpected token `!` after the expression.'}
    ${'1 ~ 2'}      | ${'1:3: Unexpected token `~` after the expression.'}
    ${'1 !~ 2'}     | ${'1:3: Unexpected token `!` after the expression.'}
    ${'! = 1'}      | ${'1:3: Unexpected token `=`; expected an expression.'}
    ${'~= 1'}       | ${'1:2: Unexpected token `=`; expected an expression.'}
    ${'[1 !]'}      | ${'1:4: Unexpected token `!`; expected `,` or `]`.'}
    ${'{ !t: 1 }'}  | ${'1:3: Unexpected token `!`; expected a record key.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => Expression.parse(source)).toThrow(message);
  });

  test.each`
    source          | message
    ${'!\ntrue'}    | ${'1:2: Expected an expression.'}
    ${'~ // c\n1'}  | ${'1:7: Expected an expression.'}
    ${'const x = !\ntrue'} | ${'1:12: Expected an expression.'}
  `('end at a line break in a list, like any expression: $source', ({ source, message }) => {
    expect(() => Program.parse(source)).toThrow(message);
  });

  test.each`
    source                     | message
    ${'!1'}                    | ${'In method call `!1`: Cannot call `."op !"()` on a value of type `int`.'}
    ${'~t'}                    | ${'In method call `~t`: Cannot call `."op ~"()` on a value of type `boolean`.'}
    ${'!~n'}                   | ${'In method call `!~n`: Cannot call `."op !"()` on a value of type `int`.'}
    ${'! [1]'}                 | ${'In method call `! [1]`: Cannot call `."op !"()` on a value of type `array`.'}
    ${'!stdout'}               | ${'In method call `!stdout`: Cannot call `."op !"()` on `stdout`: it has no such method.'}
    ${'!n == t'}               | ${'In call `== t`: In method call `!n`: Cannot call `."op !"()` on a value of type `int`.'}
    ${'(~iota().name) ?? 1'}   | ${'In method call `~iota().name`: Cannot use an expression which produces no value as the receiver of a method call.'}
    ${'![1][5]'}               | ${'In bracket form `[5]`: Index 5 out of range (length 1).'}
    ${'t."op !"(1)'}           | ${'In method call `."op !"(1)`: Method `."op !"()` takes 0 arguments; got 1.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => run(source)).toThrow(message);
  });
});
