import {
  BaseFabricValue, FabricNull, FabricRecord
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { SpanKind } from '@this/output';

import { Color } from '#x/Color';
import { Style } from '#x/Style';

/**
 * A mapping from names to styles, the names being span kind names and
 * `default`. Each entry is a partial {@link Style}: a kind's effective style
 * takes each property from the kind's own entry when that entry gives it,
 * else from the `default` entry, else leaves it unset. There is no built-in
 * palette: `fvi` defines its defaults as records in FVAL1, read
 * through {@link Palette.fromValue} like a user's. A name may also be given
 * as removed, with `null` in place of a style: such a name has no entry in
 * this palette, and as an override ({@link Palette#withOverrides}) it removes
 * the overridden palette's entry.
 */
export class Palette {
  /**
   * @type {Map<string, ?Style>} The styles, by name, for the names given;
   * `null` for a name given as removed.
   */
  #styles = new Map();

  /**
   * Constructs an instance.
   *
   * @param {Iterable<[string, ?Style]>} entries The names and their styles.
   *   A name is a span kind name or {@link Palette.DEFAULT_KEY}; a style of
   *   `null` gives the name as removed.
   */
  constructor(entries) {
    for (const [name, style] of entries) {
      if (typeof name !== 'string') {
        throw FlanArgError.mustBe('name', 'string');
      } else if ((style !== null) && !(style instanceof Style)) {
        throw FlanArgError.mustBeOneOf('style', ['Style', 'null']);
      } else if (name !== Palette.DEFAULT_KEY) {
        SpanKind.forName(name);
      }

      this.#styles.set(name, style);
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Array<[string, ?Style]>} The names given, with their styles;
   * `null` for a name given as removed.
   */
  get entries() {
    return [...this.#styles.entries()];
  }

  /**
   * Indicates whether this palette has an entry of the given name, whatever
   * its style. A name given as removed has none.
   *
   * @param {string} name The name: a span kind name or
   *   {@link Palette.DEFAULT_KEY}.
   * @returns {boolean} `true` if there is such an entry.
   */
  has(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    return (this.#styles.get(name) ?? null) !== null;
  }

  /**
   * Gets the effective style for a kind: each property from the kind's own
   * entry when that gives it, else from the `default` entry, else unset. The
   * result is empty for a kind no entry styles.
   *
   * @param {SpanKind} kind The kind.
   * @returns {Style} The style.
   */
  styleFor(kind) {
    if (!(kind instanceof SpanKind)) {
      throw FlanArgError.mustBe('kind', 'SpanKind');
    }

    const own      = this.#styles.get(kind.name) ?? Style.EMPTY;
    const defaults = this.#styles.get(Palette.DEFAULT_KEY) ?? Style.EMPTY;

    return own.withDefaults(defaults);
  }

  /**
   * Converts this palette to a palette record, which
   * {@link Palette.fromValue} makes the same palette from: each name given,
   * with its style as a style record ({@link Style#toValue}), or `null` for
   * a name given as removed.
   *
   * @returns {FabricRecord} The record.
   */
  toValue() {
    const entries = [];

    for (const [name, style] of this.#styles) {
      entries.push(
        [name, (style === null) ? FabricNull.INSTANCE : style.toValue()]);
    }

    return new FabricRecord(entries);
  }

  /**
   * Makes a palette which is this one with another's entries laid over it,
   * name by name and property by property: an entry the other gives is
   * {@link Style#layer}ed over this one's entry of the same name (or over
   * the empty style), a name the other gives as removed has no entry in the
   * result, and every name it leaves out keeps this one's entry.
   *
   * @param {Palette} overrides The overriding palette.
   * @returns {Palette} The combined palette.
   */
  withOverrides(overrides) {
    if (!(overrides instanceof Palette)) {
      throw FlanArgError.mustBe('overrides', 'Palette');
    }

    const entries = new Map(this.#styles);

    for (const [name, style] of overrides.entries) {
      if (style === null) {
        entries.delete(name);
      } else {
        entries.set(name, (entries.get(name) ?? Style.EMPTY).layer(style));
      }
    }

    return new Palette(entries);
  }

  //
  // Static members
  //

  /**
   * @type {string} The palette record key which gives the default style, the
   * style for every kind the record does not name.
   */
  static DEFAULT_KEY = 'default';

  /**
   * Makes a palette from a record value, as the `palette` option of a
   * data format's `write()` gives it: each key is a span kind name or
   * `default`, and each member is a style record with optional `bold` and
   * `dim` (booleans), `color`, and `background` (each as
   * {@link Color.fromValue} takes it), any of which may be `null` to
   * explicitly unset it; an empty style record gives nothing. A member
   * which is `null` in place of a style record gives the name as removed.
   * Names the record leaves out are not given, so the result is an override
   * for {@link Palette#withOverrides}.
   *
   * Names which are not ones a palette may have are what is reported, all of
   * them, whatever else is wrong; and otherwise the first member in key order
   * with something wrong. `checkPalette()` in the system Flan module `core:tty`
   * reports the same for the same record.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {Palette} The palette.
   * @throws {FlanArgError} Thrown if the value is not a well-formed
   *   palette record.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FlanArgError.mustBeOfClasses('palette', ['Record']);
    }

    const unknown = BaseFabricValue.keysNotTakenElseNull(value.keys(),
      (key) => (key === Palette.DEFAULT_KEY) || SpanKind.isName(key));

    if (unknown !== null) {
      throw FlanArgError.unknownSpanKind(unknown);
    }

    const entries = new Map();

    for (const [key, member] of value.entries()) {
      entries.set(key, (member.typeName === 'null')
        ? null
        : Palette.styleFromValue(member));
    }

    return new Palette(entries);
  }

  /**
   * Makes a style from a style record value, as a palette record's member
   * is: optional `bold` and `dim` (booleans), `color`, and `background`
   * (each as {@link Color.fromValue} takes it), any of which may be `null`
   * to explicitly unset it. Keys which are none of these are what is reported,
   * all of them, whatever is wrong with the value of another.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {Style} The style.
   * @throws {FlanArgError} Thrown if the value is not a well-formed
   *   style record.
   */
  static styleFromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FlanArgError.mustBeOfClasses('style', ['Record', 'Null']);
    }

    const unknown = BaseFabricValue.keysNotTakenElseNull(value.keys(),
      (key) => Style.PROPERTIES.includes(key));

    if (unknown !== null) {
      throw FlanArgError.unknownOption('style', unknown);
    }

    const parts = {};

    for (const [key, member] of value.entries()) {
      switch (key) {
        case 'bold':
        case 'dim': {
          if (member.typeName === 'null') {
            parts[key] = null;
          } else if (member.typeName !== 'boolean') {
            throw FlanArgError.mustBeOfClasses(key, ['Boolean', 'Null']);
          } else {
            parts[key] = member.value;
          }
          break;
        }

        default: {
          // `color` or `background`, the only others.
          parts[key] = (member.typeName === 'null')
            ? null
            : Color.fromValue(member);
        }
      }
    }

    return new Style(parts);
  }

  static {
    Object.freeze(this);
  }
}
