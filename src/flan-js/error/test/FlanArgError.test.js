import { Fval1Parser } from '@this/codec-fval1';
import {
  FlanArgError, FlanError, FlanSyntaxError
} from '@this/error';
import { Base64Url } from '@this/util';

describe('FlanArgError', () => {
  test('factories make instances of the class', () => {
    expect(FlanArgError.mustBe('value', 'bigint').message).toBe('`value` must be of type `bigint`.');
    expect(FlanArgError.mustBeOneOf('value', ['string', 'FabricString']).message)
      .toBe('`value` must be of type `string` or `FabricString`.');
    expect(FlanArgError.mustBeOneOf('x', ['a', 'b', 'c']).message).toBe('`x` must be of type `a`, `b`, or `c`.');
    expect(FlanArgError.noSuch('thing', 'x').message).toBe('No such thing: `x`.');
    expect(FlanArgError.limitedInstances('FabricNull', 'FabricNull.INSTANCE', 1).message)
      .toBe('Use `FabricNull.INSTANCE`; `FabricNull` has exactly one instance.');
    expect(FlanArgError.limitedInstances('FabricBoolean', 'FabricBoolean.from()', 2).message)
      .toBe('Use `FabricBoolean.from()`; `FabricBoolean` has exactly two instances.');
    expect(FlanArgError.notFabricValue(5n))
      .toBeInstanceOf(FlanError);
    expect(FlanArgError.notInitialized('Sha256').message)
      .toBe('`Sha256` is not initialized; await `Flan.init()` first.');
    expect(FlanArgError.unboundName('x').message)
      .toBe('No binding for the name `x`.');
    expect(FlanArgError.missing('imports', 'a vat needs an import resolution')
      .message).toBe('Missing `imports`: a vat needs an import resolution.');
  });

  test('describes odd values without throwing', () => {
    expect(() => FlanArgError.notFabricValue(Object.create(null)))
      .not.toThrow();
    expect(FlanArgError.notFabricValue(null).message).toBe('Expected a `FabricValue`; got `null`.');
    expect(FlanArgError.notFabricValue(5n).message).toBe('Expected a `FabricValue`; got `5n`.');
    expect(FlanArgError.notFabricValue(new Map()).message).toBe('Expected a `FabricValue`; got `Map`.');
  });

  test('`Base64Url.decode()` reports problems with it', () => {
    expect(() => Base64Url.decode('A')).toThrow(FlanArgError);
    expect(() => Base64Url.decode('A+')).toThrow('Invalid base64url character: `+`.');
    expect(() => Base64Url.decode('AB')).toThrow('Non-canonical base64url: leftover bits are not zero.');
    expect(Base64Url.problemOf('AA')).toBeNull();
    expect(Base64Url.problemOf('A')?.kind).toBe('badLength');
    expect(Base64Url.problemOf('A+')?.kind).toBe('badCharacter');
    expect(Base64Url.problemOf('A+')?.char).toBe('+');
    expect(Base64Url.problemOf('AB')?.kind).toBe('nonCanonical');
  });

  test('the parser turns payload problems into syntax errors, not argument errors', () => {
    expect(() => Fval1Parser.parseOne('#base64 [x: AB]')).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne('#base64 [x: AB]'))
      .toThrow('1:13: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.');
  });
});
