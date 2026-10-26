import { FabricInteger } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Step } from '#p/Step';


describe('Step', () => {
  test('a bracket step holds its key and refuses a name', () => {
    const step = Step.bracket('[5]', new FabricInteger(5n));

    expect(step.kind).toBe('bracket');
    expect(step.text).toBe('[5]');
    expect(step.key.value).toBe(5n);
    expect(() => step.name).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(step)).toBe(true);
  });

  test('a getter step holds its name and refuses a key', () => {
    const step = Step.getter('.length', 'length');

    expect(step.kind).toBe('getter');
    expect(step.name).toBe('length');
    expect(() => step.key).toThrow(FabrivalArgumentError);
  });

  test('rejects mismatched parts', () => {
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
