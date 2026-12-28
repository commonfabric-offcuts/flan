import { FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef,
  VarSet
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Cell } from '#p/Cell';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the JS value of a value with one (such as an `int`), as text.
 *
 * @param {*} value The value.
 * @returns {string} Its JS value, as text.
 */
const textOf = (value) => String(value.value);

/**
 * Evaluates a block's text, without its braces, in a new vat's standard
 * global environment, giving the result's JS value as text, or `null` for
 * `void`.
 *
 * @param {string} text The block's statements.
 * @returns {?string} The result's value, as text.
 */
const run = (text) => {
  const vat    = new Vat(ImportSources.CORE);
  const result = coreVat.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(vat.globalEnvironment);

  return (result === null) ? null : textOf(result);
};

/**
 * Runs a top-level program in a new vat's standard global environment,
 * giving each result it emits as text.
 *
 * @param {string} text The statements.
 * @returns {Array<string>} The results.
 */
const runList = (text) => {
  const vat = new Vat(ImportSources.CORE);
  /** @type {Array<string>} */
  const results = [];

  coreVat.prepareTopLevelProgram(FlanParser.parseTopLevelProgram(text))
    .run(vat.globalEnvironment, (r) => { results.push(textOf(r)); });

  return results;
};

/**
 * Gets the error thrown by a function, and checks its class.
 *
 * @param {function(): *} fn The function.
 * @param {*} errorClass The class the error must be.
 * @returns {*} The error.
 */
const errorOf = (fn, errorClass) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return e;
  }

  throw new Error('Did not throw.');
};

describe('Cell', () => {
  test('holds a value, which may change', () => {
    const one  = new FabricInt(1n);
    const two  = new FabricInt(2n);
    const cell = new Cell(one);

    expect(cell.value).toBe(one);
    expect(cell.opt).toBe(false);
    cell.value = two;
    expect(cell.value).toBe(two);
  });

  test('holds `void` only if it is optional', () => {
    expect(() => new Cell(null)).toThrow(FlanArgError);
    expect(() => {
      new Cell(new FabricInt(1n)).value = null;
    }).toThrow(FlanArgError);

    const cell = new Cell(null, true);

    expect(cell.value).toBeNull();
    expect(cell.opt).toBe(true);
    cell.value = new FabricInt(3n);
    expect(textOf(cell.value)).toBe('3');
  });

  test('throws for what is not a value', () => {
    // @ts-expect-error: a number for a value, on purpose
    expect(() => new Cell(1)).toThrow(FlanArgError);
  });
});

describe('Environment and cells', () => {
  test('`withCell()` binds a name to a cell, seen by lookup', () => {
    const cell = new Cell(new FabricInt(1n), true);
    const env  = coreVat.globalEnvironment.withCell('x', cell);
    const env2 = env.with('y', new FabricInt(9n));

    expect(env.has('x')).toBe(true);
    expect(env.cellElseNull('x')).toBe(cell);
    expect(env2.cellElseNull('x')).toBe(cell);
    expect(textOf(env.lookup('x'))).toBe('1');

    cell.value = new FabricInt(2n);
    expect(textOf(env2.lookup('x'))).toBe('2');

    cell.value = null;
    expect(env.lookupElseNull('x')).toBeNull();
    expect(env.has('x')).toBe(true);
  });

  test('`cellElseNull()` is `null` for a name bound otherwise', () => {
    const env = coreVat.globalEnvironment.with('a', new FabricInt(1n)).withVoid('b');

    expect(env.cellElseNull('a')).toBeNull();
    expect(env.cellElseNull('b')).toBeNull();
    expect(env.cellElseNull('c')).toBeNull();
  });

  test('`withCell()` throws for what is not a cell', () => {
    // @ts-expect-error: a value for a cell, on purpose
    expect(() => coreVat.globalEnvironment.withCell('x', new FabricInt(1n)))
      .toThrow(FlanArgError);
  });
});

