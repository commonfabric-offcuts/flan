import {
  FabricClass, FabricInt, FabricSymbol, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Class, FlanAst } from '@this/flan-ast';
import { FlanRuntime, ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Evaluates a block's text, without its braces, in a new vat's standard
 * global environment, giving the result, or `null` for `void`.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return FlanRuntime.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(vat.globalEnvironment);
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
    const ?label
    const size = 2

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

  test('the constructor assigns on each path, and may then use `this`', () => {
    expect(runJs(`class R {
        const lo
        const hi
        constructor(a, b) {
          if (a < b) { lo = a; hi = b } else { lo = b; hi = a }
          const w = this.width()
          if (w < 0) { throw #bad@1(w) }
        }
        public width() => hi - lo
      }
      => [new R(1, 5).width(), new R(5, 1).width()]`)).toStrictEqual([4n, 4n]);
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

describe('class statements, parsed', () => {
  test('parse to a `Class` among the block\'s `funcs`', () => {
    const block = /** @type {*} */ (FlanParser.parseBlock(POINT));
    const node  = block.funcs[0];

    expect(node).toBeInstanceOf(Class);
    expect(node.name).toBe('Point');
    expect(node.vars.map((/** @type {*} */ v) => v.name))
      .toStrictEqual(['x', 'y', 'label', 'size']);
    expect(node.vars[2].opt).toBe(true);
    expect(node.vars[3].expr).toBeDefined();
    expect(node.construct.params.map((/** @type {*} */ p) => p.name))
      .toStrictEqual(['x', 'y', 'label']);
    expect(node.methods.map((/** @type {*} */ m) => m.name))
      .toStrictEqual(['getX', 'getY', 'plus', 'me', 'scaler']);
    expect(node.funcs.map((/** @type {*} */ f) => f.name))
      .toStrictEqual(['scale']);
  });

  test('round-trip through their value', () => {
    const block = FlanParser.parseBlock(POINT);

    expect(FlanAst.fromValue(block)).toStrictEqual(block);
  });

  test.each([
    ['this', /`this` except/],
    ['class A { const x }', /no constructor assigns it/],
    ['class A { const x; constructor(a) { if (a) { x = 1 } } }',
      /not assigned on every path/],
    ['class A { const x; constructor(a) { x = 1; x = 2 } }', /twice/],
    ['class A { const x; constructor(a) { this; x = a } }',
      /`this` before every/],
    ['class A { const x = 1; public m() { x = 2 } }', /outside the constructor/],
    ['class A { const x = 1; public x() => 1 }', /like an instance variable/],
    ['class A { public hash() => 1 }', /every object has/],
    ['class A { const x; constructor(x) { return } }', /`return` in a constructor/],
    ['const c = class A {}', /`class` except/]
  ])('reject `%s`', (text, message) => {
    expect(() => FlanParser.parseBlock(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });
});
