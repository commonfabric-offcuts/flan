import {
  AnsiRenderer, BaseFabricValue, Expression, FabricString,
  FabrivalArgumentError, FabrivalError, FabrivalSyntaxError, Fvj1Parser,
  Fvj1Stringifier, Palette, Span, Stringifier, Utf8Decoder, ValueParser
} from '@this/fabrival';

import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { Options } from '#p/Options';
import { Source } from '#p/Source';
import { DefaultPalette } from '#x/DefaultPalette';
import { PaletteOverride } from '#x/PaletteOverride';

/**
 * Thrown inside {@link Fvi.run} to end the run with a status, after whatever
 * needed saying has been written. Not a `FabrivalError`: it is control flow,
 * caught by `run()` itself.
 */
class Exit {
  /** @type {number} The status. */
  #status;

  /**
   * Constructs an instance.
   *
   * @param {number} status The status.
   */
  constructor(status) {
    this.#status = status;
    Object.freeze(this);
  }

  /** @returns {number} The status. */
  get status() {
    return this.#status;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * The `fvi` command-line tool, per `docs/manual/fvi.md`, as a function of its
 * arguments and an I/O environment: {@link Fvi.run} parses the arguments,
 * reads the sources, evaluates, writes, and returns the exit status, doing
 * all its I/O through the object it is given, so that the same code runs
 * under Node (`bin/fvi.js`, which supplies real file descriptors and
 * terminal facts) and in-process in the tests (which supply strings). This
 * is the one implementation of the tool's option semantics.
 *
 * Exit status: 0 on success; 1 for a parse, evaluation, or input error; 2
 * for a usage error.
 */
export class Fvi {
  //
  // Static members
  //

  /** @type {string} Usage summary, for `--help`. */
  static USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<expressions>]
       fvi --help
       fvi --version

Reads FabricValue text, optionally evaluates accessor expressions (one, or a
\`;\`-separated list) against each value (default: \`value\`, the value
itself), and writes each result.

Options:
  --read-format=favl        Read values written in FAVL, the value literal
                            syntax. The default.
  --read-format=fvj1            Read values in the FVJ1 encoding.
  --write-format=simple-indented
                            Write in simple indented form. The default.
  --write-format=compact    Write in compact single-line form.
  --write-format=compact:prefixed
                            Compact form, each value with the \`favl1:\`
                            prefix.
  --write-format=simple-indented:prefixed
                            Simple indented form, each value with the
                            \`favl1:\` prefix.
  --write-format=fvj1       Write in the FVJ1 encoding.
  --read=value-stream       Read a series of values. The default.
  --read=one-value          Read exactly one value.
  --read=one-literal-string
                            Read the whole input as one string value.
  --read-from=<path>        Read from this file instead of stdin; \`-\` means
                            stdin. Repeatable only in value-stream mode.
  --value=<value>           Take a value from the command line instead of
                            reading any input. Repeatable.
  --default-hash=<name>     Hash algorithm that \`.hash\` uses. Only \`fid1\`
                            is defined, and it is the default.
  --tty-color=<mode>            Whether to color output: \`off\`, \`on\`, or
                            \`auto\` (the default: when stdout is a terminal),
                            optionally with a depth, as in \`on:rgb\`; the
                            depths are \`ansi16\`, \`xterm256\`, and \`rgb\`.
  --tty-color-mode=<mode>       Which default palette to color with: \`light\`,
                            \`dark\`, or \`auto\` (the default: ask the
                            terminal for its background, else \`light\`).
  --tty-color-palette=<record>  Override the colors, kind by kind, with a record
                            in FAVL, or give one per mode as
                            \`{ light: ..., dark: ... }\`; see the manual.
  --tty-width=<columns>         Output width, for a palette which colors the
                            right margin. Default: the terminal's width when
                            stdout is a terminal, else 80.
  --                        End of options.
  --help                    Print this summary and exit.
  --version                 Print the version and exit.

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

  /**
   * @type {ReadonlyArray<string>} The read formats; the first is the
   * default.
   */
  static READ_FORMATS = Object.freeze(['favl', 'fvj1']);

  /**
   * @type {ReadonlyArray<string>} The write formats: FAVL's output forms,
   * and the FVJ1 encoding.
   */
  static WRITE_FORMATS = Object.freeze([...Stringifier.FORMATS, 'fvj1']);

  /** @type {number} How many bytes to read from an input at a time. */
  static READ_CHUNK_SIZE = 65536;

  /**
   * Runs the tool.
   *
   * @param {Array<string>} args The command-line arguments, without the
   *   executable and script.
   * @param {object} io The I/O environment: `version` (string, for
   *   `--version`); `isTTY` (whether stdout is a terminal); `columns` (the
   *   terminal's width, or `null`); `env` (the environment variables, for
   *   color detection); `queryBackground()` (asks the terminal for its
   *   background color, returning `{ r, g, b }` or `null`; called only when
   *   stdout is a terminal); `write(fd, text)` (writes to stdout, `1`, or
   *   stderr, `2`); and `openSource(path)`, which opens an input (`-` for
   *   stdin) as `{ read(buffer), close() }`, `read` filling the start of a
   *   `Uint8Array` and returning how many bytes it read (`0` at the end), or
   *   throws an `Error` whose message says why it could not be opened.
   * @returns {number} The exit status.
   */
  static run(args, io) {
    try {
      return Fvi.#run(args, io);
    } catch (e) {
      if (e instanceof Exit) {
        return e.status;
      }
      throw e;
    }
  }

  /**
   * Runs the tool, exiting by throwing {@link Exit}.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment.
   * @returns {number} The exit status, when the run gets to its natural end.
   */
  static #run(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FabrivalArgumentError.mustBe('io', 'object');
    }

    // `--help` and `--version` take precedence over everything else,
    // including otherwise-invalid arguments. Only arguments before a `--`
    // count.
    const optionArgs =
      args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);

    if (optionArgs.includes('--help')) {
      io.write(1, `${Fvi.USAGE}\n`);
      return 0;
    } else if (optionArgs.includes('--version')) {
      io.write(1, `fvi ${io.version}\n`);
      return 0;
    }

    const options  = Fvi.#parseArgs(args, io);
    const isTTY    = Boolean(io.isTTY);
    const depth    = options.color.resolve({ isTTY, env: io.env ?? {} });
    const renderer = (depth === null)
      ? null
      : new AnsiRenderer(depth, Fvi.#paletteFor(options, io), {
        width: options.width ?? Fvi.#widthOf(io)
      });
    let   expressions;

    try {
      expressions = Expression.parseList(options.expression);
    } catch (e) {
      if (e instanceof FabrivalError) {
        Fvi.#usageError(io, `Invalid expression: ${e.message}`);
      }
      throw e;
    }

    // Sources to process. Each `--value` is exactly one value; each file is
    // a series, or exactly one value (or one literal string) in the other
    // modes.
    const sources = (options.values !== null)
      ? options.values.map((text, i) => Source.forValue(i + 1, text))
      : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
        .map((path) => Source.forPath(path, options.read !== 'value-stream'));

    for (const source of sources) {
      const text = Fvi.#textOf(source, io);

      try {
        const parser =
          (options.readFormat === 'fvj1') ? Fvj1Parser : ValueParser;
        let values;

        if (options.read === 'one-literal-string') {
          values = [new FabricString(Fvi.#wholeTextOf(text))];
        } else if (source.oneValue) {
          values = [parser.parseOne(text, source.name)];
        } else {
          values = parser.parseStream(text, source.name);
        }

        for (const value of values) {
          for (const expression of expressions) {
            const result = expression.evaluate(value, {
              defaultHashAlgorithm: options.defaultHash
            });
            const spans = (options.writeFormat === 'fvj1')
              ? Fvj1Stringifier.spans(result)
              : Stringifier.spans(result, options.writeFormat);
            const output = (renderer === null)
              ? Span.textOf(spans)
              : renderer.render(spans);
            io.write(1, `${output}\n`);
          }
        }
      } catch (e) {
        if (e instanceof FabrivalError) {
          io.write(2, `${Fvi.#formatError(e, source.name)}\n`);
          throw new Exit(1);
        }
        throw e;
      }
    }