describe('the AST', () => {
  test('`let` parses to a mutable `VarDef`, and an assignment to a `VarSet`', () => {
    // `let ?y` after the statement `x = 2` begins a nested block, the
    // outer block's last statement, since the text states no result.
    const block = /** @type {*} */ (
      FlanParser.parseBlock('unused let x = 1; x = 2; unused let ?y; y = ?3'));
    const [letX]       = block.vars;
    const [setX, nest] = block.statements;
    const [letY]       = nest.vars;
    const [setY]       = nest.statements;

    expect(letX).toBeInstanceOf(VarDef);
    expect(letX.mutable).toBe(true);
    expect(letX.opt).toBe(false);
    expect(setX).toBeInstanceOf(VarSet);
    expect(setX.name).toBe('x');
    expect(setX.opt).toBe(false);
    expect(letY.mutable).toBe(true);
    expect(letY.opt).toBe(true);
    expect(letY.expr).toBeInstanceOf(Block);
    expect(setY.opt).toBe(true);
  });

  test('a compound assignment parses to a `VarSet` of the operator\'s call', () => {
    const block = /** @type {*} */ (
      FlanAst.withoutSpans(FlanParser.parseBlock('let x = 1; x <<= 2 + 1')));
    const [setX] = block.statements;

    expect(setX).toBeInstanceOf(VarSet);
    expect(setX.name).toBe('x');
    expect(setX.opt).toBe(false);
    expect(setX.expr.name).toBe('infix <<');
    expect(setX.expr.args[0]).toStrictEqual(VarRef.of('x'));
    expect(setX.expr.args[1].name).toBe('infix +');
  });

  test('`const` is not mutable', () => {
    const block = FlanParser.parseBlock('const x = 1; x');

    expect(/** @type {*} */ (block).vars[0].mutable).toBe(false);
  });

  test('`VarDef` and `VarSet` carry `mutable` and `opt` as values', () => {
    const def = VarDef.of('x', Literal.of(new FabricInt(1n)), null, true, true);
    const set = VarSet.of('x', Literal.of(new FabricInt(2n)), null, true);
    const fields = (node) => [...node.payload.keys()].sort();

    expect(fields(def)).toStrictEqual(['expr', 'mutable', 'name', 'opt']);
    expect(fields(set)).toStrictEqual(['expr', 'name', 'opt']);
    expect(fields(VarSet.of('x', Literal.of(new FabricInt(2n)))))
      .toStrictEqual(['expr', 'name']);
    expect(set.kind).toBe('varSet');
  });

  test('`VarSet` checks its arguments', () => {
    const lit = Literal.of(new FabricInt(1n));

    // @ts-expect-error: a number for a name, on purpose
    expect(() => VarSet.of(1, lit)).toThrow(FlanArgError);
    // @ts-expect-error: a string for an expression, on purpose
    expect(() => VarSet.of('x', 'e')).toThrow(FlanArgError);
    // @ts-expect-error: a string for a flag, on purpose
    expect(() => VarSet.of('x', lit, null, 'yes'))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a flag, on purpose
    expect(() => VarDef.of('x', lit, null, false, 'yes'))
      .toThrow(FlanArgError);
  });

  test('a `VarSet` is a statement of a block', () => {
    const set = VarSet.of('x', Literal.of(new FabricInt(1n)));

    expect(Block.of([set]).statements).toStrictEqual([set]);
    expect(() => Block.of([], /** @type {*} */ (set)))
      .toThrow(FlanArgError);
  });

  test('`FlanAst.withoutSpans()` keeps `mutable` and `VarSet`', () => {
    const block = FlanParser.parseBlock('unused let ?x = 1; x = ?2');
    const bare  = /** @type {*} */ (FlanAst.withoutSpans(block));

    expect(bare.vars[0].mutable).toBe(true);
    expect(bare.statements[0]).toBeInstanceOf(VarSet);
    expect(bare.statements[0].opt).toBe(true);
  });

  test('an assignment refers to its variable, for `FreeVariables`', () => {
    const set = VarSet.of('x', VarRef.of('y'));

    expect(FreeVariables.of(set)).toStrictEqual(['y', 'x']);
    expect(FreeVariables.of(FlanParser.parseBlock('unused let x = 1; x = 2')))
      .toStrictEqual([]);
  });
});

