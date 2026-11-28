import { FabrivalArgumentError } from '@this/error';

import { NodeHasher } from '#p/NodeHasher';

/**
 * @typedef {typeof NodeHasher} NodeHasherClass
 * @typedef {typeof import('#p/NobleHasher').NobleHasher} NobleHasherClass
 */

/**
 * SHA-256 (FIPS 180-4), through whichever implementation is best here: the
 * host's `node:crypto` under Node, and otherwise the pure-JS
 * `@noble/hashes`. Both produce the same bytes; the choice is only about
 * speed and about trusting a host library where there is one.
 *
 * Only the chosen implementation is loaded, and no module in this package
 * has a top-level `await`. `NodeHasher` asks the host for `node:crypto`
 * synchronously, and imports nothing from Node, so it is always in the
 * module graph; where it is available, this module makes the choice as it
 * loads, and `Sha256` is ready at once. Elsewhere {@link Sha256.init}, which
 * `Fabrival.init()` calls and whose promise it returns, imports the Noble
 * implementation (and its dependency) on demand; until that settles,
 * hashing throws. Selecting an implementation once this way is based on
 * `labs` `base/content-hash/src/index.ts`, which makes the choice through
 * `chooseImplementation()` in `implementation.ts` there.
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

  /**
   * @type {?(NodeHasherClass|NobleHasherClass)} The implementation in use,
   * or `null` before {@link Sha256.init} has loaded the fallback.
   */
  static #Hasher = NodeHasher.isAvailable ? NodeHasher : null;

  /**
   * @type {?Promise<void>} The result of the first {@link Sha256.init}, or
   * `null` before it is called.
   */
  static #initResult = null;

  /**
   * @returns {string} Name of the implementation in use: `node` or `noble`.
   * @throws {FabrivalArgumentError} Thrown if not yet initialized.
   */
  static get implementationName() {
    return Sha256.#readyHasher().IMPLEMENTATION_NAME;
  }

  /**
   * Makes a new incremental hasher.
   *
   * @returns {InstanceType<NodeHasherClass|NobleHasherClass>} The hasher.
   * @throws {FabrivalArgumentError} Thrown if not yet initialized.
   */
  static create() {
    const Hasher = Sha256.#readyHasher();

    return new Hasher();
  }

  /**
   * Computes the digest of bytes, in one call, through the implementation's
   * one-shot digest where it has one (`crypto.hash()` under Node).
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {Uint8Array} The 32-byte digest.
   * @throws {FabrivalArgumentError} Thrown if not yet initialized.
   */
  static digest(bytes) {
    return Sha256.#readyHasher().digestOf(bytes);
  }

  /**
   * Makes sure the implementation is loaded. Under Node it already is, and
   * the result is already fulfilled; elsewhere the first call imports the
   * Noble implementation. Every call returns the same promise, so calling
   * this again is harmless. `Fabrival.init()` calls this; a program only
   * calls it itself if it uses `Sha256` without `Fabrival.init()`.
   *
   * @returns {Promise<void>} Fulfilled once hashing is possible.
   */
  static init() {
    Sha256.#initResult ??= (Sha256.#Hasher === null)
      ? Sha256.#loadFallback()
      : Promise.resolve();

    return Sha256.#initResult;
  }

  /**
   * Imports the Noble implementation and makes it the one in use.
   *
   * @returns {Promise<void>} Fulfilled once it is in use.
   */
  static async #loadFallback() {
    const { NobleHasher } = await import('#p/NobleHasher');

    Sha256.#Hasher = NobleHasher;
  }

  /**
   * Gets the implementation in use, which must be loaded.
   *
   * @returns {NodeHasherClass|NobleHasherClass} The implementation.
   * @throws {FabrivalArgumentError} Thrown if not yet initialized.
   */
  static #readyHasher() {
    const Hasher = Sha256.#Hasher;

    if (Hasher === null) {
      throw FabrivalArgumentError.notInitialized('Sha256');
    }

    return Hasher;
  }

  static {
    Object.freeze(this);
  }
}
