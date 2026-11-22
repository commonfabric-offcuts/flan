import {
  AnsiRenderer, BaseFabricValue, Environment, FabricGlobals, FabricString,
  FabrivalArgumentError, FabrivalError, FabrivalRuntimeError,
  FabrivalSyntaxError, Fval1Parser, Fvj1Parser, JsonParser, JsoncParser,
  PrintFormat, Program, StringUtil, Utf8Decoder, ValueFormatter, ValuePrinter,
  Vat
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { Destination } from '#p/Destination';
import { Exit } from '#p/Exit';
import { IncrementalWrites } from '#p/IncrementalWrites';
import { Options } from '#p/Options';
import { OutputBuffer } from '#p/OutputBuffer';
import { ReadFormat } from '#p/ReadFormat';
import { Source } from '#p/Source';
import { TtyOptions } from '#p/TtyOptions';
import { WriteFormat } from '#p/WriteFormat';

/** @typedef {import('@this/fabrival').PrintTextStyle} PrintTextStyle */

/**
 * One run of `fvi`, for `Fvi.run()`. An instance is the state of one run:
 * {@link FviRunner.fromArgs} makes one from the command line, settling
 * everything that comes before reading any input (the output, the file named
 * by `--write-to` or `--append-to`, opened included), {@link #run} reads the
 * input and writes the results, and {@link #finish} writes what is held and
 * closes the output.
 */
export class FviRunner {
  /**
   * @type {object} The I/O environment, with `write(1, ...)` writing to the
   * output through {@link #buffer} (see {@link FviRunner.#bufferedIo}).
   */
  #io;

  /** @type {Destination} Where the results go. */
  #output;

  /** @type {OutputBuffer} The results not yet written to the output. */
  #buffer;

  /** @type {Options} The options. */
  #options;

  /** @type {Program} The program: the statements to evaluate. */
  #program;

  /**
   * @type {ValuePrinter} What prints the results: the printer for the format
   * which the options and the facts about the output resolve to
   * (`Options#printOptions()`). It is a printer like the one a program's
   * `printValue()` call gets for its own options.
   */
  #printer;

  /**
   * @type {boolean} Whether the output is treated as a terminal, by the one
   * determination of that (`TtyOptions#isTerminal()`).
   */
  #isTerminal;

  /**
   * @type {Environment} The environment each evaluation starts from: the
   * standard global environment of the run's one vat, with `globals` bound.
   */
  #baseEnv;

  /**
   * @type {boolean} Whether the results go to standard output (and not to a
   * file that `--write-to` or `--append-to` names), in which case what a
   * program prints to `stdout` goes among them.
   */
  #resultsToStdout;

  /**
   * @type {boolean} Whether what has been written to the output of the
   * value being printed there ends a line (as it does when nothing has
   * been).
   */
  #lineEnded = true;

  /**
   * @type {(text: string) => void} Passes on a piece of the text of a value
   * printed to where the results go: writes it to the output, and notes
   * whether it ends a line. One function for the whole run, so that the
   * results' printer keeps one sink for it.
   */
  #passOn = (text) => {
    this.#io.write(1, text);
    this.#lineEnded = text.endsWith('\n');
  };

  /**
   * Constructs an instance, the state of one run, from what the command line
   * settles before any input is read. Use {@link FviRunner.fromArgs}, which
   * makes one.
   *
   * @param {object} io The I/O environment, with `write(1, ...)` writing to
   *   the output through `buffer`.
   * @param {Destination} output Where the results go.
   * @param {OutputBuffer} buffer The results not yet written to the output.
   * @param {Options} options The options.
   * @param {Program} program The program.
   * @param {ValuePrinter} printer What prints the results.
   * @param {boolean} isTerminal Whether the output is treated as a
   *   terminal.
   * @param {Environment} baseEnv The environment each evaluation starts from.
   */
  constructor(io, output, buffer, options, program, printer, isTerminal,
      baseEnv) {
    this.#io         = io;
    this.#output     = output;
    this.#buffer     = buffer;
    this.#options    = options;
    this.#program    = program;
    this.#printer    = printer;
    this.#isTerminal = isTerminal;
    this.#baseEnv    = baseEnv;

    this.#resultsToStdout = (options.outputPath === '-');
  }

  //
  // Instance members
  //

  /**
   * Ends the run, however it ended: writes the results held, and closes the
   * output.
   */
  finish() {
    try {
      this.#buffer.flush();
    } finally {
      this.#output.close();
    }
  }

  /**
   * Runs the tool over its input, exiting by throwing {@link Exit}.
   *
   * @returns {number} The exit status, when the run gets to its natural end.
   */
  run() {
    const io      = this.#io;
    const options = this.#options;
    const baseEnv = this.#baseEnv;

    // With `--no-read`, the list is evaluated exactly once.
    if (options.noRead) {
      this.#writeResults(baseEnv, null);
      return 0;
    }

    // Sources to process. Each `--read-value` is exactly one value; each file
    // is a series (the `multi` variant) or exactly one value (`whole-file`).
    const readFormat = options.readFormat;
    const sources    = (options.values !== null)
      ? options.values.map((text, i) => Source.forValue(i + 1, text))
      : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
        .map((path) => Source.forPath(path, readFormat.wholeFile));

    for (const source of sources) {
      const text = this.#textOf(source);

      try {
        const values = FviRunner.#valuesOf(text, source, readFormat);

        for (const value of values) {
          const env = baseEnv.with(FviRunner.#ITEM_VARIABLE, value);
          this.#writeResults(env, source.name);
        }
      } catch (e) {
        if (e instanceof FabrivalError) {
          io.write(2, `${FviRunner.#formatError(e, source.name)}\n`);
          throw new Exit(1);
        }
        throw e;
      }
    }

    return 0;
  }

  /**
   * Evaluates each expression in an environment, printing each result as it
   * is produced, to where the results go, by {@link #printValue}: the call a
   * program's `printValue()` comes to, with the results' printer. Reports a
   * runtime error, which ends the run with status 1.
   *
   * @param {Environment} env The environment: the standard global
   *   environment, with `globals` bound, and `it` bound to the value read
   *   (not with `--no-read`).
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   */
  #writeResults(env, sourceName) {
    const printer = this.#printer;

    try {
      // A declaration yields nothing, and an expression which produces no
      // value yields `null`: either way there is nothing to write.
      for (const result of this.#program.results(env)) {
        if (result !== null) {
          this.#printValue(FviRunner.#RESULTS, printer, result);
        }
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        this.#io.write(2, `${FviRunner.#formatError(e, sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Indicates whether a place to print to is where the results go: it is
   * {@link FviRunner.#RESULTS} itself, or `stdout` (`1`) when no
   * `--write-to` or `--append-to` names a file.
   *
   * @param {number} target The place: {@link FviRunner.#RESULTS}, or one of
   *   the vat's streams, `stdout` (`1`) or `stderr` (`2`).
   * @returns {boolean} `true` iff it is.
   */
  #isResults(target) {
    return (target === FviRunner.#RESULTS)
      || ((target === 1) && this.#resultsToStdout);
  }

  /**
   * Writes text to a place to print to. Text for where the results go is
   * written into the output's buffer, in its place among the results; for
   * `stdout` or `stderr` when that is elsewhere, the results held are
   * written first and the text goes straight to its stream, so that
   * everything comes out in the order it was produced.
   *
   * @param {number} target The place (see {@link #isResults}).
   * @param {string} text The text.
   */
  #print(target, text) {
    if (text === '') {
      // Nothing to write, and so nothing has been written.
      return;
    } else if (this.#isResults(target)) {
      this.#io.write(1, text);
    } else {
      this.#io.writeOutside(target, text);
    }
  }

  /**
   * Prints a string's content to a stream, as it is: a stream's
   * `printStr()`. It is plain text unless the program asked for a style,
   * which is the program's to ask for: the stream and the `--tty` option
   * have nothing to do with it.
   *
   * @param {number} target The stream, `stdout` (`1`) or `stderr` (`2`).
   * @param {string} text The text.
   * @param {?PrintTextStyle} style The style, or `null` for plain text.
   */
  #printStr(target, text, style) {
    this.#print(target, ValueFormatter.printedStringOf(text, style));
  }

  /**
   * Prints a value to a place, by a printer, followed by a newline. This is
   * what a stream's `printValue()` comes to (the printer being the one for
   * the program's options) and what writes each result (the printer being
   * {@link #printer}): the same call, so that a result is written exactly as
   * a program would print it with the options the run resolved.
   *
   * How the text is written is the printer's to say, by its format's
   * `incrementalWrites` (`ValuePrinter#print()`): made whole and then
   * written, so that a value which cannot be written in the format writes
   * nothing; or written as it is made, in which case the text made before a
   * value was found not to be writable is written. The place has no say in
   * it. The one thing done for where the results go is this: if the value
   * cannot be written and the output is treated as a terminal, a newline is
   * written if the text written of the value did not end with one, so that
   * whatever is written there next, the error message included, starts on a
   * fresh line. The error goes on to the caller as it was thrown.
   *
   * @param {number} target The place (see {@link #isResults}).
   * @param {ValuePrinter} printer The printer.
   * @param {BaseFabricValue} value The value.
   */
  #printValue(target, printer, value) {
    if (!this.#isResults(target)) {
      printer.print(value, (text) => this.#print(target, text));
      return;
    }

    this.#lineEnded = true;

    try {
      printer.print(value, this.#passOn);
    } catch (e) {
      if (!this.#lineEnded && this.#isTerminal) {
        this.#io.write(1, '\n');
      }

      throw e;
    }
  }

  /**
   * Gets the text of a source, for a parser: as given for a `--read-value`
   * source, or, for a file or stdin, as an iterator of chunks of text, which
   * reads and decodes the input incrementally as the parser consumes it, so
   * that each value is processed as soon as it has been read. Reports a file
   * that cannot be opened, and ends the run with status 1.
   *
   * @param {Source} source The source.
   * @returns {string|Iterator<string>} The text, or the chunks.
   */
  #textOf(source) {
    if (source.hasText) {
      return source.text;
    }

    let input;

    try {
      input = this.#io.openSource(source.path);
    } catch (e) {
      this.#io.write(2, `fvi: ${source.name}: ${e.message}\n`);
      throw new Exit(1);
    }

    return FviRunner.#readChunks(input, source.name);
  }

  //
  // Static members
  //

  /** @type {string} Usage summary, for `--help`. */
  static #USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<statements> [<arg> ...]]
       fvi [<option> ...] --load-from=<path> [<option> ...] [--] [<arg> ...]
       fvi --help
       fvi --version

Reads FabricValue text, evaluates a statement list (default: \`it\`, the
value itself) against each value, and writes each expression's result. The
arguments after the statements (with \`--load-from\`, all the non-option
arguments) are \`globals.args\`.

Input:
  --read-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`,
                            \`jsonc\`, or \`string\`. Variants, comma-separated:
                            \`multi\` (default) or \`whole-file\`; for
                            \`string:multi\` also \`newline-separated\` (default),
                            \`newline-terminated\`, \`null-separated\`, or
                            \`null-terminated\`.
  --read-from=<path>        Read this file instead of stdin (\`-\`). Repeatable
                            with \`multi\`.
  --read-value=<value>      Take this value instead of reading. Repeatable.
  --no-read                 Read no input; evaluate the statements once.
  --arg-format=<format>     How each <arg> becomes a value: \`string\` (default),
                            \`fval1\`, \`fvj1\`, \`json\`, or \`jsonc\`.

Evaluation:
  --load-from=<path>        Load the statement list from this file instead
                            of taking it from the arguments.

Output:
  --write-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`,
                            \`jsonc\`, or \`debug\`. Variants, comma-separated:
                            \`simple-indented\` (default), \`compact\`, and
                            \`prefixed\`; variants alone mean \`fval1:\` and them.
  --write-to=<path>         Write the results to this file instead of stdout
                            (\`-\`), emptying it first.
  --append-to=<path>        Append the results to this file instead.
  --incremental-writes=<mode>
                            \`on\` (write each result as it is made), \`off\`
                            (make it whole, then write it), or \`auto\`
                            (default: \`on\` when the output is treated as a
                            terminal).

Terminal output:
  --tty=<record>            The tty options, as a record in FVAL, or
                            \`@<path>\` to read the record from a file, or
                            \`none\` to treat the output as not a terminal
                            (no color and no layout). Keys, all optional:
                              color: \`@auto\` (default), \`@none\`, or a depth
                                (\`@ansi16\`, \`@xterm256\`, \`@rgb\`).
                              colorMode: \`@auto\` (default), \`@light\`, or
                                \`@dark\`: which default palette.
                              paletteOverrides: a palette record, laid
                                over the default palette.
                              width: \`@auto\` (default: the terminal's),
                                \`@none\`, or ${AnsiRenderer.MIN_WIDTH} through ${AnsiRenderer.MAX_WIDTH} columns.

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

  /** @type {number} How many bytes to read from an input at a time. */
  static #READ_CHUNK_SIZE = 65536;

  /**
   * @type {string} The name of the variable bound to each value read, which
   * is also the statement list when none is given.
   */
  static #ITEM_VARIABLE = 'it';

  /**
   * @type {string} What an error in a program given on the command line is
   * located in, where a program from a file has its path.
   */
  static #PROGRAM_LABEL = 'program';

  /**
   * @type {number} The place to print to which is where the results go
   * (the others being the vat's streams, `1` for `stdout` and `2` for
   * `stderr`): standard output, or the file which `--write-to` or
   * `--append-to` names.
   */
  static #RESULTS = 0;

  /**
   * Makes the run a command line asks for, settling everything that comes
   * before reading any input: writes the usage for `--help` or the version
   * for `--version`, to stdout; and otherwise parses the options (reading the
   * files they name), parses the statements and checks the variables they
   * mention, makes the arguments after the expression into values, and then
   * opens the output and, by what it is, resolves how the results are
   * printed and decides whether they are written whole or as they are made.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment (see `Fvi.run()`).
   * @param {number} outputBufferSize How much output text, in UTF-16 code
   *   units, to hold before writing it.
   * @returns {FviRunner} The run.
   * @throws {Exit} Thrown to end the run: with status 0 after `--help` or
   *   `--version`, and with status 2 for a usage error.
   */
  static fromArgs(args, io, outputBufferSize) {
    // `--help` and `--version` take precedence over everything else,
    // including otherwise-invalid arguments. Only arguments before a `--`
    // count.
    const optionArgs =
      args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);

    if (optionArgs.includes('--help')) {
      io.write(1, `${FviRunner.#USAGE}\n`);
      throw new Exit(0);
    } else if (optionArgs.includes('--version')) {
      io.write(1, `fvi ${io.version}\n`);
      throw new Exit(0);
    }

    const options = FviRunner.#parseArgs(args, io);
    let   program;

    try {
      // A program from the command line has no path, so its errors are
      // located in `program`, as an input's are in its source.
      program = Program.parse(
        options.expression, options.loadFrom ?? FviRunner.#PROGRAM_LABEL);
    } catch (e) {
      if (e instanceof FabrivalError) {
        FviRunner.#usageError(io, e.message);
      }
      throw e;
    }

    // The whole run is one vat. The environment is its standard global
    // environment, in which we always bind `globals`, and bind `it` to
    // each value read, or not at all with `--no-read`. Every variable the
    // expressions mention must be one of those, which we check before
    // reading any input.
    //
    // The vat's streams print through the run, which does not exist until
    // the output is open, so their ports reach it through `late`.
    const noRead    = options.noRead;
    const late      = { runner: /** @type {?FviRunner} */ (null) };
    const portFor   = (/** @type {number} */ fd) => Object.freeze({
      printStr: (/** @type {string} */ text,
          /** @type {?PrintTextStyle} */ style) => {
        /** @type {FviRunner} */ (late.runner).#printStr(fd, text, style);
      },
      printValue: (/** @type {BaseFabricValue} */ value,
          /** @type {PrintFormat} */ format) => {
        /** @type {FviRunner} */ (late.runner).#printValue(
          fd, new ValuePrinter(format), value);
      }
    });
    const globalEnv =
      new Vat({ stdout: portFor(1), stderr: portFor(2) }).globalEnvironment;
    const bound     = [
      ...globalEnv.names, 'globals',
      ...(noRead ? [] : [FviRunner.#ITEM_VARIABLE])
    ];

    for (const name of program.freeVariables) {
      if (!bound.includes(name)) {
        const hint = (noRead && (name === FviRunner.#ITEM_VARIABLE))
          ? ' (there is no input with `--no-read`)'
          : '';
        FviRunner.#usageError(io, 'Unbound variable: '
          + `\`${Environment.referenceTextOf(name)}\`${hint}.`);
      }
    }

    // We make the arguments after the expression into values before reading
    // any input; one that does not parse is a usage error.
    const baseEnv = globalEnv.with('globals', FabricGlobals.from({
      env:  io.env ?? {},
      argv: io.argv,
      args: FviRunner.#argValues(options, io)
    }));

    // Every check of the command line has now been made; open the output,
    // and settle what depends on it.
    const { outputPath, appendOutput } = options;
    const output = FviRunner.#openOptionFile(io,
      appendOutput ? 'append-to' : 'write-to', outputPath,
      () => Destination.open(io, outputPath, appendOutput));

    const printer    = FviRunner.#printerFor(options, io, output);
    const isTerminal = options.tty.isTerminal({ isTTY: output.isTTY });
    const buffer     =
      new OutputBuffer((text) => output.write(text), outputBufferSize);

    const runner = new FviRunner(FviRunner.#bufferedIo(io, buffer), output,
      buffer, options, program, printer, isTerminal, baseEnv);

    late.runner = runner;

    return runner;
  }

  /**
   * Makes the I/O environment that a run does its I/O through after the
   * command line is settled: the given one, with `write(1, ...)` writing to
   * the output, held in an {@link OutputBuffer} and written in batches. We
   * flush the held output before each read of an input, so that whoever
   * reads the output sees the results of all the input read so far, whether
   * or not more is on its way; and before writing anything to stderr, so
   * that the results before an error message come before it. ({@link
   * #finish} flushes it at the end, however the run ends.)
   *
   * @param {object} io The I/O environment.
   * @param {OutputBuffer} buffer The buffer for the output.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIo(io, buffer) {
    const write = (fd, text) => {
      if (fd === 1) {
        buffer.write(text);
      } else {
        buffer.flush();
        io.write(fd, text);
      }
    };

    const openSource = (path) => {
      const input = io.openSource(path);

      return Object.freeze({
        read: (bytes) => {
          buffer.flush();
          return input.read(bytes);
        },
        close: () => input.close()
      });
    };

    // A write to stdout or stderr itself, whatever the output is: the
    // output held goes first, as before a write to stderr.
    const writeOutside = (fd, text) => {
      buffer.flush();
      io.write(fd, text);
    };

    return Object.freeze({ ...io, write, writeOutside, openSource });
  }

  /**
   * Parses the command line.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment, for opening the files options
   *   name and for reporting a usage error.
   * @returns {Options} The parsed options.
   */
  static #parseArgs(args, io) {
    let   readFormat  = ReadFormat.DEFAULT;
    let   writeFormat = WriteFormat.DEFAULT;
    let   noRead      = false;
    const readFrom    = [];
    let   values      = null;
    let   expression  = null;
    let   loadFrom    = null;
    let   argsStarted = false;
    const extraArgs   = [];
    let   argFormat  = ArgFormat.DEFAULT;
    let   writeTo      = null;
    let   appendTo     = null;
    let   tty          = null;

    let incrementalWrites = IncrementalWrites.DEFAULT;

    let doneWithOptions = false;

    for (const arg of args) {
      // Everything after the expression argument, options included, is an
      // argument for `globals.args`; with `--load-from` there is no
      // expression argument, and the arguments start at the first
      // non-option.
      if (argsStarted) {
        extraArgs.push(arg);
        continue;
      } else if (doneWithOptions || !arg.startsWith('--')) {
        argsStarted = true;
        if (loadFrom === null) {
          expression = arg;
        } else {
          extraArgs.push(arg);
        }
        continue;
      }

      if (arg === '--') {
        doneWithOptions = true;
        continue;
      }

      const match = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
      const name  = match?.[1];
      const value = match?.[2];

      switch (name) {
        case 'read-format': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--read-format` needs a format.');
          }
          try {
            readFormat = ReadFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              FviRunner.#usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-format': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--write-format` needs a format.');
          }
          try {
            writeFormat = WriteFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              FviRunner.#usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-to': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--write-to` needs a path.');
          } else if (writeTo !== null) {
            FviRunner.#usageError(io, 'Cannot repeat `--write-to`.');
          }
          writeTo = value;
          break;
        }

        case 'append-to': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--append-to` needs a path.');
          } else if (appendTo !== null) {
            FviRunner.#usageError(io, 'Cannot repeat `--append-to`.');
          }
          appendTo = value;
          break;
        }

        case 'incremental-writes': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--incremental-writes` needs a mode.');
          }
          const choice = IncrementalWrites.parse(value);
          if (choice === null) {
            FviRunner.#usageError(io, `Unknown incremental-writes mode: ${value}`);
          }
          incrementalWrites = choice;
          break;
        }

        case 'no-read': {
          if (value !== undefined) {
            FviRunner.#usageError(io, '`--no-read` takes no value.');
          }
          noRead = true;
          break;
        }

        case 'arg-format': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--arg-format` needs a format.');
          }
          try {
            argFormat = ArgFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              FviRunner.#usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'read-from': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--read-from` needs a path.');
          }
          readFrom.push(value);
          break;
        }

        case 'load-from': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--load-from` needs a path.');
          } else if (loadFrom !== null) {
            FviRunner.#usageError(io, 'Cannot repeat `--load-from`.');
          } else if (value === '-') {
            FviRunner.#usageError(io, 'Cannot read `--load-from` from stdin.');
          }
          loadFrom = value;
          break;
        }

        case 'read-value': {
          if (value === undefined) {
            FviRunner.#usageError(io, '`--read-value` needs a value.');
          }
          (values ??= []).push(value);
          break;
        }

        case 'tty': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--tty` needs a record.');
          } else if (tty !== null) {
            FviRunner.#usageError(io, 'Cannot repeat `--tty`.');
          }
          tty = FviRunner.#ttyOptionsOf(value, io);
          break;
        }

        default: {
          FviRunner.#usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (noRead) {
      // `--read-format` is allowed here, though it has nothing to describe
      // yet: it names the default format for whatever reading may later be
      // done from an expression.
      if (readFrom.length !== 0) {
        FviRunner.#usageError(io,
          'Cannot combine `--read-from` with `--no-read`.');
      } else if (values !== null) {
        FviRunner.#usageError(io, 'Cannot combine `--read-value` with `--no-read`.');
      } else if ((expression === null) && (loadFrom === null)) {
        FviRunner.#usageError(io, '`--no-read` needs an expression.');
      }
    }

    if (values !== null) {
      if (readFrom.length !== 0) {
        FviRunner.#usageError(io, 'Cannot combine `--read-value` with `--read-from`.');
      } else if (readFormat.hasVariants) {
        // The variants describe input, and `--read-value` reads none.
        FviRunner.#usageError(io,
          'Cannot combine `--read-value` with `--read-format` variants.');
      }
    }

    if ((writeTo !== null) && (appendTo !== null)) {
      FviRunner.#usageError(io,
        'Cannot combine `--write-to` with `--append-to`.');
    }

    if (readFormat.wholeFile && (readFrom.length > 1)) {
      FviRunner.#usageError(io,
        'Cannot repeat `--read-from` without the `multi` variant.');
    }

    // Every option has now been checked; read the program file.
    const program = (loadFrom === null)
      ? (expression ?? FviRunner.#ITEM_VARIABLE)
      : FviRunner.#loadProgram(loadFrom, io);

    return new Options({
      readFormat,
      writeFormat,
      noRead,
      readFrom,
      values,
      expression: program,
      loadFrom,
      args:       extraArgs,
      argFormat,
      incrementalWrites,
      outputPath:   writeTo ?? appendTo ?? '-',
      appendOutput: appendTo !== null,
      tty:          tty ?? TtyOptions.DEFAULT
    });
  }

  /**
   * Makes the printer for the results: the one for the format which the
   * options (the write format, `--tty`, and `--incremental-writes`) and the
   * facts about the output resolve to. The resolution is
   * `Options#printOptions()`, which gives
   * the options record a program would hand to `printValue()` to print as
   * the results are printed; the record becomes a format and then a printer
   * exactly as a program's would (`PrintFormat.fromOptions()`, and a
   * `ValuePrinter`). The one thing this can find wrong is a palette that
   * names `border` with no width to draw it at, a usage error.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for its environment variables.
   * @param {Destination} output The output.
   * @returns {ValuePrinter} The printer.
   */
  static #printerFor(options, io, output) {
    try {
      const record = options.printOptions({
        isTTY:           output.isTTY,
        columns:         output.columns,
        env:             io.env ?? {},
        queryBackground: () => output.queryBackground()
      });

      return new ValuePrinter(PrintFormat.fromOptions(record));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return FviRunner.#usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Gets the options a `--tty` option gives: `none`, the shorthand for no
   * color and no layout; or its value, a record, or `@<path>`, the file
   * holding one, which is opened as an input source is opened, except that
   * stdin (`-`) is not accepted. A file that cannot be opened or read, text
   * that is not one value, or a record that is not as the option takes it,
   * is a usage error, naming the file if there is one.
   *
   * @param {string} value The option's value.
   * @param {object} io The I/O environment.
   * @returns {TtyOptions} The options.
   */
  static #ttyOptionsOf(value, io) {
    if (value === TtyOptions.NONE_NAME) {
      return TtyOptions.NONE;
    }

    const path = value.startsWith('@') ? value.slice(1) : null;

    if (path === '-') {
      return FviRunner.#usageError(io, 'Cannot read `--tty` from stdin.');
    }

    try {
      const text = (path === null)
        ? value
        : FviRunner.#wholeTextOf(FviRunner.#readChunks(
          FviRunner.#openOptionFile(io, 'tty', path), path));

      return TtyOptions.fromValue(Fval1Parser.parseOne(text));
    } catch (e) {
      if (e instanceof FabrivalError) {
        const where = (path === null) ? '' : `${path}: `;

        return FviRunner.#usageError(io, `--tty: ${where}${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Reads the file named by a `--load-from=<path>` option: the program. Opens
   * the file as an input source is opened (stdin, `-`, is already a usage error
   * before this); a file that cannot be opened is a usage error naming the
   * option and the file, and text that is not valid UTF-8 is the usage error a
   * program that does not parse is, located in the file.
   *
   * @param {string} path The path.
   * @param {object} io The I/O environment.
   * @returns {string} The program text.
   */
  static #loadProgram(path, io) {
    const input = FviRunner.#openOptionFile(io, 'load-from', path);

    try {
      return FviRunner.#wholeTextOf(FviRunner.#readChunks(input, path));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return FviRunner.#usageError(io, `--load-from: ${path}: ${e.message}`);
      } else if (e instanceof FabrivalError) {
        return FviRunner.#usageError(io, e.message);
      }
      throw e;
    }
  }

  /**
   * Opens a file named by an option: by default, as an input source is
   * opened. A file that cannot be opened is a usage error naming the option
   * and the file: `--<option>: <path>: <why>`.
   *
   * @template T
   * @param {object} io The I/O environment.
   * @param {string} option The option's name, without the `--`.
   * @param {string} path The path.
   * @param {() => T} [open] Function that opens it, throwing an `Error`
   *   whose message states why it cannot; by default, `io.openSource()`.
   * @returns {T} What `open` returns: by default, the open input.
   */
  static #openOptionFile(io, option, path,
      open = () => io.openSource(path)) {
    try {
      return open();
    } catch (e) {
      return FviRunner.#usageError(io, `--${option}: ${path}: ${e.message}`);
    }
  }

  /**
   * Translates the arguments after the expression into the values of
   * `globals.args`, per `--arg-format`: each is one string as given, or is
   * parsed as exactly one value of the format. One that does not parse is a
   * usage error, naming the argument by its position.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for reporting a usage error.
   * @returns {Array<BaseFabricValue>} The values.
   */
  static #argValues(options, io) {
    const format = options.argFormat;

    if (format === ArgFormat.DEFAULT) {
      return options.args.map((arg) => new FabricString(arg));
    }

    const parser = FviRunner.#parserFor(format);

    return options.args.map((arg, i) => {
      try {
        return parser.parseOne(arg, `argument #${i + 1}`);
      } catch (e) {
        if (e instanceof FabrivalError) {
          return FviRunner.#usageError(io, e.message);
        }
        throw e;
      }
    });
  }

  /**
   * Reports a usage error and exits with status 2.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message.
   * @returns {never} Never returns.
   */
  static #usageError(io, message) {
    io.write(2, `fvi: ${message}\nTry \`fvi --help\`.\n`);
    throw new Exit(2);
  }

  /**
   * Gets the values of a source, as the read format specifies: the
   * whole text as one value (or one string) with `whole-file`, a series
   * with `multi`, each `--read-value` as exactly one value (or one string); and
   * for `string` with `multi`, the strings the input splits into.
   *
   * @param {string|Iterator<string>} text The source's text, or its chunks.
   * @param {Source} source The source.
   * @param {ReadFormat} readFormat The read format.
   * @returns {Iterable<BaseFabricValue>} The values, produced as they are
   *   read where the format allows.
   */
  static #valuesOf(text, source, readFormat) {
    if (readFormat.isString) {
      if (source.oneValue) {
        return [new FabricString(FviRunner.#wholeTextOf(text))];
      }

      return FviRunner.#splitStrings(
        text, /** @type {string} */ (readFormat.separator), source.name);
    }

    const parser = FviRunner.#parserFor(readFormat.format);

    return source.oneValue
      ? [parser.parseOne(text, source.name)]
      : parser.parseStream(text, source.name);
  }

  /**
   * Splits `string` input into its strings, per the separator variant, each
   * produced as soon as it is complete. With a `-separated` variant the
   * strings are what lie between separators, so an empty input is one empty
   * string and a trailing separator ends a final empty one; the separators
   * are not part of any string. With a `-terminated` variant each string
   * ends with its terminator and includes it, exactly as read (so the
   * strings, concatenated, are the input), an empty input is no strings at
   * all, and an input not ending in the terminator is a syntax error at its
   * end, thrown after the complete strings before it. A newline is `\n`,
   * `\r`, or `\r\n`; a null is the character `U+0000`.
   *
   * @param {string|Iterator<string>} text The text, or its chunks.
   * @param {string} separator The separator variant, one of
   *   {@link ReadFormat.SPLIT_VARIANTS}.
   * @param {string} name How the source is named in error messages.
   * @yields {FabricString} Each string.
   */
  static *#splitStrings(text, separator, name) {
    const newline    = separator.startsWith('newline');
    const terminated = separator.endsWith('terminated');
    const chunks     = (typeof text === 'string')
      ? [text][Symbol.iterator]()
      : text;

    // Each piece the splitter yields ended at a separator, and is a string
    // (which includes the separator, with a `-terminated` variant). What it
    // returns is the text after the final separator (or the whole of a
    // separator-free text): a string in its own right with a `-separated`
    // variant; with a `-terminated` one it must be empty, and is not a
    // string. The location is needed only for that variant's error.
    const pieces   = FviRunner.#pieces(chunks, newline, terminated);
    const location = { line: 1, column: 1 };

    for (;;) {
      const { value: piece, done } = pieces.next();

      if (done) {
        if (!terminated) {
          yield new FabricString(piece);
        } else if (piece !== '') {
          FviRunner.#advance(location, piece, null);
          throw FabrivalSyntaxError.expected(
            `${newline ? 'a newline' : 'a null'} at end of input`,
            { path: name, ...location });
        }

        return;
      }

      yield new FabricString(piece);

      if (terminated) {
        // The piece holds its terminator, which the count takes as it does
        // any other character of the piece.
        FviRunner.#advance(location, piece, null);
      }
    }
  }

  /**
   * Splits chunks of text at each separator, yielding each piece as soon as
   * the separator which ends it has been read, and then returning the piece
   * after the last separator (which is empty when the text ends with a
   * separator, and the whole text when it holds none). A `\r\n` is one
   * separator, even across a chunk boundary. Each chunk is searched once,
   * and a piece that spans chunks is joined once, so the time taken is in
   * proportion to the length of the text, however long its pieces.
   *
   * When the separators are kept, each piece yielded ends with the separator
   * which ended it, as read. A piece ended by a `\r` which is the last
   * character of its chunk is then not yielded until the next chunk (or the
   * end of the text) says whether a `\n` completes the separator.
   *
   * @param {Iterator<string>} chunks The chunks.
   * @param {boolean} newline Whether the separator is a newline (else a
   *   null).
   * @param {boolean} keep Whether each piece yielded includes its separator.
   * @yields {string} Each piece which a separator ends.
   * @returns {Iterator<string, string>} The generator, whose
   *   return value is the piece after the last separator.
   */
  static *#pieces(chunks, newline, keep) {
    // The text of the current piece, from the chunks searched so far, and
    // its length.
    let parts  = [];
    let length = 0;
    // Whether the last chunk ended with a carriage return, whose newline (if
    // it is a pair) would be at the start of the next chunk.
    let afterCR = false;

    for (let next = chunks.next(); !next.done; next = chunks.next()) {
      const chunk = next.value;
      let   start = (afterCR && (chunk[0] === '\n')) ? 1 : 0;

      if (afterCR && keep && (chunk.length !== 0)) {
        // The piece held back for this chunk, now with its whole separator.
        if (start === 1) {
          parts.push('\n');
          length++;
        }

        yield FviRunner.#joined(parts, length);
        parts  = [];
        length = 0;
      }

      if (chunk.length !== 0) {
        afterCR = false;
      }

      let nextNewline = FviRunner.#indexOf(chunk, newline ? '\n' : '\0', start);
      let nextReturn  = newline ? FviRunner.#indexOf(chunk, '\r', start) : Infinity;

      for (;;) {
        const at = Math.min(nextNewline, nextReturn);

        if (at === Infinity) {
          break;
        }

        // Where the separator ends: past the `\n` of a `\r\n` in this chunk.
        // A `\r` which ends the chunk may yet be the first of a pair.
        const pair = (at === nextReturn) && (chunk[at + 1] === '\n');
        const end  = at + (pair ? 2 : 1);
        const held = (at === nextReturn) && !pair && (end === chunk.length);

        parts.push(chunk.slice(start, keep ? end : at));
        length += (keep ? end : at) - start;
        start   = end;

        if (held) {
          afterCR = true;
        }

        if (!(held && keep)) {
          yield FviRunner.#joined(parts, length);
          parts  = [];
          length = 0;
        }

        // We search again for a kind of separator only once `start` has
        // passed the last one found, so that we search the chunk once for
        // each kind of separator.
        if (nextNewline < start) {
          nextNewline = FviRunner.#indexOf(chunk, newline ? '\n' : '\0', start);
        }

        if (nextReturn < start) {
          nextReturn = FviRunner.#indexOf(chunk, '\r', start);
        }
      }

      if (start < chunk.length) {
        length += chunk.length - start;
        FviRunner.#checkTextLength(length);
        parts.push(chunk.slice(start));
      }
    }

    if (afterCR && keep) {
      // The text ended with the `\r` of the piece held back.
      yield FviRunner.#joined(parts, length);

      return '';
    }

    return FviRunner.#joined(parts, length);
  }

  /**
   * Checks the length of text that is to be one string (a whole input, one of
   * its lines, or a program) as it is gathered, so that we throw for text that
   * is too long as soon as we find it to be, before reading more of it.
   *
   * @param {number} length The length of the text so far.
   * @throws {FabrivalRuntimeError} Thrown if it is longer than a string can
   *   be (`StringUtil.MAX_LENGTH`).
   */
  static #checkTextLength(length) {
    if (length > StringUtil.MAX_LENGTH) {
      throw FabrivalRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
    }
  }

  /**
   * Joins the pieces of text that is to be one string, as gathered by a
   * caller that has checked their length so far.
   *
   * @param {Array<string>} pieces The pieces.
   * @param {number} length Their total length.
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if it is longer than a string can
   *   be.
   */
  static #joined(pieces, length) {
    FviRunner.#checkTextLength(length);

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Finds a character in a string, from a position on.
   *
   * @param {string} text The string.
   * @param {string} char The character.
   * @param {number} from The position to search from.
   * @returns {number} The index of the character, or `Infinity` if the
   *   string has none from the position on.
   */
  static #indexOf(text, char, from) {
    const result = text.indexOf(char, from);

    return (result === -1) ? Infinity : result;
  }

  /**
   * Advances a location past a piece of text, and then past the separator
   * which ended it if there was one, as a syntax error's line and column
   * count: a newline within the piece (which a null-split piece may hold)
   * starts a new line, and so does a newline separator; a null separator is
   * one column.
   *
   * @param {{ line: number, column: number }} location The location, which
   *   is updated.
   * @param {string} piece The piece.
   * @param {?string} separator The separator which ended the piece,
   *   `newline` or `null`, or `null` (the value) if none did.
   */
  static #advance(location, piece, separator) {
    for (let i = 0; i < piece.length; i++) {
      const c = piece[i];

      if ((c === '\n') || (c === '\r')) {
        if ((c === '\r') && (piece[i + 1] === '\n')) {
          i++;
        }
        location.line++;
        location.column = 1;
      } else {
        location.column++;
      }
    }

    if (separator === 'newline') {
      location.line++;
      location.column = 1;
    } else if (separator === 'null') {
      location.column++;
    }
  }

  /**
   * Gets the parser class for a read format.
   *
   * @param {string} format The read format, one of
   *   {@link ReadFormat.FORMATS} other than `string`.
   * @returns {*} The parser class, which has `parseOne()` and
   *   `parseStream()`.
   */
  static #parserFor(format) {
    switch (format) {
      case ReadFormat.FVJ1: {
        return Fvj1Parser;
      }

      case ReadFormat.JSON: {
        return JsonParser;
      }

      case ReadFormat.JSONC: {
        return JsoncParser;
      }

      default: {
        return Fval1Parser;
      }
    }
  }

  /**
   * Reads an input in chunks, decoding each as UTF-8 and yielding the text,
   * until the input ends; then closes it. For an invalid byte sequence,
   * throws the decoder's syntax error, for the caller to report like any
   * other.
   *
   * @param {{ read: Function, close: Function }} input The open input.
   * @param {string} name How the input is named in error messages.
   * @yields {string} Each non-empty chunk of decoded text.
   */
  static *#readChunks(input, name) {
    const decoder = new Utf8Decoder(name);
    const buffer  = new Uint8Array(FviRunner.#READ_CHUNK_SIZE);

    try {
      for (;;) {
        const count = input.read(buffer);

        if (count === 0) {
          break;
        }

        const text = decoder.decode(buffer.subarray(0, count));

        if (text !== '') {
          yield text;
        }
      }

      const rest = decoder.finish();

      if (rest !== '') {
        yield rest;
      }
    } finally {
      input.close();
    }
  }

  /**
   * Collects a source's text, which may arrive in chunks, into one string.
   *
   * @param {string|Iterator<string>} text The text, or its chunks.
   * @returns {string} The whole text.
   * @throws {FabrivalRuntimeError} Thrown if the text is longer than a
   *   string can be (`StringUtil.MAX_LENGTH`), as soon as that much of it
   *   has been read.
   */
  static #wholeTextOf(text) {
    if (typeof text === 'string') {
      return text;
    }

    const chunks = [];
    let   length = 0;

    for (let next = text.next(); !next.done; next = text.next()) {
      length += next.value.length;
      FviRunner.#checkTextLength(length);
      chunks.push(next.value);
    }

    return FviRunner.#joined(chunks, length);
  }

  /**
   * Formats an error from the library for stderr.
   *
   * @param {FabrivalError} error The error.
   * @param {?string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatError(error, source) {
    // A syntax error's message already carries its location, source
    // included; and with `--no-read` there is no source to name.
    return ((error instanceof FabrivalSyntaxError) || (source === null))
      ? `fvi: ${error.message}`
      : `fvi: ${source}: ${error.message}`;
  }

  static {
    Object.freeze(this);
  }
}