describe('evaluation', () => {
  test.each`
    text                                                                                      | expected
    ${'let x = 1; x = x + 1; => x'}                                                           | ${'2'}
    ${'let x = 1; { x = 10 }; => x'}                                                          | ${'10'}
    ${'let x = 1; { unused let x = 2; x = 3 }; => x'}                                         | ${'1'}
    ${'let s = 0; let i = 0; while (i < 10000) { s = s + i; i = i + 1 }; => s'}               | ${'49995000'}
    ${'let x = 0; const get = fn () => x; x = 5; => get()'}                                   | ${'5'}
    ${'let n = 0; const inc = fn () { n = n + 1 }; inc(); inc(); => n'}                       | ${'2'}
    ${'fn mk() { let n = 0; return fn () { n = n + 1; return n } }; const a = mk(); a(); => a()'} | ${'2'}
    ${'let fs = []; let i = 0; while (i < 3) { let j = i; fs = [...fs, fn () => j]; i = i + 1 }; => fs[1]()'} | ${'1'}
    ${'let ?x; => x ?? 4'}                                                                    | ${'4'}
    ${'let ?x = 1; x = ?{ a: 1 }[@b]; => x ?? 5'}                                             | ${'5'}
    ${'let ?x; x = 6; => x'}                                                                  | ${'6'}
    ${'let x = 1; x += 2; => x'}                                                              | ${'3'}
    ${'let x = 10; x -= 4; => x'}                                                             | ${'6'}
    ${'let x = 6; x *= 7; => x'}                                                              | ${'42'}
    ${'let x = 7; x /= 2; => x'}                                                              | ${'3'}
    ${'let x = 7; x %= 4; => x'}                                                              | ${'3'}
    ${'let x = 2; x **= 3 ** 2; => x'}                                                        | ${'512'}
    ${'let x = 1; x <<= 4; => x'}                                                             | ${'16'}
    ${'let x = 256; x >>= 4; => x'}                                                           | ${'16'}
    ${'let x = 12; x &= 10; => x'}                                                            | ${'8'}
    ${'let x = 12; x ^= 10; => x'}                                                            | ${'6'}
    ${'let x = 12; x |= 3; => x'}                                                             | ${'15'}
    ${'let x = 2; x *= 3 + 1; => x'}                                                          | ${'8'}
    ${'let x = 1; x+=-1; => x'}                                                               | ${'0'}
    ${'let ?x = 1; x += 1; => x'}                                                             | ${'2'}
    ${'let n = 0; const inc = fn () { n += 1 }; inc(); inc(); => n'}                          | ${'2'}
  `('evaluates $text', ({ text, expected }) => {
    expect(run(text)).toBe(expected);
  });

  test('an assignment emits no result in a top-level program', () => {
    expect(runList('let x = 1; x = 2; x')).toStrictEqual(['2']);
  });

  test.each`
    text                            | message
    ${'unused let x = 1; x = [][0]'}  | ${'@22+5: Cannot use an expression which produces `void` as the value of an assignment.'}
    ${'unused let ?x = 1; x = [][0]'} | ${'@23+5: Cannot use an expression which produces `void` as the value of an assignment.'}
    ${'unused let x = [][0]'}         | ${'@15+5: Cannot use an expression which produces `void` as the value of a `let`.'}
    ${'let ?x; [x]'}                 | ${'@9+1: Cannot use an expression which produces `void` as a method argument.'}
    ${'let ?x; x += 1'}              | ${'@8+1: Cannot use an expression which produces `void` as a method argument.'}
    ${'let x = 1; x -= [][0]'}        | ${'@16+5: Cannot use an expression which produces `void` as a method argument.'}
  `('fails for $text', ({ text, message }) => {
    const e = errorOf(() => run(text), FlanRuntimeError);

    expect(e.message).toBe(message);
  });

  test('an AST assignment to a name bound to a value fails at run time', () => {
    const vat = new Vat(ImportSources.CORE);
    const one = Literal.of(new FabricInt(1n));
    const env = vat.globalEnvironment.with('c', new FabricInt(0n));

    const e = errorOf(() =>
      coreVat.prepareExpression(Block.of([VarSet.of('c', one)]))
        .evaluateElseNull(env),
    FlanRuntimeError);

    expect(e.message).toBe('Cannot assign to `c`: it is not a `let` variable.');
  });

  test('an AST assignment to an unbound name fails at run time', () => {
    const vat = new Vat(ImportSources.CORE);
    const one = Literal.of(new FabricInt(1n));

    const e = errorOf(() =>
      coreVat.prepareExpression(Block.of([VarSet.of('zz', one)]))
        .evaluateElseNull(vat.globalEnvironment),
    FlanRuntimeError);

    expect(e.message).toBe('Unbound variable: `zz`.');
  });

  test('an AST optional assignment of `void` to a non-optional variable fails', () => {
    const vat   = new Vat(ImportSources.CORE);
    const block = Block.of(
      [VarSet.of('x', Block.of([]), null, true)], null, null, null,
      [VarDef.of('x', Literal.of(new FabricInt(1n)), null, false, true)]);

    const e = errorOf(() =>
      coreVat.prepareExpression(block)
        .evaluateElseNull(vat.globalEnvironment),
    FlanRuntimeError);

    expect(e.message).toBe(
      'Cannot use an expression which produces `void` as the value of a '
        + 'variable not declared with `?`.');
  });
});

