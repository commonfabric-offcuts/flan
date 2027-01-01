import {
  BaseFabricValue, FabricClass, FabricObject, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanError, FlanRuntimeError } from '@this/error';
import { TextPrintSink } from '@this/std-print';
import { FlanText } from '@this/text-syntax';

import { ReadOnlyOpener } from '#p/ReadOnlyOpener';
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
 * => FileOutput, kindOf: (path: string) => ?FileKind,
 * subDirectory: (path: string, followLinks: boolean) => FileOpener }}
 * FileOpener What a file system reaches files with, which whatever makes it
 * supplies (a host's: a tool's `openSource()`, `openOutput()`, `kindOf()`, and
 * `subDirectory()` are these). Each takes a path, which the host resolves.
 * `openSource()` opens the file there to read, and `openOutput()` to write,
 * emptying the file first or, with `append`, adding to its end, and creating it
 * if it is not there. `kindOf()` opens nothing, and gives what is at the path,
 * with symbolic links followed, or `null` for nothing. `subDirectory()` makes
 * an opener which takes the same paths, and reaches only what is at or under
 * the directory at the path, as the manual specifies for the method of a
 * `FileSystem`. A failure of any of them, or of closing what they open, is a
 * thrown error: a `FlanError` as it is, or an error whose `code` is the host's
 * error code (such as `EACCES`). A file is closed once, whether or not that
 * fails.
 */

/**
 * @typedef {'file'|'directory'|'other'} FileKind What there is at a path: an
 * ordinary file, a directory, or anything else, such as a device or a pipe.
 */

/**
 * The file system, per the manual's page on `FileSystem`: an `object` of class
 * `FileSystem`, through which a program opens files, by path, to read or to
 * write, each one an input or output stream, and finds out what is at a path.
 * It is a capability the host hands a program, as it hands it `stdin` and
 * `stdout`: a program which is not given one cannot open files. The host
 * determines where the files are, and how a path is resolved, by the file
 * opener it supplies.
 *
 * Each stream it opens is new, with the next `iota` of its vat, named by the
 * path it was opened with. It keeps those streams, so that the host can
 * close every one still open when the program ends ({@link #closeAll}).
 */
export class FabricFileSystem extends FabricObject {
  /** @type {IotaFactory} The maker of the vat's `iota`s. */
  #iotaFactory;

  /** @type {FileOpener} How files are reached. */
  #opener;

