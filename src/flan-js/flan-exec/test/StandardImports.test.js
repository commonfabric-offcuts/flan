import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricArray, FabricInt, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import {
  FabricBreaker, FabricInputStream, FabricIntrinsics, FabricOutputStream,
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
 * Gets the `cap:` record of a resolution.
 *
 * @param {ImportSources} sources The resolution.
 * @returns {FabricRecord} The record.
 */
const capOf = (sources) => /** @type {FabricRecord} */ (
  sources.recordElseNull(StandardImports.CAP_SOURCE));

/**
 * Gets a member of the `cap:` record of a resolution.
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
    expect(StandardImports.CAP_SOURCE).toBe(Vat.CAP_SOURCE);
  });

  test('with nothing given, its `cap:` holds only `terminal`', () => {
    const cap = capOf(StandardImports.of());

    expect([...cap.entries()].map(([k]) => k)).toStrictEqual(['terminal']);
    expect(cap.getElseNull('terminal')).toBeInstanceOf(FabricTerminal);
  });

  test('holds the host-made objects it is given facilities for', () => {
    const sources = StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: EMPTY_SOURCE,
      exit: true, fileSystem: NO_FILES
    });

    expect(capMember(sources, 'stdout')).toBeInstanceOf(FabricOutputStream);
    expect(capMember(sources, 'stderr')).toBeInstanceOf(FabricOutputStream);
    expect(capMember(sources, 'stdin')).toBeInstanceOf(FabricInputStream);
    expect(capMember(sources, 'exit')).toBeInstanceOf(FabricBreaker);
    expect(capMember(sources, 'iota')).toBeNull();
    expect(capMember(sources, 'fileSystem')).toBeNull();
    expect(sources.fileOpener).toBe(NO_FILES);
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
    expect(new Vat(sources).intrinsics).toBe(set);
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
    ${'exit not a boolean'}      | ${{ exit: 1 }}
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

  test('serves any number of vats, each adding its own `iota`', () => {
    const sources = StandardImports.of({ stdout: QUIET_SINK });
    const one     = new Vat(sources);
    const two     = new Vat(sources);

    expect(one.capabilityElseNull('stdout'))
      .toBe(capMember(sources, 'stdout'));
    expect(two.capabilityElseNull('stdout'))
      .toBe(capMember(sources, 'stdout'));
    expect(one.capabilityElseNull('iota'))
      .not.toBe(two.capabilityElseNull('iota'));
    expect(capMember(sources, 'iota')).toBeNull();
    expect(Object.isFrozen(sources)).toBe(true);
    expect(Object.isFrozen(StandardImports)).toBe(true);
  });
});
