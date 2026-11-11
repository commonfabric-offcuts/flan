/**
 * Limits this implementation sets on the interchange formats as it reads
 * them: implementation limits on the formats, not rules of the data model,
 * so a value in memory may exceed any of them. The manual's `limits.md`
 * states each, with what is guaranteed and what is not.
 */
export class FormatLimits {
  //
  // Static members
  //

  /**
   * @type {number} The most levels of nesting a reader takes. In FVAL1 text
   * each array, record, and instance is a level, except that a primitive form
   * and the container that is its payload are none.
   */
  static MAX_DEPTH = 512;

  static {
    Object.freeze(this);
  }
}
