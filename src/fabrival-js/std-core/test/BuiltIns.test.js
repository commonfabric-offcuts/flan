import {
  FabricBoolean, FabricFunction, FabricIota, IotaFactory
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { BuiltIns, FabricStream } from '@this/std-core';
import { PrintFormat } from '@this/std-print';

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

/**
 * Makes a vat with both of its streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () => new Vat({ stdout: QUIET_SINK, stderr: QUIET_SINK });

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  prepare(text).evaluate(vat.globalEnvironment);

describe('BuiltIns', () => {
  test('`NAMES` lists the built-in objects in the order of their sequence numbers', () => {
    expect(BuiltIns.NAMES).toStrictEqual([
      'iota', 'stdout', 'stderr', 'op :==:', 'op :!=:', 'op ==', 'op !=',
      'op :<:', 'op :<=:', 'op :>:', 'op :>=:', 'op :<=>:', 'op <', 'op <=',
      'op >', 'op >=', 'op <=>', 'newInstance'
    ]);
    expect(Object.isFrozen(BuiltIns.NAMES)).toBe(true);
  });

  test('`make()` makes each built-in object, under its name, in order', () => {
    const bindings = BuiltIns.make(new IotaFactory(),
      { stdout: QUIET_SINK, stderr: QUIET_SINK });

    expect([...bindings.keys()]).toStrictEqual(BuiltIns.NAMES);
    expect(bindings.get('iota')).toBeInstanceOf(FabricFunction);
    expect(bindings.get('stdout')).toBeInstanceOf(FabricStream);
    expect(bindings.get('stderr')).toBeInstanceOf(FabricStream);
    [...bindings.values()].forEach((value, i) => {
      const { iota } = /** @type {FabricFunction|FabricStream} */ (value);

      expect(iota.sequence).toBe(BigInt(-1 - i));
      expect(iota.name).toBe(BuiltIns.NAMES[i]);
    });
  });

  test('`make()` makes a stream only if it is given a sink', () => {
    const factory = new IotaFactory();
    const none    = BuiltIns.make(factory);
    const outOnly =
      BuiltIns.make(factory, { stdout: QUIET_SINK, stderr: null });

    expect(none.has('stdout')).toBe(false);
    expect(none.has('stderr')).toBe(false);
    expect([...none.keys()]).toStrictEqual(
      BuiltIns.NAMES.filter((name) => !name.startsWith('std')));
    expect(/** @type {*} */ (none.get('op :==:')).iota.sequence).toBe(-4n);
    expect(/** @type {*} */ (outOnly.get('stdout')).iota.sequence)
      .toBe(-2n);
    expect(outOnly.has('stderr')).toBe(false);
  });

  test('`make()` checks its sinks', () => {
    const factory = new IotaFactory();

    expect(() => BuiltIns.make(factory, null)).toThrow(FabrivalArgumentError);
    expect(() => BuiltIns.make(factory, { stdin: null }))
      .toThrow(FabrivalArgumentError);
    expect(() => BuiltIns.make(factory, { stdout: {} }))
      .toThrow(FabrivalArgumentError);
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
    const stdout = /** @type {FabricStream} */ (env.lookup('stdout'));
    const stderr = /** @type {FabricStream} */ (env.lookup('stderr'));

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

  test('the equality functions are functions of two arguments numbered -4 and -5', () => {
    const env   = newVat().globalEnvironment;
    const equal = /** @type {FabricFunction} */ (env.lookup('op :==:'));
    const not   = /** @type {FabricFunction} */ (env.lookup('op :!=:'));

    expect(equal).toBeInstanceOf(FabricFunction);
    expect(equal.name).toBe('op :==:');
    expect(equal.arity).toBe(2);
    expect(equal.iota.sequence).toBe(-4n);
    expect(equal.iota.name).toBe('op :==:');
    expect(not).toBeInstanceOf(FabricFunction);
    expect(not.name).toBe('op :!=:');
    expect(not.arity).toBe(2);
    expect(not.iota.sequence).toBe(-5n);
    expect(not.iota.name).toBe('op :!=:');
  });

  test.each([
    ['1', '1', true],
    ['1', '2', false],
    ['1', '1.', false],
    ['1.', '1.0', true],
    ['nan', 'nan', true],
    ['-0.', '0.', false],
    ['"a"', '"a"', true],
    ['"1"', '1', false],
    ['null', 'undefined', false],
    ['[1, { a: nan }]', '[1, { a: nan }]', true],
    ['[1, "x"]', '[1, 2]', false],
    ['[1, [2]]', '[1, { a: 2 }]', false],
    ['[void]', '[undefined]', false],
    ['[void, 1]', '[void, 1]', true],
    ['{ a: 1, b: 2 }', '{ b: 2, a: 1 }', true],
    ['iota', 'iota', true],
    ['iota', 'iota.iota', false],
    ['iota.iota', 'iota.iota', true],
    ['iota()', 'iota()', false],
    ['stdout', 'stderr', false],
    ['stdout', 'stdout', true]
  ])('`op :==:` of %s and %s is %p, and `op :!=:` the opposite', (a, b, expected) => {
    const vat = newVat();

    expect(evaluate(vat, `#ident("op :==:")(${a}, ${b})`).value)
      .toBe(expected);
    expect(evaluate(vat, `#ident("op :!=:")(${a}, ${b})`).value)
      .toBe(!expected);
    expect(evaluate(vat, `#ident("op :==:")(${b}, ${a})`).value)
      .toBe(expected);
  });

  test('the equality functions check their argument count', () => {
    const vat = newVat();

    expect(() => evaluate(vat, '#ident("op :==:")(1)')).toThrow(
      'Function `op :==:` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, '#ident("op :!=:")(1, 2, 3)')).toThrow(
      'Function `op :!=:` takes 2 arguments; got 3.');
  });

  test.each([
    ['op :<:', -8n],
    ['op :<=:', -9n],
    ['op :>:', -10n],
    ['op :>=:', -11n],
    ['op :<=>:', -12n]
  ])('the ordering function `%s` is a function of two arguments numbered %p', (name, sequence) => {
    const func = /** @type {FabricFunction} */ (
      newVat().globalEnvironment.lookup(name));

    expect(func).toBeInstanceOf(FabricFunction);
    expect(func.name).toBe(name);
    expect(func.arity).toBe(2);
    expect(func.iota.sequence).toBe(sequence);
    expect(func.iota.name).toBe(name);
  });

  test('the intra-type equality functions are functions of two arguments numbered -6 and -7', () => {
    const env   = newVat().globalEnvironment;
    const equal = /** @type {FabricFunction} */ (env.lookup('op =='));
    const not   = /** @type {FabricFunction} */ (env.lookup('op !='));

    expect(equal).toBeInstanceOf(FabricFunction);
    expect(equal.name).toBe('op ==');
    expect(equal.arity).toBe(2);
    expect(equal.iota.sequence).toBe(-6n);
    expect(equal.iota.name).toBe('op ==');
    expect(not).toBeInstanceOf(FabricFunction);
    expect(not.name).toBe('op !=');
    expect(not.arity).toBe(2);
    expect(not.iota.sequence).toBe(-7n);
    expect(not.iota.name).toBe('op !=');
  });

  test.each([
    ['1', '1', true],
    ['1', '2', false],
    ['1.', '1.0', true],
    ['nan', 'nan', false],
    ['nan', '1.', false],
    ['-0.', '0.', true],
    ['infinity', 'infinity', true],
    ['"a"', '"a"', true],
    ['null', 'null', true],
    ['#0x[01]', '#0x[01]', true],
    ['#0x[h: 01]', '#0x[h: 02]', false],
    ['#0x[h: 01]', '#0x[g: 01]', false],
    ['[1, 2]', '[1, 2]', true],
    ['[1, 2]', '[1, 3]', false],
    ['[nan]', '[nan]', false],
    ['[void, 1]', '[void, 1]', true],
    ['[void, 1]', '[0, 1]', false],
    ['{ a: 1, b: [2.] }', '{ b: [2.0], a: 1 }', true],
    ['{ a: 1 }', '{ a: 2 }', false],
    ['#T@1(1)', '#T@1(1)', true],
    ['#T@1(1)', '#T@1(2)', false],
    ['#quant[m: nan]', '#quant[m: nan]', false],
    ['#quant[m: -0.]', '#quant[m: 0.]', true],
    ['#quant[m: 1]', '#quant[m: 2]', false],
    ['iota', 'iota', true],
    ['iota.iota', 'iota.iota', true],
    ['iota()', 'iota()', false],
    ['stdout', 'stderr', false],
    ['stdout', 'stdout', true]
  ])('`op ==` of %s and %s is %p, and `op !=` the opposite', (a, b, expected) => {
    const vat = newVat();

    expect(evaluate(vat, `#ident("op ==")(${a}, ${b})`).value)
      .toBe(expected);
    expect(evaluate(vat, `#ident("op !=")(${a}, ${b})`).value)
      .toBe(!expected);
    expect(evaluate(vat, `#ident("op ==")(${b}, ${a})`).value)
      .toBe(expected);
  });

  test.each([
    ['1', '1.', 'int', 'float'],
    ['1.', '1', 'float', 'int'],
    ['"1"', '1', 'string', 'int'],
    ['null', 'undefined', 'null', 'undefined'],
    ['[1]', '{ a: 1 }', 'array', 'record'],
    ['iota', 'iota.iota', 'object', 'iota'],
    ['@a', '"a"', 'symbol', 'string']
  ])('`op ==` and `op !=` of %s and %s are errors', (a, b, first, second) => {
    const vat     = newVat();
    const message =
      `Cannot compare values of different types: \`${first}\`, \`${second}\`.`;

    expect(() => evaluate(vat, `#ident("op ==")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `#ident("op !=")(${a}, ${b})`))
      .toThrow(message);
  });

  test.each([
    ['[nan]', '[]',
      'Cannot compare arrays of different lengths: 1, 0.'],
    ['[1, "x"]', '[2, 5]',
      'Cannot compare values of different types: `string`, `int`.'],
    ['{ a: 1 }', '{ a: 1, b: 2 }',
      'Cannot compare records of different keys: only one has `b`.'],
    ['#T@1(1)', '#U@1(1)',
      'Cannot compare instances of different tags: `T@1`, `U@1`.'],
    ['stdout', 'iota',
      'Cannot compare objects of different classes: `stream`, `function`.'],
    ['#quant[m: 1.]', '#quant[s: 1.]',
      'Cannot compare quants of different units: `m`, `s`.'],
    ['#quant[m: 1]', '#quant[m: 1.]',
      'Cannot compare values of different types: `int`, `float`.'],
    ['{ a: [1] }', '{ a: [1.] }',
      'Cannot compare values of different types: `int`, `float`.']
  ])('`op ==` and `op !=` of %s and %s are the error %p', (a, b, message) => {
    const vat = newVat();

    for (const name of ['<', '<=', '>', '>=', '<=>']) {
      expect(() => evaluate(vat, `#ident("op ${name}")(${a}, ${b})`))
        .toThrow(message);
    }

    expect(() => evaluate(vat, `(${a})."op <=>"(${b})`)).toThrow(message);

    expect(() => evaluate(vat, `#ident("op ==")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `#ident("op !=")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `(${a})."op =="(${b})`)).toThrow(message);
  });

  test('the intra-type equality functions check their argument count', () => {
    const vat = newVat();

    expect(() => evaluate(vat, '#ident("op ==")(1)')).toThrow(
      'Function `op ==` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, '#ident("op !=")(1, 2, 3)')).toThrow(
      'Function `op !=` takes 2 arguments; got 3.');
  });

  test('the functions `op ==` and `op !=` call the method `op ==` of the first argument', () => {
    const env   = newVat().globalEnvironment;
    const equal = /** @type {FabricFunction} */ (env.lookup('op =='));
    const not   = /** @type {FabricFunction} */ (env.lookup('op !='));
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op =='](other) {
        calls.push(other);
        return super['_model_op =='](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    expect(equal.call([one, two])).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two]);
    expect(not.call([one, two])).toBe(FabricBoolean.TRUE);
    expect(calls).toStrictEqual([two, two]);
    expect(not.call([one, one])).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two, two, one]);
    expect(equal.call([two, one])).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(3);
  });

  test.each([
    ['op <', -13n], ['op <=', -14n], ['op >', -15n], ['op >=', -16n],
    ['op <=>', -17n]
  ])('the function `%s` is a function of two arguments numbered %p', (name, sequence) => {
    const vat  = newVat();
    const func = /** @type {FabricFunction} */ (
      vat.globalEnvironment.lookup(name));

    expect(func).toBeInstanceOf(FabricFunction);
    expect(func.name).toBe(name);
    expect(func.arity).toBe(2);
    expect(func.iota.sequence).toBe(sequence);
    expect(func.iota.name).toBe(name);
    expect(() => evaluate(vat, `#ident("${name}")(1)`)).toThrow(
      `Function \`${name}\` takes 2 arguments; got 1.`);
  });

  test.each([
    // [a, b, `<`, `<=`, `>`, `>=`]
    ['1', '2', true, true, false, false],
    ['2', '2', false, true, false, true],
    ['3', '2', false, false, true, true],
    ['1.5', '2.5', true, true, false, false],
    ['-0.', '0.', false, true, false, true],
    ['nan', 'nan', false, false, false, false],
    ['nan', '1.', false, false, false, false],
    ['1.', 'nan', false, false, false, false],
    ['"a"', '"b"', true, true, false, false],
    ['false', 'true', true, true, false, false],
    ['null', 'null', false, true, false, true],
    ['[1, 2]', '[1, 3]', true, true, false, false],
    ['[1, 2]', '[1, 2]', false, true, false, true],
    ['[2, 0]', '[1, 9]', false, false, true, true],
    ['[nan]', '[nan]', false, false, false, false],
    ['[1, nan]', '[2, nan]', true, true, false, false],
    ['[1, nan]', '[1, nan]', false, false, false, false],
    ['[nan, 1]', '[nan, 2]', false, false, false, false],
    ['[void, 1]', '[0, 1]', true, true, false, false],
    ['[void, 2]', '[void, 1]', false, false, true, true],
    ['{ a: 1, b: 2 }', '{ b: 3, a: 1 }', true, true, false, false],
    ['{ a: 1, b: nan }', '{ a: 0, b: 1. }', false, false, true, true],
    ['{ a: 1, b: nan }', '{ a: 1, b: 1. }', false, false, false, false],
    ['#T@1(1)', '#T@1(2)', true, true, false, false],
    ['#quant[m: 1.]', '#quant[m: 2.]', true, true, false, false],
    ['#quant[m: nan]', '#quant[m: 2.]', false, false, false, false],
    ['#0x[g: 02]', '#0x[h: 01]', true, true, false, false],
    ['#0x[h: 01]', '#0x[h: 01 00]', true, true, false, false],
    ['iota', '#ident("op :==:")', false, false, true, true],
    ['stdout', 'stderr', false, false, true, true],
    ['iota.iota', 'stdout.iota', false, false, true, true]
  ])('the ordering functions of %s and %s are %p, %p, %p, %p', (a, b, ...expected) => {
    const vat = newVat();

    ['<', '<=', '>', '>='].forEach((name, i) => {
      expect(evaluate(vat, `#ident("op ${name}")(${a}, ${b})`).value)
        .toBe(expected[i]);
    });

    // The quaternary compare says the same: a symbol, or no value.
    const [lt, le, gt, ge] = expected;
    let   want     = null;

    if (lt) {
      want = '<';
    } else if (gt) {
      want = '>';
    } else if (le && ge) {
      want = '==';
    }

    const func = /** @type {*} */ (
      prepare(`#ident("op <=>")(${a}, ${b})`)
        .evaluateElseNull(vat.globalEnvironment));
    const meth = /** @type {*} */ (
      prepare(`(${a})."op <=>"(${b})`)
        .evaluateElseNull(vat.globalEnvironment));

    expect((func === null) ? null : func.string).toBe(want);
    expect((meth === null) ? null : meth.string).toBe(want);
    expect(evaluate(vat, `#ident("op ==")(${a}, ${b})`).value)
      .toBe(want === '==');
  });

  test('the quaternary compare produces no value for an unordered pair', () => {
    const vat = newVat();

    expect(evaluate(vat, '#ident("op <=>")(nan, 1.) ?? @unordered').string)
      .toBe('unordered');
    expect(evaluate(vat, '#ident("op <=>")(2., 1.) ?? @unordered').string)
      .toBe('>');
    expect(evaluate(vat, '[nan]."op <=>"([nan]) ?? @unordered').string)
      .toBe('unordered');
    expect(() => evaluate(vat, '#ident("op <=>")(nan, 1.)')).toThrow(
      'produces no value');
  });

  test.each(['<', '<=', '>', '>='])('`op %s` is not a method', (name) => {
    expect(() => evaluate(newVat(), `(1)."op ${name}"(2)`)).toThrow(
      `Cannot call \`."op ${name}"()\` on a value of type \`int\`.`);
  });

  test('the ordering functions and `op <=>` call the method `op <=>` of the first argument', () => {
    const env   = newVat().globalEnvironment;
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op <=>'](other) {
        calls.push(other);
        return super['_model_op <=>'](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    for (const name of ['<', '<=', '>', '>=']) {
      const func = /** @type {FabricFunction} */ (env.lookup(`op ${name}`));

      expect(func.call([one, two]))
        .toBe(FabricBoolean.from(name.startsWith('<')));
      expect(calls.pop()).toBe(two);
      func.call([two, one]);
      expect(calls).toHaveLength(0);
    }

    const quaternary = /** @type {FabricFunction} */ (env.lookup('op <=>'));

    expect(/** @type {*} */ (quaternary.call([one, two])).string).toBe('<');
    expect(calls.pop()).toBe(two);
  });

  test('`op !=` is not a method', () => {
    expect(() => evaluate(newVat(), '(1)."op !="(2)')).toThrow(
      'Cannot call `."op !="()` on a value of type `int`.');
  });

  test('the function `op :==:` calls the method `op :==:` of the first argument', () => {
    const vat  = newVat();
    const func = /** @type {FabricFunction} */ (
      vat.globalEnvironment.lookup('op :==:'));
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op :==:'](other) {
        calls.push(other);
        return super['_model_op :==:'](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    expect(func.call([one, two])).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two]);
    expect(func.call([one, evaluate(vat, '1')])).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(1);
    expect(func.call([two, one])).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(1);
  });

  test('the function `newInstance` is a function of two arguments numbered -18', () => {
    const func = /** @type {FabricFunction} */ (
      newVat().globalEnvironment.lookup('newInstance'));

    expect(func).toBeInstanceOf(FabricFunction);
    expect(func.name).toBe('newInstance');
    expect(func.arity).toBe(2);
    expect(func.iota.sequence).toBe(-18n);
    expect(func.iota.name).toBe('newInstance');
  });

  test('the function `newInstance` makes an instance of its tag and payload', () => {
    const vat = newVat();

    expect(evaluate(vat, 'newInstance(@Abc@1, [1, 2])')
      .equals(evaluate(vat, '#Abc@1 [1, 2]'))).toBe(true);
    expect(evaluate(vat, 'newInstance(@a.b, null)').tag.string).toBe('a.b');
  });

  test('the function `newInstance` checks its arguments', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'newInstance(@Abc@1)')).toThrow(
      'Function `newInstance` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'newInstance("Abc@1", 1)')).toThrow(
      'Instance tag must be a value of type `symbol`; got `string`.');
  });

  test('an instance with an expression in it is a call of `newInstance`', () => {
    const vat = newVat();

    expect(evaluate(vat, '#Abc@1([1][0])')
      .equals(evaluate(vat, 'newInstance(@Abc@1, [1][0])'))).toBe(true);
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
    expect(run('stderr.printValue(1, { format: @json })')).toBeNull();
    expect(calls[0]).toStrictEqual(['out', 'str', 'a\n']);
    expect(calls[1]).toStrictEqual(['err', 'str', 'b']);
    expect(calls[2][0]).toBe('err');
    expect(calls[2][2].value).toBe(1n);
    expect(calls[2][3]).toBeInstanceOf(PrintFormat);
    expect(calls[2][3].format).toBe('json');
    expect(calls).toHaveLength(3);
  });
});
