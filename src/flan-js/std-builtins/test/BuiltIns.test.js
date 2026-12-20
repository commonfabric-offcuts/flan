import { FabricClass, FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  ImportSources, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import {
  BuiltIns, FabricDataFormat, FabricDataFormats, FabricDebugFormat,
  FabricDebugger, FabricDebuggerFormat, FabricFlanCodeFormat,
  FabricFormatReader, FabricStringFormat, FabricValueFormat
} from '@this/std-builtins';
import {
  FabricBreaker, FabricError, FabricErrors, FabricFileSystem, FabricForwarder,
  FabricGuard, FabricGuards, FabricInputStream, FabricIntrinsics,
  FabricOutputStream, FabricRewindableInputStream, FabricStreamMark,
  FabricTerminal, FabricTty, FabricVat, FabricVats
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
  test('every shared built-in has a distinct negative number, and every per-vat built-in has a distinct non-negative number', () => {
    const vat = new Vat(StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      fileSystem: NO_FILES, vats: VatMaker.STANDARD, debugger: true
    }));

    const derived = FabricIntrinsics.INSTANCE.withOverrides({});

    expect(FabricTty.RECORD.size).toBeGreaterThan(0);
    expect(FabricErrors.RECORD.size).toBeGreaterThan(0);
    expect(FabricGuards.RECORD.size).toBeGreaterThan(0);
    expect(derived).toBeDefined();

    const classes = [
      FabricClass.ANY, FabricClass.VALUE, FabricClass.OBJECT, FabricClass.CLASS,
      ...FabricClass.TYPE_CLASSES,
      FabricBreaker.CLASS, FabricError.CLASS, FabricFileSystem.CLASS,
      FabricFunction.CLASS, FabricGuard.CLASS, FabricInputStream.CLASS,
      FabricIntrinsics.CLASS, FabricOutputStream.CLASS,
      FabricRewindableInputStream.CLASS, FabricStreamMark.CLASS,
      FabricTerminal.CLASS, FabricVat.CLASS, FabricVats.CLASS,
      FabricForwarder.CLASS, FabricDebugger.CLASS, FabricDebuggerFormat.CLASS,
      FabricDataFormat.CLASS, FabricDebugFormat.CLASS,
      FabricFlanCodeFormat.CLASS, FabricStringFormat.CLASS,
      FabricValueFormat.CLASS, FabricFormatReader.CLASS
    ];
    const sharedObjects = [
      FabricTty.RECORD.getElseNull('modeOf'),
      ...FabricErrors.RECORD.values(),
      ...FabricGuards.RECORD.values(),
      ...FabricDataFormats.RECORD.values()
    ];
    const sharedSeqs = [
      ...classes.flatMap(
        (cls) => [cls.iota.sequence, cls.metaclass.iota.sequence]),
      ...sharedObjects.map(
        (obj) => /** @type {FabricObject} */ (obj).iota.sequence),
      FabricIntrinsics.INSTANCE.iota.sequence,
      derived.iota.sequence
    ];

    for (const seq of sharedSeqs) {
      expect(seq).toBeLessThan(0n);
    }

    expect(new Set(sharedSeqs).size).toBe(sharedSeqs.length);

    const dbg   = /** @type {FabricDebugger} */ (vat.capabilityElseNull('debugger'));
    const next  = vat.makeIota().sequence;
    const perVat = [
      ...BuiltIns.NAMES.map((name) =>
        /** @type {FabricObject} */ (vat.capabilityElseNull(name))),
      dbg.format,
      /** @type {FabricObject} */ (vat.intrinsics.vatExit),
      vat.intrinsics
    ];
    const perVatSeqs = perVat.map((v) => v.iota.sequence);

    for (const seq of perVatSeqs) {
      expect(seq >= 0n).toBe(true);
      expect(seq < next).toBe(true);
    }

    expect(new Set(perVatSeqs).size).toBe(perVatSeqs.length);
  });

  test('`NAMES` lists the built-in grant objects, and `NO_FACILITIES` asks for none', () => {
    expect(BuiltIns.NAMES).toStrictEqual([
      'stdout', 'stderr', 'stdin', 'fileSystem', 'terminal', 'vats',
      'debugger'
    ]);
    expect(Object.isFrozen(BuiltIns.NAMES)).toBe(true);
    expect(Object.isFrozen(BuiltIns.NO_FACILITIES)).toBe(true);
    expect(BuiltIns.namesOf(BuiltIns.NO_FACILITIES)).toStrictEqual([]);

    const factory = new IotaFactory();

    expect([...BuiltIns.makeObjects(factory, BuiltIns.NO_FACILITIES).keys()])
      .toStrictEqual([]);
    expect(factory.makeIota().sequence).toBe(0n);
  });

  test('`makeObjects()` makes each built-in in `NAMES` order with consecutive `0+` numbers', () => {
    const factory    = new IotaFactory();
    const facilities = BuiltIns.facilitiesOf({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      fileSystem: NO_FILES, vats: VatMaker.STANDARD, debugger: true
    });
    const bindings = BuiltIns.makeObjects(factory, facilities);
    const dbg      = /** @type {FabricDebugger} */ (bindings.get('debugger'));

    expect([...bindings.keys()]).toStrictEqual([...BuiltIns.NAMES]);
    expect(BuiltIns.namesOf(facilities)).toStrictEqual([...BuiltIns.NAMES]);
    expect(bindings.get('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stdin')).toBeInstanceOf(FabricInputStream);
    expect(bindings.get('fileSystem')).toBeInstanceOf(FabricFileSystem);
    expect(bindings.get('terminal')).toBeInstanceOf(FabricTerminal);
    expect(bindings.get('vats')).toBeInstanceOf(FabricVats);
    expect(dbg).toBeInstanceOf(FabricDebugger);
    expect(dbg.format).toBeInstanceOf(FabricDebuggerFormat);

    const expected = [
      [bindings.get('stdout'), 0n, 'stdout'],
      [bindings.get('stderr'), 1n, 'stderr'],
      [bindings.get('stdin'), 2n, 'stdin'],
      [bindings.get('fileSystem'), 3n, 'fileSystem'],
      [bindings.get('terminal'), 4n, 'terminal'],
      [bindings.get('vats'), 5n, 'vats'],
      [dbg, 6n, 'debugger'],
      [dbg.format, 7n, 'debuggerFormat']
    ];

    for (const [value, seq, name] of expected) {
      const { iota } = /** @type {FabricObject} */ (value);

      expect(iota.sequence).toBe(seq);
      expect(iota.name).toBe(name);
    }

    expect(factory.makeIota().sequence).toBe(8n);
  });

  test('absent capabilities are omitted and consume no sequence numbers', () => {
    const factory    = new IotaFactory();
    const facilities = BuiltIns.facilitiesOf(
      { stdout: QUIET_SINK, debugger: true }, false);
    const bindings = BuiltIns.makeObjects(factory, facilities);
    const out      = /** @type {FabricOutputStream} */ (bindings.get('stdout'));
    const dbg      = /** @type {FabricDebugger} */ (bindings.get('debugger'));

    expect([...bindings.keys()]).toStrictEqual(['stdout', 'debugger']);
    expect(BuiltIns.namesOf(facilities)).toStrictEqual(['stdout', 'debugger']);
    expect(out.iota.sequence).toBe(0n);
    expect(dbg.iota.sequence).toBe(1n);
    expect(dbg.format.iota.sequence).toBe(2n);
    expect(factory.makeIota().sequence).toBe(3n);
  });

  test('`facilitiesOf()` includes `terminal` by default and each other object only if given', () => {
    const none    = BuiltIns.facilitiesOf();
    const outOnly =
      BuiltIns.facilitiesOf({ stdout: QUIET_SINK, stderr: null });

    expect(BuiltIns.namesOf(none)).toStrictEqual(['terminal']);
    expect(BuiltIns.namesOf(outOnly)).toStrictEqual(['stdout', 'terminal']);
    expect(Object.isFrozen(none)).toBe(true);
    expect(none.debugger).toBe(false);
    expect(none.fileSystem).toBeNull();
    expect(none.vats).toBeNull();
    expect(outOnly.stdout?.sink).toBe(QUIET_SINK);
    expect(outOnly.stderr).toBeNull();
    expect(outOnly.stdin).toBeNull();
  });

  test('`facilitiesOf()` and `makeObjects()` check their arguments', () => {
    expect(() => BuiltIns.facilitiesOf(/** @type {*} */ (null)))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({}, /** @type {*} */ (1)))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf(/** @type {*} */ ({ stdio: null })))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ stdout: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ stderr: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ stdin: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ fileSystem: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ terminal: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ vats: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf({ debugger: /** @type {*} */ (1) }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.facilitiesOf(/** @type {*} */ ({ exit: true })))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.makeObjects(
      /** @type {*} */ ({}), BuiltIns.NO_FACILITIES)).toThrow(FlanArgError);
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
