import {
  BaseTemporal, FabricBytes, FabricDurationDay, FabricDurationNsec, FabricEpochDay, FabricEpochNsec,
  FabricInteger, FabricKeyPair, FabricRegExp, FabricString, FabricUnavailable
} from '#x/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '#x/error';
import { Stringifier } from '#x/output';
import { ValueParser } from '#x/parser';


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
    expect('_model_length' in v).toBe(false);
    expect('_model_payload' in v).toBe(false);
  });

  test('the base is abstract and types are distinct', () => {
    expect(() => new BaseTemporal(1n)).toThrow(FabrivalArgumentError);
    expect(new FabricEpochNsec(1n).equals(new FabricDurationNsec(1n))).toBe(false);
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
    expect('_model_value' in kp).toBe(false);
  });

  test('rejects bad parts', () => {
    expect(() => new FabricKeyPair('', bytes(1), bytes(2))).toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair(1, bytes(1), bytes(2))).toThrow(FabrivalArgumentError);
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
  `('rejects $args', ({ args }) => {
    expect(() => new FabricUnavailable(...args)).toThrow(FabrivalArgumentError);
  });
});

describe('primitive form through the parser and stringifier', () => {
  test('direct-syntax types collapse to themselves', () => {
    expect(ValueParser.parseOne('(= integer: 5 =)').equals(new FabricInteger(5n))).toBe(true);
    expect(Stringifier.stringify(ValueParser.parseOne('(= string: "x" =)'), 'compact')).toBe('"x"');
  });

  test('primitive-only types print in the form', () => {
    expect(Stringifier.stringify(new FabricEpochNsec(7n), 'compact')).toBe('(=epochNsec:7=)');
    expect(Stringifier.stringify(new FabricEpochNsec(7n))).toBe('(= epochNsec: 7 =)');
    expect(Stringifier.stringify(new FabricUnavailable('pending'), 'compact')).toBe('(=unavailable:{reason:"pending"}=)');
  });

  test('wrong payload types are syntax errors', () => {
    for (const text of ['(= integer: 1.5 =)', '(= epochNsec: "1" =)', '(= array: [] =)', '(= Integer: 1 =)']) {
      expect(() => ValueParser.parseOne(text)).toThrow();
    }
  });
});
