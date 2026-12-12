import { FabricPickle } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * An `Iota`, per the manual's page on Flan AST types: an expression which
 * makes a new `iota`, with the next sequence number of the vat it is
 * evaluated in, as an object made there takes one. It has no fields, but
 * its optional span; `iota()` parses to one. Make one with {@link Iota.of}.
 *
 * As a value, it is the pickle `core.flan.ast.Iota@1 {}` (see the manual's
 * page on Flan AST types).
 */
export class Iota extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link Iota.of} rather than calling this
   * directly.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(span = null) {
    const theSpan = AstPayload.spanOf(span);

    super(Iota.TAG, AstPayload.payload([], theSpan));

    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'iota'} The kind of node this is. */
  get kind() {
    return 'iota';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word of the form, `iota()`, which parses to an
   * `Iota`. It is reserved.
   */
  static KEYWORD = 'iota';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Iota');

  /**
   * Makes a pickle.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Iota} The instance.
   */
  static of(span = null) {
    return new Iota(span);
  }

  static {
    Object.freeze(this);
  }
}
