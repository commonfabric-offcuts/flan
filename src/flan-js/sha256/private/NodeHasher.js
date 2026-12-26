import { BaseHasher } from '#p/BaseHasher';

/**
 * @type {?object} The `node:crypto` module, when running under Node, or
 * `null` otherwise. This is the one place the library touches a Node
 * module. It asks the host for it through `process.getBuiltinModule()`,
 * which is synchronous and is not an `import`, so this module has no
 * top-level `await`, its module graph is the same everywhere, and nothing
 * Node-specific is loaded where there is no Node.
 */
const nodeCrypto =
  globalThis.process?.getBuiltinModule?.('node:crypto') ?? null;

/**
 * SHA-256 hasher over `node:crypto`, available only under Node.
 *
 * Counterpart of `labs` `base/content-hash/src/sha256-deno.ts`.
 */
export class NodeHasher extends BaseHasher {
  /** @type {object} The `node:crypto` hash context. */
  #context;

  /**
   * Constructs an instance.
   */
  constructor() {
    super();

    this.#context = nodeCrypto.createHash('sha256');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_update(bytes) {
    const max = NodeHasher.#maxUpdate;

    if (bytes.length <= max) {
      this.#context.update(bytes);
      return;
    }

    for (let at = 0; at < bytes.length; at += max) {
      this.#context.update(bytes.subarray(at, at + max));
    }
  }

  /** @override */
  _impl_digest() {
    // The context yields a `Buffer`; callers get a plain `Uint8Array`.
    return new Uint8Array(this.#context.digest());
  }


  //
  // Static members
  //

  /** @override */
  static IMPLEMENTATION_NAME = 'node';

  /**
   * @type {boolean} Whether the host has `crypto.hash()`, the one-shot
   * digest (Node 21.7 and 20.12 on), which skips making a hash context: for
   * a short input it takes about four fifths of the time a context does.
   */
  static #HAS_ONE_SHOT = (typeof nodeCrypto?.hash === 'function');

  /**
   * @type {number} The most bytes to give the hash context at once, which a
   * unit test may lower (see {@link #_testing_withMaxUpdate}). It takes less
   * than 2^31.
   */
  static #maxUpdate = 2 ** 30;

  /** @returns {boolean} Whether this implementation can be used here. */
  static get isAvailable() {
    return nodeCrypto !== null;
  }

  /** @override */
  static _impl_digestOf(bytes) {
    if (!NodeHasher.#HAS_ONE_SHOT) {
      return super._impl_digestOf(bytes);
    }

    // `crypto.hash()` yields a `Buffer`, which may be a view of a buffer
    // shared with others; callers get a plain `Uint8Array` of their own.
    return new Uint8Array(nodeCrypto.hash('sha256', bytes, 'buffer'));
  }

  /**
   * Calls a function with the most bytes which the hash context is given at
   * once lowered, for unit tests, as no test can hash so many.
   *
   * @param {number} maxUpdate The most bytes.
   * @param {() => *} fn The function.
   * @returns {*} What it returns.
   */
  static _testing_withMaxUpdate(maxUpdate, fn) {
    const saved = NodeHasher.#maxUpdate;

    NodeHasher.#maxUpdate = maxUpdate;

    try {
      return fn();
    } finally {
      NodeHasher.#maxUpdate = saved;
    }
  }

  static {
    Object.freeze(this);
  }
}
