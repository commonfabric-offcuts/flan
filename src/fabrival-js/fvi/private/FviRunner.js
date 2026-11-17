import {
  AnsiPassSink, AnsiRenderer, BaseFabricValue, Environment, Expression,
  FabricGlobals, FabricString, FabrivalArgumentError, FabrivalError,
  FabrivalRuntimeError, FabrivalSyntaxError, DebugStringifier, Fval1Parser,
  Fval1Stringifier, Fvj1Parser, Fvj1Stringifier, IntfOutputSink, JsonParser,
  JsonStringifier, JsoncParser, Span, SpanKind, StringUtil, TextPassSink,
  Utf8Decoder
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { AtomicWrites } from '#p/AtomicWrites';
import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { Destination } from '#p/Destination';
import { Exit } from '#p/Exit';
import { Options } from '#p/Options';
import { OutputBuffer } from '#p/OutputBuffer';
import { ReadFormat } from '#p/ReadFormat';
import { Source } from '#p/Source';
import { WriteFormat } from '#p/WriteFormat';
import { DefaultPalette } from '#x/DefaultPalette';
import { PaletteOverride } from '#x/PaletteOverride';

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

  /** @type {Array<Expression>} The expressions. */
  #expressions;

  /** @type {?AnsiRenderer} The renderer, if coloring. */
  #renderer;

  /**
   * @type {boolean} Whether each result's text is made whole before any of
   * it is written (else it is written as it is made), as `--atomic-writes`
   * decides.
   */
  #atomic;

  /**
   * @type {Environment} The environment each evaluation starts from, with
   * `globals` bound.
   */
  #baseEnv;

  /**
   * @type {boolean} Whether anything has been written to the output yet; the
   * `jsonc` mode line goes before the first result.
   */
  #started = false;

  /**
   * @type {?TextPassSink} The sink through which plain results are written as
   * they are made, made for the first such result and used for every one.
   */
  #textPassSink = null;

  /**
   * @type {boolean} Whether what has been written to the output ends a line
   * (as it does when nothing has been), for a result written as it is made.
   */
  #lineEnded = true;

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
   * @param {Array<Expression>} expressions The expressions.
   * @param {?AnsiRenderer} renderer The renderer, if coloring.
   * @param {boolean} atomic Whether each result's text is made whole before
   *   any of it is written.
   * @param {Environment} baseEnv The environment each evaluation starts from.
   */
  constructor(io, output, buffer, options, expressions, renderer, atomic,
      baseEnv) {
    this.#io          = io;
    this.#output      = output;
    this.#buffer      = buffer;
    this.#options     = options;
    this.#expressions = expressions;
    this.#renderer    = renderer;
    this.#atomic      = atomic;
    this.#baseEnv     = baseEnv;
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
          const env = baseEnv.with('value', value);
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
   * Evaluates each expression in an environment, writing each result as it
   * is produced: made whole and then written, or written as it is made (see
   * {@link #writeIncrementally}). Reports a runtime error, which ends the run
   * with status 1.
   *
   * @param {Environment} env The environment: `globals` bound, and `value`
   *   bound to the value read (not with `--no-read`).
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   */
  #writeResults(env, sourceName) {
    const io       = this.#io;
    const options  = this.#options;
    const renderer = this.#renderer;
    const format   = options.writeFormat;
    const atomic   = this.#atomic;

    // The one check of whether output is styled: plain text never becomes
    // spans at all.
    const textOf = (renderer === null)
      ? (value) => FviRunner.#plainTextOf(value, format)
      : (value) => renderer.render(FviRunner.#spansOf(value, format));

    try {
      for (const expression of this.#expressions) {
        const result = expression.evaluate(env, {
          defaultHashAlgorithm: options.defaultHash
        });

        if (!atomic) {
          this.#writeIncrementally(result);
          continue;
        }

        const text = textOf(result);

        this.#startOutput();

        if (text.length < StringUtil.MAX_LENGTH) {
          io.write(1, `${text}\n`);
        } else {
          // A text as long as a string can be, which the line end cannot
          // be added to, goes apart from it.
          io.write(1, text);
          io.write(1, '\n');
        }
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        io.write(2, `${FviRunner.#formatError(e, sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Passes on a piece of a result's text written as it is made: writes it to
   * the output, and notes whether it ends a line.
   *
   * @param {string} text The text.
   */
  #passOn(text) {
    this.#startOutput();
    this.#io.write(1, text);
    this.#lineEnded = text.endsWith('\n');
  }

  /**
   * Notes that a result is about to be written; before the first, writes the
   * `jsonc` mode line, if the write format calls for it.
   */
  #startOutput() {
    if (this.#started) {
      return;
    }

    const format   = this.#options.writeFormat;
    const renderer = this.#renderer;

    this.#started = true;

    if ((format.format === WriteFormat.JSONC) && format.prefixed) {
      const modeLine = (renderer === null)
        ? JsonStringifier.JSONC_MODE_LINE
        : renderer.render(JsonStringifier.modeLineSpans());

      this.#io.write(1, `${modeLine}\n`);
    }
  }

  /**
   * Writes a result as its text is made, followed by a newline: the text goes
   * to the output through a sink that passes it on in batches, rendered a line
   * at a time when styled. If the writer throws partway (the value cannot be
   * written, or the engine fails), the text made before that point is written,
   * then, when the output is a terminal, a newline if that text did not end
   * with one, so that whatever is written there next, the error message
   * included, starts on a fresh line; and then the error goes on to the caller
   * as it was thrown.
   *
   * @param {BaseFabricValue} value The result.
   */
  #writeIncrementally(value) {
    const renderer = this.#renderer;
    const format   = this.#options.writeFormat;

    // A rendering is of one result, its border and all, so a styled result
    // gets a sink of its own; plain results share one.
    const sink = (renderer === null)
      ? (this.#textPassSink ??= new TextPassSink((text) => this.#passOn(text)))
      : new AnsiPassSink(renderer, (text) => this.#passOn(text));

    this.#lineEnded = true;

    try {
      FviRunner.#writeTo(sink, value, format);

      if (renderer === null) {
        // The result's line end goes with the last of its text.
        sink.newline('');
        sink.flush();
      } else {
        sink.end();
        this.#io.write(1, '\n');
      }
    } catch (e) {
      sink.flush();

      if (!this.#lineEnded && this.#output.isTTY) {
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

Usage: fvi [<option> ...] [--] [<expressions> [<arg> ...]]
       fvi [<option> ...] --load-from=<path> [<option> ...] [--] [<arg> ...]
       fvi --help
       fvi --version

Reads FabricValue text, evaluates an expression list (default: \`value\`, the
value itself) against each value, and writes each result. The arguments after
the expressions (with \`--load-from\`, all the non-option arguments) are
\`globals.args\`.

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
  --no-read                 Read no input; evaluate the expressions once.
  --arg-format=<format>     How each <arg> becomes a value: \`string\` (default),
                            \`fval1\`, \`fvj1\`, \`json\`, or \`jsonc\`.

Evaluation:
  --load-from=<path>        Load the expression list from this file instead
                            of taking it from the arguments.
  --default-hash=<name>     What \`.hash\` uses: \`fid1\` (default) or
                            \`sha256\`.

Output:
  --write-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`,
                            \`jsonc\`, or \`debug\`. Variants, comma-separated:
                            \`simple-indented\` (default), \`compact\`, and
                            \`prefixed\`; variants alone mean \`fval1:\` and them.
  --write-to=<path>         Write the results to this file instead of stdout
                            (\`-\`), emptying it first.
  --append-to=<path>        Append the results to this file instead.
  --atomic-writes=<mode>    \`on\` (make each result whole, then write it),
                            \`off\` (write it as it is made), or \`auto\`
                            (default: \`off\` when the output is a terminal).

Terminal output:
  --tty-color=<mode>        \`off\`, \`on\`, or \`auto\` (default), with an optional
                            depth: \`on:rgb\`, \`on:xterm256\`, \`on:ansi16\`.
  --tty-color-mode=<mode>   Default palette: \`light\`, \`dark\`, or \`auto\`
                            (default).
  --tty-color-palette=<record>
                            Palette overrides, as a record in FVAL, or
                            \`@<path>\` to read the record from a file.
  --tty-width=<columns>     Output width, ${AnsiRenderer.MIN_WIDTH} through ${AnsiRenderer.MAX_WIDTH}, or \`none\` for
                            no limit (default: the terminal's, clamped to
                            that range; \`none\` when the output is not a
                            terminal).

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

  /** @type {number} How many bytes to read from an input at a time. */
  static #READ_CHUNK_SIZE = 65536;

  /**
   * Makes the run a command line asks for, settling everything that comes
   * before reading any input: writes the usage for `--help` or the version
   * for `--version`, to stdout; and otherwise parses the options (reading the
   * files they name), parses the expressions and checks the variables they
   * mention, makes the arguments after the expression into values, and then
   * opens the output and, by what it is, picks the renderer and decides
   * whether results are written whole or as they are made.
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
    let   expressions;

    try {
      expressions = Expression.parseList(options.expression, options.loadFrom);
    } catch (e) {
      if (e instanceof FabrivalError) {
        FviRunner.#usageError(io, `Invalid expression: ${e.message}`);
      }
      throw e;
    }

    // The environment always binds `globals`, and binds `value` to each
    // value read, or not at all with `--no-read`. Every variable the
    // expressions mention must be one of those, which we check before
    // reading any input.
    const noRead = options.noRead;
    const bound  = noRead ? ['globals'] : ['globals', 'value'];

    for (const name of FviRunner.#freeVariablesOf(expressions)) {
      if (!bound.includes(name)) {
        const hint = (noRead && (name === 'value'))
          ? ' (there is no input with `--no-read`)'
          : '';
        FviRunner.#usageError(io, `Unbound variable: \`${name}\`${hint}.`);
      }
    }

    // We make the arguments after the expression into values before reading
    // any input; one that does not parse is a usage error.
    const baseEnv = Environment.EMPTY.with('globals', FabricGlobals.from({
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

    const renderer = FviRunner.#rendererFor(options, io, output);
    const atomic   = options.atomicWrites.resolve({ isTTY: output.isTTY });
    const buffer   =
      new OutputBuffer((text) => output.write(text), outputBufferSize);

    return new FviRunner(FviRunner.#bufferedIo(io, buffer), output, buffer,
      options, expressions, renderer, atomic, baseEnv);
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

    return Object.freeze({ ...io, write, openSource });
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
    let   defaultHash = BaseFabricValue.DEFAULT_HASH_ALGORITHM;
    let   atomicWrites = AtomicWrites.DEFAULT;
    let   writeTo      = null;
    let   appendTo     = null;
    let   color        = ColorChoice.DEFAULT;
    let   colorPalette = null;
    let   colorMode    = ColorMode.AUTO;
    let   width        = null;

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
            FviRunner.#usageError(io, '`--write-to` cannot be repeated.');
          }
          writeTo = value;
          break;
        }

        case 'append-to': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--append-to` needs a path.');
          } else if (appendTo !== null) {
            FviRunner.#usageError(io, '`--append-to` cannot be repeated.');
          }
          appendTo = value;
          break;
        }

        case 'atomic-writes': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--atomic-writes` needs a mode.');
          }
          const choice = AtomicWrites.parse(value);
          if (choice === null) {
            FviRunner.#usageError(io, `Unknown atomic-writes mode: ${value}`);
          }
          atomicWrites = choice;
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
            FviRunner.#usageError(io, '`--load-from` cannot be repeated.');
          } else if (value === '-') {
            FviRunner.#usageError(io, '`--load-from` cannot be read from stdin.');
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

        case 'default-hash': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--default-hash` needs a name.');
          } else if (!BaseFabricValue.HASH_ALGORITHMS.includes(value)) {
            FviRunner.#usageError(io, `Unknown hash algorithm: ${value}`);
          }
          defaultHash = value;
          break;
        }

        case 'tty-color': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--tty-color` needs a mode.');
          }
          const choice = ColorChoice.parse(value);
          if (choice === null) {
            FviRunner.#usageError(io, `Unknown color mode: ${value}`);
          }
          color = choice;
          break;
        }

        case 'tty-color-mode': {
          if ((value === undefined) || (value === '')) {
            FviRunner.#usageError(io, '`--tty-color-mode` needs a mode.');
          } else if (!ColorMode.OPTION_VALUES.includes(value)) {
            FviRunner.#usageError(io, `Unknown color mode: ${value}`);
          }
          colorMode = value;
          break;
        }

        case 'tty-color-palette': {
          if (value === undefined) {
            FviRunner.#usageError(io, '`--tty-color-palette` needs a record.');
          }
          colorPalette = FviRunner.#paletteOverrideOf(value, io);
          break;
        }

        case 'tty-width': {
          if (value === 'none') {
            width = AnsiRenderer.UNLIMITED_WIDTH;
            break;
          }

          // A digit string too long to convert exactly is far out of range
          // all the same.
          width = /^[1-9][0-9]*$/.test(value ?? '') ? Number(value) : null;
          if (!AnsiRenderer.isWidthInRange(width)) {
            FviRunner.#usageError(io, '`--tty-width` needs `none` or an integer '
              + `from ${AnsiRenderer.MIN_WIDTH} through ${AnsiRenderer.MAX_WIDTH}.`);
          }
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
          '`--read-from` cannot be combined with `--no-read`.');
      } else if (values !== null) {
        FviRunner.#usageError(io, '`--read-value` cannot be combined with `--no-read`.');
      } else if ((expression === null) && (loadFrom === null)) {
        FviRunner.#usageError(io, '`--no-read` needs an expression.');
      }
    }

    if (values !== null) {
      if (readFrom.length !== 0) {
        FviRunner.#usageError(io, '`--read-value` cannot be combined with `--read-from`.');
      } else if (readFormat.hasVariants) {
        // The variants describe input, and `--read-value` reads none.
        FviRunner.#usageError(io,
          '`--read-value` cannot be combined with `--read-format` variants.');
      }
    }

    if ((writeTo !== null) && (appendTo !== null)) {
      FviRunner.#usageError(io,
        '`--write-to` cannot be combined with `--append-to`.');
    }

    if (readFormat.wholeFile && (readFrom.length > 1)) {
      FviRunner.#usageError(io,
        '`--read-from` can only be repeated with the `multi` variant.');
    }

    // The check is on what the options give, whichever mode's palette ends up
    // in effect and whether or not the output ends up colored.
    if ((width === AnsiRenderer.UNLIMITED_WIDTH) && (colorPalette !== null)
        && PaletteOverride.MODE_KEYS.some((mode) => {
          return colorPalette.forMode(mode)?.has(SpanKind.BORDER.name) ?? false;
        })) {
      FviRunner.#usageError(io,
        '`--tty-width=none` cannot be combined with a `border` palette entry.');
    }

    // Every option has now been checked; read the program file.
    const program = (loadFrom === null)
      ? (expression ?? 'value')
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
      defaultHash,
      atomicWrites,
      outputPath:   writeTo ?? appendTo ?? '-',
      appendOutput: appendTo !== null,
      color,
      colorPalette,
      colorMode,
      width
    });
  }

  /**
   * Makes the renderer for the color the options call for, or none, given
   * the output. The palette is the default palette for the color mode, with
   * any `--tty-color-palette` overrides laid over it; mode `auto` asks the
   * terminal for its background color when the output is a terminal, and
   * judges the mode from the answer, and with no answer the mode is `light`.
   * The width is as {@link #widthFor} gives it; a palette that names `border`
   * at no width limit is a usage error.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for its environment variables.
   * @param {Destination} output The output.
   * @returns {?AnsiRenderer} The renderer, or `null` for no color.
   */
  static #rendererFor(options, io, output) {
    const isTTY = output.isTTY;
    const depth = options.color.resolve({ isTTY, env: io.env ?? {} });

    if (depth === null) {
      return null;
    }

    let mode = options.colorMode;

    if (mode === ColorMode.AUTO) {
      const background = isTTY ? output.queryBackground() : null;

      mode = (background === null)
        ? ColorMode.LIGHT
        : ColorMode.modeOf(background);
    }

    const base     = DefaultPalette.forMode(mode);
    const override = options.colorPalette?.forMode(mode) ?? null;
    const palette  = (override === null) ? base : base.withOverrides(override);
    const width    = FviRunner.#widthFor(options, output);

    // The output had to be open to tell; `--tty-width=none` itself was
    // checked with the options.
    if ((width === AnsiRenderer.UNLIMITED_WIDTH)
        && palette.has(SpanKind.BORDER.name)) {
      FviRunner.#usageError(io, 'A `border` palette entry needs '
        + '`--tty-width=<columns>` when the output is not a terminal.');
    }

    return new AnsiRenderer(depth, palette, { width });
  }

  /**
   * Gets the output width for colored output, by the manual's rule: the
   * `--tty-width` value when the option is given. Otherwise, for a terminal,
   * the terminal's column count when it reports one, clamped to
   * {@link AnsiRenderer.MIN_WIDTH} through {@link AnsiRenderer.MAX_WIDTH}, else
   * {@link AnsiRenderer.DEFAULT_WIDTH}. Otherwise, no limit.
   *
   * @param {Options} options The options.
   * @param {Destination} output The output.
   * @returns {number} The width, possibly {@link AnsiRenderer.UNLIMITED_WIDTH}.
   */
  static #widthFor(options, output) {
    if (options.width !== null) {
      return options.width;
    } else if (output.isTTY) {
      const columns = output.columns ?? 0;

      return (Number.isInteger(columns) && (columns > 0))
        ? AnsiRenderer.clampWidth(columns)
        : AnsiRenderer.DEFAULT_WIDTH;
    }

    return AnsiRenderer.UNLIMITED_WIDTH;
  }

  /**
   * Gets the overrides a `--tty-color-palette` option gives: its value, a
   * palette record or a per-mode record, or `@<path>`, the file holding one,
   * which is opened as an input source is opened, except that stdin (`-`) is
   * not accepted. A file that cannot be opened or read, or a record that is
   * not a palette, is a usage error, naming the file if there is one.
   *
   * @param {string} value The option's value.
   * @param {object} io The I/O environment.
   * @returns {PaletteOverride} The override.
   */
  static #paletteOverrideOf(value, io) {
    const path = value.startsWith('@') ? value.slice(1) : null;

    if (path === '-') {
      return FviRunner.#usageError(io,
        '`--tty-color-palette` cannot be read from stdin.');
    }

    try {
      const text = (path === null)
        ? value
        : FviRunner.#wholeTextOf(FviRunner.#readChunks(
          FviRunner.#openOptionFile(io, 'tty-color-palette', path), path));

      return PaletteOverride.fromValue(Fval1Parser.parseOne(text));
    } catch (e) {
      if (e instanceof FabrivalError) {
        const where = (path === null) ? '' : `${path}: `;

        return FviRunner.#usageError(io, `--tty-color-palette: ${where}${e.message}`);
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
        return FviRunner.#usageError(io, `Invalid expression: ${e.message}`);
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
   * string and a trailing separator ends a final empty one. With a
   * `-terminated` variant each string ends with its terminator, an empty
   * input is no strings at all, and an input not ending in the terminator
   * is a syntax error at its end, thrown after the complete strings before
   * it. A newline is `\n`, `\r`, or `\r\n`; a null is the character
   * `U+0000`.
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

    // Each piece the splitter yields ended at a separator, and is a string.
    // What it returns is the text after the final separator (or the whole of
    // a separator-free text): a string in its own right with a `-separated`
    // variant; with a `-terminated` one it must be empty, and is not a
    // string. The location is needed only for that variant's error.
    const pieces   = FviRunner.#pieces(chunks, newline);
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
        FviRunner.#advance(location, piece, newline ? 'newline' : 'null');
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
   * @param {Iterator<string>} chunks The chunks.
   * @param {boolean} newline Whether the separator is a newline (else a
   *   null).
   * @yields {string} Each piece which a separator ends.
   * @returns {Iterator<string, string>} The generator, whose
   *   return value is the piece after the last separator.
   */
  static *#pieces(chunks, newline) {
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

      afterCR = false;

      let nextNewline = FviRunner.#indexOf(chunk, newline ? '\n' : '\0', start);
      let nextReturn  = newline ? FviRunner.#indexOf(chunk, '\r', start) : Infinity;

      for (;;) {
        const at = Math.min(nextNewline, nextReturn);

        if (at === Infinity) {
          break;
        }

        parts.push(chunk.slice(start, at));
        yield FviRunner.#joined(parts, length + (at - start));
        parts  = [];
        length = 0;
        start  = at + 1;

        if (at === nextReturn) {
          if (start === chunk.length) {
            afterCR = true;
          } else if (chunk[start] === '\n') {
            start++;
          }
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
   * Converts a result to plain text in the given write format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {WriteFormat} format The write format.
   * @returns {string} The text.
   */
  static #plainTextOf(value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case WriteFormat.FVJ1: {
        return Fvj1Stringifier.stringify(value);
      }

      case WriteFormat.JSON:
      case WriteFormat.JSONC: {
        return JsonStringifier.stringify(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT);
      }

      case WriteFormat.DEBUG: {
        return DebugStringifier.stringify(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT);
      }

      default: {
        return Fval1Stringifier.stringify(
          value, FviRunner.#fvalFormatName(indented, prefixed));
      }
    }
  }

  /**
   * Converts a result to spans in the given write format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {WriteFormat} format The write format.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static #spansOf(value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case WriteFormat.FVJ1: {
        return Fvj1Stringifier.spans(value);
      }

      case WriteFormat.JSON:
      case WriteFormat.JSONC: {
        return JsonStringifier.spans(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT);
      }

      case WriteFormat.DEBUG: {
        return DebugStringifier.spans(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT);
      }

      default: {
        return Fval1Stringifier.spans(
          value, FviRunner.#fvalFormatName(indented, prefixed));
      }
    }
  }

  /**
   * Writes a result into a sink, in the given write format.
   *
   * @param {IntfOutputSink} out Where to write.
   * @param {BaseFabricValue} value The value.
   * @param {WriteFormat} format The write format.
   */
  static #writeTo(out, value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case WriteFormat.FVJ1: {
        Fvj1Stringifier.write(value, out);
        return;
      }

      case WriteFormat.JSON:
      case WriteFormat.JSONC: {
        JsonStringifier.write(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT,
          out);
        return;
      }

      case WriteFormat.DEBUG: {
        DebugStringifier.write(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT, out);
        return;
      }

      default: {
        Fval1Stringifier.write(
          value, FviRunner.#fvalFormatName(indented, prefixed), out);
      }
    }
  }

  /**
   * Gets the `Fval1Stringifier` format name for an FVAL1 write format.
   *
   * @param {boolean} indented Whether to write the indented form.
   * @param {boolean} prefixed Whether to write the `fval1:` prefix.
   * @returns {string} The format name.
   */
  static #fvalFormatName(indented, prefixed) {
    if (indented) {
      return prefixed
        ? Fval1Stringifier.SIMPLE_INDENTED_PREFIXED
        : Fval1Stringifier.SIMPLE_INDENTED;
    } else {
      return prefixed
        ? Fval1Stringifier.COMPACT_PREFIXED
        : Fval1Stringifier.COMPACT;
    }
  }

  /**
   * Gets the variables an expression list refers to, each once, in order of
   * first appearance across the list.
   *
   * @param {Array<Expression>} expressions The expressions.
   * @returns {Array<string>} The names.
   */
  static #freeVariablesOf(expressions) {
    const result = [];

    for (const expression of expressions) {
      for (const name of expression.freeVariables) {
        if (!result.includes(name)) {
          result.push(name);
        }
      }
    }

    return result;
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
