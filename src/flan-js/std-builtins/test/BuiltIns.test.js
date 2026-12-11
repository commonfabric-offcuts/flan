import { FabricClass, FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  ImportSources, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { BuiltIns } from '@this/std-builtins';
import {
  FabricBreaker, FabricError, FabricErrors, FabricFileSystem,
  FabricInputStream, FabricIntrinsics, FabricOutputStream, FabricTerminal,
  FabricTty, FabricVat, FabricVats
} from '@this/std-core';
import { PrintFormat } from '@this/std-print';

/** @typedef {import('@this/data-model').FabricObject} FabricObject */

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/** A byte source which has ended. */
const EMPTY_SOURCE = Object.freeze({ read: () => 0 });

/** A file opener which opens nothing. */
const NO_FILES = Object.freeze({
  openSource: () => { throw new Error('nope'); },
  openOutput: () => { throw new Error('nope'); }
});

/**
 * Makes a vat with both of its output streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () =>
  new Vat(StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));

describe('BuiltIns', () => {
  test('every built-in object\'s number is its own, above the system-made range', () => {
    // Make every built-in object and class there is, and every built-in
    // class's metaclass: each `iota` of one is made by
    // `IotaFactory.builtIn()`, which refuses a number of two of them, and one
    // in the system-made range.
    BuiltIns.makeHostObjects({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE, exit: true
    });
    BuiltIns.makeVatObjects(new IotaFactory(), NO_FILES, VatMaker.STANDARD);
    expect(FabricTty.RECORD.size).toBeGreaterThan(0);
    expect(FabricErrors.RECORD.size).toBeGreaterThan(0);
    expect(FabricIntrinsics.INSTANCE.withOverrides({})).toBeDefined();

    const classes = [
      FabricClass.ANY, FabricClass.VALUE, FabricClass.OBJECT, FabricClass.CLASS,
      ...FabricClass.TYPE_CLASSES,
      FabricBreaker.CLASS, FabricError.CLASS, FabricFileSystem.CLASS,
      FabricFunction.CLASS, FabricInputStream.CLASS, FabricIntrinsics.CLASS,
      FabricOutputStream.CLASS, FabricTerminal.CLASS, FabricVat.CLASS,
      FabricVats.CLASS
    ];

    for (const cls of classes) {
      expect(cls.metaclass.iota.sequence).toBeLessThan(0n);
    }

    const numbers = [...IotaFactory.builtIns.keys()];

    for (const n of numbers) {
      expect(n).toBeLessThan(0n);
      expect(n).toBeGreaterThan(IotaFactory.SYSTEM_FIRST);
    }

    // As the implementation notes number them: `-1` down to `-71`, but for
    // `-16`, which is no longer used. (Other tests in the same run may make
    // classes of their own, with numbers of their own.)
    for (let n = -1n; n >= -71n; n--) {
      expect(numbers.includes(n)).toBe(n !== -16n);
    }
  });

  test('`NAMES` lists the built-in objects in the order of their sequence numbers', () => {
    expect(BuiltIns.NAMES).toStrictEqual([
      'iota', 'stdout', 'stderr', 'stdin', 'fileSystem', 'exit', 'terminal',
      'vats'
    ]);
    expect(Object.isFrozen(BuiltIns.NAMES)).toBe(true);
  });

  test('`VAT_NAMES` lists those a vat makes, which mint its identities', () => {
    expect(BuiltIns.VAT_NAMES).toStrictEqual(['iota', 'fileSystem', 'vats']);
    expect(Object.isFrozen(BuiltIns.VAT_NAMES)).toBe(true);
  });

  test('the two kinds together make each built-in object, numbered in order', () => {
    const host     = BuiltIns.makeHostObjects({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE, exit: true
    });
    const ofVat    = BuiltIns.makeVatObjects(new IotaFactory(), NO_FILES);
    const bindings = new Map([...host, ...ofVat]);
    const numbers  = new Map([['iota', -1n], ['stdout', -2n],
      ['stderr', -3n], ['stdin', -5n], ['fileSystem', -14n], ['exit', -15n],
      ['terminal', -18n]]);

    expect([...host.keys()])
      .toStrictEqual(['stdout', 'stderr', 'stdin', 'exit', 'terminal']);
    expect([...ofVat.keys()]).toStrictEqual(['iota', 'fileSystem']);
    expect(bindings.get('fileSystem')).toBeInstanceOf(FabricFileSystem);
    expect(bindings.get('iota')).toBeInstanceOf(FabricFunction);
    expect(bindings.get('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stdin')).toBeInstanceOf(FabricInputStream);
    expect(bindings.get('exit')).toBeInstanceOf(FabricBreaker);
    expect(bindings.get('terminal')).toBeInstanceOf(FabricTerminal);

    for (const [name, value] of bindings) {
      const { iota } = /** @type {FabricObject} */ (value);

      expect(iota.sequence).toBe(numbers.get(name));
      expect(iota.name).toBe(name);
    }
  });

  test('`makeVatObjects()` makes `vats` only if it is given a vat maker', () => {
    const maker = { make: () => { throw new Error('nope'); } };
    const ofVat = BuiltIns.makeVatObjects(new IotaFactory(), NO_FILES, maker);
    const vats  = /** @type {FabricVats} */ (ofVat.get('vats'));

    expect([...ofVat.keys()]).toStrictEqual(['iota', 'fileSystem', 'vats']);
    expect(vats).toBeInstanceOf(FabricVats);
    expect(vats.iota.sequence).toBe(-69n);
    expect(vats.iota.name).toBe('vats');
    expect(vats.maker).toBe(maker);
  });

  test('`makeHostObjects()` makes a stream only if it is given a sink or source', () => {
    const none    = BuiltIns.makeHostObjects();
    const outOnly =
      BuiltIns.makeHostObjects({ stdout: QUIET_SINK, stderr: null });

    expect([...none.keys()]).toStrictEqual(['terminal']);
    expect(/** @type {*} */ (outOnly.get('stdout')).iota.sequence)
      .toBe(-2n);
    expect(outOnly.has('stderr')).toBe(false);
    expect(outOnly.has('stdin')).toBe(false);
  });

  test('`makeVatObjects()` makes a file system only given a file opener', () => {
    expect([...BuiltIns.makeVatObjects(new IotaFactory()).keys()])
      .toStrictEqual(['iota']);
  });

  test('`makeHostObjects()` checks its options', () => {
    expect(() => BuiltIns.makeHostObjects(/** @type {*} */ (null)))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects(/** @type {*} */ ({ stdio: null })))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects(
      /** @type {*} */ ({ fileSystem: NO_FILES }))).toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects({ stdout: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects({ stdin: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects({ terminal: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeHostObjects({ exit: /** @type {*} */ (1) }))
      .toThrow(FlanArgError);
  });

  test('the function `iota` makes its `iota`s with the factory it was made with', () => {
    const factory = new IotaFactory();
    const func    = /** @type {FabricFunction} */ (
      BuiltIns.makeVatObjects(factory).get('iota'));

    expect(/** @type {*} */ (func.call([])).sequence).toBe(0n);
    expect(factory.makeIota().sequence).toBe(1n);
    expect(/** @type {*} */ (func.call([])).sequence).toBe(2n);
  });

  test('the function `iota` has the name `iota` and the sequence number -1', () => {
    const func = /** @type {FabricFunction} */ (
      newVat().capabilityElseNull('iota'));

    expect(func.name).toBe('iota');
    expect(func.arity).toBe(0);
    expect(func.iota.sequence).toBe(-1n);
    expect(func.iota.name).toBe('iota');
  });

  test('the streams are objects numbered -2 and -3', () => {
    const vat    = newVat();
    const stdout =
      /** @type {FabricOutputStream} */ (vat.capabilityElseNull('stdout'));
    const stderr =
      /** @type {FabricOutputStream} */ (vat.capabilityElseNull('stderr'));

    expect(stdout.typeName).toBe('object');
    expect(stdout.name).toBe('stdout');
    expect(stdout.iota.sequence).toBe(-2n);
    expect(stdout.iota.name).toBe('stdout');
    expect(stderr.name).toBe('stderr');
    expect(stderr.iota.sequence).toBe(-3n);
    expect(stderr.iota.name).toBe('stderr');
    expect(stdout.equals(stderr)).toBe(false);
    expect(stdout.equals(stdout)).toBe(true);
  });

  test('the intrinsics object is numbered -4, and is the one every vat has', () => {
    const one = newVat().intrinsics;
    const two = new Vat(ImportSources.CORE).intrinsics;

    expect(one).toBe(FabricIntrinsics.INSTANCE);
    expect(two).toBe(one);
    expect(FabricIntrinsics.INSTANCE.iota.sequence).toBe(-4n);
    expect(FabricIntrinsics.INSTANCE.iota.sequence)
      .toBe(FabricIntrinsics.SEQUENCE);
    expect(FabricIntrinsics.INSTANCE.iota.name).toBe('intrinsics');
    expect(BuiltIns.NAMES).not.toContain('intrinsics');
  });

  test('the input stream is an object numbered -5', () => {
    const vat   = new Vat(StandardImports.of({ stdin: EMPTY_SOURCE }));
    const stdin = /** @type {FabricInputStream} */ (
      vat.capabilityElseNull('stdin'));

    expect(stdin.typeName).toBe('object');
    expect(stdin.className).toBe('InputStream');
    expect(stdin.iota.sequence).toBe(-5n);
    expect(stdin.iota.name).toBe('stdin');
  });

  test('a stream prints through the sink its vat was given', () => {
    const calls = [];
    const sink  = (name) => ({
      printStr:   (text) => calls.push([name, 'str', text]),
      printValue: (value, format) => calls.push([name, 'value', value, format])
    });
    const vat = new Vat(
      StandardImports.of({ stdout: sink('out'), stderr: sink('err') }));
    const run = (text) => vat.prepareProgram(FlanParser.parseEvalProgram(
      'import { stderr, stdout } from cap:\n'
        + `import { json } from core:dataFormats\n${text}`))
      .evaluateElseNull(vat.globalEnvironment);

    expect(run('stdout.printStr("a\\n")')).toBeNull();
    expect(run('stderr.printStr("b")')).toBeNull();
    expect(run('json.write(stderr, 1)')).toBeNull();
    expect(calls[0]).toStrictEqual(['out', 'str', 'a\n']);
    expect(calls[1]).toStrictEqual(['err', 'str', 'b']);
    expect(calls[2][0]).toBe('err');
    expect(calls[2][2].value).toBe(1n);
    expect(calls[2][3]).toBeInstanceOf(PrintFormat);
    expect(calls[2][3].format).toBe('json');
    expect(calls).toHaveLength(3);
  });
});
