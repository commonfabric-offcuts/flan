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

  /** @override */
  _impl_update(bytes) {
    this.#context.update(bytes);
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

  /** @returns {boolean} Whether this implementation can be used here. */
  static get isAvailable() {
    return nodeCrypto !== null;
  }

  static {
    Object.freeze(this);
  }
}
