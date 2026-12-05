import { sha256 } from '@noble/hashes/sha2.js';

import { BaseHasher } from '#p/BaseHasher';

/**
 * SHA-256 hasher over `@noble/hashes`, pure JS and so available everywhere.
 * This is the fallback when no host implementation is available.
 *
 * Counterpart of `labs` `base/content-hash/src/sha256-noble.ts`.
 */
export class NobleHasher extends BaseHasher {
  /** @type {object} The library's hash context. */
  #context;

  /**
   * Constructs an instance.
   */
  constructor() {
    super();

    this.#context = sha256.create();
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_update(bytes) {
    this.#context.update(bytes);
  }

  /** @override */
  _impl_digest() {
    return this.#context.digest();
  }


  //
  // Static members
  //

  /** @override */
  static IMPLEMENTATION_NAME = 'noble';

  /** @override */
  static _impl_digestOf(bytes) {
    return sha256(bytes);
  }

  static {
    Object.freeze(this);
  }
}
