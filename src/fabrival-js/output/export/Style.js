import {
  FabricBoolean, FabricNull, FabricRecord
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';

/**
 * How a span is styled, as a partial: four properties, `bold`, `dim`,
 * `color` (the foreground), and `background`, each of which the style may
 * give a value, leave absent, or (in a palette entry) explicitly unset. A
 * style which gives no value is empty, and a span rendered with an empty
 * style is written bare.
 *
 * Two ways of combining styles cover what palettes need:
 * {@link Style#withDefaults} fills each property the style does not give
 * from another style (how a kind's entry resolves over `default`), and
 * {@link Style#layer} lays another style's properties over this one's, an
 * explicit unset in the other removing this one's value (how an override
 * palette changes a base palette's entry).
 */
export class Style {
  /**
   * @type {boolean|null|undefined} Whether the text is bold; `null` if
   * explicitly unset; `undefined` if absent.
   */
  #bold;

  /**
   * @type {boolean|null|undefined} Whether the text is dim; `null` if
   * explicitly unset; `undefined` if absent.
   */
  #dim;

  /**
   * @type {Color|null|undefined} The foreground color; `null` if explicitly
   * unset; `undefined` if absent.
   */
  #color;

  /**
   * @type {Color|null|undefined} The background color; `null` if explicitly
   * unset; `undefined` if absent.
   */
  #background;

  /**
   * Constructs an instance.
   *
   * @param {object} [parts] The parts: `bold` and `dim` (booleans), `color`
   *   (the foreground, a {@link Color}), and `background` (likewise). Each
   *   may be left out (absent) or be `null` (explicitly unset); the two
   *   differ only under {@link Style#layer}.
   */
  constructor(parts = {}) {
    if ((parts === null) || (typeof parts !== 'object')) {
      throw FabrivalArgumentError.mustBe('parts', 'object');
    }

    const { bold, dim, color, background } = parts;

    if (!Style.#isAbsent(bold) && (typeof bold !== 'boolean')) {
      throw FabrivalArgumentError.mustBe('bold', 'boolean');
    } else if (!Style.#isAbsent(dim) && (typeof dim !== 'boolean')) {
      throw FabrivalArgumentError.mustBe('dim', 'boolean');
    } else if (!Style.#isAbsent(color) && !(color instanceof Color)) {
      throw FabrivalArgumentError.mustBeOneOf('color', ['Color', 'null']);
    } else if (!Style.#isAbsent(background)
        && !(background instanceof Color)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'background', ['Color', 'null']);
    }

    this.#bold       = bold;
    this.#dim        = dim;
    this.#color      = color;
    this.#background = background;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?Color} The background color, or `null` if the style gives
   * none.
   */
  get background() {
    return this.#background ?? null;
  }

  /** @returns {boolean} Whether the text is bold. */
  get bold() {
    return this.#bold ?? false;
  }

  /**
   * @returns {?Color} The foreground color, or `null` if the style gives
   * none.
   */
  get color() {
    return this.#color ?? null;
  }

  /** @returns {boolean} Whether the text is dim. */
  get dim() {
    return this.#dim ?? false;
  }

  /** @returns {boolean} Whether the style gives no property a value. */
  get isEmpty() {
    return Style.PROPERTIES.every((name) => !this.gives(name));
  }

  /**
   * Indicates whether this style gives a value for a property.
   *
   * @param {string} name The property name, one of {@link Style.PROPERTIES}.
   * @returns {boolean} `true` if the property has a value here.
   */
  gives(name) {
    return !Style.#isAbsent(this.#raw(name));
  }

  /**
   * Lays another style over this one: each property the other gives takes
   * the other's value; each the other explicitly unsets becomes absent; each
   * the other leaves absent keeps this one's.
   *
   * @param {Style} over The style to lay over this one.
   * @returns {Style} The combination.
   */
  layer(over) {
    if (!(over instanceof Style)) {
      throw FabrivalArgumentError.mustBe('over', 'Style');
    }

    const parts = {};

    for (const name of Style.PROPERTIES) {
      const raw = over.#raw(name);

      if (raw === undefined) {
        parts[name] = this.#raw(name);
      } else if (raw !== null) {
        parts[name] = raw;
      }
    }

    return new Style(parts);
  }

  /**
   * Converts this style to a style record, as a palette record holds one
   * and `Palette.styleFromValue()` reads one: each property it gives, with
   * its value (a color as {@link Color#toValue} gives it); each it
   * explicitly unsets, as `null`; and nothing for a property which is
   * absent.
   *
   * @returns {FabricRecord} The record.
   */
  toValue() {
    const entries = [];

    for (const name of Style.PROPERTIES) {
      const raw = this.#raw(name);

      if (raw === null) {
        entries.push([name, FabricNull.INSTANCE]);
      } else if (raw instanceof Color) {
        entries.push([name, raw.toValue()]);
      } else if (raw !== undefined) {
        entries.push([name, raw ? FabricBoolean.TRUE : FabricBoolean.FALSE]);
      }
    }

    return new FabricRecord(entries);
  }

  /**
   * Indicates whether this style explicitly unsets a property.
   *
   * @param {string} name The property name, one of {@link Style.PROPERTIES}.
   * @returns {boolean} `true` if the property is explicitly unset here.
   */
  unsets(name) {
    return this.#raw(name) === null;
  }

  /**
   * Fills in this style from another: each property this one gives keeps
   * its value, and each it does not (absent or explicitly unset) takes the
   * other's value, if the other gives one. The result gives or leaves
   * absent each property, and never explicitly unsets one.
   *
   * @param {Style} defaults The style to fill from.
   * @returns {Style} The combination.
   */
  withDefaults(defaults) {
    if (!(defaults instanceof Style)) {
      throw FabrivalArgumentError.mustBe('defaults', 'Style');
    }

    const parts = {};

    for (const name of Style.PROPERTIES) {
      const source = this.gives(name) ? this : defaults;

      if (source.gives(name)) {
        parts[name] = source.#raw(name);
      }
    }

    return new Style(parts);
  }

  /**
   * Gets a property as stored: its value, `null` if explicitly unset, or
   * `undefined` if absent.
   *
   * @param {string} name The property name.
   * @returns {*} The property as stored.
   */
  #raw(name) {
    switch (name) {
      case 'bold': {
        return this.#bold;
      }

      case 'dim': {
        return this.#dim;
      }

      case 'color': {
        return this.#color;
      }

      case 'background': {
        return this.#background;
      }

      default: {
        throw FabrivalArgumentError.unknownOption('style', name);
      }
    }
  }

  //
  // Static members
  //

  /** @type {Style} The style which gives nothing. */
  static EMPTY = new Style();

  /**
   * @type {ReadonlyArray<string>} The property names, in the order their
   * SGR parameters are written.
   */
  static PROPERTIES = Object.freeze(['bold', 'dim', 'color', 'background']);

  /**
   * Indicates whether a stored property is absent or explicitly unset.
   *
   * @param {*} raw The property as stored.
   * @returns {boolean} `true` if it is `undefined` or `null`.
   */
  static #isAbsent(raw) {
    return (raw === undefined) || (raw === null);
  }

  static {
    Object.freeze(this);
  }
}
