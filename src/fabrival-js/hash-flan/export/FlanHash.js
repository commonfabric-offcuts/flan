import { FabricBlob, FabricHash, FabricSymbol } from '@this/data-model';
import { Fid1Stream } from '@this/hash-fid1';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The `flan` hash algorithm, as the manual's hashing page specifies: the
 * hash of any value Flan has, an identity-bearing object and a value holding
 * one included. It is SHA-256 over the ASCII bytes `flan:` followed by the
 * value's `fid1` byte stream, extended with an encoding of identity
 * (`@this/hash-fid1`'s `Fid1Stream`), so that it differs from the `fid1`
 * digest of every value. {@link FlanHash.hash} is the operation Flan's
 * `.hash(@flan)` performs; {@link FlanHash.streamOf} exposes the bytes
 * digested, for checking an implementation.
 */
export class FlanHash {
  //
  // Static members
  //

  /**
   * @type {string} The algorithm name, whose symbol is the resulting hash's
   * tag.
   */
  static NAME = 'flan';

  /** @type {FabricSymbol} The resulting hash's tag. */
  static #HASH_TAG = new FabricSymbol(FlanHash.NAME);

  /**
   * @type {Uint8Array} The bytes fed before a value's stream: ASCII `flan:`.
   * Nothing but this class reads it, and nothing writes it.
   */
  static #PREFIX = new Uint8Array([0x66, 0x6c, 0x61, 0x6e, 0x3a]);

  /**
   * Hashes a value.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricHash} The hash, tagged `flan`.
   */
  static hash(value) {
    return new FabricHash(
      FlanHash.#HASH_TAG, new FabricBlob(FlanHash.digestOf(value)));
  }

  /**
   * Computes the digest of a value: the SHA-256 of what
   * {@link FlanHash.streamOf} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The 32-byte digest.
   */
  static digestOf(value) {
    return Fid1Stream.digestOf(value, FlanHash.#PREFIX, true);
  }

  /**
   * Produces the bytes which a value hashes over: `flan:` and then the
   * value's stream.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The bytes.
   */
  static streamOf(value) {
    return Fid1Stream.streamOf(value, FlanHash.#PREFIX, true);
  }

  static {
    Object.freeze(this);
  }
}
