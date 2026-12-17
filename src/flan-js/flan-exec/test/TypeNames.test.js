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

describe('immutable type-name rule (`MutableType`)', () => {
  test.each([
    ['block `let` in arg type',
      'fn go() { let T = Int; fn f(x :: T) => x; => f(1) }\n=> go()', 'T'],
    ['block `let` in result type',
      'fn go() { let T = Int; fn f(x) :: T => x; => f(1) }\n=> go()', 'T'],
    ['block `let` in `const` type',
      'fn go() { let T = Int; const x :: T = 1; => x }\n=> go()', 'T'],
    ['top-level `let` in arg type',
      'let T = Int\nfn f(x :: T) => x\n=> f(1)', 'T'],
    ['top-level `let` in result type',
      'let T = Int\nfn f(x) :: T => x\n=> f(1)', 'T'],
    ['top-level `let` in `const` type',
      'let T = Int\nconst x :: T = 1\n=> x', 'T'],
    ['captured `let` in closure arg type',
      'let T = Int\nfn make() => fn (x :: T) => x\n=> make()(1)', 'T'],
    ['captured `let` in closure result type',
      'let T = Int\nfn make() => fn (x) :: T => x\n=> make()(1)', 'T'],
    ['captured `let` in closure `const` type',
      'let T = Int\nfn make() => fn () { const x :: T = 1; => x }\n=> make()()', 'T'],
    ['instance `let` in method closure arg type',
      'class C { let T = Int; public f() => fn (x :: T) => x }\n=> new C().f()(1)', 'T'],
    ['instance `let` in method closure result type',
      'class C { let T = Int; public f() => fn (x) :: T => x }\n=> new C().f()(1)', 'T'],
    ['instance `let` in method `const` type',
      'class C { let T = Int; public f() { const x :: T = 1; => x } }\n=> new C().f()', 'T'],
    ['instance `let` in helper closure arg type',
      'class C { let T = Int; fn h() => fn (x :: T) => x; public f() => h() }\n=> new C().f()(1)', 'T'],
    ['instance `let` in constructor `const` type',
      'class C { let T = Int; constructor() { const x :: T = 1; x } }\n=> new C()', 'T'],
    ['static `let` in static method arg type',
      'class C { static let T = Int; static public f(x :: T) => x }\n=> C.f(1)', 'T'],
    ['static `let` in static method result type',
      'class C { static let T = Int; static public f(x) :: T => x }\n=> C.f(1)', 'T'],
    ['static `let` in static method `const` type',
      'class C { static let T = Int; static public f() { const x :: T = 1; => x } }\n=> C.f()', 'T'],
    ['static `let` in static block `const` type',
      'class C { static let T = Int; static { const x :: T = 1; x } }\n=> C', 'T'],
    ['`#ident(...)` `let` variable',
      'let #ident("my T") = Int\nconst x :: #ident("my T") = 1\n=> x',
      '#ident("my T")']
  ])('rejects %s at translation time', (label_unused, src, refText) => {
    const err = prepareErrorOf(src);

    expect(err.problem?.name).toBe('MutableType');
    expect(err.catalogMessage)
      .toBe(`Cannot use \`${refText}\` as a type: it is a \`let\` variable.`);
    expect(err.span).not.toBeNull();
  });

  test('rejects top-level `let` in `fvi` top-level programs at prepare time', () => {
    const vat = new Vat(ImportSources.CORE);
    const top = FlanParser.parseTopLevelProgram(
      'let T = Int\nfn f(x :: T) => x\nf(1)', 'p');

    let caught = null;

    try {
      vat.prepareTopLevelProgram(top);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.name)
      .toBe('MutableType');
    expect(/** @type {FlanRuntimeError} */ (caught).catalogMessage)
      .toBe('Cannot use `T` as a type: it is a `let` variable.');
  });

  test('accepts every immutable binding kind in all three type positions', () => {
    const result = runProgram(`
      import { Int: ImportedInt } from core:base

      // Block / top-level const, optional const, and environment bindings.
      const TopT = Int
      const ?OptT = String
      fn useTop(a :: TopT, b :: OptT, c :: ImportedInt, d :: Boolean) :: TopT {
        const y :: TopT = a + c
        => d ? y : b.length
      }

      // Function statement, class statement, argument, and catch name.
      class Even {
        public assertAccepts(x) {
          Int.assertAccepts(x)
          if ((x % 2) != 0) {
            throw #test.Odd@1(x)
          }
        }
      }
      fn makeChecker(T) => fn (x :: T) :: T {
        const y :: T = x
        => y
      }
      const checkInt = makeChecker(Int)
      const fromCatch = try {
        throw #test.Wrap@1 {}
      } catch (e) {
        const C = e.class
        const g = fn (x :: C) :: C { const y :: C = x; => y }
        => g(e) instanceof Error
      }

      // Catch name directly in a type position (tested via a const check
      // skipped on void, since an Error value has no assertAccepts method).
      const catchDirect = try {
        throw #test.Wrap@1 {}
      } catch (E) {
        const ?skipped :: E = void
        => !skipped?
      }

      // Function statement name in a type position (passes translation).
      fn fnName() => 1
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
        fn helper() => 1
        static fn sHelper() => 1

        public useInstance(a, b) {
          const check = fn (x :: IT, inner :: Inner) :: IT {
            const y :: IT = x + inner.v
            const ?h :: helper = void
            => h ?? y
          }
          => check(a, b)
        }

        static public useStatic(s :: ST, inner :: SInner) :: ST {
          const y :: ST = s
          const ?h :: sHelper = void
          => h ?? \`\${y}:\${inner.s}\`
        }

        public makeInner(n :: Int) {
          const inner :: Inner = new Inner(n)
          => inner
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

    // Module `const` binding as a type.
    const mod = FlanModules._testing_loadText('core', 'ok',
      'const T = Int\nexport const n :: T = 7\nexport fn f(x :: T) :: T => x\n',
      Environment.fromBindings(new Map(), new IotaFactory()));

    expect(mod.getElseNull('n')).toEqual(new FabricInt(7n));
  });

  test('respects shadowing and leaves unbound variables as `UnboundVariable`', () => {
    // Outer `let` shadowed by inner `const` is allowed.
    expect(runProgram(
      'unused let T = Int\nT = String\n=> { const T = Int; const x :: T = 3; fn f(y :: T) :: T => y; => f(x) }'
    )).toEqual(new FabricInt(3n));

    // Outer `const` shadowed by inner `let` is rejected.
    expect(prepareErrorOf(
      'unused const T = Int\n=> { let T = String; const x :: T = "a"; => [T, x] }'
    ).problem?.name).toBe('MutableType');

    // Outer `let T` is NOT shadowed by function's own arg `T` in `x :: T`.
    expect(prepareErrorOf(
      'let T = Int\nfn f(T, x :: T) => [T, x]\n=> f(1, 2)'
    ).problem?.name).toBe('MutableType');

    // Unbound variable keeps `UnboundVariable`, not `MutableType`.
    const vat     = new Vat(ImportSources.CORE);
    const program = FlanParser.parseProgram('fn f(x :: NoSuch) => x\n=> f(1)', 'p');

    expect(() => vat.prepareProgram(program).evaluate(vat.globalEnvironment))
      .toThrow('Unbound variable: `NoSuch`.');
  });

  test('`VatMaker.make()` reports `MutableType` with `span` fact', () => {
    let caught = null;

    try {
      VatMaker.STANDARD.make(
        FlanParser.parseProgram('let T = Int\nfn main(x :: T) => x', 'child'),
        new IotaFactory());
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.name)
      .toBe('MutableType');
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.facts.reference)
      .toBe('T');
    expect(/** @type {FlanRuntimeError} */ (caught).problem?.facts.span)
      .toEqual({ path: 'child', start: 25, length: 1 });
  });
});
