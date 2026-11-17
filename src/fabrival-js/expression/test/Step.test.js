import { FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Environment, Expression } from '@this/expression';

import { Part } from '#p/Part';
import { Spread } from '#p/Spread';
import { Step } from '#p/Step';

describe('Step', () => {
  test('a bracket step holds its key as its one argument and throws an argument error for `.name`', () => {
    const step = Step.bracket('[5]', new FabricInt(5n));

    expect(step.kind).toBe('bracket');
    expect(step.text).toBe('[5]');
    expect(/** @type {FabricInt} */ (step.key).value).toBe(5n);
    expect(step.args).toStrictEqual([step.key]);
    expect(step.argsAreValues).toBe(true);
    expect(step.freeVariables).toStrictEqual([]);
    expect(() => step.name).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(step)).toBe(true);
  });

  test('a bracket step may hold a part as its key', () => {
    const key  = new Part('bracketKey', 'k', Expression.parse('k'));
    const step = Step.bracket('[k]', key);

    expect(step.key).toBe(key);
    expect(step.argsAreValues).toBe(false);
    expect(step.freeVariables).toStrictEqual(['k']);
  });

  test('a getter step holds its name and throws an argument error for `.key` and `.args`', () => {
    const step = Step.getter('.length', 'length');

    expect(step.kind).toBe('getter');
    expect(step.name).toBe('length');
    expect(step.freeVariables).toStrictEqual([]);
    expect(() => step.key).toThrow(FabrivalArgumentError);
    expect(() => step.args).toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for mismatched parts', () => {
    const one = new FabricInt(1n);

    expect(() => new Step('bracket', '[1]', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('bracket', '[1]', null, []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('bracket', '[1]', null, [one, one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('bracket', '[1]', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('getter', '.x', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('other', '', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => Step.getter(5, 'x')).toThrow(FabrivalArgumentError);
  });
});

describe('Step.call()', () => {
  test('a call step holds its arguments and the name `()`', () => {
    const one  = new FabricInt(1n);
    const part = new Part('callArgument', 'k', Expression.parse('k'));
    const step = Step.call('(1, k)', [one, part]);

    expect(step.kind).toBe('call');
    expect(step.text).toBe('(1, k)');
    expect(step.name).toBe(Step.CALL_NAME);
    expect(step.name).toBe('()');
    expect(step.args).toStrictEqual([one, part]);
    expect(step.argsAreValues).toBe(false);
    expect(step.hasSpread).toBe(false);
    expect(step.freeVariables).toStrictEqual(['k']);
    expect(() => step.key).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(step)).toBe(true);
  });

  test('a call step may have no arguments, or a spread among them', () => {
    const spread = new Spread('argument', '...a', Expression.parse('a'));

    expect(Step.call('()', []).args).toStrictEqual([]);
    expect(Step.call('()', []).argsAreValues).toBe(true);
    expect(Step.call('(...a)', [spread]).hasSpread).toBe(true);
  });

  test('the constructor takes only `()` as a call step\'s name', () => {
    expect(() => new Step('call', '()', 'f', [])).toThrow(FabrivalArgumentError);
    expect(() => new Step('call', '()', null, [])).toThrow(FabrivalArgumentError);
    expect(() => new Step('call', '()', '()', null)).toThrow(FabrivalArgumentError);
  });
});

describe('Step.method()', () => {
  test('holds its name and frozen arguments and throws an argument error for `.key`', () => {
    const args = [new FabricInt(1n), new FabricInt(2n)];
    const step = Step.method('.f(1, 2)', 'f', args);

    expect(step.kind).toBe('method');
    expect(step.name).toBe('f');
    expect(step.args).toHaveLength(2);
    expect(Object.isFrozen(step.args)).toBe(true);
    expect(step.args).not.toBe(args);
    expect(step.argsAreValues).toBe(true);
    expect(() => step.key).toThrow(FabrivalArgumentError);
  });

  test('gets its arguments\' values: values as they are, others evaluated', () => {
    const one     = new FabricInt(1n);
    const literal = Step.method('.f(1)', 'f', [one]);
    const env     = Environment.EMPTY.with('a', new FabricInt(2n));
    const part    = new Part('methodArgument', 'a', Expression.parse('a'));
    const mixed   = Step.method('.f(1, a)', 'f', [one, part]);
    const key     = Step.bracket('[a]', new Part('bracketKey', 'a',
      Expression.parse('a')));

    expect(literal.argValues(Environment.EMPTY)).toBe(literal.args);
    expect(Step.bracket('[1]', one).keyValue(Environment.EMPTY))
      .toBe(one);
    expect(mixed.argValues(env).map((v) => v.value))
      .toStrictEqual([1n, 2n]);
    expect(/** @type {FabricInt} */ (key.keyValue(env)).value)
      .toBe(2n);
  });

  test('places a spread\'s elements among the arguments', () => {
    const spread = new Spread('argument', '...a', Expression.parse('a'));
    const step   = Step.method('.f(1, ...a, 4)', 'f',
      [new FabricInt(1n), spread, new FabricInt(4n)]);
    const env    = Environment.EMPTY.with('a', Expression.parse('[2, 3]')
      .evaluate(Environment.EMPTY));
    const values = step.argValues(env);

    expect(step.hasSpread).toBe(true);
    expect(step.freeVariables).toStrictEqual(['a']);
    expect(values).toHaveLength(3);
    expect(step.spreadCount(values)).toBe(4);
    expect(step.spreadValues(values).map((v) =>
      /** @type {FabricInt} */ (v).value)).toStrictEqual([1n, 2n, 3n, 4n]);
    expect(Step.method('.f(1)', 'f', [new FabricInt(1n)]).hasSpread)
      .toBe(false);
  });

  test('a bracket step\'s key is not a spread', () => {
    const spread = new Spread('argument', '...a', Expression.parse('a'));

    expect(() => Step.bracket('[...a]', spread))
      .toThrow(FabrivalArgumentError);
  });

  test('lists the free variables of its arguments, each once', () => {
    const part = (text) =>
      new Part('methodArgument', text, Expression.parse(text));
    const step = Step.method('.f(a, 1, b.g(a))', 'f',
      [part('a'), new FabricInt(1n), part('b.g(a)')]);

    expect(step.argsAreValues).toBe(false);
    expect(step.freeVariables).toStrictEqual(['a', 'b']);
    expect(Object.isFrozen(step.freeVariables)).toBe(true);
  });

  test('throws an argument error for non-value arguments and mismatched parts', () => {
    const notValues = [1n];

    expect(() => Step.method('.f(1)', 'f', notValues))
      .toThrow(FabrivalArgumentError);
    expect(() => Step.method('.f()', 'f', null)).toThrow(FabrivalArgumentError);
    expect(() => new Step('getter', '.f', 'f', []))
      .toThrow(FabrivalArgumentError);
  });
});
