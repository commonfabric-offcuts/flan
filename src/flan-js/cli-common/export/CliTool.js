import { FlanError, FlanSyntaxError } from '@this/error';
import { FabricDataFormats } from '@this/std-builtins';
import { MessageText } from '@this/text-syntax';

import { Exit } from '#x/Exit';
import { TextInput } from '#x/TextInput';
import { TtyOptions } from '#x/TtyOptions';

/** @typedef {import('@this/std-builtins').FabricDataFormat} FabricDataFormat */

/**
 * What the command-line tools share in reading their command lines: how a
 * usage error and a located error are reported, how a file an option names is
 * opened, and the `--tty` option. An instance is one tool, by its name, which
 * begins each message that has nothing to locate.
 */
export class CliTool {
  /** @type {string} The tool's name. */
  #name;

  /**
   * Constructs an instance.
   *
   * @param {string} name The tool's name, as its messages begin (`fvi`).
   */
  constructor(name) {
    this.#name = name;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The tool's name. */
  get name() {
    return this.#name;
  }

  /**
   * Reports an error whose message begins with its location (a syntax error
   * in a program or in an argument's value, or a variable the program does
   * not bind) with the status a usage error has, but without the tool's
   * name before it and without the pointer to `--help`, which does not help
   * with it.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message, its location first.
   * @returns {never} Never returns.
   * @throws {Exit} Always, with status 2.
   */
  locatedError(io, message) {
    io.write(2, `${message}\n`);
    throw new Exit(2);
  }

  /**
   * Opens a file an option names, with `open` (by default `io.openSource()`,
   * as an input is opened). A file that cannot be opened is a usage error
   * naming the option and the file: `--<option>: <path>: <why>`.
   *
   * @template T
   * @param {object} io The I/O environment.
   * @param {string} option The option's name, without the `--`.
   * @param {string} path The path.
   * @param {() => T} [open] Function that opens it, throwing an `Error`
   *   whose message states why it cannot; by default, `io.openSource()`.
   * @returns {T} What `open` returns: by default, the open input.
   */
  openOptionFile(io, option, path, open = () => io.openSource(path)) {
    try {
      return open();
    } catch (e) {
      return this.usageError(io,
        `--${option}: ${MessageText.visibleOf(path)}: ${e.message}`);
    }
  }

  /**
   * Gets the options a `--tty` option gives: `none`, the shorthand for no
   * color and no layout; or its value, a record, or `@<path>`, the file
   * holding one, which is opened as an input source is opened, except that
   * stdin (`-`) and an empty path are not accepted. A file that cannot be
   * opened or read, text that is not one value, or a record that is not as
   * the option takes it, is a usage error, naming the file if there is one.
   *
   * @param {string} value The option's value.
   * @param {object} io The I/O environment.
   * @returns {TtyOptions} The options.
   */
  ttyOptionsOf(value, io) {
    if (value === TtyOptions.NONE_NAME) {
      return TtyOptions.NONE;
    }

    const path = value.startsWith('@') ? value.slice(1) : null;

    if (path === '') {
      return this.usageError(io, '`--tty` needs a path after `@`.');
    } else if (path === '-') {
      return this.usageError(io, 'Cannot read `--tty` from stdin.');
    }

    try {
      const text = (path === null)
        ? value
        : TextInput.readText(this.openOptionFile(io, 'tty', path), path);

      // Parsed as `fvi`'s whole-text inputs and a program's
      // `core.dataFormats.fval1.parse()` are, by the `fval1` data format. A
      // syntax error is located in the file, if there is one, as an input's
      // is in its source; in the option's own text, by its line and column
      // alone.
      return TtyOptions.fromValue(CliTool.#FVAL1.parseWhole(text, path));
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        return this.usageError(io, `--tty: ${e.message}`);
      } else if (e instanceof FlanError) {
        const where = (path === null) ? '' : `${MessageText.visibleOf(path)}: `;

        return this.usageError(io, `--tty: ${where}${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Reports a usage error, `<name>: <message>` and a pointer to `--help`,
   * and exits with status 2.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message.
   * @returns {never} Never returns.
   * @throws {Exit} Always, with status 2.
   */
  usageError(io, message) {
    io.write(2, `${this.#name}: ${message}\nTry \`${this.#name} --help\`.\n`);
    throw new Exit(2);
  }


  //
  // Static members
  //

  /**
   * @type {FabricDataFormat} The `fval1` data format, which parses a `--tty`
   * option's value.
   */
  static #FVAL1 = /** @type {FabricDataFormat} */ (
    FabricDataFormats.forNameElseNull('fval1'));

  static {
    Object.freeze(this);
  }
}
