import { FabrivalArgumentError } from '@this/error';

import { BaseHasher } from '#p/BaseHasher';

describe('BaseHasher', () => {
  test('is abstract', () => {
    expect(() => new BaseHasher()).toThrow(FabrivalArgumentError);
  });
});
