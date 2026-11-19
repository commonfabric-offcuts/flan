import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricFunction, FabricIota, FabricStream, PrintFormat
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

    expect(Vat.BUILT_IN_NAMES).toStrictEqual(['iota', 'stdout', 'stderr']);
    expect(env.names).toStrictEqual(['iota', 'stderr', 'stdout']);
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
    expect(Expression.parse('iota().name').evaluate(vat.globalEnvironment)
      .typeName).toBe('null');
  });
});
