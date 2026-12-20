import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanAstError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, Class, FlanAst, FreeVariables, Function as FunctionNode, Import,
  Literal, OptionalGuard, Program, VarRef, VoidGuard
} from '@this/flan-ast';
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

describe('result guards', () => {
  test('checks function statements, function expressions, `=>`, and block bodies', () => {
    const result = runProgram(`
      fn add(a :: Int, b :: Int) :: Int => a + b
      fn zero() :: Int => 0
      fn blk(x) :: String { => x }
      const anon = fn (x) :: Int => x + 1
      const named = fn rec(n :: Int) :: Int {
        if (n <= 0) { return 0 }
        => n + rec(n - 1)
      }
      => [add(2, 3), zero(), blk("hi"), anon(4), named(4)]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[5,0,"hi",5,10]');

    expect(errorOf('fn f(x) :: Int => x\n=> f("bad")').catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
    expect(errorOf('fn f() :: Int => "bad"\n=> f()').catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
    expect(errorOf('const f = fn (x) :: Int => x\n=> f("bad")').catalogMessage)
      .toBe(
        'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('checks `return` from nested blocks, loops, and `try`/`finally`', () => {
    const result = runProgram(`
      fn fromNested(x) :: Int {
        if (x > 0) {
          block k {
            if (x == 1) { return 10 }
            break k
          }
        }
        let i = 0
        while (i < 5) {
          i += 1
          if (i == x) { return i * 2 }
        }
        try {
          if (x == 9) { return 99 }
          return 0
        } finally {
          i += 1
        }
      }
      => [fromNested(1), fromNested(3), fromNested(9), fromNested(0)]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[10,6,99,0]');

    expect(errorOf(`
      fn f(x) :: Int {
        while (x) { return "bad" }
        return 1
      }
      => f(true)
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      fn f(x) :: Int {
        if (x) { return "bad" }
        return 1
      }
      => f(true)
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('checks methods, statics, finals, helpers, getters, and operators', () => {
    const result = runProgram(`
      class Box {
        const value
        constructor(value) {}
        fn helper(n) :: Int => value + n
        static fn sHelper(n) :: Int => n * 2
        public "get size"() :: Int => value
        final public get() :: Int => helper(0)
        public "op +"(other :: Box) :: Box => new Box(value + other.size)
        static public of(v) :: Box => new Box(v)
        static final public doubled(n) :: Int => sHelper(n)
        static public "op as from"(v) :: Box => new Box(v)
      }
      const a = Box.of(3)
      const b = Box.of(4)
      => [a.size, a.get(), (a + b).size, Box.doubled(5), (9 as Box).size]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[3,3,7,10,9]');

    expect(errorOf(`
      class BadAs {
        static public "op as from"(unused v) :: Int => "nope"
      }
      => 1 as BadAs
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      class Bad {
        public "get size"() :: Int => "nope"
      }
      => new Bad().size
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      class Bad {
        public "op +"(unused x) :: Int => "nope"
      }
      => new Bad() + 1
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      class Bad {
        static public make() :: Int => "nope"
      }
      => Bad.make()
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      class Bad {
        fn h() :: Int => "nope"
        public run() => h()
      }
      => new Bad().run()
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    expect(errorOf(`
      class Bad {
        static fn h() :: Int => "nope"
        static public run() => h()
      }
      => Bad.run()
    `).catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('locates runtime failures at the result guard inside the function', () => {
    const src = 'fn f(x) :: Int => x\n=> f("bad")';
    const err = errorOf(src);

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
    // `Int` starts at index 11, length 3.
    expect(err.span).toStrictEqual({ path: 'p', start: 11, length: 3 });

    const caught = runProgram(`
      fn f(x) :: Int => x
      => try { => f("bad") } catch (e) { => [e.problem, e.stack.length, e.stack[0][@name]] }
    `);

    expect(Fval1Stringifier.stringify(caught, Fval1Stringifier.COMPACT)).toBe(
      '[#core.problem.NotAccepted@1{className:@String,guardName:@Int},2,@f]');
  });

  test('rejects `void` results at runtime', () => {
    const voidMsg = 'Cannot return `void` from this function.';

    expect(errorOf('fn f(x) :: Int { if (x) { return 1 } }\n=> f(false)')
      .catalogMessage).toBe(voidMsg);
    expect(errorOf('fn f(?x) :: Int => ?x\n=> f()').catalogMessage)
      .toBe(voidMsg);
    expect(errorOf('fn f(?x) :: Int { return ?x }\n=> f()').catalogMessage)
      .toBe(voidMsg);
    expect(errorOf('fn f() :: Int => void\n=> f()').catalogMessage)
      .toBe(voidMsg);
    expect(errorOf('fn f() :: Int { => ?void }\n=> f()').catalogMessage)
      .toBe(voidMsg);

    // Unguarded `=> void` still uses `VoidUsed` wording.
    expect(errorOf('fn f() => void\n=> f()').catalogMessage).toBe(
      'Cannot use an expression which produces `void` as the result of this '
      + 'function.');

    // Problem is `core.problem.VoidResult@1 {}` and location is the result
    // guard.
    const err = errorOf('fn f(?x) :: Int => ?x\n=> f()');

    expect(err.span).toStrictEqual({ path: 'p', start: 12, length: 3 });

    const caught = runProgram(`
      fn f(?x) :: Int => ?x
      => try { => f() } catch (e) { => e.problem }
    `);

    expect(Fval1Stringifier.stringify(caught, Fval1Stringifier.COMPACT))
      .toBe('#core.problem.VoidResult@1{}');
  });

  test('rejects parse-time `void` bodies and bare `return`, allowing only definite throws', () => {
    const noResultMsg = 'Cannot give a result guard to a function whose body '
      + 'has no result.';

    expect(() => FlanParser.parseProgram(
      'fn f() :: Int { return }'
    )).toThrow('Cannot use `return` without a value in this function.');
    expect(() => FlanParser.parseProgram(
      'fn f(x) :: Int { if (x) { return }; return 1 }'
    )).toThrow('Cannot use `return` without a value in this function.');

    // Rejected: bodies that cannot be proven to always throw.
    const rejected = [
      'fn f() :: Int {}',
      'fn f() :: Int { unused const x = 1 }',
      'fn f(c) :: Int { block b { if (c) { break b }; throw #my.X@1 {} } }',
      'fn f() :: Int { block b { throw #my.X@1 {} } }',
      'fn f() :: Int { while (true) { throw #my.X@1 {} } }',
      'fn f(c) :: Int { if (c) { throw #a@1 {} } }',
      'fn f(c) :: Int { if (c) { throw #a@1 {} } else { unused const x = 1 } }',
      'fn f() :: Int { try { throw #a@1 {} } catch { unused const x = 1 } }',
      'fn f() :: Int { try { unused const x = 1 } catch { throw #b@1 {} } }',
      'fn f() :: Int { try { unused const x = 1 } finally { unused const y = 2 } }',
      'fn f() :: Int { const g = fn () { throw #a@1 {} }; g() }',
      'fn fail() { throw #my.X@1 {} }\nfn f() :: Int { fail() }',
      'block k { fn f() :: Int { break k 1 }; f() }',
      'fn f() :: Int { const g = fn () { return 1 }; g() }'
    ];

    for (const src of rejected) {
      expect(() => FlanParser.parseProgram(`${src}\n=> 1`))
        .toThrow(noResultMsg);
    }

    // Accepted: bodies that definitely throw (each verified sound).
    const accepted = [
      'fn f() :: Int { throw #my.Abstract@1 {} }\n=> f',
      'fn f() :: Int { const a = 1; a.toString(); const b = 2; throw #my.Err@1([a, b]) }\n=> f',
      'fn f() :: Int { { throw #a@1 {} } }\n=> f',
      'fn f() :: Int { unused const x = throw #a@1 {} }\n=> f',
      'fn f() :: Int { let x = 1; x = throw #a@1 {}; x.toString() }\n=> f',
      'fn f(x) :: Int { if (x) { throw #a@1 {} } else { throw #b@1 {} } }\n=> f',
      'fn f(x) :: Int { if (x == 1) { throw #a@1 {} } else if (x == 2) { throw #b@1 {} } else { throw #c@1 {} } }\n=> f',
      'fn f() :: Int { try { throw #a@1 {} } catch { throw #b@1 {} } }\n=> f',
      'fn f() :: Int { try { throw #a@1 {} } finally { unused const x = 1 } }\n=> f',
      'fn f() :: Int { try { unused const x = 1 } finally { throw #b@1 {} } }\n=> f',
      'fn f() :: Int { try { throw #a@1 {} } catch { throw #b@1 {} } finally { unused const x = 1 } }\n=> f',
      // A nested untyped function may use bare `return` inside a typed one.
      'fn f() :: Int { const g = fn () { return }; g(); return 1 }\n=> f'
    ];

    for (const src of accepted) {
      expect(() => FlanParser.parseProgram(src)).not.toThrow();
    }
  });

  test('checks exactly once per call, ignores inner returns, and skips outer breaks', () => {
    const result = runProgram(`
      class Counter {
        let seen = []
        public assertAccepts(x) :: void {
          seen = [...seen, x]
          Int.assertAccepts(x)
        }
        public "get seen"() :: Array => seen
      }
      const Counted = new Counter()
      fn plain(x) :: Counted => x
      fn withFinally(x) :: Counted {
        let n = 0
        try { return x } finally { n += 1 }
      }
      fn overrideFinally(x) :: Counted {
        try { return x } finally { return x + 10 }
      }
      fn withInner() :: Counted {
        fn inner() :: String { return "not an int" }
        const s = inner()
        return s.length
      }
      const escaped = block outer {
        fn leave(flag) :: Counted {
          if (flag) { break outer @escaped }
          return 99
        }
        => leave(true)
      }
      => [
        plain(1),
        withFinally(2),
        overrideFinally(3),
        withInner(),
        escaped,
        Counted.seen
      ]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[1,2,13,10,@escaped,[1,2,13,10]]');
  });

  test('rejects a locally captured `let` binding as a result guard', () => {
    const err = errorOf(`
      fn mk(G0) {
        let G = G0
        const f = fn (x) :: G => x
        G = String
        return f
      }
      const f = mk(Int)
      => f("ok")
    `);

    expect(err.catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');
    expect(err.problem?.name).toBe('MutableGuard');
  });

  test('falls back to `expr` span uniformly when `resultGuard` is unspanned', () => {
    const exprSpan = { path: 'p', start: 10, length: 4 };
    const vat      = new Vat(ImportSources.CORE);

    // Directly build a `Program` calling a function with unspanned
    // `resultGuard` and spanned `expr`, checking both `NotAccepted` and `void`
    // spans.
    const checkSpan = (expr) => {
      const fn   = FunctionNode.of('f', [], expr, null, null, true, false,
        VarRef.of('Int'));
      const prog = Program.of(
        [Import.of('core:base', [{ key: 'Int', name: 'Int' }])],
        Block.of([],
          FlanParser.parseExpression('f()'),
          null, null, [], [fn]));
      const prepared = vat.prepareProgram(prog);

      try {
        prepared.evaluateElseNull(vat.globalEnvironment);
      } catch (e) {
        expect(e).toBeInstanceOf(FlanRuntimeError);
        return /** @type {FlanRuntimeError} */ (e);
      }

      throw new Error('Did not throw.');
    };

    const notAccErr = checkSpan(
      Literal.of(Fval1Parser.parseOne('"bad"'), exprSpan));
    const voidErr   = checkSpan(Block.of([], null, exprSpan));

    expect(notAccErr.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
    expect(voidErr.catalogMessage).toBe(
      'Cannot return `void` from this function.');
    expect(notAccErr.span).toStrictEqual(exprSpan);
    expect(voidErr.span).toStrictEqual(exprSpan);
  });

  test('rejects a top-level program whose `Function` has a `resultGuard`', () => {
    const vat     = new Vat(ImportSources.CORE);
    const parsed  = FlanParser.parseTopLevelProgram('1', 'p');
    const func    = /** @type {FunctionNode} */ (parsed.body);
    const guarded = Program.of([], FunctionNode.of(null, func.args, func.expr,
      null, null, true, false, VarRef.of('Int')));

    expect(() => vat.prepareTopLevelProgram(guarded)).toThrow(FlanArgError);
  });

  test('rejects a result guard on a constructor', () => {
    expect(() => FlanParser.parseProgram(
      'class C { constructor() :: Int {} }'
    )).toThrow('Cannot put a result guard on a constructor.');

    const badCtor = FunctionNode.of(null, [], Block.of([], null), null, null,
      true, false, VarRef.of('Int'));

    expect(() => Class.of('C', [], badCtor, [], [], null, false, null, null,
      VarRef.of('Object'))).toThrow(FlanArgError);

    const okCtor = FunctionNode.of(null, [], Block.of([], null), null, null,
      true);

    expect(() => Class.of('C', [], okCtor, [], [], null, false, null,
      { staticConstructor: badCtor }, VarRef.of('Object')))
      .toThrow(FlanArgError);
  });

  test('resolves result guard names in the scope around the function', () => {
    // Shadowed by an argument name.
    const argShadow = runProgram(`
      const G = Int
      fn f(G) :: G => G.length
      => f("abc")
    `);

    expect(argShadow.value).toBe(3n);

    // Shadowed by a function expression's own name.
    const exprShadow = runProgram(`
      const G = Int
      const g = fn G() :: G => G.name.string.length
      => g()
    `);

    expect(exprShadow.value).toBe(1n);

    // Function statement's own name IS in the outer scope.
    expect(errorOf('fn G() :: G => 1\n=> G()').catalogMessage).toBe(
      'Cannot call `.assertAccepts()` on `G`: it has no such method.');

    // Forward class reference works; mutable outer `let` is rejected.
    const forward = runProgram(`
      fn make() :: Box => new Box(9)
      class Box {
        const v
        constructor(v) {}
        public "get v"() :: Int => v
      }
      => make().v
    `);

    expect(Fval1Stringifier.stringify(forward, Fval1Stringifier.COMPACT))
      .toBe('9');

    expect(errorOf('let G = Int\nfn f(x) :: G => x\n=> f(1)').catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');

    // Instance variable referenced in a static method's result guard is caught.
    expect(() => FlanParser.parseProgram(`
      class Bad {
        const G = Int
        static public m() :: G => 1
      }
    `)).toThrow(FlanSyntaxError);
  });

  test('works with user-defined guards and reports non-guard / void guards', () => {
    const custom = runProgram(`
      class PositiveGuard {
        public assertAccepts(x) :: void {
          Int.assertAccepts(x)
          if (x <= 0) {
            throw #my.NotPositive@1(x)
          }
        }
      }
      const Positive = new PositiveGuard()
      fn f(x) :: Positive => x
      => [
        f(5),
        try { => f(-2) } catch (e) { => [e.problem, e.stack.length, e.stack[1][@name]] }
      ]
    `);

    expect(Fval1Stringifier.stringify(custom, Fval1Stringifier.COMPACT)).toBe(
      '[5,[#my.NotPositive@1(-2),3,@f]]');

    expect(errorOf('const N = 42\nfn f() :: N => 1\n=> f()').catalogMessage)
      .toBe('Cannot call `.assertAccepts()` on a value of class `Int`.');

    expect(errorOf('const ?T = void\nfn f() :: T => 1\n=> f()').catalogMessage)
      .toBe('Cannot use an expression which produces `void` as the receiver '
        + 'of a method call.');
  });

  test('preserves `resultGuard` across FVAL1 round-trip, docs, `unused`, and AST analyses', () => {
    const ast = FlanParser.parseProgram(
      '---\nDoc.\n---\nfn f(x :: Int) :: Int => x\n=> f(1)',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    // `unused` on a function statement preserves `resultGuard`.
    const unusedAst = FlanParser.parseProgram(
      'unused fn f() :: Int => 1\n=> 2');
    const body      = /** @type {Block} */ (unusedAst.body);
    const fn        = /** @type {FunctionNode} */ (body.funcs[0]);

    expect(fn.resultGuard?.kind).toBe('varRef');
    expect(/** @type {VarRef} */ (fn.resultGuard).name).toBe('Int');
    expect(fn.unused).toBe(true);

    // `FreeVariables` includes outer `G` even when shadowed by an arg.
    const fnExpr = FlanParser.parseExpression('fn (G) :: G => G');

    expect(FreeVariables.of(fnExpr)).toEqual(['G']);

    // `UnusedBindings` marks outer `G` used.
    expect(() => FlanParser.parseExpression(
      '{ const G = Int; => fn () :: G => 1 }'
    )).not.toThrow();

    // `OwnDeclarationUses` catches `const G = fn () :: G => 1`.
    expect(() => FlanParser.parseExpression(
      '{ const G = fn () :: G => 1; => G }'
    )).toThrow(/Cannot use `G` in its own declaration/);

    // `Function.of` validates `resultGuard` (requires `VarRef` pickle, not a
    // plain object with `kind: 'varRef'`).
    const one = Literal.of(new FabricInt(1n));

    expect(() => FunctionNode.of(null, [], one, null, null, false,
      false, /** @type {*} */ (one))).toThrow(FlanArgError);
    expect(() => FunctionNode.of(null, [], one, null, null, false,
      false, /** @type {*} */ ({ kind: 'varRef', name: 'Int' })))
      .toThrow(FlanArgError);
  });

  test.each([
    ['missing guard', 'fn f() :: => 1'],
    ['compound guard', 'fn f() :: Int | String => 1'],
    ['literal guard', 'fn f() :: 1 => 1'],
    ['reserved word `true`', 'fn f() :: true => 1'],
    ['reserved word `this`', 'fn f() :: this => 1'],
    ['namespace ref', 'import base from core:base\nfn f() :: base.Int => 1'],
    ['line break before `::`', 'fn f()\n:: Int => 1'],
    ['line break after `::`', 'fn f() ::\nInt => 1']
  ])('rejects invalid syntax: %s', (label_unused, text) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
  });
});

describe('`:: void` result guards', () => {
  test('accepts every function, method, helper, getter, and operator form', () => {
    const result = runProgram(`
      let log = []
      fn record(v) :: void {
        if (v == 0) { return }
        log = [...log, v]
      }
      const anon = fn (v) :: void { log = [...log, v] }
      const named = fn rec(n :: Int) :: void {
        if (n <= 0) { return }
        log = [...log, n]
        rec(n - 1)
      }
      fn empty() :: void {}
      class Sink {
        let items = []
        fn add(v) :: void { items = [...items, v] }
        static fn sAdd(v) :: void { log = [...log, v] }
        public push(v) :: void { add(v) }
        final public push2(v) :: void {
          if (v < 0) { return }
          add(v)
        }
        public "get ping"() :: void { add(@ping) }
        public "op !"( ) :: void { add(@bang) }
        static public note(v) :: void { sAdd(v) }
        static final public note2(v) :: void { sAdd(v) }
        public "get items"() :: Array => items
      }
      const s = new Sink()
      const r1 = record(0)?
      const r2 = record(1)?
      const r3 = empty()?
      anon(2)
      named(2)
      s.push(10)
      s.push2(-1)
      s.push2(20)
      const r4 = s.ping?
      const r5 = (!s)?
      Sink.note(3)
      Sink.note2(4)
      => [r1, r2, r3, r4, r5, log, s.items]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT)).toBe(
      '[false,false,false,false,false,[1,2,2,1,3,4],[10,20,@ping,@bang]]');
  });

  test('allows nested functions and local value blocks inside `:: void`', () => {
    const result = runProgram(`
      let out = 0
      fn outer(flag) :: void {
        const picked = if (flag) { => 10 } else { => 20 }
        fn inner(x) :: Int {
          if (x > 0) { return x * 2 }
          return 0
        }
        const arrow = fn (x) => x + 1
        out = inner(picked) + arrow(1)
        return
      }
      fn typedOuter() :: Int {
        fn innerVoid() :: void { return }
        innerVoid()
        return 7
      }
      outer(true)
      => [out, typedOuter()]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[22,7]');
  });

  test('rejects arrow bodies and final `=>` in `:: void` functions', () => {
    const msg = 'Cannot give a result in this function.';

    for (const src of [
      'fn f() :: void => 1',
      'fn f(?x) :: void => ?x',
      'fn f() :: void => void',
      'fn f() :: void => ?void',
      'const f = fn () :: void => 1',
      'fn f() :: void { => 1 }',
      'fn f(?x) :: void { => ?x }',
      'fn f() :: void { => void }',
      'fn f() :: void { => ?void }',
      'fn f() :: void { const x = 1; => x }',
      'fn f() :: void { const a = 1; a.toString(); const b = 2; => b }',
      'class C { public m() :: void => 1 }',
      'class C { public m() :: void { => 1 } }'
    ]) {
      expect(() => FlanParser.parseProgram(src)).toThrow(msg);
    }
  });

  test('rejects `return` with any expression in `:: void` functions', () => {
    const msg = 'Cannot return a value from this function.';

    for (const src of [
      'fn f() :: void { return 1 }',
      'fn f(?x) :: void { return ?x }',
      'fn f() :: void { return void }',
      'fn f() :: void { return ?void }',
      'fn f(c) :: void { if (c) { return 1 } }',
      'fn f() :: void { while (true) { return 1 } }',
      'class C { public m() :: void { return 1 } }'
    ]) {
      expect(() => FlanParser.parseProgram(src)).toThrow(msg);
    }
  });

  test('rejects `:: void` on constructors and arguments', () => {
    expect(() => FlanParser.parseProgram(
      'class C { constructor() :: void {} }'
    )).toThrow('Cannot put a result guard on a constructor.');

    const argMsg = 'Cannot use `void` as an argument guard: write `?` for an '
      + 'optional argument.';

    for (const src of [
      'fn f(x :: void) {}',
      'fn f(?x :: void) {}',
      'fn f(...xs :: void) {}',
      'fn f(k: v :: void) {}',
      'fn f(- :: void) {}',
      'fn f(...: kws :: void) {}'
    ]) {
      expect(() => FlanParser.parseProgram(src)).toThrow(argMsg);
    }
  });

  test('round-trips `VoidGuard` in AST, preserves docs/`unused`, and requires `resultOpt`', () => {
    const ast = FlanParser.parseProgram(
      '---\nEffect.\n---\nunused fn f() :: void { return }\n=> 1',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    const body = /** @type {Block} */ (round.body);
    const fn   = /** @type {FunctionNode} */ (body.funcs[0]);

    expect(fn.resultGuard).toBeInstanceOf(VoidGuard);
    expect(fn.resultGuard?.kind).toBe('voidGuard');
    expect(fn.doc).toBe('Effect.\n');
    expect(fn.unused).toBe(true);
    expect(FreeVariables.of(fn)).toEqual([]);

    // A `:: void` `Function` AST without `resultOpt: true` is rejected both
    // when read from data and when constructed directly.
    const missingOpt = Fval1Parser.parseOne(
      '#core.flan.ast.Function@1 { args: [], '
      + 'resultGuard: #core.flan.ast.VoidGuard@1 {}, '
      + 'expr: #core.flan.ast.Block@1 { statements: [] } }');

    expect(() => FlanAst.fromValue(missingOpt)).toThrow(FlanAstError);
    expect(() => FlanAst.fromValue(missingOpt))
      .toThrow('At the root: Missing field `resultOpt` of a `Function`.');
    expect(() => FunctionNode.of('f', [], Block.of([], null), null, null,
      false, false, VoidGuard.of())).toThrow(FlanArgError);

    // `VoidGuard` on a top-level program's `Function` is rejected.
    const vat        = new Vat(ImportSources.CORE);
    const topParsed  = FlanParser.parseTopLevelProgram('1', 'p');
    const topFunc    = /** @type {FunctionNode} */ (topParsed.body);
    const topGuarded = Program.of([], FunctionNode.of(null, topFunc.args,
      topFunc.expr, null, null, true, false, VoidGuard.of()));

    expect(() => vat.prepareTopLevelProgram(topGuarded)).toThrow(FlanArgError);
  });
});

describe('`:: ?<guard>` result guards', () => {
  const NOT_INT =
    'The value must be accepted by `Int`; got a value of class `String`.';

  /**
   * Runs a program and returns its result's compact FVAL1 text.
   *
   * @param {string} text The program text.
   * @returns {string} The text.
   */
  const textOf = (text) =>
    Fval1Stringifier.stringify(runProgram(text), Fval1Stringifier.COMPACT);

  test.each([
    ['falling off the end of a body with no result', 'fn f() :: ?Int {}'],
    ['falling off the end of a body with a `return`', 'fn f(?x) :: ?Int { if (x?) { return 1 } }'],
    ['a bare `return`', 'fn f() :: ?Int { return }'],
    ['a bare `return` in a loop', 'fn f() :: ?Int { while (true) { return } }'],
    ['`return ?<operand>`', 'fn f(?x) :: ?Int { return ?x }'],
    ['`=> ?<operand>`', 'fn f(?x) :: ?Int => ?x'],
    ['`=> ?<operand>` in a block', 'fn f(?x) :: ?Int { => ?x }'],
    ['`=> void`', 'fn f() :: ?Int => void'],
    ['`=>` and an operand which produces `void`', 'fn f(?x) :: ?Int => x']
  ])('allows `void` from %s', (label_unused, func) => {
    expect(textOf(`${func}\n=> [f()?]`)).toBe('[false]');
  });

  test('checks a value in every form of function', () => {
    expect(textOf(`
      fn stmt(?x) :: ?Int => ?x
      const anon = fn (?x) :: ?Int { return ?x }
      const named = fn rec(?x) :: ?Int { => ?x }
      class Box {
        const ?value
        constructor(?value) {}
        fn helper() :: ?Int => ?value
        static fn sHelper(?x) :: ?Int => ?x
        public "get size"() :: ?Int => helper()
        public get() :: ?Int => ?value
        public "op +"(?x) :: ?Int => ?x
        static public of(?x) :: ?Int => sHelper(?x)
      }
      fn problemOf(f) :: Symbol {
        try {
          f()
          return @none
        } catch (e) {
          return e.problem.payload[@className]
        }
      }
      const good = new Box(1)
      const none = new Box()
      const bad  = new Box("x")
      => [
        [stmt(1), anon(1), named(1), good.size, good.get(), good + 1,
          Box.of(1)],
        [stmt()?, anon()?, named()?, none.size?, none.get()?, Box.of()?],
        [
          problemOf(fn () => stmt("x")),
          problemOf(fn () => anon("x")),
          problemOf(fn () => named("x")),
          problemOf(fn () => bad.size),
          problemOf(fn () => bad.get()),
          problemOf(fn () => bad + "x"),
          problemOf(fn () => Box.of("x"))
        ]
      ]
    `)).toBe('[[1,1,1,1,1,1,1],[false,false,false,false,false,false],'
      + '[@String,@String,@String,@String,@String,@String,@String]]');
  });

  test('locates a value which the guard does not accept at the guard', () => {
    const src = 'fn f() :: ?Int => "bad"\n=> f()';
    const err = errorOf(src);

    expect(err.catalogMessage).toBe(NOT_INT);
    expect(err.span).toEqual(
      { path: 'p', start: src.indexOf('Int'), length: 3 });
  });

  test('evaluates the guard once, as the function is constructed', () => {
    expect(textOf(`
      import { from } from core:guards
      let count = 0
      const Small = from(fn (n) {
        count += 1
        => n < 10
      }, name: @Small)
      fn f(?x) :: ?Small => ?x
      f()
      const before = count
      => [before, f(5), count]
    `)).toBe('[0,5,1]');

    // An unbound or `void` guard fails though the function is never called.
    expect(errorOf('const ?T = void\nunused fn f() :: ?T => 1\n=> 2')
      .catalogMessage).toBe('Cannot use an expression which produces `void` '
      + 'as the receiver of a method call.');
    expect(() => runProgram('unused fn f() :: ?Nope => 1\n=> 2'))
      .toThrow(/Unbound variable: `Nope`/);
  });

  test('resolves the guard\'s name by the rules for any guard', () => {
    // In the scope around the function, not among its arguments.
    expect(textOf('const G = Int\nfn f(unused G) :: ?G => 1\n=> f("x")'))
      .toBe('1');

    // In a run, at a class's static variable, and at a class itself.
    expect(textOf(`
      fn make(flag) :: ?C => flag ? (new C()) : void
      class C {
        static const G = Int
        public self() :: ?C => this
        static public pick(?x) :: ?G => ?x
      }
      => [make(true) instanceof C, make(false)?, make(true).self()?,
        C.pick(3), C.pick()?]
    `)).toBe('[true,false,true,3,false]');
    expect(errorOf(`
      class C {
        static const G = Int
        static public pick(x) :: ?G => x
      }
      => C.pick("x")
    `).catalogMessage).toBe(NOT_INT);

    // Not a `let` variable, nor an object's own member.
    expect(() => runProgram('let G = Int\nfn f() :: ?G => 1\n=> f()'))
      .toThrow('Cannot use `G` as a guard: it is a `let` variable.');
    expect(() => FlanParser.parseProgram(`
      class C {
        const G = Int
        public m() :: ?G => 1
      }
      => C
    `)).toThrow(/Cannot use instance variable `G` in a method's guard/);
    expect(() => FlanParser.parseProgram('const G = fn () :: ?G => 1\n=> G'))
      .toThrow(/Cannot use `G` in its own declaration/);
  });

  test('counts as a use of the guard\'s name', () => {
    const fnExpr = FlanParser.parseExpression('fn (G) :: ?G => G');

    expect(FreeVariables.of(fnExpr)).toEqual(['G']);
    expect(() => FlanParser.parseExpression(
      '{ const G = Int; => fn () :: ?G => 1 }'
    )).not.toThrow();
  });

  test.each([
    ['`:: ?void`', 'fn f() :: ?void {}', 'Cannot use `void` after `?` in a result guard: write `:: void` for a function which has no result.'],
    ['two marks', 'fn f() :: ? ?Int {}', 'Unexpected token `?`; expected an identifier.'],
    ['no guard', 'fn f() :: ? {}', 'Unexpected token `{`; expected an identifier.'],
    ['a compound guard', 'fn f() :: ?Int | String {}', 'Unexpected token `|`; expected `{` or `=>`.'],
    ['a line break after `?`', 'fn f() :: ?\nInt => 1', 'Expected an identifier.'],
    ['a constructor', 'class C { constructor() :: ?Int {} }', 'Cannot put a result guard on a constructor.'],
    ['an argument', 'fn f(x :: ?Int) {}', 'Cannot use `?` in an argument guard: write it before the argument\'s name for an optional argument.'],
    ['a keyword argument', 'fn f(k: v :: ?Int) {}', 'Cannot use `?` in an argument guard: write it before the argument\'s name for an optional argument.'],
    ['a `const`', 'const x :: ?Int = 1', 'Cannot use `?` in a declaration guard: write it before the declared name for one which may be `void`.'],
    ['a `let`', 'let x :: ?Int', 'Cannot use `?` in a declaration guard: write it before the declared name for one which may be `void`.'],
    ['an instance variable', 'class C { const x :: ?Int = 1 }', 'Cannot use `?` in a declaration guard: write it before the declared name for one which may be `void`.'],
    ['a static variable', 'class C { static let x :: ?Int = 1 }', 'Cannot use `?` in a declaration guard: write it before the declared name for one which may be `void`.']
  ])('rejects invalid syntax: %s', (label_unused, text, message) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(message);
  });

  test('is an `OptionalGuard` in the AST, which reads back from data', () => {
    const ast = FlanParser.parseProgram(
      '---\nMaybe.\n---\nunused fn f() :: ?Int => 1\n=> 1', 'p',
      { docs: true });
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(
      Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT)));

    expect(round.equals(ast)).toBe(true);

    const fn    = /** @type {FunctionNode} */ (
      /** @type {Block} */ (round.body).funcs[0]);
    const guard = /** @type {OptionalGuard} */ (fn.resultGuard);

    expect(guard).toBeInstanceOf(OptionalGuard);
    expect(guard.kind).toBe('optionalGuard');
    expect(guard.span).toMatchObject({ length: 4 });
    expect(guard.guard.name).toBe('Int');
    expect(guard.guard.span).toMatchObject({ length: 3 });
    expect(fn.resultGuardRef).toBe(guard.guard);
    expect(fn.unused).toBe(true);
    expect(FlanAst.withoutSpans(ast).equals(FlanAst.withoutSpans(round)))
      .toBe(true);
    expect(/** @type {*} */ (FlanAst.withoutSpans(guard)).guard.span)
      .toBeNull();
  });

  test('is made only of a `VarRef`', () => {
    expect(() => OptionalGuard.of(/** @type {*} */ (VoidGuard.of())))
      .toThrow(FlanArgError);
    expect(() => OptionalGuard.of(
      /** @type {*} */ ({ kind: 'varRef', name: 'Int' })))
      .toThrow(FlanArgError);
  });

  test('is rejected on a top-level program\'s `Function`', () => {
    const vat     = new Vat(ImportSources.CORE);
    const topFunc = /** @type {FunctionNode} */ (
      FlanParser.parseTopLevelProgram('1', 'p').body);

    expect(() => vat.prepareTopLevelProgram(Program.of([],
      FunctionNode.of(null, topFunc.args, topFunc.expr, null, null, true,
        false, OptionalGuard.of(VarRef.of('Int')))))).toThrow(FlanArgError);
  });
});
