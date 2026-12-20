import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricInt, IotaFactory } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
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

describe('`const` guards', () => {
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

    // Failure at top level is located at the guard.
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

  test('supports `#ident(...)` and contextual words as guard names', () => {
    expect(runProgram(
      'const from = Int\nconst x :: from = 3\nconst y :: #ident("Int") = 4\n'
      + '=> x + y'
    )).toEqual(new FabricInt(7n));
  });

  test('skips checking when `const x :: ?G = e` produces `void` and checks values', () => {
    expect(runProgram(
      'const x :: ?Int = void\n=> x?'
    ).value).toBe(false);
    expect(runProgram(
      'const x :: ?Int = 5\n=> x ?? 0'
    )).toEqual(new FabricInt(5n));

    // Non-guard value (`42`) is accepted at declaration when `void` skips
    // the check, whereas a `void` or unbound guard fails at the guard's span.
    expect(runProgram(
      'const bad = 42\nconst x :: ?bad = void\n=> x?'
    ).value).toBe(false);

    const voidGuardErr = errorOf(
      'const ?G = void\nconst x :: ?G = void\n=> x?');

    expect(voidGuardErr.message).toMatch(/produces `void`/);
    expect(voidGuardErr.span).toEqual({ path: 'p', start: 28, length: 1 });

    const missingOptErr = errorOf('const x :: ?Missing = void\n=> x?');

    expect(missingOptErr.problem?.name).toBe('UnboundVariable');
    expect(missingOptErr.span).toEqual({ path: 'p', start: 12, length: 7 });

    // Non-void bad value on `const x :: ?Int` fails at `Int`.
    const err = errorOf('const x :: ?Int = "nope"\n=> x?');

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
      'const missing :: ?Int = void\n'
      + 'export const answer :: Int = missing ?? 42\n'
      + 'export const present :: ?Int = 7\n',
      freshEnv());

    expect(mod.getElseNull('answer')).toEqual(new FabricInt(42n));
    expect(mod.getElseNull('present')).toEqual(new FabricInt(7n));

    expect(() => FlanModules._testing_loadText('core', 'bad',
      'export const answer :: Int = "nope"\n', freshEnv()))
      .toThrow(/The value must be accepted by `Int`/);
  });

  test('calls user-defined `.assertAccepts()` without wrapping and locates errors at the annotation', () => {
    const pred = `
      class PositiveGuard {
        public assertAccepts(x) {
          Int.assertAccepts(x)
          if (x <= 0) {
            throw #my.NotPositive@1 { got: x }
          }
        }
      }
      const Positive = new PositiveGuard()
    `;

    expect(runProgram(`${pred}\nconst n :: Positive = 9\n=> n`)).toEqual(
      new FabricInt(9n));

    // User-defined custom error is thrown unmodified.
    const caught = runProgram(`
      ${pred}
      => try {
        const n :: Positive = -3
        => n
      } catch (e) {
        => [e.problem.tag, e.problem.payload[@got]]
      }
    `);

    expect(caught.getElseNull(0).string).toBe('my.NotPositive@1');
    expect(caught.getElseNull(1)).toEqual(new FabricInt(-3n));

    // Non-guard and `void` guard fail at the guard span.
    const nonGuard = errorOf('const G = 42\nconst x :: G = 1\n=> x');

    expect(nonGuard.message).toMatch(/assertAccepts/);
    expect(nonGuard.span).toEqual({ path: 'p', start: 24, length: 1 });

    const voidGuard = errorOf('const ?G = void\nconst x :: G = 1\n=> x');

    expect(voidGuard.message).toMatch(/produces `void`/);
    expect(voidGuard.span).toEqual({ path: 'p', start: 27, length: 1 });
  });

  test('evaluates guard before initializer and resolves guard in the initializer scope', () => {
    // Missing or `void` guard fails before the initializer runs.
    const missingFirst = errorOf(
      'const x :: Missing = throw #my.Boom@1 {}\n=> x');

    expect(missingFirst.problem?.name).toBe('UnboundVariable');
    expect(missingFirst.span).toEqual({ path: 'p', start: 11, length: 7 });

    const voidFirst = errorOf(
      'const ?G = void\nconst x :: G = throw #my.Boom@1 {}\n=> x');

    expect(voidFirst.message).toMatch(/produces `void`/);
    expect(voidFirst.span).toEqual({ path: 'p', start: 27, length: 1 });

    // A non-guard value (`42`) evaluates cleanly before the initializer,
    // so an initializer error fires before `assertAccepts` is attempted.
    const initTag = runProgram(
      'const G = 42\n=> try { const x :: G = throw #my.Boom@1 {}; => x } '
      + 'catch (e) { => e.problem.tag }');

    expect(initTag.string).toBe('my.Boom@1');

    // A `let` variable is rejected as a guard at translation time.
    const letErr = errorOf(
      'let G = Int\nG = String\nconst x :: G = "ok"\n=> x');

    expect(letErr.catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');
    expect(letErr.problem?.name).toBe('MutableGuard');
    expect(letErr.span).toEqual({ path: 'p', start: 34, length: 1 });

    // Outer `G` works in nested block when declaring another name.
    expect(runProgram(
      'const G = Int\n=> { const x :: G = 5; => x }'
    )).toEqual(new FabricInt(5n));

    // Declaring `G` itself is an own-declaration use (not an outer `G` ref).
    for (const src of [
      'const G :: G = 1\n=> G',
      '=> { const Int :: Int = 1; => Int }',
      'const G = Int\n=> { const G :: G = 1; => G }',
      'const G = { const x :: G = 1; => x }\n=> G'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow(/Cannot use `(G|Int)` in its own declaration\./);
    }
  });

  test('rejects `:: void`, reserved words, and line breaks', () => {
    for (const src of [
      'const x :: void = 1\n=> x',
      '=> { const x :: void = 1; => x }'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot use `void` as a declaration guard.');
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

    // `FreeVariables` includes `G` from `VarDef.guard`.
    const blk = FlanParser.parseExpression('{ const x :: G = 1; => x }');

    expect(FreeVariables.of(blk)).toEqual(['G']);

    // Doc comment + `unused` + FVAL1 round-trip.
    const ast = FlanParser.parseProgram(
      '---\nAnswer.\n---\nunused const x :: Int = 42\n=> 1',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    const body = /** @type {Block} */ (round.body);
    const def  = /** @type {VarDef} */ (body.vars[0]);

    expect(def.guard).toBeInstanceOf(VarRef);
    expect(def.guard?.name).toBe('Int');
    expect(def.doc).toBe('Answer.\n');
    expect(def.unused).toBe(true);

    // `VarDef.of` validates `guard`.
    const one = Literal.of(new FabricInt(1n));

    expect(() => VarDef.of('x', one, null, false, false, null, false,
      /** @type {*} */ (one))).toThrow(FlanArgError);
  });
});
