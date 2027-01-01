import {
  FabricClass, FabricInt, FabricSymbol, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Block, Class, FlanAst } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Evaluates a block's text, without its braces, in a new vat's standard
 * global environment, giving the result, or `null` for `void`. The
 * environment binds `Object`, which a class with no `extends` refers to, as
 * a program's universal prelude does.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return coreVat.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(
      vat.globalEnvironment.with('Object', FabricClass.OBJECT));
};

/**
 * Evaluates a block's text and gives its result's JS form: an `int`'s
 * `bigint`, and an array's elements so converted.
 *
 * @param {string} text The block's statements.
 * @returns {*} The JS form.
 */
const runJs = (text) => {
  const toJs = (/** @type {*} */ v) => {
    if (v?.typeName === 'array') {
      const items  = v.items();
      const result = [];

      while (items.next()) {
        result.push(toJs(items.element));
      }

      return result;
    }

    return ((v instanceof FabricInt) || (v?.typeName === 'boolean'))
      ? v.value
      : v;
  };

  return toJs(run(text));
};

const POINT = `
  class Point {
    const x
    const y
    unused const ?label
    unused const size = 2

    constructor(x, y, ?label) {}

    public getX() => x
    public getY() => y
    public plus(o) => new Point(x + o.getX(), y + o.getY())
    public me() => this
    public scaler() => scale

    fn scale(k) => new Point(x * k, y * k)
  }
`;

describe('class statements, evaluated', () => {
  test('bind a `FabricUserClass` under `Object`, named, its iota named', () => {
    const cls = run(`${POINT}
=> Point`);

    expect(cls).toBeInstanceOf(FabricUserClass);
    expect(cls.classNameString).toBe('Point');
    expect(cls.superclass).toBe(FabricClass.OBJECT);
    expect(cls.iota.name).toBe('Point');
    expect(cls.instanceVariableNames)
      .toStrictEqual(['x', 'y', 'label', 'size']);
    expect(cls.isFinal).toBe(false);
  });

  test('`final` is recorded', () => {
    expect(run('final class F {}; => F').isFinal).toBe(true);
  });

  test('`new` makes an object whose state is its instance variables', () => {
    const obj = run(`${POINT}
=> new Point(1, 2)`);

    expect(obj).toBeInstanceOf(FabricUserObject);
    expect(obj.iota.name).toBe('Point');
    expect(obj.stateEntries).toStrictEqual([
      ['x', new FabricInt(1n)], ['y', new FabricInt(2n)], ['label', null],
      ['size', new FabricInt(2n)]
    ]);
  });

  test('methods run on their object, with its state by name', () => {
    expect(runJs(`${POINT}
const p = new Point(1, 2).plus(new Point(3, 4))
      => [p.getX(), p.getY()]`)).toStrictEqual([4n, 6n]);
  });

  test('`this` is the object, in a method and a helper function', () => {
    expect(runJs(`${POINT}
const p = new Point(1, 2)
      => [p.me() == p, p.scaler()(3).getY()]`)).toStrictEqual([true, 6n]);
  });

  test('objects are of their class, and compared by identity', () => {
    expect(runJs(`${POINT}
const p = new Point(1, 2)
      => [p instanceof Point, p.class == Point, p == p, p == new Point(1, 2)]`))
      .toStrictEqual([true, true, true, false]);
  });

  test('each evaluation of a class statement makes a new class', () => {
    expect(runJs(`fn make() { class C {}; return C }
      => [make() == make()]`)).toStrictEqual([false]);
  });

  test('a run of class and function statements refers both ways', () => {
    expect(runJs(`class N {
        const v
        constructor(n) { v = (n == 0) ? 0 : (1 + f(n - 1)) }
        public get() => v
      }
      fn f(n) => new N(n).get()
      => [f(3)]`)).toStrictEqual([3n]);
  });

  test('the constructor assigns on each path, then reads what it assigned',
    () => {
      expect(runJs(`class R {
          const lo
          const hi
          constructor(a, b) {
            if (a < b) { lo = a; hi = b } else { lo = b; hi = a }
            if ((hi - lo) > 100) { throw #bad@1(hi) }
          }
          public width() => hi - lo
        }
        => [new R(1, 5).width(), new R(5, 1).width()]`))
        .toStrictEqual([4n, 4n]);
    });

  test('an object is not ready until `new` returns it', () => {
    // Its use before is the error which ends the run: no `catch` catches
    // it.
    expect(() => run(`class R {
        const x
        constructor(x) { this.m() }
        public m() => x
      }
      => try { => new R(1) } catch { => @caught }`))
      .toThrow('Cannot use an object of class `R` before its construction is '
        + 'complete.');
    expect(runJs(`let ?seen
      class R {
        const x
        constructor(x) { seen = this }
        static public made(x) {
          const r = new R(x)
          return [r.m(), seen.m()]
        }
        public m() => x
      }
      => R.made(3)`)).toStrictEqual([3n, 3n]);
  });

  test('`this` and members may be used in a constructor', () => {
    expect(runJs(`class O {
        const n
        class Twice { public of(v) => v * 2 }
        let doubled = 0
        constructor(n) {
          doubled = new Twice().of(n) + h(); unused const me = this
        }
        fn h() => n
        public get() => doubled
      }
      => new O(4).get()`)).toBe(12n);
    expect(runJs(`class O {
        const k = 7
        class I {
          static const made = new I()
          static public madeK() => made.get()
          public get() => k
        }
        public f() => I.madeK()
      }
      => new O().f()`)).toBe(7n);
  });

  test('a class with no constructor takes no arguments', () => {
    expect(() => run('class A {}; => new A(1)')).toThrow(FlanRuntimeError);
  });

  test('a method is found only after the universal methods', () => {
    const name = run(`${POINT}
=> new Point(1, 2).class.name`);

    expect(name).toStrictEqual(new FabricSymbol('Point'));
  });

  test('a missing method is a runtime error', () => {
    expect(() => run(`${POINT}
=> new Point(1, 2).nope()`))
      .toThrow(FlanRuntimeError);
  });
});

const VEC = `
  class Vec {
    const x
    const y

    constructor(x, y) {}

    public "get x"() => x
    public "get y"() => y
    public "op +"(?o) => o? ? new Vec(x + o.x, y + o.y) : this
    public "op -"(?o) => o? ? new Vec(x - o.x, y - o.y) : new Vec(-x, -y)
    public "op *"(k) => new Vec(x * k, y * k)
    public "op ~"() => new Vec(y, x)
    public "op []"(i) => ?((i == 0) ? x : void)
    public "op [..]"(?a, ?b) => [a ?? -1, b ?? -1]
    public "op ()"(...args) => args
    public "a b"() => 7
  }
`;

