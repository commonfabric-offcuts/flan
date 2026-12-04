/**
 * Tests of every error class together: each has a stable `NAME`, which its
 * instances carry as their `name`.
 */

import {
  FabrivalArgError, FabrivalAstError, FabrivalError, FabrivalInternalError,
  FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';

describe('error class names', () => {
  test('are stable literals, not derived from the class bindings', () => {
    expect(FabrivalError.NAME).toBe('FabrivalError');
    expect(FabrivalArgError.NAME).toBe('FabrivalArgError');
    expect(FabrivalAstError.NAME).toBe('FabrivalAstError');
    expect(FabrivalInternalError.NAME).toBe('FabrivalInternalError');
    expect(FabrivalRuntimeError.NAME).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.NAME).toBe('FabrivalSyntaxError');
    expect(FabrivalArgError.mustBe('x', 'string').name).toBe('FabrivalArgError');
    expect(FabrivalInternalError.abstractMethod('x').name).toBe('FabrivalInternalError');
    expect(new FabrivalError('x').name).toBe('FabrivalError');
    expect(new FabrivalAstError('x').name).toBe('FabrivalAstError');
    expect(FabrivalRuntimeError.unsupportedGetter('x', 'null').name).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.unterminatedString({ line: 1, column: 1 }).name).toBe('FabrivalSyntaxError');
  });
});
