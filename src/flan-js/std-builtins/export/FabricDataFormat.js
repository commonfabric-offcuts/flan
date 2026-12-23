import {
  BaseFabricValue, FabricBlob, FabricClass, FabricObject, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricForwarder, FabricInputStream, FabricOutputStream,
  FabricRewindableInputStream
} from '@this/std-core';
import { PrintFormat } from '@this/std-print';
import { Utf8 } from '@this/util';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/**
 * @typedef {{ parseNext: (source: Iterator<string>, path?: ?string,
 * options?: *) => { value: ?BaseFabricValue, length: number },
 * parseOne: (source: Iterator<string>, path?: ?string, options?: *) =>
 * BaseFabricValue }} StreamParser A parser of a value format, as a codec's
 * parser class supplies it: `parseOne()` parses all of the text as one value,
 * and `new parser(source, path, options)` parses a series of values with
 * `parseNext()`, `consumedLength`, and `rewindFloor`, locating syntax errors
 * from the given `origin` option.
 */

/**
 * A data format, per the manual's runtime chapter: an `object` of a class
 * under `DataFormat`, one of the formats a program reads values from an input
 * stream in, or writes them to an output stream in. A readable format has
 * `readToEnd` (and `reader` for formats that read a series), taking the stream
 * as its argument, and a writable format has `write`, likewise; a format lacks
 * the methods for a direction it does not go. The streams know no format: a
 * format reads through the streams' public methods (with a same-vat shortcut)
 * and writes through an output stream's interface.
 *
 * This class is abstract, and has what every format does, its name, which is
 * also its `iota`'s. There is a subclass for each set of methods. The formats
 * of `core:dataFormats` are shared by every vat (see `FabricDataFormats`), and
 * a `debugger`'s is of its own vat (see `FabricDebuggerFormat`).
 */
export class FabricDataFormat extends FabricObject {
  /**
   * Constructs an instance. Only subclasses may be instantiated.
   *
   * @param {FabricIota} iota The format's `iota`, which must have a name.
   */
  constructor(iota) {
    super(iota);

    if (new.target === FabricDataFormat) {
      throw FlanArgError.abstractClass('FabricDataFormat');
    } else if (iota.name === null) {
      throw FlanArgError.mustBe('iota', 'an `iota` with a name');
    }
  }

  //
  // Instance members
  //

