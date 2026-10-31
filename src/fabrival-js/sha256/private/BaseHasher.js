import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';

/**
 * Base class of the incremental SHA-256 hashers, which does the argument
 * and state checking so that each implementation is just the calls into
 * its library. An instance takes bytes through {@link #update}, in any
 * number of pieces, and then yields the digest once, through
 * {@link #digest}. Its shape (a done flag guarding `update()` and `digest()`
 * over two raw hooks) is based on `labs`
 * `base/content-hash/src/BaseIncrementalHasher.ts`.
 */
export class BaseHasher {
  /** @type {boolean} Whether the digest has been taken. */
  #done = false;

  /**
   * Constructs an instance.
   */
  constructor() {
    if (new.target === BaseHasher) {
      throw FabrivalArgumentError.abstractClass('BaseHasher');
    }
  }

  /**
   * Feeds bytes in.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {BaseHasher} `this`, for chaining.
   * @throws {FabrivalArgumentError} Thrown if the digest has already been
   *   taken.
   */
  update(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    } else if (this.#done) {
      throw FabrivalArgumentError.digestAlreadyTaken();
    }

    this._impl_update(bytes);

    return this;
  }

  /**
   * Finishes the computation and returns the digest. May only be called
   * once.
   *
   * @returns {Uint8Array} The 32-byte digest.
   * @throws {FabrivalArgumentError} Thrown if the digest has already been
   *   taken.
   */
  digest() {
    if (this.#done) {
      throw FabrivalArgumentError.digestAlreadyTaken();
    }

    this.#done = true;

    return this._impl_digest();
  }

  /**
   * Feeds bytes into the underlying library's context. Subclasses must
   * override this.
   *
   * @abstract
   * @param {Uint8Array} bytes_unused The bytes, already checked.
   */
  _impl_update(bytes_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_update');
  }

  /**
   * Takes the digest from the underlying library's context. Subclasses must
   * override this.
   *
   * @abstract
   * @returns {Uint8Array} The 32-byte digest, as a plain `Uint8Array`.
   */
  _impl_digest() {
    throw FabrivalInternalError.abstractMethod('_impl_digest');
  }


  //
  // Static members
  //

  /**
   * @type {?string} Name of the implementation, for diagnostics and tests.
   * `null` here; each concrete subclass defines it.
   */
  static IMPLEMENTATION_NAME = null;

  static {
    Object.freeze(this);
  }
}
