import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#x/FabricFileSystem').FileOpener} FileOpener */
/** @typedef {import('#x/FabricFileSystem').FileKind} FileKind */

/**
 * A file opener which opens files only to read, by means of another opener. To
 * open one to write is always a failure with the code `EROFS`, whatever the
 * path is, so that the failure tells nothing of what is there. (A
 * `FabricFileSystem` checks for a path which no file can have before it calls
 * its opener.)
 */
export class ReadOnlyOpener {
  /** @type {FileOpener} The other opener. */
  #opener;

  /**
   * Constructs an instance.
   *
   * @param {FileOpener} opener The opener to open files with.
   */
  constructor(opener) {
    this.#opener = opener;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Tells what is at a path, as a `FileOpener` does.
   *
   * @param {string} path The path.
   * @returns {?FileKind} What it is, or `null` for nothing.
   */
  kindOf(path) {
    return this.#opener.kindOf(path);
  }

  /**
   * Fails to open a file to write.
   *
   * @param {string} path_unused The path.
   * @param {boolean} append_unused Whether to append.
   * @returns {never} Never returns.
   * @throws {FlanRuntimeError} Always.
   */
  openOutput(path_unused, append_unused) {
    throw FlanRuntimeError.ioFailed('open', ReadOnlyOpener.#READ_ONLY);
  }

  /**
   * Opens a file to read, as a `FileOpener` does.
   *
   * @param {string} path The path.
   * @returns {ReturnType<FileOpener['openSource']>} The open file.
   */
  openSource(path) {
    return this.#opener.openSource(path);
  }

  /**
   * Makes an opener which is limited to a directory, as a `FileOpener` does,
   * and which opens files only to read too.
   *
   * @param {string} path The directory's path.
   * @param {boolean} followLinks Whether a link in the directory may lead out
   *   of it.
   * @returns {ReadOnlyOpener} The opener.
   */
  subDirectory(path, followLinks) {
    return new ReadOnlyOpener(this.#opener.subDirectory(path, followLinks));
  }

  //
  // Static members
  //

  /**
   * @type {string} The error code for a file which can't be written: that of
   * POSIX for one of a file system which is read-only.
   */
  static #READ_ONLY = 'EROFS';

  static {
    Object.freeze(this);
  }
}
