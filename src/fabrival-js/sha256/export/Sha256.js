import { NobleHasher } from '#p/NobleHasher';
import { NodeHasher } from '#p/NodeHasher';


/**
 * SHA-256 (FIPS 180-4), through whichever implementation is best here,
 * chosen once when this module loads: the host's `node:crypto` under Node,
 * and otherwise the pure-JS `@noble/hashes`. Both produce the same bytes;
 * the choice is only about speed and about trusting a host library where
 * there is one.
 *
 * {@link Sha256.digest} hashes bytes already in hand. {@link Sha256.create}
 * makes an incremental hasher, which takes bytes through `update(bytes)`
 * (chainable) in any number of pieces, and then yields the 32-byte digest
 * once, through `digest()`.
 */
export class Sha256 {
  //
  // Static members
  //

  /** @type {typeof NodeHasher|typeof NobleHasher} The implementation. */
  static #Hasher = NodeHasher.isAvailable ? NodeHasher : NobleHasher;

  /**
   * @returns {string} Name of the implementation in use: `node` or `noble`.
   */
  static get implementationName() {
    return Sha256.#Hasher.IMPLEMENTATION_NAME;
  }

  /**
   * Makes a new incremental hasher.
   *
   * @returns {NodeHasher|NobleHasher} The hasher.
   */
  static create() {
    return new Sha256.#Hasher();
  }

  /**
   * Computes the digest of bytes.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {Uint8Array} The 32-byte digest.
   */
  static digest(bytes) {
    return Sha256.create().update(bytes).digest();
  }

  static {
    Object.freeze(this);
  }
}
