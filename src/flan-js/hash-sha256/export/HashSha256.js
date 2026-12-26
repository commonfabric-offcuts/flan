import {
  BaseFabricValue, FabricBlob, FabricHash, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Sha256 } from '@this/sha256';

/**
 * The `sha256` hash algorithm: the raw SHA-256 digest of a `blob` value's
 * content, as the manual's hashing page specifies. {@link HashSha256.hash} is
 * the operation `.hash(@sha256)` performs. A value of any other type is a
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
   * @throws {FlanRuntimeError} Thrown if the value is not a `blob`.
   */
  static hash(value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricBlob)) {
      throw FlanRuntimeError.cannotHashClass(
        value.className, HashSha256.NAME);
    }

    return new FabricHash(HashSha256.#HASH_TAG,
      new FabricBlob(HashSha256.#digestOf(value)));
  }

  /**
   * Computes the digest of a blob's bytes, a piece at a time if it is held in
   * more than one.
   *
   * @param {FabricBlob} blob The blob.
   * @returns {Uint8Array} The digest.
   */
  static #digestOf(blob) {
    // What takes the pieces only reads them, and does not keep them.
    const pieces = blob._unsafe_borrowPieces();

    if (pieces.length === 1) {
      return Sha256.digest(pieces[0]);
    }

    const hasher = Sha256.create();

    for (const piece of pieces) {
      hasher.update(piece);
    }

    return hasher.digest();
  }

  static {
    Object.freeze(this);
  }
}
