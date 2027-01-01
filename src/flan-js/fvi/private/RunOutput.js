import {
  OutputBuffer, PartialLine, StandardStreams, StreamStyles
} from '@this/cli-common';
import {
  FlanError, FlanInternalError, FlanRuntimeError
} from '@this/error';
import { PrintFormat, ValueFormatter, ValuePrinter } from '@this/std-print';
import { ColorLuma, Palette } from '@this/std-tty';
import { Utf8 } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */

/**
 * @typedef {object} Place One of the outputs of a run, as text and bytes are
 *   written to it.
 * @property {boolean} isTTY Whether it is a terminal, in fact.
 * @property {(text: string) => void} write Writes text to it.
 * @property {(bytes: Uint8Array) => void} writeBytes Writes bytes to it, as
 *   they are.
 */

/**
 * The output of a run of `fvi`: stdout, stderr, and the result file, which are
 * written to by the rules that system Flan's `README.md` gives a host ("The
 * output"). It makes the print sinks which the streams of the run's grant are
 * over, and does the work of the host's functions `openResultFile()`,
 * `setStreamDefaults()`, and `endPartialLine()`.
 *
 * The text for one output is held in an `OutputBuffer`: stdout's, or the
 * result file's once that is another file. The run's `StandardStreams` writes
 * it out before it writes anything else.
 */
export class RunOutput {
  /** @type {StandardStreams} The run's writes to stdout and stderr. */
  #streams;

  /** @type {OutputBuffer} The text held. */
  #buffer;

  /**
   * @type {PartialLine} Whether what the run has written to a terminal leaves
   * off partway through a line.
   */
  #partialLine = new PartialLine();

  /** @type {Place} Stdout. */
  #stdout;

  /** @type {Place} Stderr. */
  #stderr;

  /** @type {?object} The result file, as opened, if it is not stdout. */
  #file = null;

  /** @type {string} The path of the result file. */
  #path = '-';

  /** @type {boolean} Whether the result file has been opened. */
  #isOpen = false;

  /**
   * @type {boolean} Whether every output is to be treated as not a terminal,
   * once the result file is open.
   */
  #notTerminal = false;

  /** @type {boolean} Whether the program has closed `stdout`. */
  #isStdoutClosed = false;

  /**
   * @type {() => ?{ r: number, g: number, b: number }} Asks the terminal for
   * its background color, once: later calls give the first answer.
   */
  #queryBackground;

  /**
   * Constructs an instance.
   *
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   over the I/O environment (see `Fvi.run()`).
   * @param {number} bufferSize How much text, in bytes of UTF-8, to hold before
   *   writing it.
   */
  constructor(streams, bufferSize) {
    const { isTTY, stderrIsTTY } = streams.io;

    this.#streams         = streams;
    this.#queryBackground = StreamStyles.onceOnly(
      () => streams.io.terminal?.queryBackground() ?? null);
    this.#buffer          =
      new OutputBuffer((text) => this.#writeHeld(text), bufferSize);
    this.#stdout          = this.#placeOf(1, Boolean(isTTY));
    this.#stderr          = this.#placeOf(2, Boolean(stderrIsTTY));

    streams.holdBack(() => this.flush());
    streams.endLineBy(() => this.endPartialLine());
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the result file has been opened. */
  get isOpen() {
    return this.#isOpen;
  }

  /**
   * Ends the line which the last text written to a terminal left partway
   * through, if it did, for an error message to start on a line of its own.
   * Does nothing if the program has closed `stderr`, since there is then no
   * message.
   */
  endPartialLine() {
    if (this.#isOpen && !this.#notTerminal && !this.#streams.isStderrClosed) {
      this.#partialLine.end();
    }
  }

  /**
   * Ends the output, however the run ended: writes what is held, and closes
   * the result file, if it is a file. If that can't be closed, the failure is
   * noted, for the end of the run.
   */
  finish() {
    try {
      this.flush();
    } finally {
      this.#closeFile();
    }
  }

  /** Writes out the text held. */
  flush() {
    this.#buffer.flush();
  }

  /**
   * Opens the result file, whose text is held from then on. One which is
   * stdout is closed once the program closes `stdout`.
   *
   * @param {string} path Its path, or `-` for stdout.
   * @param {boolean} append Whether to add to the end of the file, rather than
   *   empty it.
   * @param {boolean} notTerminal Whether to treat every output as not a
   *   terminal.
   * @returns {PrintSink} The print sink for the stream over it.
   * @throws {FlanRuntimeError} Thrown if the file cannot be opened.
   */
  openResultFile(path, append, notTerminal) {
    const io = this.#streams.io;

    if (this.#isOpen) {
      throw FlanInternalError.unexpectedState('result file opened twice');
    }

    // An open file has the facts about it under the names which the I/O
    // environment has those about stdout under.
    const facts = (path === '-') ? io : RunOutput.#open(io, path, append);

    this.flush();
    this.#isOpen      = true;
    this.#notTerminal = notTerminal;
    this.#path        = path;
    this.#file        = (path === '-') ? null : facts;

    const isTTY = Boolean(facts.isTTY);
    const place = (path === '-') ? this.#stdout : this.#filePlace(isTTY);

    const sink     = RunOutput.#sinkFor(
      place, isTTY && !notTerminal, facts.columns, (format) => format);
    const isClosed = () => (path === '-') && this.#isStdoutClosed;

    return Object.freeze({
      ...sink,
      get closed() {
        return isClosed();
      }
    });
  }

