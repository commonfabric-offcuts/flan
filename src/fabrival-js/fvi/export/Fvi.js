import {
  AnsiRenderer, BaseFabricValue, Environment, Expression, FabricString,
  FabrivalArgumentError, FabrivalError, FabrivalSyntaxError, Fvj1Parser,
  Fvj1Stringifier, JsonParser, JsonStringifier, JsoncParser, Palette, Span,
  Stringifier, Utf8Decoder, ValueParser
} from '@this/fabrival';

import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { Options } from '#p/Options';
import { Source } from '#p/Source';
import { WriteFormat } from '#p/WriteFormat';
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

Reads FabricValue text, evaluates an expression list (default: \`value\`, the
value itself) against each value, and writes each result.

Input:
  --read=<mode>             What to read: \`value-stream\` (default), \`one-value\`,
                            \`one-literal-string\`, or \`nothing\`.
  --read-from=<path>        Read this file instead of stdin (\`-\`). Repeatable
                            in \`value-stream\` mode.
  --value=<value>           Take this value instead of reading. Repeatable.
  --read-format=<format>    \`fval1\` (default), \`fvj1\`, \`json\`, or \`jsonc\`.

Evaluation:
  --default-hash=<name>     What \`.hash\` uses: \`fid1\` (default).

Output:
  --write-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`, or
                            \`jsonc\`. Variants, comma-separated:
                            \`simple-indented\` (default), \`compact\`, and
                            \`prefixed\`; variants alone mean \`fval1:\` and them.

Terminal output:
  --tty-color=<mode>        \`off\`, \`on\`, or \`auto\` (default), with an optional
                            depth: \`on:rgb\`, \`on:xterm256\`, \`on:ansi16\`.
  --tty-color-mode=<mode>   Default palette: \`light\`, \`dark\`, or \`auto\`
                            (default).
  --tty-color-palette=<record>
                            Palette overrides, as a record in FVAL, or
                            \`@<path>\` to read the record from a file.
  --tty-width=<columns>     Output width (default: the terminal's, else 80).

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

  /**
   * @type {ReadonlyArray<string>} The read formats; the first is the
   * default.
   */
  static READ_FORMATS = Object.freeze(['fval1', 'fvj1', 'json', 'jsonc']);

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
    const output   = { started: false };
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

    // The environment binds `value` to each value read, or nothing at all
    // with `--read=nothing`. Every variable the expressions mention must be
    // one of those, found before any input is read.
    const nothing = (options.read === 'nothing');
    const bound   = nothing ? [] : ['value'];

    for (const name of Fvi.#freeVariablesOf(expressions)) {
      if (!bound.includes(name)) {
        const hint = (nothing && (name === 'value'))
          ? ' (there is no input with `--read=nothing`)'
          : '';
        Fvi.#usageError(io, `Unbound variable: \`${name}\`${hint}.`);
      }
    }

    // With `--read=nothing`, the list is evaluated exactly once.
    if (nothing) {
      Fvi.#writeResults(
        expressions, Environment.EMPTY, null, options, renderer, output, io);
      return 0;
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
        const parser = Fvi.#parserFor(options.readFormat);
        let values;

        if (options.read === 'one-literal-string') {
          values = [new FabricString(Fvi.#wholeTextOf(text))];
        } else if (source.oneValue) {
          values = [parser.parseOne(text, source.name)];
        } else {
          values = parser.parseStream(text, source.name);
        }

        for (const value of values) {
          const env = Environment.EMPTY.with('value', value);
          Fvi.#writeResults(
            expressions, env, source.name, options, renderer, output, io);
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
   * Evaluates each expression in an environment, writing each result as it
   * is produced. A runtime error is reported and ends the run with status 1.
   *
   * @param {Array<Expression>} expressions The expressions.
   * @param {Environment} env The environment: `value` bound to the value
   *   read, or empty with `--read=nothing`.
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   * @param {Options} options The options.
   * @param {?AnsiRenderer} renderer The renderer, if coloring.
   * @param {{ started: boolean }} output Whether anything has been written
   *   yet, updated here; the `jsonc` mode line goes before the first result.
   * @param {object} io The I/O environment.
   */
  static #writeResults(
      expressions, env, sourceName, options, renderer, output, io) {
    const format = options.writeFormat;
    const write  = (spans) => {
      const text = (renderer === null)
        ? Span.textOf(spans)
        : renderer.render(spans);
      io.write(1, `${text}\n`);
    };

    try {
      for (const expression of expressions) {
        const result = expression.evaluate(env, {
          defaultHashAlgorithm: options.defaultHash
        });
        const spans = Fvi.#spansOf(result, format);

        if (!output.started) {
          output.started = true;
          if ((format.format === WriteFormat.JSONC) && format.prefixed) {
            write(JsonStringifier.modeLineSpans());
          }
        }

        write(spans);
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        io.write(2, `${Fvi.#formatError(e, sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Gets the parser class for a read format.
   *
   * @param {string} format The read format, one of {@link #READ_FORMATS}.
   * @returns {*} The parser class, which has `parseOne()` and
   *   `parseStream()`.
   */
  static #parserFor(format) {
    switch (format) {
      case 'fvj1': {
        return Fvj1Parser;
      }

      case 'json': {
        return JsonParser;
      }

      case 'jsonc': {
        return JsoncParser;
      }

      default: {
        return ValueParser;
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

      default: {
        return Stringifier.spans(
          value, Fvi.#fvalFormatName(indented, prefixed));
      }
    }
  }

  /**
   * Gets the `Stringifier` format name for an FVAL write format.
   *
   * @param {boolean} indented Whether to write the indented form.
   * @param {boolean} prefixed Whether to write the `fval1:` prefix.
   * @returns {string} The format name.
   */
  static #fvalFormatName(indented, prefixed) {
    if (indented) {
      return prefixed
        ? Stringifier.SIMPLE_INDENTED_PREFIXED
        : Stringifier.SIMPLE_INDENTED;
    } else {
      return prefixed ? Stringifier.COMPACT_PREFIXED : Stringifier.COMPACT;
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
    let   readFormat  = null;
    let   writeFormat = WriteFormat.DEFAULT;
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
          if (value === undefined) {
            Fvi.#usageError(io, '`--read-format` needs a format.');
          } else if (value.includes(':')) {
            Fvi.#usageError(io,
              `\`--read-format\` takes no variants: \`${value}\`.`);
          } else if (!Fvi.READ_FORMATS.includes(value)) {
            Fvi.#usageError(io, `Unknown read format: \`${value}\`.`);
          }
          readFormat = value;
          break;
        }

        case 'write-format': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--write-format` needs a format.');
          }
          try {
            writeFormat = WriteFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              Fvi.#usageError(io, e.message);
            }
            throw e;
          }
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
          colorPalette = value.startsWith('@')
            ? Fvi.#readPalette(value.slice(1), io)
            : Fvi.#parsePalette(value, io, null);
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

    if (read === 'nothing') {
      if (readFrom.length !== 0) {
        Fvi.#usageError(io,
          '`--read-from` cannot be combined with `--read=nothing`.');
      } else if (readFormat !== null) {
        Fvi.#usageError(io,
          '`--read-format` cannot be combined with `--read=nothing`.');
      } else if (expression === null) {
        Fvi.#usageError(io, '`--read=nothing` needs an expression.');
      }
    }

    return new Options({
      readFormat: readFormat ?? Fvi.READ_FORMATS[0],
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
   * Parses the text of a `--tty-color-palette` option, a palette record or
   * a per-mode record. A malformed one is a usage error, naming the file it
   * came from if it came from one.
   *
   * @param {string} text The palette text.
   * @param {object} io The I/O environment, for reporting a usage error.
   * @param {?string} path The file the text was read from, or `null` if it
   *   was given on the command line.
   * @returns {PaletteOverride} The override.
   */
  static #parsePalette(text, io, path) {
    try {
      return PaletteOverride.fromValue(ValueParser.parseOne(text));
    } catch (e) {
      if (e instanceof FabrivalError) {
        return Fvi.#paletteError(io, path, e.message);
      }
      throw e;
    }
  }

  /**
   * Reads the file named by a `--tty-color-palette=@<path>` option and
   * parses it as a palette. The file is opened as an input source is, except
   * that stdin (`-`) is not accepted; a file that cannot be opened or read,
   * or whose contents are not a palette, is a usage error naming the file.
   *
   * @param {string} path The path.
   * @param {object} io The I/O environment, for opening the file and for
   *   reporting a usage error.
   * @returns {PaletteOverride} The override.
   */
  static #readPalette(path, io) {
    if (path === '-') {
      return Fvi.#usageError(io,
        '`--tty-color-palette` cannot be read from stdin.');
    }

    let input;

    try {
      input = io.openSource(path);
    } catch (e) {
      return Fvi.#paletteError(io, path, e.message);
    }

    let text;

    try {
      text = [...Fvi.#readChunks(input, path)].join('');
    } catch (e) {
      if (e instanceof FabrivalError) {
        return Fvi.#paletteError(io, path, e.message);
      }
      throw e;
    }

    return Fvi.#parsePalette(text, io, path);
  }

  /**
   * Reports a usage error in a `--tty-color-palette` option.
   *
   * @param {object} io The I/O environment.
   * @param {?string} path The file the palette came from, or `null`.
   * @param {string} message What is wrong with it.
   * @returns {never} Never returns.
   */
  static #paletteError(io, path, message) {
    const where = (path === null) ? '' : `${path}: `;

    Fvi.#usageError(io, `--tty-color-palette: ${where}${message}`);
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
   * @param {?string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatError(error, source) {
    // A syntax error's message already carries its location, source
    // included; and with `--read=nothing` there is no source to name.
    return ((error instanceof FabrivalSyntaxError) || (source === null))
      ? `fvi: ${error.message}`
      : `fvi: ${source}: ${error.message}`;
  }

  static {
    Object.freeze(this);
  }
}
