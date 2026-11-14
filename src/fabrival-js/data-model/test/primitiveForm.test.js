/**
 * Tests of the primitive form through `Fval1Parser` and `Fval1Stringifier`
 * together: which types read it as themselves, which write it, and which
 * payloads are syntax errors.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricEpochNsec, FabricInt, FabricUnavailable
} from '@this/data-model';

describe('primitive form through the parser and stringifier', () => {
  test('direct-syntax types collapse to themselves', () => {
    expect(Fval1Parser.parseOne('##int(5)').equals(new FabricInt(5n))).toBe(true);
    expect(Fval1Stringifier.stringify(Fval1Parser.parseOne('##string("x")'), 'compact')).toBe('"x"');
  });

  test('primitive-only types print in the form', () => {
    expect(Fval1Stringifier.stringify(new FabricEpochNsec(7n), 'compact')).toBe('##epochNsec(7)');
    expect(Fval1Stringifier.stringify(new FabricEpochNsec(7n))).toBe('##epochNsec(7)');
    expect(Fval1Stringifier.stringify(new FabricUnavailable('pending'), 'compact')).toBe('##unavailable{reason:"pending"}');
  });

  test('wrong payload types are syntax errors', () => {
    for (const text of ['##int(1.5)', '##epochNsec("1")', '##array []', '##Int(1)']) {
      expect(() => Fval1Parser.parseOne(text)).toThrow();
    }
  });
});
