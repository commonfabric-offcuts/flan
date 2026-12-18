import { Fval1Stringifier } from '@this/codec-fval1';
import { FabricInt, IotaFactory } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat, VatMaker } from '@this/flan-exec';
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
 * Prepares a program and returns the thrown `FlanRuntimeError`.
 *
 * @param {string} text The program text.
 * @returns {FlanRuntimeError} The error.
 */
const prepareErrorOf = (text) => {
  const vat     = new Vat(ImportSources.CORE);
  const program = FlanParser.parseProgram(text, 'p');

  try {
    vat.prepareProgram(program);
  } catch (e) {
    expect(e).toBeInstanceOf(FlanRuntimeError);
    return /** @type {FlanRuntimeError} */ (e);
  }

  throw new Error('Did not throw during prepareProgram.');
};

describe('immutable guard-name rule (`MutableGuard`)', () => {
  test.each([
    ['block `let` in arg guard',
      'fn go() { let G = Int; fn f(x :: G) => x; return f(1) }\n=> go()', 'G'],
    ['block `let` in result guard',
      'fn go() { let G = Int; fn f(x) :: G => x; return f(1) }\n=> go()', 'G'],
    ['block `let` in `const` guard',
      'fn go() { let G = Int; const x :: G = 1; return x }\n=> go()', 'G'],
    ['top-level `let` in arg guard',
      'let G = Int\nfn f(x :: G) => x\n=> f(1)', 'G'],
    ['top-level `let` in result guard',
      'let G = Int\nfn f(x) :: G => x\n=> f(1)', 'G'],
    ['top-level `let` in `const` guard',
      'let G = Int\nconst x :: G = 1\n=> x', 'G'],
    ['captured `let` in closure arg guard',
      'let G = Int\nfn make() => fn (x :: G) => x\n=> make()(1)', 'G'],
    ['captured `let` in closure result guard',
      'let G = Int\nfn make() => fn (x) :: G => x\n=> make()(1)', 'G'],
    ['captured `let` in closure `const` guard',
      'let G = Int\nfn make() => fn () { const x :: G = 1; return x }\n=> make()()', 'G'],
    ['instance `let` in method closure arg guard',
      'class C { let G = Int; public f() => fn (x :: G) => x }\n=> new C().f()(1)', 'G'],
    ['instance `let` in method closure result guard',
      'class C { let G = Int; public f() => fn (x) :: G => x }\n=> new C().f()(1)', 'G'],
    ['instance `let` in method `const` guard',
      'class C { let G = Int; public f() { const x :: G = 1; return x } }\n=> new C().f()', 'G'],
    ['instance `let` in helper closure arg guard',
      'class C { let G = Int; fn h() => fn (x :: G) => x; public f() => h() }\n=> new C().f()(1)', 'G'],
    ['instance `let` in constructor `const` guard',
      'class C { let G = Int; constructor() { const x :: G = 1; x } }\n=> new C()', 'G'],
    ['static `let` in static method arg guard',
      'class C { static let G = Int; static public f(x :: G) => x }\n=> C.f(1)', 'G'],
    ['static `let` in static method result guard',
      'class C { static let G = Int; static public f(x) :: G => x }\n=> C.f(1)', 'G'],
    ['static `let` in static method `const` guard',
      'class C { static let G = Int; static public f() { const x :: G = 1; return x } }\n=> C.f()', 'G'],
    ['static `let` in static block `const` guard',
      'class C { static let G = Int; static { const x :: G = 1; x } }\n=> C', 'G'],
    ['`#ident(...)` `let` variable',
      'let #ident("my G") = Int\nconst x :: #ident("my G") = 1\n=> x',
      '#ident("my G")']
  ])('rejects %s at translation time', (label_unused, src, refText) => {
    const err = prepareErrorOf(src);

    expect(err.problem?.name).toBe('MutableGuard');
    expect(err.catalogMessage)
      .toBe(`Cannot use \`${refText}\` as a guard: it is a \`let\` variable.`);
    expect(err.span).not.toBeNull();
  });

  test('rejects top-level `let` in `fvi` top-level programs at prepare time', () => {
    const vat = new Vat(ImportSources.CORE);
    const top = FlanParser.parseTopLevelProgram(
      'let G = Int\nfn f(x :: G) => x\nf(1)', 'p');

    let caught = null;

    try {
      vat.prepareTopLevelProgram(top);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.name)
      .toBe('MutableGuard');
    expect(/** @type {FlanRuntimeError} */ (caught).catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');
  });

  test('accepts every immutable binding kind in all guard positions', () => {
    const result = runProgram(`
      import { Int: ImportedInt } from core:base

      // Block / top-level const, optional const, and environment bindings.
      const TopT = Int
      const ?OptT = String
      fn useTop(a :: TopT, b :: OptT, c :: ImportedInt, d :: Boolean) :: TopT {
        const y :: TopT = a + c
        return d ? y : b.length
      }

      // Function statement, class statement, argument, and catch name.
      class Even {
        public assertAccepts(x) :: void {
          Int.assertAccepts(x)
          if ((x % 2) != 0) {
            throw #test.Odd@1(x)
          }
        }
      }
      fn makeChecker(T) :: Function => fn (x :: T) :: T {
        const y :: T = x
        return y
      }
      const checkInt = makeChecker(Int)
      const fromCatch = try {
        throw #test.Wrap@1 {}
      } catch (e) {
        const C = e.class
        const g = fn (x :: C) :: C { const y :: C = x; return y }
        => g(e) instanceof Error
      }

      // Catch name directly in a guard position (tested via a const check
      // skipped on void, since an Error value has no assertAccepts method).
      const catchDirect = try {
        throw #test.Wrap@1 {}
      } catch (E) {
        const ?skipped :: E = void
        => !skipped?
      }

      // Function statement name in a guard position (passes translation).
      fn fnName() :: Int => 1
      const ?fnSkipped :: fnName = void

      // Class with const instance var, static const var, helper, and
      // instance/static member classes.
      class Box {
        const IT = Int
        static const ST = String
        class Inner {
          const v
          constructor(v :: Int) {}
          public "get v"() :: Int => v
        }
        static class SInner {
          const s
          constructor(s :: String) {}
          public "get s"() :: String => s
        }
        fn helper() :: Int => 1
        static fn sHelper() :: Int => 1

        public useInstance(a, b) :: Int {
          const check = fn (x :: IT, inner :: Inner) :: IT {
            const y :: IT = x + inner.v
            const ?h :: helper = void
            return h ?? y
          }
          return check(a, b)
        }

        static public useStatic(s :: ST, inner :: SInner) :: ST {
          const y :: ST = s
          const ?h :: sHelper = void
          return h ?? \`\${y}:\${inner.s}\`
        }

        public makeInner(n :: Int) {
          const inner :: Inner = new Inner(n)
          return inner
        }
        static public makeSInner(s :: String) :: SInner => new SInner(s)
      }

      const box = new Box()
      const ev = new Even()
      const checkEven = makeChecker(ev)

      => [
        useTop(2, "hi", 3, true),
        checkInt(9),
        checkEven(4),
        fromCatch,
        catchDirect,
        !fnSkipped?,
        box.useInstance(10, box.makeInner(5)),
        Box.useStatic("a", Box.makeSInner("b"))
      ]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[5,9,4,true,true,true,15,"a:b"]');

    // Module `const` binding as a guard.
    const mod = FlanModules._testing_loadText('core', 'ok',
      'const G = Int\nexport const n :: G = 7\nexport fn f(x :: G) :: G => x\n',
      Environment.fromBindings(new Map(), new IotaFactory()));

    expect(mod.getElseNull('n')).toEqual(new FabricInt(7n));
  });

  test('respects shadowing and leaves unbound variables as `UnboundVariable`', () => {
    // Outer `let` shadowed by inner `const` is allowed.
    expect(runProgram(
      'unused let G = Int\nG = String\n=> { const G = Int; const x :: G = 3; fn f(y :: G) :: G => y; => f(x) }'
    )).toEqual(new FabricInt(3n));

    // Outer `const` shadowed by inner `let` is rejected.
    expect(prepareErrorOf(
      'unused const G = Int\n=> { let G = String; const x :: G = "a"; => [G, x] }'
    ).problem?.name).toBe('MutableGuard');

    // Outer `let G` is NOT shadowed by function's own arg `G` in `x :: G`.
    expect(prepareErrorOf(
      'let G = Int\nfn f(G, x :: G) => [G, x]\n=> f(1, 2)'
    ).problem?.name).toBe('MutableGuard');

    // Unbound variable keeps `UnboundVariable`, not `MutableGuard`.
    const vat     = new Vat(ImportSources.CORE);
    const program = FlanParser.parseProgram('fn f(x :: NoSuch) => x\n=> f(1)', 'p');

    expect(() => vat.prepareProgram(program).evaluate(vat.globalEnvironment))
      .toThrow('Unbound variable: `NoSuch`.');
  });

  test('`VatMaker.make()` reports `MutableGuard` with `span` fact', () => {
    let caught = null;

    try {
      VatMaker.STANDARD.make(
        FlanParser.parseProgram('let G = Int\nfn main(x :: G) => x', 'child'),
        new IotaFactory());
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.name)
      .toBe('MutableGuard');
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.facts.reference)
      .toBe('G');
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.facts.span)
      .toEqual({ path: 'child', start: 25, length: 1 });
  });
});
