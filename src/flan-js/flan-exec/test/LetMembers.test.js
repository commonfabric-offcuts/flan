import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricClass, FabricInt, FabricString } from '@this/data-model';
import {
  FlanArgError, FlanAstError, FlanInternalError, FlanRuntimeError,
  FlanSyntaxError
} from '@this/error';
import {
  Arg, Block, Class, ClassVar, FlanAst, Function as FunctionNode, Literal,
  Program, SuperConstruct, VarRef, VarSet
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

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

describe('`::` guards on `let` class members', () => {
  test('`GuardedCell.deferred()` distinguishes unset guard from optionality',
    () => {
      const intClass = /** @type {FabricClass} */ (
        FabricClass.typeClassForNameElseNull('Int'));
      const one      = new FabricInt(1n);
      const two      = new FabricInt(2n);
      const bad      = new FabricString('no');

      const reqCell = GuardedCell.deferred(false);

      expect(reqCell.opt).toBe(false);
      expect(reqCell.guard).toBeNull();
      expect(reqCell.value).toBeNull();
      expect(() => reqCell.setChecked(one, null)).toThrow(FlanInternalError);
      expect(() => reqCell.bindPendingArg(null)).toThrow(FlanArgError);
      expect(() => { reqCell.value = one; }).toThrow(FlanInternalError);

      // Pending arg checked when `initGuard` runs.
      reqCell.bindPendingArg(bad);
      expect(reqCell.value).toBe(bad);
      expect(() => reqCell.initGuard(intClass, null))
        .toThrow(FlanRuntimeError);
      expect(reqCell.guard).toBeNull();

      reqCell.bindPendingArg(one);
      reqCell.initGuard(intClass, null);
      expect(reqCell.guard).toBe(intClass);
      expect(reqCell.value).toBe(one);
      expect(() => reqCell.initGuard(intClass, null))
        .toThrow(FlanInternalError);
      expect(() => reqCell.bindPendingArg(two)).toThrow(FlanInternalError);

      reqCell.setChecked(two, null);
      expect(reqCell.value).toBe(two);
      expect(() => reqCell.setChecked(bad, null)).toThrow(FlanRuntimeError);
      expect(reqCell.value).toBe(two);

      // Optional deferred cell accepts `null` and `initWithValue`.
      const optCell = GuardedCell.deferred(true);

      expect(optCell.opt).toBe(true);
      expect(optCell.guard).toBeNull();
      optCell.initWithValue(intClass, null, null);
      expect(optCell.guard).toBe(intClass);
      expect(optCell.value).toBeNull();
      optCell.setChecked(one, null);
      expect(optCell.value).toBe(one);
      optCell.setChecked(null, null);
      expect(optCell.value).toBeNull();
    });

  test('checks instance `let` initializers, methods, helpers, and closures',
    () => {
      const res = runProgram(`
        class Counter {
          let count :: Int = 0
          let label :: ?String

          public bump(n) :: Int {
            count += n
            return count
          }

          public setCount(v) :: void {
            count = v
          }

          public setLabel(v) :: void {
            label = ?v
          }

          public clearLabel() :: void {
            label = ?void
          }

          public viaHelper(v) :: void { store(v) }
          public setter() :: Function => fn (v) { count = v }
          public get() :: Array => [count, ?label]

          fn store(v) :: void {
            count = v
          }
        }

        const c = new Counter()
        const set = c.setter()
        const a = c.bump(3)
        c.setLabel("hi")
        const b = c.get()
        const badMethod = try { => c.setCount("no") } catch (e) { => e.problem.tag }
        const badHelper = try { => c.viaHelper("no") } catch (e) { => e.problem.tag }
        const badClosure = try { => set("no") } catch (e) { => e.problem.tag }
        const badLabel = try { => c.setLabel(99) } catch (e) { => e.problem.tag }
        const afterFails = c.get()
        c.clearLabel()
        set(10)
        => [a, b, badMethod, badHelper, badClosure, badLabel, afterFails, c.get()]
      `);

      expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT)).toBe(
        '[3,[3,"hi"],@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,'
        + '@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,[3,"hi"],[10]]');

      // Initializer failure locates at the guard.
      const initSrc =
        'class C { let x :: Int = "no"; public get() => x }\n=> new C()';
      const initErr = errorOf(initSrc);

      expect(initErr.span).toEqual({
        path: 'p', start: initSrc.indexOf(':: Int') + 3, length: 3
      });

      // Later assignment failure locates at the assignment statement.
      const assignSrc =
        'class C {\n'
        + '  let x :: Int = 1\n'
        + '  public set(v) :: void { x = v }\n'
        + '  public get() => x\n'
        + '}\n'
        + 'const c = new C()\n'
        + 'c.set("no")\n'
        + '=> c.get()';
      const assignErr = errorOf(assignSrc);

      expect(assignErr.span).toEqual({
        path: 'p', start: assignSrc.indexOf('x = v'), length: 5
      });
    });

  test('checks constructor arguments and constructor-body assignments', () => {
    // Constructor argument bound to typed `let` and `let ?` (implicit `void`
    // initializer dropped when constructor binds the member).
    const argOk = runProgram(`
      class Box {
        let x :: Int
        let y :: ?String
        constructor(x, ?y) {}
        public setX(v) :: void { x = v }
        public setY(v) :: void { y = ?v }
        public get() :: Array => [x, ?y]
      }
      const b = new Box(5)
      const r1 = b.get()
      b.setX(8)
      b.setY("ok")
      const r2 = b.get()
      const b2 = new Box(6, "init")
      const bad = try { => b.setX("no") } catch (e) { => e.problem.tag }
      => [r1, r2, b2.get(), bad, b.get()]
    `);

    expect(Fval1Stringifier.stringify(argOk, Fval1Stringifier.COMPACT)).toBe(
      '[[5],[8,"ok"],[6,"init"],@core.problem.NotAccepted@1,[8,"ok"]]');

    // Failed constructor argument check locates at the constructor argument.
    const argSrc =
      'class Box {\n'
      + '  let x :: Int\n'
      + '  constructor(x) {}\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new Box("no")';
    const argErr = errorOf(argSrc);

    expect(argErr.span).toEqual({
      path: 'p', start: argSrc.indexOf('(x)') + 1, length: 1
    });

    // Optional typed `let x :: ?Int` with `constructor(?x)` checks non-void
    // argument and locates error at the argument.
    const optArgSrc =
      'class OptBox {\n'
      + '  let x :: ?Int\n'
      + '  constructor(?x) {}\n'
      + '  public get() => ?x\n'
      + '}\n'
      + '=> new OptBox("no")';
    const optArgErr = errorOf(optArgSrc);

    expect(optArgErr.span).toEqual({
      path: 'p', start: optArgSrc.indexOf('(?x)') + 1, length: 2
    });

    // Explicit initializer + constructor argument of the same name is rejected
    // as double assignment; optional argument on non-optional `let` advises
    // `let x :: ?Int`.
    expect(() => FlanParser.parseProgram(
      'class Both { let x :: Int = 0; constructor(x) {}; public get() => x }\n=> Both',
      'p')).toThrow('Cannot assign instance variable `x` twice.');
    expect(() => FlanParser.parseProgram(
      'class OptBad { let x :: Int; constructor(?x) {}; public get() => x }\n=> OptBad',
      'p')).toThrow(
      'Cannot bind instance variable `x` to an optional argument: declare it `let x :: ?Int`.');

    // Constructor body assignments on each branch of `if` and multiple writes.
    const bodyOk = runProgram(`
      class Choice {
        let x :: Int
        constructor(flag) {
          if (flag) {
            x = 1
          } else {
            x = 2
          }
          x += 10
        }
        public set(v) :: void { x = v }
        public get() :: Int => x
      }
      const c1 = new Choice(true)
      const c2 = new Choice(false)
      c1.set(42)
      => [c1.get(), c2.get(), try { => c1.set("no") } catch (e) { => e.problem.tag }]
    `);

    expect(Fval1Stringifier.stringify(bodyOk, Fval1Stringifier.COMPACT)).toBe(
      '[42,12,@core.problem.NotAccepted@1]');

    // Constructor body assignment failure locates at the assignment.
    const bodySrc =
      'class BadBody {\n'
      + '  let x :: Int\n'
      + '  constructor(flag) {\n'
      + '    if (flag) { x = 1 } else { x = "no" }\n'
      + '  }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new BadBody(false)';
    const bodyErr = errorOf(bodySrc);

    expect(bodyErr.span).toEqual({
      path: 'p', start: bodySrc.indexOf('x = "no"'), length: 8
    });

    // Keyword (`:x`, `:?y`) and rest (`...xs`) arguments into typed `let`s.
    const kwRestOk = runProgram(`
      class Bag {
        let x :: Int
        let y :: ?String
        let xs :: Array
        constructor(...xs, :x, :?y) {}
        public state() :: Array => [x, ?y, xs]
      }
      const b1 = new Bag(1, 2, x: 10)
      const b2 = new Bag(x: 20, y: "hi")
      => [
        b1.state(),
        b2.state(),
        try { => new Bag(x: "no") } catch (e) { => e.problem.tag },
        try { => new Bag(x: 1, y: 9) } catch (e) { => e.problem.tag }
      ]
    `);

    expect(Fval1Stringifier.stringify(kwRestOk, Fval1Stringifier.COMPACT)).toBe(
      '[[10,[1,2]],[20,"hi",[]],@core.problem.NotAccepted@1,'
      + '@core.problem.NotAccepted@1]');

    // Rest argument into a non-Array typed `let` fails at the rest argument.
    const restSrc =
      'class BadRest {\n'
      + '  let xs :: Int\n'
      + '  constructor(...xs) {}\n'
      + '  public get() => xs\n'
      + '}\n'
      + '=> new BadRest(1, 2)';
    const restErr = errorOf(restSrc);

    expect(restErr.span).toEqual({
      path: 'p', start: restSrc.indexOf('...xs'), length: 5
    });

    // Simple-constructor `post` path (`super()` followed by reassignment).
    expect(runProgram(`
      class PostOk {
        let x :: Int = 1
        constructor() { super(); x = 2 }
        public get() :: Int => x
      }
      => new PostOk().get()
    `).value).toBe(2n);

    const postBadSrc =
      'class PostBad {\n'
      + '  let x :: Int = 1\n'
      + '  constructor() { super(); x = "s" }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new PostBad()';
    const postBadErr = errorOf(postBadSrc);

    expect(postBadErr.span).toEqual({
      path: 'p', start: postBadSrc.indexOf('x = "s"'), length: 7
    });

    // Superclass typed `let` assigned through `super(a)` locates at the
    // superclass constructor argument.
    const superSrc =
      'class Base {\n'
      + '  let x :: Int\n'
      + '  constructor(x) {}\n'
      + '  public get() => x\n'
      + '}\n'
      + 'class Sub extends Base {\n'
      + '  constructor(a) { super(a) }\n'
      + '}\n'
      + '=> new Sub("no")';
    const superErr = errorOf(superSrc);

    expect(superErr.span).toEqual({
      path: 'p', start: superSrc.indexOf('constructor(x)') + 12, length: 1
    });

    expect(runProgram(`
      class Base {
        let x :: Int
        constructor(x) {}
        public get() :: Int => x
      }
      class Sub extends Base {
        constructor(a) { super(a) }
      }
      => new Sub(7).get()
    `).value).toBe(7n);
  });

  test('checks static `let` initializers, static block, static code, and class-side reads',
    () => {
      const res = runProgram(`
        class Store {
          static let count :: Int = 0
          static let tag :: ?String
          static let total :: Int

          static {
            total = 10
            total += 5
          }

          static public bump(n) :: Int {
            count += n
            return count
          }

          static public setTag(v) :: void { tag = ?v }
          static public clearTag() :: void { tag = ?void }
          static public setTotal(v) :: void { storeTotal(v) }
          static public mutator() :: Function => fn (v) { count = v }
          static public state() :: Array => [count, ?tag, total]

          static fn storeTotal(v) :: void { total = v }

          public fromInstance() => [class.count, ?class.tag, class.total]
        }

        const before = Store.state()
        const set = Store.mutator()
        unused const n = Store.bump(4)
        Store.setTag("v1")
        Store.setTotal(20)
        const mid = new Store().fromInstance()
        const badMethod = try { => Store.setTag(1) } catch (e) { => e.problem.tag }
        const badHelper = try { => Store.setTotal("no") } catch (e) { => e.problem.tag }
        const badClosure = try { => set("no") } catch (e) { => e.problem.tag }
        Store.clearTag()
        set(9)
        => [before, mid, badMethod, badHelper, badClosure, Store.state()]
      `);

      expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT)).toBe(
        '[[0,15],[4,"v1",20],@core.problem.NotAccepted@1,'
        + '@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,[9,20]]');

      // Static initializer error locates at the guard.
      const sInitSrc =
        'class S { static let x :: Int = "no"; static public get() => x }\n=> S';
      const sInitErr = errorOf(sInitSrc);

      expect(sInitErr.span).toEqual({
        path: 'p', start: sInitSrc.indexOf(':: Int') + 3, length: 3
      });

      // Static block assignment error locates at the assignment.
      const sBlockSrc =
        'class S {\n'
        + '  static let x :: Int\n'
        + '  static { x = "no" }\n'
        + '  static public get() => x\n'
        + '}\n'
        + '=> S';
      const sBlockErr = errorOf(sBlockSrc);

      expect(sBlockErr.span).toEqual({
        path: 'p', start: sBlockSrc.indexOf('x = "no"'), length: 8
      });

      // Compound assignment in a static method checks the new value and keeps
      // the previous value on failure.
      const staticCompound = runProgram(`
        class Positive {
          public assertAccepts(v) :: void {
            if (!(v instanceof Int) || (v <= 0)) {
              throw #my.NotPos@1 { got: v }
            }
          }
        }
        const Pos = new Positive()
        class Counter {
          static let n :: Pos = 5
          static public add(d) :: Int { n += d; return n }
          static public get() :: Int => n
        }
        const ok = Counter.add(3)
        const err = try { => Counter.add(-10) } catch (e) { => e.problem }
        => [ok, err, Counter.get()]
      `);

      expect(Fval1Stringifier.stringify(staticCompound,
        Fval1Stringifier.COMPACT)).toBe('[8,#my.NotPos@1{got:-2},8]');

      // Instance and static member classes writing outer typed `let`s declared
      // before them.
      const memberCls = runProgram(`
        class Outer {
          let n :: Int = 1
          static let s :: Int = 10

          class Inner {
            public write(v) :: void { n = v }
          }

          static class StaticInner {
            public write(v) :: void { s = v }
          }

          public makeInner() => new Inner()
          public getN() :: Int => n
          static public makeStaticInner() :: StaticInner => new StaticInner()
          static public getS() :: Int => s
        }

        const o = new Outer()
        const inner = o.makeInner()
        const sInner = Outer.makeStaticInner()
        inner.write(5)
        sInner.write(20)
        const e1 = try { => inner.write("no") } catch (e) { => e.problem.tag }
        const e2 = try { => sInner.write("no") } catch (e) { => e.problem.tag }
        => [o.getN(), Outer.getS(), e1, e2]
      `);

      expect(Fval1Stringifier.stringify(memberCls, Fval1Stringifier.COMPACT))
        .toBe('[5,20,@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');
    });

  test('evaluates guards in text order and preserves custom guard errors',
    () => {
      // Instance text order: earlier initializer runs, `void` guard fails,
      // later initializer does not run.
      const instOrder = runProgram(`
        let log = []
        fn note(v) { log = log.append(v); return v }
        const ?VoidT = void
        class C {
          const a = note(1)
          let x :: VoidT = note(2)
          const b = note(3)
          public all() => [a, x, b]
        }
        const tag = try { => new C() } catch (e) { => e.problem.tag }
        => [tag, log]
      `);

      expect(Fval1Stringifier.stringify(instOrder, Fval1Stringifier.COMPACT))
        .toBe('[@core.problem.VoidUsed@1,[1]]');

      // Instance text order for body-assigned `let`: earlier initializer runs,
      // `void` guard fails before later initializer and constructor body.
      const instBodyOrder = runProgram(`
        let log = []
        fn note(v) { log = log.append(v); return v }
        const ?VoidT = void
        class C {
          const a = note(1)
          let x :: VoidT
          const b = note(2)
          constructor() { note(3); x = 4 }
          public all() => [a, x, b]
        }
        const tag = try { => new C() } catch (e) { => e.problem.tag }
        => [tag, log]
      `);

      expect(Fval1Stringifier.stringify(instBodyOrder,
        Fval1Stringifier.COMPACT)).toBe('[@core.problem.VoidUsed@1,[1]]');

      // Static text order: earlier static initializer runs, `void` guard fails
      // before later initializer and static block.
      const staticOrder = runProgram(`
        let log = []
        fn note(v) { log = log.append(v); return v }
        const ?VoidT = void
        const tag = try {
          unused const c = (class S {
            static const a = note(1)
            static let x :: VoidT
            static const b = note(2)
            static { note(3); x = 4 }
            static public all() => [a, x, b]
          })
          => @ok
        } catch (e) { => e.problem.tag }
        => [tag, log]
      `);

      expect(Fval1Stringifier.stringify(staticOrder, Fval1Stringifier.COMPACT))
        .toBe('[@core.problem.VoidUsed@1,[1]]');

      // Custom guard throws its own error unwrapped, and non-guard
      // values on `let x :: ?NotAGuard` fail only when a value is checked.
      const custom = runProgram(`
        class Positive {
          public assertAccepts(v) :: void {
            if (!(v instanceof Int) || (v <= 0)) {
              throw #my.NotPos@1 { got: v }
            }
          }
        }
        const Pos = new Positive()
        const NotAGuard = 42
        class Box {
          let n :: Pos = 1
          let lazy :: ?NotAGuard
          public setN(v) :: void { n = v }
          public setLazy(v) :: void { lazy = v }
          public get() :: Array => [n, ?lazy]
        }
        const b = new Box()
        b.setN(5)
        const e1 = try { => b.setN(0) } catch (e) { => e.problem }
        const e2 = try { => b.setLazy(1) } catch (e) { => e.problem.tag }
        => [b.get(), e1, e2]
      `);

      expect(Fval1Stringifier.stringify(custom, Fval1Stringifier.COMPACT)).toBe(
        '[[5],#my.NotPos@1{got:0},@core.problem.ClassLacksMethod@1]');
    });

  test('isolates private guarded `let` slots across subclasses (instance & static)',
    () => {
      const res = runProgram(`
        class K1 {}
        class K2 {}
        let which = 0
        fn pickGuard() {
          which += 1
          return (which == 1) ? K1 : K2
        }
        class Base {
          static const G = pickGuard()
          static let last :: ?G
          let x :: Int = 1

          static public setLast(v) :: void { last = v }
          static public getLast() => ?last

          public setBase(v) :: void { x = v }
          public getBase() :: Int => x
        }

        class Sub extends Base {
          let x :: String = "a"

          public setSub(v) :: void { x = v }
          public getSub() :: String => x
        }

        const s = new Sub()
        s.setBase(2)
        s.setSub("b")
        const k1 = new K1()
        const k2 = new K2()
        Base.setLast(k1)
        Sub.setLast(k2)
        => [
          s.getBase(),
          s.getSub(),
          try { => s.setBase("no") } catch (e) { => e.problem.tag },
          try { => s.setSub(9) } catch (e) { => e.problem.tag },
          Base.getLast() == k1,
          Sub.getLast() == k2,
          try { => Base.setLast(k2) } catch (e) { => e.problem.tag },
          try { => Sub.setLast(k1) } catch (e) { => e.problem.tag }
        ]
      `);

      expect(Fval1Stringifier.stringify(res, Fval1Stringifier.COMPACT)).toBe(
        '[2,"b",@core.problem.NotAccepted@1,@core.problem.NotAccepted@1,'
        + 'true,true,@core.problem.NotAccepted@1,@core.problem.NotAccepted@1]');
    });

  test('enforces member scoping, immutability, and syntax rules', () => {
    // Earlier `const` member in scope as type; own name and later member not.
    expect(runProgram(`
      class C {
        const T = Int
        let x :: T = 3
        public set(v) :: void { x = v }
        public get() :: Array => [T, x]
      }
      const c = new C()
      c.set(7)
      => c.get()[1]
    `).value).toBe(7n);

    // Syntax rejections.
    /** @type {ReadonlyArray<[string, RegExp]>} */
    const syntaxBad = [
      ['class C { let x :: void = 1; public get() => x }\n=> C',
        /Cannot use `void` as a declaration guard\./],
      ['class C { static let x :: void = 1; static public get() => x }\n=> C',
        /Cannot use `void` as a declaration guard\./],
      ['class C { let G :: G = 1; public get() => G }\n=> C',
        /Cannot use instance variable `G` before it is assigned\./],
      ['class C { static let G :: G = 1; static public get() => G }\n=> C',
        /Cannot use static variable `G` before it is assigned\./],
      ['class C { let x :: G = 1; const G = Int; public get() => [x, G] }\n=> C',
        /Cannot use instance variable `G` before it is assigned\./],
      ['class C { const G; let x :: G = 1; constructor(G) {}; public get() => [x, G] }\n=> C',
        /Cannot use instance variable `G` in a guard: only the constructor assigns it\./],
      ['class C { let x :: G = 1; constructor(unused G) {}; public get() => x }\n=> C',
        /Cannot use `G` in a guard: the constructor declares an argument of that name\./],
      ['class C { static let x :: G = 1; static const G = Int; static public get() => [x, G] }\n=> C',
        /Cannot use static variable `G` before it is assigned\./]
    ];

    for (const [src, pattern] of syntaxBad) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(pattern);
    }

    // Mutable bindings rejected as guards at preparation time.
    for (const src of [
      'let G = Int\nclass C { let x :: G = 1; public get() => x }\n=> [G, C]',
      'class C { let G = Int; let x :: G = 1; public get() => [G, x] }\n=> C',
      'class C { static let G = Int; static let x :: G = 1; static public get() => [G, x] }\n=> C'
    ]) {
      const err = errorOf(src);

      expect(err.problem?.name).toBe('MutableGuard');
    }
  });

  test('supports AST round-trip, AST-from-data execution, and guards hand-written ASTs',
    () => {
      // Round-trip through FVAL1 with docs and `unused`.
      const ast = FlanParser.parseProgram(
        'class C {\n'
        + '  ---\n  Count.\n  ---\n'
        + '  unused let x :: Int = 1\n'
        + '  unused static let s :: ?String\n'
        + '}\n=> C',
        'p', { docs: true });
      const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
      const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

      expect(round.equals(ast)).toBe(true);

      // Hand-written AST without initializer-phase shape (direct `super()` +
      // assignment in constructor body) executes and checks writes.
      const emptyStatic = FunctionNode.of(null, [], Block.of([], null),
        null, null, true);
      const directCls = Class.of('D',
        [ClassVar.of('x', { mutable: true, guard: VarRef.of('Int') })],
        FunctionNode.of(null, [], Block.of([
          SuperConstruct.of(Literal.of(Fval1Parser.parseOne('[]'))),
          VarSet.of('x', Literal.of(new FabricInt(7n)))
        ], null), null, null, true),
        [
          FunctionNode.of('set', [Arg.of('v', 'required')],
            Block.of([VarSet.of('x', VarRef.of('v'))], null),
            null, null, true),
          FunctionNode.of('get', [], VarRef.of('x'))
        ],
        [], null, false, null, { staticConstructor: emptyStatic },
        VarRef.of('Object'));

      const vat      = new Vat(ImportSources.CORE);
      const checked  = FlanAst.programFromValue(Program.of([], Block.of([],
        VarRef.of('D'), null, null, [], [directCls])));
      const clsValue = /** @type {*} */ (vat.prepareProgram(checked)
        .evaluateElseNull(vat.globalEnvironment));
      const directRes = vat.prepareExpression(FlanParser.parseBlock(
        'const o = new D()\n'
        + 'const a = o.get()\n'
        + 'o.set(12)\n'
        + 'const b = o.get()\n'
        + 'const bad = try { => o.set("no") } catch (e) { => e.problem.tag }\n'
        + '=> [a, b, bad, o.get()]'
      )).evaluate(vat.globalEnvironment.with('D', clsValue));

      expect(Fval1Stringifier.stringify(directRes, Fval1Stringifier.COMPACT))
        .toBe('[7,12,@core.problem.NotAccepted@1,12]');

      // Adversarial hand-written AST: constructor arg binds `x` before `a`'s
      // initializer tries to reassign `x` before `x`'s guard is evaluated.
      const badAst = Program.of([], Block.of([], VarRef.of('Bad'), null, null,
        [], [
          Class.of('Bad',
            [
              ClassVar.of('a'),
              ClassVar.of('x', { mutable: true, guard: VarRef.of('Int') })
            ],
            FunctionNode.of(null, [Arg.of('arg', 'required')], Block.of([
              VarSet.of('x', VarRef.of('arg')),
              VarSet.of('a', Block.of([
                VarSet.of('x', Literal.of(new FabricInt(99n)))
              ], Literal.of(new FabricInt(1n))))
            ], Block.of([
              SuperConstruct.of(Literal.of(Fval1Parser.parseOne('[]')))
            ], null), null, null, [], [], true),
            null, null, true),
            [FunctionNode.of('get', [], VarRef.of('a'))],
            [], null, false, null, { staticConstructor: emptyStatic },
            VarRef.of('Object'))
        ]));

      expect(() => FlanAst.programFromValue(badAst)).toThrow(FlanAstError);
      expect(() => FlanAst.programFromValue(badAst)).toThrow(
        /Cannot assign instance variable `x` here/);

      // Hand-written AST with BOTH a leading constructor-argument `VarSet` and
      // an initializer `VarSet` on a guarded `let` checks both values while
      // evaluating the guard once.
      const bothAst = FlanAst.programFromValue(Program.of([], Block.of([],
        VarRef.of('Both'), null, null, [], [
          Class.of('Both',
            [ClassVar.of('x', { mutable: true, guard: VarRef.of('Int') })],
            FunctionNode.of(null, [Arg.of('arg', 'required')], Block.of([
              VarSet.of('x', VarRef.of('arg')),
              VarSet.of('x', Literal.of(new FabricInt(5n)))
            ], Block.of([
              SuperConstruct.of(Literal.of(Fval1Parser.parseOne('[]')))
            ], null), null, null, [], [], true),
            null, null, true),
            [FunctionNode.of('get', [], VarRef.of('x'))],
            [], null, false, null, { staticConstructor: emptyStatic },
            VarRef.of('Object'))
        ])));
      const bothCls = /** @type {*} */ (vat.prepareProgram(bothAst)
        .evaluateElseNull(vat.globalEnvironment));
      const bothRes = vat.prepareExpression(FlanParser.parseBlock(
        '=> [new Both(1).get(), try { => new Both("no") } catch (e) { => e.problem.tag }]'
      )).evaluate(vat.globalEnvironment.with('Both', bothCls));

      expect(Fval1Stringifier.stringify(bothRes, Fval1Stringifier.COMPACT))
        .toBe('[5,@core.problem.NotAccepted@1]');
    });
});
