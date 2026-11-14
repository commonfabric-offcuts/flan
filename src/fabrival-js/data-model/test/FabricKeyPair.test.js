import { FabricBlob, FabricKeyPair, FabricString } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

const blob = (...b) => new FabricBlob(new Uint8Array(b));

describe('FabricKeyPair', () => {
  test('holds its parts', () => {
    const kp = new FabricKeyPair('Ed25519', blob(1), blob(2));
    expect(kp.algorithm).toBe('Ed25519');
    expect(kp._model_algorithm.value).toBe('Ed25519');
    expect(kp.publicKey.equals(blob(1))).toBe(true);
    expect(kp._model_publicKey).toBe(kp.publicKey);
    expect(kp.privateKey.equals(blob(2))).toBe(true);
    expect(kp._model_privateKey).toBe(kp.privateKey);
    expect(kp.equals(new FabricKeyPair(new FabricString('Ed25519'), blob(1), blob(2)))).toBe(true);
    expect(kp.equals(new FabricKeyPair('Ed25519', blob(2), blob(1)))).toBe(false);
  });

  test('throws an argument error for bad parts', () => {
    expect(() => new FabricKeyPair('', blob(1), blob(2))).toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair(1, blob(1), blob(2)))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair('a', 'AQ', blob(2))).toThrow(FabrivalArgumentError);
    expect(() => new FabricKeyPair('a', blob(1), null)).toThrow(FabrivalArgumentError);
  });
});
