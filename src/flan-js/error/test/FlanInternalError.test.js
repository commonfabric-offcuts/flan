import { FlanError, FlanInternalError } from '@this/error';

describe('FlanInternalError', () => {
  test('factories make instances of the class', () => {
    const error = FlanInternalError.duplicateTypeName('int');

    expect(error).toBeInstanceOf(FlanInternalError);
    expect(error).toBeInstanceOf(FlanError);
    expect(error.message).toBe('Duplicate registration of type `int`.');
    expect(FlanInternalError.abstractMethod('_impl_equals').message)
      .toBe('Abstract method `_impl_equals` was not overridden.');
    expect(FlanInternalError.unexpectedNodeKind('bogus').message)
      .toBe('Unexpected node kind: `bogus`.');
  });
});