  /** @returns {string} The format's name. */
  get formatName() {
    return /** @type {string} */ (this.name);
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
   * @throws {FlanArgError} Thrown here, always.
   */
  parseWhole(source_unused, path_unused) {
    throw FlanArgError.mustBe('format', 'a format which parses text');
  }

  /**
   * Applies the model method `get name`: the format's name.
   *
   * @returns {FabricSymbol} The name, as a `symbol`.
   */
  ['_model_get name']() {
    return new FabricSymbol(this.formatName);
  }

  /**
   * Does the work of one of this format's methods, as a program calls it:
   * a syntax error the work raises is given this format's name (see
   * `FlanSyntaxError.withFormat()`), so that a program which catches it
   * knows the format it is about.
   *
   * @template T
   * @param {() => T} work The work.
   * @returns {T} What the work gives.
   */
  _prot_inFormat(work) {
    try {
      return work();
    } catch (e) {
      throw (e instanceof FlanSyntaxError)
        ? FlanSyntaxError.withFormat(e, this.formatName)
        : e;
    }
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'DataFormat';

  /**
   * @type {FabricClass} The class over those of these objects, `DataFormat`,
   * sealed so only built-in classes may extend it.
   */
  static CLASS = FabricClass.define(
    'DataFormat', FabricClass.OBJECT, { sealed: true });

  /** @type {string} The import source which exports the data formats. */
  static SOURCE = 'core:dataFormats';

  /** @type {FabricRecord} No options, as an options record. */
  static #NO_OPTIONS = new FabricRecord([]);

  /**
   * @type {string} The designation of the text a `parse` parses, when the
   * call names none with the keyword argument `path`.
   */
  static #DEFAULT_PARSE_PATH = 'text';

  /**
   * @type {?(() => ?IotaFactory)} Provider of the current vat's `IotaFactory`
   * during evaluation (registered once by `@this/flan-exec`'s `Frames`).
   */
  static #iotaFactoryProvider = null;

  /**
   * Gets the current vat's `IotaFactory`, for constructing `FormatReader`
   * instances in the calling vat.
   *
   * @returns {IotaFactory} The factory.
   */
  static currentIotaFactory() {
    const factory = FabricDataFormat.#iotaFactoryProvider?.() ?? null;

    if (factory === null) {
      throw FlanArgError.mustBe('the evaluation', 'one of a vat');
    }

    return factory;
  }

  /**
   * Registers the provider that supplies the current vat's `IotaFactory`
   * during evaluation, as `@this/flan-exec`'s `Frames` does. It is registered
   * once.
   *
   * @param {() => ?IotaFactory} provider The provider.
   */
  static registerIotaFactory(provider) {
    if (typeof provider !== 'function') {
      throw FlanArgError.mustBe('provider', 'function');
    } else if (FabricDataFormat.#iotaFactoryProvider !== null) {
      throw FlanArgError.mustBe('provider', 'the only one registered');
    }

    FabricDataFormat.#iotaFactoryProvider = provider;
  }

  /**
   * Checks that a method argument is an input stream (or a `Forwarder`), as
   * `readToEnd` needs.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricInputStream|FabricForwarder} The stream or forwarder.
   * @throws {FlanRuntimeError} Thrown if it is neither.
   */
  static inputStreamArg(method, index, value) {
    BaseFabricValue.mustBeValue(value);

    if (!(value instanceof FabricInputStream)
        && !(value instanceof FabricForwarder)) {
      throw FabricDataFormat.#wrongClass(
        method, index, FabricInputStream.CLASS_NAME, value);
    }

    return value;
  }

  /**
   * Checks that a method argument is a `RewindableInputStream` (or a
   * `Forwarder`), as `reader` needs. A plain `InputStream` receives
   * `StreamNotRewindable`, naming both ways out.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricRewindableInputStream|FabricForwarder} The stream or
   *   forwarder.
   * @throws {FlanRuntimeError} Thrown if it is a plain `InputStream` or
   *   neither a `RewindableInputStream` nor a `Forwarder`.
   */
  static rewindableStreamArg(method, index, value) {
    BaseFabricValue.mustBeValue(value);

    if ((value instanceof FabricRewindableInputStream)
        || (value instanceof FabricForwarder)) {
      return value;
    } else if (value instanceof FabricInputStream) {
      throw FlanRuntimeError.streamNotRewindable();
    }

    throw FabricDataFormat.#wrongClass(
      method, index, FabricRewindableInputStream.CLASS_NAME, value);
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
   * @throws {FlanRuntimeError} Thrown if an argument is not as needed.
   * @throws {FlanSyntaxError} Thrown if a `blob` is not well-formed
   *   UTF-8.
   */
  static parseArgs(text, keywords) {
    const path = FabricDataFormat.parsePathOf(keywords);

    return { text: FabricDataFormat.parseTextOf(text, path), path };
  }

  /**
   * Gets the designation of the source of the text a format's `parse` parses,
   * from the method's keyword arguments (see {@link #parseArgs}).
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {string} The designation.
   * @throws {FlanRuntimeError} Thrown if `path` is not a `string`.
   */
  static parsePathOf(keywords) {
    const value = keywords?.get('path') ?? null;

    if (value === null) {
      return FabricDataFormat.#DEFAULT_PARSE_PATH;
    } else if (!(value instanceof FabricString)) {
      throw FlanRuntimeError.optionClass(
        'path', ['String'], value.className, 'keyword');
    }

    return value.value;
  }

  /**
   * Gets the text a format's `parse` parses, from its text argument (see
   * {@link #parseArgs}).
   *
   * @param {BaseFabricValue} text The text argument, a `string` or `blob`.
   * @param {string} path The designation of its source.
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the argument is neither.
   * @throws {FlanSyntaxError} Thrown if a `blob` is not well-formed UTF-8.
   */
  static parseTextOf(text, path) {
    BaseFabricValue.mustBeValue(text);

    if (text instanceof FabricString) {
      return text.value;
    } else if (text instanceof FabricBlob) {
      return Utf8.decode(text.value, path);
    }

    throw FlanRuntimeError.methodArgClass(
      'parse', 1, ['String', 'Blob'], text.className);
  }

  /**
   * Checks that a method argument is an output stream, as a format's `write`
   * needs.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricOutputStream} The stream.
   * @throws {FlanRuntimeError} Thrown if it is not one.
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
   * Makes the print format a value is written in, from a format's name and
   * the keyword arguments of the method which writes it (each format's
   * `write`, or `Debugger`'s `inspect` and `inspectTo`): with none, for the
   * `debug` form, the default one, `PrintFormat.DEFAULT`.
   *
   * @param {string} name The format's name, one of `PrintFormat.FORMATS`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments (see `BaseFabricValue.keywordArgsOf()`), or `null` for
   *   none.
   * @returns {PrintFormat} The print format.
   * @throws {FlanRuntimeError} Thrown if a keyword argument is not as
   *   needed.
   */
  static printFormatOf(name, keywords) {
    const options = FabricDataFormat.keywordsRecord(keywords);

    return ((options === null) && (name === PrintFormat.DEBUG))
      ? PrintFormat.DEFAULT
      : PrintFormat.fromOptions(
        options ?? FabricDataFormat.#NO_OPTIONS, name, 'keyword');
  }

  /**
   * Writes a value to an output stream in a format, as each format's `write`
   * does: checks the arguments, makes the print format from the options and
   * the format's name ({@link FabricDataFormat.printFormatOf}), and writes
   * through the stream's internal writing interface.
   *
   * @param {string} name The format's name, one of `PrintFormat.FORMATS`.
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments (see `BaseFabricValue.keywordArgsOf()`), or `null` for
   *   none.
   * @returns {null} `void`.
   * @throws {FlanRuntimeError} Thrown if an argument is not as needed,
   *   the stream is closed, or the value cannot be written in the format.
   */
  static writeTo(name, stream, value, keywords) {
    const output = FabricDataFormat.outputStreamArg('write', 1, stream);

    BaseFabricValue.mustBeValue(value);

    output.writeValue(value, FabricDataFormat.printFormatOf(name, keywords));

    return null;
  }

  /**
   * Gets a method's keyword arguments as the record of options the option
   * readers (`PrintFormat`, `PrintTextStyle`) take, each key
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
   * Runs a function with the given `IotaFactory` as the current one, for a unit
   * test of a method which makes a `FormatReader` with no program being
   * evaluated. Restores the provider when the function returns or throws.
   *
   * @param {IotaFactory} iotaFactory The factory in effect while the function
   *   runs.
   * @param {() => *} fn The function.
   * @returns {*} What the function returns.
   */
  static _testing_withIotaFactory(iotaFactory, fn) {
    const saved = FabricDataFormat.#iotaFactoryProvider;

    FabricDataFormat.#iotaFactoryProvider = () => iotaFactory;

    try {
      return fn();
    } finally {
      FabricDataFormat.#iotaFactoryProvider = saved;
    }
  }

  /**
   * Makes the error for a method argument of the wrong class.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {string} className The name of the class it must be of.
   * @param {BaseFabricValue} value The argument.
   * @returns {FlanRuntimeError} The error.
   */
  static #wrongClass(method, index, className, value) {
    return FlanRuntimeError.methodArgClass(
      method, index, className, value.className);
  }

  static {
    Object.freeze(this);
  }
}
