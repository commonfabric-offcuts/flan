import { FabricInt, FabricIota } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Arg, Call, FlanAst, FreeVariables, Function as FunctionNode, Program,
  VarDef, VarId
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { Environment } from '#p/Environment';
import { ExecFrame } from '#p/ExecFrame';
import { Translator } from '#p/Translator';
import { VarDefExec } from '#p/VarDefExec';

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

/** @type {Translator} A translator with the standard options. */
const TRANSLATOR =
  new Translator(ImportSources.CORE);

/**
 * Parses the text of a top-level program with no item, from a source named
 * `test`, and prepares it for running; a runtime error from it says, in its
 * message, what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareTopLevelProgram>} The
 *   prepared program, as `withSpanText()` wraps it.
 */
const prepareTopLevelProgram = (text) => withSpanText(text,
  coreVat.prepareTopLevelProgram(
    FlanParser.parseTopLevelProgram(text, 'test')));

/**
 * Runs a prepared program in an environment, and gives the results it
 * emits.
 *
 * @param {ReturnType<typeof coreVat.prepareTopLevelProgram>} prepared
 *   The program.
 * @param {Environment} environment The environment.
 * @param {*} [item] The item, if the program has one.
 * @returns {Array<*>} The results, in order.
 */
const resultsOf = (prepared, environment, item = null) => {
  /** @type {Array<*>} */
  const results = [];

  prepared.run(environment, (r) => { results.push(r); }, item);

  return results;
};

/**
 * Evaluates a declaration, as its program does, for the value its name is to
 * be bound to.
 *
 * @param {VarDef} declaration The declaration.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluateDeclaration = (declaration, env) => {
  const translated = TRANSLATOR.translateExpression(declaration.expr);
  const frame      = ExecFrame.fromEnvironment(env, translated.externalIds,
    translated.frameSize);

  return new VarDefExec(0, translated.exec, declaration.span).evaluate(frame);
};

/**
 * Makes an environment which binds `x` to `7`, over a vat's standard
 * global environment.
 *
 * @param {Vat} [vat] The vat; a new one by default.
 * @returns {Environment} The environment.
 */
const env = (vat = new Vat(ImportSources.CORE)) =>
  envOf(vat).with('x', new FabricInt(7n));

/**
 * Runs a top-level program with no item, in a new vat, and gives each result
 * it emits as its JS value.
 *
 * @param {string} text The program.
 * @returns {Array<*>} The results.
 */
const run = (text) => {
  const vat      = new Vat(ImportSources.CORE);
  const prepared = withSpanText(text, vat.prepareTopLevelProgram(
    FlanParser.parseTopLevelProgram(text, 'test')));

  return resultsOf(prepared, env(vat)).map(
    (result) => /** @type {*} */ (result).value);
};

