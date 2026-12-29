import {
  FabricArray, FabricBoolean, FabricInt, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';
import { Utf8 } from '@this/util';

import { ImportSources } from '#x/ImportSources';
import { ReplSession } from '#x/ReplSession';
import { StandardImports } from '#x/StandardImports';
import { Vat } from '#x/Vat';
import { VatMaker } from '#x/VatMaker';

/**
 * Evaluates one text entry in a `ReplSession`, parsing it with the session's
 * current prior bindings and namespace imports.
 *
 * @param {ReplSession} session The session.
 * @param {string} text The entry text.
 * @returns {*} The evaluated value, or `null` for `void`.
 */
function evalEntry(session, text) {
  const { program, topBlocks } = FlanParser.parseReplEntry(
    text, null, session.priorBindings, session.namespaceImports);

  return session.evaluate(program, { topBlocks });
}

describe('ReplSession', () => {
  test('persists `const`, `const ?`, `let`, `let ?`, and implicit assignments across entries', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    expect(evalEntry(session, 'const a = 10')).toBeNull();
    expect(evalEntry(session, 'const ?empty = {}[@missing]')).toBeNull();
    expect(evalEntry(session, 'let b = 20')).toBeNull();
    expect(evalEntry(session, 'let ?c')).toBeNull();
    expect(evalEntry(session, 'd = 30')).toBeNull();

    expect(evalEntry(session, 'a + b + d')).toEqual(new FabricInt(60n));
    expect(evalEntry(session, 'empty ?? @none')).toEqual(
      new FabricSymbol('none'));
    expect(evalEntry(session, 'c ?? @none')).toEqual(new FabricSymbol('none'));

    evalEntry(session, 'b = 25');
    evalEntry(session, 'c = 5');
    evalEntry(session, 'd += 2');
    expect(evalEntry(session, 'a + b + c + d')).toEqual(new FabricInt(72n));

    evalEntry(session, 'c = ?({}[@x])');
    expect(evalEntry(session, 'c ?? @gone')).toEqual(new FabricSymbol('gone'));

    // Implicitly declared `d` behaves identically to `let d`: cannot be
    // declared again.
    expect(() => evalEntry(session, 'let d = 1')).toThrow(FlanSyntaxError);
    expect(() => evalEntry(session, 'const d = 1')).toThrow(FlanSyntaxError);
  });

  test('produces the last expression of an entry with or without `;`, allowing `void`', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    expect(evalEntry(session, '1 + 2;')).toEqual(new FabricInt(3n));
    expect(evalEntry(session, 'const z = 10; z + 5')).toEqual(new FabricInt(15n));
    expect(evalEntry(session, 'const w = z * 2; w + 1;')).toEqual(new FabricInt(21n));

    // A trailing expression that evaluates to `void` produces `null` cleanly.
    expect(evalEntry(session, 'const k = 1; if (k < 0) { => k }')).toBeNull();
    expect(evalEntry(session, 'k')).toEqual(new FabricInt(1n));

    // Explicit `=>` still rejects `void`.
    expect(() => evalEntry(session, 'const m = 1; => if (m < 0) { => m }'))
      .toThrow(FlanRuntimeError);
  });

  test('enforces guards on `let` and `let ?` across entries and inside closures', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let n :: Int = 1');
    evalEntry(session, 'let m :: ?String');
    evalEntry(session, 'fn setN(v) { n = v }');
    evalEntry(session, 'fn getN() => n');

    evalEntry(session, 'n = 42');
    expect(evalEntry(session, 'getN()')).toEqual(new FabricInt(42n));

    expect(() => evalEntry(session, 'n = "bad"')).toThrow(FlanRuntimeError);
    expect(() => evalEntry(session, 'setN("bad")')).toThrow(FlanRuntimeError);
    expect(evalEntry(session, 'n')).toEqual(new FabricInt(42n));

    evalEntry(session, 'm = "ok"');
    expect(evalEntry(session, 'm')).toEqual(new FabricString('ok'));
    expect(() => evalEntry(session, 'm = 99')).toThrow(FlanRuntimeError);
    evalEntry(session, 'm = ?({}[@x])');
    expect(evalEntry(session, 'm ?? @void')).toEqual(new FabricSymbol('void'));
  });

  test('throws for using a `let` from an earlier entry as a guard (`MutableGuard`)', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let G = Int');
    expect(() => evalEntry(session, 'const x :: G = 1'))
      .toThrow(/Cannot use `G` as a guard: it is a `let` variable\./);

    evalEntry(session, 'const C = Int');
    evalEntry(session, 'const x :: C = 1');
    expect(evalEntry(session, 'x')).toEqual(new FabricInt(1n));
  });

  test('supports functions, mutual recursion in one entry, and throws for a second declaration of an `fn`', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'fn f() => 1\nfn g() => f()');
    evalEntry(session, 'fn h() => f()');
    expect(evalEntry(session, '[g(), h()]'))
      .toEqual(new FabricArray([new FabricInt(1n), new FabricInt(1n)]));

    expect(() => evalEntry(session, 'fn f() => 2')).toThrow(FlanSyntaxError);

    evalEntry(session,
      'fn even1(n) => (n == 0) ? true : odd1(n - 1)\n'
      + 'fn odd1(n) => (n == 0) ? false : even1(n - 1)');
    expect(evalEntry(session, 'even1(6)').value).toBe(true);
    expect(evalEntry(session, 'odd1(6)').value).toBe(false);
  });

  test('persists classes (including mixed `fn`/`class` runs) and allows subclassing across entries', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session,
      'fn makePoint(x) => new Point(x)\n'
      + 'class Point {\n  const x\n  constructor(x) {}\n  public getX() => x\n}');
    evalEntry(session, 'const p = makePoint(7)');
    expect(evalEntry(session, 'p.getX()')).toEqual(new FabricInt(7n));

    evalEntry(session,
      'class DoublePoint extends Point {\n'
      + '  constructor(x) { super(x) }\n'
      + '  public doubled() => this.getX() * 2\n'
      + '}');
    expect(evalEntry(session, '(new DoublePoint(5)).doubled()'))
      .toEqual(new FabricInt(10n));

    expect(() => evalEntry(session, 'class Point {}')).toThrow(FlanSyntaxError);
  });

  test('allows hiding a granted name once, then enforces program redeclaration rules', () => {
    const vat     = new Vat(StandardImports.of({ args: [new FabricString('hi')] }));
    const session = new ReplSession(vat);

    expect(evalEntry(session, 'args[0]')).toEqual(new FabricString('hi'));
    expect(() => evalEntry(session, 'args += 1')).toThrow(FlanSyntaxError);

    evalEntry(session, 'args = 5');
    expect(evalEntry(session, 'args')).toEqual(new FabricInt(5n));
    evalEntry(session, 'args += 2');
    expect(evalEntry(session, 'args')).toEqual(new FabricInt(7n));
    expect(() => evalEntry(session, 'const args = 9')).toThrow(FlanSyntaxError);
  });

  test('persists named and namespace imports across entries', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'import { fval1 } from core:dataFormats');
    expect(evalEntry(session, 'fval1.parse("[1, 2]")'))
      .toEqual(new FabricArray([new FabricInt(1n), new FabricInt(2n)]));

    evalEntry(session, 'import df from core:dataFormats');
    expect(evalEntry(session, 'df.fval1.parse("{ a: 7 }")[@a]'))
      .toEqual(new FabricInt(7n));

    expect(() => evalEntry(session, 'import bad from core:nope'))
      .toThrow(FlanRuntimeError);
    expect(() => evalEntry(session, 'import { nope } from core:dataFormats'))
      .toThrow(FlanRuntimeError);
    expect(session.priorBindings.has('bad')).toBe(false);
    expect(session.priorBindings.has('nope')).toBe(false);
  });

  test('does not commit new declarations when an entry fails halfway', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let count = 0');
    expect(() => evalEntry(session,
      'const a = 1\ncount += 1\nconst b = [1][@x]')).toThrow(FlanRuntimeError);

    // Side effect on existing `let` happened, but new `const a` was not
    // committed.
    expect(evalEntry(session, 'count')).toEqual(new FabricInt(1n));
    expect(session.priorBindings.has('a')).toBe(false);

    // Re-running with the fix works without a duplicate-declaration error.
    evalEntry(session, 'const a = 1\nconst b = 2');
    expect(evalEntry(session, 'a + b')).toEqual(new FabricInt(3n));
  });

  test('tracks `_` for non-`void` values and stops once the user declares `_`', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    expect(evalEntry(session, '_ ?? @none')).toEqual(new FabricSymbol('none'));
    expect(evalEntry(session, '10 + 5')).toEqual(new FabricInt(15n));
    expect(evalEntry(session, '_ * 2')).toEqual(new FabricInt(30n));

    // A `void` entry leaves `_` unchanged.
    evalEntry(session, 'const saved = _');
    expect(evalEntry(session, '[saved, _]'))
      .toEqual(new FabricArray([new FabricInt(30n), new FabricInt(30n)]));

    // Explicitly declaring `_` disables automatic updates.
    evalEntry(session, 'const _ = 999');
    expect(session.hasAutoLastValue).toBe(false);
    expect(evalEntry(session, '1 + 2')).toEqual(new FabricInt(3n));
    expect(evalEntry(session, '_')).toEqual(new FabricInt(999n));
    expect(() => evalEntry(session, 'let _ = 1')).toThrow(FlanSyntaxError);
  });

  test('exports bindings across interleaved top-level blocks and isolates user blocks', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    expect(evalEntry(session, '{ const secret = 1; => secret }'))
      .toEqual(new FabricInt(1n));
    expect(session.priorBindings.has('secret')).toBe(false);

    expect(evalEntry(session, 'const z = 10; { const inner = z + 1; => inner }'))
      .toEqual(new FabricInt(11n));
    expect(session.priorBindings.has('z')).toBe(true);
    expect(session.priorBindings.has('inner')).toBe(false);

    expect(evalEntry(session,
      'const a = 1\nlet b = a + 1\nb += 3\nfn f() => b\nconst c = f() * 2\nc'))
      .toEqual(new FabricInt(10n));
    expect(evalEntry(session, '[a, b, f(), c]')).toEqual(new FabricArray([
      new FabricInt(1n), new FabricInt(5n),
      new FabricInt(5n), new FabricInt(10n)
    ]));
  });

  test.each([
    ['a `const` initializer', 'class A { const x = 3; public get() => x }'],
    ['a `let` initializer', 'class A { let x = 3; public get() => x }'],
    ['a guarded `const` initializer',
      'class A { const x :: Int = 3; public get() => x }'],
    ['a guarded `let` initializer',
      'class A { let x :: Int = 3; public get() => x }'],
    ['an assignment in the constructor',
      'class A { const x; constructor() { x = 3 }; public get() => x }'],
    ['an assignment before `super()`',
      'class A { const x; constructor() { x = 3; super() }\n'
      + 'public get() => x }'],
    ['an assignment after `super()`',
      'class A { const x; constructor() { super(); x = 3 }\n'
      + 'public get() => x }'],
    ['a guarded variable assigned in the constructor',
      'class A { let x :: Int = 1; constructor() { super(); x = 3 }\n'
      + 'public get() => x }'],
    ['an initializer in a superclass and in a subclass',
      'class B { const b = 1; public getB() => b }\n'
      + 'class A extends B { const x = 2; public get() => x + this.getB() }'],
    ['an initializer in a member class',
      'class A { let x = 1; class I { const y = 2; public sum() => x + y }\n'
      + 'public get() => (new I()).sum() }'],
    ['an initializer in a class expression',
      'const A = class { const x = 3; public get() => x }']
  ])('makes an object of a class with %s', (label_unused, text) => {
    const session = new ReplSession(new Vat(ImportSources.CORE));
    const value   = new FabricInt(3n);

    evalEntry(session, text);
    expect(evalEntry(session, 'new A().get()')).toEqual(value);
    evalEntry(session, 'const a = new A()');
    expect(evalEntry(session, 'a.get()')).toEqual(value);
  });

  test('checks the guards of instance variables that have initializers', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'class Bad { const x :: Int = "no"; public get() => x }');
    expect(() => evalEntry(session, 'new Bad()')).toThrow(FlanRuntimeError);

    evalEntry(session,
      'class Good {\n'
      + '  let x :: Int = 1\n'
      + '  public set(v) { x = v }\n'
      + '  public get() => x\n'
      + '}\n'
      + 'const good = new Good()');
    expect(() => evalEntry(session, 'good.set("no")')).toThrow(FlanRuntimeError);
    expect(evalEntry(session, 'good.get()')).toEqual(new FabricInt(1n));
  });
});

