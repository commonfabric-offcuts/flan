import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { PrintFormat } from '@this/std-print';

/**
 * How a data format's `read` reads a value, as its options record says,
 * with the format the data format is: the format (the formats of `fvi`'s
 * `--read-format`); whether the
 * value is the whole rest of the input (`toEnd`, as `fvi`'s `whole-file`
 * variant reads a whole input); and for the format `string` read a string at
 * a time, how the input splits into strings (its split variants). Instances
 * are immutable.
 */
export class ReadOptions {
  /** @type {string} The format, one of {@link ReadOptions.FORMATS}. */
  #format;

  /**
   * @type {?string} For `string`, how the input splits, one of {@link
   * ReadOptions.SPLITS}; otherwise `null`.
   */
  #split;

  /**
   * @type {boolean} Whether the value is the whole rest of the input (else
   * the next of a series).
   */
  #toEnd;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link ReadOptions.FORMATS}.
   * @param {?string} [split] For `string` without `toEnd`, how the input
   *   splits, one of {@link ReadOptions.SPLITS}, or `null` for the default;
   *   otherwise `null`.
   * @param {boolean} [toEnd] Whether the value is the whole rest of the
   *   input.
   */
  constructor(format, split = null, toEnd = false) {
    if (!ReadOptions.FORMATS.includes(format)) {
      throw FabrivalArgumentError.mustBeOneOf('format', ReadOptions.FORMATS);
    } else if (typeof toEnd !== 'boolean') {
      throw FabrivalArgumentError.mustBe('toEnd', 'boolean');
    }

    if ((format === ReadOptions.STRING) && !toEnd) {
      split ??= ReadOptions.NEWLINE_SEPARATED;

      if (!ReadOptions.SPLITS.includes(split)) {
        throw FabrivalArgumentError.mustBeOneOf('split', ReadOptions.SPLITS);
      }
    } else if (split !== null) {
      throw FabrivalArgumentError.mustBe('split', 'null');
    }

    this.#format = format;
    this.#split  = split;
    this.#toEnd  = toEnd;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The format. */
  get format() {
    return this.#format;
  }

  /** @returns {boolean} Whether the format is `string`. */
  get isString() {
    return this.#format === ReadOptions.STRING;
  }

  /**
   * @returns {boolean} For `string`, whether the strings split at newlines
   * (and not at nulls).
   */
  get newline() {
    return this.#split?.startsWith('newline') ?? false;
  }

  /** @returns {?string} For `string`, how the input splits; else `null`. */
  get split() {
    return this.#split;
  }

  /**
   * @returns {boolean} For `string`, whether each string ends with its
   * terminator and includes it (and is not what lies between separators).
   */
  get terminated() {
    return this.#split?.endsWith('Terminated') ?? false;
  }

  /**
   * @returns {boolean} Whether the value is the whole rest of the input.
   */
  get toEnd() {
    return this.#toEnd;
  }

  //
  // Static members
  //

  /** @type {string} The format FVAL1. */
  static FVAL1 = 'fval1';

  /** @type {string} The format FVJ1. */
  static FVJ1 = 'fvj1';

  /** @type {string} The format JSON. */
  static JSON = 'json';

  /** @type {string} The format JSON with comments. */
  static JSONC = 'jsonc';

  /** @type {string} The format `string`: text, as strings. */
  static STRING = 'string';

  /** @type {ReadonlyArray<string>} The formats. */
  static FORMATS = Object.freeze([
    ReadOptions.FVAL1, ReadOptions.FVJ1, ReadOptions.JSON, ReadOptions.JSONC,
    ReadOptions.STRING
  ]);

  /** @type {string} Strings between newlines. */
  static NEWLINE_SEPARATED = 'newlineSeparated';

  /** @type {string} Strings each ending with a newline. */
  static NEWLINE_TERMINATED = 'newlineTerminated';

  /** @type {string} Strings between nulls. */
  static NULL_SEPARATED = 'nullSeparated';

  /** @type {string} Strings each ending with a null. */
  static NULL_TERMINATED = 'nullTerminated';

  /** @type {ReadonlyArray<string>} The ways `string` input splits. */
  static SPLITS = Object.freeze([
    ReadOptions.NEWLINE_SEPARATED, ReadOptions.NEWLINE_TERMINATED,
    ReadOptions.NULL_SEPARATED, ReadOptions.NULL_TERMINATED
  ]);

  /** @type {string} The key of the option `split`. */
  static KEY_SPLIT = 'split';

  /** @type {string} The key of the option `toEnd`. */
  static KEY_TO_END = 'toEnd';

  /** @type {string} What the options are of, for their errors. */
  static #SUBJECT = 'read';

  /** @type {ReadOptions} What no options mean: FVAL1. */
  static DEFAULT = new ReadOptions(ReadOptions.FVAL1);

  /**
   * Gets the instance an options record describes, for a read in a given
   * format (which the data format whose `read` was called supplies; the
   * options do not name it). Its keys, all optional, are `toEnd` (a
   * `boolean`; `false` with no such key); and, with the format `string` and
   * not `toEnd` only, `split` (a symbol naming one of
   * {@link ReadOptions.SPLITS}; `newlineSeparated` with no such key).
   *
   * @param {?BaseFabricValue} options The options, a `record`, or `null`
   *   for none.
   * @param {string} format The format, one of {@link ReadOptions.FORMATS}.
   * @param {string} [subject] What the options are of, for errors (see
   *   `FabrivalRuntimeError.printOptionType()`): `read` (the default), or
   *   `keyword` for a data format's `read()`'s keyword arguments.
   * @returns {ReadOptions} The instance.
   * @throws {FabrivalRuntimeError} Thrown if the options are not as
   *   described.
   */
  static fromOptions(options, format, subject = ReadOptions.#SUBJECT) {
    if (options === null) {
      return (format === ReadOptions.FVAL1)
        ? ReadOptions.DEFAULT
        : new ReadOptions(format);
    }

    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('options', 'record value');
    }

    let   split   = null;
    let   toEnd   = false;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      switch (key) {
        case ReadOptions.KEY_SPLIT: {
          split = PrintFormat.symbolOption(key, value, subject);

          if (!ReadOptions.SPLITS.includes(split)) {
            throw FabrivalRuntimeError.unknownReadSplit(split);
          }

          break;
        }

        case ReadOptions.KEY_TO_END: {
          if (value.typeName !== 'boolean') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['boolean'], value.typeName, subject);
          }

          toEnd = value.value;

          break;
        }

        default: {
          throw FabrivalRuntimeError.unknownPrintOption(key, subject);
        }
      }
    }

    if ((split !== null) && (format !== ReadOptions.STRING)) {
      throw FabrivalRuntimeError.printOptionNotForFormat(
        ReadOptions.KEY_SPLIT, format, subject);
    } else if ((split !== null) && toEnd) {
      throw FabrivalRuntimeError.printOptionWithOption(
        ReadOptions.KEY_SPLIT, `${ReadOptions.KEY_TO_END}: true`, subject);
    }

    return ((format === ReadOptions.FVAL1) && (split === null) && !toEnd)
      ? ReadOptions.DEFAULT
      : new ReadOptions(format, split, toEnd);
  }

  static {
    Object.freeze(this);
  }
}
