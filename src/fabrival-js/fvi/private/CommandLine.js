import {
  AnsiRenderer, FabricString, FabrivalArgumentError, FabrivalError,
  FabrivalRuntimeError, FabrivalSyntaxError, Fval1Parser
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { Exit } from '#p/Exit';
import { IncrementalWrites } from '#p/IncrementalWrites';
import { InputReader } from '#p/InputReader';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
import { RunEnvironment } from '#p/RunEnvironment';
import { TtyOptions } from '#p/TtyOptions';
import { WriteFormat } from '#p/WriteFormat';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */

/**
 * `fvi`'s command line: the usage text, the parsing of the arguments into
 * {@link Options} (with the files that options name), the translation of the
 * arguments after the statements into values, and the reporting of a usage
 * error. A class of static methods only.
 */
export class CommandLine {
  // @defaultConstructor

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
  static argValues(options, io) {
    const format = options.argFormat;

    if (format === ArgFormat.DEFAULT) {
      return options.args.map((arg) => new FabricString(arg));
    }

    const parser = InputReader.parserFor(format);

    return options.args.map((arg, i) => {
      try {
        return parser.parseOne(arg, `argument #${i + 1}`);
      } catch (e) {
        if (e instanceof FabrivalSyntaxError) {
          return CommandLine.locatedError(io, e.message);
        } else if (e instanceof FabrivalError) {
          return CommandLine.usageError(io, e.message);
        }
        throw e;
      }
    });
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
  static openOptionFile(io, option, path,
      open = () => io.openSource(path)) {
    try {
      return open();
    } catch (e) {
      return CommandLine.usageError(io, `--${option}: ${path}: ${e.message}`);
    }
  }

  /**
   * Parses the command line: writes the usage for `--help` or the version for
   * `--version`, to stdout, ending the run; and otherwise parses the options,
   * reading the files they name.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment, for opening the files options
   *   name and for reporting a usage error.
   * @returns {Options} The parsed options.
   * @throws {Exit} Thrown to end the run: with status 0 after `--help` or
   *   `--version`, and with status 2 for a usage error.
   */
  static parse(args, io) {
    // `--help` and `--version` take precedence over everything else,
    // including otherwise-invalid arguments. Only arguments before a `--`
    // count.
    const optionArgs =
      args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);

    if (optionArgs.includes('--help')) {
      io.write(1, `${CommandLine.#USAGE}\n`);
      throw new Exit(0);
    } else if (optionArgs.includes('--version')) {
      io.write(1, `fvi ${io.version}\n`);
      throw new Exit(0);
    }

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
            CommandLine.usageError(io, '`--read-format` needs a format.');
          }
          try {
            readFormat = ReadFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-format': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--write-format` needs a format.');
          }
          try {
            writeFormat = WriteFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-to': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--write-to` needs a path.');
          } else if (writeTo !== null) {
            CommandLine.usageError(io, 'Cannot repeat `--write-to`.');
          }
          writeTo = value;
          break;
        }

        case 'append-to': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--append-to` needs a path.');
          } else if (appendTo !== null) {
            CommandLine.usageError(io, 'Cannot repeat `--append-to`.');
          }
          appendTo = value;
          break;
        }

        case 'incremental-writes': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--incremental-writes` needs a mode.');
          }
          const choice = IncrementalWrites.parse(value);
          if (choice === null) {
            CommandLine.usageError(io, `Unknown incremental-writes mode: ${value}`);
          }
          incrementalWrites = choice;
          break;
        }

        case 'no-read': {
          if (value !== undefined) {
            CommandLine.usageError(io, '`--no-read` takes no value.');
          }
          noRead = true;
          break;
        }

        case 'arg-format': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--arg-format` needs a format.');
          }
          try {
            argFormat = ArgFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'read-from': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--read-from` needs a path.');
          }
          readFrom.push(value);
          break;
        }

        case 'load-from': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--load-from` needs a path.');
          } else if (loadFrom !== null) {
            CommandLine.usageError(io, 'Cannot repeat `--load-from`.');
          } else if (value === '-') {
            CommandLine.usageError(io, 'Cannot read `--load-from` from stdin.');
          }
          loadFrom = value;
          break;
        }

        case 'read-value': {
          if (value === undefined) {
            CommandLine.usageError(io, '`--read-value` needs a value.');
          }
          (values ??= []).push(value);
          break;
        }

        case 'tty': {
          if ((value === undefined) || (value === '')) {
            CommandLine.usageError(io, '`--tty` needs a record.');
          } else if (tty !== null) {
            CommandLine.usageError(io, 'Cannot repeat `--tty`.');
          }
          tty = CommandLine.#ttyOptionsOf(value, io);
          break;
        }

        default: {
          CommandLine.usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (noRead) {
      // `--read-format` is allowed here, though it has nothing to describe
      // yet: it names the default format for whatever reading may later be
      // done from an expression.
      if (readFrom.length !== 0) {
        CommandLine.usageError(io,
          'Cannot combine `--read-from` with `--no-read`.');
      } else if (values !== null) {
        CommandLine.usageError(io, 'Cannot combine `--read-value` with `--no-read`.');
      } else if ((expression === null) && (loadFrom === null)) {
        CommandLine.usageError(io, '`--no-read` needs an expression.');
      }
    }

    if (values !== null) {
      if (readFrom.length !== 0) {
        CommandLine.usageError(io, 'Cannot combine `--read-value` with `--read-from`.');
      } else if (readFormat.hasVariants) {
        // The variants describe input, and `--read-value` reads none.
        CommandLine.usageError(io,
          'Cannot combine `--read-value` with `--read-format` variants.');
      }
    }

    if ((writeTo !== null) && (appendTo !== null)) {
      CommandLine.usageError(io,
        'Cannot combine `--write-to` with `--append-to`.');
    }

    if (readFormat.wholeFile && (readFrom.length > 1)) {
      CommandLine.usageError(io,
        'Cannot repeat `--read-from` without the `multi` variant.');
    }

    // Every option has now been checked; read the program file.
    const program = (loadFrom === null)
      ? (expression ?? RunEnvironment.ITEM_VARIABLE)
      : CommandLine.#loadProgram(loadFrom, io);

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
   * Reports an error which has a position to cite (a syntax error in the
   * program or in an argument's value, or a variable the program does not
   * bind) with the status `usageError()` gives one in the command line, but
   * without `fvi:` before it, the message beginning with its location
   * instead, and without the pointer to `--help`, which is no help with it.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message, its location first.
   * @returns {never} Never returns.
   * @throws {Exit} Always, with status 2.
   */
  static locatedError(io, message) {
    io.write(2, `${message}\n`);
    throw new Exit(2);
  }

  /**
   * Reports a usage error and exits with status 2.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message.
   * @returns {never} Never returns.
   */
  static usageError(io, message) {
    io.write(2, `fvi: ${message}\nTry \`fvi --help\`.\n`);
    throw new Exit(2);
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
    const input = CommandLine.openOptionFile(io, 'load-from', path);

    try {
      return InputReader.wholeTextOf(InputReader.readChunks(input, path));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return CommandLine.usageError(io, `--load-from: ${path}: ${e.message}`);
      } else if (e instanceof FabrivalError) {
        return CommandLine.usageError(io, e.message);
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
      return CommandLine.usageError(io, 'Cannot read `--tty` from stdin.');
    }

    try {
      const text = (path === null)
        ? value
        : InputReader.wholeTextOf(InputReader.readChunks(
          CommandLine.openOptionFile(io, 'tty', path), path));

      // A syntax error is located in the file, if there is one, as an
      // input's is in its source; in the option's own text, by its line and
      // column alone.
      return TtyOptions.fromValue(Fval1Parser.parseOne(text, path));
    } catch (e) {
      if (e instanceof FabrivalSyntaxError) {
        return CommandLine.usageError(io, `--tty: ${e.message}`);
      } else if (e instanceof FabrivalError) {
        const where = (path === null) ? '' : `${path}: `;

        return CommandLine.usageError(io, `--tty: ${where}${e.message}`);
      }
      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
