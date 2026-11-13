import { FabricInteger } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Step } from '#p/Step';

describe('Step', () => {
  test('a bracket step holds its key and throws an argument error for `.name`', () => {
    const step = Step.bracket('[5]', new FabricInteger(5n));

    expect(step.kind).toBe('bracket');
    expect(step.text).toBe('[5]');
    expect(step.key.value).toBe(5n);
    expect(() => step.name).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(step)).toBe(true);
  });

  test('a getter step holds its name and throws an argument error for `.key`', () => {
    const step = Step.getter('.length', 'length');

    expect(step.kind).toBe('getter');
    expect(step.name).toBe('length');
    expect(() => step.key).toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for mismatched parts', () => {
    const one = new FabricInteger(1n);

    expect(() => new Step('bracket', '[1]', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('getter', '.x', one, 'x'))
      .toThrow(FabrivalArgumentError);
    expect(() => new Step('other', '', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => Step.getter(5, 'x')).toThrow(FabrivalArgumentError);
  });
});

describe('Step.method()', () => {
  test('holds its name and frozen arguments and throws an argument error for `.key`', () => {
    const args = [new FabricInteger(1n), new FabricInteger(2n)];
    const step = Step.method('.f(1, 2)', 'f', args);

    expect(step.kind).toBe('method');
    expect(step.name).toBe('f');
    expect(step.args).toHaveLength(2);
    expect(Object.isFrozen(step.args)).toBe(true);
    expect(step.args).not.toBe(args);
    expect(() => step.key).toThrow(FabrivalArgumentError);
    expect(() => Step.getter('.f', 'f').args).toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for non-value arguments and mismatched parts', () => {
    const notValues = [1n];

    expect(() => Step.method('.f(1)', 'f', notValues))
      .toThrow(FabrivalArgumentError);
    expect(() => Step.method('.f()', 'f', null)).toThrow(FabrivalArgumentError);
    expect(() => new Step('getter', '.f', null, 'f', []))
      .toThrow(FabrivalArgumentError);
  });
});
