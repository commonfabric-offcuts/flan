import {
  CliTool, Exit, TextInput, TtyOptions, WriteFormat
} from '@this/cli-common';
import {
  AnsiRenderer, FabricString, FabrivalArgumentError, FabrivalError,
  FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { IncrementalWrites } from '#p/IncrementalWrites';
import { InputReader } from '#p/InputReader';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
import { RunEnvironment } from '#p/RunEnvironment';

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

  /**
   * @type {CliTool} The tool, for reporting usage errors and located errors,
   * opening the files options name, and reading `--tty`.
   */
  static TOOL = new CliTool('fvi');

  /** @type {string} Usage summary, for `--help`. */
  static #USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<statements> [<arg> ...]]
       fvi [<option> ...] --load-from=<path> [<option> ...] [--] [<arg> ...]
       fvi --help
       fvi --version

Reads FabricValue text, evaluates a statement sequence (default: \`it\`, the
value itself) against each value, and writes each expression's result. The
arguments after the statements (with \`--load-from\`, all the non-option
arguments) are \`globals.args\`.

Input:
  --read-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`,
                            \`jsonc\`, \`string\`, or \`flan-code\`. Variants,
                            comma-separated: \`multi\` (default) or
                            \`whole-file\` (always, for \`flan-code\`); for
                            \`string:multi\` also \`newline-separated\` (default),
                            \`newline-terminated\`, \`null-separated\`, or
                            \`null-terminated\`.
  --read-from=<path>        Read this file instead of stdin (\`-\`). Repeatable
                            with \`multi\`.
  --read-value=<value>      Take this value instead of reading. Repeatable.
  --no-read                 Read no input; evaluate the statements once.
  --arg-format=<format>     How each <arg> becomes a value: \`string\` (default),
                            \`fval1\`, \`fvj1\`, \`json\`, \`jsonc\`, or
                            \`flan-code\`.

Evaluation:
  --load-from=<path>        Load the statement sequence from this file instead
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

    const dataFormat = InputReader.dataFormatFor(format);

    return options.args.map((arg, i) => {
      try {
        return dataFormat.parseWhole(arg, `argument #${i + 1}`);
      } catch (e) {
        if (e instanceof FabrivalSyntaxError) {
          return CommandLine.TOOL.locatedError(io, e.message);
        } else if (e instanceof FabrivalError) {
          return CommandLine.TOOL.usageError(io, e.message);
        }
        throw e;
      }
    });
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
            CommandLine.TOOL.usageError(io, '`--read-format` needs a format.');
          }
          try {
            readFormat = ReadFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.TOOL.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-format': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--write-format` needs a format.');
          }
          try {
            writeFormat = WriteFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.TOOL.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'write-to': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--write-to` needs a path.');
          } else if (writeTo !== null) {
            CommandLine.TOOL.usageError(io, 'Cannot repeat `--write-to`.');
          }
          writeTo = value;
          break;
        }

        case 'append-to': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--append-to` needs a path.');
          } else if (appendTo !== null) {
            CommandLine.TOOL.usageError(io, 'Cannot repeat `--append-to`.');
          }
          appendTo = value;
          break;
        }

        case 'incremental-writes': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--incremental-writes` needs a mode.');
          }
          const choice = IncrementalWrites.parse(value);
          if (choice === null) {
            CommandLine.TOOL.usageError(io, `Unknown incremental-writes mode: ${value}`);
          }
          incrementalWrites = choice;
          break;
        }

        case 'no-read': {
          if (value !== undefined) {
            CommandLine.TOOL.usageError(io, '`--no-read` takes no value.');
          }
          noRead = true;
          break;
        }

        case 'arg-format': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--arg-format` needs a format.');
          }
          try {
            argFormat = ArgFormat.parse(value);
          } catch (e) {
            if (e instanceof FabrivalArgumentError) {
              CommandLine.TOOL.usageError(io, e.message);
            }
            throw e;
          }
          break;
        }

        case 'read-from': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--read-from` needs a path.');
          }
          readFrom.push(value);
          break;
        }

        case 'load-from': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--load-from` needs a path.');
          } else if (loadFrom !== null) {
            CommandLine.TOOL.usageError(io, 'Cannot repeat `--load-from`.');
          } else if (value === '-') {
            CommandLine.TOOL.usageError(io, 'Cannot read `--load-from` from stdin.');
          }
          loadFrom = value;
          break;
        }

        case 'read-value': {
          if (value === undefined) {
            CommandLine.TOOL.usageError(io, '`--read-value` needs a value.');
          }
          (values ??= []).push(value);
          break;
        }

        case 'tty': {
          if ((value === undefined) || (value === '')) {
            CommandLine.TOOL.usageError(io, '`--tty` needs a record.');
          } else if (tty !== null) {
            CommandLine.TOOL.usageError(io, 'Cannot repeat `--tty`.');
          }
          tty = CommandLine.TOOL.ttyOptionsOf(value, io);
          break;
        }

        default: {
          CommandLine.TOOL.usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (noRead) {
      // `--read-format` is allowed here, though it has nothing to describe
      // yet: it names the default format for whatever reading may later be
      // done from an expression.
      if (readFrom.length !== 0) {
        CommandLine.TOOL.usageError(io,
          'Cannot combine `--read-from` with `--no-read`.');
      } else if (values !== null) {
        CommandLine.TOOL.usageError(io, 'Cannot combine `--read-value` with `--no-read`.');
      } else if ((expression === null) && (loadFrom === null)) {
        CommandLine.TOOL.usageError(io, '`--no-read` needs an expression.');
      }
    }

    if (values !== null) {
      if (readFrom.length !== 0) {
        CommandLine.TOOL.usageError(io, 'Cannot combine `--read-value` with `--read-from`.');
      } else if (readFormat.hasVariants) {
        // The variants describe input, and `--read-value` reads none.
        CommandLine.TOOL.usageError(io,
          'Cannot combine `--read-value` with `--read-format` variants.');
      }
    }

    if ((writeTo !== null) && (appendTo !== null)) {
      CommandLine.TOOL.usageError(io,
        'Cannot combine `--write-to` with `--append-to`.');
    }

    if (readFormat.wholeFile && (readFrom.length > 1)) {
      CommandLine.TOOL.usageError(io,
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
    const input = CommandLine.TOOL.openOptionFile(io, 'load-from', path);

    try {
      return TextInput.wholeTextOf(TextInput.readChunks(input, path));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return CommandLine.TOOL.usageError(io, `--load-from: ${path}: ${e.message}`);
      } else if (e instanceof FabrivalError) {
        return CommandLine.TOOL.usageError(io, e.message);
      }
      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
