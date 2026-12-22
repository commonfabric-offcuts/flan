import { PROPERTY_ROWS, PROPERTY_RUNS } from '#generated/data';

/**
 * The properties of a character, from Unicode's data, of the version which the
 * release provides. A property whose value is one of a list has it as Unicode's
 * data files write it, which for most is the short name: `Cc`, not `Control`,
 * as a `General_Category`.
 *
 * All the characters with the same properties share one instance.
 */
export class UnicodeProperties {
  /** @type {string} The `General_Category`. */
  #generalCategory;

  /** @type {string} The `East_Asian_Width`. */
  #eastAsianWidth;

  /** @type {string} The `Hangul_Syllable_Type`. */
  #hangulSyllableType;

  /** @type {string} The `Grapheme_Cluster_Break`. */
  #graphemeClusterBreak;

  /** @type {string} The `Indic_Conjunct_Break`. */
  #indicConjunctBreak;

  /** @type {boolean} Whether it is a `Default_Ignorable_Code_Point`. */
  #isDefaultIgnorable;

  /** @type {boolean} Whether it is a `Prepended_Concatenation_Mark`. */
  #isPrependedConcatenationMark;

  /** @type {boolean} Whether it is an `Emoji`. */
  #isEmoji;

  /** @type {boolean} Whether it is an `Emoji_Modifier`. */
  #isEmojiModifier;

  /** @type {boolean} Whether it is an `Emoji_Modifier_Base`. */
  #isEmojiModifierBase;

  /** @type {boolean} Whether it is `Extended_Pictographic`. */
  #isExtendedPictographic;

