import {
  BaseFabricValue, FabricArray, FabricBlob, FabricHash, FabricInt,
  FabricNull, FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { HashSha256 } from '@this/hash-sha256';
import { Sha256 } from '@this/sha256';
import { Base64Url, Utf8 } from '@this/util';

const blob  = (...b) => new FabricBlob(new Uint8Array(b));
const text  = (s) => new FabricBlob(Utf8.encode(s));
const b64   = (hash) => Base64Url.encode(hash.blob.value);

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(HashSha256);
  await Sha256.init();
});

describe('HashSha256', () => {
  test('registers as the `sha256` algorithm, repeatably', () => {
    expect(HashSha256.NAME).toBe('sha256');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('sha256');
    expect(() => BaseFabricValue.registerHashAlgorithm(HashSha256))
      .not.toThrow();
  });

  // Digests computed independently (`printf ... | shasum -a 256`); the
  // empty one is also the first entry of the `labs` content-hash fixtures.
  test.each`
    label               | value                                                   | expected
    ${'empty'}          | ${blob()}                                               | ${'47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU'}
    ${'"abc"'}          | ${text('abc')}                                          | ${'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0'}
    ${'"hello"'}        | ${text('hello')}                                        | ${'LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ'}
    ${'00 01 02 ff'}    | ${blob(0x00, 0x01, 0x02, 0xff)}                         | ${'PR9XyYSXjvmKGDeMgWbBy47eAsA-62rufi8SHf7uPlY'}
    ${'fox'}            | ${text('The quick brown fox jumps over the lazy dog')}  | ${'16j7swfXgJRpypq8sAguT41WUeRtPNt2LQLQvzfJ5ZI'}
  `('digests $label', ({ value, expected }) => {
    const hash = HashSha256.hash(value);

    expect(hash).toBeInstanceOf(FabricHash);
    expect(hash.tag.equals(new FabricSymbol('sha256'))).toBe(true);
    expect(b64(hash)).toBe(expected);
    expect(hash.equals(value.hash('sha256'))).toBe(true);
    expect(hash.equals(value._model_hash(new FabricSymbol('sha256'))))
      .toBe(true);
  });

  test.each`
    value                                                   | typeName
    ${new FabricString('abc')}                              | ${'string'}
    ${new FabricInt(1n)}                                    | ${'int'}
    ${FabricNull.INSTANCE}                                  | ${'null'}
    ${new FabricArray([blob(1)])}                           | ${'array'}
    ${new FabricHash(new FabricSymbol('sha256'), blob(1))}  | ${'hash'}
  `('throws a runtime error for a value of type `$typeName`', ({ value, typeName }) => {
    expect(() => HashSha256.hash(value)).toThrow(FabrivalRuntimeError);
    expect(() => value.hash('sha256')).toThrow(
      `Cannot hash a value of type \`${typeName}\` with \`sha256\`.`);
  });

  test('throws an argument error for a non-value', () => {
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => HashSha256.hash(null)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `Uint8Array` for a value, on purpose
    expect(() => HashSha256.hash(new Uint8Array(1)))
      .toThrow(FabrivalArgumentError);
  });
});
