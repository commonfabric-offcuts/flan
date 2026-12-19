import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser, JsoncParser } from '@this/codec-json';
import { FabricRecord } from '@this/data-model';
import { PrintFormat } from '@this/std-print';

import { DebugDataFormat } from '#p/DebugDataFormat';
import { FlanCodeDataFormat } from '#p/FlanCodeDataFormat';
import { StringDataFormat } from '#p/StringDataFormat';
import { ValueDataFormat } from '#p/ValueDataFormat';
import { FabricDataFormat } from '#x/FabricDataFormat';

/**
 * The data formats (see {@link FabricDataFormat}), by name: what the import
 * source `core:dataFormats` holds ({@link FabricDataFormats.RECORD}), and how
 * tools that read and write outside a program find the format an option
 * names ({@link FabricDataFormats.forNameElseNull}). The formats are shared
 * by every vat.
 */
export class FabricDataFormats {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {DebugDataFormat} The `debug` form, write-only. */
  static #DEBUG = new DebugDataFormat();

  /** @type {FlanCodeDataFormat} Flan code, read as its AST. */
  static #FLAN_CODE = new FlanCodeDataFormat();

  /** @type {ValueDataFormat} FVAL1. */
  static #FVAL1 = new ValueDataFormat(PrintFormat.FVAL1, Fval1Parser);

  /** @type {ValueDataFormat} FVJ1. */
  static #FVJ1 = new ValueDataFormat(PrintFormat.FVJ1, Fvj1Parser);

  /** @type {ValueDataFormat} JSON. */
  static #JSON = new ValueDataFormat(PrintFormat.JSON, JsonParser);

  /** @type {ValueDataFormat} JSON with comments. */
  static #JSONC = new ValueDataFormat(PrintFormat.JSONC, JsoncParser);

  /** @type {StringDataFormat} `string`: text, as strings. */
  static #STRING = new StringDataFormat();

  /** @type {ReadonlyArray<FabricDataFormat>} The formats, in name order. */
  static #FORMATS = Object.freeze([
    FabricDataFormats.#DEBUG, FabricDataFormats.#FLAN_CODE,
    FabricDataFormats.#FVAL1, FabricDataFormats.#FVJ1,
    FabricDataFormats.#JSON, FabricDataFormats.#JSONC,
    FabricDataFormats.#STRING
  ]);

  /**
   * @type {FabricRecord} The formats, by name, in name order: what
   * `core:dataFormats` holds.
   */
  static RECORD = new FabricRecord(
    FabricDataFormats.#FORMATS.map((f) => [f.formatName, f]));

  /**
   * Gets a format by name, as tools that read and write outside a program
   * (`fvi`'s input and results) find the format an option names.
   *
   * @param {string} name The format's name, as a symbol's string.
   * @returns {?FabricDataFormat} The format, or `null` if there is none of
   *   that name.
   */
  static forNameElseNull(name) {
    return FabricDataFormats.#FORMATS.find((f) => f.formatName === name)
      ?? null;
  }

  static {
    Object.freeze(this);
  }
}
