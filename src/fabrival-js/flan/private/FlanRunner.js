import {
  CliTool, Exit, OutputBuffer, SpanLocations, TextInput, TtyOptions,
  WriteFormat
} from '@this/cli-common';
import {
  FabricGlobals, FabricString, FabrivalError, FabrivalRuntimeError,
  FabrivalSyntaxError, FlanParser, FlanRuntime, FreeVariables, PrintFormat,
  TextPrintSink, ValuePrinter, VarRef, Vat
} from '@this/fabrival';

/** @typedef {import('@this/fabrival').Program} Program */

/**
 * A run of `flan`: the command line read, the program read and parsed, and
 * then either its AST written (`--debug-ast`) or the program run. A class of
 * static methods only.
 */
export class FlanRunner {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} The name a program given with `--eval` has in locations
   * and spans, as `fvi` names the program it is given.
   */
  static #EVAL_NAME = 'program';

  /**
   * @type {string} The name stdin has in locations and spans, when the
   * program is read from it (`-`), as `fvi` names stdin.
   */
  static #STDIN_NAME = 'stdin';

  /** @type {CliTool} The tool, for usage errors and `--tty`. */
  static #TOOL = new CliTool('flan');

  /** @type {string} Usage summary, for `--help`. */
  static #USAGE = `flan: Run a Flan program

Usage: flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan --help
       flan --version

