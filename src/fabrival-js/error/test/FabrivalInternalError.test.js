import { FabrivalError, FabrivalInternalError } from '@this/error';

describe('FabrivalInternalError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalInternalError.duplicateTypeName('int');

    expect(error).toBeInstanceOf(FabrivalInternalError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Duplicate registration of type `int`.');
    expect(FabrivalInternalError.abstractMethod('_impl_equals').message)
      .toBe('Abstract method `_impl_equals` was not overridden.');
    expect(FabrivalInternalError.unexpectedNodeKind('bogus').message)
      .toBe('Unexpected node kind: `bogus`.');
  });
});
