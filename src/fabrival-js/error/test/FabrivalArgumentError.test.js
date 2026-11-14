import { Fval1Parser } from '@this/codec-fval1';
import {
  FabrivalArgumentError, FabrivalError, FabrivalSyntaxError
} from '@this/error';
import { Base64Url } from '@this/util';

describe('FabrivalArgumentError', () => {
  test('factories make instances of the class', () => {
    expect(FabrivalArgumentError.mustBe('value', 'bigint').message).toBe('`value` must be of type `bigint`.');
    expect(FabrivalArgumentError.mustBeOneOf('value', ['string', 'FabricString']).message)
      .toBe('`value` must be of type `string` or `FabricString`.');
    expect(FabrivalArgumentError.mustBeOneOf('x', ['a', 'b', 'c']).message).toBe('`x` must be of type `a`, `b`, or `c`.');
    expect(FabrivalArgumentError.limitedInstances('FabricNull', 'FabricNull.INSTANCE', 1).message)
      .toBe('Use `FabricNull.INSTANCE`; `FabricNull` has exactly one instance.');
    expect(FabrivalArgumentError.limitedInstances('FabricBoolean', 'FabricBoolean.from()', 2).message)
      .toBe('Use `FabricBoolean.from()`; `FabricBoolean` has exactly two instances.');
    expect(FabrivalArgumentError.notFabricValue(5n))
      .toBeInstanceOf(FabrivalError);
    expect(FabrivalArgumentError.notInitialized('Sha256').message)
      .toBe('`Sha256` is not initialized; await `Fabrival.init()` first.');
  });

  test('describes odd values without throwing', () => {
    expect(() => FabrivalArgumentError.notFabricValue(Object.create(null)))
      .not.toThrow();
    expect(FabrivalArgumentError.notFabricValue(null).message).toBe('Expected a `FabricValue`; got `null`.');
    expect(FabrivalArgumentError.notFabricValue(5n).message).toBe('Expected a `FabricValue`; got `5n`.');
    expect(FabrivalArgumentError.notFabricValue(new Map()).message).toBe('Expected a `FabricValue`; got `Map`.');
  });

  test('`Base64Url.decode()` reports problems with it', () => {
    expect(() => Base64Url.decode('A')).toThrow(FabrivalArgumentError);
    expect(() => Base64Url.decode('A+')).toThrow('Invalid base64url character: `+`.');
    expect(() => Base64Url.decode('AB')).toThrow('Non-canonical base64url: leftover bits are not zero.');
    expect(Base64Url.problemOf('AA')).toBeNull();
    expect(Base64Url.problemOf('A')?.kind).toBe('badLength');
    expect(Base64Url.problemOf('A+')?.kind).toBe('badCharacter');
    expect(Base64Url.problemOf('A+')?.char).toBe('+');
    expect(Base64Url.problemOf('AB')?.kind).toBe('nonCanonical');
  });

  test('the parser turns payload problems into syntax errors, not argument errors', () => {
    expect(() => Fval1Parser.parseOne('#0b64 [x: AB]')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('#0b64 [x: AB]'))
      .toThrow('1:11: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.');
    expect(() => Fval1Parser.parseOne('##unavailable { reason: "bogus" }')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('##unavailable { reason: "bogus" }'))
      .toThrow('Bad payload for `unavailable`: Unknown unavailable reason: `bogus`.');
  });
});
