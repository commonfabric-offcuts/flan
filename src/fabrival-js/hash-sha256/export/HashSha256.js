import { BaseFabricValue, FabricBytes, FabricHash } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Sha256 } from '@this/sha256';

/**
 * The `sha256` hash algorithm: the raw SHA-256 digest of a `bytes` value's
 * content, as the manual's hashing page specifies. {@link HashSha256.hash} is
 * the operation `.hashUsing("sha256")` performs. A value of any other type is
 * refused, never encoded first: a meaning for those would just be `fid1`
 * under another name.
 */
export class HashSha256 {
  //
  // Static members
  //

  /** @type {string} The algorithm name, which is the resulting hash's tag. */
  static NAME = 'sha256';

  /**
   * Hashes a value, which must be a `bytes`.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricHash} The hash, tagged `sha256`.
   * @throws {FabrivalRuntimeError} Thrown if the value is not a `bytes`.
   */
  static hash(value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricBytes)) {
      throw FabrivalRuntimeError.cannotHashType(
        value.typeName, HashSha256.NAME);
    }

    return new FabricHash(HashSha256.NAME,
      new FabricBytes(Sha256.digest(value.value)));
  }

  static {
    Object.freeze(this);
  }
}
