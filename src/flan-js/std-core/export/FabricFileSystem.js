import {
  BaseFabricValue, FabricClass, FabricObject, FabricString
} from '@this/data-model';
import {
  FlanArgError, FlanError, FlanRuntimeError
} from '@this/error';
import { TextPrintSink } from '@this/std-print';
import { FlanText } from '@this/text-syntax';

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
 * `FlanError` as it is, or an error whose `code` is the host's error
 * code (such as `ENOENT`).
 */

/**
 * The file system, per the manual's page on `FileSystem`: an `object` of class
 * `FileSystem`, through which a program opens files, by path, to read or to
 * write, each one an input or output stream. It is a capability the host hands
 * a program, as it hands it `stdin` and `stdout`: a program which is not given
 * one cannot open files. The host determines where the files are, and how a
 * path is resolved, by the file opener it supplies.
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
      throw FlanArgError.mustBe('opener', 'FileOpener');
    }

    this.#iotaFactory = iotaFactory;
    this.#opener      = opener;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} Number of streams opened through this file system so far
   * (used as a watermark for {@link #closeSince}).
   */
  get openedCount() {
    return this.#opened.length;
  }

  /**
   * @returns {FileOpener} How files are opened: the host's facility, which a
   * vat made with this one's grant of `fileSystem` gets its own `fileSystem`
   * around.
   */
  get opener() {
    return this.#opener;
  }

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
   * Closes and drops every stream opened at or after `count` (from
   * {@link #openedCount}), leaving streams opened earlier intact.
   *
   * @param {number} count The prior {@link #openedCount} watermark.
   */
  closeSince(count) {
    if (count >= this.#opened.length) {
      return;
    }

    const recent = this.#opened.splice(count);

    for (const stream of recent) {
      stream.close();
    }
  }

  /**
   * Applies the model method `openRead`: opens a file to read. Like a stream
   * opened to write, it is never a terminal: whatever the opener gives for that
   * is not passed on.
   *
   * @param {BaseFabricValue} path The path, a `string` value.
   * @returns {FabricInputStream} The stream.
   * @throws {FlanRuntimeError} Thrown if the path is not a string, or if
   *   the file cannot be opened (``Cannot open file: <code>.``), as one whose
   *   path has an unpaired surrogate never can be.
   */
  _model_openRead(path) {
    const name   = FabricFileSystem.#pathOf('openRead', path);
    const opened = FabricFileSystem.#opening(
      () => this.#opener.openSource(name));
    const source = Object.freeze({
      read:  (/** @type {Uint8Array} */ buffer) => opened.read(buffer),
      close: () => opened.close?.()
    });
    const stream =
      new FabricInputStream(this.#iotaFactory.makeIota(name), source);

    this.#opened.push(stream);

    return stream;
  }

  /**
   * Applies the model method `openWrite`: opens a file to write, emptying it
   * first or, with the keyword argument `append: true`, adding to its end;
   * creating it if it
   * is not there. What is written goes to the file as it is printed. It is
   * never a terminal, so a stream opened here has no terminal settings:
   * what it prints is styled or laid out only as a program's options ask.
   *
   * @param {BaseFabricValue} path The path, a `string` value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none: the
   *   one keyword, optional, is `append` (a `boolean`; `false` without it).
   * @returns {FabricOutputStream} The stream.
   * @throws {FlanRuntimeError} Thrown if the path is not a string, if
   *   `append` is not a `boolean`, or if the file cannot be opened
   *   (``Cannot open file: <code>.``). A write to the stream which fails is
   *   ``Cannot write to `<path>`: <code>.``.
   */
  _model_openWrite(path, keywords = null) {
    const name   = FabricFileSystem.#pathOf('openWrite', path);
    const append = FabricFileSystem.#appendOf(keywords);
    const output = FabricFileSystem.#opening(
      () => this.#opener.openOutput(name, append));
    const text   = new TextPrintSink((t) => {
      try {
        output.write(t);
      } catch (e) {
        throw FabricFileSystem.#writeFailureOf(name, e);
      }
    });

    const sink = Object.freeze({
      printStr:   text.printStr.bind(text),
      printValue: text.printValue.bind(text),
      writeBytes: (typeof output.writeBytes === 'function')
        ? (/** @type {Uint8Array} */ bytes) => {
          try {
            output.writeBytes?.(bytes);
          } catch (e) {
            throw FabricFileSystem.#writeFailureOf(name, e);
          }
        }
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
  static CLASS = FabricClass.define('FileSystem');

  /**
   * @type {string} The error code for a path which cannot be encoded: that of
   * POSIX for an illegal sequence of bytes, which a host that checks the
   * encoding of names gives.
   */
  static #ILLEGAL_PATH = 'EILSEQ';

  /** @type {string} The key of the option `append`. */
  static #KEY_APPEND = 'append';

  /**
   * Gets whether `openWrite` is to append, from its keyword arguments: the
   * keyword `append`, a `boolean`, `false` without it.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none (the runtime has checked that `append`
   *   is the only keyword).
   * @returns {boolean} Whether to append.
   * @throws {FlanRuntimeError} Thrown if `append` is not a `boolean`.
   */
  static #appendOf(keywords) {
    const value = keywords?.get(FabricFileSystem.#KEY_APPEND);

    if (value === undefined) {
      return false;
    } else if (value.typeName !== 'boolean') {
      throw FlanRuntimeError.optionClass(
        FabricFileSystem.#KEY_APPEND, ['Boolean'], value.className, 'keyword');
    }

    return /** @type {*} */ (value).value;
  }

  /**
   * Opens a file, through a function that does, reporting a failure as a
   * runtime error: one the opener threw as a `FlanError`, as it is; one
   * with a host's error code, as ``Cannot open file: <code>.``; and any
   * other, as ``Cannot open file.``. A failure of the engine is not one of
   * the opening, and goes on as it is.
   *
   * @template T
   * @param {() => T} open Function which opens the file.
   * @returns {T} What it opened.
   * @throws {FlanError} Thrown if the file cannot be opened.
   */
  static #opening(open) {
    try {
      return open();
    } catch (e) {
      if ((e instanceof FlanError) || FlanRuntimeError.isEngineError(e)) {
        throw e;
      }

      const code = /** @type {*} */ (e)?.code;

      throw FlanRuntimeError.cannotOpenFile(
        (typeof code === 'string') ? code : null);
    }
  }

  /**
   * Gets the path a method of a file system is given.
   *
   * @param {string} methodName The method's name, for an error.
   * @param {BaseFabricValue} path The path, a `string` value.
   * @returns {string} The path.
   * @throws {FlanRuntimeError} Thrown if it is not a string, or if it has an
   *   unpaired surrogate (``Cannot open file: EILSEQ.``).
   */
  static #pathOf(methodName, path) {
    BaseFabricValue.mustBeValue(path);

    // A program's value, so checked: what it is is not known by construction.
    if (!(path instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        methodName, 1, 'String', path.className);
    }

    const result = path.text;

    if (!FlanText.isWellFormed(result)) {
      // No file has such a name, and a host asked for one may open another
      // file: Node puts U+FFFD in place of each unpaired surrogate.
      throw FlanRuntimeError.cannotOpenFile(FabricFileSystem.#ILLEGAL_PATH);
    }

    return result;
  }

  /**
   * Gets the error to report for a write to a file which failed, made as for a
   * read which fails: one the writer threw as a `FlanError`, as it is; and any
   * other, as `` Cannot write to `<path>`: <why>. ``, with the reason from the
   * writer's error (for a host's file, only its error code). A failure of the
   * engine is not one of the writing, and goes on as it is.
   *
   * @param {string} name The file's path, the stream's name.
   * @param {*} error What the write threw.
   * @returns {*} What to throw.
   */
  static #writeFailureOf(name, error) {
    if ((error instanceof FlanError) || FlanRuntimeError.isEngineError(error)) {
      return error;
    }

    return FlanRuntimeError.outputWriteFailed(
      name, (error instanceof Error) ? error.message : String(error));
  }

  static {
    this._prot_keywordArgs('openWrite', ['append']);
    Object.freeze(this);
  }
}
