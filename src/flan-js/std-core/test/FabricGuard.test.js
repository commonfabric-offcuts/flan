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

describe('FabricGuard', () => {
  test('`Guard` is a built-in final class under `Object` with fixed sequence numbers', () => {
    expect(FabricGuard.CLASS.classNameString).toBe('Guard');
    expect(FabricGuard.CLASS.superclass).toBe(FabricClass.OBJECT);
    expect(FabricGuard.CLASS.iota.sequence).toBe(-82n);
    expect(FabricGuard.CLASS.metaclass.iota.sequence).toBe(-83n);
  });

  test('`exact()` matches by `:==:` and computes bounded names', () => {
    const factory = new IotaFactory();
    const sym     = FabricGuard.exact(factory, new FabricSymbol('light'));
    const one     = FabricGuard.exact(factory, FabricInt.from(1n));
    const nan     = FabricGuard.exact(factory, new FabricFloat(Number.NaN));
    const negZero = FabricGuard.exact(factory, new FabricFloat(-0));
    const str38   = FabricGuard.exact(
      factory, new FabricString('a'.repeat(38)));
    const str39   = FabricGuard.exact(
      factory, new FabricString('a'.repeat(39)));
    const blob17  = FabricGuard.exact(
      factory, new FabricBlob(new Uint8Array(17)));
    const blob18  = FabricGuard.exact(
      factory, new FabricBlob(new Uint8Array(18)));
    const clsG    = FabricGuard.exact(factory, INT);
    const metaG   = FabricGuard.exact(factory, INT.metaclass);
    const arr     = FabricGuard.exact(
      factory, new FabricArray([FabricInt.from(1n)]));
    const rec     = FabricGuard.exact(factory, new FabricRecord([]));

    expect(sym.guardName).toBe('@light');
    expect(sym['_model_get name']()).toStrictEqual(new FabricSymbol('@light'));
    expect(sym.accepts(new FabricSymbol('light'))).toBe(true);
    expect(sym.accepts(new FabricSymbol('dark'))).toBe(false);
    expect(() => sym.assertAccepts(new FabricSymbol('dark')))
      .toThrow(FlanRuntimeError);

    expect(one.guardName).toBe('1');
    expect(one.accepts(FabricInt.from(1n))).toBe(true);
    expect(one.accepts(new FabricFloat(1))).toBe(false);

    expect(nan.guardName).toBe('nan');
    expect(nan.accepts(new FabricFloat(Number.NaN))).toBe(true);

    expect(negZero.guardName).toBe('-0.0');
    expect(negZero.accepts(new FabricFloat(-0))).toBe(true);
    expect(negZero.accepts(new FabricFloat(0))).toBe(false);

    expect(str38.guardName).toBe(`"${'a'.repeat(38)}"`);
    expect(str39.guardName).toBe('(exact String)');
    expect(blob17.guardName).toBe(`#0x[${'00'.repeat(17)}]`);
    expect(blob18.guardName).toBe('(exact Blob)');
    expect(clsG.guardName).toBe('(exact Int)');
    expect(metaG.guardName).toBe('(exact metaclass Int)');
    expect(clsG.accepts(INT)).toBe(true);
    expect(clsG.accepts(STRING)).toBe(false);
    expect(arr.guardName).toBe('(exact Array)');
    expect(rec.guardName).toBe('(exact Record)');
    expect(arr.accepts(new FabricArray([FabricInt.from(1n)]))).toBe(true);
    expect(arr.accepts(new FabricArray([]))).toBe(false);
  });

  test('`union()` flattens, deduplicates keeping first, and unwraps singletons', () => {
    const factory = new IotaFactory();
    const u1      = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, STRING]));
    const u2      = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [u1, BOOL, INT]));

    expect(u1.guardName).toBe('Int | String');
    expect(u2.guardName).toBe('Int | String | Boolean');
    expect(u2.accepts(FabricInt.from(1n))).toBe(true);
    expect(u2.accepts(new FabricString('a'))).toBe(true);
    expect(u2.accepts(FabricBoolean.TRUE)).toBe(true);
    expect(u2.accepts(FabricNull.INSTANCE)).toBe(false);

    // Single member and matching input union unwrap without allocating.
    expect(FabricGuard.union(factory, [INT])).toBe(INT);
    expect(FabricGuard.union(factory, [INT, INT])).toBe(INT);
    expect(FabricGuard.union(factory, [u1])).toBe(u1);
    expect(FabricGuard.union(factory, [u1, u1])).toBe(u1);
    expect(FabricGuard.union(factory, [u1, INT, STRING])).toBe(u1);
    expect(FabricGuard.union(factory, [INT, u1])).toBe(u1);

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
      FabricGuard.union(factory, [e1a, e1f])).guardName).toBe('1 | 1.0');
    expect(FabricGuard.union(factory, [o1, o2])).toBe(o1);
  });

  test('`oneOf()` deduplicates by `:==:` and returns exact or union of exacts', () => {
    const factory = new IotaFactory();
    const single  = FabricGuard.oneOf(factory, [
      new FabricSymbol('a'), new FabricSymbol('a')
    ]);
    const multi   = FabricGuard.oneOf(factory, [
      new FabricSymbol('light'), new FabricSymbol('dark'),
      new FabricSymbol('light')
    ]);

    expect(single.guardName).toBe('@a');
    expect(single.unionMembersElseNull).toBeNull();
    expect(multi.guardName).toBe('@light | @dark');
    expect(multi.accepts(new FabricSymbol('light'))).toBe(true);
    expect(multi.accepts(new FabricSymbol('dark'))).toBe(true);
    expect(multi.accepts(new FabricSymbol('auto'))).toBe(false);

    // Flattens into outer `union()`.
    const withInt = /** @type {FabricGuard} */ (
      FabricGuard.union(factory, [INT, multi]));

    expect(withInt.guardName).toBe('Int | @light | @dark');
  });

  test('`arrayOf()` checks dense arrays and parenthesizes union element names', () => {
    const factory = new IotaFactory();
    const ints    = FabricGuard.arrayOf(factory, INT);
    const union   = FabricGuard.union(factory, [INT, STRING]);
    const mixed   = FabricGuard.arrayOf(factory, union);
    const nested  = FabricGuard.arrayOf(factory, mixed);
    const namedFn = new FabricFunction(factory.makeIota(null), 1,
      () => FabricBoolean.TRUE);
    const orNamed = FabricGuard.from(
      factory, namedFn, FabricObject.callerForArg('from', 1, namedFn),
      'A | B');
    const arrOr   = FabricGuard.arrayOf(factory, orNamed);
    /** @type {Array<*>} */
    const raw     = [];

    raw[0] = FabricInt.from(1n);
    raw[2] = FabricInt.from(2n);

    const sparse  = new FabricArray(raw);

    expect(ints.guardName).toBe('[...Int]');
    expect(mixed.guardName).toBe('[...(Int | String)]');
    expect(nested.guardName).toBe('[...[...(Int | String)]]');
    expect(arrOr.guardName).toBe('[...(A | B)]');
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
      (x) => FabricBoolean.from((x instanceof FabricInt) && (x.value > 0n)));
    const anonFn  = new FabricFunction(factory.makeIota(null), 1,
      (x) => FabricBoolean.from(x instanceof FabricString));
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
      factory, badFn, FabricObject.callerForArg('from', 1, badFn));
    const g5 = FabricGuard.from(
      factory, voidFn, FabricObject.callerForArg('from', 1, voidFn));

    expect(g1.guardName).toBe('isPos');
    expect(g1.iota.name).toBe('isPos');
    expect(g1.accepts(FabricInt.from(5n))).toBe(true);
    expect(g1.accepts(FabricInt.from(0n))).toBe(false);

    expect(g2.guardName).toBe('(guard)');
    expect(g2.iota.name).toBeNull();
    expect(g3.guardName).toBe('Custom');
    expect(g3.iota.name).toBe('Custom');

    expect(() => g4.accepts(FabricInt.from(1n))).toThrow(
      'The result of the function given to `from()` must be a `Boolean`; '
      + 'got a value of class `Int`.');
    expect(() => g5.accepts(FabricInt.from(1n))).toThrow(
      'The result of the function given to `from()` must be a `Boolean`; '
      + 'got `void`.');
  });

  test('`FabricGuards.RECORD` has all five constructors with fixed negative sequence numbers', () => {
    const seqs = new Map(
      [...FabricGuards.RECORD.entries()].map(([k, v]) => [
        k, /** @type {FabricFunction} */ (v).iota.sequence
      ]));

    expect(seqs).toStrictEqual(new Map([
      ['exact',   -84n],
      ['union',   -85n],
      ['oneOf',   -86n],
      ['arrayOf', -87n],
      ['from',    -88n]
    ]));
  });
});
