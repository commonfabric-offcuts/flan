/**
 * Tests for flat closure capture, lexical slot reuse, and edge cases across
 * functions, `let` cells, classes, breakers, `try`/`catch`, and external host
 * environments.
 */

import { FabricClass, FabricInt } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';
import { Variable } from '#p/Variable';

/** The vat this file's code is prepared in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Evaluates a block's text in a new vat with `Object` bound.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result value, or `null` for `void`.
 */
const run = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return coreVat.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(
      vat.globalEnvironment.with('Object', FabricClass.OBJECT));
};

/**
 * Extracts plain JS values from a Fabric array of ints/booleans/strings.
 *
 * @param {*} value The value.
 * @returns {*} Its JS form.
 */
const toJs = (value) => {
  if (value?.typeName === 'array') {
    const items  = value.items();
    const result = [];

    while (items.next()) {
      result.push(toJs(items.element));
    }

    return result;
  }

  return (value?.typeName === 'symbol')
    ? value.string
    : (value?.value ?? value);
};

describe('flat closures', () => {
  test('captures variables across three nested function levels', () => {
    const result = run(`
      const base = 100
      let sum = 0
      fn outer(a) {
        const b = a * 2
        fn mid(c) {
          return fn (d) {
            sum += base + b + c + d
            return sum
          }
        }
        return mid
      }
      const f = outer(5)(3)
      const first = f(1)
      const second = f(2)
      => [first, second, sum]
    `);

    expect(toJs(result)).toStrictEqual([114n, 229n, 229n]);
  });

  test('captures per-iteration `const` and `let` inside a `while` loop', () => {
    const result = run(`
      let constFns = []
      let letFns = []
      let i = 0
      while (i < 3) {
        const c = i * 10
        let v = i
        constFns = [...constFns, fn () => c]
        letFns = [...letFns, fn () { v += 1; return v }]
        i += 1
      }
      => [
        constFns[0](), constFns[1](), constFns[2](),
        letFns[0](), letFns[0](), letFns[1](), letFns[2]()
      ]
    `);

    expect(toJs(result)).toStrictEqual([0n, 10n, 20n, 1n, 2n, 2n, 3n]);
  });

  test('reuses local slots across disjoint sibling blocks without clobbering', () => {
    const result = run(`
      const outer = 10
      const f1 = { const x = 1; const y = 2; => fn () => x + y + outer }
      const f2 = { const a = 30; const b = 40; => fn () => a + b + outer }
      => [f1(), f2(), outer]
    `);

    expect(toJs(result)).toStrictEqual([13n, 80n, 10n]);
  });

  test('captures self-reference in named and anonymous function expressions', () => {
    const result = run(`
      const makeNamed = fn self(n) {
        if (n <= 0) { return 0 }
        const step = fn () => self(n - 1)
        return n + step()
      }
      const makeAnon = fn (n) {
        if (n <= 0) { return 0 }
        fn step() => #ident("(anonymous)")(n - 1)
        return n + step()
      }
      => [makeNamed(5), makeAnon(4)]
    `);

    expect(toJs(result)).toStrictEqual([15n, 10n]);
  });

  test('captures `this`, `super`, `class`, and `StaticRef` inside nested closures', () => {
    const result = run(`
      class Base {
        static const TAG = 7
        const x
        constructor(x) {}
        public val() => x
        public readTag() => (fn () => class.TAG)()
      }
      class Sub extends Base {
        static const SUB_TAG = 11
        const y
        constructor(x, y) {
          super(x)
        }
        public val() => y
        public nested() => fn () => fn () => [this.val(), super.val(), class.SUB_TAG]
      }
      const s = new Sub(3, 9)
      => [s.readTag(), ...(s.nested()()())]
    `);

    expect(toJs(result)).toStrictEqual([7n, 9n, 3n, 11n]);
  });

  test('handles `DefinitionNotEvaluated` and surviving closures in a class run', () => {
    const result = run(`
      let ?saved
      let ?caught
      class Base {}
      fn helper() {
        saved = fn () => Later
        try {
          unused const x = Later
        } catch (e) {
          caught = e.problem.tag
        }
        return Base
      }
      unused class Sub extends helper() {}
      class Later {
        static public id() => 42
      }
      => [caught, saved().id()]
    `);

    expect(toJs(result))
      .toStrictEqual(['core.problem.DefinitionNotEvaluated@1', 42n]);
  });

  test('captures a named `break` across nested functions', () => {
    const result = run(`
      const out = block done {
        const f = fn () => fn () { break done 99 }
        f()()
        => 0
      }
      => out
    `);

    expect(toJs(result)).toBe(99n);
  });

  test('captures a `catch` binding in a closure', () => {
    const result = run(`
      const f = try {
        throw #oops@1(5)
      } catch (err) {
        => fn () => err.problem.payload
      }
      => f()
    `);

    expect(toJs(result)).toBe(5n);
  });

  test('defers unbound external variable error until the closure is called', () => {
    const vat = new Vat(ImportSources.CORE);
    const fn  = coreVat.prepareExpression(
      FlanParser.parseExpression('fn () => zork'))
      .evaluate(vat.globalEnvironment);

    expect(() => /** @type {*} */ (fn).call([], null))
      .toThrow(FlanRuntimeError);
    expect(() => /** @type {*} */ (fn).call([], null))
      .toThrow('Unbound variable: `zork`.');
  });

  test('captures external `Variable` cells and sees later host mutations', () => {
    const vat  = new Vat(ImportSources.CORE);
    const cell = new Variable(new FabricInt(1n));
    const env  = vat.globalEnvironment.withVariable('ext', cell);
    const fn   = coreVat.prepareExpression(
      FlanParser.parseExpression('fn () => ext'))
      .evaluate(env);

    expect(/** @type {FabricInt} */ (
      /** @type {*} */ (fn).call([], null)).value).toBe(1n);
    cell.value = new FabricInt(99n);
    expect(/** @type {FabricInt} */ (
      /** @type {*} */ (fn).call([], null)).value).toBe(99n);
  });

  test('captures external `void` binding from host `Environment`', () => {
    const vat = new Vat(ImportSources.CORE);
    const env = Environment.EMPTY.withVoid('x');
    const fn  = coreVat.prepareExpression(
      FlanParser.parseExpression('fn () => x ?? 7'))
      .evaluate(vat.globalEnvironment.withVoid('x'));

    expect(/** @type {FabricInt} */ (coreVat.prepareExpression(
      FlanParser.parseExpression('x ?? 3')).evaluate(env)).value).toBe(3n);
    expect(/** @type {FabricInt} */ (
      /** @type {*} */ (fn).call([], null)).value).toBe(7n);
  });
});
