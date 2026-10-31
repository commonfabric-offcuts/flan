/**
 * @typedef {typeof import('#p/NodeHasher').NodeHasher} NodeHasherClass
 * @typedef {typeof import('#p/NobleHasher').NobleHasher} NobleHasherClass
 */

/**
 * The implementation in use. Only the chosen one is loaded: under Node the
 * `node:crypto` hasher, elsewhere the Noble hasher. The choice is made before
 * either module is imported, so that the unused implementation's code (and,
 * for Noble, its dependency) is never loaded. Selecting an implementation
 * at load time this way is based on `labs` `base/content-hash/src/index.ts`.
 *
 * @type {NodeHasherClass|NobleHasherClass}
 */
const Hasher = (globalThis.process?.versions?.node)
  ? (await import('#p/NodeHasher')).NodeHasher
  : (await import('#p/NobleHasher')).NobleHasher;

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

  /** @type {typeof Hasher} The implementation in use; see {@link Hasher}. */
  static #Hasher = Hasher;

  /**
   * @returns {string} Name of the implementation in use: `node` or `noble`.
   */
  static get implementationName() {
    return Sha256.#Hasher.IMPLEMENTATION_NAME;
  }

  /**
   * Makes a new incremental hasher.
   *
   * @returns {InstanceType<typeof Hasher>} The hasher.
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
