import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';
import { SpanKind } from '#x/SpanKind';
import { Style } from '#x/Style';

/**
 * A mapping from span kinds to styles. A kind the mapping leaves out, or maps
 * to `null`, is unstyled; {@link SpanKind.WHITESPACE} is always unstyled. The
 * two are told apart only by {@link Palette#withOverrides}: a kind an
 * override palette leaves out keeps the base palette's style, while one it
 * maps to `null` becomes unstyled. There is no built-in palette: `fvi`
 * defines its default as a record in the language, read through
 * {@link Palette.fromValue} like a user's.
 */
export class Palette {
  /** @type {Map<SpanKind, ?Style>} The styles, by kind, for the kinds given. */
  #styles = new Map();

  /**
   * Constructs an instance.
   *
   * @param {Iterable<[SpanKind, ?Style]>} entries The kinds and their
   *   styles.
   */
  constructor(entries) {
    for (const [kind, style] of entries) {
      if (!(kind instanceof SpanKind)) {
        throw FabrivalArgumentError.mustBe('kind', 'SpanKind');
      } else if ((style !== null) && !(style instanceof Style)) {
        throw FabrivalArgumentError.mustBeOneOf('style', ['Style', 'null']);
      } else if ((kind === SpanKind.WHITESPACE) && (style !== null)) {
        throw FabrivalArgumentError.styledWhitespace();
      }

      this.#styles.set(kind, style);
    }

    Object.freeze(this);
  }

  /**
   * @returns {Array<[SpanKind, ?Style]>} The kinds given, with their
   * styles.
   */
  get entries() {
    return [...this.#styles.entries()];
  }

  /**
   * Gets the style for a kind.
   *
   * @param {SpanKind} kind The kind.
   * @returns {?Style} The style, or `null` if the kind is unstyled.
   */
  styleFor(kind) {
    if (!(kind instanceof SpanKind)) {
      throw FabrivalArgumentError.mustBe('kind', 'SpanKind');
    }

    return this.#styles.get(kind) ?? null;
  }

  /**
   * Makes a palette which is this one with another's entries laid over it:
   * every kind the other gives takes the other's style (`null` included),
   * and every kind it leaves out keeps this one's.
   *
   * @param {Palette} overrides The overriding palette.
   * @returns {Palette} The combined palette.
   */
  withOverrides(overrides) {
    if (!(overrides instanceof Palette)) {
      throw FabrivalArgumentError.mustBe('overrides', 'Palette');
    }

    return new Palette([...this.entries, ...overrides.entries]);
  }

  //
  // Static members
  //

  /**
   * Makes a palette from a record value in the language, as `fvi`'s
   * `--color-palette` option gives it: each key is a span kind name (not
   * `whitespace`), and each member is a style record with optional `bold`
   * and `dim` (booleans) and `color` (as {@link Color.fromValue} takes it);
   * an empty style record means unstyled. Kinds the record leaves out are
   * not given, so the result is an override for {@link Palette#withOverrides}.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {Palette} The palette.
   * @throws {FabrivalArgumentError} Thrown if the value is not a well-formed
   *   palette record.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('palette', 'record');
    }

    const entries = new Map();

    for (const [key, member] of value.entries()) {
      const kind = SpanKind.forName(key);

      if (kind === SpanKind.WHITESPACE) {
        throw FabrivalArgumentError.styledWhitespace();
      }

      entries.set(kind, Palette.#styleFromValue(member));
    }

    return new Palette(entries);
  }

  /**
   * Makes a style from a style record value.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {?Style} The style, or `null` for an empty record.
   */
  static #styleFromValue(value) {
    if (value.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('style', 'record');
    }

    const parts = {};

    for (const [key, member] of value.entries()) {
      switch (key) {
        case 'bold':
        case 'dim': {
          if (member.typeName !== 'boolean') {
            throw FabrivalArgumentError.mustBe(key, 'boolean');
          }
          parts[key] = member.value;
          break;
        }

        case 'color': {
          parts.color = Color.fromValue(member);
          break;
        }

        default: {
          throw FabrivalArgumentError.unknownOption('style', key);
        }
      }
    }

    const { bold = false, dim = false, color = null } = parts;

    return (!bold && !dim && (color === null)) ? null : new Style(parts);
  }

  static {
    Object.freeze(this);
  }
}