describe('syntax errors', () => {
  test.each`
    text                                        | message
    ${'const c = 1; c = 2'}                     | ${'1:14: Cannot assign to `const c`.'}
    ${'fn f(a) { a = 1 }'}                      | ${'1:11: Cannot assign to argument `a`.'}
    ${'fn f() { f = 1 }'}                       | ${'1:10: Cannot assign to function `f`.'}
    ${'y = 1'}                                  | ${'1:1: Cannot assign to undeclared variable `y`.'}
    ${'x = 1; let x = 2'}                       | ${'1:1: Cannot assign to undeclared variable `x`.'}
    ${'let x = 1; { const x = 2; x = 3 }'}      | ${'1:27: Cannot assign to `const x`.'}
    ${'let x'}                                  | ${'1:5: Cannot declare `x` without a value: only `let ?x` may omit it.'}
    ${'let x = 1; x = ?2'}                      | ${'1:16: Cannot assign with `?` to `x`: it is declared without `?`, so it may not hold `void`.'}
    ${'let ?x; x = ?1 ?? 2'}                    | ${'1:16: Cannot use `??` in an operand marked with `?` without parentheses.'}
    ${'let a = 1; let b = 2; a = b = 3'}        | ${'1:29: Cannot use `=` in an expression.'}
    ${'let a = 1; if (a = 1) { 2 }'}            | ${'1:18: Cannot use `=` in an expression.'}
    ${'let x = 1; (x) = 2'}                     | ${'1:16: Cannot assign to an expression; only to a variable.'}
    ${'stdout = 1'}                             | ${'1:1: Cannot assign to undeclared variable `stdout`.'}
    ${'const o = {}; o.y = 1'}                  | ${'1:19: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; a + a = 2'}                   | ${'1:18: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; true ? a : a = 2'}            | ${'1:25: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; { a.y = 2 }'}                 | ${'1:18: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; fn f() { a.y = 2 }'}          | ${'1:25: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; const c = a = 2'}             | ${'1:24: Cannot use `=` in an expression.'}
    ${'let a = 1; f(a = 2)'}                    | ${'1:16: Cannot use `=` in an expression.'}
    ${'let a = 1; [a = 2]'}                     | ${'1:15: Cannot use `=` in an expression.'}
    ${'let a = 1; fn f() => a = 2'}             | ${'1:24: Cannot use `=` in an expression.'}
    ${'let a = 1; fn f() { return a = 2 }'}     | ${'1:30: Cannot use `=` in an expression.'}
    ${'let a = 1; block k { break k a = 2 }'}   | ${'1:32: Cannot use `=` in an expression.'}
    ${'let a = 1; -a = 2'}                      | ${'1:15: Cannot use `=` in an expression.'}
    ${'let a = 1\n=> a = 2'}                    | ${'2:6: Cannot use `=` in an expression.'}
    ${'const c = 1; c += 2'}                    | ${'1:14: Cannot assign to `const c`.'}
    ${'fn f(a) { a *= 2 }'}                     | ${'1:11: Cannot assign to argument `a`.'}
    ${'y -= 1'}                                 | ${'1:1: Cannot assign to undeclared variable `y`.'}
    ${'let a = 1; let b = 2; a += b += 3'}      | ${'1:30: Cannot use `+=` in an expression.'}
    ${'let a = 1; if (a |= 1) { 2 }'}           | ${'1:18: Cannot use `|=` in an expression.'}
    ${'let x = 1; (x) **= 2'}                   | ${'1:16: Cannot assign to an expression; only to a variable.'}
    ${'let a = 1; f(a += 2)'}                   | ${'1:16: Cannot use `+=` in an expression.'}
    ${'let a = 1; a.y <<= 2'}                   | ${'1:16: Cannot assign to an expression; only to a variable.'}
    ${'let ?x = 1; x += ?2'}                    | ${'1:18: Unexpected token `?`; expected an expression.'}
    ${'const let = 1'}                          | ${'1:7: Cannot declare `let`: it is a reserved word.'}
    ${'[let x = 1]'}                            | ${'1:2: Cannot use `let` except to begin a statement.'}
  `('throws for $text', ({ text, message }) => {
    const e = errorOf(() => FlanParser.parseBlock(text), FlanSyntaxError);

    expect(e.message).toBe(message);
  });
});