describe('getters and operators\' methods, named by strings', () => {
  test.each([
    ['a getter call', '=> new Vec(1, 2).y', 2n],
    ['a method named by a string', '=> new Vec(1, 2)."a b"()', 7n],
    ['a binary operator', '=> (new Vec(1, 2) + new Vec(3, 4)).x', 4n],
    ['`op -` as binary', '=> (new Vec(1, 2) - new Vec(3, 5)).y', -3n],
    ['`op -` as prefix', '=> (-new Vec(1, 2)).x', -1n],
    ['`op +` as prefix', '=> (+new Vec(1, 2)).y', 2n],
    ['`op *`', '=> (new Vec(1, 2) * 10).y', 20n],
    ['`op ~`', '=> (~new Vec(1, 2)).x', 2n],
    ['the bracket form', '=> new Vec(5, 6)[0]', 5n],
    ['the bracket form, producing `void`', '=> new Vec(5, 6)[1] ?? 99', 99n],
    ['a call', '=> new Vec(1, 2)(3, 4)[1]', 4n]
  ])('%s calls the class\'s method', (label_unused, text, expected) => {
    expect(runJs(`${VEC}\n${text}`)).toBe(expected);
  });

  test('the slice form calls the class\'s method', () => {
    expect(runJs(`${VEC}\n=> new Vec(1, 2)[3..4]`)).toStrictEqual([3n, 4n]);
  });

  test('a getter is not the method of its bare name', () => {
    expect(() => run(`${VEC}\n=> new Vec(1, 2).x()`))
      .toThrow(FlanRuntimeError);
  });

  test.each([
    ['a getter with an argument', 'public "get q"(z) => z', /getter/],
    ['a class\'s own method', 'public "op new"() => 1', /class's own/],
    ['an unknown operator', 'public "op foo"() => 1', /no operator/],
    ['a wrong count', 'public "op *"() => 1', /these arguments/],
    ['a quoted helper', 'fn "h"() => 1', /expected an identifier/]
  ])('throws for %s', (label_unused, member, message) => {
    expect(() => FlanParser.parseBlock(`class C { ${member} }`))
      .toThrow(message);
  });
});

describe('class statements, parsed', () => {
  test('parse to a `Class` among the block\'s `funcs`', () => {
    const block =
      /** @type {*} */ (FlanParser.parseBlock(`${POINT}\n=> Point`));
    const node  = block.funcs[0];

    expect(node).toBeInstanceOf(Class);
    expect(node.name).toBe('Point');
    expect(node.instanceVars.map((/** @type {*} */ v) => v.name))
      .toStrictEqual(['x', 'y', 'label', 'size']);
    expect(node.instanceVars[2].opt).toBe(true);
    expect(node.instanceVars[3].expr).toBeUndefined();

    // The arguments named like instance variables are renamed, and assign
    // them first; then the initializer assigns its variable; both at the
    // start of the constructor's body, before the body of the class's
    // `constructor`.
    const body = node.instanceConstructor.expr;

    expect(body.kind).toBe('block');
    expect(body.statements.map((/** @type {*} */ st) =>
      [st.kind, st.name, st.expr.name ?? null]))
      .toStrictEqual([
        ['varSet', 'x', 'arg x'], ['varSet', 'y', 'arg y'],
        ['varSet', 'label', 'arg label'], ['varSet', 'size', null]
      ]);
    expect(body.result.kind).toBe('block');
    expect(node.instanceConstructor.args.map((/** @type {*} */ a) => a.name))
      .toStrictEqual(['arg x', 'arg y', 'arg label']);
    expect(node.instanceMethods.map((/** @type {*} */ m) => m.name))
      .toStrictEqual(['getX', 'getY', 'plus', 'me', 'scaler']);
    expect(node.instanceFuncs.map((/** @type {*} */ f) => f.name))
      .toStrictEqual(['scale']);
  });

  test('round-trip through their value', () => {
    const block = FlanParser.parseBlock(`${POINT}\n=> Point`);

    expect(FlanAst.fromValue(block)).toStrictEqual(block);
  });

  test.each([
    ['this', /`this` outside a class's code/],
    ['class A { const x }', /no constructor assigns it/],
    ['class A { const x; constructor(a) { if (a) { x = 1 } } }',
      /not assigned on every path/],
    ['class A { const x; constructor(a) { x = 1; x = 2 } }', /twice/],
    ['class A { const x; constructor(a) { x = h(a) }; fn h(v) => v }',
      /helper function `h` before every instance variable is assigned/],
    ['class A { const x = 1; public m() { x = 2 } }', /outside the constructor/],
    ['class A { const x = 1; public x() => 1 }', /like an instance variable/],
    ['class A { public hash() => 1 }', /every object has/],
    ['class A { constructor(x) { return x } }',
      /Cannot return a value from a constructor/],
    ['class A { constructor(x) { return => x } }',
      /Cannot return a value from a constructor/],
    ['class A { constructor(x) { => ?x } }',
      /Cannot use a `=>` statement in a constructor/],
    ['class A { constructor() => super() }',
      /Cannot use a `=>` in place of a constructor's block/],
    ['class A { const x; constructor(a) { if (a) { return }; x = 1 } }',
      /not assigned on every path/],
    ['class A { const x; const y = x; constructor(x) {} }',
      /instance variable `x` in an initializer: only the constructor/],
    ['class A { const x; constructor(x) {}; const y = x }',
      /instance variable `x` in an initializer: only the constructor/],
    ['class A { const x; const y = (fn () => x)(); constructor(x) {} }',
      /instance variable `x` in an initializer: only the constructor/],
    ['const n = 1; class A { const y = n; constructor(n) {} }',
      /`n` in an instance variable's initializer/],
    ['const c = class 5 {}', /expected a class's name, `extends`, or `\{`/],
    ['=> class {}.name', /a `class` as an operand without parentheses/]
  ])('throw for `%s`', (text, message) => {
    expect(() => FlanParser.parseBlock(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });
});

describe('initializers, in text', () => {
  test('use the instance variables whose initializers come before them', () => {
    expect(runJs(
      'class P { const b = 4; const a = b * 2; constructor(unused c) {}; '
      + 'public both() => [a, b] }; => new P(0).both()'))
      .toStrictEqual([8n, 4n]);
  });

  test('may use a name a nested function\'s argument shadows', () => {
    expect(runJs(
      'class P { const b; const a = (fn (b) => b)(5); constructor(b) {}; '
      + 'public both() => [a, b] }; => new P(1).both()'))
      .toStrictEqual([5n, 1n]);
  });
});

describe('static members', () => {
  const COUNTER = `
    class Counter {
      static const start = 10
      static const twice = start * 2

      const n

      constructor(n) {}

      static public make() => new Counter(start)
      static public "get origin"() => twice
      static public me() => this
      unused static fn double(k) => k * 2

      public get() => n
    }
  `;

  test('static methods are the class\'s, bound to it', () => {
    expect(runJs(`${COUNTER}
=> [Counter.make().get(), Counter.origin, Counter.me() == Counter]`))
      .toStrictEqual([10n, 20n, true]);
  });

  test('the class holds its static variables as its state', () => {
    const cls = run(`${COUNTER}
=> Counter`);

    expect(cls.stateEntries).toStrictEqual([
      ['start', new FabricInt(10n)], ['twice', new FabricInt(20n)]]);
  });

  test('a class\'s class is its metaclass, of the class `Class`', () => {
    const cls = run(`${COUNTER}
=> Counter`);
    const meta = cls['_model_get class']();

    expect(meta).toBe(cls.metaclass);
    expect(meta.classNameString).toBe('metaclass Counter');
    expect(meta.superclass).toBe(FabricClass.OBJECT.metaclass);
    expect(meta['_model_get class']()).toBe(FabricClass.CLASS);
    expect(meta.iota.sequence).toBe(cls.iota.sequence + 1n);
  });

  test('an object\'s code reaches the class\'s side as `class.<name>`', () => {
    expect(runJs(`
      class P {
        static const k = 10
        static fn twice(x) => x * 2
        const a = class.k
        public m() {
          fn g() => class.twice(a)
          return [a, g(), class.k]
        }
      }
      => new P().m()`)).toStrictEqual([10n, 20n, 10n]);
  });

  test('`class.<name>` calls a static method, bound to the class', () => {
    expect(runJs(`
      class P {
        static const k = 3
        static public twice(n) => n * 2
        static public me() => this
        static public "get size"() => k
        public m() => [class.twice(4), class.me() == P, class."get size"()]
      }
      => new P().m()`)).toStrictEqual([8n, true, 3n]);
  });

  test('`class.<name>` is the nearest class\'s', () => {
    expect(runJs(`
      class P {
        static const k = 1
        public m() {
          class Q {
            static const k = 2
            public n() => class.k
          }
          return [class.k, new Q().n()]
        }
      }
      => new P().m()`)).toStrictEqual([1n, 2n]);
  });

  test('`class.<name>` calls a static getter before reaching state', () => {
    expect(runJs(`
      class P {
        static const count = 3
        static const raw = 4
        static public "get count"() => count * 10
        static fn h(x) => x + 1
        public m() => [class.count, class.raw, class.h(1), (class.h)(2),
          class.name]
      }
      => new P().m()`)).toStrictEqual([30n, 4n, 2n, 3n,
      new FabricSymbol('P')]);
  });

  test('the class\'s name, inside its body, reaches its state', () => {
    expect(runJs(`
      class P {
        static const count = 3
        static const total = P.count + 1
        static public "get scaled"() => 100
        static public sum() => P.count + P.total
        public m() => [P.count, P.total, P.sum(), P.scaled]
      }
      => new P().m()`)).toStrictEqual([3n, 4n, 7n, 100n]);
  });

  test('a class inside a class reaches the outer one\'s state by name', () => {
    expect(runJs(`
      class Outer {
        static const count = 7
        public m() {
          class Inner {
            static const count = 1
            public n() => [Outer.count, Inner.count, class.count]
          }
          return new Inner().n()
        }
      }
      => new Outer().m()`)).toStrictEqual([7n, 1n, 1n]);
  });

  test('a hidden class name is an ordinary value, not the class', () => {
    expect(() => run(`
      class P {
        unused static const k = 1
        public m(P) => P.k
      }
      => new P().m(new P())`)).toThrow('Cannot get `.k` of `P`');
  });

  test('static state read through `class.` before the class is ready '
    + 'ends the run', () => {
    expect(() => run('class A { unused static const a = new A().f(); '
      + 'static const b = 1; public f() => class.b }; => A')).toThrow(
      'Cannot use class `A` before its initialization is complete.');
  });

  test('a static method called before the class is ready ends the run',
    () => {
      const text = `
        class A {
          unused static const a = A.f()
          static public f() => b
          static const b = 1
        }
        => A
      `;

      expect(() => run(text)).toThrow(FlanRuntimeError);
      expect(() => run(text)).toThrow('Cannot use class `A` before its initialization is complete.');
    });

  test('a class is ready once its static constructor returns, and stays '
    + 'not ready if it throws', () => {
    const [result, failed, made] = runJs(`
      let saved = null
      const r = try {
        => (class C {
          static {
            saved = this
            throw #x.Y@1 {}
          }
        })
      } catch {
        => 0
      }
      class D { unused static const k = 1 }
      => [r, saved, D]`);

    expect(result).toBe(0n);
    expect(failed.objectReady).toBe(false);
    expect(made.objectReady).toBe(true);
  });

  test('a `void` read is still a `void` read, after a failed initializer', () => {
    expect(() => run('class A { static const a = A.f(); '
      + 'static public f() => b; static const b = 1 }')).toThrow();
    expect(run('let ?x = void; => x ?? @none'))
      .toStrictEqual(new FabricSymbol('none'));
  });

  test('static initializers run in text order, then the static block', () => {
    expect(runJs(`
      class P {
        static const a = 1
        static const b
        static const ?c
        static const d
        static {
          const t = a + 1
          b = t * 10
          c = ?void
          d = b + 1
          noted(d)
        }
        static fn noted(x) => x
        static public log(x) => noted(x)
        static public logged() => [a, b, c ?? @none, d, this.name]
      }
      => P.logged()`)).toStrictEqual([1n, 20n, new FabricSymbol('none'),
      21n, new FabricSymbol('P')]);

    // Even when the static block is written before a static initializer or
    // static member class, every initializer and static member class runs
    // first in text order, then the static block.
    expect(runJs(`
      let log = []
      fn note(x) { log = log.append(x); return x }
      unused class P {
        unused static const a = note(@a)
        static { note(@block) }
        unused static const b = note(@b)
        unused static class S { static { note(@S) } }
        unused static const c = note(@c)
      }
      => log`)).toStrictEqual([
      new FabricSymbol('a'), new FabricSymbol('b'),
      new FabricSymbol('S'), new FabricSymbol('c'),
      new FabricSymbol('block')
    ]);
  });

  test('a static block assigns on every path through its `if`', () => {
    expect(runJs(`
      class P {
        static const k
        static {
          if (1 < 2) {
            k = @yes
          } else {
            k = @no
          }
        }
        static public get() => k
      }
      => P.get()`)).toStrictEqual(new FabricSymbol('yes'));
  });

  test('a static method called from a static block before the class is '
    + 'ready ends the run', () => {
    expect(() => run('class A { static const k; static { k = A.f() }; '
      + 'static public f() => k }; => A')).toThrow(
      'Cannot use class `A` before its initialization is complete.');
  });

  test('a static variable may be assigned `void`', () => {
    expect(runJs(`
      class P {
        static const ?k
        static {
          k = ?void
        }
        static public f() => k ?? @none
      }
      => P.f()`)).toStrictEqual(new FabricSymbol('none'));
  });

  test('parse to a `Class` with its static members', () => {
    const block =
      /** @type {*} */ (FlanParser.parseBlock(`${COUNTER}\n=> Counter`));
    const node  = block.funcs[0];

    expect(node.staticVars.map((/** @type {*} */ v) => v.name))
      .toStrictEqual(['start', 'twice']);
    expect(node.staticVars.every((/** @type {*} */ v) => v.expr === undefined))
      .toBe(true);
    expect(node.staticConstructor.args).toStrictEqual([]);
    expect(node.staticConstructor.expr.statements.map(
      (/** @type {*} */ st) => [st.kind, st.name]))
      .toStrictEqual([['varSet', 'start'], ['varSet', 'twice']]);
    expect(node.staticMethods.map((/** @type {*} */ m) => m.name))
      .toStrictEqual(['make', 'get origin', 'me']);
    expect(node.staticFuncs.map((/** @type {*} */ f) => f.name))
      .toStrictEqual(['double']);
    expect(node.hasStatics).toBe(true);
    expect(FlanAst.fromValue(block)).toStrictEqual(block);

    // A class with a static block always puts any static initializers in
    // `statements` (possibly empty) and the static block itself in `result`,
    // keeping initializer-phase and static-block assignments structurally
    // distinct even without spans.
    const onlyBlock = /** @type {*} */ (FlanParser.parseBlock(
      'class P { static const k; static { k = 1 }; static public g() => k }\n=> P'
    )).funcs[0];

    expect(onlyBlock.staticConstructor.expr.statements).toStrictEqual([]);
    expect(onlyBlock.staticConstructor.expr.result.kind).toBe('block');
    expect(onlyBlock.staticConstructor.expr.result.statements.map(
      (st) => st.kind)).toStrictEqual(['varSet']);

    const both = /** @type {*} */ (FlanParser.parseBlock(
      'class P { static const a = 1; static const b; static { b = a }; '
      + 'static public g() => b }\n=> P'
    )).funcs[0];

    expect(both.staticConstructor.expr.statements.map((st) =>
      [st.kind, st.name])).toStrictEqual([['varSet', 'a']]);
    expect(both.staticConstructor.expr.result.kind).toBe('block');
    expect(both.staticConstructor.expr.result.statements.map((st) =>
      [st.kind, st.name])).toStrictEqual([['varSet', 'b']]);
    expect(FlanAst.fromValue(both)).toStrictEqual(both);
  });

  test.each([
    ['class A { static const x }',
      /Static variable `x` has no initializer, and no static block assigns it/],
    ['class A { static const x; static { if (true) { x = 1 } } }',
      /not assigned on every path through the static block\./],
    ['class A { static const x = 1; static { x = 2 } }',
      /Cannot assign static variable `x` twice/],
    ['class A { static const x; static { x = 1; x = 2 } }',
      /Cannot assign static variable `x` twice/],
    ['class A { static { }; static { } }',
      /Cannot define a class's static block twice/],
    ['class A { static const b; static { b = 1 }; static const d = b + 1 }',
      /Cannot use static variable `b` before it is assigned/],
    ['class A { static const x; static { while (true) { x = 1 } } }',
      /Cannot assign static variable `x` here/],
    ['class A { static const x; static { const y = x; x = 1 } }',
      /Cannot use static variable `x` before it is assigned/],
    ['class A { static const x; static { const x = 1 } }',
      /Cannot declare `x` in a static block/],
    ['class A { static { x = 1 }; static const y }',
      /Cannot assign to undeclared variable `x`/],
    ['class A { static { return 1 } }',
      /Cannot return a value from a static block/],
    ['class A { static { => 1 } }',
      /Cannot use a `=>` statement in a static block/],
    ['class A { static var x }', /expected a static member/],
    ['class A { public static f() => 1 }', /`static` after `public`/],
    ['class A { fn static() => 1 }', /`static` after `fn`/],
    ['class A { static const y = 1; public f() => y }',
      /outside the class's static code/],
    ['class A { const x = 1; static public f() => x }',
      /in the class's static code/],
    ['class A { static const y = 1; public f() { y = 2 } }',
      /Cannot assign to static variable `y` outside a static block/],
    ['const static = 1', /reserved word/],
    ['static', /except to begin a static member/],
    ['class A { static const y = 1; static public f() => class.y }',
      /Cannot use `class.y` in the class's static code/],
    ['class A { static const a = A.b; static const b = 1 }',
      /Cannot use static variable `b` before it is assigned/],
    ['class A { static fn h() => 1; static public h() => 2 }',
      /Cannot name static method `h` like a static helper function/],
    ['class A { static const y = 1; public f() { class.y = 2 } }',
      /Cannot assign to `class.y`/],
    ['class A { public f() => class }',
      /expected a class's name, `extends`, or `\{`/],
    ['const a = class.y', /outside a class's body/]
  ])('throw for `%s`', (text, message) => {
    expect(() => FlanParser.parseBlock(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });
});

describe('subclasses, evaluated', () => {
  const SHAPES = `
    class Shape {
      const name
      constructor(name) {}
      public describe() => [name, this.area()]
      public area() => 0
      static public who() => this
    }

    class Square extends Shape {
      const side
      constructor(side) { super(@square) }
      public area() => side * side
      public parent() => super.area()
    }
  `;

  test('the class is under its superclass, as its metaclass is', () => {
    const square = run(`${SHAPES}\n=> Square`);
    const shape  = square.superclass;

    expect(square).toBeInstanceOf(FabricUserClass);
    expect(shape).toBeInstanceOf(FabricUserClass);
    expect(shape.classNameString).toBe('Shape');
    expect(square.metaclass.superclass).toBe(shape.metaclass);
    expect(square.levels).toStrictEqual([shape, square]);
    expect(square.methodTable.get('area')).toBe(square);
    expect(square.methodTable.get('describe')).toBe(shape);
  });

  test('methods are found by the object\'s class, and `super` by the '
    + 'superclass', () => {
    expect(runJs(`${SHAPES}\nconst s = new Square(3)
=> [s.area(), s.parent(), s.describe()[1], s instanceof Shape]`))
      .toStrictEqual([9n, 0n, 9n, true]);
  });

  test('static methods are inherited, bound to the subclass', () => {
    expect(runJs(`${SHAPES}
=> [Square.who() == Square, Shape.who() == Shape]`))
      .toStrictEqual([true, true]);
  });

  test('an object of a subclass has each class\'s part', () => {
    const obj = run(`class A { unused const x; constructor(x) {} }
class B extends A {
  unused const x; unused const y = 3; constructor(a, x) { super(a) }
}
=> new B(1, 2)`);

    expect(obj).toBeInstanceOf(FabricUserObject);
    expect(obj.stateEntries.map(([n, v]) => [n, v.value]))
      .toStrictEqual([['A.x', 1n], ['x', 2n], ['y', 3n]]);
  });

  test('a class with no constructor passes `new`\'s arguments up', () => {
    expect(runJs(`class P { const x; constructor(x) {}; public get() => x }
class Q extends P { const z = 2; public both() => [this.get(), z] }
=> new Q(5).both()`)).toStrictEqual([5n, 2n]);
  });

  test.each([
    ['unused class B extends (5) {}', 'NotAClass'],
    ['final class A {}; unused class B extends A {}', 'NotExtendable'],
    ['class A {}; unused class B extends (A.class) {}', 'NotExtendable'],
    ['unused class A extends B {}; class B {}', 'DefinitionNotEvaluated']
  ])('throw at run time for `%s`', (text, problem) => {
    expect(() => run(text)).toThrow(FlanRuntimeError);

    try {
      run(text);
    } catch (e) {
      expect(/** @type {*} */ (e).problem?.name).toBe(problem);
    }
  });

  test('a superclass with no span which is not a class is located at the class', () => {
    const block = FlanAst.withoutSpans(
      FlanParser.parseBlock('unused class B extends (5) {}'));
    const span  = { path: 'p', start: 7, length: 22 };
    const node  = Block.of([], null, { path: 'p', start: 0, length: 29 }, null,
      [], [FlanAst.withSpan(block.funcs[0], span)]);

    try {
      coreVat.prepareExpression(node).evaluateElseNull(
        new Vat(ImportSources.CORE).globalEnvironment);
      throw new Error('Did not throw.');
    } catch (e) {
      const error = /** @type {*} */ (e);

      expect(error.problem?.name).toBe('NotAClass');
      expect(error.span).toEqual(span);
    }
  });

  test.each([
    ['an initializer', 'class C { unused const x = [][@x] }'],
    ['an assignment', 'class C { unused const x; constructor() { x = [][@x] } }']
  ])('%s with no span is located at the innermost block with one', (label_unused, text) => {
    const outer = { path: 'p', start: 1, length: 80 };
    const inner = { path: 'p', start: 7, length: 20 };
    const isSet = (/** @type {*} */ n) =>
      (n.kind === 'block') && n.statements.some((s) => (s.kind === 'varSet'));
    const block = FlanAst.withoutSpans(
      FlanParser.parseBlock(`${text}\n=> new C()`));
    const node  = FlanAst.withSpan(
      FlanAst.rewritten(block, (n, walk) => (isSet(n)
        ? FlanAst.withSpan(Block.of(
          /** @type {*} */ (n).statements.map((s) => walk(s)),
          /** @type {*} */ (n).result, null, null, [], [],
          /** @type {*} */ (n).resultOpt), inner)
        : null)), outer);
    const env   = new Vat(ImportSources.CORE).globalEnvironment
      .with('Object', FabricClass.OBJECT);

    try {
      coreVat.prepareExpression(node).evaluateElseNull(env);
      throw new Error('Did not throw.');
    } catch (e) {
      expect(/** @type {*} */ (e).catalogMessage)
        .toMatch(/^Index must be an `Int`/);
      expect(/** @type {*} */ (e).span).toEqual(inner);
    }
  });

  test('a class with no `extends` has `Object` as its superclass', () => {
    expect(runJs(`class A { public m() => [super.iota.name == "A",
  super.class == A] }
=> new A().m()`)).toStrictEqual([true, true]);
    expect(runJs(`class A { const x; constructor(x) { super() }; public g() => x }
=> new A(3).g()`)).toBe(3n);
  });

  test('a constructor with no `super(...)` calls `super()` after the '
      + 'initializers', () => {
    expect(() => run(`class A { const n; constructor(n) {}; public g() => n }
class B extends A { const x = 1; constructor(unused y) {}; public g2() => x }
=> new B(5)`)).toThrow('takes 1 argument; got 0');
    expect(runJs(`class A { }
class B extends A { const x; constructor(x) {}; public g() => x }
=> new B(7).g()`)).toBe(7n);
  });

  test('a class with no `constructor` passes `new`\'s arguments on', () => {
    expect(runJs(`class A { const n; constructor(n) {}; public g() => n }
class B extends A { const x = 2; public g2() => [this.g(), x] }
=> new B(5).g2()`)).toStrictEqual([5n, 2n]);
    expect(() => run('class P {}\n=> new P(1)'))
      .toThrow('Method `."op new"()` takes 0 arguments; got 1.');
  });

  test.each([
    // `Int`, `Value`, and `Any`, reached with no prelude.
    ['unused class V extends ((1).class.superclass) {}', 'it is sealed'],
    ['unused class V extends ((1).class.superclass.superclass) {}',
      'it is sealed'],
    ['unused class V extends ((1).class) {}', 'it is final'],
    ['final class A {}; unused class B extends A {}', 'it is final']
  ])('`%s` throws: %s', (text, words) => {
    expect(() => run(text)).toThrow(words);
  });

  test('a call on `super` which finds nothing is a runtime error', () => {
    expect(() => run('class A {}\n'
      + 'class B extends A { public m() => super.z() }\n=> new B().m()'))
      .toThrow('Cannot call `super.z()`: class `A` has no such method.');
  });

  test.each([
    ['class A {}; class B extends A { public m() => super }',
      /except as `super\(...\)` or `super.<name>`/],
    ['class A {}; class B extends A { public m() { super() } }',
      /outside the constructor/],
    ['class A {}; class B extends A { constructor(x) { if (x) { super() } } }',
      /on every path/],
    ['class A {}; class B extends A { constructor() { super(); super() } }',
      /twice/],
    ['super.x', /outside a class's body/],
    ['const super = 1', /reserved word/],
    ['const extends = 1', /reserved word/],
    ['class B extends {}', /must be followed by a class/],
    ['class B extends -Object {}', /must be followed by a class/],
    ['class B extends this.m() {}', /must be followed by a class/],
    ['class B extends f() {}', /class must be a name or be in parentheses/],
    ['class B extends Object.class {}',
      /class must be a name or be in parentheses/],
    ['class B extends (Object)[1] {}',
      /class must be a name or be in parentheses/],
    ['class B extends Object + 1 {}',
      /class must be a name or be in parentheses/],
    ['class B extends Object ? 1 : 2 {}',
      /class must be a name or be in parentheses/],
    ['class B extends Object Int {}', /expected `\{`/]
  ])('throw for `%s`', (text, message) => {
    expect(() => FlanParser.parseBlock(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });

  test('the AST has the superclass, and `super(...)` is a `SuperConstruct`',
    () => {
      const node = FlanParser.parseBlock(
        'class A {}; class B extends A { constructor() { super() } }; => B');
      const b    = /** @type {Class} */ (node.funcs[1]);
      const ctor = /** @type {*} */ (b.instanceConstructor);
      const call = ctor.expr.statements[0];

      expect(b.superclass?.kind).toBe('varRef');
      expect(call.kind).toBe('superConstruct');
      expect(call.args.kind).toBe('literal');
      expect(/** @type {Class} */ (FlanAst.fromValue(b)).superclass?.kind)
        .toBe('varRef');
    });
});

describe('a class\'s parts, one of each class over it', () => {
  /**
   * Evaluates a block's text, giving {@link runJs}'s form with each symbol
   * as its string.
   *
   * @param {string} text The block's statements.
   * @returns {*} The plain form.
   */
  const plain = (text) => {
    const of = (/** @type {*} */ v) => {
      if (Array.isArray(v)) {
        return v.map(of);
      }

      return (v?.typeName === 'symbol') ? v.string : v;
    };

    return of(runJs(text));
  };

  test('each class has its own copies of inherited static variables', () => {
    expect(plain(`
      class A {
        static let count = 0
        static public bump() { count += 1; return count }
        static public get() => count
      }
      class B extends A {}
      A.bump(); A.bump(); B.bump()
      => [A.get(), B.get()]
    `)).toStrictEqual([2n, 1n]);
  });

  test('a class\'s static constructor runs for each class under it', () => {
    expect(plain(`
      let log = []
      class A { static { log = [...log, this.name] } }
      class B extends A { static { log = [...log, [@own, this.name]] } }
      unused class C extends B {}
      => log
    `)).toStrictEqual(['A', 'B', ['own', 'B'], 'C', ['own', 'C']]);
  });

  test('a class has its parts\' state, the topmost first', () => {
    const b = run(`
      class A { unused static const k = this.name }
      class B extends A { unused static const k = 2 }
      => B
    `);

    expect(b.stateEntries.map(([k]) => k)).toStrictEqual(['A.k', 'k']);
  });

  test('a static member class is made per class, in the text\'s order', () => {
    expect(plain(`
      let log = []
      class A {
        unused static const k = 1
        static class I { static { log = [...log, @I] } }
        static { log = [...log, @block] }
        static public i() => I
      }
      class B extends A {}
      => [log, A.i() == B.i()]
    `)).toStrictEqual([['I', 'block', 'I', 'block'], false]);
  });

  test('a class-side reference reads the part of the class it runs for',
    () => {
      expect(plain(`
        class A {
          static const tag = this.name
          public t() => class.tag
          static public st() => A.tag
        }
        class B extends A {}
        => [new A().t(), new B().t(), A.st(), B.st()]
      `)).toStrictEqual(['A', 'B', 'A', 'B']);
    });

  test('a same-named class inside a class reads its own state', () => {
    expect(plain(`
      class K {
        static const v = @outer
        static public get() => K.v
        static public inner() {
          class K { static const v = @inner; static public get() => K.v }
          return K.get()
        }
      }
      => [K.get(), K.inner()]
    `)).toStrictEqual(['outer', 'inner']);
  });
});

describe('class expressions', () => {
  test('make a class where they stand', () => {
    expect(runJs(
      'const P = class { public hi() => 1 }; '
      + '=> [new P().hi(), P.name == @"(anonymous)"]'))
      .toStrictEqual([1n, true]);
  });

  test('bind a named one\'s name in its code only', () => {
    expect(runJs(
      'const Q = (class N { public me() => N }); '
      + 'const n = new Q(); => [n.me() == Q, Q.name == @N]'))
      .toStrictEqual([true, true]);
    expect(() => run('unused const Q = (class N {}); => N'))
      .toThrow(FlanRuntimeError);
  });

  test('bind an anonymous one\'s name, `(anonymous)`, in its code', () => {
    expect(runJs(
      'const C = class { static const k = 3; '
      + 'static public get() => #ident("(anonymous)").k }; => C.get()'))
      .toStrictEqual(3n);
  });

  test('evaluate `extends` where they stand, as for a mixin', () => {
    expect(runJs(
      'class A { public a() => 1 }; '
      + 'fn mix(B) => class extends B { public b() => 2 }; '
      + 'const M = mix(A); const m = new M(); '
      + '=> [m.a(), m.b(), M.superclass == A, mix(A) == M]'))
      .toStrictEqual([1n, 2n, true, false]);
  });

  test('are named `metaclass (anonymous)` on the class side', () => {
    expect(runJs('=> (class {}).class.name == @"metaclass (anonymous)"'))
      .toBe(true);
  });

  test('are a `Class` node in expression position', () => {
    const node = /** @type {*} */ (FlanParser.parseBlock('unused const c = class {}'))
      .vars[0].expr;

    expect(node.kind).toBe('class');
    expect(node.name).toBeNull();
    expect(node.ownName).toBe('(anonymous)');
  });

  test('beginning a statement are parsed as expressions', () => {
    for (const text of ['class C {} + 1; => 2', 'class C {}.name',
      'const x = class C {}.name']) {
      expect(() => FlanParser.parseBlock(text)).toThrow(
        'Cannot use a `class` as an operand without parentheses.');
    }
  });

  test('named and alone, beginning a statement, are class statements', () => {
    const block = /** @type {*} */ (
      FlanParser.parseBlock('class C {}; final class D {}; => [C, D]'));

    expect(block.funcs.map((/** @type {*} */ c) => c.name))
      .toStrictEqual(['C', 'D']);
    expect(runJs('class C { public me() => C }; => new C().me() == C'))
      .toBe(true);
  });

  test('bind their own name only where their code refers to it', () => {
    // Either way, the code sees the class: bound where it refers to it, and
    // with nothing to see where it does not.
    expect(runJs('const C = class { public n() => 1 }; => new C().n()'))
      .toBe(1n);
    expect(runJs(
      'const C = class N { const k; constructor() { k = N }; '
      + 'public get() => k }; => new C().get() == C'))
      .toBe(true);
  });
});

describe('functions\' names', () => {
  test('are `.name`, `(anonymous)` for an anonymous one', () => {
    expect(runJs(
      '=> [(fn f() => 1).name == @f, (fn () => 1).name == @"(anonymous)"]'))
      .toStrictEqual([true, true]);
  });

  test('bind `(anonymous)` in an anonymous function\'s body', () => {
    expect(runJs(
      'const fact = fn (n) => (n <= 1) ? 1 : n * #ident("(anonymous)")(n - 1); '
      + '=> fact(5)'))
      .toBe(120n);
  });

  test('let an inner anonymous function\'s `(anonymous)` hide an outer\'s', () => {
    expect(runJs(
      'const g = fn () => (fn () => #ident("(anonymous)"))(); => g() == g'))
      .toBe(false);
  });

  test('are bound by no constructor, a function of no name', () => {
    expect(runJs(
      'const g = fn () { class K { const v; '
      + 'constructor() { v = #ident("(anonymous)") }; public get() => v }; '
      + 'return new K().get() }; => g() == g'))
      .toBe(true);
  });

  test('an argument of the same name hides', () => {
    expect(runJs('fn f(f) => f; => f(3)')).toBe(3n);
  });
});

describe('mutable (`let`) instance and static variables', () => {
  test('are assigned by the class\'s methods, and keep their values', () => {
    expect(runJs(
      'class C { let n = 0; public bump(k) { n += k; return n } }; '
      + 'const c = new C(); c.bump(2); => [c.bump(3), new C().bump(1)]'))
      .toStrictEqual([5n, 1n]);
  });

  test('are shared with functions made in methods, which get later values', () => {
    expect(runJs(
      'class C { let n = 0; public reader() => fn () => n; '
      + 'public set(v) { n = v } }; '
      + 'const c = new C(); const r = c.reader(); c.set(7); => r()'))
      .toStrictEqual(7n);
  });

  test('start out holding `void` for `let ?x` without an initializer', () => {
    expect(runJs(
      'class C { let ?x; public get() => [?x]; public set(v) { x = ?v } }; '
      + 'const c = new C(); const before = c.get(); c.set(1); '
      + '=> [before, c.get()]'))
      .toStrictEqual([[], [1n]]);
  });

  test('may be assigned more than once in the constructor', () => {
    expect(runJs(
      'class C { let n; constructor(k) { n = 0; let i = k; '
      + 'while (i > 0) { n += i; i -= 1 } }; public get() => n }; '
      + '=> new C(3).get()'))
      .toStrictEqual(6n);
  });

  test('on the static side, are assigned by the static code', () => {
    expect(runJs(
      'class C { static let made = 0; '
      + 'static public make() { made += 1; return new C() }; '
      + 'static public count() => made }; '
      + 'C.make(); C.make(); => C.count()'))
      .toStrictEqual(2n);
  });

  test.each([
    ['class A { let x; public m() => x }',
      /Instance variable `x` has no initializer, and no constructor assigns/],
    ['class A { let x; constructor(a) { while (a) { x = 1 } } }',
      /Cannot assign instance variable `x` here/],
    ['class A { let x = 1; public m(v) { x = ?v } }',
      /Cannot assign with `\?` to `x`/],
    ['class A { const x = 1; public m() { x = 2 } }',
      /Cannot assign to instance variable `x` outside the constructor/],
    ['class A { let x = 1; static public m() { x = 2 } }',
      /Cannot use instance variable `x` in the class's static code/],
    ['class A { static let k = 1; public m() { k = 2 } }',
      /Cannot use static variable `k` outside the class's static code/],
    ['class A { static const k = 1; static public m() { k = 2 } }',
      /Cannot assign to static variable `k` outside a static block/],
    ['class A { let n = 0 }; class B extends A { public m() { n = 1 } }',
      /Cannot assign to undeclared variable `n`/],
    ['class A { let n = 0; public m() { class.n = 1 } }',
      /Cannot assign to `class.n`/],
    ['class A { let static x = 1 }', /`static` after `let`/]
  ])('throw for `%s`', (text, message) => {
    expect(() => run(text)).toThrow(message);
  });

  test('are marked `mutable` in the AST', () => {
    const node = /** @type {*} */ (FlanParser.parseBlock(
      'class C { let a = 1; const b = 2; static let k = 3; '
      + 'public m() => [a, b]; static public s() => k }; => C')).funcs[0];

    expect(node.instanceVars.map((v) => v.mutable ?? false))
      .toStrictEqual([true, false]);
    expect(node.staticVars[0].mutable).toBe(true);
  });
});

describe('`final` methods', () => {
  test('are inherited and callable', () => {
    expect(runJs(
      'class A { final public m() => 1; public n() => 2 }; '
      + 'class B extends A { public n() => 3 }; '
      + '=> [new B().m(), new B().n()]'))
      .toStrictEqual([1n, 3n]);
  });

  test('are noted in the AST, by side', () => {
    const node = /** @type {*} */ (FlanParser.parseBlock(
      'class C { final public m() => 1; public n() => 2; '
      + 'static final public "get s"() => 3 }; => C')).funcs[0];

    expect(node.finalMethodNames).toStrictEqual(['m']);
    expect(node.staticFinalMethodNames).toStrictEqual(['get s']);
  });

  test.each([
    ['class A { final public m() => 1 }; '
      + 'unused class B extends A { public m() => 2 }',
    /Cannot override final method `m` of class `A` in class `B`/],
    ['class A { final public m() => 1 }; class B extends A {}; '
      + 'unused class C extends B { public m() => 2 }',
    /Cannot override final method `m` of class `A` in class `C`/],
    ['class A { static final public s() => 1 }; '
      + 'unused class B extends A { static public s() => 2 }',
    /Cannot override final static method `s` of class `A` in class `B`/]
  ])('throw for an override, as the class is made: `%s`', (text, message) => {
    expect(() => run(text)).toThrow(FlanRuntimeError);
    expect(() => run(text)).toThrow(message);
  });

  test('a static method may share a `final` method\'s name', () => {
    expect(runJs(
      'class A { final public m() => 1 }; '
      + 'class B extends A { static public m() => 2 }; '
      + '=> [new B().m(), B.m()]'))
      .toStrictEqual([1n, 2n]);
  });

  test.each([
    ['class A { public final m() => 1 }', /`final` after `public`/],
    ['class A { final static public m() => 1 }', /`static` after `final`/],
    ['class A { final fn m() => 1 }', /expected `public` or `class` after/]
  ])('throw for the modifiers out of order: `%s`', (text, message) => {
    expect(() => run(text)).toThrow(FlanSyntaxError);
    expect(() => run(text)).toThrow(message);
  });
});

describe('member classes', () => {
  const OUTER = `
    class Outer {
      const n
      constructor(n) {}
      fn twice() => n * 2
      class Inner { public get() => [n, twice()] }
      public make() => new Inner()
      public cls() => Inner
    }
  `;

  test('see the outer object\'s variables and helpers', () => {
    expect(runJs(`${OUTER}
      => new Outer(3).make().get()`))
      .toStrictEqual([3n, 6n]);
  });

  test('are made per object', () => {
    expect(runJs(`${OUTER}
      const a = new Outer(1)
      const b = new Outer(2)
      => [a.cls() == b.cls(), a.cls() == a.cls(),
        a.make() instanceof a.cls(), a.make() instanceof b.cls()]`))
      .toStrictEqual([false, true, true, false]);
  });

  test('are named by their names', () => {
    expect(run(`${OUTER}
      => new Outer(1).cls().name`))
      .toStrictEqual(new FabricSymbol('Inner'));
  });

  test('static ones are made once per class, with its static state', () => {
    expect(runJs(`
      class Outer {
        static const k = 5
        static class S { public get() => k }
        static public make() => new S()
        public viaClass() => class.S
      }
      => [Outer.make().get(), new Outer().viaClass() == Outer.make().class]`))
      .toStrictEqual([5n, true]);
  });

  test('may extend each other, and be `final`', () => {
    expect(runJs(`
      class O {
        class A { public m() => 1 }
        class B extends A { public n() => 2 }
        public f() => [new B().m(), new B().n()]
      }
      => new O().f()`))
      .toStrictEqual([1n, 2n]);
    expect(() => run(
      'class O { final class I {}; unused class J extends I {}; '
      + 'public f() => 1 }; '
      + 'new O()'))
      .toThrow(/Cannot extend class `I`: it is final/);
  });

  test('are slots the constructor assigns, in the AST', () => {
    const node = /** @type {*} */ (FlanParser.parseBlock(
      'class C { const a = 1; class I {}; fn h() => 1; static class S {}; '
      + 'public m() => [a, I, h()]; static public s() => S }; => C'))
      .funcs[0];
    const ctor = node.instanceConstructor;

    expect(node.instanceVars.map((/** @type {*} */ v) =>
      [v.name, v.memberClass])).toStrictEqual([['a', false], ['I', true]]);
    expect(node.instanceFuncs.map((f) => f.kind)).toStrictEqual(['function']);
    expect(node.staticFuncs).toStrictEqual([]);
    expect(node.staticVars.map((/** @type {*} */ v) =>
      [v.name, v.memberClass])).toStrictEqual([['S', true]]);
    expect(ctor.expr.statements.map((st) => [st.kind, st.name, st.expr.kind]))
      .toStrictEqual([['varSet', 'a', 'literal'], ['varSet', 'I', 'class']]);
    expect(node.staticConstructor.expr.statements.map((st) =>
      [st.kind, st.name, st.expr.kind]))
      .toStrictEqual([['varSet', 'S', 'class']]);
  });

  test('are made in the text\'s order, before the constructor\'s body', () => {
    expect(runJs(`
      let log = []
      fn note(x) { log = log.append(x); return x }
      fn sup(tag) { note(tag); return Object }
      class O {
        unused const a = note(1)
        unused class I extends (sup(2)) {
          unused static const s = note(3)
          static { note(4) }
        }
        unused const b = note(5)
        constructor() { note(6) }
      }
      new O()
      => log`))
      .toStrictEqual([1n, 2n, 3n, 4n, 5n, 6n]);
  });

  test('may use, once the object is made, any of its state', () => {
    expect(runJs(`
      class O {
        class I { public get() => [n, h()] }
        const n
        fn h() => n + 1
        constructor(n) {}
        public get() => new I().get()
      }
      => new O(4).get()`))
      .toStrictEqual([4n, 5n]);
  });

  test.each([
    ['class O { class I {}; const k; constructor() { const x = I; k = 1 } }',
      /Cannot use member class `I` before every instance variable is assigned/],
    ['class O { class I {}; static public f() => I }',
      /Cannot use member class `I` in the class's static code/],
    ['class O { static class I {}; public f() => I }',
      /Cannot use static member class `I` outside the class's static code/],
    ['class O { class {} }', /Cannot declare a member class without a name/],
    ['class O { class I {}; fn I() => 1 }', /Cannot declare `I` twice/],
    ['class O { const I; class I {} }', /Cannot declare `I` twice/],
    ['class O { class J extends I {}; class I {} }',
      /Cannot use member class `I` before it is made/],
    ['class O { class I {}; class J extends (I.k) {}; const k = 1 }',
      /Cannot use member class `I` before every instance variable is assigned/],
    ['class O { class I { static const s = k }; const k = 3 }',
      /Cannot use instance variable `k` before it is assigned/],
    ['class O { const n; class I { static const s = n }; constructor(n) {} }',
      /Cannot use instance variable `n` as member class `I` is made: only the constructor assigns it/],
    ['class O { class I { static const s = h() }; const k = 1; fn h() => k }',
      /Cannot use helper function `h` before every instance variable is assigned/],
    ['class O { class I { static fn g() => 1; static { g() } }; const k = 1 }',
      /Cannot use static helper function `g` before every instance variable is assigned/],
    ['class O { class I { static const i = new I() }; const k = 1 }',
      /Cannot use member class `I` before every instance variable is assigned/],
    ['class O { class I { public f() => y }; constructor(y) {} }',
      /Cannot use `y` in member class `I`: the constructor declares an argument/],
    ['class O { class I {}; constructor(I) {} }',
      /Cannot declare `I` in the constructor: it is a member class's name/]
  ])('throw for `%s`', (text, message) => {
    expect(() => run(text)).toThrow(message);
  });
});
