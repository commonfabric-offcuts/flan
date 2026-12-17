import { Fval1Stringifier } from '@this/codec-fval1';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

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

describe('construction-time evaluation of argument and result types', () => {
  test('evaluates standalone function types once on construction in text order',
    () => {
      // Never-called function with a `void` arg type fails at construction.
      const argSrc = 'const ?T = void\nunused const f = fn (x :: T) => x\n=> 1';
      const argErr = errorOf(argSrc);

      expect(argErr.message).toMatch(/produces `void`/);
      expect(argErr.span).toEqual({
        path: 'p', start: argSrc.indexOf(':: T') + 3, length: 1
      });

      // Never-called function with a `void` result type fails at construction
      // (before any call or throw inside its body).
      const resSrc =
        'const ?T = void\n'
        + 'const f = fn () :: T => throw #my.Boom@1 {}\n'
        + '=> f()';
      const resErr = errorOf(resSrc);

      expect(resErr.message).toMatch(/produces `void`/);
      expect(resErr.span).toEqual({
        path: 'p', start: resSrc.indexOf(':: T') + 3, length: 1
      });

      // Text order within a function: arg types left to right, then result.
      const orderSrc1 =
        'const ?A = void\nconst ?B = void\n'
        + 'unused fn f(x :: A, y :: B) :: Missing => [x, y]\n=> 1';
      const orderErr1 = errorOf(orderSrc1);

      expect(orderErr1.span).toEqual({
        path: 'p', start: orderSrc1.indexOf(':: A') + 3, length: 1
      });

      const orderSrc2 =
        'const A = Int\nconst ?B = void\n'
        + 'unused fn f(x :: A, y :: B) :: Missing => [x, y]\n=> 1';
      const orderErr2 = errorOf(orderSrc2);

      expect(orderErr2.span).toEqual({
        path: 'p', start: orderSrc2.indexOf(':: B') + 3, length: 1
      });

      const orderSrc3 =
        'const A = Int\nconst B = Int\n'
        + 'unused fn f(x :: A, y :: B) :: Missing => [x, y]\n=> 1';
      const orderErr3 = errorOf(orderSrc3);

      expect(orderErr3.problem?.name).toBe('UnboundVariable');
      expect(orderErr3.span).toEqual({
        path: 'p', start: orderSrc3.indexOf('Missing'), length: 7
      });

      // Closures made in a loop each evaluate their own types on construction.
      const loopOk = runProgram(`
        let fns = []
        let i = 0
        while (i < 2) {
          const T = (i == 0) ? Int : String
          const f = fn (x :: T) :: T => x
          fns = fns.append(f)
          i += 1
        }
        => [
          fns[0](42),
          fns[1]("hi"),
          try { => fns[0]("no") } catch (e) { => e.problem.tag },
          try { => fns[1](99) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(loopOk, Fval1Stringifier.COMPACT)).toBe(
        '[42,"hi",@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');

      // In a loop, iteration 1 fails at closure construction without calling f.
      const loopFail = runProgram(`
        let made = 0
        let i = 0
        const tag = try {
          while (i < 2) {
            const ?T = if (i == 0) { => Int } else { => ?void }
            unused const f = fn (x :: T) => x
            made += 1
            i += 1
          }
          => @ok
        } catch (e) {
          => e.problem.tag
        }
        => [made, tag]
      `);

      expect(Fval1Stringifier.stringify(loopFail, Fval1Stringifier.COMPACT))
        .toBe('[1,@core.problem.VoidUsed@1]');

      // Outside a run, no forward references to a later `const` or split class.
      for (const src of [
        'unused const f = fn (x :: T) => x\nunused const T = Int\n=> 1',
        'unused fn f(x :: T) => x\nunused const T = Int\n=> 1',
        'unused fn f(x :: C) => x\nunused const k = 1\nunused class C {}\n=> 1'
      ]) {
        const err = errorOf(src);

        expect(err.problem?.name).toBe('UnboundVariable');
      }
    });

  test('resolves runs once settled, before static initialization, in text order',
    () => {
      // Function-only run sees later functions in the same run.
      expect(runProgram(`
        fn f(?x :: g) => x?
        fn g() => 1
        => f()
      `).value).toBe(false);

      // Mutually recursive classes and functions in the same run.
      const mutual = runProgram(`
        fn tagA(a :: A) :: B => a.makeB()
        class A {
          const n
          constructor(n :: Int) {}
          public makeB() :: B => new B(this)
          public "get n"() => n
        }
        class B {
          const owner
          constructor(owner :: A) {}
          public value() :: Int => owner.n
        }
        const a = new A(7)
        const b = tagA(a)
        => [
          b.value(),
          try { => tagA(1) } catch (e) { => e.problem.tag },
          try { => new B(1) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(mutual, Fval1Stringifier.COMPACT)).toBe(
        '[7,@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');

      // Run text order: earlier definition's type error fires first.
      const runOrder1 =
        'unused fn f(x :: Missing1) => x\n'
        + 'unused class C { public m(x :: Missing2) => x }\n=> 1';

      expect(errorOf(runOrder1).span).toEqual({
        path: 'p', start: runOrder1.indexOf('Missing1'), length: 8
      });

      const runOrder2 =
        'unused class C { public m(x :: Missing1) => x }\n'
        + 'unused fn f(x :: Missing2) => x\n=> 1';

      expect(errorOf(runOrder2).span).toEqual({
        path: 'p', start: runOrder2.indexOf('Missing1'), length: 8
      });

      // Run-level types resolve BEFORE any class's static initialization runs.
      const beforeStatic = runProgram(`
        let log = []
        fn note(x) { log = log.append(x); => x }
        const tag = try {
          {
            unused class A {
              unused static const K = note(@a)
            }
            unused class B {
              public m(x :: Missing) => x
            }
          }
          => @ok
        } catch (e) {
          => e.problem.tag
        }
        => [tag, log.size]
      `);

      expect(Fval1Stringifier.stringify(beforeStatic, Fval1Stringifier.COMPACT))
        .toBe('[@core.problem.UnboundVariable@1,0]');

      // Early call from `extends` before the run settles resolves on demand:
      // naming an unsettled sibling throws `DefinitionNotEvaluated`.
      const earlyPendingSrc =
        'fn make(unused x :: B) => Object\n'
        + 'unused class A extends make(1) {}\n'
        + 'class B {}\n=> 1';
      const earlyPendingErr = errorOf(earlyPendingSrc);

      expect(earlyPendingErr.problem?.name).toBe('DefinitionNotEvaluated');
      expect(earlyPendingErr.span).toEqual({
        path: 'p', start: earlyPendingSrc.indexOf(':: B') + 3, length: 1
      });

      // Same for a zero-arg function with a result type naming a pending class.
      const earlyResSrc =
        'fn make() :: B => Object\n'
        + 'unused class A extends make() {}\n'
        + 'class B {}\n=> 1';
      const earlyResErr = errorOf(earlyResSrc);

      expect(earlyResErr.problem?.name).toBe('DefinitionNotEvaluated');
      expect(earlyResErr.span).toEqual({
        path: 'p', start: earlyResSrc.indexOf(':: B') + 3, length: 1
      });

      // Early call naming an already-settled sibling succeeds.
      expect(runProgram(`
        class Early {}
        fn make(unused x :: Early) => Object
        class A extends make(new Early()) {}
        => new A().class.name
      `).string).toBe('A');

      // If `extends` catches `DefinitionNotEvaluated`, Pass 2 still settles
      // `make`'s type once `B` is bound, so calling `make` later works.
      expect(runProgram(`
        fn make(unused x :: B) => Object
        unused class A extends (try { => make(1) } catch (unused e) { => Object }) {}
        class B {}
        => make(new B()) == Object
      `).value).toBe(true);
    });

  test('enforces B′ rules for class methods, helpers, and static members',
    () => {
      // Class expression naming itself in method and static method types.
      expect(runProgram(`
        const C = (class Self {
          public id(x :: Self) :: Self => x
          static public wrap(x :: Self) :: Self => x
        })
        const c = new C()
        => (c.id(c) == c) && (C.wrap(c) == c)
      `).value).toBe(true);

      // Fixed order within a class: instanceConstructor, instanceMethods,
      // instanceFuncs, staticMethods, staticFuncs.
      const classOrderSrc =
        'unused class C {\n'
        + '  unused static fn sf(x :: M5) => x\n'
        + '  static public sm(x :: M4) => x\n'
        + '  unused fn ih(x :: M3) => x\n'
        + '  public im(x :: M2) => x\n'
        + '  constructor(unused x :: M1) {}\n'
        + '}\n=> 1';

      expect(errorOf(classOrderSrc).span).toEqual({
        path: 'p', start: classOrderSrc.indexOf('M1'), length: 2
      });

      const classOrder2 = classOrderSrc.replace('M1', 'Int');

      expect(errorOf(classOrder2).span).toEqual({
        path: 'p', start: classOrder2.indexOf('M2'), length: 2
      });

      const classOrder3 = classOrder2.replace('M2', 'Int');

      expect(errorOf(classOrder3).span).toEqual({
        path: 'p', start: classOrder3.indexOf('M3'), length: 2
      });

      const classOrder4 = classOrder3.replace('M3', 'Int');

      expect(errorOf(classOrder4).span).toEqual({
        path: 'p', start: classOrder4.indexOf('M4'), length: 2
      });

      const classOrder5 = classOrder4.replace('M4', 'Int');

      expect(errorOf(classOrder5).span).toEqual({
        path: 'p', start: classOrder5.indexOf('M5'), length: 2
      });

      // Instance variables, member classes, and helper functions are rejected
      // in method and helper types (C1, C2, C3, C7, `let`, even with outer T).
      /** @type {ReadonlyArray<[string, RegExp]>} */
      const badInstanceTypes = [
        ['class C1 { const T = Int; public f(x :: T) :: T => x; public g() => T }\n=> C1',
          /Cannot use instance variable `T` in a method's type\./],
        ['const T = String\nclass C1o { const T = Int; public f(x :: T) => x; public g() => T }\n=> C1o',
          /Cannot use instance variable `T` in a method's type\./],
        ['class C2 { const T; constructor(T) {}; public f(x :: T) => x; public g() => T }\n=> C2',
          /Cannot use instance variable `T` in a method's type\./],
        ['class C3 { class Inner {}; public id(x :: Inner) => x; public m() => Inner }\n=> C3',
          /Cannot use member class `Inner` in a method's type\./],
        ['class C3r { class Inner {}; public make() :: Inner => new Inner() }\n=> C3r',
          /Cannot use member class `Inner` in a method's type\./],
        ['class C7 { const T = Int; fn h(x :: T) :: T => x; public g() => [T, h(1)] }\n=> C7',
          /Cannot use instance variable `T` in a helper function's type\./],
        ['class C7m { class Inner {}; fn h(x :: Inner) => x; public g() => [Inner, h(new Inner())] }\n=> C7m',
          /Cannot use member class `Inner` in a helper function's type\./],
        ['class C7h { fn g() => 1; public f(x :: g) => [x, g()] }\n=> C7h',
          /Cannot use helper function `g` in a method's type\./],
        ['class C7l { let T = Int; public f(x :: T) => x; public g() => T }\n=> C7l',
          /Cannot use instance variable `T` in a method's type\./]
      ];

      for (const [src, pattern] of badInstanceTypes) {
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(pattern);
      }

      // Static `const` and `static class` ARE allowed on static methods and
      // static helpers (C4, C5, C6), evaluated per class part at the end of
      // the static declaration phase just before the static block.
      const staticsOk = runProgram(`
        class C4 {
          static const T = Int
          static public f(x :: T) :: T => x
        }
        class C5 {
          static class Inner {}
          static const K
          static { K = 1 }
          static public make() :: Inner => new Inner()
          static public take(x :: Inner) :: Inner => x
          static public k() => K
        }
        class Sub5 extends C5 {}
        class C6 {
          static const T = Int
          static fn h(x :: T) :: T => x
          static const V = 5
          static { unused const r = h(V) }
          static public ok() => V
        }
        class EmptyCtorStatic {
          static fn h() => 1
          static public f(?x :: h) => [x?, h()]
        }
        const baseInner = C5.make()
        const subInner  = Sub5.make()
        => [
          C4.f(4),
          try { => C4.f("no") } catch (e) { => e.problem.tag },
          C5.take(baseInner) == baseInner,
          Sub5.take(subInner) == subInner,
          try { => C5.take(subInner) } catch (e) { => e.problem.tag },
          try { => Sub5.take(baseInner) } catch (e) { => e.problem.tag },
          C6.ok(),
          EmptyCtorStatic.f()
        ]
      `);

      expect(Fval1Stringifier.stringify(staticsOk, Fval1Stringifier.COMPACT))
        .toBe('[4,@core.problem.NotAccepted@1,true,true,'
          + '@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,5,'
          + '[false,1]]');

      // Static-member-scoped types evaluate AFTER all static initializers and
      // BEFORE the static block runs.
      const staticPhaseOrder = runProgram(`
        let log = []
        fn note(x) { log = log.append(x); => x }
        const tag = try {
          unused const c = (class D {
            static const a = note(1)
            static const ?T = void
            static const b = note(2)
            static public f(x :: T) => x
            static { note(3) }
            static public all() => [a, b]
          })
          => @ok
        } catch (e) {
          => e.problem.tag
        }
        => [tag, log]
      `);

      expect(Fval1Stringifier.stringify(staticPhaseOrder,
        Fval1Stringifier.COMPACT)).toBe('[@core.problem.VoidUsed@1,[1,2]]');

      // A static `const` assigned only in the static block cannot be used as
      // a static method or static helper type.
      for (const src of [
        'class C { static const T; static { T = Int }; static public f(x :: T) => x }\n=> C',
        'class C { static const T; static { T = Int }; static fn h() :: T => 1; static public g() => h() }\n=> C'
      ]) {
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
        expect(() => FlanParser.parseProgram(src, 'p'))
          .toThrow(/Cannot use static variable `T` before it is assigned\./);
      }

      // A `static let` used as a static method type is `MutableType`.
      const letErr = errorOf(
        'class C { static let T = Int; static public f(x :: T) => [T, x] }\n=> C');

      expect(letErr.problem?.name).toBe('MutableType');

      // Member class made in an outer class's constructor sees earlier outer
      // instance variables as outer bindings, and rejects later or
      // constructor-assigned ones.
      expect(runProgram(`
        class Outer {
          const T = Int
          class Inner {
            public f(x :: T) :: T => x
          }
          public run() => new Inner().f(9)
        }
        => new Outer().run()
      `).value).toBe(9n);

      expect(() => FlanParser.parseProgram(
        'class Outer { class Inner { public f(x :: T) => x }; const T = Int; public g() => [Inner, T] }\n=> Outer',
        'p')).toThrow(/Cannot use instance variable `T` before it is assigned\./);

      expect(() => FlanParser.parseProgram(
        'class Outer { const T; constructor(T) {}; class Inner { public f(x :: T) => x }; public g() => [Inner, T] }\n=> Outer',
        'p')).toThrow(
        /Cannot use instance variable `T` as member class `Inner` is made: only the constructor assigns it\./);
    });
});
