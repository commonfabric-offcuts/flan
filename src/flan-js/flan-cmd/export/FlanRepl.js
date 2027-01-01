import {
  CommandLinePrelude, HostGrants, ProgramChecks, SpanLocations,
  StandardStreams, StreamStyles, TtyOptions
} from '@this/cli-common';
import {
  FlanArgError, FlanError, FlanRuntimeError, LineLocator, SourceName
} from '@this/error';
import {
  ReplSession, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import {
  FabricFileSystem, FabricInputStream, FabricOutputStream, FabricVats
} from '@this/std-core';
import { PrintFormat, TextPrintSink } from '@this/std-print';
import { StringUtil } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */

/**
 * Runtime-neutral interactive session for the `flan` CLI: owns a {@link Vat}
 * and {@link ReplSession}, parses each entry with `FlanParser.parseReplEntry()`
 * and the command-line prelude, prints non-`void` values in the `debug` form
 * with objects' state (styled per `--tty`), formats syntax and runtime errors
 * without ending the session, restores the pre-entry checkpoint on vat-ending
 * errors (limits or engine failures such as stack overflow) and `Ctrl-C`
 * interrupts, reports `intrinsics.exit` status codes, and ends the session once
 * an entry has closed `stdin`, `stdout`, or `stderr`.
 */
export class FlanRepl {
  /** @type {object} The host I/O environment (see `FlanCmd.run()`). */
  #io;

  /** @type {StreamStyles} The stdout and stderr stream styles. */
  #styles;

  /**
   * @type {?{ r: number, g: number, b: number }|undefined} The terminal's
   * background color, `null` for no answer, if {@link #warmStyles} was given
   * it; otherwise `undefined`.
   */
  #background = undefined;

  /** @type {import('@this/flan-exec').ImportSources} Host import resolution. */
  #imports;

  /** @type {StandardStreams} The session's writes to stdout and stderr. */
  #streams;

  /** @type {?Vat} The active vat, or `null` after {@link #close}. */
  #vat = null;

  /** @type {?ReplSession} The active session, or `null` after close. */
  #session = null;

  /**
   * @type {Map<string, string>} Entry source texts by entry path
   * (`(entry #1)`, `(entry #2)`, ...), so runtime errors arising in functions
   * defined by earlier entries locate cleanly.
   */
  #sources = new Map();

  /** @type {number} Sequence number for entry source paths. */
  #entryCount = 0;

  /**
   * @type {boolean} Whether the current entry wrote output to stdout or stderr
   * whose last character was not a newline.
   */
  #wrotePartialLine = false;

  /**
   * Constructs an instance.
   *
   * @param {object} io The host I/O environment (see `FlanCmd.run()`).
   * @param {{ tty?: TtyOptions }} [options] Session options: `tty`, the parsed
   *   `--tty` options (`TtyOptions.DEFAULT` by default).
   */
  constructor(io, options = {}) {
    if ((io === null) || (typeof io !== 'object')) {
      throw FlanArgError.mustBe('io', 'object');
    } else if (!Array.isArray(io.argv)
        || !io.argv.every((a) => typeof a === 'string')) {
      throw FlanArgError.mustBe('io.argv', 'Array<string>');
    }

    const { tty = TtyOptions.DEFAULT } = options;

    if (!(tty instanceof TtyOptions)) {
      throw FlanArgError.mustBe('tty', 'TtyOptions');
    }

    // Each write as `StandardStreams` does it: one which finds the reader
    // of stdout or stderr gone ends the session, and one which fails
    // otherwise is a runtime error. Nothing is held back.
    const streams = new StandardStreams(io);
    const hostIo  = streams.io;

    this.#streams = streams;
    streams.endLineBy(() => {
      if (this.#wrotePartialLine) {
        this.#io.write(2, '\n');
      }
    });

    /**
     * @param {number} fd The stream descriptor.
     * @param {string} text The text.
     * @returns {void}
     */
    const trackedWrite = (fd, text) => {
      if (text.length !== 0) {
        this.#wrotePartialLine = !text.endsWith('\n');
      }

      hostIo.write(fd, text);
    };

    const writeBytes = (typeof hostIo.writeBytes === 'function')
      ? (/** @type {number} */ fd, /** @type {Uint8Array} */ bytes) => {
        if (bytes.length !== 0) {
          this.#wrotePartialLine = (bytes[bytes.length - 1] !== 0x0a);
        }

        hostIo.writeBytes(fd, bytes);
      }
      : undefined;

    this.#io = Object.freeze({ ...hostIo, write: trackedWrite, writeBytes });

    const askTerminal     = StreamStyles.backgroundQueryOf(this.#io);
    const queryBackground = () => (
      (this.#background === undefined) ? askTerminal() : this.#background);
    const noopFlush       = () => { /* Interactive writes are unbuffered. */ };

    this.#styles  = StreamStyles.forIo(tty, this.#io, queryBackground);
    this.#imports = StandardImports.of({
      stdout:     FlanRepl.#sinkFor(1, this.#io, this.#styles),
      stderr:     Object.freeze({
        ...FlanRepl.#sinkFor(2, this.#io, this.#styles),
        close: () => streams.closeStderr()
      }),
      stdin:      HostGrants.stdinOf(this.#io, noopFlush),
      fileSystem: HostGrants.fileOpenerOf(this.#io, noopFlush),
      vats:       VatMaker.STANDARD,
      terminal:   this.#io.terminal ?? null,
      debugger:   true,
      args:       [],
      argv:       this.#io.argv,
      env:        this.#io.env ?? {}
    });

    this.#startVat();
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the session has been closed. */
  get closed() {
    return this.#vat === null;
  }

  /**
   * @returns {boolean} Whether {@link #warmStyles} needs the terminal's
   * background color.
   */
  get needsBackground() {
    return this.#styles.needsBackground;
  }

  /**
   * Closes the session, finishing its vat, closing open files, and ending
   * child vats. Idempotent.
   */
  close() {
    this.#endVat();
  }

  /**
   * Ends the output of the session, closing it if it is not closed: reports
   * each file which couldn't be closed, and closes stdout and stderr (see
   * `StandardStreams.end()`). Nothing is to be written after this.
   *
   * @param {number} status The exit status of the session.
   * @returns {number} The exit status: `1` if anything couldn't be closed, and
   *   otherwise `status`.
   */
  end(status) {
    this.close();

    return this.#streams.end(status);
  }

  /**
   * Evaluates one entry of Flan text in the session: parses it, checks for
   * unbound variables, runs it (printing any non-`void` value to stdout), and
   * reports errors to stderr without ending the session. However the entry
   * ended, if `stdin`, `stdout`, or `stderr` is closed after it, the session
   * ends, since it reads its entries from the one and writes to the others. A
   * file which couldn't be closed, and which no call told the entry of, is
   * reported after the entry's own error.
   *
   * @param {string} text The entry text.
   * @param {{ run?: (fn: () => ?BaseFabricValue) => ?BaseFabricValue }}
   *   [options] Optional evaluation wrapper (`run`), e.g. to enable `SIGINT`
   *   interruption in a Node terminal.
   * @returns {{ exitStatus: ?number, wrotePartialLine: boolean }} The exit
   *   status if the entry ended the session, via `intrinsics.exit.break(...)`
   *   or by closing a standard stream (otherwise `null`), and whether the
   *   entry left stdout/stderr mid-line.
   */
  evaluate(text, options = {}) {
    if (this.#vat === null) {
      throw FlanArgError.mustBe('session', 'an open `FlanRepl`');
    }

    this.#wrotePartialLine = false;

    const vat     = this.#vat;
    const outcome = this.#evaluateEntry(text, options);

    // If the session has ended, what is left is reported as it does.
    if (this.#vat !== null) {
      for (const error of vat.takeUnhandledErrors()) {
        this.#writeError(this.#formatError(error));
      }
    }

    const result = this.#result(outcome.exitStatus);

    return ((result.exitStatus === null) && this.#endIfStreamClosed())
      ? this.#result(FlanRepl.#STREAM_CLOSED_STATUS)
      : result;
  }

  /**
   * Resolves stream styles once up front so any terminal background query runs
   * before the line editor reads the terminal.
   *
   * @param {?{ r: number, g: number, b: number }} [background] The terminal's
   *   background color, or `null` for no answer, where the caller has asked for
   *   it. Where it is not given, and is needed, the host's
   *   `queryBackground()` is asked.
   */
  warmStyles(background = undefined) {
    this.#background = background;
    this.#styles.formatFor(1, FlanRepl.#RESULT_FORMAT);
    this.#styles.formatFor(2, FlanRepl.#RESULT_FORMAT);
  }

  /**
   * Ends the session if `stdin`, `stdout`, or `stderr` is closed, with a
   * message which names what is. If `stderr` is closed, there is nowhere to
   * write the message, so it never names `stderr`.
   *
   * @returns {boolean} Whether the session ended.
   */
  #endIfStreamClosed() {
    const vat    = /** @type {Vat} */ (this.#vat);
    const closed = ['stdin', 'stdout', 'stderr'].filter((name) => {
      const stream = vat.capabilityElseNull(name);

      return ((stream instanceof FabricInputStream)
        || (stream instanceof FabricOutputStream)) && stream.closed;
    });

    if (closed.length === 0) {
      return false;
    }

    const names = closed.map((name) => `\`${name}\``).join(' and ');
    const verb  = (closed.length === 1) ? 'is' : 'are';

    this.#writeError(
      `${FlanRepl.#STREAMS_REQUIRED} ${names} ${verb} now closed.`);
    this.#endVat();

    return true;
  }

  /**
   * Ends the active vat, closing open files and ending child vats.
   */
  #endVat() {
    const vat = this.#vat;

    if (vat === null) {
      return;
    }

    const fileSystem = vat.capabilityElseNull('fileSystem');
    const vats       = vat.capabilityElseNull('vats');

    this.#vat     = null;
    this.#session = null;
    vat.finish();

    const unhandled = [
      ...vat.takeUnhandledErrors(),
      ...((fileSystem instanceof FabricFileSystem)
        ? fileSystem.closeAll()
        : []),
      ...((vats instanceof FabricVats) ? vats.endAll() : [])
    ];

    this.#streams.noteUnhandled(unhandled.map((e) => this.#formatError(e)));
  }

  /**
   * Evaluates one entry, for {@link #evaluate}.
   *
   * @param {string} text The entry text.
   * @param {{ run?: (fn: () => ?BaseFabricValue) => ?BaseFabricValue }}
   *   options The options of {@link #evaluate}.
   * @returns {{ exitStatus: ?number, wrotePartialLine: boolean }} The outcome.
   */
  #evaluateEntry(text, options) {
    const vat     = /** @type {Vat} */ (this.#vat);
    const trimmed = StringUtil.trim(text);

    if (trimmed === '') {
      return Object.freeze({ exitStatus: null, wrotePartialLine: false });
    }

    const commandMatch = FlanRepl.#COMMAND_PATTERN.exec(trimmed);

    if (commandMatch !== null) {
      return this.#runCommand(commandMatch[1]);
    }

    const session = /** @type {ReplSession} */ (this.#session);
    const path    = SourceName.ofEntry(++this.#entryCount);
    const prelude = [
      ...CommandLinePrelude.IMPORTS, ...session.namespaceImports
    ];

    let parsed;
    let unbound;

    try {
      parsed  = FlanParser.parseReplEntry(
        text, path, session.priorBindings, prelude);
      unbound = ProgramChecks.allUnboundOf(
        parsed.program, session.boundNames)[0] ?? null;
    } catch (e) {
      // Nothing of the entry has run, so there is no checkpoint to restore.
      this.#writeError(this.#formatError(e));
      return this.#result(null);
    }

    const { program, topBlocks } = parsed;

    if (unbound !== null) {
      const location = (unbound.span === null)
        ? null
        : SpanLocations.locationOf(
          new LineLocator(text), path, unbound.span);

      this.#writeError((location === null)
        ? `flan: ${unbound.message}`
        : `${location}: ${unbound.message}`);
      return this.#result(null);
    }

    this.#sources.set(path, text);

    let printing = false;

    try {
      const value = session.evaluate(program, {
        topBlocks,
        run: options.run
      });

      if (value !== null) {
        printing = true;
        const run    = options.run ?? ((/** @type {() => *} */ fn) => fn());
        const stdout = /** @type {FabricOutputStream} */
          (vat.capabilityElseNull('stdout'));

        run(() => {
          stdout.writeValue(value, FlanRepl.#RESULT_FORMAT);
          return null;
        });
      }

      return this.#result(null);
    } catch (e) {
      return this.#handleError(e, vat, printing);
    }
  }

  /**
   * Formats an error, looking up the source text of the entry where a runtime
   * error's span originated (including functions defined in earlier entries). A
   * span of any other source has no text here, and neither does one with no
   * path, or one of another vat's code, such as a child vat's program. An error
   * which is not a `FlanError`, such as a stack overflow's `RangeError`, is a
   * failure of the engine, formatted as the problem `EngineFailure`.
   *
   * @param {*} error The thrown value.
   * @returns {string} The formatted error line.
   */
  #formatError(error) {
    if (!(error instanceof FlanError)) {
      return FlanRuntimeError.engineFailure(error).message;
    } else if ((error instanceof FlanRuntimeError) && (error.span !== null)) {
      const path = error.span.path ?? null;
      const text = ((path !== null) && this.#vat?.hasStackOf(error))
        ? (this.#sources.get(path) ?? null)
        : null;

      return SpanLocations.messageOf(
        error, (text === null) ? null : new LineLocator(text), path);
    }

    return error.message;
  }

  /**
   * Handles an error thrown during entry evaluation.
   *
   * @param {*} error The thrown value.
   * @param {Vat} vat The vat it ran in.
   * @param {boolean} printing Whether the error occurred while printing the
   *   completed entry's value rather than while evaluating the entry.
   * @returns {{ exitStatus: ?number, wrotePartialLine: boolean }} The outcome.
   */
  #handleError(error, vat, printing) {
    const status = vat.exitStatusOf(error);

    if (status !== null) {
      this.#endVat();
      return this.#result(status);
    }

    if ((/** @type {*} */ (error))?.code === 'ERR_SCRIPT_EXECUTION_INTERRUPTED') {
      if (printing) {
        this.#writeError('Interrupted while printing.');
      } else {
        this.#writeError('Interrupted.');
        this.#writeError(FlanRepl.#RESTORED_NOTE);
      }

      return this.#result(null);
    }

    if (ReplSession.endsVat(error)) {
      this.#writeError(this.#formatError(error));

      if (!printing) {
        this.#writeError(FlanRepl.#RESTORED_NOTE);
      }

      return this.#result(null);
    }

    this.#writeError(this.#formatError(error));
    return this.#result(null);
  }

  /**
   * Makes the frozen result object for {@link #evaluate}.
   *
   * @param {?number} exitStatus The exit status, or `null`.
   * @returns {{ exitStatus: ?number, wrotePartialLine: boolean }} The result.
   */
  #result(exitStatus) {
    return Object.freeze({
      exitStatus,
      wrotePartialLine: this.#wrotePartialLine
    });
  }

  /**
   * Handles a slash command without incrementing `#entryCount` or updating `_`.
   *
   * @param {string} name The command name (without the leading `/`).
   * @returns {{ exitStatus: ?number, wrotePartialLine: boolean }} The outcome.
   */
  #runCommand(name) {
    switch (name) {
      case 'exit': {
        this.#endVat();
        return this.#result(0);
      }

      case 'help': {
        this.#io.write(1, FlanRepl.#HELP_TEXT);
        return this.#result(null);
      }

      default: {
        this.#writeError(`Unknown command: \`/${name}\`. Try \`/help\`.`);
        return this.#result(null);
      }
    }
  }

  /**
   * Starts a fresh vat and {@link ReplSession}.
   */
  #startVat() {
    this.#vat     = new Vat(this.#imports);
    this.#session = new ReplSession(this.#vat);
  }

  /**
   * Writes an error line to stderr, ensuring it begins on a fresh line if the
   * entry previously wrote partial output.
   *
   * @param {string} message The message line (without trailing newline).
   */
  #writeError(message) {
    if (this.#wrotePartialLine) {
      this.#io.write(2, '\n');
    }

    this.#io.write(2, `${message}\n`);
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matches a REPL slash command after trimming surrounding
   * whitespace from the whole entry: a single line of `/` followed by a name
   * starting with an ASCII letter and continuing with ASCII letters, digits,
   * or `-`. Anything else is passed to Flan.
   *
   * This leaves future regex literals alone (a regex literal must end with `/`
   * and optional flags, so `/exit/` and `/exit/.test(s)` never match, while
   * bare `/exit` cannot be a complete regex) and leaves division alone (no
   * expression starts with `/`). Commands taking arguments would need separate
   * design before being added, since forms like `/load a/b` are ambiguous with
   * regexes.
   */
  static #COMMAND_PATTERN = /^\/([A-Za-z][A-Za-z0-9-]*)$/;

  /** @type {string} Help text printed by `/help`. */
  static #HELP_TEXT = [
    '/exit   Exit the session',
    '/help   Print this help message',
    '',
    'Keys:',
    '  Enter           Evaluate the entry',
    '  Opt-Enter       Add a new line to the entry',
    '  Up / Down       Move within a multi-line entry, or through history',
    '  Ctrl-C          Clear entry, interrupt, or press twice to exit',
    '  Ctrl-D          Exit the session (on an empty line)',
    ''
  ].join('\n');

  /**
   * @type {string} Note written to stderr whenever an entry's checkpoint is
   * restored (on a vat-ending crash or `Ctrl-C` during evaluation).
   */
  static #RESTORED_NOTE = 'Note: Checkpoint restored from before this entry.';

  /**
   * @type {PrintFormat} The format printed entry values use: `debug`, indented,
   * showing user-defined objects' state (matching `flan --eval`).
   */
  static #RESULT_FORMAT = PrintFormat.DEFAULT.withState();

  /**
   * @type {string} The start of the message of a session which ends since an
   * entry has closed a standard stream, before what says which is closed.
   */
  static #STREAMS_REQUIRED = 'Exiting: Flan\'s interactive mode requires all of '
    + '`stdin`, `stdout`, and `stderr` to be open.';

  /**
   * @type {number} The exit status of a session which ends since an entry has
   * closed a standard stream.
   */
  static #STREAM_CLOSED_STATUS = 1;

  /**
   * Makes a print sink for stdout (`1`) or stderr (`2`), styled per `styles`.
   *
   * @param {number} fd The stream descriptor (`1` or `2`).
   * @param {object} io The I/O environment.
   * @param {StreamStyles} styles The stream styles.
   * @returns {{ printStr: Function, printValue: Function,
   *   writeBytes: (Function|undefined), isTerminal: boolean,
   *   columns: ?number }} The sink.
   */
  static #sinkFor(fd, io, styles) {
    const sink = new TextPrintSink((t) => io.write(fd, t));

    /**
     * @param {Uint8Array} bytes The bytes.
     * @returns {void}
     */
    const writeBytes = (typeof io.writeBytes === 'function')
      ? (bytes) => io.writeBytes(fd, bytes)
      : undefined;

    /**
     * @param {string} text The text.
     * @param {?PrintTextStyle} style The style, or `null` for none.
     * @returns {void}
     */
    const printStr = (text, style) => sink.printStr(text, style);

    /**
     * @param {BaseFabricValue} value The value.
     * @param {PrintFormat} format The program's format.
     * @returns {void}
     */
    const printValue = (value, format) =>
      sink.printValue(value, styles.formatFor(fd, format));

    const isTerminal = Boolean((fd === 1) ? io.isTTY : io.stderrIsTTY);
    const columns    = isTerminal
      ? (((fd === 1) ? io.columns : io.stderrColumns) ?? null)
      : null;

    return Object.freeze({
      printStr, printValue, writeBytes, isTerminal, columns
    });
  }

  static {
    Object.freeze(this);
  }
}
