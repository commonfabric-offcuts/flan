import { FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses a function expression with the given argument declarations.
 *
 * @param {string} args The text of the declarations.
 * @returns {ReadonlyArray<*>} Its `Arg`s.
 */
const argsOf = (args) => {
  const node = /** @type {*} */ (
    FlanParser.parseExpression(`fn (${args}) => 1`));

  return node.args;
};

/**
 * Parses a block with the given declaration.
 *
 * @param {string} decl The text of the declaration.
 * @returns {*} Its `VarDef`.
 */
const varDefOf = (decl) => {
  const node = /** @type {*} */ (FlanParser.parseExpression(`{ ${decl} }`));

  return node.vars[0];
};

/**
 * Parses a class with the given variable.
 *
 * @param {string} decl The text of the declaration.
 * @returns {*} Its `ClassVar`.
 */
const classVarOf = (decl) => {
  const node = /** @type {*} */ (
    FlanParser.parseExpression(`class C { ${decl} }`));

  return [...node.instanceVars, ...node.staticVars][0];
};

/**
 * Gets the error of a text which is a syntax error, with its place.
 *
 * @param {string} text The text of a program.
 * @returns {string} The error's message, which begins with its place.
 */
const messageOf = (text) => {
  try {
    FlanParser.parseProgram(text);
  } catch (e) {
    expect(e).toBeInstanceOf(FlanSyntaxError);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Did not throw.');
};

describe('the `?` of what may be `void`', () => {
  test.each([
    ['unused x :: ?Int', 'unused ?x', 'opt', 'x', null],
    ['- :: ?Int', '?-', 'opt', null, null],
    ['unused k: x :: ?Int', 'unused k: ?x', 'optKeyword', 'x', 'k'],
    ['k: - :: ?Int', 'k: ?-', 'optKeyword', null, 'k'],
    ['unused :label :: ?Int', 'unused :?label', 'optKeyword', 'label', 'label']
  ])('`%s` is the `Arg` of `%s`, with a guard', (guarded, bare, kind, name, key) => {
    const args = [guarded, bare].map((text) => argsOf(text)[0]);

    for (const arg of args) {
      expect(arg.argKind).toBe(kind);
      expect(arg.name).toBe(name);
      expect(arg.key).toBe(key);
    }

    expect(args.map((arg) => arg.guard?.name ?? null)).toEqual(['Int', null]);
  });

  test.each([
    ['const x :: ?Int = y', 'const ?x = y', false],
    ['let x :: ?Int = y', 'let ?x = y', true],
    ['let x :: ?Int', 'let ?x', true]
  ])('`%s` is the `VarDef` of `%s`, with a guard', (guarded, bare, mutable) => {
    const defs = [guarded, bare].map((text) => varDefOf(`unused ${text}`));

    for (const def of defs) {
      expect(def.name).toBe('x');
      expect(def.opt).toBe(true);
      expect(def.mutable).toBe(mutable);
    }

    expect(defs.map((def) => def.guard?.name ?? null)).toEqual(['Int', null]);
  });

  test.each([
    ['const x :: ?Int = y', 'const ?x = y', false],
    ['let x :: ?Int = y', 'let ?x = y', true],
    ['let x :: ?Int', 'let ?x', true],
    ['static const x :: ?Int = y', 'static const ?x = y', false],
    ['static let x :: ?Int = y', 'static let ?x = y', true],
    ['static let x :: ?Int', 'static let ?x', true]
  ])('`%s` is the `ClassVar` of `%s`, with a guard', (guarded, bare, mutable) => {
    const vars = [guarded, bare].map((text) => classVarOf(`unused ${text}`));

    for (const v of vars) {
      expect(v.name).toBe('x');
      expect(v.opt).toBe(true);
      expect(v.mutable).toBe(mutable);
    }

    expect(vars.map((v) => v.guard?.name ?? null)).toEqual(['Int', null]);
  });

  test('is not there for a guard without one', () => {
    expect(argsOf('unused x :: Int')[0].argKind).toBe('required');
    expect(argsOf('unused k: x :: Int')[0].argKind)
      .toBe('keyword');
    expect(varDefOf('unused let x :: Int = y').opt).toBe(false);
    expect(classVarOf('unused const x :: Int = y').opt).toBe(false);
  });

  test('may have whitespace around it, and any form of name after it', () => {
    const [a, b, c] = argsOf(
      'unused a ::?Int, unused b\n  ::\n  ?\n  Int, unused c :: ? #ident("my type")');

    expect([a.argKind, b.argKind, c.argKind]).toEqual(['opt', 'opt', 'opt']);
    expect(c.guard.name).toBe('my type');
  });

  test('of a guard counts for the order of the arguments', () => {
    expect(argsOf('unused a, unused b :: ?Int, unused ?c, unused d :: ?Int')
      .map((a) => a.argKind)).toEqual(['required', 'opt', 'opt', 'opt']);
    expect(messageOf('fn f(a :: ?Int, b) => [a, b]')).toBe(
      '1:17: Cannot put the required argument `b` after an optional one.');
    expect(messageOf('fn f(- :: ?Int, b :: Int) => b')).toBe(
      '1:17: Cannot put the required argument `b` after an optional one.');
  });

  const ARG_NAME =
    'Cannot use `?` before the name of an argument which has a guard: write '
    + 'it before the guard, right after the `::`.';
  const DECL_NAME =
    'Cannot use `?` before the name in a declaration which has a guard: write '
    + 'it before the guard, right after the `::`.';
  const REST_GUARD =
    'Cannot use `?` in the guard of a rest argument, which is never `void`.';
  const ARG_VOID =
    'Cannot use `void` as an argument guard: write `?` for an optional '
    + 'argument.';
  const ARG_OPT_VOID =
    'Cannot use `void` after `?` in an argument guard: write `?` before the '
    + 'argument\'s name, and no guard, for an optional argument of any value.';
  const DECL_VOID = 'Cannot use `void` as a declaration guard.';
  const DECL_OPT_VOID =
    'Cannot use `void` after `?` in a declaration guard: write `?` before the '
    + 'declared name, and no guard, for one which may be any value or `void`.';

  test.each([
    // The `?` before the name, with a guard.
    ['fn f(?x :: Int) {}', `1:6: ${ARG_NAME}`],
    ['fn f(?x :: ?Int) {}', `1:6: ${ARG_NAME}`],
    ['fn f(unused ?x :: Int) {}', `1:13: ${ARG_NAME}`],
    ['fn f(?- :: Int) {}', `1:6: ${ARG_NAME}`],
    ['fn f(k: ?x :: Int) {}', `1:9: ${ARG_NAME}`],
    ['fn f(k: ?x :: ?Int) {}', `1:9: ${ARG_NAME}`],
    ['fn f(k: ?- :: Int) {}', `1:9: ${ARG_NAME}`],
    ['fn f(:?label :: Int) {}', `1:7: ${ARG_NAME}`],
    ['fn f(:?label :: ?Int) {}', `1:7: ${ARG_NAME}`],
    ['const ?x :: Int = 1', `1:7: ${DECL_NAME}`],
    ['const ?x :: ?Int = 1', `1:7: ${DECL_NAME}`],
    ['let ?x :: Int = 1', `1:5: ${DECL_NAME}`],
    ['let ?x :: Int', `1:5: ${DECL_NAME}`],
    ['let ?x :: ?Int', `1:5: ${DECL_NAME}`],
    ['class C { const ?x :: Int }', `1:17: ${DECL_NAME}`],
    ['class C { let ?x :: Int = 1 }', `1:15: ${DECL_NAME}`],
    ['class C { static const ?x :: Int = 1 }', `1:24: ${DECL_NAME}`],
    ['class C { static let ?x :: ?Int }', `1:22: ${DECL_NAME}`],

    // A rest argument.
    ['fn f(...xs :: ?Array) {}', `1:15: ${REST_GUARD}`],
    ['fn f(...- :: ?Array) {}', `1:14: ${REST_GUARD}`],
    ['fn f(...: opts :: ?Record) {}', `1:19: ${REST_GUARD}`],
    ['fn f(...: - :: ?Record) {}', `1:16: ${REST_GUARD}`],
    ['fn f(...xs :: ?void) {}', `1:15: ${REST_GUARD}`],

    // `void` as the guard.
    ['fn f(x :: ?void) {}', `1:12: ${ARG_OPT_VOID}`],
    ['fn f(- :: ?void) {}', `1:12: ${ARG_OPT_VOID}`],
    ['fn f(k: v :: ?void) {}', `1:15: ${ARG_OPT_VOID}`],
    ['fn f(:k :: ?void) {}', `1:13: ${ARG_OPT_VOID}`],
    ['fn f(?x :: void) {}', `1:6: ${ARG_NAME}`],
    ['fn f(x :: void) {}', `1:11: ${ARG_VOID}`],
    ['const x :: ?void = void', `1:13: ${DECL_OPT_VOID}`],
    ['let x :: ?void', `1:11: ${DECL_OPT_VOID}`],
    ['class C { const x :: ?void }', `1:23: ${DECL_OPT_VOID}`],
    ['class C { static let x :: ?void }', `1:28: ${DECL_OPT_VOID}`],
    ['const ?x :: void = void', `1:7: ${DECL_NAME}`],
    ['const x :: void = void', `1:12: ${DECL_VOID}`],

    // What is after the `?`.
    ['fn f(x :: ??Int) {}', '1:11: Unexpected token `??`; expected an identifier.'],
    ['fn f(x :: ? ?Int) {}', '1:13: Unexpected token `?`; expected an identifier.'],
    ['fn f(x :: ?) {}', '1:12: Unexpected token `)`; expected an identifier.'],
    ['const x :: ?Int | String = 1', '1:17: Unexpected token `|`; expected `=`.'],
    ['const x :: ?\nInt = 1', '1:13: Expected an identifier.'],
    ['class C { let x :: ?\nInt }', '1:21: Expected an identifier.'],

    // The mark covers the value, as with no guard.
    ['const x :: ?Int = ?y', '1:19: Unexpected token `?`; expected an expression.'],
    ['const ?x = ?y', '1:12: Unexpected token `?`; expected an expression.'],

    // A `let` with no value.
    ['let x :: Int', '1:5: Cannot declare `x` without a value: only `let x :: ?Int` may omit it.'],
    ['let x', '1:5: Cannot declare `x` without a value: only `let ?x` may omit it.'],
    ['let ?x 1', '1:8: Unexpected token `1`; expected end of statement.'],
    ['{ let ?x 1 }', '1:10: Unexpected token `1`; expected end of statement or `}`.'],
    ['let ?x "', '1:9: Unterminated string.'],

    // An instance variable which an optional argument binds.
    ['class C { const x :: Int; constructor(?x) {} }', '1:39: Cannot bind instance variable `x` to an optional argument: declare it `const x :: ?Int`.'],
    ['class C { let x; constructor(x :: ?Int) {} }', '1:30: Cannot bind instance variable `x` to an optional argument: declare it `let ?x`.']
  ])('`%s` is a syntax error', (text, message) => {
    expect(messageOf(text)).toBe(message);
  });
});