Reads the Flan program at <program-path> (\`-\` for stdin), or with \`--eval\`
takes <program> as the program's text, and runs it. The arguments after the
program are \`globals.args\`, as strings. Options come before the program;
everything after it is an argument.

Options:
  --eval                    Take the program's text in place of its path.
  --debug-ast               Write the program's AST, as FVAL1, instead of
                            running it.
  --tty=<record>            The tty options for output \`flan\` writes itself
                            (today, \`--debug-ast\`'s), as \`fvi\` takes them:
                            a record in FVAL, \`@<path>\` to read the record
                            from a file, or \`none\`.

Exit status: 0 on success; 1 if the program could not be read or parsed, or
failed as it ran; 2 for a usage error.`;

  /**
   * Runs the tool, writing through a buffer which holds stdout's text until
   * it is full or something else is written, and is flushed at the end.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment (see `Flan.run()`).
   * @param {number} bufferSize How much stdout text to hold.
   * @returns {number} The exit status.
   * @throws {Exit} Thrown to end the run with a status.
   */
  static run(args, io, bufferSize) {
    const buffer = new OutputBuffer((text) => io.write(1, text), bufferSize);
    const write  = (fd, text) => {
      if (fd === 1) {
        buffer.write(text);
      } else {
        buffer.flush();
        io.write(fd, text);
      }
    };

    try {
      return FlanRunner.#run(args, Object.freeze({ ...io, write }));
    } finally {
      buffer.flush();
    }
  }

  /**
   * Ends the run with status 1, having reported a failure of the program.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message line.
   * @returns {never} Never returns.
   * @throws {Exit} Always, with status 1.
   */
  static #fail(io, message) {
    io.write(2, `${message}\n`);
    throw new Exit(1);
  }

  /**
   * Gets the message line for an error the program raised as it ran:
   * located at the span it carries, as far as the program's text has it.
   *
   * @param {Error} error The error.
   * @param {string} text The program's text.
   * @param {string} name The program's name in spans.
   * @returns {string} The message line.
   */
  static #messageOf(error, text, name) {
    if ((error instanceof FabrivalRuntimeError) && (error.span !== null)) {
      const location = SpanLocations.locationOf(text, name, error.span);

      if (location !== null) {
        return `${location}: ${error.catalogMessage}`;
      }
    }

    return error.message;
  }

  /**
   * Parses the options, which come before the program: `--help` and
   * `--version` end the run; `--` ends the options.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment.
   * @returns {{ debugAst: boolean, evaluate: boolean, tty: TtyOptions,
   *   rest: Array<string> }} The options, and the arguments from the program
   *   on.
   */
  static #parseArgs(args, io) {
    const tool     = FlanRunner.#TOOL;
    let   debugAst = false;
    let   evaluate = false;
    let   tty      = null;
    let   at       = 0;

    for (; at < args.length; at++) {
      const arg = args[at];

      if (arg === '--') {
        at++;
        break;
      } else if ((arg === '-') || !arg.startsWith('-')) {
        break;
      }

      const eq    = arg.indexOf('=');
      const name  = (eq === -1) ? arg : arg.slice(0, eq);
      const value = (eq === -1) ? null : arg.slice(eq + 1);

      switch (name) {
        case '--help': {
          io.write(1, `${FlanRunner.#USAGE}\n`);
          throw new Exit(0);
        }

        case '--version': {
          io.write(1, `flan ${io.version}\n`);
          throw new Exit(0);
        }

        case '--debug-ast':
        case '--eval': {
          if (value !== null) {
            tool.usageError(io, `\`${name}\` takes no value.`);
          }

          if (name === '--eval') {
            evaluate = true;
          } else {
            debugAst = true;
          }
          break;
        }

        case '--tty': {
          if ((value === null) || (value === '')) {
            return tool.usageError(io, '`--tty` needs a record.');
          } else if (tty !== null) {
            return tool.usageError(io, 'Cannot repeat `--tty`.');
          }

          tty = tool.ttyOptionsOf(value, io);
          break;
        }

        default: {
          tool.usageError(io, `Unknown option: ${arg}`);
        }
      }
    }

    if (at === args.length) {
      tool.usageError(io,
        evaluate ? '`--eval` needs a program.' : 'Missing program path.');
    }

    return {
      debugAst,
      evaluate,
      tty:  tty ?? TtyOptions.DEFAULT,
      rest: args.slice(at)
    };
  }

  /**
   * Gets the program's text and its name in spans: with `--eval`, the
   * argument itself; otherwise the file, or stdin for `-`, read to its end.
   *
   * @param {string} program The program argument.
   * @param {boolean} evaluate Whether `--eval` was given.
   * @param {object} io The I/O environment.
   * @returns {{ text: string, name: string }} The text and the name.
   */
  static #programOf(program, evaluate, io) {
    if (evaluate) {
      return { text: program, name: FlanRunner.#EVAL_NAME };
    }

    const name = (program === '-') ? FlanRunner.#STDIN_NAME : program;
    let   input;

    try {
      input = io.openSource(program);
    } catch (e) {
      const why = /** @type {Error} */ (e).message;

      return FlanRunner.#fail(io, `flan: ${name}: ${why}`);
    }

    try {
      return {
        text: TextInput.wholeTextOf(TextInput.readChunks(input, name)),
        name
      };
    } catch (e) {
      if (e instanceof FabrivalSyntaxError) {
        // Located in the file already.
        return FlanRunner.#fail(io, e.message);
      } else if (e instanceof FabrivalError) {
        return FlanRunner.#fail(io, `${name}: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Does the run.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment, writing through the buffer.
   * @returns {number} The exit status, `0`.
   * @throws {Exit} Thrown to end the run with any other status.
   */
  static #run(args, io) {
    const { debugAst, evaluate, tty, rest } = FlanRunner.#parseArgs(args, io);
    const { text, name } = FlanRunner.#programOf(rest[0], evaluate, io);

    /** @type {Program} */
    let program;

    try {
      program = FlanParser.parseProgram(text, name);
    } catch (e) {
      if (e instanceof FabrivalSyntaxError) {
        return FlanRunner.#fail(io, e.message);
      }
      throw e;
    }

    if (debugAst) {
      FlanRunner.#writeAst(program, tty, io);
      return 0;
    }

    const globalEnv = new Vat({
      stdout: new TextPrintSink((t) => io.write(1, t)),
      stderr: new TextPrintSink((t) => io.write(2, t))
    }).globalEnvironment;
    const bound = new Set([...globalEnv.names, 'globals']);

    for (const variable of FreeVariables.occurrencesOf(program)) {
      if (!bound.has(variable.name)) {
        const message = 'Unbound variable: '
          + `\`${VarRef.referenceTextOf(variable.name)}\`.`;
        const location = (variable.span === null)
          ? null
          : SpanLocations.locationOf(text, name, variable.span);

        FlanRunner.#fail(io,
          (location === null) ? `flan: ${message}` : `${location}: ${message}`);
      }
    }

    const env = globalEnv.with('globals', FabricGlobals.from({
      env:  io.env ?? {},
      argv: io.argv,
      args: rest.slice(1).map((a) => new FabricString(a))
    }));

    const prepared = FlanRuntime.prepareProgram(program);

    try {
      for (const result_unused of prepared.results(env)) {
        // A result is discarded: output is what the program prints.
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        return FlanRunner.#fail(io, FlanRunner.#messageOf(e, text, name));
      }
      throw e;
    }

    return 0;
  }

  /**
   * Writes the program's AST to stdout, as FVAL1 in the default layout,
   * styled and laid out per `--tty` and what the output is.
   *
   * @param {Program} program The program.
   * @param {TtyOptions} tty The tty options.
   * @param {object} io The I/O environment.
   */
  static #writeAst(program, tty, io) {
    let printer;

    try {
      const record = tty.printOptions(WriteFormat.DEFAULT, {
        isTTY:           io.isTTY ?? false,
        columns:         io.columns ?? null,
        env:             io.env ?? {},
        queryBackground: () => io.queryBackground?.() ?? null
      });

      printer = new ValuePrinter(PrintFormat.fromOptions(record));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        FlanRunner.#TOOL.usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }

    printer.print(program, (t) => io.write(1, t));
  }

  static {
    Object.freeze(this);
  }
}
