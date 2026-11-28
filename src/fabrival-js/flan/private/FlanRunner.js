import {
  CliTool, Exit, OutputBuffer, SpanLocations, StreamStyles, TextInput,
  TtyOptions, WriteFormat
} from '@this/cli-common';
import {
  FabricGlobals, FabricString, FabrivalError, FabrivalRuntimeError,
  FabrivalSyntaxError, FlanParser, FlanRuntime, FreeVariables, PrintFormat,
  TextPrintSink, ValuePrinter, VarRef, Vat
} from '@this/fabrival';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/fabrival').PrintTextStyle} PrintTextStyle */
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
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --debug-ast               Write the program's AST, as FVAL1, instead of
                            running it.
  --tty=<record>            The tty options, as \`fvi\` takes them: a record
                            in FVAL, \`@<path>\` to read the record from a
                            file, or \`none\`. They style what \`flan\` writes
                            itself (\`--debug-ast\`'s output), and what the
                            program prints to \`stdout\` and \`stderr\` where
                            it does not say how.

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

    // The terminal is asked for its background color at most once, for
    // whatever needs the answer.
    const queryBackground =
      StreamStyles.onceOnly(() => io.queryBackground?.() ?? null);
    const streamStyles    = debugAst
      ? null
      : FlanRunner.#streamStylesFor(tty, io, queryBackground);
    const { text, name }  = FlanRunner.#programOf(rest[0], evaluate, io);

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
      FlanRunner.#writeAst(program, tty, io, queryBackground);
      return 0;
    }

    const styles    = /** @type {StreamStyles} */ (streamStyles);
    const stdout    = FlanRunner.#sinkFor(1, io, styles);
    const globalEnv = new Vat({
      stdout,
      stderr: FlanRunner.#sinkFor(2, io, styles)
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

    // With `--eval`, the value of the program's last statement, if that is
    // an expression which produces one, is printed to `stdout` as the
    // program's own `stdout.printValue()` would with no options. Every other
    // result is discarded: output is what the program prints.
    const statements = program.statements;
    const printLast  = evaluate
      && (statements[statements.length - 1].kind !== 'varDef');
    let   last       = null;

    try {
      for (const result of prepared.results(env)) {
        last = result;
      }

      if (printLast && (last !== null)) {
        stdout.printValue(last, PrintFormat.DEFAULT);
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
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the terminal for its background color.
   */
  static #writeAst(program, tty, io, queryBackground) {
    let printer;

    try {
      const record = tty.printOptions(WriteFormat.DEFAULT, {
        isTTY:   io.isTTY ?? false,
        columns: io.columns ?? null,
        env:     io.env ?? {},
        queryBackground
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

  /**
   * Makes the print sink for one of the program's streams: text written to
   * the stream's descriptor, with what the program prints there styled and
   * laid out by the stream's settings where it does not say how
   * (`StreamStyles#formatFor()`).
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {object} io The I/O environment.
   * @param {StreamStyles} styles The streams' settings.
   * @returns {{ printStr: Function, printValue: Function }} The sink.
   */
  static #sinkFor(fd, io, styles) {
    const sink = new TextPrintSink((t) => io.write(fd, t));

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

    return Object.freeze({ printStr, printValue });
  }

  /**
   * Makes the settings the program's `stdout` and `stderr` are printed with
   * where it gives none itself: what `--tty` and the facts about each stream
   * resolve to ({@link StreamStyles}).
   *
   * @param {TtyOptions} tty The tty options.
   * @param {object} io The I/O environment: its environment variables, and
   *   the facts about stdout (`isTTY`, `columns`) and stderr
   *   (`stderrIsTTY`, `stderrColumns`).
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the terminal for its background color, at most once.
   * @returns {StreamStyles} The settings.
   */
  static #streamStylesFor(tty, io, queryBackground) {
    return new StreamStyles(tty, {
      env:    io.env ?? {},
      stdout: { isTTY: Boolean(io.isTTY), columns: io.columns ?? null },
      stderr: {
        isTTY:   Boolean(io.stderrIsTTY),
        columns: io.stderrColumns ?? null
      },
      queryBackground
    });
  }

  static {
    Object.freeze(this);
  }
}
