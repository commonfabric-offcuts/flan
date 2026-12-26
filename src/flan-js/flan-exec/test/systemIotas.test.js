/**
 * The numbers of the system's own things, which are outside every vat's
 * sequence, checked against what the `core:` sources of a vat export; and that
 * those which are a vat's own cross into another vat as any object does.
 */

import {
  BaseFabricValue, FabricClass, FabricFunction, FabricInt, FabricObject,
  FabricRecord, FabricSymbol, IotaFactory, SystemIotas
} from '@this/data-model';
import { ImportSources, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricDataFormats } from '@this/std-builtins';
import { FabricForwarder, FabricOutputStream } from '@this/std-core';

/**
 * @type {ReadonlyArray<string>} The paths of the `core:` sources: those which
 * the naked `core:` has built in, and those written in Flan alone.
 */
const PATHS = [
  ...(/** @type {FabricRecord} */ (
    ImportSources.CORE.recordElseNull('core:'))).keys(),
  'options'
];

/**
 * Gets the things which a vat's `core:` sources export, and each class's
 * metaclass, by unique name.
 *
 * @param {Vat} vat The vat.
 * @returns {Map<string, FabricObject>} The things.
 */
const exportsOf = (vat) => {
  const result = new Map();

  for (const path of PATHS) {
    const source = `core:${path}`;
    const record = /** @type {FabricRecord} */ (
      vat.importSources.recordElseNull(source));

    for (const [key, value] of record.entries()) {
      if (value instanceof FabricObject) {
        const name = `${source}.${key}`;

        result.set(name, value);

        if (value instanceof FabricClass) {
          result.set(SystemIotas.classOf(name), value.metaclass);
        }
      }
    }
  }

  return result;
};

/**
 * Makes a vat of a top-level program which runs against a value, writing its
 * results with a given function, and initializes it.
 *
 * @param {string} text The program's text.
 * @param {(value: BaseFabricValue) => void} write What each result is given to,
 *   as it is in the vat.
 * @returns {{ caller: IotaFactory, face: FabricForwarder }} The factory of the
 *   making vat's identities, and the face, as the making vat has it.
 */
const makeTopLevel = (text, write) => {
  const caller = new IotaFactory();
  const handle = VatMaker.STANDARD.make(
    FlanParser.parseTopLevelProgram(text, null, 'it'), caller, true);
  const stream = new FabricOutputStream(caller.makeIota(),
    { printStr: () => null, printValue: write });
  const face   = handle.init([], new Map([
    ['format', /** @type {*} */ (FabricDataFormats.forNameElseNull('debug'))],
    ['resultFile', stream]
  ]));

  return { caller, face: /** @type {FabricForwarder} */ (face) };
};

describe('the numbers of the system\'s things', () => {
  test('`SystemIotas.NAMES` has each thing which a `core:` source exports', () => {
    const names = SystemIotas.NAMES.filter((n) => n.startsWith('core:'));

    expect([...exportsOf(new Vat(ImportSources.CORE)).keys()].sort())
      .toStrictEqual(names);
  });

  test('each thing has the number of its unique name, in every vat', () => {
    for (const vat of [new Vat(ImportSources.CORE),
      new Vat(ImportSources.SYSTEM)]) {
      for (const [name, value] of exportsOf(vat)) {
        expect([name, value.iota.sequence]).toStrictEqual(
          [name, SystemIotas.makerOf(name).makeIota().sequence]);
      }
    }
  });

  test('a thing is shared if it is the same one in every vat', () => {
    const one = exportsOf(new Vat(ImportSources.CORE));
    const two = exportsOf(new Vat(ImportSources.CORE));

    for (const [name, value] of one) {
      expect([name, value.iota.isShared])
        .toStrictEqual([name, value === two.get(name)]);
    }
  });
});

describe('what a top-level program\'s vat has for running it', () => {
  test('the face crosses as a forwarder, and back into its vat as itself', () => {
    const written = [];
    const { caller, face } = makeTopLevel(
      'it.iota.sequence; it.class.iota.sequence; it.class.class.iota.sequence; it.class.name; intrinsics.iota().sequence',
      (value) => written.push(value));
    const last = face.iota.sequence;

    // In the making vat, it takes that vat's next number.
    expect(face).toBeInstanceOf(FabricForwarder);
    expect(caller.makeIota().sequence).toBe(last + 1n);

    face.forward('run', [face], new Map());

    const numberOf = (/** @type {string} */ name) =>
      new FabricInt(SystemIotas.makerOf(name).makeIota().sequence);
    const name     = SystemIotas.FACE;

    expect(written).toStrictEqual([
      numberOf(name), numberOf(SystemIotas.classOf(name)),
      numberOf(SystemIotas.classOf(SystemIotas.classOf(name))),
      new FabricSymbol('VatFace'), new FabricInt(2n)
    ]);
  });

  test('the emit function crosses as a forwarder', () => {
    const got     = [];
    const written = [];
    const { caller, face } = makeTopLevel(
      'it(#ident("emit result")); #ident("emit result").iota.sequence',
      (value) => written.push(value));

    face.forward('run', [
      new FabricFunction(caller.makeIota(), 1, ([emit]) => {
        got.push(emit);
        return null;
      })
    ], new Map());

    const [emit] = got;

    expect(emit).toBeInstanceOf(FabricForwarder);
    expect(caller.makeIota().sequence).toBe(emit.iota.sequence + 1n);
    expect(written).toStrictEqual([new FabricInt(
      SystemIotas.makerOf(SystemIotas.EMIT).makeIota().sequence)]);

    // It is the program's own, called in its vat.
    emit.forward('op ()', [new FabricInt(5n)], new Map());
    expect(written.at(-1)).toStrictEqual(new FabricInt(5n));
  });

  test('takes no number of the vat\'s, nor does how its results are written', () => {
    const written = [];
    const { face } = makeTopLevel('it; intrinsics.iota().sequence',
      (value) => written.push(value));

    face.forward('run', [new FabricInt(1n)], new Map());
    expect(written).toStrictEqual([new FabricInt(1n), new FabricInt(2n)]);
  });
});
