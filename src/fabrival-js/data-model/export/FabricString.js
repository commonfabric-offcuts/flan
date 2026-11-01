import { FabrivalArgumentError } from '@this/error';
import { TextWidth } from '@this/text-width';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInteger } from '#x/FabricInteger';

/**
 * A `FabricValue` of type `string`: a sequence of Unicode code points, held
 * as a JS string (which may contain unpaired surrogates). Length and indexing
 * are by code point, not UTF-16 code unit.
 */
export class FabricString extends BaseFabricValue {
  /** @type {string} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {string} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'string') {
      throw FabrivalArgumentError.mustBe('value', 'string');
    }

    this.#value = value;
  }

  /**
   * @returns {number} The display width, in columns: the cells the string
   * occupies on one line, as {@link TextWidth.of} measures it.
   */
  get displayWidth() {
    return TextWidth.of(this.#value);
  }

  /** @returns {number} The length, in code points. */
  get length() {
    return this.#codePoints().length;
  }

  /** @returns {number} The length, in code points (same as `length`). */
  get size() {
    return this.length;
  }

  /** @returns {string} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  /**
   * @returns {FabricInteger} The model accessor `.displayWidth`: the display
   * width in columns.
   */
  get _model_displayWidth() {
    return FabricInteger.from(this.displayWidth);
  }

  /** @returns {FabricInteger} The model accessor `.length`: the length. */
  get _model_length() {
    return FabricInteger.from(this.length);
  }

  /** @returns {FabricInteger} The model accessor `.size`: the size. */
  get _model_size() {
    return FabricInteger.from(this.length);
  }

  /**
   * Gets the code point at the given index, as a one-code-point string.
   *
   * @param {BaseFabricValue} key The index, an integer.
   * @returns {FabricString} The code point.
   */
  ['_model_[]'](key) {
    const codePoints = this.#codePoints();
    const index      = this._prot_indexFromKey(key, codePoints.length);

    return new FabricString(codePoints[index]);
  }

  /**
   * Gets the value split into code points.
   *
   * @returns {Array<string>} The code points, each a one-code-point string.
   */
  #codePoints() {
    return [...this.#value];
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'string';

  /**
   * Gets an instance for the given value, which may be a JS `string` or
   * already a `FabricString` (in which case it is returned as is). This is
   * the lenient form for constructors and factories which want to accept
   * either.
   *
   * @param {string|FabricString} value The value.
   * @returns {FabricString} The corresponding instance.
   * @throws {FabrivalArgumentError} Thrown if `value` is neither.
   */
  static from(value) {
    if (value instanceof FabricString) {
      return value;
    } else if (typeof value === 'string') {
      return new FabricString(value);
    }

    throw FabrivalArgumentError.mustBeOneOf('value', ['string', 'FabricString']);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
