import {
  BaseFabricValue, FabricBlob, FabricInstance, FabricObject, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';
import { PrintFormat } from '@this/std-print';
import { Utf8Decoder } from '@this/util';

import { FabricInputStream } from '#x/FabricInputStream';
import { FabricOutputStream } from '#x/FabricOutputStream';

/** @typedef {import('@this/error').FabrivalSyntaxError} FabrivalSyntaxError */
/** @typedef {import('#x/FabricInputStream').StreamParser} StreamParser */

/**
 * A data format, per the manual's runtime chapter: one of the formats a
 * program reads values from an input stream in, or writes them to an
 * output stream in, as `core.dataFormats` has them by name. A format reads
 * with its method `read`, which takes the stream as its argument, if it can
 * be read, and writes with its method `write`, likewise, if it can be
 * written; a format lacks the method for a direction it does not go. The
 * streams know no format: a format reads and writes through their internal
 * interfaces.
 *
 * Like `core`, a format is a runtime value, not a type of its own: an
 * `instance` tagged {@link FabricDataFormat.TAG}, whose payload is the
 * record `{ name: <its name> }`, with no `iota`. This class is the base of
 * the formats' classes, which `FabricDataFormats` makes one instance of
 * each of, shared by every vat.
 */
export class FabricDataFormat extends FabricInstance {
  /** @type {string} The format's name. */
  #name;

  /**
   * Constructs an instance. Only subclasses may be instantiated.
   *
   * @param {string} name The format's name, as a symbol's string.
   */
  constructor(name) {
    if (new.target === FabricDataFormat) {
      throw FabrivalArgError.mustBe('class', 'a subclass');
    }

    super(FabricDataFormat.TAG,
      new FabricRecord([['name', new FabricSymbol(name)]]));

    this.#name = name;
  }

  //
  // Instance members
  //

  /** @returns {string} The format's name. */
  get formatName() {
    return this.#name;
  }

  /**
   * @returns {?StreamParser} The parser of a value format, which reads its
   * values, as tools that read outside a program (`fvi`'s input) use it;
   * `null` for a format which is not one. This base class gives `null`.
   */
  get parser() {
    return null;
  }

  /**
   * Parses a whole text as exactly one value of the format, as a tool reads
   * a whole input outside a program (`fvi`'s `whole-file` read). This base
   * class has no such reading, and throws; a format which reads values as
   * text overrides it.
   *
   * @param {string|Iterator<string>} source_unused The text, or an
   *   iterator of chunks delivering it.
   * @param {?string} path_unused The designation of the source, for error
   *   locations; `null` if it has none.
   * @abstract
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalArgError} Thrown here, always.
   */
  parseWhole(source_unused, path_unused) {
    throw FabrivalArgError.mustBe('format', 'a format which parses text');
  }

  //
  // Static members
  //

  /**
   * @type {FabricSymbol} The tag, `@core.DataFormat`: in the `core.`
   * namespace, with no version, since it is not for interchange.
   */
  static TAG = new FabricSymbol('core.DataFormat');

  /** @type {FabricRecord} No options, as an options record. */
  static #NO_OPTIONS = new FabricRecord([]);

  /**
   * @type {string} The designation of the text a `parse` parses, when the
   * call names none with the keyword argument `path`.
   */
  static #DEFAULT_PARSE_PATH = 'text';

  /**
   * Checks that a method argument is an input stream, as a format's `read`
   * needs.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricInputStream} The stream.
   * @throws {FabrivalRuntimeError} Thrown if it is not one.
   */
  static inputStreamArg(method, index, value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricInputStream)) {
      throw FabricDataFormat.#wrongClass(
        method, index, FabricInputStream.CLASS_NAME, value);
    }

    return value;
  }

  /**
   * Gets the text a format's `parse` parses, and the designation of its
   * source, from the method's arguments: the text is a `string` as it is,
   * or a `blob` decoded as UTF-8 (an invalid sequence being a syntax error
   * located in it, as a stream's is); the designation is the keyword
   * argument `path`, a `string`, or with no such keyword, `text`. A syntax
   * error in the text is located in it, under that designation, as one in a
   * stream's input is under the stream's name.
   *
   * @param {BaseFabricValue} text The text argument, a `string` or `blob`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments (see `BaseFabricValue.keywordArgsOf()`), or `null` for
   *   none.
   * @returns {{ text: string, path: string }} The text and its designation.
   * @throws {FabrivalRuntimeError} Thrown if an argument is not as needed.
   * @throws {FabrivalSyntaxError} Thrown if a `blob` is not well-formed
   *   UTF-8.
   */
  static parseArgs(text, keywords) {
    BaseFabricValue.mustBeValue(text);

    const pathValue = keywords?.get('path') ?? null;

    if ((pathValue !== null) && !(pathValue instanceof FabricString)) {
      throw FabrivalRuntimeError.optionType(
        'path', ['string'], pathValue.typeName, 'keyword');
    }

    const path = (pathValue === null)
      ? FabricDataFormat.#DEFAULT_PARSE_PATH
      : pathValue.value;

    if (text instanceof FabricString) {
      return { text: text.value, path };
    } else if (text instanceof FabricBlob) {
      const decoder = new Utf8Decoder(path);

      return { text: decoder.decode(text.value) + decoder.finish(), path };
    }

    throw FabrivalRuntimeError.methodArgType(
      'parse', 1, ['string', 'blob'], text.typeName);
  }

  /**
   * Checks that a method argument is an output stream, as a format's `write`
   * needs.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricOutputStream} The stream.
   * @throws {FabrivalRuntimeError} Thrown if it is not one.
   */
  static outputStreamArg(method, index, value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricOutputStream)) {
      throw FabricDataFormat.#wrongClass(
        method, index, FabricOutputStream.CLASS_NAME, value);
    }

    return value;
  }

  /**
   * Writes a value to an output stream in a format, as each format's `write`
   * does: checks the arguments, makes the print format from the options and
   * the format's name, and writes through the stream's internal writing
   * interface.
   *
   * @param {string} name The format's name, one of `PrintFormat.FORMATS`.
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments (see `BaseFabricValue.keywordArgsOf()`), or `null` for
   *   none.
   * @returns {null} `void`.
   * @throws {FabrivalRuntimeError} Thrown if an argument is not as needed,
   *   the stream is closed, or the value cannot be written in the format.
   */
  static writeTo(name, stream, value, keywords) {
    const output = FabricDataFormat.outputStreamArg('write', 1, stream);

    BaseFabricValue.mustBeValue(value);

    const options = FabricDataFormat.keywordsRecord(keywords);
    const format  = ((options === null) && (name === PrintFormat.DEBUG))
      ? PrintFormat.DEFAULT
      : PrintFormat.fromOptions(
        options ?? FabricDataFormat.#NO_OPTIONS, name, 'keyword');

    output.writeValue(value, format);

    return null;
  }

  /**
   * Gets a method's keyword arguments as the record of options the option
   * readers (`ReadOptions`, `PrintFormat`, `PrintTextStyle`) take, each key
   * a keyword, with its value; or `null` for none. The runtime has already
   * checked the keywords against those the method declares (see
   * `BaseFabricValue._prot_keywordArgs()`).
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricRecord} The record, or `null` if there are none.
   */
  static keywordsRecord(keywords) {
    return ((keywords === null) || (keywords.size === 0))
      ? null
      : new FabricRecord([...keywords]);
  }

  /**
   * Makes the error for a method argument of the wrong class.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {string} className The name of the class it must be of.
   * @param {BaseFabricValue} value The argument.
   * @returns {FabrivalRuntimeError} The error.
   */
  static #wrongClass(method, index, className, value) {
    const actualClass =
      (value instanceof FabricObject) ? value.className : null;

    return FabrivalRuntimeError.methodArgClass(
      method, index, className, value.typeName, actualClass);
  }

  static {
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
