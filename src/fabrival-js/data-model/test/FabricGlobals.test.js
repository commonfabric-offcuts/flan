import {
  BaseFabricValue, FabricArray, FabricGlobals, FabricInteger, FabricRecord,
  FabricString, Hole
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Fid1 } from '@this/hash-fid1';
import { ValueParser } from '@this/parser';

const str   = (s) => new FabricString(s);
const parse = (text) => ValueParser.parseOne(text);

beforeAll(() => {
  if (!BaseFabricValue.HASH_ALGORITHMS.includes('fid1')) {
    BaseFabricValue.registerHashAlgorithm(Fid1);
  }
});

const plain = () => ({
  env:  { HOME: '/home/x', PATH: '/bin' },
  argv: ['fvi', '--no-read', 'globals.args', 'a'],
  args: [str('a')]
});

describe('FabricGlobals', () => {
  test('is the registered type `globals`, with no primitive form', () => {
    expect(FabricGlobals.TYPE_NAME).toBe('globals');
    expect(BaseFabricValue.classForTypeName('globals')).toBe(FabricGlobals);
    expect(BaseFabricValue.hasPrimitiveForm('globals')).toBe(false);
    expect(FabricGlobals.from(plain()).typeName).toBe('globals');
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
    const args = new FabricArray([new FabricInteger(1n)]);

    const holey = new FabricArray([Hole.INSTANCE]);
    const bad   = (fn) => expect(fn).toThrow(FabrivalArgumentError);

    expect(new FabricGlobals(env, argv, args).args).toBe(args);
    bad(() => new FabricGlobals(parse('{ A: 1 }'), argv, args));
    bad(() => new FabricGlobals(env, parse('[1]'), args));
    bad(() => new FabricGlobals(env, holey, args));
    bad(() => new FabricGlobals(env, argv, holey));
    bad(() => new FabricGlobals({}, argv, args));
    bad(() => FabricGlobals.from({ ...plain(), argv: /** @type {*} */ (['fvi', 1]) }));
    bad(() => FabricGlobals.from({ ...plain(), args: /** @type {*} */ (['a']) }));
    bad(() => FabricGlobals.from({ ...plain(), env: null }));
  });

  test('is equal to another with the same parts', () => {
    const a = FabricGlobals.from(plain());
    const b = FabricGlobals.from(plain());
    const c = FabricGlobals.from({ ...plain(), args: [] });

    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
    expect(a.equals(str('x'))).toBe(false);
  });

  test('has the accessors `.type`, `.env`, `.argv`, and `.args` only', () => {
    const globals = FabricGlobals.from(plain());
    const env     = Environment.EMPTY.with('globals', globals);
    const run     = (text) => Expression.parse(text).evaluate(env);

    expect(run('globals.type').equals(str('globals'))).toBe(true);
    expect(run('globals.env["HOME"]').equals(str('/home/x'))).toBe(true);
    expect(run('globals.argv[0]').equals(str('fvi'))).toBe(true);
    expect(run('globals.argv.length').equals(new FabricInteger(4n))).toBe(true);
    expect(run('globals.args[0]').equals(str('a'))).toBe(true);
    expect(() => run('globals.length'))
      .toThrow('Cannot get `.length` of a value of type `globals`.');
    expect(() => run('globals[0]'))
      .toThrow('Cannot index a value of type `globals`.');
  });

  test('cannot be hashed', () => {
    const globals = FabricGlobals.from(plain());
    const env     = Environment.EMPTY.with('globals', globals);

    expect(() => Expression.parse('globals.hash').evaluate(env))
      .toThrow('Cannot hash a value of type `globals`.');
    expect(() => Expression.parse('globals.hashUsing("fid1")').evaluate(env))
      .toThrow('Cannot hash a value of type `globals`.');
  });
});
