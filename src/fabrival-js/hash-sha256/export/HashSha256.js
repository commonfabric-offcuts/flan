import {
  BaseFabricValue, FabricBlob, FabricHash, FabricSymbol
} from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Sha256 } from '@this/sha256';

/**
 * The `sha256` hash algorithm: the raw SHA-256 digest of a `blob` value's
 * content, as the manual's hashing page specifies. {@link HashSha256.hash} is
 * the operation `.hashUsing(@sha256)` performs. A value of any other type is a
 * runtime error, never encoded first: a meaning for those would just be `fid1`
 * under another name.
 */
export class HashSha256 {
  //
  // Static members
  //

  /**
   * @type {string} The algorithm name, whose symbol is the resulting hash's
   * tag.
   */
  static NAME = 'sha256';

  /** @type {FabricSymbol} The resulting hash's tag. */
  static #HASH_TAG = new FabricSymbol(HashSha256.NAME);

  /**
   * Hashes a value, which must be a `blob`.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricHash} The hash, tagged `sha256`.
   * @throws {FabrivalRuntimeError} Thrown if the value is not a `blob`.
   */
  static hash(value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricBlob)) {
      throw FabrivalRuntimeError.cannotHashType(
        value.typeName, HashSha256.NAME);
    }

    // The digest only reads the buffer, and does not keep it.
    return new FabricHash(HashSha256.#HASH_TAG,
      new FabricBlob(Sha256.digest(value._unsafe_borrowBuffer())));
  }

  static {
    Object.freeze(this);
  }
}
