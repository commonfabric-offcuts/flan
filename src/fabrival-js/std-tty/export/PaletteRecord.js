import { BaseFabricValue, FabricRecord } from '@this/data-model';
import { FabrivalArgError } from '@this/error';

import { DepthColor } from '#x/DepthColor';
import { Palette } from '#x/Palette';

/**
 * Operations on depth-aware palette records, the form the default palettes
 * (`DefaultPalette`) and `fvi`'s `paletteOverrides` take: a palette
 * record (as {@link Palette.fromValue} reads one) whose colors may each be
 * given per depth ({@link DepthColor}). These are what `core.tty` offers a
 * program, and what a palette chooser does before handing a palette, with
 * each color resolved to one ({@link DepthColor.resolvePalette}), to a
 * data format's `write()`.
 */
export class PaletteRecord {
  //
  // Static members
  //

  /**
   * Checks that a value is a well-formed depth-aware palette record: a
   * record which, with its colors resolved at any depth, is a palette
   * record. (Resolving at one depth finds whatever is wrong at any, since
   * every color is read whole at each.)
   *
   * @param {BaseFabricValue} value The value.
   * @returns {BaseFabricValue} `value`, if it is well-formed.
   * @throws {FabrivalArgError} Thrown if it is not.
   */
  static check(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FabrivalArgError.mustBe('palette', 'record');
    }

    Palette.fromValue(DepthColor.resolvePalette(value, DepthColor.DEPTH_RGB));

    return value;
  }

  /**
   * Lays one depth-aware palette record over another, name by name and
   * property by property, as {@link Palette#withOverrides} lays one palette
   * over another: a name the overriding record gives as `null` has no entry
   * in the result; a style record it gives is laid over the base's entry of
   * the same name (or over the empty style, where the base has none or
   * gives the name as `null`), each property it gives replacing the base's,
   * each it gives as `null` removed, and each it leaves out kept; and every
   * name it leaves out keeps the base's entry. A color is taken whole,
   * whether one color or one per depth, so laying over and then resolving
   * colors for a depth gives what resolving each and then laying over
   * would. Neither record is checked here (see {@link PaletteRecord.check}).
   *
   * @param {BaseFabricValue} base The base palette record.
   * @param {BaseFabricValue} overrides The overriding palette record.
   * @returns {FabricRecord} The combined palette record.
   */
  static overlay(base, overrides) {
    const entries = new Map(PaletteRecord.#entriesOf(base));

    for (const [name, style] of PaletteRecord.#entriesOf(overrides)) {
      if (style.typeName === 'null') {
        entries.delete(name);
        continue;
      }

      const under      = entries.get(name);
      const properties = new Map(
        ((under !== undefined) && (under.typeName === 'record'))
          ? PaletteRecord.#entriesOf(under)
          : []);

      for (const [property, value] of PaletteRecord.#entriesOf(style)) {
        if (value.typeName === 'null') {
          properties.delete(property);
        } else {
          properties.set(property, value);
        }
      }

      entries.set(name, new FabricRecord([...properties]));
    }

    return new FabricRecord([...entries]);
  }

  /**
   * Gets the entries of a record value.
   *
   * @param {BaseFabricValue} record The record.
   * @returns {Array<[string, BaseFabricValue]>} Its entries.
   */
  static #entriesOf(record) {
    const entries = /** @type {Iterable<[string, BaseFabricValue]>} */ (
      /** @type {*} */ (record).entries());

    return [...entries];
  }

  static {
    Object.freeze(this);
  }
}
