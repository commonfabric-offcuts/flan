import {
  FabricArray, FabricBlob, FabricBoolean, FabricClass, FabricFloat,
  FabricFunction, FabricInt, FabricNull, FabricObject, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FabricGuard, FabricGuards } from '@this/std-core';

const INT    = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('Int'));
const STRING = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('String'));
const BOOL   = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('Boolean'));

const SPAN_FULL  = Object.freeze({ path: 'app.flan', start: 10, length: 5 });
const SPAN_START = Object.freeze({ path: 'app.flan', start: 10 });
const SPAN_AT    = Object.freeze({ start: 10, length: 5 });
const SPAN_PATH  = Object.freeze({ path: 'app.flan' });
const SPAN_EMPTY = Object.freeze({});
const SPAN_LEN   = Object.freeze({ length: 5 });

describe('FabricGuard', () => {
  test('`Guard` is a built-in final class under `Object` with negative sequence numbers', () => {
    expect(FabricGuard.CLASS.classNameString).toBe('Guard');
    expect(FabricGuard.CLASS.superclass).toBe(FabricClass.OBJECT);
    expect(FabricGuard.CLASS.iota.sequence).toBeLessThan(0n);
    expect(FabricGuard.CLASS.metaclass.iota.sequence).toBeLessThan(0n);
    expect(FabricGuard.CLASS.iota.sequence)
      .not.toBe(FabricGuard.CLASS.metaclass.iota.sequence);
  });

  test('`exact()` matches by `:==:` and names by `name:`, `span:`, or neutral kind', () => {
    const factory = new IotaFactory();
    const sym     = FabricGuard.exact(factory, new FabricSymbol('light'));
    const one     = FabricGuard.exact(factory, FabricInt.from(1n));
    const nan     = FabricGuard.exact(factory, new FabricFloat(Number.NaN));
    const negZero = FabricGuard.exact(factory, new FabricFloat(-0));
    const longStr = FabricGuard.exact(
      factory, new FabricString('a'.repeat(100)));
    const blob    = FabricGuard.exact(
      factory, new FabricBlob(new Uint8Array(20)));
    const clsG    = FabricGuard.exact(factory, INT);
    const arr     = FabricGuard.exact(
      factory, new FabricArray([FabricInt.from(1n)]));
    const rec     = FabricGuard.exact(factory, new FabricRecord([]));
    const named   = FabricGuard.exact(factory, new FabricSymbol('light'), 'Light');
    const sited   = FabricGuard.exact(
      factory, new FabricSymbol('light'), null, SPAN_FULL);
    const both    = FabricGuard.exact(
      factory, new FabricSymbol('light'), 'Light', SPAN_FULL);
    const emptySp = FabricGuard.exact(
      factory, new FabricSymbol('light'), null, SPAN_EMPTY);
    const lenOnly = FabricGuard.exact(
      factory, new FabricSymbol('light'), null, SPAN_LEN);

    for (const g of [sym, one, nan, negZero, longStr, blob, clsG, arr, rec,
      emptySp, lenOnly]) {
      expect(g.guardName).toBe('(exact guard)');
      expect(g.iota.name).toBeNull();
      expect(g.guardSpanElseNull).toBeNull();
    }

    expect(sym['_model_get name']()).toStrictEqual(
      new FabricSymbol('(exact guard)'));
    expect(sym.accepts(new FabricSymbol('light'))).toBe(true);
    expect(sym.accepts(new FabricSymbol('dark'))).toBe(false);
    expect(() => sym.assertAccepts(new FabricSymbol('dark'))).toThrow(
      'The value must be accepted by `"(exact guard)"`; got a value of class `Symbol`.');

    expect(named.guardName).toBe('Light');
    expect(named.iota.name).toBe('Light');
    expect(named.guardSpanElseNull).toBeNull();
    expect(() => named.assertAccepts(new FabricSymbol('dark'))).toThrow(
      'The value must be accepted by `Light`; got a value of class `Symbol`.');

    expect(sited.guardName).toBe('app.flan@10+5');
    expect(sited.iota.name).toBe('app.flan@10+5');
    expect(sited.guardSpanElseNull).toBe(SPAN_FULL);
    expect(() => sited.assertAccepts(new FabricSymbol('dark'))).toThrow(
      'The value must be accepted by the guard made at `app.flan@10+5`; '
      + 'got a value of class `Symbol`.');

    expect(both.guardName).toBe('Light');
    expect(both.iota.name).toBe('Light');
    expect(both.guardSpanElseNull).toBeNull();
    expect(() => both.assertAccepts(new FabricSymbol('dark'))).toThrow(
      'The value must be accepted by `Light`; got a value of class `Symbol`.');

    expect(one.accepts(FabricInt.from(1n))).toBe(true);
    expect(one.accepts(new FabricFloat(1))).toBe(false);
    expect(nan.accepts(new FabricFloat(Number.NaN))).toBe(true);
    expect(negZero.accepts(new FabricFloat(-0))).toBe(true);
    expect(negZero.accepts(new FabricFloat(0))).toBe(false);
    expect(clsG.accepts(INT)).toBe(true);
    expect(clsG.accepts(STRING)).toBe(false);
    expect(arr.accepts(new FabricArray([FabricInt.from(1n)]))).toBe(true);
    expect(arr.accepts(new FabricArray([]))).toBe(false);
  });

  test('`span:` formats all partial span shapes without source text', () => {
    const factory = new IotaFactory();
    const gStart  = FabricGuard.exact(
      factory, FabricInt.from(1n), null, SPAN_START);
    const gAt     = FabricGuard.exact(
      factory, FabricInt.from(1n), null, SPAN_AT);
    const gPath   = FabricGuard.exact(
      factory, FabricInt.from(1n), null, SPAN_PATH);

    expect(gStart.guardName).toBe('app.flan@10');
    expect(gAt.guardName).toBe('@10+5');
    expect(gPath.guardName).toBe('app.flan');
    expect(() => gStart.assertAccepts(FabricNull.INSTANCE)).toThrow(
      'The value must be accepted by the guard made at `app.flan@10`; '
      + 'got a value of class `Null`.');
    expect(() => gAt.assertAccepts(FabricNull.INSTANCE)).toThrow(
      'The value must be accepted by the guard made at `@10+5`; '
      + 'got a value of class `Null`.');
    expect(() => gPath.assertAccepts(FabricNull.INSTANCE)).toThrow(
      'The value must be accepted by the guard made at `app.flan`; '
      + 'got a value of class `Null`.');
  });

  test('`union()` flattens, deduplicates, unwraps only without naming, and names by `name:`/`span:`', () => {
    const factory = new IotaFactory();
    const u1      = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, STRING]));
    const u2      = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [u1, BOOL, INT]));
    const uNamed  = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, STRING], 'IntOrStr'));
    const uSited  = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, STRING], null, SPAN_FULL));
    const uBoth   = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, STRING], 'IntOrStr', SPAN_FULL));

    expect(u1.guardName).toBe('(union guard)');
    expect(u1.iota.name).toBeNull();
    expect(u2.guardName).toBe('(union guard)');
    expect(uNamed.guardName).toBe('IntOrStr');
    expect(uNamed.iota.name).toBe('IntOrStr');
    expect(uSited.guardName).toBe('app.flan@10+5');
    expect(uSited.guardSpanElseNull).toBe(SPAN_FULL);
    expect(uBoth.guardName).toBe('IntOrStr');
    expect(uBoth.guardSpanElseNull).toBeNull();

    expect(u2.accepts(FabricInt.from(1n))).toBe(true);
    expect(u2.accepts(new FabricString('a'))).toBe(true);
    expect(u2.accepts(FabricBoolean.TRUE)).toBe(true);
    expect(u2.accepts(FabricNull.INSTANCE)).toBe(false);

    // Without `name:` or locatable `span:`, single member and matching input
    // union unwrap without allocating.
    expect(FabricGuard.union(factory, [INT])).toBe(INT);
    expect(FabricGuard.union(factory, [INT, INT])).toBe(INT);
    expect(FabricGuard.union(factory, [INT], null, SPAN_EMPTY)).toBe(INT);
    expect(FabricGuard.union(factory, [u1])).toBe(u1);
    expect(FabricGuard.union(factory, [u1, u1])).toBe(u1);
    expect(FabricGuard.union(factory, [u1, INT, STRING])).toBe(u1);
    expect(FabricGuard.union(factory, [INT, u1])).toBe(u1);

    // With `name:` or locatable `span:`, single member and matching input
    // union wrap in a fresh guard carrying the requested name or span.
    const namedSingle = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT], 'MyInt'));
    const sitedSingle = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT], null, SPAN_FULL));
    const renamedUnion = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [u1], 'Renamed'));

    expect(namedSingle).toBeInstanceOf(FabricGuard);
    expect(namedSingle.guardName).toBe('MyInt');
    expect(namedSingle.accepts(FabricInt.from(1n))).toBe(true);
    expect(namedSingle.accepts(FabricNull.INSTANCE)).toBe(false);
    expect(sitedSingle).toBeInstanceOf(FabricGuard);
    expect(sitedSingle.guardName).toBe('app.flan@10+5');
    expect(renamedUnion).not.toBe(u1);
    expect(renamedUnion.guardName).toBe('Renamed');

    // Exact guards deduplicate by value (`:==:`) inside `union()`.
    const e1a = FabricGuard.exact(factory, FabricInt.from(1n));
    const e1b = FabricGuard.exact(factory, FabricInt.from(1n));
    const e1f = FabricGuard.exact(factory, new FabricFloat(1));
    const o1  = FabricGuard.oneOf(factory,
      [FabricInt.from(1n), FabricInt.from(2n)]);
    const o2  = FabricGuard.oneOf(factory,
      [FabricInt.from(1n), FabricInt.from(2n)]);

    expect(FabricGuard.union(factory, [e1a, e1b])).toBe(e1a);
    expect(/** @type {FabricGuard} */ (
      FabricGuard.union(factory, [e1a, e1f])).guardName).toBe('(union guard)');
    expect(FabricGuard.union(factory, [o1, o2])).toBe(o1);
  });

  test('`oneOf()` deduplicates by `:==:` and names by `name:`, `span:`, or kind', () => {
    const factory = new IotaFactory();
    const single  = FabricGuard.oneOf(factory, [
      new FabricSymbol('a'), new FabricSymbol('a')
    ]);
    const multi   = FabricGuard.oneOf(factory, [
      new FabricSymbol('light'), new FabricSymbol('dark'),
      new FabricSymbol('light')
    ]);
    const singleNamed = FabricGuard.oneOf(factory, [
      new FabricSymbol('a'), new FabricSymbol('a')
    ], 'OnlyA');
    const multiNamed = FabricGuard.oneOf(factory, [
      new FabricSymbol('light'), new FabricSymbol('dark')
    ], 'Mode');
    const multiSited = FabricGuard.oneOf(factory, [
      new FabricSymbol('light'), new FabricSymbol('dark')
    ], null, SPAN_FULL);
    const multiBoth = FabricGuard.oneOf(factory, [
      new FabricSymbol('light'), new FabricSymbol('dark')
    ], 'Mode', SPAN_FULL);

    expect(single.guardName).toBe('(exact guard)');
    expect(single.iota.name).toBeNull();
    expect(single.unionMembersElseNull).toBeNull();
    expect(multi.guardName).toBe('(union guard)');
    expect(multi.iota.name).toBeNull();
    expect(singleNamed.guardName).toBe('OnlyA');
    expect(multiNamed.guardName).toBe('Mode');
    expect(multiSited.guardName).toBe('app.flan@10+5');
    expect(multiSited.guardSpanElseNull).toBe(SPAN_FULL);
    expect(multiBoth.guardName).toBe('Mode');
    expect(multiBoth.guardSpanElseNull).toBeNull();

    expect(multi.accepts(new FabricSymbol('light'))).toBe(true);
    expect(multi.accepts(new FabricSymbol('dark'))).toBe(true);
    expect(multi.accepts(new FabricSymbol('auto'))).toBe(false);

    // Flattens into outer `union()`.
    const withInt = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, multi]));

    expect(withInt.unionMembersElseNull?.length).toBe(3);
    expect(withInt.guardName).toBe('(union guard)');
  });

  test('`arrayOf()` checks dense arrays and names by `name:`, `span:`, or `(array guard)`', () => {
    const factory = new IotaFactory();
    const ints    = FabricGuard.arrayOf(factory, INT);
    const union   = FabricGuard.union(factory, [INT, STRING]);
    const mixed   = FabricGuard.arrayOf(factory, union);
    const named   = FabricGuard.arrayOf(factory, INT, 'Ints');
    const sited   = FabricGuard.arrayOf(factory, INT, null, SPAN_FULL);
    const both    = FabricGuard.arrayOf(factory, INT, 'Ints', SPAN_FULL);
    /** @type {Array<*>} */
    const raw     = [];

    raw[0] = FabricInt.from(1n);
    raw[2] = FabricInt.from(2n);

    const sparse  = new FabricArray(raw);

    expect(ints.guardName).toBe('(array guard)');
    expect(ints.iota.name).toBeNull();
    expect(mixed.guardName).toBe('(array guard)');
    expect(named.guardName).toBe('Ints');
    expect(sited.guardName).toBe('app.flan@10+5');
    expect(sited.guardSpanElseNull).toBe(SPAN_FULL);
    expect(both.guardName).toBe('Ints');
    expect(both.guardSpanElseNull).toBeNull();

    expect(ints.accepts(new FabricArray([]))).toBe(true);
    expect(ints.accepts(
      new FabricArray([FabricInt.from(1n), FabricInt.from(2n)]))).toBe(true);
    expect(ints.accepts(
      new FabricArray([FabricInt.from(1n), new FabricString('x')]))).toBe(false);
    expect(ints.accepts(sparse)).toBe(false);
    expect(ints.accepts(FabricInt.from(1n))).toBe(false);
    expect(mixed.accepts(
      new FabricArray([FabricInt.from(1n), new FabricString('x')]))).toBe(true);
  });

  test('`from()` wraps a callable, checks boolean results, and picks names', () => {
    const factory = new IotaFactory();
    const namedFn = new FabricFunction(factory.makeIota('isPos'), 1,
      ([x]) => FabricBoolean.from((x instanceof FabricInt) && (x.value > 0n)));
    const anonFn  = new FabricFunction(factory.makeIota(null), 1,
      ([x]) => FabricBoolean.from(x instanceof FabricString));
    const badFn   = new FabricFunction(factory.makeIota('bad'), 1,
      () => FabricInt.from(1n));
    const voidFn  = new FabricFunction(factory.makeIota('none'), 1, () => null);

    const g1 = FabricGuard.from(
      factory, namedFn, FabricObject.callerForArg('from', 1, namedFn));
    const g2 = FabricGuard.from(
      factory, anonFn, FabricObject.callerForArg('from', 1, anonFn));
    const g3 = FabricGuard.from(
      factory, anonFn, FabricObject.callerForArg('from', 1, anonFn), 'Custom');
    const g4 = FabricGuard.from(
      factory, namedFn, FabricObject.callerForArg('from', 1, namedFn),
      null, SPAN_FULL);
    const g5 = FabricGuard.from(
      factory, anonFn, FabricObject.callerForArg('from', 1, anonFn),
      'Custom', SPAN_FULL);
    const g6 = FabricGuard.from(
      factory, badFn, FabricObject.callerForArg('from', 1, badFn));
    const g7 = FabricGuard.from(
      factory, voidFn, FabricObject.callerForArg('from', 1, voidFn));

    expect(g1.guardName).toBe('isPos');
    expect(g1.iota.name).toBe('isPos');
    expect(g1.accepts(FabricInt.from(5n))).toBe(true);
    expect(g1.accepts(FabricInt.from(0n))).toBe(false);

    expect(g2.guardName).toBe('(predicate guard)');
    expect(g2.iota.name).toBeNull();
    expect(g3.guardName).toBe('Custom');
    expect(g3.iota.name).toBe('Custom');
    expect(g4.guardName).toBe('app.flan@10+5');
    expect(g4.guardSpanElseNull).toBe(SPAN_FULL);
    expect(g5.guardName).toBe('Custom');
    expect(g5.guardSpanElseNull).toBeNull();

    expect(() => g6.accepts(FabricInt.from(1n))).toThrow(
      'The result of the function given to `from()` must be a `Boolean`; '
      + 'got a value of class `Int`.');
    expect(() => g7.accepts(FabricInt.from(1n))).toThrow(
      'The result of the function given to `from()` must be a `Boolean`; '
      + 'got `void`.');
  });

  test('throws `SymbolTooLong` at once for a `name:` or `span:` location which is too long', () => {
    const factory = new IotaFactory();
    const tooLong = 'x'.repeat(FabricSymbol.MAX_LENGTH + 1);

    expect(() => FabricGuard.exact(factory, FabricInt.from(1n), tooLong))
      .toThrow(FlanRuntimeError);
    expect(() => FabricGuard.exact(
      factory, FabricInt.from(1n), null, { path: tooLong }))
      .toThrow(FlanRuntimeError);
  });

  test('`FabricGuards.RECORD` has all five constructors with distinct negative sequence numbers', () => {
    const entries = [...FabricGuards.RECORD.entries()];
    const seqs    = entries.map(
      ([, v]) => /** @type {FabricFunction} */ (v).iota.sequence);

    expect(entries.map(([k]) => k).sort())
      .toStrictEqual(['arrayOf', 'exact', 'from', 'oneOf', 'union']);

    for (const [k, v] of entries) {
      const fn = /** @type {FabricFunction} */ (v);

      expect(fn).toBeInstanceOf(FabricFunction);
      expect(fn.iota.name).toBe(k);
      expect(fn.iota.sequence).toBeLessThan(0n);
    }

    expect(new Set(seqs).size).toBe(seqs.length);
  });
});
