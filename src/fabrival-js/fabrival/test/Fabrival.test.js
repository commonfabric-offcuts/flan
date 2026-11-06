import {
  BaseFabricValue, FabricBytes, FabricHash, FabricInteger, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Fabrival } from '@this/fabrival';
import { Fid1 } from '@this/hash-fid1';
import { HashSha256 } from '@this/hash-sha256';

describe('Fabrival.init()', () => {
  test('registers `fid1` and `sha256` by default, and may be called again', () => {
    Fabrival.init();
    Fabrival.init();

    const one   = new FabricInteger(1n);
    const bytes = new FabricBytes(new Uint8Array([1, 2, 3]));

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('sha256');
    expect(one.hashUsing('fid1').equals(Fid1.hash(one))).toBe(true);
    expect(bytes.hashUsing('sha256').equals(HashSha256.hash(bytes)))
      .toBe(true);
  });

  test('registers the algorithms it is given', () => {
    class Rehashed {
      static NAME = 'test-rehashed';
      static hash(value) {
        return new FabricHash(
          new FabricSymbol('test-rehashed'), Fid1.hash(Fid1.hash(value)).bytes);
      }
    }

    Fabrival.init({ hashAlgorithms: [Fid1, Rehashed] });

    const one = new FabricInteger(1n);

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('test-rehashed');
    expect(one.hashUsing('test-rehashed').equals(Rehashed.hash(one)))
      .toBe(true);
  });

  test('rejects malformed options', () => {
    expect(() => Fabrival.init(null)).toThrow(FabrivalArgumentError);
    expect(() => Fabrival.init({ hashAlgorithm: [Fid1] }))
      .toThrow('`options` has unrecognized option `hashAlgorithm`.');
    expect(() => Fabrival.init({ hashAlgorithms: [Fid1], florp: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => Fabrival.init({ hashAlgorithms: Fid1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => Fabrival.init({ hashAlgorithms: [{}] }))
      .toThrow(FabrivalArgumentError);
  });
});
