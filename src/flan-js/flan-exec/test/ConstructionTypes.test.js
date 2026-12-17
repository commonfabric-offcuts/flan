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
  test('evaluates standalone function argument and result types on construction',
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
    });

  test('evaluates function argument types in declaration order before result',
    () => {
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
    });

  test('evaluates closure types on each loop iteration', () => {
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

    // Iteration 1 fails at closure construction without calling `f`.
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
  });

  test('rejects forward type references outside a run', () => {
    for (const src of [
      'unused const f = fn (x :: T) => x\nunused const T = Int\n=> 1',
      'unused fn f(x :: T) => x\nunused const T = Int\n=> 1',
      'unused fn f(x :: C) => x\nunused const k = 1\nunused class C {}\n=> 1'
    ]) {
      const err = errorOf(src);

      expect(err.problem?.name).toBe('UnboundVariable');
    }
  });

  test('resolves mutually recursive runs of functions and classes once settled',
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
    });

  test('resolves run-level types in text order before static initialization',
    () => {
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
    });

  test('resolves run function types on demand when called early from extends',
    () => {
      // Naming an unsettled sibling throws `DefinitionNotEvaluated`.
      const earlyPendingSrc =
        'fn make(unused x :: B) => Object\n'
        + 'unused class A extends make(1) {}\n'
        + 'class B {}\n=> 1';
      const earlyPendingErr = errorOf(earlyPendingSrc);

      expect(earlyPendingErr.problem?.name).toBe('DefinitionNotEvaluated');
      expect(earlyPendingErr.span).toEqual({
        path: 'p', start: earlyPendingSrc.indexOf(':: B') + 3, length: 1
      });

      // Zero-arg function with a result type naming a pending class.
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
      // `make`'s type once `B` is bound.
      expect(runProgram(`
        fn make(unused x :: B) => Object
        unused class A extends (try { => make(1) } catch (unused e) { => Object }) {}
        class B {}
        => make(new B()) == Object
      `).value).toBe(true);
    });

  test('resolves run class types on demand when called early from extends',
    () => {
      // Constructor called from a later sibling's `extends` (`e3`).
      expect(runProgram(`
        class K {}
        const k = new K()
        fn pick(unused x) => Object
        {
          class A {
            constructor(unused x :: K) {}
          }
          unused class B extends pick(new A(k)) {}
        }
        => 1
      `).value).toBe(1n);

      // Helper function called via a method from a sibling's `extends` (`e4`).
      expect(runProgram(`
        class K {}
        const k = new K()
        fn pick(unused x) => Object
        {
          class A {
            fn h(x :: K) => x
            public m(x) => h(x)
          }
          unused class B extends pick((new A()).m(k)) {}
        }
        => 1
      `).value).toBe(1n);

      // Method result type checked during a sibling's `extends` (`e5`).
      const e5Tag = runProgram(`
        class K {}
        fn pick(unused x) => Object
        => try {
          {
            class A {
              public m(x) :: K => x
            }
            unused class B extends pick((new A()).m(1)) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
      `);

      expect(Fval1Stringifier.stringify(e5Tag, Fval1Stringifier.COMPACT))
        .toBe('@core.problem.NotAccepted@1');

      // Method called from a sibling's `extends` and after (`c2`, `c3`).
      expect(runProgram(`
        class K {}
        const k = new K()
        let made = null
        fn keep(x) { made = x; => Object }
        fn use(x) => x.m(k)
        {
          class A {
            public m(x :: K) => x
          }
          unused class B extends keep(new A()) {}
          unused class C extends (use(new A()) == k ? Object : Object) {}
        }
        => made.m(k) == k
      `).value).toBe(true);

      // Early constructor call naming a still-unsettled sibling throws
      // `DefinitionNotEvaluated`; if caught, Pass 2 still settles the class.
      expect(runProgram(`
        fn pick(unused x) => Object
        class A {
          constructor(unused x :: C) {}
        }
        unused class B extends (try { => pick(new A(1)) } catch (unused e) { => Object }) {}
        class C {}
        => (new A(new C())) instanceof A
      `).value).toBe(true);
    });

  test('keeps unresolved types safe when a run throws after leaking a definition',
    () => {
      // Pass 2 fails on `f(x :: T)` after `extends` leaked `f` (`c1`).
      const c1 = runProgram(`
        let g = null
        fn leak(h) { g = h; => Object }
        const ?T = void
        const r = try {
          {
            fn f(x :: T) => x
            unused class A extends leak(f) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        => [r, try { => g(1) } catch (e) { => [e.problem.tag] }]
      `);

      expect(Fval1Stringifier.stringify(c1, Fval1Stringifier.COMPACT)).toBe(
        '[@core.problem.VoidUsed@1,[@core.problem.VoidUsed@1]]');

      // Pass 1 aborts inside `extends` after leaking `f`: calling `g` later
      // resolves on demand cleanly (both valid and `void` types).
      const pass1Abort = runProgram(`
        let g1 = null
        let g2 = null
        fn leak1(h) { g1 = h; throw #my.Boom@1 {} }
        fn leak2(h) { g2 = h; throw #my.Boom@1 {} }
        class K {}
        const ?T = void
        const r1 = try {
          {
            fn f(x :: K) => x
            unused class A extends leak1(f) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        const r2 = try {
          {
            fn f(x :: T) => x
            unused class A extends leak2(f) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        => [
          r1,
          g1(new K()) instanceof K,
          try { => g1(1) } catch (e) { => e.problem.tag },
          r2,
          try { => g2(1) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(pass1Abort, Fval1Stringifier.COMPACT))
        .toBe('[@my.Boom@1,true,@core.problem.NotAccepted@1,'
          + '@my.Boom@1,@core.problem.VoidUsed@1]');

      // Pass 2 fails on an earlier holder before reaching a leaked later
      // function: calling the leaked function resolves it on demand.
      const laterHolder = runProgram(`
        let g = null
        fn leak(h) { g = h; => Object }
        const ?T = void
        class K {}
        const r = try {
          {
            unused fn bad(x :: T) => x
            fn ok(x :: K) => x
            unused class A extends leak(ok) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        => [
          r,
          g(new K()) instanceof K,
          try { => g(1) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(laterHolder, Fval1Stringifier.COMPACT))
        .toBe('[@core.problem.VoidUsed@1,true,@core.problem.NotAccepted@1]');

      // Escaped class instance when a later class fails in Pass 2 (`c5`), and
      // when an earlier definition fails before the leaked class is resolved.
      const c5 = runProgram(`
        let g = null
        let gLater = null
        let gPartial = null
        fn leak(h) { g = h; => Object }
        fn leakLater(h) { gLater = h; => Object }
        fn leakPartial(h) { gPartial = h; => Object }
        const ?T = void
        class K {}
        const r1 = try {
          {
            class B { public m(x :: K) :: K => x }
            unused class A extends leak(new B()) {}
            unused class C { public n(x :: T) => x }
          }
          => @ok
        } catch (e) { => e.problem.tag }
        const r2 = try {
          {
            unused fn bad(x :: T) => x
            class B { public m(x :: K) :: K => x }
            unused class A extends leakLater(new B()) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        const r3 = try {
          {
            class B {
              public ok(x :: K) => x
              public bad(x :: T) => x
            }
            unused class A extends leakPartial(new B()) {}
          }
          => @ok
        } catch (e) { => e.problem.tag }
        => [
          r1,
          g.m(new K()) instanceof K,
          r2,
          gLater.m(new K()) instanceof K,
          r3,
          try { => gPartial.ok(new K()) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(c5, Fval1Stringifier.COMPACT)).toBe(
        '[@core.problem.VoidUsed@1,true,@core.problem.VoidUsed@1,true,'
        + '@core.problem.VoidUsed@1,@core.problem.VoidUsed@1]');
    });

  test('resolves class expression self-types and fixed member type order',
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
    });

  test('rejects instance members and static members in instance method and helper types',
    () => {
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
          /Cannot use instance variable `T` in a method's type\./],
        ['class G1 { static const T = Int; public m(x :: T) => x }\n=> G1',
          /Cannot use static variable `T` outside the class's static code\./]
      ];

      for (const [src, pattern] of badInstanceTypes) {
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(pattern);
      }
    });

  test('rejects static helper functions in static method and static helper types',
    () => {
      /** @type {ReadonlyArray<[string, RegExp]>} */
      const badStaticHelperTypes = [
        ['class B2 { static fn P(unused x) => true; static public take(x :: P) => x }\n=> B2',
          /Cannot use static helper function `P` in a static method's type\./],
        ['class B2r { static fn P(unused x) => true; static public make() :: P => 1 }\n=> B2r',
          /Cannot use static helper function `P` in a static method's type\./],
        ['class B3 { static const K = Int; static fn h(unused x) => true; static public take(x :: K) => x; static public take2(x :: h) => x }\n=> B3',
          /Cannot use static helper function `h` in a static method's type\./],
        ['class B4 { static fn P(unused x) => true; static fn h(x :: P) => x; static public g() => h(1) }\n=> B4',
          /Cannot use static helper function `P` in a static helper function's type\./],
        ['class B5 { static fn h(x :: h) => x; static public g() => h(1) }\n=> B5',
          /Cannot use static helper function `h` in a static helper function's type\./]
      ];

      for (const [src, pattern] of badStaticHelperTypes) {
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
        expect(() => FlanParser.parseProgram(src, 'p')).toThrow(pattern);
      }
    });

  test('evaluates static-member types per class part before the static block',
    () => {
      // Static `const` and `static class` (with and without a static block,
      // and with subclass shadowing of `static const T`).
      const staticsOk = runProgram(`
        class C4 {
          static const T = Int
          static public f(x :: T) :: T => x
        }
        class B1 {
          static class Inner {}
          static public make() :: Inner => new Inner()
          static public take(x :: Inner) :: Inner => x
        }
        class SubB1 extends B1 {}
        class C6 {
          static const T = Int
          static fn h(x :: T) :: T => x
          static const V = 5
          static { unused const r = h(V) }
          static public ok() => V
        }
        class BaseF5 {
          static const T = Int
          static fn chk(x :: T) => x
          static { unused const q = chk(1) }
          static public go(x) => chk(x)
        }
        class SubF5 extends BaseF5 {
          static const T = String
          static fn chk2(x :: T) => x
          static { unused const q = chk2("a") }
          static public go2(x) => chk2(x)
        }
        const bi = B1.make()
        const si = SubB1.make()
        => [
          C4.f(4),
          try { => C4.f("no") } catch (e) { => e.problem.tag },
          B1.take(bi) == bi,
          SubB1.take(si) == si,
          try { => B1.take(si) } catch (e) { => e.problem.tag },
          try { => SubB1.take(bi) } catch (e) { => e.problem.tag },
          C6.ok(),
          SubF5.go(1),
          SubF5.go2("z"),
          try { => SubF5.go("z") } catch (e) { => e.problem.tag },
          try { => SubF5.go2(1) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(staticsOk, Fval1Stringifier.COMPACT))
        .toBe('[4,@core.problem.NotAccepted@1,true,true,'
          + '@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,5,'
          + '1,"z",@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');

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
    });

  test('evaluates member class method types as the member class is made',
    () => {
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