    return 0;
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
   * Parses the command line.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment, for reporting a usage error.
   * @returns {Options} The parsed options.
   */
  static #parseArgs(args, io) {
    let   readFormat  = Fvi.READ_FORMATS[0];
    let   writeFormat = Stringifier.SIMPLE_INDENTED;
    let   read        = null;
    const readFrom    = [];
    let   values      = null;
    let   expression  = null;
    let   defaultHash = BaseFabricValue.DEFAULT_HASH_ALGORITHM;
    let   color        = ColorChoice.DEFAULT;
    let   colorPalette = null;
    let   colorMode    = ColorMode.AUTO;
    let   width        = null;

    let doneWithOptions = false;

    for (const arg of args) {
      if (doneWithOptions || !arg.startsWith('--')) {
        if (expression !== null) {
          Fvi.#usageError(io, 'At most one expression argument is allowed.');
        }
        expression = arg;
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
          if ((value === undefined) || !Fvi.READ_FORMATS.includes(value)) {
            Fvi.#usageError(io, `Unknown read format: ${value}`);
          }
          readFormat = value;
          break;
        }

        case 'write-format': {
          if ((value === undefined) || !Fvi.WRITE_FORMATS.includes(value)) {
            Fvi.#usageError(io, `Unknown write format: ${value}`);
          }
          writeFormat = value;
          break;
        }

        case 'read': {
          if ((value === undefined) || !Options.READ_MODES.includes(value)) {
            Fvi.#usageError(io, `Unknown read mode: ${value}`);
          }
          read = value;
          break;
        }

        case 'read-from': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--read-from` needs a path.');
          }
          readFrom.push(value);
          break;
        }

        case 'value': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--value` needs a value.');
          }
          (values ??= []).push(value);
          break;
        }

        case 'default-hash': {
          if ((value === undefined)
              || !BaseFabricValue.HASH_ALGORITHMS.includes(value)) {
            Fvi.#usageError(io, `Unknown hash algorithm: ${value}`);
          }
          defaultHash = value;
          break;
        }

        case 'tty-color': {
          const choice =
            (value === undefined) ? null : ColorChoice.parse(value);
          if (choice === null) {
            Fvi.#usageError(io, `Unknown color mode: ${value}`);
          }
          color = choice;
          break;
        }

        case 'tty-color-mode': {
          if ((value === undefined)
              || !ColorMode.OPTION_VALUES.includes(value)) {
            Fvi.#usageError(io, `Unknown color mode: ${value}`);
          }
          colorMode = value;
          break;
        }

        case 'tty-color-palette': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--tty-color-palette` needs a record.');
          }
          colorPalette = Fvi.#parsePalette(value, io);
          break;
        }

        case 'tty-width': {
          if ((value === undefined) || !/^[1-9][0-9]*$/.test(value)) {
            Fvi.#usageError(io, '`--tty-width` needs a positive integer.');
          }
          width = Number(value);
          break;
        }

        default: {
          Fvi.#usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (values !== null) {
      if (read !== null) {
        Fvi.#usageError(io, '`--value` cannot be combined with `--read`.');
      } else if (readFrom.length !== 0) {
        Fvi.#usageError(io, '`--value` cannot be combined with `--read-from`.');
      }
    }

    if ((read !== null) && (read !== 'value-stream')
        && (readFrom.length > 1)) {
      Fvi.#usageError(io,
        '`--read-from` can only be repeated with `--read=value-stream`.');
    }

    return new Options({
      readFormat,
      writeFormat,
      read:       read ?? 'value-stream',
      readFrom,
      values,
      expression: expression ?? 'value',
      defaultHash,
      color,
      colorPalette,
      colorMode,
      width
    });
  }

  /**
   * Gets the output width to render at when `--tty-width` does not say: the
   * terminal's column count when stdout is a terminal and reports one, else
   * the renderer's default.
   *
   * @param {object} io The I/O environment.
   * @returns {number} The width.
   */
  static #widthOf(io) {
    const columns = io.isTTY ? io.columns : null;

    if ((typeof columns === 'number') && Number.isInteger(columns)
        && (columns > 0)) {
      return columns;
    }

    return AnsiRenderer.DEFAULT_WIDTH;
  }

  /**
   * Picks the palette to color with: the default palette for the color mode,
   * with any `--tty-color-palette` overrides laid over it. Mode `auto` asks
   * the terminal for its background color when stdout is a terminal, and
   * judges the mode from the answer; with no answer, the mode is `light`.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment.
   * @returns {Palette} The palette.
   */
  static #paletteFor(options, io) {
    let mode = options.colorMode;

    if (mode === ColorMode.AUTO) {
      const background = io.isTTY ? (io.queryBackground?.() ?? null) : null;

      mode = (background === null)
        ? ColorMode.LIGHT
        : ColorMode.modeOf(background);
    }

    const base     = DefaultPalette.forMode(mode);
    const override = options.colorPalette?.forMode(mode) ?? null;

    return (override === null) ? base : base.withOverrides(override);
  }

  /**
   * Parses the value of a `--tty-color-palette` option, a palette record or
   * a per-mode record. A malformed one is a usage error.
   *
   * @param {string} text The option value.
   * @param {object} io The I/O environment, for reporting a usage error.
   * @returns {PaletteOverride} The override.
   */
  static #parsePalette(text, io) {
    try {
      return PaletteOverride.fromValue(ValueParser.parseOne(text));
    } catch (e) {
      if (e instanceof FabrivalError) {
        return Fvi.#usageError(io, `--tty-color-palette: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Gets the text of a source, for a parser: as given for a `--value`
   * source, or, for a file or stdin, as an iterator of chunks of text, which
   * reads and decodes the input incrementally as the parser consumes it, so
   * that each value is processed as soon as it has been read. A file that
   * cannot be opened is reported here, and exits with status 1.
   *
   * @param {Source} source The source.
   * @param {object} io The I/O environment.
   * @returns {string|Iterator<string>} The text, or the chunks.
   */
  static #textOf(source, io) {
    if (source.hasText) {
      return source.text;
    }

    let input;

    try {
      input = io.openSource(source.path);
    } catch (e) {
      io.write(2, `fvi: ${source.name}: ${e.message}\n`);
      throw new Exit(1);
    }

    return Fvi.#readChunks(input, source.name);
  }

  /**
   * Reads an input in chunks, decoding each as UTF-8 and yielding the text,
   * until the input ends; then closes it. An invalid byte sequence is thrown
   * as the decoder's syntax error, for the caller to report like any other.
   *
   * @param {{ read: Function, close: Function }} input The open input.
   * @param {string} name How the input is named in error messages.
   * @yields {string} Each non-empty chunk of decoded text.
   */
  static *#readChunks(input, name) {
    const decoder = new Utf8Decoder(name);
    const buffer  = new Uint8Array(Fvi.READ_CHUNK_SIZE);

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
   */
  static #wholeTextOf(text) {
    if (typeof text === 'string') {
      return text;
    }

    const chunks = [];

    for (let next = text.next(); !next.done; next = text.next()) {
      chunks.push(next.value);
    }

    return chunks.join('');
  }

  /**
   * Formats an error from the library for stderr.
   *
   * @param {FabrivalError} error The error.
   * @param {string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatError(error, source) {
    // A syntax error's message already carries its location, source
    // included.
    return (error instanceof FabrivalSyntaxError)
      ? `fvi: ${error.message}`
      : `fvi: ${source}: ${error.message}`;
  }

  static {
    Object.freeze(this);
  }
}
