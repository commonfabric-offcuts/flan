import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricArray, FabricInt, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import {
  FabricFileSystem, FabricInputStream, FabricIntrinsics, FabricOutputStream,
  FabricTerminal
} from '@this/std-core';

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
 * Gets the grant of a resolution.
 *
 * @param {ImportSources} sources The resolution.
 * @returns {FabricRecord} The record.
 */
const capOf = (sources) => sources.grant;

/**
 * Gets a member of the grant of a resolution.
 *
 * @param {ImportSources} sources The resolution.
 * @param {string} name The name.
 * @returns {*} The member, or `null` if none.
 */
const capMember = (sources, name) => capOf(sources).getElseNull(name);

describe('StandardImports.of()', () => {
  test('is an import resolution with the `core:` sources', () => {
    const sources = StandardImports.of();

    expect(sources).toBeInstanceOf(ImportSources);
    expect(sources.recordElseNull('core:base'))
      .toBe(ImportSources.CORE.recordElseNull('core:base'));
    expect(sources.intrinsics).toBe(FabricIntrinsics.STANDARD);
    expect(sources.fileOpener).toBeNull();
    expect(sources.recordElseNull('cap:')).toBeNull();
  });

  test('with nothing given, its grant is empty and its facilities include only `terminal`', () => {
    const sources = StandardImports.of();
    const vat     = new Vat(sources);

    expect([...capOf(sources).entries()]).toStrictEqual([]);
    expect(Vat.grantNamesOf(sources)).toStrictEqual(['terminal']);
    expect(sources.facilities.hasTerminal).toBe(true);
    expect(vat.capabilityElseNull('terminal')).toBeInstanceOf(FabricTerminal);
  });

  test('records the host facilities it is given, and vats make their own built-in objects from them', () => {
    const sources = StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      fileSystem: NO_FILES
    });
    const vat = new Vat(sources);

    expect([...capOf(sources).entries()]).toStrictEqual([]);
    expect(sources.facilities.stdout).toBe(QUIET_SINK);
    expect(sources.facilities.stderr).toBe(QUIET_SINK);
    expect(sources.facilities.stdin).toBe(EMPTY_SOURCE);
    expect(sources.fileOpener).toBe(NO_FILES);
    expect(Vat.grantNamesOf(sources)).toStrictEqual([
      'fileSystem', 'stderr', 'stdin', 'stdout', 'terminal'
    ]);
    expect(vat.capabilityElseNull('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(vat.capabilityElseNull('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(vat.capabilityElseNull('stdin')).toBeInstanceOf(FabricInputStream);
    expect(vat.capabilityElseNull('fileSystem'))
      .toBeInstanceOf(FabricFileSystem);
    expect(vat.capabilityElseNull('terminal')).toBeInstanceOf(FabricTerminal);
    expect(vat.capabilityElseNull('exit')).toBeNull();
  });

  test('holds `args`, `argv`, and `env`, each only if given', () => {
    const sources = StandardImports.of({
      args: [new FabricInt(1n)], argv: ['fvi', 'x'], env: { A: 'b' }
    });

    expect(capMember(sources, 'args')
      .equals(Fval1Parser.parseOne('[1]'))).toBe(true);
    expect(capMember(sources, 'argv')
      .equals(Fval1Parser.parseOne('["fvi", "x"]'))).toBe(true);
    expect(capMember(sources, 'env')
      .equals(Fval1Parser.parseOne('{ A: "b" }'))).toBe(true);
    expect(capMember(StandardImports.of({ argv: [] }), 'args')).toBeNull();
    expect(capMember(StandardImports.of({ argv: [] }), 'env')).toBeNull();
    expect(capMember(StandardImports.of({ argv: [] }), 'argv'))
      .toBeInstanceOf(FabricArray);
  });

  test('takes the environment as a `Map` too, and only its string values', () => {
    const env = capMember(StandardImports.of({
      env: new Map([['A', 'b'], ['N', /** @type {*} */ (1)]])
    }), 'env');
    const fromObject = capMember(StandardImports.of({
      env: { A: 'b', N: /** @type {*} */ (undefined) }
    }), 'env');

    expect(env).toBeInstanceOf(FabricRecord);
    expect(env.equals(Fval1Parser.parseOne('{ A: "b" }'))).toBe(true);
    expect(fromObject.equals(env)).toBe(true);
  });

  test('takes the intrinsics', () => {
    const set     = FabricIntrinsics.STANDARD.withOverrides({});
    const sources = StandardImports.of({ intrinsics: set });

    expect(sources.intrinsics).toBe(set);

    // A vat has its own copy of the set.
    const own = new Vat(sources).intrinsics;

    expect(own).not.toBe(set);
    expect(own).toBeInstanceOf(set.constructor);
    expect(own.vatIotas).not.toBeNull();
  });

  test('throws an argument error for a hole in `argv` or `args`', () => {
    const argv    = ['fvi'];
    const args    = [new FabricString('a')];
    const present = /** @type {*} */ ([undefined]);

    argv[2] = 'a';
    args[2] = new FabricString('b');

    expect(() => StandardImports.of({ argv }))
      .toThrow('`options.argv` must be of type `Array<string>`.');
    expect(() => StandardImports.of({ args }))
      .toThrow('`options.args` must be of type `Array<FabricValue>`.');
    expect(() => StandardImports.of({ args: present }))
      .toThrow('Expected a `FabricValue`; got `undefined`.');
  });

  test('throws an argument error for a hole in a long sparse `argv` or `args` without visiting each slot', () => {
    // Length 2^30 with two elements: visiting every slot would take about a
    // minute.
    const length = 2 ** 30;
    const argv   = [];
    const args   = [];

    argv[0]          = 'fvi';
    argv[length - 1] = 'a';
    args[0]          = new FabricString('a');
    args[length - 1] = new FabricString('b');

    expect(() => StandardImports.of({ argv }))
      .toThrow('`options.argv` must be of type `Array<string>`.');
    expect(() => StandardImports.of({ args }))
      .toThrow('`options.args` must be of type `Array<FabricValue>`.');
  });

  test.each`
    what                         | options
    ${'options not an object'}   | ${null}
    ${'an unknown option'}       | ${{ stdio: null }}
    ${'a bad print sink'}        | ${{ stdout: {} }}
    ${'a bad byte source'}       | ${{ stdin: {} }}
    ${'a bad terminal facility'} | ${{ terminal: {} }}
    ${'a bad vat facility'}      | ${{ vats: {} }}
    ${'a bad debugger flag'}     | ${{ debugger: 1 }}
    ${'exit, which is no option'} | ${{ exit: true }}
    ${'a bad file opener'}       | ${{ fileSystem: {} }}
    ${'intrinsics not so'}       | ${{ intrinsics: {} }}
    ${'argv not an array'}       | ${{ argv: 'fvi' }}
    ${'argv not of strings'}     | ${{ argv: [1] }}
    ${'args not an array'}       | ${{ args: 1 }}
    ${'args not of values'}      | ${{ args: [1] }}
    ${'env not an object'}       | ${{ env: 'x' }}
    ${'env null'}                | ${{ env: null }}
  `('rejects $what', ({ options }) => {
    expect(() => StandardImports.of(options)).toThrow(FlanArgError);
  });

  test('serves any number of vats, each with its own built-in objects over the shared facilities', () => {
    const sources = StandardImports.of({ stdout: QUIET_SINK });
    const one     = new Vat(sources);
    const two     = new Vat(sources);
    const out1    = /** @type {FabricOutputStream} */ (
      one.capabilityElseNull('stdout'));
    const out2    = /** @type {FabricOutputStream} */ (
      two.capabilityElseNull('stdout'));

    expect(out1).toBeInstanceOf(FabricOutputStream);
    expect(out2).toBeInstanceOf(FabricOutputStream);
    expect(out1).not.toBe(out2);
    expect(out1.sink).toBe(QUIET_SINK);
    expect(out2.sink).toBe(QUIET_SINK);
    expect(out1.iota.sequence).toBe(0n);
    expect(out2.iota.sequence).toBe(0n);
    expect(Object.isFrozen(sources)).toBe(true);
    expect(Object.isFrozen(StandardImports)).toBe(true);
  });
});
