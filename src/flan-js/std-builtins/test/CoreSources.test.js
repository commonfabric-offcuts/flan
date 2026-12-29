import {
  FabricClass, FabricFunction, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import {
  CoreSources, FabricDataFormats, FabricImplementation
} from '@this/std-builtins';
import { FabricGuards, FabricIntrinsics, FabricTty } from '@this/std-core';

const STD = FabricIntrinsics.STANDARD;

/**
 * Gets a `core:` source's record, which must exist.
 *
 * @param {string} path The path.
 * @param {FabricIntrinsics} [intrinsics] The intrinsics.
 * @returns {FabricRecord} The record.
 */
const recordOf = (path, intrinsics = STD) =>
  /** @type {FabricRecord} */ (CoreSources.recordElseNull(path, intrinsics));

describe('CoreSources.recordElseNull()', () => {
  test('`core:base` holds the built-in classes', () => {
    const record = recordOf('base');

    expect([...record.keys()].sort()).toStrictEqual([
      'Any', 'Array', 'Blob', 'Boolean', 'Breaker', 'Char', 'Class',
      'DataFormat', 'DebugFormat', 'Debugger', 'DebuggerFormat', 'Error', 'FileSystem',
      'FlanCodeFormat', 'Float', 'FormatReader', 'Forwarder', 'Function',
      'Guard',
      'Hash',
      'InputStream', 'Int', 'Intrinsics', 'Iota', 'Loader', 'Message', 'Null',
      'Object', 'OutputStream', 'Pickle', 'Quant', 'Record', 'RewindableInputStream',
      'StreamMark', 'String', 'StringFormat', 'Symbol', 'Terminal',
      'Undefined', 'Value', 'ValueFormat', 'Vat', 'Vats'
    ]);
    expect([...record.values()].every((v) => v instanceof FabricClass))
      .toBe(true);
    expect(record.getElseNull('Any')).toBe(FabricClass.ANY);
    expect(record.getElseNull('Value')).toBe(FabricClass.VALUE);
    expect(record.getElseNull('Object')).toBe(FabricClass.OBJECT);
    expect(record.getElseNull('Int'))
      .toBe(FabricClass.typeClassForNameElseNull('Int'));
  });

  test('`core:dataFormats` holds the data formats', () => {
    const record = recordOf('dataFormats');

    expect(record).toBe(FabricDataFormats.RECORD);
    expect(record.getElseNull('json'))
      .toBe(FabricDataFormats.forNameElseNull('json'));
    expect([...record.keys()]).toContain('flanCode');
  });

  test('`core:tty` holds its built-in members, the default palettes and `modeOf`', () => {
    const record = recordOf('tty');
    const modeOf = /** @type {FabricFunction} */ (record.getElseNull('modeOf'));

    expect([...record.keys()].sort()).toStrictEqual(
      ['defaultPalettes', 'modeOf']);
    expect(record).toBe(FabricTty.RECORD);
    expect(/** @type {FabricRecord} */ (record.getElseNull('defaultPalettes'))
      .keys()).toContain('light');
    expect(modeOf).toBeInstanceOf(FabricFunction);
    expect(modeOf.iota.sequence).toBeLessThan(0n);
    expect(modeOf.call([new FabricString('#000000')]))
      .toStrictEqual(new FabricSymbol('dark'));
    expect(() => modeOf.call([new FabricString('nope')]))
      .toThrow('Argument 1 of `modeOf()` must be a color: ');
  });

  test('`core:intrinsics` holds the intrinsics given', () => {
    const other = STD.withOverrides({});

    expect(recordOf('intrinsics').getElseNull('intrinsics')).toBe(STD);
    expect(recordOf('intrinsics', other).getElseNull('intrinsics'))
      .toBe(other);
    expect(recordOf('intrinsics')).toBe(recordOf('intrinsics'));
  });

  test('the naked scheme holds the namespaces, each its own record', () => {
    const record = recordOf('');

    expect([...record.keys()].sort()).toStrictEqual(
      ['base', 'dataFormats', 'errors', 'guards', 'implementation',
        'intrinsics', 'tty']);

    for (const name of record.keys()) {
      expect(record.getElseNull(name)).toBe(recordOf(name));
    }
  });

  test('`core:errors` holds `locationOf` and `messageOf`', () => {
    const record = recordOf('errors');

    expect([...record.keys()]).toStrictEqual(['locationOf', 'messageOf']);
  });

  test('`core:guards` holds the built-in guard constructors', () => {
    const record = recordOf('guards');

    expect(record).toBe(FabricGuards.RECORD);
    expect([...record.keys()]).toStrictEqual(
      ['arrayOf', 'exact', 'from', 'oneOf', 'union']);
  });

  test('`core:implementation` holds `build` and `limits`', () => {
    const record = recordOf('implementation');

    expect([...record.keys()]).toStrictEqual(['build', 'limits']);
    expect(record).toBe(FabricImplementation.RECORD);
  });

  test('has no other sources', () => {
    expect(CoreSources.recordElseNull('nope', STD)).toBeNull();
    expect(CoreSources.recordElseNull('Any', STD)).toBeNull();
  });
});
