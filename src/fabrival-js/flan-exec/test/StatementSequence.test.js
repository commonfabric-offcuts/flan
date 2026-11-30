import { FabricInt, FabricIota } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import {
  FlanAst, FreeVariables, StatementSequence, VarDef
} from '@this/flan-ast';
import { Environment, FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'fabrival-tester/unit/spanText.js';

import { Translator } from '#p/Translator';
import { VarDefExec } from '#p/VarDefExec';

/**
 * Parses the text of a statement list, from a source named `test`, and
 * prepares it for evaluation; a runtime error from it says, in its message,
 * what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareStatementSequence>} The
 *   prepared program, as `withSpanText()` wraps it.
 */
const prepareStatementSequence = (text) => withSpanText(text,
  FlanRuntime.prepareStatementSequence(FlanParser.parseStatementSequence(text, 'test')));

/**
 * Evaluates a declaration, as its program does, for the value its name is to
 * be bound to.
 *
 * @param {VarDef} declaration The declaration.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluateDeclaration = (declaration, env) =>
  new VarDefExec(declaration.name,
    Translator.translateExpression(declaration.expression),
    declaration.span).evaluate(env);

/**
 * Makes an environment which binds `x` to `7`, over a new vat's standard
 * global environment.
 *
 * @returns {Environment} The environment.
 */
const env = () => new Vat().globalEnvironment.with('x', new FabricInt(7n));

/**
 * Evaluates a statement list, and gives each result as its JS value, or
 * `null` for no value.
 *
 * @param {string} text The statement list.
 * @returns {Array<*>} The results.
 */
const run = (text) => [...prepareStatementSequence(text).results(env())].map(
  (result) => ((result === null) ? null : /** @type {*} */ (result).value));

describe('StatementSequence', () => {
  test('checks its arguments', () => {
    const one  = FlanParser.parseExpression('1');
    const decl = new VarDef('a', one);
    const bad  = (/** @type {*} */ thing) => thing;

    expect(() => new StatementSequence([])).toThrow(FabrivalArgumentError);
    expect(() => new StatementSequence(bad('1'))).toThrow(FabrivalArgumentError);
    expect(() => new StatementSequence([bad(new FabricInt(1n))]))
      .toThrow(FabrivalArgumentError);
    expect(() => new StatementSequence([decl, new VarDef('a', one)]))
      .toThrow(FabrivalArgumentError);

    const program = new StatementSequence([decl, one]);

    expect(program.statements).toStrictEqual([decl, one]);
    expect(Object.isFrozen(program)).toBe(true);
    expect(Object.isFrozen(program.statements)).toBe(true);
    const prepared = FlanRuntime.prepareStatementSequence(program);

    expect(() => [...prepared.results(bad({}))])
      .toThrow(FabrivalArgumentError);
  });

  test('parses expressions and declarations, in order', () => {
    const { statements } =
      FlanParser.parseStatementSequence('const a = x.type; a; const b = 2\nb', 'p');

    expect(statements).toHaveLength(4);
    expect(statements[0]).toBeInstanceOf(VarDef);
    expect(FlanAst.isExpression(statements[1])).toBe(true);
    expect(statements[2]).toBeInstanceOf(VarDef);
    expect(FlanAst.isExpression(statements[3])).toBe(true);

    const first = /** @type {VarDef} */ (statements[0]);

    expect(first.name).toBe('a');
    // The path is the program's alone, which its nodes inherit.
    expect(FlanParser.parseStatementSequence('a', 'p').span)
      .toStrictEqual({ path: 'p', start: 0, length: 1 });
    expect(first.expression.span).toStrictEqual({ start: 10, length: 6 });
    expect(first.expression.kind).toBe('call');
  });

  test('yields each expression\'s result, and nothing for a declaration', () => {
    expect(run('1; 2')).toStrictEqual([1n, 2n]);
    expect(run('const a = 1; a; const b = 2; b; a')).toStrictEqual([1n, 2n, 1n]);
    expect(run('const a = 1')).toStrictEqual([]);
    expect(run('iota().name; const a = 5; iota().name ?? a'))
      .toStrictEqual([null, 5n]);
  });

  test('binds a name for the statements after its declaration only', () => {
    expect(run('x; const x = 1; x')).toStrictEqual([7n, 1n]);
    expect(run('const x = [x, x].length; x')).toStrictEqual([2n]);
    expect(() => run('y; const y = 1')).toThrow('Unbound variable: `y`.');
    expect(() => run('const y = y')).toThrow(
      '`y`: Unbound variable: `y`.');
  });

  test('declares a name of any kind written `#ident("<name>")`', () => {
    expect(run('const #ident("op ==") = 5; #ident("op ==")'))
      .toStrictEqual([5n]);
    expect(run('const #ident("void") = 6; #ident("void")'))
      .toStrictEqual([6n]);
    expect(run('const #ident("") = 8; #ident("")')).toStrictEqual([8n]);
    expect(run('const #ident("n") = 7; n; const m = 9; #ident("m")'))
      .toStrictEqual([7n, 9n]);
    expect(FreeVariables.of(FlanParser.parseStatementSequence('const #ident("a b") = 1; #ident("a b"); c'))).toStrictEqual(['c']);
    expect(() => run('const #ident("a b") = 1; const #ident("a b") = 2'))
      .toThrow('Cannot declare `#ident("a b")` twice.');
    expect(() => run('const x = 1; const #ident("x") = 2'))
      .toThrow('Cannot declare `x` twice.');
    expect(() => run('const #ident(x) = 2'))
      .toThrow('Unexpected token `x`; expected a string.');
  });

  test('lets a declaration shadow a name the environment binds', () => {
    expect(run('const iota = 3; iota')).toStrictEqual([3n]);
    expect(run('const x = 1; const stdout = x; stdout')).toStrictEqual([1n]);
  });

  test('binds a value of any type, an object included', () => {
    const results = [...prepareStatementSequence(
      'const make = iota; const a = make(); const b = make(); a; b; a'
    ).results(env())];

    expect(results).toHaveLength(3);
    expect(results[0]).toBeInstanceOf(FabricIota);
    expect(results[0]).toBe(results[2]);
    expect(results[1]).not.toBe(results[0]);
  });

  test('takes the whole expression as a declaration\'s value', () => {
    expect(run('const a = iota().name ?? iota().name ?? 3; a'))
      .toStrictEqual([3n]);
    expect(run('const a = (\n[1, 2]\n).length; a')).toStrictEqual([2n]);
  });

  test('evaluates a statement when its turn comes, and each once', () => {
    const vat     = new Vat();
    const program = FlanParser.parseStatementSequence('const a = iota(); a.sequence; iota().sequence');
    const prepared = FlanRuntime.prepareStatementSequence(program);
    const results  = prepared.results(vat.globalEnvironment);

    expect(vat.makeIota().sequence).toBe(0n);
    expect(/** @type {*} */ (results.next().value).value).toBe(1n);
    expect(vat.makeIota().sequence).toBe(2n);
    expect(/** @type {*} */ (results.next().value).value).toBe(3n);
    expect(results.next().done).toBe(true);

    // Each evaluation of the program evaluates its declarations again.
    expect([...prepared.results(vat.globalEnvironment)]
      .map((r) => /** @type {*} */ (r).value)).toStrictEqual([4n, 5n]);
  });

  test('requires a declaration\'s expression to produce a value', () => {
    expect(() => run('const a = iota().name')).toThrow(
      '`iota().name`: Cannot use an expression which '
        + 'produces no value as the value of a `const`.');
    expect(() => run('const a = iota().name')).toThrow(FabrivalRuntimeError);
    expect(() => run('1; const a = [1][5]; 2')).toThrow(
      '`[1][5]`: Index 5 out of range (length 1).');
  });

  test('stops at the statement which fails', () => {
    const results = prepareStatementSequence('1; x[0]; 3').results(env());

    expect(/** @type {*} */ (results.next().value).value).toBe(1n);
    expect(() => results.next()).toThrow(FabrivalRuntimeError);
  });

  test('gives the names the environment must bind, by scope', () => {
    const free = (/** @type {string} */ text) =>
      FreeVariables.of(FlanParser.parseStatementSequence(text));

    expect(free('1')).toStrictEqual([]);
    expect(free('b; a; b')).toStrictEqual(['b', 'a']);
    expect(free('const a = 1; a; b')).toStrictEqual(['b']);
    expect(free('a; const a = 1; a')).toStrictEqual(['a']);
    expect(free('const a = a')).toStrictEqual(['a']);
    expect(free('const a = b; const b = a; [a, b, c]'))
      .toStrictEqual(['b', 'c']);
    expect(free('const a = 1; #ident("a"); #ident("b c"); #ident("b c")'))
      .toStrictEqual(['b c']);
    expect(free('#ident("a"); const a = 1; a')).toStrictEqual(['a']);
    expect(Object.isFrozen(free('a'))).toBe(true);
  });

  test.each`
    text                              | message
    ${'const a = 1; const a = 2'}     | ${'1:20: Cannot declare `a` twice.'}
    ${'const a = 1\nconst a = 2'}     | ${'2:7: Cannot declare `a` twice.'}
    ${'const'}                        | ${'1:6: Expected an identifier.'}
    ${'const\na = 1'}                 | ${'1:6: Expected an identifier.'}
    ${'const = 1'}                    | ${'1:7: Unexpected token `=`; expected an identifier.'}
    ${'const "a" = 1'}                | ${'1:7: Unexpected token `"a"`; expected an identifier.'}
    ${'const 1 = 1'}                  | ${'1:7: Unexpected token `1`; expected an identifier.'}
    ${'const a'}                      | ${'1:8: Expected `=`.'}
    ${'const a\n= 1'}                 | ${'1:8: Expected `=`.'}
    ${'const a 1'}                    | ${'1:9: Unexpected token `1`; expected `=`.'}
    ${'const a ='}                    | ${'1:10: Expected an expression.'}
    ${'const a =\n1'}                 | ${'1:10: Expected an expression.'}
    ${'const a == 1'}                 | ${'1:9: Unexpected token `==`; expected `=`.'}
    ${'const a = = 1'}                | ${'1:11: Unexpected token `=`; expected an expression.'}
    ${'const true = 1'}               | ${'1:7: Cannot declare `true`: it is a reserved word.'}
    ${'const void = 1'}               | ${'1:7: Cannot declare `void`: it is a reserved word.'}
    ${'const const = 1'}              | ${'1:7: Cannot declare `const`: it is a reserved word.'}
    ${'const a = const'}              | ${'1:11: Cannot use `const` except to begin a statement.'}
    ${'(const a = 1)'}                | ${'1:2: Cannot use `const` except to begin a statement.'}
    ${'[const a = 1]'}                | ${'1:2: Cannot use `const` except to begin a statement.'}
    ${'x.f(const a = 1)'}             | ${'1:5: Cannot use `const` except to begin a statement.'}
    ${'1 ?? const a = 1'}             | ${'1:6: Cannot use `const` except to begin a statement.'}
    ${'const'}                        | ${'1:6: Expected an identifier.'}
    ${'x; const'}                     | ${'1:9: Expected an identifier.'}
    ${'const a = 1 const b = 2'}      | ${'1:13: Unexpected token `const`; expected an expression operator or end of statement.'}
    ${'1 = 2'}                        | ${'1:3: Unexpected token `=`; expected an expression operator or end of statement.'}
    ${'1 =< 2'}                       | ${'1:3: Unexpected token `=`; expected an expression operator or end of statement.'}
    ${''}                             | ${'1:1: Expected an expression.'}
  `('rejects $text', ({ text, message }) => {
    expect(() => FlanParser.parseStatementSequence(text)).toThrow(message);
    expect(() => FlanParser.parseStatementSequence(text))
      .toThrow(FabrivalSyntaxError);
  });

  test('rejects a name which is a word but not an identifier', () => {
    const long = 'a'.repeat(101);

    expect(() => FlanParser.parseStatementSequence(`const ${long} = 1`))
      .toThrow(`1:7: Not an identifier: \`${long}\`.`);
  });

  test('notes a declared name only once its declaration is complete', () => {
    // The first declaration fails, so nothing is declared twice.
    expect(() => FlanParser.parseStatementSequence('const a = ; const a = 1'))
      .toThrow('Unexpected token `;`; expected an expression.');
  });

  test('takes `const` as a name after a `.`, as a key, and in a symbol', () => {
    expect(run('{ const: 1 }["const"]')).toStrictEqual([1n]);
    expect(/** @type {*} */ ([...prepareStatementSequence('@const')
      .results(env())][0]).string).toBe('const');
    expect(() => run('x.const')).toThrow('Cannot get `.const`');
  });
});

describe('FlanParser.parseExpression() and a declaration', () => {
  test('is a syntax error, a declaration being a statement', () => {
    expect(() => FlanParser.parseExpression('const a = 1'))
      .toThrow('1:1: Cannot use `const` except to begin a statement.');
    expect(() => FlanParser.parseExpression('const'))
      .toThrow('1:1: Cannot use `const` except to begin a statement.');
  });
});

describe('VarDef', () => {
  test('checks its arguments', () => {
    const one = FlanParser.parseExpression('1');
    const bad = (/** @type {*} */ thing) => thing;

    expect(new VarDef('1a', one).name).toBe('1a');
    expect(new VarDef('', one).name).toBe('');
    expect(() => new VarDef(bad(1), one))
      .toThrow(FabrivalArgumentError);
    expect(() => new VarDef('a', one, bad('p:0')))
      .toThrow(FabrivalArgumentError);
    expect(() => new VarDef('a', bad(new FabricInt(1n))))
      .toThrow(FabrivalArgumentError);

    const declaration = new VarDef('a_1', one);

    expect(declaration.name).toBe('a_1');
    expect(declaration.span).toBe(null);
    expect(declaration.expression).toBe(one);
    expect(Object.isFrozen(declaration)).toBe(true);
    expect(VarDef.KEYWORD).toBe('const');
    expect(new VarDef('a', one, { path: 'p', start: 0, length: 9 }).span)
      .toStrictEqual({ path: 'p', start: 0, length: 9 });
  });

  test('evaluates its expression, and binds nothing itself', () => {
    const declaration =
      new VarDef('a', FlanParser.parseExpression('x.type', 'p'));
    const environment = env();

    expect(/** @type {*} */ (evaluateDeclaration(declaration, environment))
      .string).toBe('int');
    expect(environment.has('a')).toBe(false);
    expect(FreeVariables.of(declaration)).toStrictEqual(['x']);
    expect(() => evaluateDeclaration(declaration, Environment.EMPTY))
      .toThrow('p@0+1: Unbound variable: `x`.');
  });
});
