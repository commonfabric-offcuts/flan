import { FabricSymbol } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

const MAX = FabricSymbol.MAX_LENGTH;

describe('MAX_LENGTH', () => {
  test('is 1024', () => {
    expect(MAX).toBe(1024);
  });
});

describe('isTooLong()', () => {
  test.each([
    ['empty',                         '',                        false],
    ['at the limit',                  'a'.repeat(MAX),           false],
    ['one past the limit',            'a'.repeat(MAX + 1),       true],
    ['surrogate pairs at the limit',  '\u{1f600}'.repeat(MAX),   false],
    ['surrogate pairs one past',      '\u{1f600}'.repeat(MAX + 1), true],
    ['lone surrogates at the limit',  '\udc00'.repeat(MAX),      false],
    ['lone surrogates one past',      '\udc00'.repeat(MAX + 1),  true],
    ['a high surrogate at the end',
      `${'\u{1f600}'.repeat(MAX - 1)}\ud800`,                    false],
    ['two code units each, past by code units only',
      '\u{1f600}'.repeat(MAX - 1) + 'ab',                        true]
  ])('%s', (name_unused, string, expected) => {
    expect(FabricSymbol.isTooLong(string)).toBe(expected);
  });
});

describe('constructor', () => {
  test('takes a string at the limit', () => {
    const sym = new FabricSymbol('\u{1f600}'.repeat(MAX));

    expect(sym.string.length).toBe(MAX * 2);
  });

  test('throws for a string past the limit, a catchable `SymbolTooLong`', () => {
    const make = () => new FabricSymbol('a'.repeat(MAX + 1));

    expect(make).toThrow(FlanRuntimeError);
    expect(make).toThrow('`symbol` too long: more than 1024 code points.');
  });
});
