import { FabricInstance } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * The `void` of a record entry in a parsed construction, `{ <key>: void }`,
 * per the manual's Flan page: what stands in the entry's value position, and
 * which makes the record built without that key. It holds nothing but an
 * optional span, so every one without a span is the same instance, which
 * {@link VoidEntry.of} returns.
 *
 * As a value, it is the instance `core.flan.ast.VoidEntry@1 {}` (see the
 * manual's page on Flan AST types).
 */
export class VoidEntry extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link VoidEntry.of} rather than calling this
   * directly.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(span = null) {
    const theSpan = AstPayload.spanOf(span);

    super(VoidEntry.TAG, AstPayload.payload([], theSpan));

    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'voidEntry'} The kind of node this is. */
  get kind() {
    return 'voidEntry';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VoidEntry');

  /** @type {VoidEntry} The instance without a span. */
  static #INSTANCE = new VoidEntry();

  /**
   * Makes an instance, or gets the one without a span, which is the same
   * every time.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VoidEntry} The instance.
   */
  static of(span = null) {
    return (span === null) ? VoidEntry.#INSTANCE : new VoidEntry(span);
  }

  static {
    Object.freeze(this);
  }
}
