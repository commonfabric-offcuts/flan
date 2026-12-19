import {
  FabricArray, FabricInt, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

import { ImportSources } from '#x/ImportSources';
import { ReplSession } from '#x/ReplSession';
import { StandardImports } from '#x/StandardImports';
import { Vat } from '#x/Vat';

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
    evalEntry(session, 'let ?m :: String');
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

  test('rejects using a `let` from an earlier entry as a guard (`MutableGuard`)', () => {
    const session = new ReplSession(new Vat(ImportSources.CORE));

    evalEntry(session, 'let G = Int');
    expect(() => evalEntry(session, 'const x :: G = 1'))
      .toThrow(/Cannot use `G` as a guard: it is a `let` variable\./);

    evalEntry(session, 'const C = Int');
    evalEntry(session, 'const x :: C = 1');
    expect(evalEntry(session, 'x')).toEqual(new FabricInt(1n));
  });

  test('supports functions, mutual recursion in one entry, and rejects redeclaring `fn`', () => {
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
});