  /**
   * Makes the print sink of the program's stdout or stderr, which fills in how
   * a value is styled and laid out where the program does not say.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @returns {{ sink: PrintSink, setDefaults: (defaults: FabricRecord) => void
   *   }} The sink, and a function which takes the stream's defaults, as
   *   `setStreamDefaults()` is given them. Until it is called, there are none.
   */
  streamFor(fd) {
    const io      = this.#streams.io;
    const place   = (fd === 1) ? this.#stdout : this.#stderr;
    const columns = (fd === 1) ? io.columns : io.stderrColumns;
    let   fill    = (/** @type {PrintFormat} */ format) => format;

    const close = () => {
      if (fd === 1) {
        this.#isStdoutClosed = true;
      } else {
        this.#streams.closeStderr();
      }
    };

    return {
      sink:        Object.freeze({
        ...RunOutput.#sinkFor(
          place, place.isTTY, columns, (format) => fill(format)),
        close
      }),
      setDefaults: (defaults) => {
        fill = this.#fillerOf(defaults);
      }
    };
  }

  /** Closes the result file, if it is a file. */
  #closeFile() {
    try {
      this.#file?.close();
    } catch (e) {
      const failure = FlanRuntimeError.ioFailureOf(
        'close', e, { path: /** @type {string} */ (this.#path) });

      if (!(failure instanceof FlanError)) {
        throw failure;
      }

      const { catalogMessage } = /** @type {*} */ (failure);

      this.#streams.noteUnhandled([catalogMessage]);
    }
  }

  /**
   * Gets the place which the result file is, for one which is not stdout.
   *
   * @param {boolean} isTTY Whether it is a terminal.
   * @returns {Place} The place.
   */
  #filePlace(isTTY) {
    return this.#noting({
      isTTY,
      write:      (text) => this.#buffer.write(text),
      writeBytes: (bytes) => {
        this.flush();
        this.#toFile((file) => {
          if (typeof file.writeBytes === 'function') {
            file.writeBytes(bytes);
          } else {
            file.write(Utf8.decode(bytes));
          }
        });
      }
    });
  }

  /**
   * Makes the function which fills in a stream's defaults in the format of a
   * value printed there ({@link StreamStyles.filled}).
   *
   * @param {FabricRecord} defaults The defaults: `width`, and `palettes`,
   *   which is absent for no color.
   * @returns {(format: PrintFormat) => PrintFormat} The function.
   */
  #fillerOf(defaults) {
    const widthValue = /** @type {*} */ (defaults.getElseNull('width'));
    const palettes   =
      /** @type {?FabricRecord} */ (defaults.getElseNull('palettes'));
    const width      = (widthValue.typeName === 'symbol')
      ? PrintFormat.UNLIMITED_WIDTH
      : Number(widthValue.value);

    /** @type {?Palette} */
    let palette = null;

    const getPalette = () => {
      if (palettes !== null) {
        palette ??= Palette.fromValue(/** @type {BaseFabricValue} */ (
          palettes.getElseNull(this.#modeFor([...palettes.keys()]))));
      }

      return palette;
    };

    return (format) =>
      StreamStyles.filled(format, () => width, getPalette);
  }

  /**
   * Picks a stream's palette by the terminal's background, if there is a
   * choice.
   *
   * @param {Array<string>} modes The color modes which it has a palette for.
   * @returns {string} The mode.
   */
  #modeFor(modes) {
    if (modes.length === 1) {
      return modes[0];
    }

    const color = this.#queryBackground();

    return (color === null) ? ColorLuma.LIGHT : ColorLuma.modeOf(color);
  }

  /**
   * Makes a place note what is written to it, for {@link #endPartialLine}.
   *
   * @param {Place} place The place.
   * @returns {Place} The place which writes there and notes it.
   */
  #noting(place) {
    const { isTTY } = place;

    const write = (/** @type {string} */ text) => {
      if (text !== '') {
        place.write(text);
        this.#partialLine.note(isTTY, text, write);
      }
    };

    const writeBytes = (/** @type {Uint8Array} */ bytes) => {
      if (bytes.length !== 0) {
        place.writeBytes(bytes);
        this.#partialLine.note(isTTY, bytes, write);
      }
    };

    return Object.freeze({ isTTY, write, writeBytes });
  }

  /**
   * Gets the place which stdout or stderr is.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {boolean} isTTY Whether it is a terminal.
   * @returns {Place} The place.
   */
  #placeOf(fd, isTTY) {
    // Each write through this writes out what is held first.
    const io = this.#streams.io;

    return this.#noting({
      isTTY,
      write:      (text) => {
        if ((fd === 1) && (this.#file === null)) {
          this.#buffer.write(text);
        } else {
          io.write(fd, text);
        }
      },
      writeBytes: (bytes) => {
        if (typeof io.writeBytes === 'function') {
          io.writeBytes(fd, bytes);
        } else {
          io.write(fd, Utf8.decode(bytes));
        }
      }
    });
  }

  /**
   * Writes to the result file, if it is a file, making a failure the runtime
   * error `IoFailed`, which has its path.
   *
   * @param {(file: *) => void} write Function which writes to the open file.
   * @throws {FlanRuntimeError} Thrown if it fails.
   */
  #toFile(write) {
    try {
      write(this.#file);
    } catch (e) {
      throw FlanRuntimeError.ioFailureOf('write', e, { path: this.#path });
    }
  }

  /**
   * Writes text which was held to the output it was held for.
   *
   * @param {string} text The text.
   */
  #writeHeld(text) {
    if (this.#file === null) {
      this.#streams.write(1, text);
    } else {
      this.#toFile((file) => file.write(text));
    }
  }

  //
  // Static members
  //

  /**
   * Opens a file to write the results to.
   *
   * @param {object} io The I/O environment.
   * @param {string} path The path.
   * @param {boolean} append Whether to add to its end.
   * @returns {object} The open file, as `io.openOutput()` gives it.
   * @throws {FlanRuntimeError} Thrown if it cannot be opened, as
   *   `FabricFileSystem` throws it.
   */
  static #open(io, path, append) {
    try {
      return io.openOutput(path, append);
    } catch (e) {
      throw FlanRuntimeError.ioFailureOf('open', e, { path });
    }
  }

  /**
   * Makes the print sink of a place.
   *
   * @param {Place} place The place.
   * @param {boolean} isTerminal Whether its stream says that it is a terminal.
   * @param {?number|undefined} columns The terminal's column count, if it
   *   reports one.
   * @param {(format: PrintFormat) => PrintFormat} fill Function which fills in
   *   what the format of a value printed there does not say.
   * @returns {PrintSink} The sink.
   */
  static #sinkFor(place, isTerminal, columns, fill) {
    /** @type {?ValuePrinter} */
    let printer = null;

    return Object.freeze({
      columns:    isTerminal ? (columns ?? null) : null,
      isTerminal,
      printStr:   (/** @type {string} */ text,
          /** @type {?PrintTextStyle} */ style) =>
        place.write(ValueFormatter.printedStringOf(text, style)),
      printValue: (/** @type {BaseFabricValue} */ value,
          /** @type {PrintFormat} */ given) => {
        const format = fill(given);

        // One printer prints every value written in the same format in a row,
        // since a program, and `fvi`'s results, mostly keep to one.
        if (!printer?.format.sameAs(format)) {
          printer = new ValuePrinter(format);
        }

        printer.print(value, place.write);
      },
      writeBytes: place.writeBytes
    });
  }

  static {
    Object.freeze(this);
  }
}
