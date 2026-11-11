import {
  AnsiRenderer, BaseFabricValue, Environment, Expression, FabricGlobals,
  FabricString, FabrivalArgumentError, FabrivalError, FabrivalRuntimeError,
  FabrivalSyntaxError, DebugStringifier, Fval1Parser, Fval1Stringifier,
  Fvj1Parser, Fvj1Stringifier, JsonParser, JsonStringifier, JsoncParser,
  Palette, Span, StringUtil, Utf8Decoder
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { Options } from '#p/Options';
import { OutputBuffer } from '#p/OutputBuffer';
import { ReadFormat } from '#p/ReadFormat';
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
 * The `fvi` command-line tool, per `docs/manual/fvi/README.md`, as a function
 * of its arguments and an I/O environment: {@link Fvi.run} parses the
 * arguments, reads the sources, evaluates, writes, and returns the exit status,
 * doing all its I/O through the object it is given, so that the same code runs
 * under Node (`bin/fvi.js`, which supplies real file descriptors and terminal
 * facts) and in-process in the tests (which supply strings). This is the one
 * implementation of the tool's option semantics.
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

Terminal output:
  --tty-color=<mode>        \`off\`, \`on\`, or \`auto\` (default), with an optional
                            depth: \`on:rgb\`, \`on:xterm256\`, \`on:ansi16\`.
  --tty-color-mode=<mode>   Default palette: \`light\`, \`dark\`, or \`auto\`
                            (default).
  --tty-color-palette=<record>
                            Palette overrides, as a record in FVAL, or
                            \`@<path>\` to read the record from a file.
  --tty-width=<columns>     Output width, ${Options.MIN_WIDTH} through ${Options.MAX_WIDTH} (default: the
                            terminal's, clamped to that range, else 80).

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

  /** @type {number} How many bytes to read from an input at a time. */
  static READ_CHUNK_SIZE = 65536;

  /**
   * @type {number} How much output text, in UTF-16 code units, to hold
   * before writing it, when nothing else calls for a write sooner.
   */
  static OUTPUT_BUFFER_SIZE = 65536;

  /**
   * Runs the tool.
   *
   * @param {Array<string>} args The command-line arguments, without the
   *   executable and script.
   * @param {object} io The I/O environment: `version` (string, for
   *   `--version`); `argv` (the raw arguments of the invocation as the host
   *   presents them, the program first and then `args`, for
   *   `globals.argv`); `isTTY` (whether stdout is a terminal); `columns`
   *   (the terminal's width, or `null`); `env` (the environment variables,
   *   for color detection and `globals.env`); `queryBackground()` (asks the
   *   terminal for its background color, returning `{ r, g, b }` or `null`;
   *   called only when
   *   stdout is a terminal); `write(fd, text)` (writes to stdout, `1`, or
   *   stderr, `2`); and `openSource(path)`, which opens an input (`-` for
   *   stdin) as `{ read(buffer), close() }`, `read` filling the start of a
   *   `Uint8Array` and returning how many bytes it read (`0` at the end), or
   *   throws an `Error` whose message says why it could not be opened.
   *   Stdout is written in batches, each `write()` carrying many results
   *   (see {@link #bufferedIo}), and all of it before `run()` returns or
   *   throws.
   * @returns {number} The exit status.
   */
  static run(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FabrivalArgumentError.mustBe('io', 'object');
    } else if (!Array.isArray(io.argv)
        || !io.argv.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('io.argv', 'Array<string>');
    }

    const output = new OutputBuffer(
      (text) => io.write(1, text), Fvi.OUTPUT_BUFFER_SIZE);

    try {
      return Fvi.#run(args, Fvi.#bufferedIo(io, output));
    } catch (e) {
      if (e instanceof Exit) {
        return e.status;
      }
      throw e;
    } finally {
      output.flush();
    }
  }

  /**
   * Makes the I/O environment that a run does its I/O through: the given one,
   * with stdout held in an {@link OutputBuffer} and written in batches. The
   * held output is flushed before each read of an input, so that whoever
   * reads the output sees the results of all the input read so far, whether
   * or not more is on its way; and before anything is written to stderr, so
   * that the results before an error message come before it. ({@link #run}
   * flushes it at the end, however the run ends.)
   *
   * @param {object} io The I/O environment.
   * @param {OutputBuffer} output The buffer for stdout.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIo(io, output) {
    const write = (fd, text) => {
      if (fd === 1) {
        output.write(text);
      } else {
        output.flush();
        io.write(fd, text);
      }
    };

    const openSource = (path) => {
      const input = io.openSource(path);

      return Object.freeze({
        read: (buffer) => {
          output.flush();
          return input.read(buffer);
        },
        close: () => input.close()
      });
    };

    return Object.freeze({ ...io, write, openSource });
  }

  /**
   * Runs the tool, exiting by throwing {@link Exit}.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment.
   * @returns {number} The exit status, when the run gets to its natural end.
   */
  static #run(args, io) {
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
      expressions = Expression.parseList(options.expression, options.loadFrom);
    } catch (e) {
      if (e instanceof FabrivalError) {
        Fvi.#usageError(io, `Invalid expression: ${e.message}`);
      }
      throw e;
    }

    // The environment always binds `globals`, and binds `value` to each
    // value read, or not at all with `--no-read`. Every variable the
    // expressions mention must be one of those, found before any input is
    // read.
    const noRead = options.noRead;
    const bound  = noRead ? ['globals'] : ['globals', 'value'];

    for (const name of Fvi.#freeVariablesOf(expressions)) {
      if (!bound.includes(name)) {
        const hint = (noRead && (name === 'value'))
          ? ' (there is no input with `--no-read`)'
          : '';
        Fvi.#usageError(io, `Unbound variable: \`${name}\`${hint}.`);
      }
    }

    // The arguments after the expression become values before any input is
    // read; one that does not parse is a usage error.
    const baseEnv = Environment.EMPTY.with('globals', FabricGlobals.from({
      env:  io.env ?? {},
      argv: io.argv,
      args: Fvi.#argValues(options, io)
    }));

    // With `--no-read`, the list is evaluated exactly once.
    if (noRead) {
      Fvi.#writeResults(
        expressions, baseEnv, null, options, renderer, output, io);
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
      const text = Fvi.#textOf(source, io);

      try {
        const values = Fvi.#valuesOf(text, source, readFormat);

        for (const value of values) {
          const env = baseEnv.with('value', value);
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
   * @param {Environment} env The environment: `globals` bound, and `value`
   *   bound to the value read (not with `--no-read`).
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

    // The one check of whether output is styled: plain text never becomes
    // spans at all.
    const [textOf, modeLine] = (renderer === null)
      ? [
        (value) => Fvi.#plainTextOf(value, format),
        () => JsonStringifier.JSONC_MODE_LINE
      ]
      : [
        (value) => renderer.render(Fvi.#spansOf(value, format)),
        () => renderer.render(JsonStringifier.modeLineSpans())
      ];

    try {
      for (const expression of expressions) {
        const result = expression.evaluate(env, {
          defaultHashAlgorithm: options.defaultHash
        });
        const text = textOf(result);

        if (!output.started) {
          output.started = true;
          if ((format.format === WriteFormat.JSONC) && format.prefixed) {
            io.write(1, `${modeLine()}\n`);
          }
        }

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
        io.write(2, `${Fvi.#formatError(e, sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Translates the arguments after the expression into the values of
   * `globals.args`, per `--arg-format`: each is one string as given, or is
   * parsed as exactly one value of the format. One that does not parse is a
   * usage error, naming the argument by its position, as is one too deep
   * for the globals to hold (deeper than `FabricGlobals.MAX_ARG_DEPTH`).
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

    const parser = Fvi.#parserFor(format);

    return options.args.map((arg, i) => {
      const name = `argument #${i + 1}`;
      let   value;

      try {
        value = parser.parseOne(arg, name);
      } catch (e) {
        if (e instanceof FabrivalError) {
          return Fvi.#usageError(io, e.message);
        }
        throw e;
      }

      if (value.depth > FabricGlobals.MAX_ARG_DEPTH) {
        return Fvi.#usageError(io,
          `${name}: Nesting too deep: more than ${FabricGlobals.MAX_ARG_DEPTH} levels.`);
      }

      return value;
    });
  }

  /**
   * Gets the values of a source, as the read format says to read them: the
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
        return [new FabricString(Fvi.#wholeTextOf(text))];
      }

      return Fvi.#splitStrings(
        text, /** @type {string} */ (readFormat.separator), source.name);
    }

    const parser = Fvi.#parserFor(readFormat.format);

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
    const pieces   = Fvi.#pieces(chunks, newline);
    const location = { line: 1, column: 1 };

    for (;;) {
      const { value: piece, done } = pieces.next();

      if (done) {
        if (!terminated) {
          yield new FabricString(piece);
        } else if (piece !== '') {
          Fvi.#advance(location, piece, null);
          throw FabrivalSyntaxError.expected(
            `${newline ? 'a newline' : 'a null'} at end of input`,
            { path: name, ...location });
        }

        return;
      }

      yield new FabricString(piece);

      if (terminated) {
        Fvi.#advance(location, piece, newline ? 'newline' : 'null');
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

      let nextNewline = Fvi.#indexOf(chunk, newline ? '\n' : '\0', start);
      let nextReturn  = newline ? Fvi.#indexOf(chunk, '\r', start) : Infinity;

      for (;;) {
        const at = Math.min(nextNewline, nextReturn);

        if (at === Infinity) {
          break;
        }

        parts.push(chunk.slice(start, at));
        yield Fvi.#joined(parts, length + (at - start));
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

        // Each search is made again only once it has been passed, so that
        // the chunk is searched once for each kind of separator.
        if (nextNewline < start) {
          nextNewline = Fvi.#indexOf(chunk, newline ? '\n' : '\0', start);
        }

        if (nextReturn < start) {
          nextReturn = Fvi.#indexOf(chunk, '\r', start);
        }
      }

      if (start < chunk.length) {
        length += chunk.length - start;
        Fvi.#checkTextLength(length);
        parts.push(chunk.slice(start));
      }
    }

    return Fvi.#joined(parts, length);
  }

  /**
   * Checks the length of text that is to be one string (a whole input, one
   * of its lines, or a program) as it is gathered, so that text which is
   * too long is refused as soon as it is found to be, before more of it is
   * read.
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
   *   be, or the engine refuses it.
   */
  static #joined(pieces, length) {
    Fvi.#checkTextLength(length);

    return (pieces.length === 1) ? pieces[0] : Fvi.#join(pieces);
  }

  /**
   * Joins pieces, for {@link #joined}, refusing the text if the engine
   * refuses the string. (A method of its own so that {@link #joined}, which
   * every line calls, makes no closures.)
   *
   * @param {Array<string>} pieces The pieces.
   * @returns {string} The text.
   */
  static #join(pieces) {
    return StringUtil.attempt(() => pieces.join(''),
      () => FabrivalRuntimeError.textTooLong(StringUtil.MAX_LENGTH));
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
          value, Fvi.#fvalFormatName(indented, prefixed));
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
          value, Fvi.#fvalFormatName(indented, prefixed));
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
          if (value === undefined) {
            Fvi.#usageError(io, '`--read-format` needs a format.');
          }
          try {
            readFormat = ReadFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              Fvi.#usageError(io, e.message);
            }
            throw e;
          }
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

        case 'no-read': {
          if (value !== undefined) {
            Fvi.#usageError(io, '`--no-read` takes no value.');
          }
          noRead = true;
          break;
        }

        case 'arg-format': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--arg-format` needs a format.');
          }
          try {
            argFormat = ArgFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              Fvi.#usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'read-from': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--read-from` needs a path.');
          }
          readFrom.push(value);
          break;
        }

        case 'load-from': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--load-from` needs a path.');
          } else if (loadFrom !== null) {
            Fvi.#usageError(io, '`--load-from` cannot be repeated.');
          } else if (value === '-') {
            Fvi.#usageError(io, '`--load-from` cannot be read from stdin.');
          }
          loadFrom = value;
          break;
        }

        case 'read-value': {
          if (value === undefined) {
            Fvi.#usageError(io, '`--read-value` needs a value.');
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
          // A digit string too long to convert exactly is far out of range
          // all the same.
          width = /^[1-9][0-9]*$/.test(value ?? '') ? Number(value) : null;
          if (!Options.isWidthInRange(width)) {
            Fvi.#usageError(io, '`--tty-width` needs an integer from '
              + `${Options.MIN_WIDTH} through ${Options.MAX_WIDTH}.`);
          }
          break;
        }

        default: {
          Fvi.#usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (noRead) {
      // `--read-format` is allowed here, though it has nothing to describe
      // yet: it names the default format for whatever reading may later be
      // done from an expression.
      if (readFrom.length !== 0) {
        Fvi.#usageError(io,
          '`--read-from` cannot be combined with `--no-read`.');
      } else if (values !== null) {
        Fvi.#usageError(io, '`--read-value` cannot be combined with `--no-read`.');
      } else if ((expression === null) && (loadFrom === null)) {
        Fvi.#usageError(io, '`--no-read` needs an expression.');
      }
    }

    if (values !== null) {
      if (readFrom.length !== 0) {
        Fvi.#usageError(io, '`--read-value` cannot be combined with `--read-from`.');
      } else if (readFormat.hasVariants) {
        // The variants describe input, and `--read-value` reads none.
        Fvi.#usageError(io,
          '`--read-value` cannot be combined with `--read-format` variants.');
      }
    }

    if (readFormat.wholeFile && (readFrom.length > 1)) {
      Fvi.#usageError(io,
        '`--read-from` can only be repeated with the `multi` variant.');
    }

    // The program file is read once every option has been checked.
    const program = (loadFrom === null)
      ? (expression ?? 'value')
      : Fvi.#loadProgram(loadFrom, io);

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
      color,
      colorPalette,
      colorMode,
      width
    });
  }

  /**
   * Gets the output width to render at when `--tty-width` does not say: the
   * terminal's column count when stdout is a terminal and reports one,
   * clamped to {@link Options.MIN_WIDTH} through {@link Options.MAX_WIDTH},
   * else the renderer's default.
   *
   * @param {object} io The I/O environment.
   * @returns {number} The width.
   */
  static #widthOf(io) {
    const columns = io.isTTY ? io.columns : null;

    if (Number.isInteger(columns) && (columns > 0)) {
      return Options.clampWidth(columns);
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
      return PaletteOverride.fromValue(Fval1Parser.parseOne(text));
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

    const input = Fvi.#openOptionFile(io, 'tty-color-palette', path);
    let   text;

    try {
      text = Fvi.#wholeTextOf(Fvi.#readChunks(input, path));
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
   * Reads the file named by a `--load-from=<path>` option: the program. The
   * file is opened as an input source is (stdin, `-`, has been refused
   * already); a file that cannot be opened is a usage error naming the
   * option and the file, and text that is not valid UTF-8 is the usage error
   * a program that does not parse is, located in the file.
   *
   * @param {string} path The path.
   * @param {object} io The I/O environment, for opening the file and for
   *   reporting a usage error.
   * @returns {string} The program text.
   */
  static #loadProgram(path, io) {
    const input = Fvi.#openOptionFile(io, 'load-from', path);

    try {
      return Fvi.#wholeTextOf(Fvi.#readChunks(input, path));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return Fvi.#usageError(io, `--load-from: ${path}: ${e.message}`);
      } else if (e instanceof FabrivalError) {
        return Fvi.#usageError(io, `Invalid expression: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Opens a file named by an option, as an input source is opened. A file
   * that cannot be opened is a usage error naming the option and the file:
   * `--<option>: <path>: <why>`.
   *
   * @param {object} io The I/O environment.
   * @param {string} option The option's name, without the `--`.
   * @param {string} path The path.
   * @returns {{ read: Function, close: Function }} The open input.
   */
  static #openOptionFile(io, option, path) {
    try {
      return io.openSource(path);
    } catch (e) {
      return Fvi.#usageError(io, `--${option}: ${path}: ${e.message}`);
    }
  }

  /**
   * Gets the text of a source, for a parser: as given for a `--read-value`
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
      Fvi.#checkTextLength(length);
      chunks.push(next.value);
    }

    return Fvi.#joined(chunks, length);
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
