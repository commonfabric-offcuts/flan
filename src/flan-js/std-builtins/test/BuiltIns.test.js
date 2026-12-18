import { FabricClass, FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  ImportSources, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import {
  BuiltIns, FabricDebugger, FabricDebuggerFormat
} from '@this/std-builtins';
import {
  FabricBreaker, FabricError, FabricErrors, FabricFileSystem, FabricForwarder,
  FabricGuard, FabricGuards, FabricInputStream, FabricIntrinsics,
  FabricOutputStream, FabricTerminal, FabricTty, FabricVat, FabricVats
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
  test('every built-in class, metaclass, and shared function has a distinct negative number', () => {
    const host = BuiltIns.makeHostObjects({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      debugger: true
    });
    const ofVat = BuiltIns.makeVatObjects(
      new IotaFactory(), NO_FILES, VatMaker.STANDARD);
    const exit  = FabricBreaker.makeVatExit();

    expect(FabricTty.RECORD.size).toBeGreaterThan(0);
    expect(FabricErrors.RECORD.size).toBeGreaterThan(0);
    expect(FabricGuards.RECORD.size).toBeGreaterThan(0);
    expect(FabricIntrinsics.INSTANCE.withOverrides({})).toBeDefined();

    const classes = [
      FabricClass.ANY, FabricClass.VALUE, FabricClass.OBJECT, FabricClass.CLASS,
      ...FabricClass.TYPE_CLASSES,
      FabricBreaker.CLASS, FabricError.CLASS, FabricFileSystem.CLASS,
      FabricFunction.CLASS, FabricGuard.CLASS, FabricInputStream.CLASS,
      FabricIntrinsics.CLASS, FabricOutputStream.CLASS, FabricTerminal.CLASS,
      FabricVat.CLASS, FabricVats.CLASS, FabricForwarder.CLASS,
      FabricDebugger.CLASS, FabricDebuggerFormat.CLASS
    ];
    const sharedFunctions = [
      FabricTty.RECORD.getElseNull('modeOf'),
      ...FabricErrors.RECORD.values(),
      ...FabricGuards.RECORD.values()
    ];
    const sharedSeqs = [
      ...classes.flatMap(
        (cls) => [cls.iota.sequence, cls.metaclass.iota.sequence]),
      ...sharedFunctions.map(
        (fn) => /** @type {FabricObject} */ (fn).iota.sequence)
    ];

    for (const seq of sharedSeqs) {
      expect(seq).toBeLessThan(0n);
    }

    expect(new Set(sharedSeqs).size).toBe(sharedSeqs.length);

    const dbg = /** @type {FabricDebugger} */ (host.get('debugger'));
    const allSeqs = [
      ...sharedSeqs,
      ...[...host.values()].map(
        (v) => /** @type {FabricObject} */ (v).iota.sequence),
      dbg.format.iota.sequence,
      ...[...ofVat.values()].map(
        (v) => /** @type {FabricObject} */ (v).iota.sequence),
      exit.iota.sequence,
      FabricIntrinsics.INSTANCE.iota.sequence
    ];

    expect(new Set(allSeqs).size).toBe(allSeqs.length);
  });

  test('`NAMES` lists the built-in grant objects', () => {
    expect(BuiltIns.NAMES).toStrictEqual([
      'stdout', 'stderr', 'stdin', 'fileSystem', 'terminal', 'vats',
      'debugger'
    ]);
    expect(Object.isFrozen(BuiltIns.NAMES)).toBe(true);
  });

  test('`VAT_NAMES` lists those a vat makes, which mint its identities', () => {
    expect(BuiltIns.VAT_NAMES).toStrictEqual(['fileSystem', 'vats']);
    expect(Object.isFrozen(BuiltIns.VAT_NAMES)).toBe(true);
  });

  test('the two kinds together make each built-in object, with its name and a distinct number', () => {
    const host     = BuiltIns.makeHostObjects(
      { stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE });
    const ofVat    = BuiltIns.makeVatObjects(new IotaFactory(), NO_FILES);
    const bindings = new Map([...host, ...ofVat]);
    const seqs     = new Set();

    expect([...host.keys()])
      .toStrictEqual(['stdout', 'stderr', 'stdin', 'terminal']);
    expect([...ofVat.keys()]).toStrictEqual(['fileSystem']);
    expect(bindings.get('fileSystem')).toBeInstanceOf(FabricFileSystem);
    expect(bindings.get('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stdin')).toBeInstanceOf(FabricInputStream);
    expect(bindings.get('terminal')).toBeInstanceOf(FabricTerminal);

    for (const [name, value] of bindings) {
      const { iota } = /** @type {FabricObject} */ (value);

      expect(typeof iota.sequence).toBe('bigint');
      expect(iota.name).toBe(name);
      seqs.add(iota.sequence);
    }

    expect(seqs.size).toBe(bindings.size);
  });

  test('`makeVatObjects()` makes `vats` only if it is given a vat maker', () => {
    const maker = { make: () => { throw new Error('nope'); } };
    const ofVat = BuiltIns.makeVatObjects(new IotaFactory(), NO_FILES, maker);
    const vats  = /** @type {FabricVats} */ (ofVat.get('vats'));
    const fs    = /** @type {FabricFileSystem} */ (ofVat.get('fileSystem'));

    expect([...ofVat.keys()]).toStrictEqual(['fileSystem', 'vats']);
    expect(vats).toBeInstanceOf(FabricVats);
    expect(vats.iota.sequence).not.toBe(fs.iota.sequence);
    expect(vats.iota.name).toBe('vats');
    expect(vats.maker).toBe(maker);
  });

  test('`makeHostObjects()` makes a stream only if it is given a sink or source', () => {
    const none    = BuiltIns.makeHostObjects();
    const outOnly =
      BuiltIns.makeHostObjects({ stdout: QUIET_SINK, stderr: null });

    expect([...none.keys()]).toStrictEqual(['terminal']);
    expect(outOnly.get('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(/** @type {*} */ (outOnly.get('stdout')).iota.name).toBe('stdout');
    expect(outOnly.has('stderr')).toBe(false);
    expect(outOnly.has('stdin')).toBe(false);
  });

  test('`makeHostObjects()` makes `debugger` only if asked', () => {
    const one = /** @type {*} */ (
      BuiltIns.makeHostObjects({ debugger: true }).get('debugger'));

    expect(BuiltIns.makeHostObjects().has('debugger')).toBe(false);
    expect(one).toBeInstanceOf(FabricDebugger);
    expect(one.iota.name).toBe('debugger');
    expect(one.format.iota.name).toBe('debuggerFormat');
    expect(one.iota.sequence).not.toBe(one.format.iota.sequence);
    expect(() => BuiltIns.makeHostObjects(
      { debugger: /** @type {*} */ (1) })).toThrow(FlanArgError);
  });

  test('`makeVatObjects()` makes a file system only given a file opener', () => {
    expect([...BuiltIns.makeVatObjects(new IotaFactory()).keys()])
      .toStrictEqual([]);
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
    expect(() => BuiltIns.makeHostObjects(/** @type {*} */ ({ exit: true })))
      .toThrow(FlanArgError);
  });

  test('the streams are distinct objects named `stdout` and `stderr`', () => {
    const vat    = newVat();
    const stdout =
      /** @type {FabricOutputStream} */ (vat.capabilityElseNull('stdout'));
    const stderr =
      /** @type {FabricOutputStream} */ (vat.capabilityElseNull('stderr'));
    const next   = vat.makeIota().sequence;

    expect(stdout.typeName).toBe('object');
    expect(stdout.name).toBe('stdout');
    expect(stdout.iota.sequence).toBeLessThan(next);
    expect(stdout.iota.name).toBe('stdout');
    expect(stderr.name).toBe('stderr');
    expect(stderr.iota.sequence).toBeLessThan(next);
    expect(stderr.iota.name).toBe('stderr');
    expect(stdout.iota.sequence).not.toBe(stderr.iota.sequence);
    expect(stdout.equals(stderr)).toBe(false);
    expect(stdout.equals(stdout)).toBe(true);
  });

  test('the intrinsics object is named `intrinsics`, and each vat has its own', () => {
    const vat1 = newVat();
    const vat2 = new Vat(ImportSources.CORE);
    const one  = vat1.intrinsics;
    const two  = vat2.intrinsics;

    expect(one).not.toBe(FabricIntrinsics.INSTANCE);
    expect(two).not.toBe(one);
    expect(one.isStandard).toBe(true);
    expect(one.iota.name).toBe('intrinsics');
    expect(two.iota.name).toBe('intrinsics');
    expect(one.iota.sequence).toBeLessThan(vat1.makeIota().sequence);
    expect(two.iota.sequence).toBeLessThan(vat2.makeIota().sequence);
    expect(FabricIntrinsics.INSTANCE.iota.name).toBe('intrinsics');
    expect(BuiltIns.NAMES).not.toContain('intrinsics');
  });

  test('the input stream is an object named `stdin`', () => {
    const vat   = new Vat(StandardImports.of({ stdin: EMPTY_SOURCE }));
    const stdin = /** @type {FabricInputStream} */ (
      vat.capabilityElseNull('stdin'));

    expect(stdin.typeName).toBe('object');
    expect(stdin.className).toBe('InputStream');
    expect(stdin.iota.sequence).toBeLessThan(vat.makeIota().sequence);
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
    const run = (text) => {
      const program = FlanParser.parseEvalProgram(text);

      return vat.prepareProgram(program)
        .evaluateElseNull(vat.environmentFor(program));
    };

    expect(run('stdout.printStr("a\\n")')).toBeNull();
    expect(run('stderr.printStr("b")')).toBeNull();
    expect(run('import { json } from core:dataFormats\njson.write(stderr, 1)'))
      .toBeNull();
    expect(calls[0]).toStrictEqual(['out', 'str', 'a\n']);
    expect(calls[1]).toStrictEqual(['err', 'str', 'b']);
    expect(calls[2][0]).toBe('err');
    expect(calls[2][2].value).toBe(1n);
    expect(calls[2][3]).toBeInstanceOf(PrintFormat);
    expect(calls[2][3].format).toBe('json');
    expect(calls).toHaveLength(3);
  });
});
