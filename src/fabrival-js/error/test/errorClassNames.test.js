/**
 * Tests of every error class together: each has a stable `NAME`, which its
 * instances carry as their `name`.
 */

import {
  FabrivalArgumentError, FabrivalError, FabrivalInternalError,
  FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';

describe('error class names', () => {
  test('are stable literals, not derived from the class bindings', () => {
    expect(FabrivalError.NAME).toBe('FabrivalError');
    expect(FabrivalArgumentError.NAME).toBe('FabrivalArgumentError');
    expect(FabrivalInternalError.NAME).toBe('FabrivalInternalError');
    expect(FabrivalRuntimeError.NAME).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.NAME).toBe('FabrivalSyntaxError');
    expect(FabrivalArgumentError.mustBe('x', 'string').name).toBe('FabrivalArgumentError');
    expect(FabrivalInternalError.abstractMethod('x').name).toBe('FabrivalInternalError');
    expect(new FabrivalError('x').name).toBe('FabrivalError');
    expect(FabrivalRuntimeError.unsupportedAccessor('x', 'null').name).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.unterminatedString({ line: 1, column: 1 }).name).toBe('FabrivalSyntaxError');
  });
});
