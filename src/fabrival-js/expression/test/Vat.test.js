import { Fval1Parser } from '@this/codec-fval1';
import { FabricFunction, FabricIota } from '@this/data-model';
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
  test('the standard global environment binds the built-in functions', () => {
    const vat = new Vat();
    const env = vat.globalEnvironment;

    expect(Vat.BUILT_IN_NAMES).toStrictEqual(['iota']);
    expect(env.names).toStrictEqual(['iota']);
    expect(env.lookup('iota')).toBeInstanceOf(FabricFunction);
    expect(vat.globalEnvironment).toBe(env);
    expect(Object.isFrozen(vat)).toBe(true);
  });

  test('the function `iota` has the name `iota` and the sequence number -1', () => {
    const func = /** @type {FabricFunction} */ (
      new Vat().globalEnvironment.lookup('iota'));

    expect(func.name).toBe('iota');
    expect(func.arity).toBe(0);
    expect(func.iota.sequence).toBe(-1n);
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
