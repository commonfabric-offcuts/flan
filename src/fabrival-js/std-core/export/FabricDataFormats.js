import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser, JsoncParser } from '@this/codec-json';
import { FabricInstance, FabricRecord, FabricSymbol } from '@this/data-model';

import { DebugDataFormat } from '#p/DebugDataFormat';
import { FlanCodeDataFormat } from '#p/FlanCodeDataFormat';
import { ReadOptions } from '#p/ReadOptions';
import { StringDataFormat } from '#p/StringDataFormat';
import { ValueDataFormat } from '#p/ValueDataFormat';
import { FabricDataFormat } from '#x/FabricDataFormat';

/**
 * The runtime library's `core.dataFormats`: the data formats (see
 * {@link FabricDataFormat}), by name. It is an `instance` tagged
 * {@link FabricDataFormats.TAG}, in the `core.` namespace, whose payload is
 * a record of the formats by name; the getter call of each name
 * (`core.dataFormats.fval1` and so on) is a shortcut to that payload field.
 * Like `core`, it is a runtime value, not a type of its own: data, with no
 * `iota`. The one instance, {@link FabricDataFormats.INSTANCE}, is shared by
 * every vat.
 */
export class FabricDataFormats extends FabricInstance {
  /**
   * Constructs the instance. Only {@link FabricDataFormats.INSTANCE} is made.
   */
  constructor() {
    super(FabricDataFormats.TAG, new FabricRecord(
      FabricDataFormats.#FORMATS.map((f) => [f.formatName, f])));
  }

  //
  // Instance members
  //

  /** @returns {FabricDataFormat} The model method `get debug`. */
  ['_model_get debug']() {
    return FabricDataFormats.#DEBUG;
  }

  /** @returns {FabricDataFormat} The model method `get flanCode`. */
  ['_model_get flanCode']() {
    return FabricDataFormats.#FLAN_CODE;
  }

  /** @returns {FabricDataFormat} The model method `get fval1`. */
  ['_model_get fval1']() {
    return FabricDataFormats.#FVAL1;
  }

  /** @returns {FabricDataFormat} The model method `get fvj1`. */
  ['_model_get fvj1']() {
    return FabricDataFormats.#FVJ1;
  }

  /** @returns {FabricDataFormat} The model method `get json`. */
  ['_model_get json']() {
    return FabricDataFormats.#JSON;
  }

  /** @returns {FabricDataFormat} The model method `get jsonc`. */
  ['_model_get jsonc']() {
    return FabricDataFormats.#JSONC;
  }

  /** @returns {FabricDataFormat} The model method `get string`. */
  ['_model_get string']() {
    return FabricDataFormats.#STRING;
  }

  //
  // Static members
  //

  /** @type {DebugDataFormat} The `debug` form, write-only. */
  static #DEBUG = new DebugDataFormat();

  /** @type {FlanCodeDataFormat} Flan code, read as its AST. */
  static #FLAN_CODE = new FlanCodeDataFormat();

  /** @type {ValueDataFormat} FVAL1. */
  static #FVAL1 = new ValueDataFormat(ReadOptions.FVAL1, Fval1Parser);

  /** @type {ValueDataFormat} FVJ1. */
  static #FVJ1 = new ValueDataFormat(ReadOptions.FVJ1, Fvj1Parser);

  /** @type {ValueDataFormat} JSON. */
  static #JSON = new ValueDataFormat(ReadOptions.JSON, JsonParser);

  /** @type {ValueDataFormat} JSON with comments. */
  static #JSONC = new ValueDataFormat(ReadOptions.JSONC, JsoncParser);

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
   * @type {FabricSymbol} The tag, `@core.DataFormats`: in the `core.`
   * namespace, with no version, since it is not for interchange.
   */
  static TAG = new FabricSymbol('core.DataFormats');

  /** @type {FabricDataFormats} The one instance. */
  static INSTANCE = new FabricDataFormats();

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
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
