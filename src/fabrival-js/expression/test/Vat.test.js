import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricBoolean, FabricFunction, FabricIota, FabricStream, PrintFormat
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Expression, Vat } from '@this/expression';

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  Expression.parse(text).evaluate(vat.globalEnvironment);

describe('Vat', () => {
  test('the standard global environment binds the built-in objects', () => {
    const vat = new Vat();
    const env = vat.globalEnvironment;

    expect(Vat.BUILT_IN_NAMES).toStrictEqual([
      'iota', 'stdout', 'stderr', 'op :==:', 'op :!=:', 'op ==', 'op !=',
      'op :<:', 'op :<=:', 'op :>:', 'op :>=:', 'op :<=>:'
    ]);
    expect(env.names).toStrictEqual([
      'iota', 'op !=', 'op :!=:', 'op :<:', 'op :<=:', 'op :<=>:', 'op :==:',
      'op :>:', 'op :>=:', 'op ==', 'stderr', 'stdout'
    ]);
    expect(env.lookup('iota')).toBeInstanceOf(FabricFunction);
    expect(env.lookup('stdout')).toBeInstanceOf(FabricStream);
    expect(env.lookup('stderr')).toBeInstanceOf(FabricStream);
    expect(vat.globalEnvironment).toBe(env);
    expect(Object.isFrozen(vat)).toBe(true);
  });

  test('the function `iota` has the name `iota` and the sequence number -1', () => {
    const func = /** @type {FabricFunction} */ (
      new Vat().globalEnvironment.lookup('iota'));

    expect(func.name).toBe('iota');
    expect(func.arity).toBe(0);
    expect(func.iota.sequence).toBe(-1n);
    expect(func.iota.name).toBe('iota');
  });

  test('the streams are objects numbered -2 and -3', () => {
    const env    = new Vat().globalEnvironment;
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
    const env   = new Vat().globalEnvironment;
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
    const vat = new Vat();

    expect(evaluate(vat, `#ident("op :==:")(${a}, ${b})`).value)
      .toBe(expected);
    expect(evaluate(vat, `#ident("op :!=:")(${a}, ${b})`).value)
      .toBe(!expected);
    expect(evaluate(vat, `#ident("op :==:")(${b}, ${a})`).value)
      .toBe(expected);
  });

  test('the equality functions check their argument count', () => {
    const vat = new Vat();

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
      new Vat().globalEnvironment.lookup(name));

    expect(func).toBeInstanceOf(FabricFunction);
    expect(func.name).toBe(name);
    expect(func.arity).toBe(2);
    expect(func.iota.sequence).toBe(sequence);
    expect(func.iota.name).toBe(name);
  });

  test('the intra-type equality functions are functions of two arguments numbered -6 and -7', () => {
    const env   = new Vat().globalEnvironment;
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
    ['#quant[m: nan]', '#quant[m: nan]', false],
    ['#quant[m: -0.]', '#quant[m: 0.]', true],
    ['#quant[m: 1]', '#quant[m: 2]', false],
    ['iota', 'iota', true],
    ['iota.iota', 'iota.iota', true],
    ['iota()', 'iota()', false],
    ['stdout', 'stderr', false],
    ['stdout', 'stdout', true]
  ])('`op ==` of %s and %s is %p, and `op !=` the opposite', (a, b, expected) => {
    const vat = new Vat();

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
    const vat     = new Vat();
    const message =
      `Cannot compare values of different types: \`${first}\`, \`${second}\`.`;

    expect(() => evaluate(vat, `#ident("op ==")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `#ident("op !=")(${a}, ${b})`))
      .toThrow(message);
  });

  test.each([
    ['[1]', '[1]', 'Cannot compare values of type `array` within the type.'],
    ['[nan]', '[]', 'Cannot compare values of type `array` within the type.'],
    ['{ a: 1 }', '{ a: 1 }',
      'Cannot compare values of type `record` within the type.'],
    ['#T@1(1)', '#T@1(1)',
      'Cannot compare values of type `instance` within the type.'],
    ['#quant[m: 1.]', '#quant[s: 1.]',
      'Cannot compare quants of different units: `m`, `s`.'],
    ['#quant[m: 1]', '#quant[m: 1.]',
      'Cannot compare values of different types: `int`, `float`.'],
    ['#0x[h: 01]', '#0x[g: 01]',
      'Cannot compare hashes of different algorithms: `h`, `g`.']
  ])('`op ==` and `op !=` of %s and %s are the error %p', (a, b, message) => {
    const vat = new Vat();

    expect(() => evaluate(vat, `#ident("op ==")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `#ident("op !=")(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `(${a})."op =="(${b})`)).toThrow(message);
  });

  test('the intra-type equality functions check their argument count', () => {
    const vat = new Vat();

    expect(() => evaluate(vat, '#ident("op ==")(1)')).toThrow(
      'Function `op ==` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, '#ident("op !=")(1, 2, 3)')).toThrow(
      'Function `op !=` takes 2 arguments; got 3.');
  });

  test('the functions `op ==` and `op !=` call the method `op ==` of the first argument', () => {
    const env   = new Vat().globalEnvironment;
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

  test('`op !=` is not a method', () => {
    expect(() => evaluate(new Vat(), '(1)."op !="(2)')).toThrow(
      'Cannot call `."op !="()` on a value of type `int`.');
  });

  test('the function `op :==:` calls the method `op :==:` of the first argument', () => {
    const vat  = new Vat();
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

  test('a stream prints through the port its vat was given', () => {
    const calls = [];
    const port  = (name) => ({
      printStr:   (text) => calls.push([name, 'str', text]),
      printValue: (value, format) => calls.push([name, 'value', value, format])
    });
    const vat = new Vat({ stdout: port('out'), stderr: port('err') });
    const env = vat.globalEnvironment;
    const run = (text) => Expression.parse(text).evaluateElseNull(env);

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

  test('a stream the vat was given no port for is bound and cannot be printed to', () => {
    const vat = new Vat({ stdout: null });

    expect(evaluate(vat, 'stdout.iota.sequence').value).toBe(-2n);
    expect(() => evaluate(vat, 'stdout.printStr("a")')).toThrow(
      'In method call `.printStr("a")`: Cannot print to `stdout`: this '
      + 'context has no such stream.');
    expect(() => evaluate(vat, 'stderr.printValue(1)')).toThrow(
      'Cannot print to `stderr`: this context has no such stream.');
  });

  test('checks its options', () => {
    expect(() => new Vat(null)).toThrow(FabrivalArgumentError);
    expect(() => new Vat({ stdin: null })).toThrow(FabrivalArgumentError);
    expect(() => new Vat({ stdout: {} })).toThrow(FabrivalArgumentError);
  });

  test('`makeIota()` counts up from 0', () => {
    const vat = new Vat();

    expect(vat.makeIota()).toBeInstanceOf(FabricIota);
    expect(vat.makeIota().sequence).toBe(1n);
    expect(vat.makeIota().sequence).toBe(2n);
  });

  test('a call of `iota` makes the vat\'s next `iota`', () => {
    const vat = new Vat();

    expect(evaluate(vat, 'iota()').sequence).toBe(0n);
    expect(vat.makeIota().sequence).toBe(1n);
    expect(evaluate(vat, 'iota().sequence').value).toBe(2n);
  });

  test('the count goes on from one evaluation to the next', () => {
    const vat        = new Vat();
    const expression = Expression.parse('[iota().sequence, iota().sequence]');
    const env        = vat.globalEnvironment;

    expect(expression.evaluate(env).equals(Fval1Parser.parseOne('[0, 1]')))
      .toBe(true);
    expect(expression.evaluate(env).equals(Fval1Parser.parseOne('[2, 3]')))
      .toBe(true);
  });

  test('each vat has its own count and its own functions', () => {
    const one = new Vat();
    const two = new Vat();

    expect(evaluate(one, 'iota()').sequence).toBe(0n);
    expect(evaluate(one, 'iota()').sequence).toBe(1n);
    expect(evaluate(two, 'iota()').sequence).toBe(0n);
    expect(one.globalEnvironment.lookup('iota')
      .equals(two.globalEnvironment.lookup('iota'))).toBe(false);
  });

  test('a function is the same object each time it is looked up', () => {
    const vat = new Vat();

    expect(evaluate(vat, 'iota').equals(evaluate(vat, 'iota'))).toBe(true);
    expect(evaluate(vat, 'iota.iota').equals(evaluate(vat, 'iota.iota')))
      .toBe(true);
    expect(evaluate(vat, 'iota()').equals(evaluate(vat, 'iota()')))
      .toBe(false);
  });
});

describe('an expression which produces no value', () => {
  const port = { printStr: () => null, printValue: () => null };
  const env  = () => new Vat({ stdout: port }).globalEnvironment;

  test('`evaluateElseNull()` yields `null`, and `evaluate()` throws', () => {
    const expression = Expression.parse('stdout.printStr("a")');

    expect(expression.evaluateElseNull(env())).toBeNull();
    expect(() => expression.evaluate(env())).toThrow(
      'Cannot use an expression which produces no value as a result.');
    expect(Expression.parse('(stdout.printStr("a"))').evaluateElseNull(env()))
      .toBeNull();
    expect(Expression.parse('1').evaluateElseNull(env())).not.toBeNull();
  });

  test.each`
    text                               | message
    ${'stdout.printStr("a").type'}     | ${'In getter call `.type`: Cannot use an expression which produces no value as the receiver of a getter call.'}
    ${'(stdout.printStr("a"))[0]'}     | ${'In bracket form `[0]`: Cannot use an expression which produces no value as the receiver of a bracket form.'}
    ${'iota(stdout.printStr("a"))'}    | ${'In call `(stdout.printStr("a"))`: In call argument `stdout.printStr("a")`: Cannot use an expression which produces no value as a call argument.'}
    ${'[stdout.printStr("a")]'}        | ${'In array element `stdout.printStr("a")`: Cannot use an expression which produces no value as an array element.'}
    ${'{ a: stdout.printStr("a") }'}   | ${'In record value `stdout.printStr("a")`: Cannot use an expression which produces no value as a record value.'}
    ${'[...stdout.printStr("a")]'}     | ${'In array spread `...stdout.printStr("a")`: Cannot use an expression which produces no value as the operand of an array spread.'}
  `('is an error where a value is required: $text', ({ text, message }) => {
    expect(() => Expression.parse(text).evaluateElseNull(env()))
      .toThrow(message);
  });

  test('a function may produce no value', () => {
    const quiet = new FabricFunction(new FabricIota(-9n, 'quiet'), 0,
      () => null);

    expect(quiet.call([])).toBeNull();
    expect(Expression.parse('quiet()')
      .evaluateElseNull(env().with('quiet', quiet))).toBeNull();
  });
});

describe('a method with an optional argument', () => {
  const port = { printStr: () => null, printValue: () => null };
  const run  = (text) => Expression.parse(text)
    .evaluateElseNull(new Vat({ stdout: port }).globalEnvironment);

  test('takes the required arguments alone, or with the optional one', () => {
    expect(run('stdout.printValue(1)')).toBeNull();
    expect(run('stdout.printValue(1, {})')).toBeNull();
    expect(run('stdout.printValue(...[1, {}])')).toBeNull();
  });

  test.each`
    text                               | count
    ${'stdout.printValue()'}           | ${0}
    ${'stdout.printValue(1, {}, 3)'}   | ${3}
    ${'stdout.printValue(...[1, {}, 3, 4])'} | ${4}
  `('refuses $count arguments', ({ text, count }) => {
    expect(() => run(text)).toThrow(
      `Method \`.printValue()\` takes 1 or 2 arguments; got ${count}.`);
  });
});

describe('a method an object lacks', () => {
  const run = (text) =>
    Expression.parse(text).evaluate(new Vat().globalEnvironment);

  test.each`
    text               | message
    ${'stdout.florp'}  | ${'In getter call `.florp`: Cannot get `.florp` of `stdout`: it has no such getter.'}
    ${'stdout.f(1)'}   | ${'In method call `.f(1)`: Cannot call `.f()` on `stdout`: it has no such method.'}
    ${'stdout[0]'}     | ${'In bracket form `[0]`: Cannot index `stdout`: it has no method `op []`.'}
    ${'stdout()'}      | ${'In call `()`: Cannot call `stdout`: it has no method `op ()`.'}
    ${'iota.sequence'} | ${'In getter call `.sequence`: Cannot get `.sequence` of `iota`: it has no such getter.'}
    ${'(1)()'}         | ${'In call `()`: Cannot call a value of type `int`.'}
  `('is reported of the object: $text', ({ text, message }) => {
    expect(() => run(text)).toThrow(message);
  });

  test.each`
    text             | message
    ${'thing.florp'} | ${'In getter call `.florp`: Cannot get `.florp` of an object which has no such getter.'}
    ${'thing.f(1)'}  | ${'In method call `.f(1)`: Cannot call `.f()` on an object which has no such method.'}
    ${'thing[0]'}    | ${'In bracket form `[0]`: Cannot index an object which has no method `op []`.'}
    ${'thing()'}     | ${'In call `()`: Cannot call an object which has no method `op ()`.'}
  `('is reported of an object with no name: $text', ({ text, message }) => {
    const thing = new FabricStream(new FabricIota(0n), null);
    const env   = new Vat().globalEnvironment.with('thing', thing);

    expect(() => Expression.parse(text).evaluate(env)).toThrow(message);
  });

  test('an `iota` which a vat makes has no name', () => {
    const vat = new Vat();

    expect(vat.makeIota().name).toBeNull();
    expect(Expression.parse('iota().name')
      .evaluateElseNull(vat.globalEnvironment)).toBeNull();
  });
});
