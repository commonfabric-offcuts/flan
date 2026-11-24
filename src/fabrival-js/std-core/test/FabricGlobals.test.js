import { DebugStringifier } from '@this/codec-debug';
import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricInstance, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Environment, FlanRuntime } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { FabricGlobals } from '@this/std-core';

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

const str   = (s) => new FabricString(s);
const parse = (text) => Fval1Parser.parseOne(text);

// A value as Flan reads it: the tag `core.Globals` is a syntax error in FVAL1.
const program = (text) =>
  prepare(text).evaluate(Environment.EMPTY);

beforeAll(async () => {
  if (!BaseFabricValue.HASH_ALGORITHMS.includes('fid1')) {
    BaseFabricValue.registerHashAlgorithm(Fid1);
  }

  await Sha256.init();
});

const plain = () => ({
  env:  { HOME: '/home/x', PATH: '/bin' },
  argv: ['fvi', '--no-read', 'globals.args', 'a'],
  args: [str('a')]
});

describe('FabricGlobals', () => {
  test('is an instance tagged `core.Globals`, not a type of its own', () => {
    const globals = FabricGlobals.from(plain());

    expect(globals).toBeInstanceOf(FabricInstance);
    expect(globals.typeName).toBe('instance');
    expect(globals.tag).toBe(FabricGlobals.TAG);
    expect(FabricGlobals.TAG).toBeInstanceOf(FabricSymbol);
    expect(FabricGlobals.TAG.string).toBe('core.Globals');
    expect(BaseFabricValue.typeNames).not.toContain('globals');
    expect(() => BaseFabricValue.classForTypeName('globals')).toThrow(FabrivalArgumentError);
  });

  test('has a payload record of `args`, `argv`, and `env`', () => {
    const globals = FabricGlobals.from(plain());
    const payload = globals.payload;

    expect(payload.typeName).toBe('record');
    expect([...payload.keys()]).toStrictEqual(['args', 'argv', 'env']);
    expect(payload.getElseNull('args')).toBe(globals.args);
    expect(payload.getElseNull('argv')).toBe(globals.argv);
    expect(payload.getElseNull('env')).toBe(globals.env);
  });

  test('is indistinguishable from a program instance of its tag and payload', () => {
    const globals = FabricGlobals.from({ env: {}, argv: ['fvi'], args: [] });
    const parsed  =
      program('#core.Globals { args: [], argv: ["fvi"], env: {} }');

    expect(parsed).toBeInstanceOf(FabricInstance);
    expect(parsed).not.toBeInstanceOf(FabricGlobals);
    expect(parsed.tag.equals(FabricGlobals.TAG)).toBe(true);
    expect(globals.equals(parsed)).toBe(true);
    expect(DebugStringifier.stringify(globals, DebugStringifier.COMPACT))
      .toBe(DebugStringifier.stringify(parsed, DebugStringifier.COMPACT));
    expect(globals.hash('fid1').equals(parsed.hash('fid1'))).toBe(true);
  });

  test('is built from plain JS parts', () => {
    const globals = FabricGlobals.from(plain());

    expect(globals.env.equals(parse('{ HOME: "/home/x", PATH: "/bin" }'))).toBe(true);
    expect(globals.argv.equals(parse('["fvi", "--no-read", "globals.args", "a"]'))).toBe(true);
    expect(globals.args.equals(parse('["a"]'))).toBe(true);
  });

  test('takes the environment as a `Map` too, and only its string values', () => {
    const env = new Map(/** @type {*} */ ([['A', '1'], ['B', 2], ['C', undefined]]));
    const globals = FabricGlobals.from({ ...plain(), env });

    expect(globals.env.equals(parse('{ A: "1" }'))).toBe(true);
    expect(FabricGlobals.from({ ...plain(), env: { A: '1', B: 2 } }).env
      .equals(parse('{ A: "1" }'))).toBe(true);
  });

  test('is built from values too, and checks them', () => {
    const env  = new FabricRecord([['A', str('1')]]);
    const argv = new FabricArray([str('fvi')]);
    const args = new FabricArray([new FabricInt(1n)]);

    const builder = new FabricArray.Builder();
    builder.addHoles(1);
    const holey = builder.build();
    const bad   = (fn) => expect(fn).toThrow(FabrivalArgumentError);

    expect(new FabricGlobals(env, argv, args).args).toBe(args);
    bad(() => new FabricGlobals(parse('{ A: 1 }'), argv, args));
    bad(() => new FabricGlobals(env, parse('[1]'), args));
    bad(() => new FabricGlobals(env, holey, args));
    bad(() => new FabricGlobals(env, argv, holey));
    // @ts-expect-error: a JS object for a record, on purpose
    bad(() => new FabricGlobals({}, argv, args));
    bad(() => FabricGlobals.from({ ...plain(), argv: /** @type {*} */ (['fvi', 1]) }));
    bad(() => FabricGlobals.from({ ...plain(), args: /** @type {*} */ (['a']) }));
    bad(() => FabricGlobals.from({ ...plain(), env: null }));
  });

  test('throws an argument error for a hole in `argv` or `args`', () => {
    const argv    = ['fvi'];
    const args    = [str('a')];
    const present = /** @type {*} */ ([undefined]);

    argv[2] = 'a';
    args[2] = str('b');

    expect(() => FabricGlobals.from({ ...plain(), argv }))
      .toThrow('`argv` must be of type `Array<string>`.');
    expect(() => FabricGlobals.from({ ...plain(), args }))
      .toThrow('`args` must be of type `Array<FabricValue>`.');
    expect(() => FabricGlobals.from({ ...plain(), args: present }))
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
    args[0]          = str('a');
    args[length - 1] = str('b');

    expect(() => FabricGlobals.from({ ...plain(), argv }))
      .toThrow('`argv` must be of type `Array<string>`.');
    expect(() => FabricGlobals.from({ ...plain(), args }))
      .toThrow('`args` must be of type `Array<FabricValue>`.');
  });

  test('is equal to another with the same parts, as an instance', () => {
    const a = FabricGlobals.from(plain());
    const b = FabricGlobals.from(plain());
    const c = FabricGlobals.from({ ...plain(), args: [] });
    const asParsed = program(
      '#core.Globals { args: ["a"], argv: ["fvi", "--no-read", "globals.args", "a"], env: { HOME: "/home/x", PATH: "/bin" } }');

    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
    expect(a.equals(str('x'))).toBe(false);
    // Tag and payload equal, so equal as instances.
    expect(a.equals(asParsed)).toBe(true);
    expect(asParsed.equals(a)).toBe(true);
  });

  test('has the instance getters and the three shortcuts, no others', () => {
    const globals = FabricGlobals.from(plain());
    const env     = Environment.EMPTY.with('globals', globals);
    const run     = (text) => prepare(text).evaluate(env);

    expect(run('globals.type').equals(new FabricSymbol('instance'))).toBe(true);
    expect(run('globals.tag').equals(new FabricSymbol('core.Globals'))).toBe(true);
    expect(run('globals.tag.string').equals(str('core.Globals'))).toBe(true);
    expect(run('globals.payload.type').equals(new FabricSymbol('record'))).toBe(true);
    expect(run('globals.payload["env"]').equals(globals.env)).toBe(true);
    expect(run('globals.payload.size').equals(new FabricInt(3n))).toBe(true);
    expect(run('globals.env["HOME"]').equals(str('/home/x'))).toBe(true);
    expect(run('globals.argv[0]').equals(str('fvi'))).toBe(true);
    expect(run('globals.argv.length').equals(new FabricInt(4n))).toBe(true);
    expect(run('globals.args[0]').equals(str('a'))).toBe(true);
    expect(() => run('globals.length'))
      .toThrow('Cannot get `.length` of a value of type `instance`.');
    expect(() => run('globals[0]'))
      .toThrow('Cannot index a value of type `instance`.');
  });

  test('hashes, as an instance', () => {
    const globals = FabricGlobals.from(plain());
    const env     = Environment.EMPTY.with('globals', globals);

    expect(prepare('globals.hash(@fid1).type').evaluate(env)
      .equals(new FabricSymbol('hash')))
      .toBe(true);
    expect(prepare('globals.hash(@fid1)').evaluate(env)
      .equals(globals.hash('fid1'))).toBe(true);
  });
});
