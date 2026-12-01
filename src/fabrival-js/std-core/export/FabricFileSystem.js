import {
  BaseFabricValue, FabricClass, FabricObject, FabricString
} from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalError, FabrivalRuntimeError
} from '@this/error';
import { TextPrintSink } from '@this/std-print';

import { FabricInputStream } from '#x/FabricInputStream';
import { FabricOutputStream } from '#x/FabricOutputStream';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#x/FabricInputStream').ByteSource} ByteSource */

/**
 * @typedef {{ write: (text: string) => void,
 * writeBytes?: (bytes: Uint8Array) => void, close: () => void }}
 * FileOutput A file open to write, as a host's `openOutput()` gives one:
 * `write()` writes text as UTF-8, `writeBytes()` (if there is one) writes
 * bytes as they are, and `close()` closes the file.
 */

/**
 * @typedef {{ openSource: (path: string) => (ByteSource
 * & { close?: () => void }), openOutput: (path: string, append: boolean)
 * => FileOutput }} FileOpener What a file system opens files with, which
 * whatever makes it supplies (a host's: a tool's `openSource()` and
 * `openOutput()` are these). Each opens the file at a path, as the host
 * resolves it: `openSource()` to read, `openOutput()` to write, emptying
 * the file first or, with `append`, adding to its end, and creating it if
 * it is not there. A file which cannot be opened is a thrown error: a
 * `FabrivalError` as it is, or an error whose `code` is the host's error
 * code (such as `ENOENT`).
 */

/**
 * The file system, per the manual's runtime chapter: an `object` of class
 * `FileSystem`, through which a program opens files, by path, to read or to
 * write, each one an input or output stream. It is a capability the host
 * hands a program, as it hands it `stdin` and `stdout`: a program which is
 * not given one cannot open files. Where the files are, and how a path is
 * resolved, is the host's, through the file opener it supplies.
 *
 * Each stream it opens is new, with the next `iota` of its vat, named by the
 * path it was opened with. It keeps those streams, so that the host can
 * close every one still open when the program ends ({@link #closeAll}).
 */
export class FabricFileSystem extends FabricObject {
  /** @type {IotaFactory} The maker of the vat's `iota`s. */
  #iotaFactory;

  /** @type {FileOpener} How files are opened. */
  #opener;

  /**
   * @type {Array<FabricInputStream|FabricOutputStream>} The streams opened
   * here, which {@link #closeAll} closes.
   */
  #opened = [];

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The file system's `iota`.
   * @param {IotaFactory} iotaFactory The maker of the vat's `iota`s, which
   *   the streams it opens get theirs from.
   * @param {FileOpener} opener How files are opened.
   */
  constructor(iota, iotaFactory, opener) {
    super(iota);

    if ((typeof opener?.openSource !== 'function')
        || (typeof opener?.openOutput !== 'function')) {
      throw FabrivalArgumentError.mustBe('opener', 'FileOpener');
    }

    this.#iotaFactory = iotaFactory;
    this.#opener      = opener;
  }

  //
  // Instance members
  //

  /**
   * Closes every stream opened here which is still open, as the host does
   * when a program ends.
   */
  closeAll() {
    const opened = this.#opened;

    this.#opened = [];

    for (const stream of opened) {
      stream.close();
    }
  }

