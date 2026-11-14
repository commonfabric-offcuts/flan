/**
 * Tests of round trips through `Fvj1Stringifier` and `Fvj1Parser` together
 * (and, for some values, through FVAL1 as well): a value written as FVJ1
 * and read back is the value it was.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import {
  FabricBlob, FabricHash, FabricInstance, FabricInt, FabricKeyPair,
  FabricString, FabricSymbol
} from '@this/data-model';
import { Base64Url } from '@this/util';

describe('round trips', () => {
  test('every type survives writing and reading back', () => {
    const literals = [
      'null', 'true', '1.5', '7', 'undefined', '@s', '"text"', '#0x [00ff]',
      '#0b64 [h: AQ]', '##epochNsec(-5)', '##epochDay(1)',
      '##durationNsec(0)', '##durationDay(99)',
      '##keyPair { algorithm: "a", publicKey: #0x [01], privateKey: #0x [02] }',
      '##regExp { source: "x", flags: "g", flavor: "es2025" }',
      '##unavailable { reason: "error", errorKind: "sync", errorMessage: "m" }',
      '[1, void * 2, [2.]]', '{ a: { b: [] } }', '{ "/q": [1.] }', '{ "/o": [1] }',
      '#Tag@7 { "/x": undefined }'
    ];

    for (const literal of literals) {
      const value = Fval1Parser.parseOne(literal);
      const back  = Fvj1Parser.parseOne(Fvj1Stringifier.stringify(value));
      expect(back.equals(value)).toBe(true);
    }
  });

  test('`blob` values, hashes, and key pairs of every size survive each form of FVAL1 and FVJ1', () => {
    // No bytes, sizes on both sides of a kilobyte, and one that FVAL1 writes
    // as many lines when indented.
    for (const length of [0, 1, 1023, 1024, 1025, 70_000]) {
      const payload = Uint8Array.from(
        { length }, (_unused, i) => (i * 7) ^ (i >> 8));
      const blob    = new FabricBlob(payload);
      const values  = [
        blob,
        new FabricHash(new FabricSymbol('t'), blob),
        new FabricKeyPair('a', blob, new FabricBlob(payload.reverse()))
      ];

      for (const value of values) {
        const texts = [
          Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT),
          Fval1Stringifier.stringify(value, Fval1Stringifier.SIMPLE_INDENTED)
        ];
        const fvj1  = Fvj1Stringifier.stringify(value);

        for (const text of texts) {
          const back = Fval1Parser.parseOne(text);
          expect(back.equals(value)).toBe(true);
          expect(Fvj1Stringifier.stringify(back)).toBe(fvj1);
        }

        const back = Fvj1Parser.parseOne(fvj1);
        expect(back.equals(value)).toBe(true);
        expect(Fval1Stringifier.stringify(back, Fval1Stringifier.COMPACT))
          .toBe(texts[0]);
      }

      const base64 = `#0b64[${Base64Url.encode(blob.value)}]`;
      expect(Fval1Parser.parseOne(base64).equals(blob)).toBe(true);
    }
  });

  test('a hash of no bytes decodes and encodes', () => {
    const text  = 'fvj1:{"/Hash@1":{"hash":"","tag":"fid1"}}';
    const value = Fvj1Parser.parseOne(text);
    const empty = new FabricHash(
      new FabricSymbol('fid1'), new FabricBlob(new Uint8Array(0)));

    expect(value.equals(empty)).toBe(true);
    expect(Fvj1Stringifier.stringify(value)).toBe(text);
    expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
      .toBe('#0b64[fid1:]');
  });

  test('a hash tag decodes to a symbol and encodes as its string', () => {
    const text  = 'fvj1:{"/Hash@1":{"hash":"AQ","tag":"fid1"}}';
    const value = Fvj1Parser.parseOne(text);

    expect(value).toBeInstanceOf(FabricHash);
    expect(value.tag).toBeInstanceOf(FabricSymbol);
    expect(value.tag.string).toBe('fid1');
    expect(Fvj1Stringifier.stringify(value)).toBe(text);
  });

  test('an unknown tag with prefixes round-trips as an instance', () => {
    const value = Fvj1Parser.parseOne('fvj1:{"/sys.beep.Boop@1":{"x":1}}');
    expect(value).toBeInstanceOf(FabricInstance);
    expect(value.equals(Fval1Parser.parseOne('#sys.beep.Boop@1 { x: 1. }'))).toBe(true);
    expect(Fvj1Stringifier.stringify(value)).toBe('fvj1:{"/sys.beep.Boop@1":{"x":1}}');
  });

  test('an unknown tag round-trips as an instance', () => {
    const value = Fvj1Parser.parseOne('fvj1:{"/Example@1":"state"}');
    expect(value).toBeInstanceOf(FabricInstance);
    expect(value.tag).toBeInstanceOf(FabricSymbol);
    expect(value.tag.string).toBe('Example@1');
    expect(value.payload).toBeInstanceOf(FabricString);
    expect(Fvj1Stringifier.stringify(value)).toBe('fvj1:{"/Example@1":"state"}');
  });

  test('a pattern under any flavor is stored, not constructed', () => {
    const texts = [
      'fvj1:{"/RegExp@1":{"flags":"","flavor":"es2025","source":"("}}',
      'fvj1:{"/RegExp@1":{"flags":"z","flavor":"es2025","source":"a"}}'
    ];

    for (const text of texts) {
      expect(Fvj1Stringifier.stringify(Fvj1Parser.parseOne(text))).toBe(text);
    }
  });

  test('a JSON number reads as a float, not an `int`', () => {
    const value = Fvj1Parser.parseOne('fvj1:5');
    expect(value.typeName).toBe('float');
    expect(Fvj1Parser.parseOne('fvj1:{"/BigInt@1":"BQ"}')).toBeInstanceOf(FabricInt);
  });
});
