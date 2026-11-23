import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalInternalError } from '@this/error';

import { BaseValueParser } from '#x/BaseValueParser';

describe('BaseValueParser', () => {
  test('is the base of the FVAL1 parser', () => {
    expect(new Fval1Parser('1')).toBeInstanceOf(BaseValueParser);
    expect(Fval1Parser.RESERVED_WORDS).toBe(BaseValueParser.RESERVED_WORDS);
  });

  test('is abstract in its tag check', () => {
    expect(() => new BaseValueParser('#Abc(1)').parseValue())
      .toThrow(FabrivalInternalError);
    expect(new BaseValueParser('[1, "x"]').parseValue().typeName)
      .toBe('array');
  });

  test('admits no parts by default', () => {
    expect(() => new BaseValueParser('[(1)]').parseValue())
      .toThrow('1:2: Unexpected token `(`; expected a value.');
  });

  test('admits no `void` record entry by default', () => {
    expect(() => new BaseValueParser('{ a: void }').parseValue())
      .toThrow('1:6: Unexpected word: `void`.');
  });
});
