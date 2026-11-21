import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Fid1 } from '@this/hash-fid1';
import { FlanHash } from '@this/hash-flan';
import { HashSha256 } from '@this/hash-sha256';
import { Sha256 } from '@this/sha256';

/**
 * Library setup. {@link Fabrival.init} wires together the parts of the
 * library that do not find each other on their own, which are the hash
 * algorithms: the data model's `hash()` looks an algorithm up by
 * name in a registry, and `init()` is what fills the registry (by default
 * with Flan's `fid1`, `flan`, and `sha256`). It also makes sure that `Sha256`
 * has its implementation, which outside Node is loaded on demand. A program
 * calls it once, and awaits the promise it returns, before hashing anything
 * (`fvi` does so at startup); calling it again with the same algorithms is
 * harmless.
 */
export class Fabrival {
  //
  // Static members
  //

  /**
   * Initializes the library.
   *
   * @param {object} [options] Options.
   * @param {Array<{ NAME: string, hash: (value: BaseFabricValue) =>
   *   BaseFabricValue }>} [options.hashAlgorithms] The hash algorithm
   *   classes to register, each as `BaseFabricValue.registerHashAlgorithm()`
   *   takes it. The default is Flan's own, `[Fid1, FlanHash, HashSha256]`. A
   *   program with an algorithm of its own lists it along with those, since
   *   the list replaces the default.
   * @returns {Promise<void>} Fulfilled once hashing is possible: at once
   *   under Node, and outside Node once `Sha256`'s implementation has loaded
   *   (see `Sha256.init()`). The registration itself is done before this
   *   returns.
   * @throws {FabrivalArgumentError} Thrown if `options` is not an object,
   *   has a key other than those above, or has a malformed value.
   */
  static init(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FabrivalArgumentError.mustBe('options', 'object');
    }

    const { hashAlgorithms = [Fid1, FlanHash, HashSha256], ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('options', unknown[0]);
    }

    if (!Array.isArray(hashAlgorithms)) {
      throw FabrivalArgumentError.mustBe('options.hashAlgorithms', 'array');
    }

    for (const hasher of hashAlgorithms) {
      BaseFabricValue.registerHashAlgorithm(hasher);
    }

    return Sha256.init();
  }

  static {
    Object.freeze(this);
  }
}
