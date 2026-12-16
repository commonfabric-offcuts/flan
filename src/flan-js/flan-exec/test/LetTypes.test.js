import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricClass, FabricInt, FabricString } from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { TypedVariable } from '#p/TypedVariable';
import { Variable } from '#p/Variable';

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

describe('`let` type annotations', () => {
  test('checks `let` declarations and plain assignments in blocks and top-level programs', () => {
    expect(runProgram(
      'let x :: Int = 1\nx = 2\n=> x'
    ).value).toBe(2n);
    expect(runProgram(
      '=> { let s :: String = "a"; s = "b"; => s }'
    ).value).toBe('b');

    // Top-level program (as `fvi` runs one).
    const vat     = new Vat(ImportSources.CORE);
    const emitted = [];
    const top     = FlanParser.parseTopLevelProgram(
      'let n :: Int = 7\nn = 10\nn + 1', 'p');

    vat.prepareTopLevelProgram(top)
      .run(vat.globalEnvironment, (v) => emitted.push(v), null);
    expect(emitted.map((v) => v.value)).toEqual([11n]);

    // Declaration failure is located at the type annotation's span.
    const declErr = errorOf('let x :: Int = "no"\n=> x');

    expect(declErr.message).toBe(
      'p@9+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(declErr.span).toEqual({ path: 'p', start: 9, length: 3 });

    // Assignment failure is located at the assignment's own span.
    const setErr = errorOf('let x :: Int = 1\nx = "no"\n=> x');

    expect(setErr.message).toBe(
      'p@17+8: The value must be accepted by `Int`; got a value of class `String`.');
    expect(setErr.span).toEqual({ path: 'p', start: 17, length: 8 });

    // Failed assignment leaves the variable's previous value intact.
    expect(runProgram(
      'let x :: Int = 5\ntry { x = "no" } catch (unused e) {}\n=> x'
    ).value).toBe(5n);
  });

  test('supports `unused`, `#ident(...)`, and contextual words as type names', () => {
    expect(runProgram(
      'unused let a :: Int = 1\n'
      + 'unused let ?b :: Int\n'
      + 'const from = Int\n'
      + 'let x :: from = 3\n'
      + 'let y :: #ident("Int") = 4\n'
      + 'x = 10\n'
      + 'y = 20\n'
      + '=> x + y'
    ).value).toBe(30n);

    const unusedErr = errorOf('unused let x :: Int = "bad"\n=> 1');

    expect(unusedErr.message).toBe(
      'p@16+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(unusedErr.span).toEqual({ path: 'p', start: 16, length: 3 });
  });

  test('checks every compound assignment against the declared type', () => {
    expect(runProgram(`
      let n :: Int = 10
      n += 5
      n -= 3
      n *= 4
      n /= 6
      n %= 5
      n **= 3
      n <<= 2
      n >>= 1
      n |= 3
      n &= 15
      n ^= 1
      => n
    `).value).toBe(6n);

    // Compound assignment rejected when the new value fails the predicate,
    // leaving the old value intact and pointing at the compound assignment.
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

    const res = runProgram(`
      ${pred}
      let n :: positive = 5
      n += 3
      const tag = try {
        n -= 10
        => @ok
      } catch (e) {
        => [e.problem.tag, e.problem.payload[@got]]
      }
      => [n, tag]
    `);

    expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT))
      .toBe('[8,[@my.NotPositive@1,-2]]');

    // Class predicate rejecting a compound assignment whose operator produces
    // a value of another class.
    const clsErr = errorOf(
      'class N { public "op +"(unused y) => "nope" }\nlet x :: N = new N()\nx += 1\n=> x');

    expect(clsErr.message).toBe(
      'p@67+6: The value must be accepted by `N`; got a value of class `String`.');
    expect(clsErr.span).toEqual({ path: 'p', start: 67, length: 6 });
  });

  test('supports `let ?x :: T` with and without initializer and optional assignment', () => {
    // No initializer: starts as `void`, accepts value, resets to `void` via
    // `=?`.
    const res = runProgram(`
      let ?x :: Int
      const a = x?
      x = 5
      const b = x?
      const c = x ?? 0
      x = ?void
      const d = x?
      x = ?9
      const e = x ?? 0
      => [a, b, c, d, e]
    `);

    expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT))
      .toBe('[false,true,5,false,9]');

    // Initializer producing `void` skips check; non-void initializer checks.
    expect(runProgram('let ?x :: Int = void\n=> x?').value).toBe(false);
    expect(runProgram('let ?x :: Int = 7\n=> x ?? 0').value).toBe(7n);

    // Failed assignment to `let ?x :: Int` (plain or optional) fails at the
    // assignment span and keeps prior `void` or value.
    const err1 = errorOf('let ?x :: Int\nx = "no"\n=> x?');

    expect(err1.message).toBe(
      'p@14+8: The value must be accepted by `Int`; got a value of class `String`.');
    expect(err1.span).toEqual({ path: 'p', start: 14, length: 8 });

    const err2 = errorOf('let ?x :: Int = 1\nx = ?"no"\n=> x?');

    expect(err2.message).toBe(
      'p@18+9: The value must be accepted by `Int`; got a value of class `String`.');
    expect(err2.span).toEqual({ path: 'p', start: 18, length: 9 });

    expect(runProgram(
      'let ?x :: Int\ntry { x = "no" } catch (unused e) {}\n=> x?'
    ).value).toBe(false);
  });

  test('checks assignments from closures, nested closures, and pre-capture assignments', () => {
    // Assignment BEFORE capture (promoted `VarSetExec`) and INSIDE closure
    // (`typedCaptureCell`), plus nested closure.
    const res = runProgram(`
      let x :: Int = 1
      x = 2
      const set = fn (v) { x = v }
      const add = fn (k) { x += k }
      const nested = fn () => fn (v) { x = v }
      set(10)
      add(5)
      nested()(20)
      const ok = x
      const err1 = try { set("bad"); => @ok } catch (e) { => e.problem.tag }
      const err2 = try { nested()("bad"); => @ok } catch (e) { => e.problem.tag }
      => [ok, err1, err2, x]
    `);

    expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT))
      .toBe('[20,@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,20]');

    // Multiple closures created from the same function with different `T`
    // arguments each keep their own captured predicate.
    const perCall = runProgram(`
      fn makeBox(T, init) {
        let x :: T = init
        => {
          get: fn () => x,
          set: fn (v) { x = v }
        }
      }
      const ib = makeBox(Int, 1)
      const sb = makeBox(String, "a")
      ib[@set](2)
      sb[@set]("b")
      const e1 = try { ib[@set]("no"); => @ok } catch (e) { => e.problem.tag }
      const e2 = try { sb[@set](9); => @ok } catch (e) { => e.problem.tag }
      => [ib[@get](), sb[@get](), e1, e2]
    `);

    expect(Fval1Stringifier.stringify(perCall, Fval1Stringifier.COMPACT))
      .toBe('[2,"b",@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');

    // Captured `let ?x :: Int` with `x = ?void` inside a closure.
    const optClosure = runProgram(`
      let ?x :: Int
      const setOpt = fn (?v) { x = ?v }
      setOpt(4)
      const a = x ?? 0
      setOpt()
      const b = x?
      const e = try { setOpt("no"); => @ok } catch (err) { => err.problem.tag }
      => [a, b, e, x?]
    `);

    expect(Fval1Stringifier.stringify(optClosure, Fval1Stringifier.COMPACT))
      .toBe('[4,false,@core.problem.NotAccepted@1,false]');
  });

  test('evaluates the type once just before the initializer and ignores inner shadowing', () => {
    // Missing binding fails at the declaration BEFORE the initializer runs.
    const beforeInit = errorOf(
      'let x :: Missing = throw #my.Boom@1 {}\n=> x');

    expect(beforeInit.problem?.name).toBe('UnboundVariable');
    expect(beforeInit.span).toEqual({ path: 'p', start: 9, length: 7 });

    // `let ?x :: Missing` with no initializer still evaluates `Missing` at
    // the declaration and fails there.
    const noInit = errorOf('let ?x :: Missing\n=> x?');

    expect(noInit.problem?.name).toBe('UnboundVariable');
    expect(noInit.span).toEqual({ path: 'p', start: 10, length: 7 });

    // A `const T = 42` evaluates cleanly before the initializer, so an
    // initializer error fires before `assertAccepts` is attempted.
    const initTag = runProgram(
      'const T = 42\n=> try { let x :: T = throw #my.Boom@1 {}; => x } '
      + 'catch (e) { => e.problem.tag }');

    expect(initTag.string).toBe('my.Boom@1');

    // Shadowing `T` in a nested block or closure does not affect `x`'s type.
    const shadowed = runProgram(`
      const T = Int
      let x :: T = 1
      {
        const T = String
        x = 2
        const inner :: T = "ok"
        unused const _ = inner
      }
      const f = fn (unused T) { x = 3 }
      f(String)
      => x
    `);

    expect(shadowed.value).toBe(3n);

    // Counting predicate: `assertAccepts` is invoked at non-void declaration
    // and every non-void assignment (plain, compound, closure), and skipped
    // for `let ?x :: p` with `void` and `x = ?void`.
    const counted = runProgram(`
      let checks = 0
      class CountingInt {
        public assertAccepts(v) {
          checks += 1
          Int.assertAccepts(v)
        }
      }
      const CI = new CountingInt()
      let ?x :: CI
      const c0 = checks
      x = 10
      x += 5
      const set = fn (v) { x = v }
      set(20)
      x = ?void
      const c1 = checks
      => [c0, c1, x?]
    `);

    expect(Fval1Stringifier.stringify(counted, Fval1Stringifier.COMPACT))
      .toBe('[0,3,false]');

    // `void` predicate and non-predicate: skipped when `let ?x` holds `void`,
    // fails at assignment span when assigned a non-void value.
    const voidPredErr = errorOf('const ?T = void\nlet ?x :: T\nx = 1\n=> x?');

    expect(voidPredErr.message).toMatch(/produces `void`/);
    expect(voidPredErr.span).toEqual({ path: 'p', start: 28, length: 5 });

    const nonPredErr = errorOf('const T = 42\nlet ?x :: T\nx = 1\n=> x?');

    expect(nonPredErr.message).toMatch(/assertAccepts/);
    expect(nonPredErr.span).toEqual({ path: 'p', start: 25, length: 5 });
  });

  test('rejects `:: void`, `let` type names, own-declaration use, missing initializer, and class member `let`', () => {
    for (const src of [
      'let x :: void = 1\n=> x',
      'let ?x :: void\n=> x?',
      'let ?x :: void = void\n=> x?'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot use `void` as a declaration type.');
    }

    // Non-optional `let x :: Int` without initializer is still a syntax error.
    expect(() => FlanParser.parseProgram('let x :: Int\n=> x', 'p'))
      .toThrow(FlanSyntaxError);

    // `let` as a type name is rejected at translation time (`MutableType`).
    const mutErr = errorOf('let T = Int\nlet x :: T = 1\n=> [T, x]');

    expect(mutErr.problem?.name).toBe('MutableType');
    expect(mutErr.catalogMessage)
      .toBe('Cannot use `T` as a type: it is a `let` variable.');
    expect(mutErr.span).toEqual({ path: 'p', start: 21, length: 1 });

    // Own-declaration use in `let T :: T = 1`.
    expect(() => FlanParser.parseProgram('let T :: T = 1\n=> T', 'p'))
      .toThrow('Cannot use `T` in its own declaration.');

    // Class member `let` keeps its "not yet" syntax error.
    for (const src of [
      'class C { let x :: Int = 1 }\n=> C',
      'class C { let ?x :: Int }\n=> C',
      'class C { static let x :: Int = 1 }\n=> C',
      'class C { static let ?x :: Int }\n=> C'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot put a type on a class variable yet.');
    }
  });

  test('supports AST construction, FVAL1 round-trip, docs, `FreeVariables`, and `UnusedBindings`', () => {
    // Doc comment + `unused` + FVAL1 round-trip on typed `let` (with and
    // without `=`).
    const ast = FlanParser.parseProgram(
      '---\nCounter.\n---\nunused let ?x :: Int\n=> 1',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    const body = /** @type {Block} */ (round.body);
    const def  = /** @type {VarDef} */ (body.vars[0]);

    expect(def.mutable).toBe(true);
    expect(def.opt).toBe(true);
    expect(def.type).toBeInstanceOf(VarRef);
    expect(def.type?.name).toBe('Int');
    expect(def.doc).toBe('Counter.\n');
    expect(def.unused).toBe(true);

    // `FreeVariables` includes `T` from mutable `VarDef.type`.
    expect(FreeVariables.of(
      FlanParser.parseExpression('{ let ?x :: T; => x? }')
    )).toEqual(['T']);

    // `UnusedBindings` treats `T` as used when referenced only in `let x :: T`.
    expect(() => FlanParser.parseProgram(
      'const T = Int\nlet ?x :: T\n=> x?', 'p'
    )).not.toThrow();

    // `VarDef.of` accepts `type` on `mutable: true`, still validates `type`.
    const one = Literal.of(new FabricInt(1n));
    const ok  = VarDef.of('x', one, null, false, true, null, false,
      VarRef.of('Int'));

    expect(ok.mutable).toBe(true);
    expect(ok.type?.name).toBe('Int');
    expect(() => VarDef.of('x', one, null, false, true, null, false,
      /** @type {*} */ (one))).toThrow(FlanArgError);
  });

  test('`TypedVariable` checks writes, extends `Variable`, and keeps prior value on failure', () => {
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const one      = new FabricInt(1n);
    const two      = new FabricInt(2n);
    const str      = new FabricString('bad');
    const cell     = new TypedVariable(intClass, one, false, null);

    expect(cell).toBeInstanceOf(Variable);
    expect(cell.predicate).toBe(intClass);
    expect(cell.value).toBe(one);

    cell.setChecked(two, null);
    expect(cell.value).toBe(two);

    expect(() => cell.setChecked(str, null)).toThrow(FlanRuntimeError);
    expect(cell.value).toBe(two);

    // Non-optional rejects `null`, optional lets `null` through without
    // checking.
    expect(() => new TypedVariable(intClass, null, false, null))
      .toThrow(FlanArgError);

    const optCell = new TypedVariable(null, null, true, null);

    expect(optCell.value).toBeNull();
    optCell.setChecked(null, null);
    expect(optCell.value).toBeNull();
    expect(() => optCell.setChecked(one, null)).toThrow(FlanRuntimeError);
    expect(optCell.value).toBeNull();
  });
});