describe('a top-level program', () => {
  test('is prepared and run with checked arguments', () => {
    const bad     = (/** @type {*} */ thing) => thing;
    const program = FlanParser.parseTopLevelProgram('1');

    expect(() => coreVat.prepareTopLevelProgram(
      bad(FlanParser.parseExpression('1')))).toThrow(FlanArgError);
    expect(() => coreVat.prepareTopLevelProgram(
      bad(FlanParser.parseExpression('fn (a) => a'))))
      .toThrow(FlanArgError);

    const prepared = coreVat.prepareTopLevelProgram(program);
    const withItem = coreVat.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram('it', null, 'it'));

    expect(prepared.item).toBeNull();
    expect(prepared.takesItem).toBe(false);
    expect(withItem.item).toBe('it');
    expect(withItem.takesItem).toBe(true);
    const ignore = () => null;

    expect(() => prepared.run(bad({}), ignore)).toThrow(FlanArgError);
    expect(() => prepared.run(env(), bad(1))).toThrow(FlanArgError);
    expect(() => prepared.run(env(), ignore, new FabricInt(1n)))
      .toThrow(FlanArgError);
    expect(() => withItem.run(env(), ignore)).toThrow(FlanArgError);
    expect(resultsOf(withItem, env(), new FabricInt(5n))
      .map((r) => r.value)).toStrictEqual([5n]);
    expect(Object.isFrozen(prepared)).toBe(true);
  });

  test('with a placeholder for its item takes one, binding no name', () => {
    const parsed   = FlanParser.parseTopLevelProgram('7', null, 'it');
    const func     = /** @type {FunctionNode} */ (parsed.body);
    const [emit]   = func.args;
    const placed   = Program.of([], FunctionNode.of(null,
      [emit, Arg.of(null, 'required')], func.expr));
    const prepared = coreVat.prepareTopLevelProgram(placed);
    const ignore   = () => null;

    expect(prepared.takesItem).toBe(true);
    expect(prepared.item).toBeNull();
    expect(() => prepared.run(env(), ignore)).toThrow(FlanArgError);
    expect(resultsOf(prepared, env(), new FabricInt(5n))
      .map((r) => r.value)).toStrictEqual([7n]);
  });

  test('is a `Program` of a function of the emit function and item', () => {
    const parsed   = FlanParser.parseTopLevelProgram('1', 'p', 'it');
    const program  = /** @type {FunctionNode} */ (parsed.body);
    const noItem   = /** @type {FunctionNode} */ (
      FlanParser.parseTopLevelProgram('1', 'p').body);
    const [emit]   = program.args;

    expect(parsed).toBeInstanceOf(Program);
    expect(parsed.imports).toStrictEqual([]);
    expect(program).toBeInstanceOf(FunctionNode);
    expect(program.name).toBeNull();
    expect(emit.id).toBe(VarId.EMIT);
    expect(emit.argKind).toBe('required');
    expect(program.args[1].id).toBe('it');
    expect(program.args[1].argKind).toBe('required');
    expect(noItem.args).toHaveLength(1);

    // An expression statement is a call of the emit function, with its
    // value as an optional argument.
    const body      = /** @type {*} */ (program.expr);
    const statement = body.statements[0];

    expect(statement).toBeInstanceOf(Call);
    expect(statement.staticMessage).toBeNull();
    expect(statement.target.id).toBe(VarId.EMIT);
    expect(statement.name).toBe('op ()');
  });

  test('runs many times through one runner, in any environments', () => {
    const prepared = coreVat.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram('[x, it]', null, 'it'));
    const results  = [];
    const runner   = prepared.runnerFor((r) => { results.push(r); });
    const env1     = env();
    const env2     =
      envOf(new Vat(ImportSources.CORE)).with('x', new FabricInt(8n));
    const values   = () => results.map((r) => r.getElseNull(0).value);

    runner(env1, new FabricInt(1n));
    runner(env1, new FabricInt(2n));
    runner(env2, new FabricInt(3n));
    runner(env1, new FabricInt(4n));
    expect(values()).toStrictEqual([7n, 7n, 8n, 7n]);
    expect(results.map((r) => r.getElseNull(1).value))
      .toStrictEqual([1n, 2n, 3n, 4n]);
  });

  test('can reach its emit function as `emit`', () => {
    expect(run('1; emit(2); 3')).toStrictEqual([1n, 2n, 3n]);
    expect(run('emit()')).toStrictEqual([]);
  });

  test('emits its results whatever names it has', () => {
    expect(run('const emit = 2; emit; fn #ident("emit result")() => 3\n'
      + '#ident("emit result")()')).toStrictEqual([2n, 3n]);
  });

  test('passes on what the result handler throws, as it was thrown', () => {
    const prepared = prepareTopLevelProgram('1; 2');
    const thrown   = new Error('no');

    expect(() => prepared.run(env(), () => { throw thrown; })).toThrow(thrown);
  });

  test('takes one `iota` sequence number of the vat\'s, for its emit function', () => {
    const vat    = new Vat(ImportSources.CORE);
    const before = vat.makeIota().sequence;

    resultsOf(prepareTopLevelProgram('1'), envOf(vat));
    expect(vat.makeIota().sequence - before).toBe(2n);
  });

  test('parses expressions and declarations, in order', () => {
    const parsed  = FlanParser.parseTopLevelProgram(
      'const a = x.class; a; const b = 2\nb', 'p');
    const program = /** @type {FunctionNode} */ (parsed.body);
    const body    = /** @type {*} */ (program.expr);

    // The second declaration begins a nested block, the last statement,
    // since the text states no result.
    expect(body.vars.map((v) => v.id)).toStrictEqual(['a']);
    expect(body.statements).toHaveLength(2);
    expect(body.result).toBeNull();
    expect(body.statements[1].vars.map((v) => v.id)).toStrictEqual(['b']);
    expect(body.statements[1].statements).toHaveLength(1);

    const first = /** @type {VarDef} */ (body.vars[0]);

    expect(first).toBeInstanceOf(VarDef);
    // The path is the program's alone, which its nodes inherit.
    expect(FlanParser.parseTopLevelProgram('a', 'p').span)
      .toStrictEqual({ path: 'p', start: 0, length: 1 });
    expect(first.expr.span).toStrictEqual({ start: 10, length: 7 });
    expect(first.expr.kind).toBe('call');
    expect(FlanAst.isExpression(program)).toBe(true);
    expect(FlanAst.isExpression(parsed)).toBe(false);
  });

  test('emits each expression\'s result, and nothing for a declaration', () => {
    expect(run('1; 2')).toStrictEqual([1n, 2n]);
    expect(run('const a = 1; a; const b = 2; b; a')).toStrictEqual([1n, 2n, 1n]);
    expect(run('unused const a = 1')).toStrictEqual([]);
    expect(run('let a = 1; a = 2; a')).toStrictEqual([2n]);
    expect(run('fn f() => 3; f()')).toStrictEqual([3n]);
  });

  test('emits nothing for an expression which produces `void`', () => {
    expect(run('intrinsics.iota().name; const a = 5; intrinsics.iota().name ?? a'))
      .toStrictEqual([5n]);
    expect(run('{}[@a]; { a: 1 }[@a]')).toStrictEqual([1n]);
    expect(run('{}[@a]; [][0]')).toStrictEqual([]);
  });

  test('binds a name for the statements after its declaration only', () => {
    expect(run('x; const x = 1; x')).toStrictEqual([7n, 1n]);
    expect(() => run('y; unused const y = 1'))
      .toThrow('Unbound variable: `y`.');
  });

  test('declares a name of any kind written `#ident("<name>")`', () => {
    expect(run('const #ident("op ==") = 5; #ident("op ==")'))
      .toStrictEqual([5n]);
    expect(run('const #ident("void") = 6; #ident("void")'))
      .toStrictEqual([6n]);
    expect(run('const #ident("") = 8; #ident("")')).toStrictEqual([8n]);
    expect(run('const #ident("n") = 7; n; const m = 9; #ident("m")'))
      .toStrictEqual([7n, 9n]);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('const #ident("a b") = 1; #ident("a b"); c'))).toStrictEqual(['c']);
    expect(() => run('const #ident("a b") = 1; const #ident("a b") = 2'))
      .toThrow('Cannot declare `"a b"` twice.');
    expect(() => run('const x = 1; const #ident("x") = 2'))
      .toThrow('Cannot declare `x` twice.');
    expect(() => run('const #ident(x) = 2'))
      .toThrow('Unexpected token `x`; expected a string.');
  });

  test('lets a declaration shadow a name the environment binds', () => {
    expect(run('const stderr = 3; stderr')).toStrictEqual([3n]);
    expect(run('const x = 1; const stdout = x; stdout')).toStrictEqual([1n]);
  });

  test('binds any value, an object included', () => {
    const vat     = new Vat(ImportSources.CORE);
    const results = resultsOf(vat.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram(
        'const make = fn () => intrinsics.iota(); const a = make(); '
        + 'const b = make(); a; b; a')), env(vat));

    expect(results).toHaveLength(3);
    expect(results[0]).toBeInstanceOf(FabricIota);
    expect(results[0]).toBe(results[2]);
    expect(results[1]).not.toBe(results[0]);
  });

  test('takes the whole expression as a declaration\'s value', () => {
    expect(run('const a = intrinsics.iota().name ?? intrinsics.iota().name ?? 3; a'))
      .toStrictEqual([3n]);
    expect(run('const a = (\n[1, 2]\n).length; a')).toStrictEqual([2n]);
  });

  test('evaluates a statement when its turn comes, and each once', () => {
    const vat      = new Vat(ImportSources.CORE);
    const program  = FlanParser.parseTopLevelProgram(
      'const a = intrinsics.iota(); a.sequence; intrinsics.iota().sequence');
    const prepared = vat.prepareTopLevelProgram(program);
    /** @type {Array<bigint>} */
    const seen     = [];
    const base     = vat.makeIota().sequence;

    // Each result is emitted before the statement after it is evaluated.
    prepared.run(envOf(vat), (r) => {
      seen.push(/** @type {*} */ (r).value - base,
        vat.makeIota().sequence - base);
    });

    // The run's emit function takes the next number (`base + 1`) first.
    expect(seen).toStrictEqual([2n, 3n, 4n, 5n]);

    // Each run of the program evaluates its declarations again, here after
    // making an emit function for the new environment (`base + 6`).
    expect(resultsOf(prepared, envOf(vat))
      .map((r) => /** @type {*} */ (r).value - base)).toStrictEqual([7n, 8n]);
  });

  test('requires a declaration\'s expression to produce a value', () => {
    expect(() => run('unused const a = intrinsics.iota().name')).toThrow(
      '`intrinsics.iota().name`: Cannot use an expression which '
        + 'produces `void` as the value of a `const`.');
    expect(() => run('unused const a = intrinsics.iota().name'))
      .toThrow(FlanRuntimeError);
    expect(() => run('1; unused const a = [1][@x]; 2')).toThrow(
      '`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.');
  });

  test('stops at the statement which fails', () => {
    const prepared = prepareTopLevelProgram('1; x[0]; 3');
    /** @type {Array<*>} */
    const results  = [];

    expect(() => prepared.run(env(),
      (r) => { results.push(/** @type {*} */ (r).value); }))
      .toThrow(FlanRuntimeError);
    expect(results).toStrictEqual([1n]);
  });

  test('gives the names the environment must bind, by scope', () => {
    const free = (/** @type {string} */ text) =>
      FreeVariables.of(FlanParser.parseTopLevelProgram(text));

    expect(free('1')).toStrictEqual([]);
    expect(free('b; a; b')).toStrictEqual(['b', 'a']);
    expect(free('const a = 1; a; b')).toStrictEqual(['b']);
    expect(free('a; const a = 1; a')).toStrictEqual(['a']);
    expect(free('const a = b; const b = a; [a, b, c]'))
      .toStrictEqual(['b', 'c']);
    expect(free('const a = 1; #ident("a"); #ident("b c"); #ident("b c")'))
      .toStrictEqual(['b c']);
    expect(free('#ident("a"); const a = 1; a')).toStrictEqual(['a']);
    expect(free('it; x')).toStrictEqual(['it', 'x']);
    expect(FreeVariables.of(FlanParser.parseTopLevelProgram('it; x', null, 'it')))
      .toStrictEqual(['x']);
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
    ${'const x = [x, x].length; x'}   | ${'1:12: Cannot use `x` in its own declaration.'}
    ${'unused const a = a'}           | ${'1:18: Cannot use `a` in its own declaration.'}
    ${'(const a = 1)'}                | ${'1:2: Cannot use `const` except to begin a statement.'}
    ${'[const a = 1]'}                | ${'1:2: Cannot use `const` except to begin a statement.'}
    ${'x.f(const a = 1)'}             | ${'1:5: Cannot use `const` except to begin a statement.'}
    ${'1 ?? const a = 1'}             | ${'1:6: Cannot use `const` except to begin a statement.'}
    ${'const'}                        | ${'1:6: Expected an identifier.'}
    ${'x; const'}                     | ${'1:9: Expected an identifier.'}
    ${'const a = 1 const b = 2'}      | ${'1:13: Unexpected token `const`; expected an expression operator or end of statement.'}
    ${'1 = 2'}                        | ${'1:3: Cannot assign to an expression; only to a variable.'}
    ${'1 =< 2'}                       | ${'1:3: Cannot assign to an expression; only to a variable.'}
    ${';'}                            | ${'1:1: Unexpected token `;`; expected an expression.'}
  `('throws for $text', ({ text, message }) => {
    expect(() => FlanParser.parseTopLevelProgram(text)).toThrow(message);
    expect(() => FlanParser.parseTopLevelProgram(text))
      .toThrow(FlanSyntaxError);
  });

  test.each`
    text
    ${''}
    ${'\n\n'}
    ${'// c\n'}
  `('runs `$text`, with no statements, emitting nothing', ({ text }) => {
    expect(run(text)).toStrictEqual([]);
  });

  test('throws for a name which is a word but not an identifier', () => {
    const long = 'a'.repeat(101);

    expect(() => FlanParser.parseTopLevelProgram(`const ${long} = 1`))
      .toThrow(`1:7: Not an identifier: \`${long}\`.`);
  });

  test('notes a declared name only once its declaration is complete', () => {
    // The first declaration fails, so nothing is declared twice.
    expect(() => FlanParser.parseTopLevelProgram('const a = ; const a = 1'))
      .toThrow('Unexpected token `;`; expected an expression.');
  });

  test('takes `const` as a name after a `.`, as a key, and in a symbol', () => {
    expect(run('{ const: 1 }["const"]')).toStrictEqual([1n]);
    expect(/** @type {*} */ (resultsOf(prepareTopLevelProgram('@const'),
      env())[0]).string).toBe('const');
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

    expect(new VarDef('1a', one).id).toBe('1a');
    expect(new VarDef('', one).id).toBe('');
    expect(() => new VarDef(bad(1), one))
      .toThrow(FlanArgError);
    expect(() => new VarDef('a', one, bad('p:0')))
      .toThrow(FlanArgError);
    expect(() => new VarDef('a', bad(new FabricInt(1n))))
      .toThrow(FlanArgError);

    const declaration = new VarDef('a_1', one);

    expect(declaration.id).toBe('a_1');
    expect(declaration.span).toBe(null);
    expect(declaration.expr).toBe(one);
    expect(Object.isFrozen(declaration)).toBe(true);
    expect(VarDef.KEYWORD).toBe('const');
    expect(new VarDef('a', one, { path: 'p', start: 0, length: 9 }).span)
      .toStrictEqual({ path: 'p', start: 0, length: 9 });
  });

  test('evaluates its expression, and binds nothing itself', () => {
    const declaration =
      new VarDef('a', FlanParser.parseExpression('x.class.name', 'p'));
    const environment = env();

    expect(/** @type {*} */ (evaluateDeclaration(declaration, environment))
      .string).toBe('Int');
    expect(environment.has('a')).toBe(false);
    expect(FreeVariables.of(declaration)).toStrictEqual(['x']);
    expect(() => evaluateDeclaration(declaration, coreVat.globalEnvironment))
      .toThrow('p@0+1: Unbound variable: `x`.');
  });
});
