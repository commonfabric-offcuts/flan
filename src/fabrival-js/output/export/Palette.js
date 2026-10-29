import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';
import { SpanKind } from '#x/SpanKind';
import { Style } from '#x/Style';

/**
 * A mapping from names to styles, the names being span kind names and
 * `default`. A kind takes its own entry's style if it has one, else the
 * `default` entry's, else none; an entry mapped to `null` is unstyled. There
 * is no built-in palette: `fvi` defines its defaults as records in the
 * language, read through {@link Palette.fromValue} like a user's.
 */
export class Palette {
  /** @type {Map<string, ?Style>} The styles, by name, for the names given. */
  #styles = new Map();

  /**
   * Constructs an instance.
   *
   * @param {Iterable<[string, ?Style]>} entries The names and their styles.
   *   A name is a span kind name or {@link Palette.DEFAULT_KEY}.
   */
  constructor(entries) {
    for (const [name, style] of entries) {
      if (typeof name !== 'string') {
        throw FabrivalArgumentError.mustBe('name', 'string');
      } else if ((style !== null) && !(style instanceof Style)) {
        throw FabrivalArgumentError.mustBeOneOf('style', ['Style', 'null']);
      } else if (name !== Palette.DEFAULT_KEY) {
        SpanKind.forName(name);
      }

      this.#styles.set(name, style);
    }

    Object.freeze(this);
  }

  /**
   * @returns {Array<[string, ?Style]>} The names given, with their styles.
   */
  get entries() {
    return [...this.#styles.entries()];
  }

  /**
   * Gets the style for a kind: its own entry's if it has one, else the
   * `default` entry's, else `null`.
   *
   * @param {SpanKind} kind The kind.
   * @returns {?Style} The style, or `null` if the kind is unstyled.
   */
  styleFor(kind) {
    if (!(kind instanceof SpanKind)) {
      throw FabrivalArgumentError.mustBe('kind', 'SpanKind');
    }

    const own = this.#styles.get(kind.name);

    return (own !== undefined)
      ? own
      : (this.#styles.get(Palette.DEFAULT_KEY) ?? null);
  }

  /**
   * Makes a palette which is this one with another's entries laid over it:
   * every name the other gives takes the other's style (`null` included),
   * and every name it leaves out keeps this one's.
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
   * @type {string} The palette record key which gives the default style, the
   * style for every kind the record does not name.
   */
  static DEFAULT_KEY = 'default';

  /**
   * Makes a palette from a record value in the language, as `fvi`'s
   * `--tty-color-palette` option gives it: each key is a span kind name or
   * `default`, and each member is a style record with optional `bold` and
   * `dim` (booleans), `color`, and `background` (each as
   * {@link Color.fromValue} takes it); an empty style record means unstyled.
   * Names the record leaves out are not given, so the result is an override
   * for {@link Palette#withOverrides}.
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
      entries.set(key, Palette.#styleFromValue(member));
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

        case 'color':
        case 'background': {
          parts[key] = Color.fromValue(member);
          break;
        }

        default: {
          throw FabrivalArgumentError.unknownOption('style', key);
        }
      }
    }

    return (Object.keys(parts).length === 0) ? null : new Style(parts);
  }

  static {
    Object.freeze(this);
  }
}