  /**
   * @type {Array<FabricInputStream|FabricOutputStream>} The streams opened
   * here, which {@link #closeAll} closes. Those of every file system made from
   * this one are here too, as they are all of one array.
   */
  #opened = [];

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The file system's `iota`.
   * @param {IotaFactory} iotaFactory The maker of the vat's `iota`s, which
   *   the streams it opens get theirs from.
   * @param {FileOpener} opener How files are reached.
   */
  constructor(iota, iotaFactory, opener) {
    super(iota);

    if (!FabricFileSystem.isOpener(opener)) {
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
   * @returns {FileOpener} How files are reached: the host's facility, which a
   * vat made with this one's grant of `fileSystem` gets its own `fileSystem`
   * around.
   */
  get opener() {
    return this.#opener;
  }

  /**
   * Closes every stream opened here which is still open, as the host does
   * when a program ends.
   *
   * @returns {Array<FlanError>} The failures (see {@link #closeSince}).
   */
  closeAll() {
    return this.closeSince(0);
  }

  /**
   * Closes and drops every stream opened at or after `count` (from
   * {@link #openedCount}), leaving streams opened earlier intact. One which
   * can't be closed doesn't keep the rest from being closed.
   *
   * @param {number} count The prior {@link #openedCount} watermark.
   * @returns {Array<FlanError>} The failures, in the order the streams were
   *   closed, which is the order they were opened.
   */
  closeSince(count) {
    const failures = FabricFileSystem.#close(this.#opened.slice(count));

    this.#opened.splice(count);

    return failures;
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
   *   path is empty, or has an unpaired surrogate or a NUL, never can be.
   */
  _model_openRead(path) {
    const name   = FabricFileSystem.#pathOf('openRead', path, 'open');
    const opened = FabricFileSystem.#doing(
      'open', name, () => this.#opener.openSource(name));
    const source = Object.freeze({
      path:  name,
      read:  (/** @type {Uint8Array} */ buffer) => opened.read(buffer),
      close: () => FabricFileSystem.#doing(
        'close', name, () => opened.close?.())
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
    const name   = FabricFileSystem.#pathOf('openWrite', path, 'open');
    const append =
      FabricFileSystem.#flagOf(keywords, FabricFileSystem.#KEY_APPEND);
    const output = FabricFileSystem.#doing(
      'open', name, () => this.#opener.openOutput(name, append));
    const text   = new TextPrintSink((t) =>
      FabricFileSystem.#doing('write', name, () => output.write(t)));

    const sink = Object.freeze({
      printStr:   text.printStr.bind(text),
      printValue: text.printValue.bind(text),
      writeBytes: (typeof output.writeBytes === 'function')
        ? (/** @type {Uint8Array} */ bytes) => FabricFileSystem.#doing(
          'write', name, () => output.writeBytes?.(bytes))
        : undefined,
      close:      () => FabricFileSystem.#doing(
        'close', name, () => output.close())
    });
    const stream =
      new FabricOutputStream(this.#iotaFactory.makeIota(name), sink);

    this.#opened.push(stream);

    return stream;
  }

  /**
   * Applies the model method `readOnly`: makes a file system which opens files
   * only to read.
   *
   * @returns {FabricFileSystem} The file system.
   */
  _model_readOnly() {
    return this.#limitedTo(new ReadOnlyOpener(this.#opener));
  }

  /**
   * Applies the model method `stat`: gets what there is at a path, opening
   * nothing.
   *
   * @param {BaseFabricValue} path The path, a `string` value.
   * @returns {?FabricRecord} What there is, a record whose `type` is `@file`,
   *   `@directory`, or `@other`; or `null` if there is nothing.
   * @throws {FlanRuntimeError} Thrown if the path is not a string, or if the
   *   host can't tell what is there (``Cannot get file status: <code>.``), as
   *   it never can for a path which has an unpaired surrogate or a NUL.
   */
  _model_stat(path) {
    if ((path instanceof FabricString) && (path.text === '')) {
      // The code for an empty path is one which means that nothing is there.
      return null;
    }

    const name = FabricFileSystem.#pathOf('stat', path, 'stat');
    const kind = FabricFileSystem.#doing(
      'stat', name, () => this.#opener.kindOf(name));

    return (kind === null)
      ? null
      : new FabricRecord([['type', new FabricSymbol(kind)]]);
  }

  /**
   * Applies the model method `subDirectory`: makes a file system which reaches
   * only what is at or under a directory.
   *
   * @param {BaseFabricValue} path The directory's path, a `string` value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none: the one
   *   keyword, optional, is `followLinks` (a `boolean`; `false` without it).
   * @returns {FabricFileSystem} The file system.
   * @throws {FlanRuntimeError} Thrown if the path is not a string, if
   *   `followLinks` is not a `boolean`, or if there is no directory which this
   *   file system reaches at the path (``Cannot get file status: <code>.``).
   */
  _model_subDirectory(path, keywords = null) {
    const name        = FabricFileSystem.#pathOf('subDirectory', path, 'stat');
    const followLinks =
      FabricFileSystem.#flagOf(keywords, FabricFileSystem.#KEY_FOLLOW_LINKS);

    return this.#limitedTo(FabricFileSystem.#doing(
      'stat', name, () => this.#opener.subDirectory(name, followLinks)));
  }

  /**
   * Makes a file system of the same vat with an opener which can do less than
   * this one's.
   *
   * @param {FileOpener} opener The opener.
   * @returns {FabricFileSystem} The file system.
   */
  #limitedTo(opener) {
    const result = new FabricFileSystem(
      this.#iotaFactory.makeIota(this.name), this.#iotaFactory, opener);

    result.#opened = this.#opened;

    return result;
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

  /**
   * @type {string} The error code for a path with a NUL in it: that of POSIX
   * for an invalid argument, since a host's own functions can't be given such a
   * path.
   */
  static #INVALID_PATH = 'EINVAL';

  /**
   * @type {string} The error code for an empty path: that of POSIX, in which
   * such a path never leads to anything.
   */
  static #EMPTY_PATH = 'ENOENT';

  /** @type {string} The key of the option `append`. */
  static #KEY_APPEND = 'append';

  /** @type {string} The key of the option `followLinks`. */
  static #KEY_FOLLOW_LINKS = 'followLinks';

  /**
   * @type {ReadonlyArray<keyof FileOpener>} The names of the methods which
   * every `FileOpener` has. As a file system takes no opener which lacks one,
   * an opener which limits another can't leave a method out unnoticed.
   */
  static #OPENER_METHODS =
    Object.freeze(['kindOf', 'openOutput', 'openSource', 'subDirectory']);

  /**
   * Closes every stream opened through any of several file systems of one vat
   * which is still open, in the order they were opened, as the host does when
   * the vat ends.
   *
   * @param {ReadonlyArray<FabricFileSystem>} fileSystems The file systems.
   * @returns {Array<FlanError>} The failures, in that order.
   */
  static closeAllOf(fileSystems) {
    const opened = fileSystems.flatMap((files) => files.#opened);

    // Each took the vat's next number as it was opened.
    opened.sort((a, b) => Number(a.iota.sequence - b.iota.sequence));

    const failures = FabricFileSystem.#close(opened);

    for (const files of fileSystems) {
      files.#opened.length = 0;
    }

    return failures;
  }

  /**
   * Tells whether a value is a `FileOpener`.
   *
   * @param {*} value The value.
   * @returns {boolean} Whether it is.
   */
  static isOpener(value) {
    return (typeof value === 'object') && (value !== null)
      && FabricFileSystem.#OPENER_METHODS.every(
        (name) => typeof value[name] === 'function');
  }

  /**
   * Closes each of some streams which is still open. A failure of the engine's
   * (running out of stack, say) is thrown, and this can then be done over, as
   * closing a stream which was closed does nothing.
   *
   * @param {ReadonlyArray<FabricInputStream|FabricOutputStream>} streams The
   *   streams.
   * @returns {Array<FlanError>} The failures, in order.
   */
  static #close(streams) {
    const failures = [];

    for (const stream of streams) {
      try {
        stream.close();
      } catch (e) {
        if (!(e instanceof FlanError)) {
          throw e;
        }

        failures.push(e);
      }
    }

    return failures;
  }

  /**
   * Gets an option which is on or off from a method's keyword arguments.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {string} key The option's key.
   * @returns {boolean} The option, which is `false` if it isn't given.
   * @throws {FlanRuntimeError} Thrown if it is not a `boolean`.
   */
  static #flagOf(keywords, key) {
    const value = keywords?.get(key);

    if (value === undefined) {
      return false;
    } else if (value.typeName !== 'boolean') {
      throw FlanRuntimeError.optionClass(
        key, ['Boolean'], value.className, 'keyword');
    }

    return /** @type {*} */ (value).value;
  }

  /**
   * Gets the path a method of a file system is given.
   *
   * @param {string} methodName The method's name, for an error.
   * @param {BaseFabricValue} path The path, a `string` value.
   * @param {string} operation What the method has the host do, for an error.
   * @returns {string} The path.
   * @throws {FlanRuntimeError} Thrown if it is not a string, or if no file can
   *   have it as a path: if it has an unpaired surrogate (the code `EILSEQ`),
   *   or otherwise a NUL (`EINVAL`), or if it is empty (`ENOENT`).
   */
  static #pathOf(methodName, path, operation) {
    BaseFabricValue.mustBeValue(path);

    // A program's value, so checked: what it is is not known by construction.
    if (!(path instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        methodName, 1, 'String', path.className);
    }

    const result    = path.text;
    const failureOf = (/** @type {string} */ code) =>
      FlanRuntimeError.ioFailed(operation, code, { path: result });

    if (!FlanText.isWellFormed(result)) {
      // No file has such a name, and a host asked for one may open another
      // file: Node puts U+FFFD in place of each unpaired surrogate.
      throw failureOf(FabricFileSystem.#ILLEGAL_PATH);
    } else if (result.includes('\0')) {
      // An opener need not look at the path, as `ReadOnlyOpener` doesn't for a
      // file to write.
      throw failureOf(FabricFileSystem.#INVALID_PATH);
    } else if (result === '') {
      throw failureOf(FabricFileSystem.#EMPTY_PATH);
    }

    return result;
  }

  /**
   * Does something with a file, through a function which has the host do it,
   * making a failure of the host's a runtime error, which has the path (see
   * `FlanRuntimeError.ioFailureOf()`).
   *
   * @template T
   * @param {string} operation What the host does.
   * @param {string} path The file's path.
   * @param {() => T} call Function which has the host do it.
   * @returns {T} What that gave.
   * @throws {FlanRuntimeError} Thrown if the host failed.
   */
  static #doing(operation, path, call) {
    try {
      return call();
    } catch (e) {
      throw FlanRuntimeError.ioFailureOf(operation, e, { path });
    }
  }

  static {
    this._prot_keywordArgs('openWrite', [this.#KEY_APPEND]);
    this._prot_keywordArgs('subDirectory', [this.#KEY_FOLLOW_LINKS]);
    Object.freeze(this);
  }
}
