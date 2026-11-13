import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricBytes, FabricDurationDay, FabricDurationNsec, FabricEpochDay,
  FabricEpochNsec, FabricInteger, FabricKeyPair, FabricRegExp, FabricString,
  FabricUnavailable
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseTemporal } from '#p/BaseTemporal';

const bytes = (...b) => new FabricBytes(new Uint8Array(b));

describe('temporal types', () => {
  test.each`
    cls                   | typeName
    ${FabricEpochNsec}    | ${'epochNsec'}
    ${FabricEpochDay}     | ${'epochDay'}
    ${FabricDurationNsec} | ${'durationNsec'}
    ${FabricDurationDay}  | ${'durationDay'}
  `('$typeName wraps an integer', ({ cls, typeName }) => {
    const v = new cls(5n);
    expect(v.typeName).toBe(typeName);
    expect(v.value).toBe(5n);
    expect(v._model_value).toBeInstanceOf(FabricInteger);
    expect(v._model_value.value).toBe(5n);
    expect(new cls(new FabricInteger(5n)).equals(v)).toBe(true);
    expect(new cls(6n).equals(v)).toBe(false);
    expect(Object.isFrozen(v)).toBe(true);
    expect(() => new cls(5)).toThrow(FabrivalArgumentError);
    expect(() => new cls('5')).toThrow(FabrivalArgumentError);
  });

  test('the base is abstract and types are distinct', () => {
    expect(() => new BaseTemporal(1n)).toThrow(FabrivalArgumentError);
    expect(new FabricEpochNsec(1n).equals(new FabricDurationNsec(1n)))
      .toBe(false);
  });
});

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
    expect(s._model_length.value).toBe(BigInt(codePoints.length));

    for (let i = 0; i < codePoints.length; i++) {
      expect(s['_model_[]'](FabricInteger.from(i)).value).toBe(codePoints[i]);
    }

    expect(() => s['_model_[]'](FabricInteger.from(codePoints.length)))
      .toThrow(FabrivalRuntimeError);
  });
});

describe('FabricKeyPair', () => {
  test('holds its parts', () => {
    const kp = new FabricKeyPair('Ed25519', bytes(1), bytes(2));
    expect(kp.algorithm).toBe('Ed25519');
    expect(kp._model_algorithm.value).toBe('Ed25519');
    expect(kp.publicKey.equals(bytes(1))).toBe(true);
    expect(kp._model_publicKey).toBe(kp.publicKey);
    expect(kp.privateKey.equals(bytes(2))).toBe(true);
    expect(kp._model_privateKey).toBe(kp.privateKey);
    expect(kp.equals(new FabricKeyPair(new FabricString('Ed25519'), bytes(1), bytes(2)))).toBe(true);
    expect(kp.equals(new FabricKeyPair('Ed25519', bytes(2), bytes(1)))).toBe(false);
  });

  test('throws an argument error for bad parts', () => {
    expect(() => new FabricKeyPair('', bytes(1), bytes(2))).toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair(1, bytes(1), bytes(2)))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair('a', 'AQ', bytes(2))).toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair('a', bytes(1), null)).toThrow(FabrivalArgumentError);
  });
});

describe('FabricRegExp', () => {
  test('holds its parts and requires all three', () => {
    const re = new FabricRegExp('a+b', 'i', 'es2025');
    expect(re.source).toBe('a+b');
    expect(re.flags).toBe('i');
    expect(re.flavor).toBe('es2025');
    expect(re._model_source.value).toBe('a+b');
    expect(re._model_flags.value).toBe('i');
    expect(re._model_flavor.value).toBe('es2025');
    expect(re.equals(new FabricRegExp('a+b', 'i', 'es2025'))).toBe(true);
    expect(re.equals(new FabricRegExp('a+b', 'i', 'pcre2'))).toBe(false);
    expect(() => new FabricRegExp('a+b', 'i')).toThrow(FabrivalArgumentError);
    expect(() => new FabricRegExp('a+b', null, 'es2025')).toThrow(FabrivalArgumentError);
  });
});

describe('FabricUnavailable', () => {
  test('transient reasons carry nothing else', () => {
    const v = new FabricUnavailable('pending');
    expect(v.reason).toBe('pending');
    expect(v._model_reason.value).toBe('pending');
    expect(v.errorKind).toBeNull();
    expect(v.errorMessage).toBeNull();
    expect(() => v._model_errorKind).toThrow(FabrivalRuntimeError);
    expect(() => v._model_errorMessage).toThrow(FabrivalRuntimeError);
    expect(v.equals(new FabricUnavailable('pending'))).toBe(true);
    expect(v.equals(new FabricUnavailable('syncing'))).toBe(false);
  });

  test('`error` carries a kind and maybe a message', () => {
    const v = new FabricUnavailable('error', 'network');
    expect(v.errorKind).toBe('network');
    expect(v._model_errorKind.value).toBe('network');
    expect(v.errorMessage).toBeNull();
    expect(() => v._model_errorMessage).toThrow(FabrivalRuntimeError);
    const w = new FabricUnavailable('error', 'network', 'x');
    expect(w.errorMessage).toBe('x');
    expect(w._model_errorMessage.value).toBe('x');
    expect(v.equals(w)).toBe(false);
    expect(w.equals(new FabricUnavailable('error', 'network', 'x'))).toBe(true);
  });

  test.each`
    args
    ${['bogus']}
    ${['Pending']}
    ${['pending', 'network']}
    ${['pending', null, 'x']}
    ${['error']}
    ${['error', null, 'x']}
    ${['error', 'bogus']}
    ${[1]}
  `('throws an argument error for $args', ({ args }) => {
    expect(() => new FabricUnavailable(...args)).toThrow(FabrivalArgumentError);
  });
});

describe('primitive form through the parser and stringifier', () => {
  test('direct-syntax types collapse to themselves', () => {
    expect(Fval1Parser.parseOne('##integer(5)').equals(new FabricInteger(5n))).toBe(true);
    expect(Fval1Stringifier.stringify(Fval1Parser.parseOne('##string("x")'), 'compact')).toBe('"x"');
  });

  test('primitive-only types print in the form', () => {
    expect(Fval1Stringifier.stringify(new FabricEpochNsec(7n), 'compact')).toBe('##epochNsec(7)');
    expect(Fval1Stringifier.stringify(new FabricEpochNsec(7n))).toBe('##epochNsec(7)');
    expect(Fval1Stringifier.stringify(new FabricUnavailable('pending'), 'compact')).toBe('##unavailable{reason:"pending"}');
  });

  test('wrong payload types are syntax errors', () => {
    for (const text of ['##integer(1.5)', '##epochNsec("1")', '##array []', '##Integer(1)']) {
      expect(() => Fval1Parser.parseOne(text)).toThrow();
    }
  });
});
