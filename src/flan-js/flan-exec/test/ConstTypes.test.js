import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricInt, IotaFactory } from '@this/data-model';
import {
  FlanArgError, FlanAstError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';
import { FlanModules } from '#p/FlanModules';

/**
 * Parses and evaluates a Flan program in a fresh core vat, returning its
 * result value (or `null` for `void`).
 *
 * @param {string} text The program text.
 * @returns {*} The result.
 */
const runProgram = (text) => {
  const vat     = new Vat(ImportSources.CORE);
  const program = FlanParser.parseProgram(text, 'p');

  return vat.prepareProgram(program).evaluateElseNull(vat.globalEnvironment);
};

/**
 * Runs a program and returns the thrown error, asserting it is of the given
 * class.
 *
 * @param {string} text The program text.
 * @param {*} errorClass The expected error class.
 * @returns {*} The thrown error.
 */
const errorOf = (text, errorClass = FlanRuntimeError) => {
  try {
    runProgram(text);
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return e;
  }

  throw new Error('Did not throw.');
};

describe('`const` type annotations', () => {
  test('checks `const` declarations in blocks and top-level programs', () => {
    expect(runProgram('const x :: Int = 42\n=> x')).toEqual(
      new FabricInt(42n));
    expect(runProgram('=> { const x :: String = "hi"; => x }').value).toBe('hi');

    // Top-level program (as `fvi` runs one).
    const vat     = new Vat(ImportSources.CORE);
    const emitted = [];
    const top     = FlanParser.parseTopLevelProgram(
      'const n :: Int = 7\nn + 1', 'p');

    vat.prepareTopLevelProgram(top)
      .run(vat.globalEnvironment, (v) => emitted.push(v), null);
    expect(emitted).toEqual([new FabricInt(8n)]);

    // Failure at top level is located at the type annotation.
    const badTop = FlanParser.parseTopLevelProgram(
      'const n :: Int = "no"\nn', 'p');
    /** @type {*} */
    let caught = null;

    try {
      vat.prepareTopLevelProgram(badTop)
        .run(vat.globalEnvironment, (v) => emitted.push(v), null);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message).toBe(
      'p@11+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(caught.span).toEqual({ path: 'p', start: 11, length: 3 });
  });

  test('supports `#ident(...)` and contextual words as type names', () => {
    expect(runProgram(
      'const from = Int\nconst x :: from = 3\nconst y :: #ident("Int") = 4\n'
      + '=> x + y'
    )).toEqual(new FabricInt(7n));
  });

  test('skips checking when `const ?x :: T = e` produces `void` and checks values', () => {
    expect(runProgram(
      'const ?x :: Int = void\n=> x?'
    ).value).toBe(false);
    expect(runProgram(
      'const ?x :: Int = 5\n=> x ?? 0'
    )).toEqual(new FabricInt(5n));

    // Even when the predicate would fail or throw, `void` skips the check.
    expect(runProgram(
      'let ?T\nconst ?x :: T = void\n=> x?'
    ).value).toBe(false);
    expect(runProgram(
      'const bad = 42\nconst ?x :: bad = void\n=> x?'
    ).value).toBe(false);

    // Non-void bad value on `const ?x :: Int` fails at `Int`.
    const err = errorOf('const ?x :: Int = "nope"\n=> x?');

    expect(err.message).toBe(
      'p@12+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(err.span).toEqual({ path: 'p', start: 12, length: 3 });
  });

  test('supports `unused const` and `export const` in modules', () => {
    // `unused const` still evaluates and checks its type!
    expect(runProgram('unused const x :: Int = 1\n=> 2')).toEqual(
      new FabricInt(2n));

    const unusedErr = errorOf('unused const x :: Int = "bad"\n=> 2');

    expect(unusedErr.message).toBe(
      'p@18+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(unusedErr.span).toEqual({ path: 'p', start: 18, length: 3 });

    // `export const` in a module.
    const freshEnv = () =>
      Environment.fromBindings(new Map(), new IotaFactory());
    const mod = FlanModules._testing_loadText('core', 'ok',
      'const ?missing :: Int = void\n'
      + 'export const answer :: Int = missing ?? 42\n'
      + 'export const ?present :: Int = 7\n',
      freshEnv());

    expect(mod.getElseNull('answer')).toEqual(new FabricInt(42n));
    expect(mod.getElseNull('present')).toEqual(new FabricInt(7n));

    expect(() => FlanModules._testing_loadText('core', 'bad',
      'export const answer :: Int = "nope"\n', freshEnv()))
      .toThrow(/The value must be accepted by `Int`/);
  });

  test('calls user-defined `.assertAccepts()` without wrapping and locates errors at the annotation', () => {
    const pred = `
      class Positive {
        public assertAccepts(x) {
          Int.assertAccepts(x)
          if (x <= 0) {
            throw #my.NotPositive@1 { got: x }
          }
        }
      }
      const positive = new Positive()
    `;

    expect(runProgram(`${pred}\nconst n :: positive = 9\n=> n`)).toEqual(
      new FabricInt(9n));

    // User-defined custom error is thrown unmodified.
    const caught = runProgram(`
      ${pred}
      => try {
        const n :: positive = -3
        => n
      } catch (e) {
        => [e.problem.tag, e.problem.payload[@got]]
      }
    `);

    expect(caught.getElseNull(0).string).toBe('my.NotPositive@1');
    expect(caught.getElseNull(1)).toEqual(new FabricInt(-3n));

    // Non-predicate and `void` predicate fail at the annotation span.
    const nonPred = errorOf('const T = 42\nconst x :: T = 1\n=> x');

    expect(nonPred.message).toMatch(/assertAccepts/);
    expect(nonPred.span).toEqual({ path: 'p', start: 24, length: 1 });

    const voidPred = errorOf('let ?T\nconst x :: T = 1\n=> x');

    expect(voidPred.message).toMatch(/produces `void`/);
    expect(voidPred.span).toEqual({ path: 'p', start: 18, length: 1 });
  });

  test('evaluates initializer before checking and resolves type in the initializer scope', () => {
    // Initializer error fires before type check.
    const initTag = runProgram(
      'const T = 42\n=> try { const x :: T = throw #my.Boom@1 {}; => x } '
      + 'catch (e) { => e.problem.tag }');

    expect(initTag.string).toBe('my.Boom@1');

    // `let` type binding reassigned before declaration runs.
    expect(runProgram(
      'let T = Int\nT = String\nconst x :: T = "ok"\n=> x'
    ).value).toBe('ok');

    // `let` type binding mutated during the initializer itself: checked after
    // initializer finishes, before binding.
    const mutatedErr = errorOf(
      'let T = Int\nfn flip() { T = String; => 1 }\nconst x :: T = flip()\n=> x');

    expect(mutatedErr.message).toContain(
      'The value must be accepted by `String`; got a value of class `Int`.');

    // Outer `T` works in nested block when declaring another name.
    expect(runProgram(
      'const T = Int\n=> { const x :: T = 5; => x }'
    )).toEqual(new FabricInt(5n));

    // Declaring `T` itself is an own-declaration use (not an outer `T` ref).
    for (const src of [
      'const T :: T = 1\n=> T',
      '=> { const Int :: Int = 1; => Int }',
      'const T = Int\n=> { const T :: T = 1; => T }',
      'const T = { const x :: T = 1; => x }\n=> T'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow(/Cannot use `(T|Int)` in its own declaration\./);
    }
  });

  test('rejects `let`, class member variables, `:: void`, reserved words, and line breaks', () => {
    for (const src of [
      'let x :: Int = 1\n=> x',
      'let x :: Int\n=> x',
      'let ?x :: Int\n=> x?',
      'let ?x :: Int = 1\n=> x?'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot put a type on a `let` declaration yet.');
    }

    for (const src of [
      'class C { const x :: Int = 1 }\n=> C',
      'class C { let x :: Int = 1 }\n=> C',
      'class C { static const x :: Int = 1 }\n=> C',
      'class C { static let ?x :: Int }\n=> C'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot put a type on a class variable yet.');
    }

    for (const src of [
      'const x :: void = 1\n=> x',
      'const ?x :: void = void\n=> x?'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(
        'Cannot use `void` as a declaration type: write `?` for an optional '
        + 'declaration.');
    }

    expect(() => FlanParser.parseProgram('const x :: this = 1\n=> x', 'p'))
      .toThrow('Cannot use `this` as a name: it is a reserved word.');
    expect(() => FlanParser.parseProgram('const x :: a.b = 1\n=> x', 'p'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram('const x\n:: Int = 1\n=> x', 'p'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram('const x ::\nInt = 1\n=> x', 'p'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram('const x :: Int\n= 1\n=> x', 'p'))
      .toThrow(FlanSyntaxError);
  });

  test('integrates with `ClassChecks`, `FreeVariables`, `UnusedBindings`, docs, and AST round-trip', () => {
    // `ClassChecks` catches reading an unassigned ivar or an ivar from a
    // static block in `const x :: ivar = 1`.
    expect(() => FlanParser.parseProgram(
      'class C { const T; constructor() { const x :: T = 1; T = Int; x } }\n=> C',
      'p'
    )).toThrow(/before it is assigned/);
    expect(() => FlanParser.parseProgram(
      'class C { const T = Int; static { unused const x :: T = 1 } }\n=> C',
      'p'
    )).toThrow(/Cannot use instance variable `T`/);

    // `UnusedBindings` marks `T` used when referenced only in `:: T`.
    expect(() => FlanParser.parseProgram(
      'const T = Int\nconst x :: T = 1\n=> x', 'p'
    )).not.toThrow();

    // `FreeVariables` includes `T` from `VarDef.type`.
    const blk = FlanParser.parseExpression('{ const x :: T = 1; => x }');

    expect(FreeVariables.of(blk)).toEqual(['T']);

    // Doc comment + `unused` + FVAL1 round-trip.
    const ast = FlanParser.parseProgram(
      '---\nAnswer.\n---\nunused const x :: Int = 42\n=> 1',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    const body = /** @type {Block} */ (round.body);
    const def  = /** @type {VarDef} */ (body.vars[0]);

    expect(def.type).toBeInstanceOf(VarRef);
    expect(def.type?.name).toBe('Int');
    expect(def.doc).toBe('Answer.\n');
    expect(def.unused).toBe(true);

    // `VarDef.of` validates `type` and rejects `type` on `mutable: true`.
    const one = Literal.of(new FabricInt(1n));

    expect(() => VarDef.of('x', one, null, false, false, null, false,
      /** @type {*} */ (one))).toThrow(FlanArgError);
    expect(() => VarDef.of('x', one, null, false, true, null, false,
      VarRef.of('Int'))).toThrow(FlanArgError);

    // `AstReader` rejects `type` on mutable `VarDef`.
    const badAst = Fval1Parser.parseOne(
      '#core.flan.ast.VarDef@1 { name: @x, type: #core.flan.ast.VarRef@1 { '
      + 'name: @Int }, expr: #core.flan.ast.Literal@1 { value: 1 }, '
      + 'mutable: true }');

    expect(() => FlanAst.fromValue(badAst)).toThrow(FlanAstError);
  });
});
