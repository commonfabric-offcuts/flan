import { FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { BuiltIns, FabricCore } from '@this/std-builtins';
import {
  FabricBreaker, FabricFileSystem, FabricInputStream, FabricIntrinsics,
  FabricOutputStream, FabricTerminal
} from '@this/std-core';
import { PrintFormat } from '@this/std-print';

/** @typedef {import('@this/data-model').FabricObject} FabricObject */

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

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
const newVat = () => new Vat({ stdout: QUIET_SINK, stderr: QUIET_SINK });

describe('BuiltIns', () => {
  test('`NAMES` lists the built-in objects in the order of their sequence numbers', () => {
    expect(BuiltIns.NAMES).toStrictEqual([
      'iota', 'stdout', 'stderr', 'intrinsics', 'stdin', 'fileSystem', 'exit',
      'terminal'
    ]);
    expect(Object.isFrozen(BuiltIns.NAMES)).toBe(true);
  });

  test('`make()` makes each built-in object, under its name, in order', () => {
    const bindings = BuiltIns.make(new IotaFactory(), {
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      fileSystem: NO_FILES, exit: true
    });
    const numbers  = [-1n, -2n, -3n, -4n, -5n, -14n, -15n, -18n];

    expect([...bindings.keys()]).toStrictEqual([...BuiltIns.NAMES, 'core']);
    expect(bindings.get('fileSystem')).toBeInstanceOf(FabricFileSystem);
    expect(bindings.get('core')).toBe(FabricCore.INSTANCE);
    expect(bindings.get('iota')).toBeInstanceOf(FabricFunction);
    expect(bindings.get('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(bindings.get('intrinsics')).toBe(FabricIntrinsics.INSTANCE);
    expect(bindings.get('stdin')).toBeInstanceOf(FabricInputStream);
    expect(bindings.get('exit')).toBeInstanceOf(FabricBreaker);
    expect(bindings.get('terminal')).toBeInstanceOf(FabricTerminal);
    [...bindings.values()].slice(0, -1).forEach((value, i) => {
      const { iota } = /** @type {FabricObject} */ (value);

      expect(iota.sequence).toBe(numbers[i]);
      expect(iota.name).toBe(BuiltIns.NAMES[i]);
    });
  });

  test('`make()` makes a stream only if it is given a sink or source', () => {
    const factory = new IotaFactory();
    const none    = BuiltIns.make(factory);
    const outOnly =
      BuiltIns.make(factory, { stdout: QUIET_SINK, stderr: null });

    expect(none.has('stdout')).toBe(false);
    expect(none.has('stderr')).toBe(false);
    expect(none.has('stdin')).toBe(false);
    expect(none.has('fileSystem')).toBe(false);
    expect(none.has('exit')).toBe(false);
    expect(none.get('terminal')).toBeInstanceOf(FabricTerminal);
    expect([...none.keys()]).toStrictEqual(
      [...BuiltIns.NAMES.filter((name) => !name.startsWith('std')
        && (name !== 'fileSystem') && (name !== 'exit')),
      'core']);
    expect(/** @type {*} */ (none.get('intrinsics')).iota.sequence)
      .toBe(-4n);
    expect(/** @type {*} */ (outOnly.get('stdout')).iota.sequence)
      .toBe(-2n);
    expect(outOnly.has('stderr')).toBe(false);
    expect(outOnly.has('stdin')).toBe(false);
  });

  test('`make()` checks its streams', () => {
    const factory = new IotaFactory();

    expect(() => BuiltIns.make(factory, null)).toThrow(FlanArgError);
    expect(() => BuiltIns.make(factory, { stdio: null }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.make(factory, { stdout: {} }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.make(factory, { stdin: {} }))
      .toThrow(FlanArgError);
    expect(() => BuiltIns.make(factory, { terminal: {} }))
      .toThrow(FlanArgError);
  });

  test('the function `iota` makes its `iota`s with the factory it was made with', () => {
    const factory = new IotaFactory();
    const func    = /** @type {FabricFunction} */ (
      BuiltIns.make(factory).get('iota'));

    expect(/** @type {*} */ (func.call([])).sequence).toBe(0n);
    expect(factory.makeIota().sequence).toBe(1n);
    expect(/** @type {*} */ (func.call([])).sequence).toBe(2n);
  });

  test('the function `iota` has the name `iota` and the sequence number -1', () => {
    const func = /** @type {FabricFunction} */ (
      newVat().globalEnvironment.lookup('iota'));

    expect(func.name).toBe('iota');
    expect(func.arity).toBe(0);
    expect(func.iota.sequence).toBe(-1n);
    expect(func.iota.name).toBe('iota');
  });

  test('the streams are objects numbered -2 and -3', () => {
    const env    = newVat().globalEnvironment;
    const stdout = /** @type {FabricOutputStream} */ (env.lookup('stdout'));
    const stderr = /** @type {FabricOutputStream} */ (env.lookup('stderr'));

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
    const one = newVat().globalEnvironment.lookup('intrinsics');
    const two = new Vat().globalEnvironment.lookup('intrinsics');

    expect(one).toBe(FabricIntrinsics.INSTANCE);
    expect(two).toBe(one);
    expect(FabricIntrinsics.INSTANCE.iota.sequence).toBe(-4n);
    expect(FabricIntrinsics.INSTANCE.iota.sequence)
      .toBe(BigInt(-1 - BuiltIns.NAMES.indexOf('intrinsics')));
    expect(FabricIntrinsics.INSTANCE.iota.name).toBe('intrinsics');
  });

  test('the input stream is an object numbered -5', () => {
    const vat   = new Vat({ stdin: EMPTY_SOURCE });
    const stdin = /** @type {FabricInputStream} */ (
      vat.globalEnvironment.lookup('stdin'));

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
    const vat = new Vat({ stdout: sink('out'), stderr: sink('err') });
    const env = vat.globalEnvironment;
    const run = (text) =>
      prepare(text).evaluateElseNull(env);

    expect(run('stdout.printStr("a\\n")')).toBeNull();
    expect(run('stderr.printStr("b")')).toBeNull();
    expect(run('core.dataFormats.json.write(stderr, 1)')).toBeNull();
    expect(calls[0]).toStrictEqual(['out', 'str', 'a\n']);
    expect(calls[1]).toStrictEqual(['err', 'str', 'b']);
    expect(calls[2][0]).toBe('err');
    expect(calls[2][2].value).toBe(1n);
    expect(calls[2][3]).toBeInstanceOf(PrintFormat);
    expect(calls[2][3].format).toBe('json');
    expect(calls).toHaveLength(3);
  });
});