  /**
   * Applies the model method `openRead`: opens a file to read.
   *
   * @param {BaseFabricValue} path The path, a `string` value.
   * @returns {FabricInputStream} The stream.
   * @throws {FabrivalRuntimeError} Thrown if the path is not a string, or if
   *   the file cannot be opened (``Cannot open file: <code>.``).
   */
  _model_openRead(path) {
    const name   = FabricFileSystem.#pathOf('openRead', path);
    const source = FabricFileSystem.#opening(
      () => this.#opener.openSource(name));
    const stream =
      new FabricInputStream(this.#iotaFactory.makeIota(name), source);

    this.#opened.push(stream);

    return stream;
  }

  /**
   * Applies the model method `openWrite`: opens a file to write, emptying it
   * first or, with the option `append`, adding to its end; creating it if it
   * is not there. What is written goes to the file as it is printed. It is
   * never a terminal, so a stream opened here has no terminal settings:
   * what it prints is styled or laid out only as a program's options ask.
   *
   * @param {BaseFabricValue} path The path, a `string` value.
   * @param {?BaseFabricValue} [options] The options, a `record` value whose
   *   one key, optional, is `append` (a `boolean`; `false` with no such
   *   key). An optional argument (see `_prot_optionalArguments()`).
   * @returns {FabricOutputStream} The stream.
   * @throws {FabrivalRuntimeError} Thrown if the path is not a string, if
   *   the options are not as described, or if the file cannot be opened
   *   (``Cannot open file: <code>.``).
   */
  _model_openWrite(path, options = null) {
    const name   = FabricFileSystem.#pathOf('openWrite', path);
    const append = FabricFileSystem.#appendOf(options);
    const output = FabricFileSystem.#opening(
      () => this.#opener.openOutput(name, append));
    const text   = new TextPrintSink((t) => output.write(t));

    const sink = Object.freeze({
      printStr:   text.printStr.bind(text),
      printValue: text.printValue.bind(text),
      writeBytes: (typeof output.writeBytes === 'function')
        ? (/** @type {Uint8Array} */ bytes) => output.writeBytes?.(bytes)
        : undefined,
      close:      () => output.close()
    });
    const stream =
      new FabricOutputStream(this.#iotaFactory.makeIota(name), sink);

    this.#opened.push(stream);

    return stream;
  }

  //
  // Static members
  //

  /** @type {string} The name of the class. */
  static CLASS_NAME = 'FileSystem';

  /** @type {FabricClass} The class, as a value. */
  static CLASS = FabricClass.define('FileSystem', -13n);

  /** @type {string} The key of the option `append`. */
  static #KEY_APPEND = 'append';

  /** @type {string} What `openWrite`'s options are of, for their errors. */
  static #SUBJECT = 'write';

  /**
   * Gets whether `openWrite`'s options ask to append.
   *
   * @param {?BaseFabricValue} options The options, a `record` value, or
   *   `null` for none.
   * @returns {boolean} Whether to append.
   * @throws {FabrivalRuntimeError} Thrown if the options are not as
   *   described.
   */
  static #appendOf(options) {
    if (options === null) {
      return false;
    }

    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FabrivalRuntimeError.methodArgumentType(
        'openWrite', 2, 'record', options.typeName);
    }

    const subject = FabricFileSystem.#SUBJECT;
    let   append  = false;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      if (key !== FabricFileSystem.#KEY_APPEND) {
        throw FabrivalRuntimeError.unknownPrintOption(key, subject);
      } else if (value.typeName !== 'boolean') {
        throw FabrivalRuntimeError.printOptionType(
          key, ['boolean'], value.typeName, subject);
      }

      append = value.value;
    }

    return append;
  }

  /**
   * Opens a file, through a function that does, reporting a failure as a
   * runtime error: one the opener threw as a `FabrivalError`, as it is; one
   * with a host's error code, as ``Cannot open file: <code>.``; and any
   * other, as ``Cannot open file.``.
   *
   * @template T
   * @param {() => T} open Function which opens the file.
   * @returns {T} What it opened.
   * @throws {FabrivalError} Thrown if the file cannot be opened.
   */
  static #opening(open) {
    try {
      return open();
    } catch (e) {
      if (e instanceof FabrivalError) {
        throw e;
      }

      const code = /** @type {*} */ (e)?.code;

      throw FabrivalRuntimeError.cannotOpenFile(
        (typeof code === 'string') ? code : null);
    }
  }

  /**
   * Gets the path a method of a file system is given.
   *
   * @param {string} methodName The method's name, for an error.
   * @param {BaseFabricValue} path The path, a `string` value.
   * @returns {string} The path.
   * @throws {FabrivalRuntimeError} Thrown if it is not a string.
   */
  static #pathOf(methodName, path) {
    BaseFabricValue.mustBeValue(path);

    // A program's value, so checked: what it is is not known by construction.
    if (!(path instanceof FabricString)) {
      throw FabrivalRuntimeError.methodArgumentType(
        methodName, 1, 'string', path.typeName);
    }

    return path.value;
  }

  static {
    this._prot_optionalArguments('openWrite', 1);
    Object.freeze(this);
  }
}
