import {
  CliTool, Exit, TextInput, TtyOptions, WriteFormat
} from '@this/cli-common';
import { FabricArray, FabricBoolean, FabricString } from '@this/data-model';
import {
  FlanArgError, FlanError, FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { AnsiRenderer } from '@this/std-tty';

import { ArgFormat } from '#p/ArgFormat';
import { IncrementalWrites } from '#p/IncrementalWrites';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
import { RunEnvironment } from '#p/RunEnvironment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */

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

  /**
   * @type {string} The system Flan module of `fvi`'s command line as data:
   * the description of its options.
   */
  static #OPTIONS_MODULE = 'fviOptions';

  /** @type {string} Usage summary, for `--help`. */
  static #USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<statements> [<arg> ...]]
       fvi [<option> ...] --load-from=<path> [<option> ...] [--] [<arg> ...]
       fvi --help
       fvi --version

Reads FabricValue text, runs a program of statements (default: \`it\`, the
value itself) against each value, and writes each expression's result. The
arguments after the statements (with \`--load-from\`, all the non-option
arguments) are \`args\` (granted).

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
  --load-from=<path>        Load the statements from this file instead of
                            taking them from the arguments.

Output:
  --write-format=<format>[:<variants>]
                            Formats: \`fval1\` (default), \`fvj1\`, \`json\`,
                            \`jsonc\`, or \`debug\`. Variants, comma-separated:
                            \`indented\` (default), \`compact\`, \`prefixed\`,
                            and \`indent=<n>\` (spaces per level, 1 to 16;
                            default 2); variants alone mean \`fval1:\` and them.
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
   * `args` (granted), per `--arg-format`: each is one string as given, or is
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

    const dataFormat = ReadFormat.dataFormatFor(format);

    return options.args.map((arg, i) => {
      try {
        return dataFormat.parseWhole(arg, `argument #${i + 1}`);
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          return CommandLine.TOOL.locatedError(io, e.message);
        } else if (e instanceof FlanError) {
          return CommandLine.TOOL.usageError(io, e.message);
        }
        throw e;
      }
    });
  }

  /**
   * Parses the command line: its options by `fvi`'s description of them
   * (the system Flan module `fviOptions`), with `core:options`' `parse()`;
   * then writes the usage for `--help` or the version for `--version`, to
   * stdout, ending the run; and otherwise checks the options' values,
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
    const { options, rest } = CommandLine.#parseOptions(args, io);

    // `--help` and `--version` end the parsing where they are (`stops`), so
    // a mistake before one is reported, and anything after it is not read.
    if (options.help) {
      io.write(1, `${CommandLine.#USAGE}\n`);
      throw new Exit(0);
    } else if (options.version) {
      io.write(1, `fvi ${io.version}\n`);
      throw new Exit(0);
    }

    const valueOf = (/** @type {() => *} */ parse) => {
      try {
        return parse();
      } catch (e) {
        if (e instanceof FlanArgError) {
          return CommandLine.TOOL.usageError(io, e.message);
        }
        throw e;
      }
    };

    const readFormat = (options.readFormat === undefined)
      ? ReadFormat.DEFAULT
      : valueOf(() => ReadFormat.parse(options.readFormat));
    const writeFormat = (options.writeFormat === undefined)
      ? WriteFormat.DEFAULT
      : valueOf(() => WriteFormat.parse(options.writeFormat));
    const incrementalWrites = (options.incrementalWrites === undefined)
      ? IncrementalWrites.DEFAULT
      : IncrementalWrites.parse(options.incrementalWrites);
    const argFormat = (options.argFormat === undefined)
      ? ArgFormat.DEFAULT
      : valueOf(() => ArgFormat.parse(options.argFormat));
    const noRead   = options.noRead ?? false;
    const readFrom = options.readFrom ?? [];
    const values   = options.readValue ?? null;
    const loadFrom = options.loadFrom ?? null;
    const writeTo  = options.writeTo ?? null;
    const appendTo = options.appendTo ?? null;

    if (loadFrom === '-') {
      CommandLine.TOOL.usageError(io, 'Cannot read `--load-from` from stdin.');
    }

    const tty = (options.tty === undefined)
      ? TtyOptions.DEFAULT
      : CommandLine.TOOL.ttyOptionsOf(options.tty, io);

    // With `--load-from` there is no expression argument, and every
    // positional argument is an argument for `args`.
    const expression = (loadFrom === null) ? (rest[0] ?? null) : null;
    const extraArgs  = (loadFrom === null) ? rest.slice(1) : rest;

    // The combinations which depend on more than which options are given;
    // those which depend only on that are the description's `conflicts`.
    if (noRead && (expression === null) && (loadFrom === null)) {
      // `--read-format` is allowed here, though it has nothing to describe
      // yet: it names the default format for whatever reading may later be
      // done from an expression.
      CommandLine.TOOL.usageError(io, '`--no-read` needs an expression.');
    } else if ((values !== null) && readFormat.hasVariants) {
      // The variants describe input, and `--read-value` reads none.
      CommandLine.TOOL.usageError(io,
        'Cannot combine `--read-value` with `--read-format` variants.');
    } else if (readFormat.wholeFile && (readFrom.length > 1)) {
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
      tty
    });
  }

  /**
   * Converts a value of a parse's result to JS: a `string` to its text, a
   * `boolean` to a JS boolean, and an `array` to an array of those.
   *
   * @param {*} value The value.
   * @returns {*} The JS value.
   */
  static #jsOf(value) {
    if (value instanceof FabricArray) {
      const result = [];

      for (let i = 0; i < value.length; i++) {
        result.push(CommandLine.#jsOf(value.getElseNull(i)));
      }

      return result;
    } else if (value instanceof FabricString) {
      return value.value;
    } else if (value instanceof FabricBoolean) {
      return value.value;
    }

    throw FlanArgError.mustBe('value', 'a string, a boolean, or an array');
  }

  /**
   * Indicates whether something thrown by `core:options`' `parse()` is a
   * problem with the command line: a Flan error whose problem is one of the
   * catalog's `CommandOption*`.
   *
   * @param {*} thrown What was thrown.
   * @returns {boolean} `true` iff so.
   */
  static #isUsageProblem(thrown) {
    if (!(thrown instanceof FlanRuntimeError) || (thrown.value === null)) {
      return false;
    }

    const tag  = thrown.value.problem.tag.string;
    const name = ProblemCatalog.nameOfTag(tag);

    return (name !== null) && name.startsWith('CommandOption');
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
      if (e instanceof FlanRuntimeError) {
        return CommandLine.TOOL.usageError(io, `--load-from: ${path}: ${e.message}`);
      } else if (e instanceof FlanError) {
        return CommandLine.TOOL.usageError(io, e.message);
      }
      throw e;
    }
  }

  /**
   * Parses the command line's options with `core:options`' `parse()`, by
   * `fvi`'s description of them (the system Flan module `fviOptions`). A
   * problem with them (an unknown option, a value missing or not taken, a
   * value not among an option's choices, an option repeated, or two which
   * conflict) is a usage error, with the message the errors catalog gives
   * it; any other failure is a bug.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment, for reporting a usage error.
   * @returns {{ options: Readonly<Record<string, *>>, rest: Array<string> }}
   *   The options given, by key, each a string, an array of strings, or
   *   `true`; and the arguments after the options.
   */
  static #parseOptions(args, io) {
    const parse = /** @type {FabricFunction} */ (
      SystemFlan.coreSource('options').getElseNull('parse'));
    const describe = /** @type {FabricFunction} */ (
      SystemFlan.module(CommandLine.#OPTIONS_MODULE)
        .getElseNull('description'));
    const description =
      /** @type {BaseFabricValue} */ (describe.call([]));
    let result;

    try {
      result = /** @type {FabricRecord} */ (parse.call([
        description,
        new FabricArray(args.map((arg) => new FabricString(arg)))
      ]));
    } catch (e) {
      if (CommandLine.#isUsageProblem(e)) {
        return CommandLine.TOOL.usageError(io,
          /** @type {FlanRuntimeError} */ (e).catalogMessage);
      }
      throw e;
    }

    const options = {};

    for (const [key, value] of
      /** @type {FabricRecord} */ (result.getElseNull('options')).entries()) {
      options[key] = CommandLine.#jsOf(value);
    }

    return {
      options: Object.freeze(options),
      rest:    CommandLine.#jsOf(result.getElseNull('args'))
    };
  }

  static {
    Object.freeze(this);
  }
}