describe('ReplSession checkpoints', () => {
  /**
   * Simulates a `Ctrl-C` (`ERR_SCRIPT_EXECUTION_INTERRUPTED`) thrown partway
   * through an entry by running `mutate` inside `session.evaluate()` and then
   * throwing an interrupt error from the `run` wrapper.
   *
   * @param {ReplSession} session The session.
   * @param {string} text The entry text to execute before interrupting.
   */
  function evalAndInterrupt(session, text) {
    const { program, topBlocks } = FlanParser.parseReplEntry(
      text, null, session.priorBindings, session.namespaceImports);

    expect(() => session.evaluate(program, {
      topBlocks,
      run: (fn) => {
        fn();
        const err = new Error('Script execution was interrupted by `SIGINT`');

        /** @type {*} */ (err).code = 'ERR_SCRIPT_EXECUTION_INTERRUPTED';
        throw err;
      }
    })).toThrow(/interrupted/);
  }

  test('restores top-level, captured, guarded, instance, and static variables on stack overflow and Ctrl-C, but not on ordinary `throw`', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let top = 1');
    evalEntry(session,
      'fn makeCounter() {\n'
      + '  let cap = 10\n'
      + '  => { inc: fn () { cap += 1; => cap }, get: fn () => cap }\n'
      + '}\n'
      + 'const counter = makeCounter()');
    evalEntry(session, 'let guarded :: Int = 100');
    evalEntry(session,
      'class Widget {\n'
      + '  static let total = 1000\n'
      + '  let count = 0\n'
      + '  constructor(n) { count = n }\n'
      + '  public bump() { count += 1; class.bumpTotal() }\n'
      + '  public getCount() => count\n'
      + '  static public bumpTotal() { total += 1 }\n'
      + '  static public getTotal() => total\n'
      + '}\n'
      + 'const w = new Widget(50)');
    evalEntry(session, 'fn overflow(n) => overflow(n + 1)');

    const snapshot = () => evalEntry(session,
      '[top, counter[@get](), guarded, w.getCount(), Widget.getTotal()]');
    const ints     = (/** @type {Array<number>} */ xs) =>
      new FabricArray(xs.map((n) => new FabricInt(BigInt(n))));

    expect(snapshot()).toEqual(ints([1, 10, 100, 50, 1000]));

    // 1. Stack overflow rolls back every mutated cell.
    expect(() => evalEntry(session,
      'top = 2\n'
      + 'counter[@inc]()\n'
      + 'guarded = 200\n'
      + 'w.bump()\n'
      + 'overflow(0)')).toThrow(RangeError);
    expect(snapshot()).toEqual(ints([1, 10, 100, 50, 1000]));

    // 2. Ctrl-C rolls back every mutated cell.
    evalAndInterrupt(session,
      'top = 3\n'
      + 'counter[@inc]()\n'
      + 'guarded = 300\n'
      + 'w.bump()');
    expect(snapshot()).toEqual(ints([1, 10, 100, 50, 1000]));

    // 3. Ordinary `throw "bad"` unwinds cleanly and keeps assignments.
    expect(() => evalEntry(session,
      'top = 4\n'
      + 'counter[@inc]()\n'
      + 'guarded = 400\n'
      + 'w.bump()\n'
      + 'throw "bad"')).toThrow(FlanRuntimeError);
    expect(snapshot()).toEqual(ints([4, 11, 400, 51, 1001]));

    // 4. Subsequent crash restores back to the post-`throw` checkpoint.
    expect(() => evalEntry(session,
      'top = 9\n'
      + 'guarded = 900\n'
      + 'overflow(0)')).toThrow(RangeError);
    expect(snapshot()).toEqual(ints([4, 11, 400, 51, 1001]));

    // Guard invariant still holds after rollback.
    expect(() => evalEntry(session, 'guarded = "nope"'))
      .toThrow(FlanRuntimeError);
    expect(evalEntry(session, 'guarded')).toEqual(new FabricInt(400n));
  });

  test('rolls back a reference leaked by a crashing constructor', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let ?leaked');
    evalEntry(session, 'fn overflow(n) => overflow(n + 1)');

    expect(() => evalEntry(session,
      'class HalfMade {\n'
      + '  let x = 1\n'
      + '  const y\n'
      + '  constructor() {\n'
      + '    leaked = fn () => x\n'
      + '    overflow(0)\n'
      + '    y = 42\n'
      + '  }\n'
      + '  public getY() => y\n'
      + '}\n'
      + 'new HalfMade()')).toThrow(RangeError);

    expect(evalEntry(session, 'leaked ?? @clean'))
      .toEqual(new FabricSymbol('clean'));
    expect(session.priorBindings.has('HalfMade')).toBe(false);
  });

  describe('objects of a class whose constructor takes no arguments', () => {
    /**
     * Makes a session with a function `overflow()` that overflows the stack,
     * a `let` variable `count`, and a class `Pair` whose instance variables
     * are all initialized, in an object `kept`.
     *
     * @returns {ReplSession} The session.
     */
    const makeSession = () => {
      const session = new ReplSession(new Vat(ImportSources.CORE));

      evalEntry(session, 'fn overflow(n) => overflow(n + 1)');
      evalEntry(session, 'let count = 0');
      evalEntry(session,
        'class Pair {\n'
        + '  let a = 1\n'
        + '  let b :: Int = 2\n'
        + '  public set(x, y) { a = x; b = y }\n'
        + '  public get() => [a, b]\n'
        + '}');
      evalEntry(session, 'let kept = new Pair()');
      evalEntry(session, 'kept.set(10, 20)');
      return session;
    };

    const ints = (/** @type {Array<number>} */ ...xs) =>
      new FabricArray(xs.map((n) => new FabricInt(BigInt(n))));

    test('logs an assignment of a variable which was assigned before', () => {
      const session = makeSession();

      evalEntry(session, 'kept.set(1, 2)');
      expect(session.lastUndoLogSize).toBe(2);
    });

    test('logs no assignment of a variable of an object which it makes', () => {
      const session = makeSession();

      evalEntry(session, 'new Pair().set(1, 2)');
      expect(session.lastUndoLogSize).toBe(0);
    });

    test('restores variables when the entry crashes after the construction', () => {
      const session = makeSession();

      expect(() => evalEntry(session,
        'kept.set(11, 21)\n'
        + 'kept = new Pair()\n'
        + 'kept.set(12, 22)\n'
        + 'count = 1\n'
        + 'overflow(0)')).toThrow(RangeError);
      expect(evalEntry(session, 'kept.get()')).toEqual(ints(10, 20));
      expect(evalEntry(session, 'count')).toEqual(new FabricInt(0n));

      // The session goes on, and can do it all again.
      evalEntry(session, 'kept = new Pair()');
      expect(evalEntry(session, 'kept.get()')).toEqual(ints(1, 2));
    });

    test('restores variables when the entry is interrupted after the construction', () => {
      const session = makeSession();

      evalAndInterrupt(session,
        'kept.set(11, 21); kept = new Pair(); count = 1');
      expect(evalEntry(session, 'kept.get()')).toEqual(ints(10, 20));
      expect(evalEntry(session, 'count')).toEqual(new FabricInt(0n));
    });

    test.each([
      ['an initializer',
        '{ const x = touch(); const y = overflow(0); '],
      ['a guarded initializer',
        '{ const x :: Int = touch(); let y :: Int = overflow(0); '],
      ['an assignment before `super()`',
        '{ const x; let y; constructor() '
        + '{ x = touch(); y = overflow(0); super() }; '],
      ['an assignment after `super()`',
        '{ const x; let y; constructor() '
        + '{ super(); x = touch(); y = overflow(0) }; '],
      ['the superclass\'s construction',
        'extends Crashing { const x = touch(); const y = 1; ']
    ])('restores variables when the construction crashes in %s', (label_unused, start) => {
      const session = makeSession();

      evalEntry(session,
        'fn touch() { count += 1; kept.set(count, count); => count }');
      evalEntry(session,
        'class Crashing { const z = overflow(0); public getZ() => z }');
      evalEntry(session, `class Bad ${start}public get() => [x, y] }`);

      expect(() => evalEntry(session, 'kept = new Bad()')).toThrow(RangeError);
      expect(evalEntry(session, 'kept.get()')).toEqual(ints(10, 20));
      expect(evalEntry(session, 'count')).toEqual(new FabricInt(0n));
    });

    test('keeps assignments when the construction fails with an ordinary error', () => {
      const session = makeSession();

      evalEntry(session,
        'fn fail() { kept = new Pair(); throw #my.Failed@1(1) }\n'
        + 'class Bad { const x = fail(); public get() => x }');
      expect(() => evalEntry(session, 'new Bad()')).toThrow(FlanRuntimeError);
      expect(evalEntry(session, 'kept.get()')).toEqual(ints(1, 2));
    });
  });

  test('restores mutations made by an earlier entry function that crashes, and survives two crashes in a row', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let n = 0');
    evalEntry(session,
      'fn mutateThenCrash(k) {\n'
      + '  n += 1\n'
      + '  => (k == 0) ? 0 : mutateThenCrash(k - 1)\n'
      + '}');

    expect(() => evalEntry(session, 'mutateThenCrash(-1)')).toThrow(RangeError);
    expect(evalEntry(session, 'n')).toEqual(new FabricInt(0n));

    expect(() => evalEntry(session, 'mutateThenCrash(-1)')).toThrow(RangeError);
    expect(evalEntry(session, 'n')).toEqual(new FabricInt(0n));

    evalEntry(session, 'mutateThenCrash(3)');
    expect(evalEntry(session, 'n')).toEqual(new FabricInt(4n));
  });

  test('keeps undo-log size bounded in a long loop of assignments', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let a = 0; let b = 0');
    evalEntry(session,
      'let i = 0; while (i < 5000) { a += 1; b += 2; i += 1 }');

    // Only the three distinct cells (`a`, `b`, `i`) are logged, not 15,000.
    expect(session.lastUndoLogSize).toBe(3);
    expect(evalEntry(session, '[a, b]')).toEqual(
      new FabricArray([new FabricInt(5000n), new FabricInt(10000n)]));

    // Crashing after a long loop still restores cleanly in O(1) entries.
    evalEntry(session, 'fn overflow(n) => overflow(n + 1)');
    expect(() => evalEntry(session,
      'let k = 0; while (k < 2000) { a += 1; k += 1 }; overflow(0)'))
      .toThrow(RangeError);
    expect(session.lastUndoLogSize).toBe(2);
    expect(evalEntry(session, 'a')).toEqual(new FabricInt(5000n));
  });

  describe('interrupted stream and reader handling', () => {
    /**
     * Makes a `ByteSource` over UTF-8 text that invokes `onRead(callIndex)`
     * before returning up to `chunkSize` bytes.
     *
     * @param {string} text The input text.
     * @param {number} chunkSize Maximum bytes per read.
     * @param {(n: number) => void} [onRead] Optional hook before each read.
     * @returns {import('@this/std-core').ByteSource} The byte source.
     */
    const makeSource = (text, chunkSize, onRead = () => { /* None. */ }) => {
      const bytes = Utf8.encode(text);
      let   at    = 0;
      let   calls = 0;

      return {
        read: (buf) => {
          calls++;
          onRead(calls);

          const n = Math.min(buf.length, chunkSize, bytes.length - at);

          buf.set(bytes.subarray(at, at + n));
          at += n;
          return n;
        },
        close: () => { /* Nothing to close. */ }
      };
    };

    /**
     * Throws either a `RangeError` (stack overflow) or a simulated `Ctrl-C`
     * interrupt error.
     *
     * @param {'crash'|'sigint'} kind Failure kind.
     */
    const failWith = (kind) => {
      if (kind === 'crash') {
        throw new RangeError('Maximum call stack size exceeded');
      }

      const err = new Error('Script execution was interrupted by `SIGINT`');

      /** @type {*} */ (err).code = 'ERR_SCRIPT_EXECUTION_INTERRUPTED';
      throw err;
    };

    test.each(['crash', 'sigint'])(
      'closes active readers, byte reads, and forwarders on %s while keeping sibling streams, marks, and `stdin` alive',
      (kind) => {
        const files = {
          'val.txt':  () => makeSource('1 2 3 4\n', 2, (n) => {
            if (n === 2) {
              failWith(/** @type {'crash'|'sigint'} */ (kind));
            }
          }),
          'sep.txt':  () => makeSource('abc\ndef\nghi\n', 2, (n) => {
            if (n === 2) {
              failWith(/** @type {'crash'|'sigint'} */ (kind));
            }
          }),
          'term.txt': () => makeSource('abc\ndef\nghi\n', 2, (n) => {
            if (n === 2) {
              failWith(/** @type {'crash'|'sigint'} */ (kind));
            }
          }),
          'byte.txt': () => makeSource('abcdef', 2, (n) => {
            if (n === 2) {
              failWith(/** @type {'crash'|'sigint'} */ (kind));
            }
          }),
          'fwd.txt':  () => makeSource('['.repeat(600), 64),
          'fwd2.txt': () => makeSource('10 20 30\n', 2, (n) => {
            if (n === 2) {
              failWith(/** @type {'crash'|'sigint'} */ (kind));
            }
          }),
          'safe.txt': () => makeSource('keep1\nkeep2\n', 64)
        };

        let   stdinReads = 0;
        const stdinSrc   = makeSource('line1\nline2\n', 6, () => {
          stdinReads++;
          if (stdinReads === 2) {
            failWith(/** @type {'crash'|'sigint'} */ (kind));
          }
        });

        const imports = StandardImports.of({
          stdin:      stdinSrc,
          fileSystem: {
            openSource: (p) => files[/** @type {keyof typeof files} */ (p)](),
            openOutput: () => ({ write: () => null, close: () => null }),
            kindOf:     () => null,
            subDirectory: () => { throw new Error('unused'); }
          },
          vats: VatMaker.STANDARD
        });
        const session = new ReplSession(new Vat(imports));

        evalEntry(session, 'import { RewindableInputStream } from core:base');
        evalEntry(session,
          'import { flanCode, fval1, string } from core:dataFormats');

        // Sibling stream not being read, with a live mark.
        evalEntry(session,
          'const safe = new RewindableInputStream(fileSystem.openRead("safe.txt"))');
        evalEntry(session, 'const safeMark = safe.mark()');
        evalEntry(session, 'const safeR = string.reader(safe)');
        expect(evalEntry(session, 'safeR.read()'))
          .toEqual(new FabricString('keep1'));

        // 1. Value reader (`fval1.reader`)
        evalEntry(session,
          'const sVal = new RewindableInputStream(fileSystem.openRead("val.txt"))');
        evalEntry(session, 'const mVal = sVal.mark()');
        evalEntry(session, 'const rVal = fval1.reader(sVal)');
        expect(evalEntry(session, 'rVal.read()')).toEqual(new FabricInt(1n));
        expect(() => evalEntry(session, 'rVal.read()')).toThrow();
        expect(evalEntry(session, 'mVal.isLive')).toBe(FabricBoolean.FALSE);
        expect(() => evalEntry(session, 'rVal.read()')).toThrow(
          'Cannot read from this reader of `val.txt`: a read of it was'
          + ' stopped. Make a new one.');
        expect(() => evalEntry(session, 'sVal.readByte()')).toThrow(
          'Cannot read from this rewindable stream of `val.txt`: a read of it'
          + ' was stopped. Make a new one.');

        // 2. Separated string reader (`@newlineSeparated`)
        evalEntry(session,
          'const sSep = new RewindableInputStream(fileSystem.openRead("sep.txt"))');
        evalEntry(session, 'const rSep = string.reader(sSep)');
        expect(() => evalEntry(session, 'rSep.read()')).toThrow();
        expect(() => evalEntry(session, 'rSep.read()')).toThrow(
          'Cannot read from this reader of `sep.txt`: a read of it was'
          + ' stopped. Make a new one.');
        expect(() => evalEntry(session, 'sSep.readByte()')).toThrow(
          'Cannot read from this rewindable stream of `sep.txt`: a read of it'
          + ' was stopped. Make a new one.');

        // 3. Terminated string reader (`@newlineTerminated`)
        evalEntry(session,
          'const sTerm = new RewindableInputStream(fileSystem.openRead("term.txt"))');
        evalEntry(session,
          'const rTerm = string.reader(sTerm, split: @newlineTerminated)');
        expect(() => evalEntry(session, 'rTerm.read()')).toThrow();
        expect(() => evalEntry(session, 'rTerm.read()')).toThrow(
          'Cannot read from this reader of `term.txt`: a read of it was'
          + ' stopped. Make a new one.');

        // 4. Direct byte reads (`readByte`)
        evalEntry(session,
          'const sByte = new RewindableInputStream(fileSystem.openRead("byte.txt"))');
        expect(evalEntry(session, 'sByte.readByte()'))
          .toEqual(new FabricInt(0x61n));
        expect(evalEntry(session, 'sByte.readByte()'))
          .toEqual(new FabricInt(0x62n));
        expect(() => evalEntry(session, 'sByte.readByte()')).toThrow();
        expect(() => evalEntry(session, 'sByte.readByte()')).toThrow(
          'Cannot read from this rewindable stream of `byte.txt`: a read of it'
          + ' was stopped. Make a new one.');

        // 5. Cross-vat `Forwarder` stream + reader:
        // (a) vat-ending failure in parent's parser closes both reader and
        //     forwarded stream while keeping the child vat alive.
        evalEntry(session,
          'const cv = vats.make(flanCode.parse('
          + '"import { RewindableInputStream } from core:base\\n'
          + 'fn main() => fn (f) => new RewindableInputStream(f)"))');
        evalEntry(session, 'const makeFwd = cv.init()');
        evalEntry(session,
          'const fwdS = makeFwd(fileSystem.openRead("fwd.txt"))');
        evalEntry(session, 'const fwdR = fval1.reader(fwdS)');
        expect(() => evalEntry(session, 'fwdR.read()')).toThrow();
        expect(evalEntry(session, 'cv.ended')).toBe(FabricBoolean.FALSE);
        expect(() => evalEntry(session, 'fwdR.read()')).toThrow(
          'Cannot read from this reader of `fwd.txt`: a read of it was'
          + ' stopped. Make a new one.');
        expect(() => evalEntry(session, 'fwdS.readByte()')).toThrow(
          'Cannot read from this rewindable stream of `fwd.txt`: a read of it'
          + ' was stopped. Make a new one.');

        // (b) failure inside child vat ends child vat; later reads throw.
        evalEntry(session,
          'const cv2 = vats.make(flanCode.parse('
          + '"import { RewindableInputStream } from core:base\\n'
          + 'fn main() => fn (f) => new RewindableInputStream(f)"))');
        evalEntry(session, 'const makeFwd2 = cv2.init()');
        evalEntry(session,
          'const fwdS2 = makeFwd2(fileSystem.openRead("fwd2.txt"))');
        evalEntry(session, 'const fwdR2 = fval1.reader(fwdS2)');
        expect(() => evalEntry(session, 'fwdR2.read()')).toThrow();
        expect(() => evalEntry(session, 'fwdR2.read()'))
          .toThrow('The vat has ended');

        // 6. `stdin` wrapper interrupted: wrapper/reader close; `stdin` stays
        // open.
        evalEntry(session, 'const sIn = new RewindableInputStream(stdin)');
        evalEntry(session, 'const rIn = string.reader(sIn)');
        expect(evalEntry(session, 'rIn.read()'))
          .toEqual(new FabricString('line1'));
        expect(() => evalEntry(session, 'rIn.read()')).toThrow();
        expect(() => evalEntry(session, 'rIn.read()')).toThrow(
          'Cannot read from this reader of `stdin`: a read of it was stopped.'
          + ' Make a new one.');
        expect(() => evalEntry(session, 'sIn.readByte()')).toThrow(
          'Cannot read from this rewindable stream of `stdin`: a read of it'
          + ' was stopped. Make a new one.');
        expect(evalEntry(session,
          'string.reader(new RewindableInputStream(stdin)).read()'))
          .toEqual(new FabricString('line2'));

        // 7. Untouched sibling stream and its mark still work cleanly.
        expect(evalEntry(session, 'safeMark.isLive')).toBe(FabricBoolean.TRUE);
        evalEntry(session, 'safeMark.rewind()');
        expect(evalEntry(session, 'safeR.read()'))
          .toEqual(new FabricString('keep1'));
        expect(evalEntry(session, 'safeR.read()'))
          .toEqual(new FabricString('keep2'));
      });

    test('ordinary read errors do not close the stream or reader', () => {
      const imports = StandardImports.of({
        fileSystem: {
          openSource: () => makeSource('1 [2, ]', 64),
          openOutput: () => ({ write: () => null, close: () => null }),
          kindOf:     () => null,
          subDirectory: () => { throw new Error('unused'); }
        }
      });
      const session = new ReplSession(new Vat(imports));

      evalEntry(session, 'import { RewindableInputStream } from core:base');
      evalEntry(session, 'import { fval1 } from core:dataFormats');
      evalEntry(session,
        'const s = new RewindableInputStream(fileSystem.openRead("bad.txt"))');
      evalEntry(session, 'const m = s.mark()');
      evalEntry(session, 'const r = fval1.reader(s)');
      expect(evalEntry(session, 'r.read()')).toEqual(new FabricInt(1n));
      expect(() => evalEntry(session, 'r.read()')).toThrow(FlanSyntaxError);

      // Stream and mark are still open and usable after ordinary syntax error.
      expect(evalEntry(session, 'm.isLive')).toBe(FabricBoolean.TRUE);
      evalEntry(session, 'm.rewind()');
      expect(evalEntry(session, 'r.read()')).toEqual(new FabricInt(1n));
    });
  });
});
