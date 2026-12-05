/**
 * Tests of every error class together: each has a stable `NAME`, which its
 * instances carry as their `name`.
 */

import {
  FlanArgError, FlanAstError, FlanError, FlanInternalError,
  FlanRuntimeError, FlanSyntaxError
} from '@this/error';

describe('error class names', () => {
  test('are stable literals, not derived from the class bindings', () => {
    expect(FlanError.NAME).toBe('FlanError');
    expect(FlanArgError.NAME).toBe('FlanArgError');
    expect(FlanAstError.NAME).toBe('FlanAstError');
    expect(FlanInternalError.NAME).toBe('FlanInternalError');
    expect(FlanRuntimeError.NAME).toBe('FlanRuntimeError');
    expect(FlanSyntaxError.NAME).toBe('FlanSyntaxError');
    expect(FlanArgError.mustBe('x', 'string').name).toBe('FlanArgError');
    expect(FlanInternalError.abstractMethod('x').name).toBe('FlanInternalError');
    expect(new FlanError('x').name).toBe('FlanError');
    expect(new FlanAstError('x').name).toBe('FlanAstError');
    expect(FlanRuntimeError.unsupportedGetter('x', 'null').name).toBe('FlanRuntimeError');
    expect(FlanSyntaxError.unterminatedString({ line: 1, column: 1 }).name).toBe('FlanSyntaxError');
  });
});
