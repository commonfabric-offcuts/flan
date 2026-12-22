/**
 * How much growth the checks of `flan`'s time and memory allow. Each limit is
 * far from what is measured where nothing is wrong, and from what a defect of
 * the kind the check is for gives, so that a busy machine does not fail the
 * check, and such a defect does. Runtime-neutral.
 */
export class GrowthLimits {
  //
  // Static members
  //

  /** @type {number} How many times larger the larger input of a case is. */
  static TIME_FACTOR = 4;

  /**
   * @type {number} The most times longer that the larger input may take.
   * Where the time is in proportion to the size, or nearly (`n log n`), it
   * takes 4 to 5 times as long, and where it is in proportion to the square of
   * the size, 16 times. This is halfway between 4 and 16, as a ratio.
   */
  static MAX_TIME_RATIO = 8;

  /**
   * @type {ReadonlyArray<number>} The numbers of entries of the two sessions
   * whose memory is compared. By the end of the first, a session holds all that
   * it means to keep, such as its history, so what the second holds beyond that
   * is what it never lets go.
   */
  static SESSION_ENTRIES = Object.freeze([4000, 44000]);

  /**
   * @type {number} The most that the longer session may hold beyond what the
   * shorter does, in KiB: about 26 bytes for an entry. Where nothing was kept,
   * the most measured was 512 KiB, and in builds which kept something for each
   * entry, the least was 1584 KiB (on macOS, 2026-12-22).
   */
  static MAX_SESSION_GROWTH_KIB = 1024;

  /**
   * Indicates whether a case's time grows too fast.
   *
   * @param {number} smallMsec How long the smaller input takes, in msec, not
   *   counting what starting `flan` does.
   * @param {number} largeMsec How long the larger one does, likewise.
   * @returns {boolean} `true` iff it does.
   */
  static isTimeTooLong(smallMsec, largeMsec) {
    return largeMsec > (smallMsec * GrowthLimits.MAX_TIME_RATIO);
  }

  /**
   * Indicates whether a session's memory grows too much.
   *
   * @param {number} shortKib The most that the shorter session holds, in KiB.
   * @param {number} longKib The most that the longer one does.
   * @returns {boolean} `true` iff it does.
   */
  static isSessionTooLarge(shortKib, longKib) {
    return (longKib - shortKib) > GrowthLimits.MAX_SESSION_GROWTH_KIB;
  }

  static {
    Object.freeze(this);
  }
}
