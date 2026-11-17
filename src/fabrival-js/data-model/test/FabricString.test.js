import { FabricInt, FabricString } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

describe('FabricString', () => {
  // Each a string, and its code points: a surrogate pair is one, and so is
  // a lone surrogate, wherever it is.
  test.each`
    label                                    | value                            | codePoints
    ${'empty'}                               | ${''}                            | ${[]}
    ${'ASCII'}                               | ${'abc'}                         | ${['a', 'b', 'c']}
    ${'a pair'}                              | ${'a\u{1f600}b'}                 | ${['a', '\u{1f600}', 'b']}
    ${'pairs only'}                          | ${'\u{1f600}\u{1f601}'}          | ${['\u{1f600}', '\u{1f601}']}
    ${'a lone high surrogate at the end'}    | ${'a\ud800'}                     | ${['a', '\ud800']}
    ${'a lone low surrogate at the start'}   | ${'\udc00a'}                     | ${['\udc00', 'a']}
    ${'two highs, then a low'}               | ${'\ud800𐀀'}          | ${['\ud800', '𐀀']}
    ${'a low, then a high'}                  | ${'\udc00\ud800'}                | ${['\udc00', '\ud800']}
  `('counts and indexes by code point: $label', ({ value, codePoints }) => {
    const s = new FabricString(value);

    expect(s.length).toBe(codePoints.length);
    expect(s.size).toBe(codePoints.length);
    expect(s['_model_get length']().value).toBe(BigInt(codePoints.length));

    for (let i = 0; i < codePoints.length; i++) {
      expect(s['_model_op []'](FabricInt.from(i)).value).toBe(codePoints[i]);
    }

    expect(() => s['_model_op []'](FabricInt.from(codePoints.length)))
      .toThrow(FabrivalRuntimeError);
  });
});
