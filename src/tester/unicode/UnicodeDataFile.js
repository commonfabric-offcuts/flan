/**
 * One of Unicode's data files, read: lines of fields separated by `;`, with
 * comments from a `#` to the end of a line. The first field is what the line is
 * about: a code point, a range of them (`1100..115F`), or a sequence of them
 * (`0023 FE0F 20E3`), in hex. A line `# @missing: 0000..10FFFF; N`, which is a
 * comment otherwise, gives the value of the code points which no line has.
 * Runtime-neutral (no file access): callers hand in the text.
 */
export class UnicodeDataFile {
  /**
   * @type {ReadonlyArray<ReadonlyArray<string>>} The fields of each line which
   *   has any, in order.
   */
  #lines;

  /**
   * @type {ReadonlyArray<ReadonlyArray<string>>} The fields of each
   *   `@missing` line, in order.
   */
  #missing;

  /**
   * Constructs an instance.
   *
   * @param {string} text The file's text.
   */
  constructor(text) {
    const lines   = [];
    const missing = [];

    for (const line of text.split('\n')) {
      const missingMatch = /^# @missing: (.*)$/.exec(line);
      const content      = line.replace(/#.*$/, '');

      if (missingMatch !== null) {
        missing.push(UnicodeDataFile.#fieldsOf(missingMatch[1]));
      } else if (content.trim() !== '') {
        lines.push(UnicodeDataFile.#fieldsOf(content));
      }
    }

    this.#lines   = Object.freeze(lines);
    this.#missing = Object.freeze(missing);

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets which code points have a property that a character has or does not
   * have, in a file which lists those which have it, with its name as the
   * second field.
   *
   * @param {string} property The property's name.
   * @returns {Array<boolean>} Whether each code point has it.
   */
  flagsOf(property) {
    const result = Array(UnicodeDataFile.CODE_POINT_COUNT).fill(false);

    for (const [range, name] of this.#lines) {
      if (name === property) {
        const [start, end] = UnicodeDataFile.#rangeOf(range);
        result.fill(true, start, end + 1);
      }
    }

    if (!result.includes(true)) {
      throw new Error(`No code point has the property: ${property}`);
    }

    return result;
  }

  /**
   * Gets the sequences of code points which the file lists, each as a string.
   * A range stands for each code point in it, as a sequence of one.
   *
   * @returns {Array<string>} The sequences, in order.
   */
  sequences() {
    const result = [];

    for (const [field] of this.#lines) {
      if (field.includes('..')) {
        const [start, end] = UnicodeDataFile.#rangeOf(field);

        for (let codePoint = start; codePoint <= end; codePoint++) {
          result.push(String.fromCodePoint(codePoint));
        }
      } else {
        result.push(UnicodeDataFile.#stringFrom(field.split(' ')));
      }
    }

    return result;
  }

  /**
   * Gets the value which each code point has of a property.
   *
   * @param {?string} [property] The property's name, in a file of several, with
   *   the name as the second field and the value as the third; or `null`, in a
   *   file of just one, with the value as the second.
   * @returns {Array<string>} The value of each code point, as the file writes
   *   it.
   * @throws {Error} Thrown if a code point has none.
   */
  valuesOf(property = null) {
    const result = Array(UnicodeDataFile.CODE_POINT_COUNT).fill(null);

    // A line of the file overrides the `@missing` lines, and a later one of
    // those overrides an earlier one.
    for (const [range, ...fields] of [...this.#missing, ...this.#lines]) {
      if ((property === null) || (property === fields.shift())) {
        const [start, end] = UnicodeDataFile.#rangeOf(range);
        result.fill(fields[0], start, end + 1);
      }
    }

    const without = result.indexOf(null);

    if (without >= 0) {
      throw new Error(`No value for the code point: ${without.toString(16)}`);
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {number} How many code points there are. */
  static CODE_POINT_COUNT = 0x110000;

  /**
   * Reads the tests in the text of `GraphemeBreakTest.txt`, whose format is its
   * own: on each line, a text's code points, with a `÷` where there is a
   * boundary and a `×` where there is not.
   *
   * @param {string} text The file's text.
   * @returns {Array<Array<string>>} The grapheme clusters of each test's text,
   *   in order.
   */
  static graphemeBreakTestsIn(text) {
    return text.split('\n')
      .map((line) => line.replace(/#.*$/, '').trim())
      .filter((line) => line !== '')
      .map((line) => line
        .split('÷')
        .map((cluster) => cluster.trim())
        .filter((cluster) => cluster !== '')
        .map((cluster) => UnicodeDataFile.#stringFrom(cluster.split(' × '))));
  }

  /**
   * Splits a line, or what follows `@missing:` on one, into its fields.
   *
   * @param {string} text The text.
   * @returns {ReadonlyArray<string>} The fields.
   */
  static #fieldsOf(text) {
    return Object.freeze(text.split(';').map((field) => field.trim()));
  }

  /**
   * Reads a field which is a code point or a range of them.
   *
   * @param {string} field The field.
   * @returns {[number, number]} The first code point and the last.
   * @throws {Error} Thrown if it is neither.
   */
  static #rangeOf(field) {
    const match = /^([0-9A-F]{4,6})(?:\.\.([0-9A-F]{4,6}))?$/.exec(field);

    if (match === null) {
      throw new Error(`Not a code point or a range of them: ${field}`);
    }

    return [parseInt(match[1], 16), parseInt(match[2] ?? match[1], 16)];
  }

  /**
   * Makes a string of code points.
   *
   * @param {Array<string>} codePoints The code points, each in hex.
   * @returns {string} The string.
   */
  static #stringFrom(codePoints) {
    return String.fromCodePoint(
      ...codePoints.map((c) => UnicodeDataFile.#rangeOf(c)[0]));
  }

  static {
    Object.freeze(this);
  }
}
