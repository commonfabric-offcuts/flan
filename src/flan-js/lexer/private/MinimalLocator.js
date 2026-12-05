import { IntfLocator } from '#p/IntfLocator';

/**
 * The locator for minimal errors (the `errors: 'minimal'` read option): it
 * keeps nothing and locates nothing, so that a stream reading with it holds
 * only the text of the token at hand, and a syntax error states what is wrong
 * but not where.
 *
 * @implements {IntfLocator}
 */
export class MinimalLocator {
  // @defaultConstructor

  /**
   * Notes that a top-level value starts at a position, which changes nothing
   * here: there is nothing kept to let go of.
   *
   * @param {number} position_unused The absolute position.
   */
  beginValue(position_unused) {
    // @emptyBlock
  }

  /**
   * Takes text the stream is letting go of, and drops it.
   *
   * @param {string} text_unused The text.
   */
  discard(text_unused) {
    // @emptyBlock
  }

  /**
   * Locates nothing.
   *
   * @param {number} position_unused The absolute position.
   * @param {ReadonlyArray<string>} pieces_unused The text the stream still
   *   holds.
   * @returns {null} Always `null`: no location.
   */
  lineColumnAt(position_unused, pieces_unused) {
    return null;
  }

  /**
   * Gets no text: this locator keeps none.
   *
   * @param {number} position_unused The absolute position.
   * @param {ReadonlyArray<string>} pieces_unused The text the stream still
   *   holds.
   * @returns {null} Always `null`.
   */
  textFrom(position_unused, pieces_unused) {
    return null;
  }

  static {
    Object.freeze(this);
  }
}