  /**
   * Constructs an instance. Only the class itself does; see {@link #of}.
   *
   * @param {string} generalCategory The `General_Category`.
   * @param {string} eastAsianWidth The `East_Asian_Width`.
   * @param {string} hangulSyllableType The `Hangul_Syllable_Type`.
   * @param {string} graphemeClusterBreak The `Grapheme_Cluster_Break`.
   * @param {string} indicConjunctBreak The `Indic_Conjunct_Break`.
   * @param {boolean} isDefaultIgnorable Whether it is a
   *   `Default_Ignorable_Code_Point`.
   * @param {boolean} isPrependedConcatenationMark Whether it is a
   *   `Prepended_Concatenation_Mark`.
   * @param {boolean} isEmoji Whether it is an `Emoji`.
   * @param {boolean} isEmojiModifier Whether it is an `Emoji_Modifier`.
   * @param {boolean} isEmojiModifierBase Whether it is an
   *   `Emoji_Modifier_Base`.
   * @param {boolean} isExtendedPictographic Whether it is
   *   `Extended_Pictographic`.
   */
  constructor(generalCategory, eastAsianWidth, hangulSyllableType,
      graphemeClusterBreak, indicConjunctBreak, isDefaultIgnorable,
      isPrependedConcatenationMark, isEmoji, isEmojiModifier,
      isEmojiModifierBase, isExtendedPictographic) {
    this.#generalCategory              = generalCategory;
    this.#eastAsianWidth               = eastAsianWidth;
    this.#hangulSyllableType           = hangulSyllableType;
    this.#graphemeClusterBreak         = graphemeClusterBreak;
    this.#indicConjunctBreak           = indicConjunctBreak;
    this.#isDefaultIgnorable           = isDefaultIgnorable;
    this.#isPrependedConcatenationMark = isPrependedConcatenationMark;
    this.#isEmoji                      = isEmoji;
    this.#isEmojiModifier              = isEmojiModifier;
    this.#isEmojiModifierBase          = isEmojiModifierBase;
    this.#isExtendedPictographic       = isExtendedPictographic;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The `East_Asian_Width`: `A`, `F`, `H`, `N`, `Na`, or
   * `W`.
   */
  get eastAsianWidth() {
    return this.#eastAsianWidth;
  }

  /** @returns {string} The `General_Category`, such as `Lu`. */
  get generalCategory() {
    return this.#generalCategory;
  }

  /**
   * @returns {string} The `Grapheme_Cluster_Break`: `Other`, `CR`, `LF`,
   * `Control`, `Extend`, `ZWJ`, `Regional_Indicator`, `Prepend`,
   * `SpacingMark`, `L`, `V`, `T`, `LV`, or `LVT`.
   */
  get graphemeClusterBreak() {
    return this.#graphemeClusterBreak;
  }

  /**
   * @returns {string} The `Hangul_Syllable_Type`: `L`, `V`, `T`, `LV`, `LVT`,
   * or `Not_Applicable`.
   */
  get hangulSyllableType() {
    return this.#hangulSyllableType;
  }

  /**
   * @returns {string} The `Indic_Conjunct_Break`: `Linker`, `Consonant`,
   * `Extend`, or `None`.
   */
  get indicConjunctBreak() {
    return this.#indicConjunctBreak;
  }

  /** @returns {boolean} Whether it is a `Default_Ignorable_Code_Point`. */
  get isDefaultIgnorable() {
    return this.#isDefaultIgnorable;
  }

  /**
   * @returns {boolean} Whether it is an `Emoji`, as each character is which may
   * begin one: among them `#`, `*`, and the ASCII digits, which begin keycaps.
   */
  get isEmoji() {
    return this.#isEmoji;
  }

  /** @returns {boolean} Whether it is an `Emoji_Modifier`, a skin tone. */
  get isEmojiModifier() {
    return this.#isEmojiModifier;
  }

  /**
   * @returns {boolean} Whether it is an `Emoji_Modifier_Base`, which an
   * `Emoji_Modifier` can modify.
   */
  get isEmojiModifierBase() {
    return this.#isEmojiModifierBase;
  }

  /** @returns {boolean} Whether it is `Extended_Pictographic`. */
  get isExtendedPictographic() {
    return this.#isExtendedPictographic;
  }

  /**
   * @returns {boolean} Whether it is a `Prepended_Concatenation_Mark`: a format
   * character which is visible, as `U+0600` is.
   */
  get isPrependedConcatenationMark() {
    return this.#isPrependedConcatenationMark;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<UnicodeProperties>} Each combination of properties
   *   which a character has.
   */
  static #ROWS =
    Object.freeze(PROPERTY_ROWS.map((row) => new UnicodeProperties(...row)));

  /**
   * @type {ReadonlyArray<Uint8Array>} For each block of 256 consecutive code
   *   points, in order, the index into {@link #ROWS} of the properties of each
   *   one. Most blocks are of characters which all have the same properties,
   *   and those with the same ones share an array.
   */
  static #BLOCKS =
    UnicodeProperties.#blocksFromRuns(PROPERTY_RUNS.split(' ').map(Number));

  /**
   * Gets the properties of a character.
   *
   * @param {number} codePoint The character's code point, which may be a
   *   surrogate's.
   * @returns {UnicodeProperties} The properties.
   */
  static of(codePoint) {
    const block = UnicodeProperties.#BLOCKS[codePoint >> 8];

    return UnicodeProperties.#ROWS[block[codePoint & 0xff]];
  }

  /**
   * Makes the blocks of the table from its runs.
   *
   * @param {ReadonlyArray<number>} runs The runs of code points with the same
   *   properties, from `U+0000`: the length of each, and then the index of its
   *   row.
   * @returns {ReadonlyArray<Uint8Array>} The blocks.
   */
  static #blocksFromRuns(runs) {
    const uniform = PROPERTY_ROWS.map(
      (_unused, index) => new Uint8Array(256).fill(index));
    const result  = [];
    let   block   = new Uint8Array(256);
    let   filled  = 0;

    for (let i = 0; i < runs.length; i += 2) {
      const row  = runs[i + 1];
      let   left = runs[i];

      while (left !== 0) {
        if ((filled === 0) && (left >= 256)) {
          result.push(uniform[row]);
          left -= 256;
          continue;
        }

        const count = Math.min(left, 256 - filled);

        block.fill(row, filled, filled + count);
        filled += count;
        left   -= count;

        if (filled === 256) {
          result.push(block);
          block  = new Uint8Array(256);
          filled = 0;
        }
      }
    }

    return Object.freeze(result);
  }

  static {
    Object.freeze(this);
  }
}
