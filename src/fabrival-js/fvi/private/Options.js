import {
  FabricBoolean, FabricRecord, FabrivalArgumentError, PrintFormat
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { IncrementalWrites } from '#p/IncrementalWrites';
import { ReadFormat } from '#p/ReadFormat';
import { TtyOptions } from '#p/TtyOptions';
import { WriteFormat } from '#p/WriteFormat';

/**
 * The parsed `fvi` command line, with defaults applied: which formats to read
 * and write (and how to read, which is part of the read format), whether to
 * read at all, where to read from, the expression list to evaluate (and the
 * file it was loaded from, if it was), the arguments after it and how they
 * become values, where the results are written and whether each is written
 * whole or as it is made, and the tty options.
 */
export class Options {
  /** @type {ReadFormat} The input format, including how to read. */
  #readFormat;

  /** @type {WriteFormat} The output format. */
  #writeFormat;

  /** @type {IncrementalWrites} The `--incremental-writes` choice. */
  #incrementalWrites;

  /**
   * @type {string} Where the results are written: the `--write-to` or
   * `--append-to` path, `-` for stdout.
   */
  #outputPath;

  /**
   * @type {boolean} Whether the results are appended to the file at
   * {@link #outputPath} (`--append-to`), rather than written to it emptied.
   */
  #appendOutput;

  /**
   * @type {boolean} Whether to read no input at all (`--no-read`): the
   * expression list is then evaluated once, in an empty environment.
   */
  #noRead;

  /** @type {ReadonlyArray<string>} The `--read-from` paths, in order. */
  #readFrom;

  /** @type {?ReadonlyArray<string>} The `--read-value` texts, or `null`. */
  #values;

  /**
   * @type {string} The expression text: the expression argument, or the
   * contents of the {@link #loadFrom} file.
   */
  #expression;

  /**
   * @type {?string} The `--load-from` path the expression text was loaded
   * from, which names it in error locations, or `null` if it was given
   * inline.
   */
  #loadFrom;

  /**
   * @type {string} The `--arg-format` value: how each of `args` is
   * translated into a value.
   */
  #argFormat;

  /**
   * @type {ReadonlyArray<string>} The arguments after the expression, as
   * given.
   */
  #args;

  /** @type {TtyOptions} The `--tty` options. */
  #tty;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, as named by the getters: `readFormat`,
   *   `writeFormat`, `readFrom`, `values` (or `null`), `expression`, and
   *   optionally `loadFrom` (`null` when absent), `args` (empty when
   *   absent), `argFormat` (`string` when absent), `noRead` (`false` when
   *   absent), `incrementalWrites` (`auto` when absent), `outputPath` (`-`
   *   when absent), `appendOutput` (`false` when absent), and `tty`
   *   (`TtyOptions.DEFAULT` when absent).
   */
  constructor(parts) {
    const {
      readFormat, writeFormat, readFrom, values, expression,
      loadFrom          = null,
      args              = [],
      argFormat         = ArgFormat.DEFAULT,
      noRead            = false,
      incrementalWrites = IncrementalWrites.DEFAULT,
      outputPath        = '-',
      appendOutput      = false,
      tty               = TtyOptions.DEFAULT
    } = parts;

    if (typeof expression !== 'string') {
      throw FabrivalArgumentError.mustBe('expression', 'string');
    } else if ((loadFrom !== null) && (typeof loadFrom !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('loadFrom', ['string', 'null']);
    } else if (!(readFormat instanceof ReadFormat)) {
      throw FabrivalArgumentError.mustBe('readFormat', 'ReadFormat');
    } else if (!(writeFormat instanceof WriteFormat)) {
      throw FabrivalArgumentError.mustBe('writeFormat', 'WriteFormat');
    } else if (!Options.#isStringArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if (!ArgFormat.FORMATS.includes(argFormat)) {
      throw FabrivalArgumentError.mustBeOneOf('argFormat', ArgFormat.FORMATS);
    } else if (typeof noRead !== 'boolean') {
      throw FabrivalArgumentError.mustBe('noRead', 'boolean');
    } else if (!Options.#isStringArray(readFrom)) {
      throw FabrivalArgumentError.mustBe('readFrom', 'Array<string>');
    } else if ((values !== null) && !Options.#isStringArray(values)) {
      throw FabrivalArgumentError.mustBeOneOf('values', ['Array<string>', 'null']);
    } else if (!(incrementalWrites instanceof IncrementalWrites)) {
      throw FabrivalArgumentError.mustBe(
        'incrementalWrites', 'IncrementalWrites');
    } else if (typeof outputPath !== 'string') {
      throw FabrivalArgumentError.mustBe('outputPath', 'string');
    } else if (typeof appendOutput !== 'boolean') {
      throw FabrivalArgumentError.mustBe('appendOutput', 'boolean');
    } else if (!(tty instanceof TtyOptions)) {
      throw FabrivalArgumentError.mustBe('tty', 'TtyOptions');
    }

    this.#readFormat   = readFormat;
    this.#writeFormat  = writeFormat;
    this.#outputPath   = outputPath;
    this.#appendOutput = appendOutput;
    this.#noRead       = noRead;
    this.#readFrom     = Object.freeze([...readFrom]);
    this.#values       = (values === null) ? null : Object.freeze([...values]);
    this.#expression   = expression;
    this.#loadFrom     = loadFrom;
    this.#args         = Object.freeze([...args]);
    this.#argFormat   = argFormat;
    this.#tty          = tty;

    this.#incrementalWrites = incrementalWrites;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The arguments after the expression, as
   * given.
   */
  get args() {
    return this.#args;
  }

  /**
   * @returns {string} The `--arg-format` value: how each of `args` is
   * translated into a value, one of {@link ArgFormat.FORMATS}.
   */
  get argFormat() {
    return this.#argFormat;
  }

  /**
   * @returns {boolean} Whether the results are appended to the file at
   * {@link #outputPath} (`--append-to`), rather than written to it emptied.
   */
  get appendOutput() {
    return this.#appendOutput;
  }

  /** @returns {IncrementalWrites} The `--incremental-writes` choice. */
  get incrementalWrites() {
    return this.#incrementalWrites;
  }

  /**
   * @returns {string} The expression text: the expression argument, or the
   * contents of the {@link #loadFrom} file.
   */
  get expression() {
    return this.#expression;
  }

  /**
   * @returns {?string} The `--load-from` path the expression text was loaded
   * from, which names it in error locations, or `null` if it was given
   * inline.
   */
  get loadFrom() {
    return this.#loadFrom;
  }

  /** @returns {boolean} Whether to read no input at all. */
  get noRead() {
    return this.#noRead;
  }

  /**
   * @returns {string} Where the results are written: the `--write-to` or
   * `--append-to` path, `-` for stdout.
   */
  get outputPath() {
    return this.#outputPath;
  }

  /** @returns {ReadFormat} The input format, including how to read. */
  get readFormat() {
    return this.#readFormat;
  }

  /** @returns {ReadonlyArray<string>} The `--read-from` paths, in order. */
  get readFrom() {
    return this.#readFrom;
  }

  /** @returns {TtyOptions} The `--tty` options. */
  get tty() {
    return this.#tty;
  }

  /**
   * @returns {?ReadonlyArray<string>} The `--read-value` texts, in order, or
   * `null` if none was given.
   */
  get values() {
    return this.#values;
  }

  /** @returns {WriteFormat} The output format. */
  get writeFormat() {
    return this.#writeFormat;
  }

  /**
   * Resolves these options and the facts about where the results go into
   * the options record which a stream's `printValue()` takes, by which the
   * results are printed: what the write format and the `--tty` options
   * resolve to (`TtyOptions#printOptions()`), and `incrementalWrites`, a
   * boolean, which is what `--incremental-writes` comes to
   * (`IncrementalWrites#resolve()`). Whatever depends on the output being a
   * terminal goes by the one determination of that
   * (`TtyOptions#isTerminal()`).
   *
   * @param {{ isTTY: boolean, columns: ?number, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The facts (see `TtyOptions#printOptions()`).
   * @returns {FabricRecord} The options record.
   * @throws {import('@this/fabrival').FabrivalRuntimeError} Thrown as
   *   `TtyOptions#printOptions()` throws.
   */
  printOptions(facts) {
    const record      = this.#tty.printOptions(this.#writeFormat, facts);
    const incremental = this.#incrementalWrites.resolve({
      isTerminal: this.#tty.isTerminal(facts)
    });

    return new FabricRecord([
      ...record.entries(),
      [PrintFormat.KEY_INCREMENTAL_WRITES,
        incremental ? FabricBoolean.TRUE : FabricBoolean.FALSE]
    ]);
  }

  //
  // Static members
  //

  /**
   * Indicates whether the given thing is an array of strings.
   *
   * @param {*} value The thing in question.
   * @returns {boolean} `true` iff it is.
   */
  static #isStringArray(value) {
    return Array.isArray(value) && value.every((v) => typeof v === 'string');
  }

  static {
    Object.freeze(this);
  }
}
