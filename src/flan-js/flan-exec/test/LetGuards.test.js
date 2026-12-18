import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricClass, FabricInt, FabricString } from '@this/data-model';
import {
  FlanArgError, FlanInternalError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Cell } from '#p/Cell';
import { GuardedCell } from '#p/GuardedCell';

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

describe('`let` guards', () => {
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

    // Declaration failure is located at the guard's span.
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

  test('supports `unused`, `#ident(...)`, and contextual words as guard names', () => {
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

  test('checks every compound assignment against the declared guard', () => {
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

    // Compound assignment rejected when the new value fails the guard,
    // leaving the old value intact and pointing at the compound assignment.
    const guardDef = `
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

    const res = runProgram(`
      ${guardDef}
      let n :: Positive = 5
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

    // Class guard rejecting a compound assignment whose operator produces
    // a value of another class.
    const clsErr = errorOf(
      'class N { public "op +"(unused y) :: String => "nope" }\nlet x :: N = new N()\nx += 1\n=> x');

    expect(clsErr.message).toBe(
      'p@77+6: The value must be accepted by `N`; got a value of class `String`.');
    expect(clsErr.span).toEqual({ path: 'p', start: 77, length: 6 });
  });

  test('supports `let ?x :: G` with and without initializer and optional assignment', () => {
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
    // (`guardedCaptureCell`), plus nested closure.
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

    // Multiple closures created from the same function with different `G`
    // arguments each keep their own captured guard.
    const perCall = runProgram(`
      fn makeBox(G, init) :: Record {
        let x :: G = init
        return {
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

  test('evaluates the guard once just before the initializer and ignores inner shadowing', () => {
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

    // A `const G = 42` evaluates cleanly before the initializer, so an
    // initializer error fires before `assertAccepts` is attempted.
    const initTag = runProgram(
      'const G = 42\n=> try { let x :: G = throw #my.Boom@1 {}; => x } '
      + 'catch (e) { => e.problem.tag }');

    expect(initTag.string).toBe('my.Boom@1');

    // Shadowing `G` in a nested block or closure does not affect `x`'s guard.
    const shadowed = runProgram(`
      const G = Int
      let x :: G = 1
      {
        const G = String
        x = 2
        const inner :: G = "ok"
        unused const _ = inner
      }
      const f = fn (unused G) { x = 3 }
      f(String)
      => x
    `);

    expect(shadowed.value).toBe(3n);

    // Counting guard: `assertAccepts` is invoked at non-void declaration
    // and every non-void assignment (plain, compound, closure), and skipped
    // for `let ?x :: p` with `void` and `x = ?void`.
    const counted = runProgram(`
      let checks = 0
      class CountingInt {
        public assertAccepts(v) :: void {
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

    // `void` guard fails immediately at the declaration (even on `let ?x :: G`
    // and before the initializer runs). A non-guard value (`42`) is caught
    // only when a non-`void` value is first checked.
    const voidGuardErr = errorOf('const ?G = void\nlet ?x :: G\n=> x?');

    expect(voidGuardErr.message).toMatch(/produces `void`/);
    expect(voidGuardErr.span).toEqual({ path: 'p', start: 26, length: 1 });

    const voidBeforeInit = errorOf(
      'const ?G = void\nlet x :: G = throw #my.Boom@1 {}\n=> x');

    expect(voidBeforeInit.message).toMatch(/produces `void`/);
    expect(voidBeforeInit.span).toEqual({ path: 'p', start: 25, length: 1 });

    expect(runProgram('const G = 42\nlet ?x :: G\n=> x?').value).toBe(false);

    const nonGuardErr = errorOf('const G = 42\nlet ?x :: G\nx = 1\n=> x?');

    expect(nonGuardErr.message).toMatch(/assertAccepts/);
    expect(nonGuardErr.span).toEqual({ path: 'p', start: 25, length: 5 });
  });

  test('rejects `:: void`, `let` guard names, own-declaration use, and missing initializer', () => {
    for (const src of [
      'let x :: void = 1\n=> x',
      'let ?x :: void\n=> x?',
      'let ?x :: void = void\n=> x?'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot use `void` as a declaration guard.');
    }

    // Non-optional `let x :: Int` without initializer is still a syntax error.
    expect(() => FlanParser.parseProgram('let x :: Int\n=> x', 'p'))
      .toThrow(FlanSyntaxError);

    // `let` as a guard name is rejected at translation time (`MutableGuard`).
    const mutErr = errorOf('let G = Int\nlet x :: G = 1\n=> [G, x]');

    expect(mutErr.problem?.name).toBe('MutableGuard');
    expect(mutErr.catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');
    expect(mutErr.span).toEqual({ path: 'p', start: 21, length: 1 });

    // Own-declaration use in `let G :: G = 1`.
    expect(() => FlanParser.parseProgram('let G :: G = 1\n=> G', 'p'))
      .toThrow('Cannot use `G` in its own declaration.');
  });

  test('supports AST construction, FVAL1 round-trip, docs, `FreeVariables`, and `UnusedBindings`', () => {
    // Doc comment + `unused` + FVAL1 round-trip on guarded `let` (with and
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
    expect(def.guard).toBeInstanceOf(VarRef);
    expect(def.guard?.name).toBe('Int');
    expect(def.doc).toBe('Counter.\n');
    expect(def.unused).toBe(true);

    // `FreeVariables` includes `G` from mutable `VarDef.guard`.
    expect(FreeVariables.of(
      FlanParser.parseExpression('{ let ?x :: G; => x? }')
    )).toEqual(['G']);

    // `UnusedBindings` treats `G` as used when referenced only in `let x :: G`.
    expect(() => FlanParser.parseProgram(
      'const G = Int\nlet ?x :: G\n=> x?', 'p'
    )).not.toThrow();

    // `VarDef.of` accepts `guard` on `mutable: true`, still validates `guard`.
    const one = Literal.of(new FabricInt(1n));
    const ok  = VarDef.of('x', one, null, false, true, null, false,
      VarRef.of('Int'));

    expect(ok.mutable).toBe(true);
    expect(ok.guard?.name).toBe('Int');
    expect(() => VarDef.of('x', one, null, false, true, null, false,
      /** @type {*} */ (one))).toThrow(FlanArgError);
  });

  test('checks writes from class methods, static blocks, loops, try/catch/finally, deep closures, and hand-built ASTs', () => {
    // Assignment from a class method and a static block.
    const fromClass = runProgram(`
      let x :: Int = 1
      class C {
        static { x = 2 }
        public bump(v) :: void { x = v }
      }
      const c = new C()
      const afterStatic = x
      c.bump(3)
      const err = try { c.bump("no"); => @ok } catch (e) { => e.problem.tag }
      => [afterStatic, x, err]
    `);

    expect(Fval1Stringifier.stringify(fromClass, Fval1Stringifier.COMPACT))
      .toBe('[2,3,@core.problem.NotAccepted@1]');

    const staticFail = errorOf(
      'let x :: Int = 1\nclass C { static { x = "no" } }\n=> [C, x]');

    expect(staticFail.message).toBe(
      'p@36+8: The value must be accepted by `Int`; got a value of class `String`.');

    // Guarded `let` declared in a loop body and captured: a fresh cell (with
    // its own guard) per iteration.
    const perIter = runProgram(`
      const guards = [Int, String]
      const inits = [1, "a"]
      let setters = []
      let getters = []
      let i = 0
      while (i < 2) {
        const G = guards[i]
        let x :: G = inits[i]
        setters = setters.concat([fn (v) { x = v }])
        getters = getters.concat([fn () => x])
        i += 1
      }
      setters[0](10)
      setters[1]("b")
      const e0 = try { setters[0]("bad"); => @ok } catch (e) { => e.problem.tag }
      const e1 = try { setters[1](99); => @ok } catch (e) { => e.problem.tag }
      => [getters[0](), getters[1](), e0, e1]
    `);

    expect(Fval1Stringifier.stringify(perIter, Fval1Stringifier.COMPACT))
      .toBe('[10,"b",@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');

    // Writes in `try`, `catch`, and `finally`.
    const inTry = runProgram(`
      let x :: Int = 1
      try {
        x = 2
        x = "bad"
      } catch (unused e) {
        x = 3
      } finally {
        x += 4
      }
      => x
    `);

    expect(inTry.value).toBe(7n);

    const finallyErr = errorOf(
      'let x :: Int = 1\ntry { x = 2 } finally { x = "no" }\n=> x');

    expect(finallyErr.problem?.name).toBe('NotAccepted');

    // Closure three levels deep failing its check.
    const deep = errorOf(
      'let x :: Int = 1\nconst f = fn () => fn () => fn (v) { x = v }\n'
      + 'f()()("no")\n=> x');

    expect(deep.message).toBe(
      'p@54+5: The value must be accepted by `Int`; got a value of class `String`.');

    // `let ?x :: Int; x += 1` fails on `void` left operand.
    const voidCompound = errorOf('let ?x :: Int\nx += 1\n=> x?');

    expect(voidCompound.problem?.name).toBe('VoidUsed');

    // Hand-written `VarSet` with `opt: true` on a guarded non-optional `let`.
    const vat = new Vat(ImportSources.CORE);
    const runAst = (fval) => {
      const prog = FlanAst.programFromValue(Fval1Parser.parseOne(fval));

      return vat.prepareProgram(prog).evaluateElseNull(vat.globalEnvironment);
    };
    const astBase = (expr) =>
      '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { '
      + 'vars: [#core.flan.ast.VarDef@1 { name: @x, '
      + 'guard: #core.flan.ast.VarRef@1 { name: @Int }, '
      + 'expr: #core.flan.ast.Literal@1 { value: 1 }, mutable: true }], '
      + `statements: [#core.flan.ast.VarSet@1 { name: @x, expr: ${expr}, `
      + 'opt: true }], result: #core.flan.ast.VarRef@1 { name: @x } } }';

    expect(/** @type {FabricInt} */ (
      runAst(astBase('#core.flan.ast.Literal@1 { value: 9 }'))).value)
      .toBe(9n);
    expect(() => runAst(astBase('#core.flan.ast.Block@1 { statements: [] }')))
      .toThrow(/variable not declared with `\?`/);
    expect(() => runAst(astBase('#core.flan.ast.Literal@1 { value: "no" }')))
      .toThrow(/The value must be accepted by `Int`/);
  });

  test('`GuardedCell` checks writes, is distinct from `Cell`, seals `value`, and keeps prior value on failure', () => {
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const one      = new FabricInt(1n);
    const two      = new FabricInt(2n);
    const str      = new FabricString('bad');
    const cell     = GuardedCell.of(intClass, one, false, null);

    expect(cell).not.toBeInstanceOf(Cell);
    expect(cell.guard).toBe(intClass);
    expect(cell.value).toBe(one);

    // Direct unchecked write via `value` setter is rejected.
    expect(() => { cell.value = two; }).toThrow(FlanInternalError);
    expect(cell.value).toBe(one);

    cell.setChecked(two, null);
    expect(cell.value).toBe(two);

    expect(() => cell.setChecked(str, null)).toThrow(FlanRuntimeError);
    expect(cell.value).toBe(two);

    // Rejects `null` guard; non-optional rejects `null` value; optional
    // lets `null` through without checking.
    expect(() => GuardedCell.of(/** @type {*} */ (null), null, true, null))
      .toThrow(FlanArgError);
    expect(() => GuardedCell.of(intClass, null, false, null))
      .toThrow(FlanArgError);

    const optCell = GuardedCell.of(intClass, null, true, null);

    expect(optCell.value).toBeNull();
    optCell.setChecked(null, null);
    expect(optCell.value).toBeNull();
    optCell.setChecked(one, null);
    expect(optCell.value).toBe(one);
    optCell.setChecked(null, null);
    expect(optCell.value).toBeNull();
  });
});
