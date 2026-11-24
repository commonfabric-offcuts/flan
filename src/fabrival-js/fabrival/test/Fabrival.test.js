import {
  BaseFabricValue, FabricBlob, FabricHash, FabricInt, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Fabrival } from '@this/fabrival';
import { Fid1 } from '@this/hash-fid1';
import { FlanHash } from '@this/hash-flan';
import { HashSha256 } from '@this/hash-sha256';
import { Sha256 } from '@this/sha256';

describe('Fabrival.init()', () => {
  test('registers `fid1`, `flan`, and `sha256` by default, and may be called again', async () => {
    await Fabrival.init();
    await Fabrival.init();

    const one   = new FabricInt(1n);
    const blob  = new FabricBlob(new Uint8Array([1, 2, 3]));

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('flan');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('sha256');
    expect(one.hash('fid1').equals(Fid1.hash(one))).toBe(true);
    expect(one.hash('flan').equals(FlanHash.hash(one))).toBe(true);
    expect(blob.hash('sha256').equals(HashSha256.hash(blob)))
      .toBe(true);
  });

  test('returns `Sha256`\'s readiness, with the registration done', () => {
    const ready = Fabrival.init();

    expect(ready).toBeInstanceOf(Promise);
    expect(ready).toBe(Sha256.init());
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('sha256');
  });

  test('registers the algorithms it is given', async () => {
    class Rehashed {
      static NAME = 'test-rehashed';
      static hash(value) {
        return new FabricHash(
          new FabricSymbol('test-rehashed'), Fid1.hash(Fid1.hash(value)).blob);
      }
    }

    await Fabrival.init({ hashAlgorithms: [Fid1, Rehashed] });

    const one = new FabricInt(1n);

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('test-rehashed');
    expect(one.hash('test-rehashed').equals(Rehashed.hash(one)))
      .toBe(true);
  });

  test('throws an argument error for malformed options', () => {
    // @ts-expect-error: `null` for the options, on purpose
    expect(() => Fabrival.init(null)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a misspelled option, on purpose
    expect(() => Fabrival.init({ hashAlgorithm: [Fid1] }))
      .toThrow('`options` has unrecognized option `hashAlgorithm`.');
    // @ts-expect-error: an unknown option, on purpose
    expect(() => Fabrival.init({ hashAlgorithms: [Fid1], florp: 1 }))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: one algorithm, not an array, on purpose
    expect(() => Fabrival.init({ hashAlgorithms: Fid1 }))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: an empty object for an algorithm, on purpose
    expect(() => Fabrival.init({ hashAlgorithms: [{}] }))
      .toThrow(FabrivalArgumentError);
  });
});
