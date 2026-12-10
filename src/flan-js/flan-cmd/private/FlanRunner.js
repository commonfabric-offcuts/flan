import {
  CliTool, CommandLinePrelude, Exit, OutputBuffer, ProgramChecks,
  SpanLocations, StreamStyles, TextInput, TtyOptions, WriteFormat
} from '@this/cli-common';
import {
  FabricFileSystem, FabricString, FlanAstError, FlanError,
  FlanRuntimeError, FlanSyntaxError, FlanAst, FlanParser, Fval1Parser,
  PrintFormat, StandardImports, TextPrintSink, ValuePrinter, Vat, VatMaker
} from '@this/flan';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/flan').Program} Program */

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
   * @type {RegExp} Text which is a program's AST rather than its source:
   * FVAL1 text beginning with the format prefix `fval1:` (after any
   * whitespace), which no Flan program can begin with.
   */
  static #AST_REGEX = /^\s*fval1:/;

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

  /**
   * @type {{ read: (buffer: Uint8Array) => number }} A byte source which has
   * ended, for `stdin` when the program was read from stdin.
   */
  static #ENDED_SOURCE = Object.freeze({ read: () => 0 });

  /**
   * @type {PrintFormat} The format `--eval` prints the program's value in:
   * the default (`debug`, indented), showing an object's state.
   */
  static #RESULT_FORMAT = PrintFormat.DEFAULT.withState();

  /** @type {CliTool} The tool, for usage errors and `--tty`. */
  static #TOOL = new CliTool('flan');

  /** @type {string} Usage summary, for `--help`. */
  static #USAGE = `flan: Run a Flan program

Usage: flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan --help
       flan --version

Reads the Flan program at <program-path> (\`-\` for stdin), or with \`--eval\`
takes <program> as the program's text, and runs it. A program which begins
\`fval1:\` is the program's AST, as FVAL1. The arguments after the
program are \`args\` (from \`cap:\`), as strings. Options come before the
program; everything after it is an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --debug-ast[=docs]        Write the program's AST, as FVAL1, instead of
                            running it; with \`=docs\`, with the text of its
                            doc comments.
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
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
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

    // Bytes go after the text held, so that everything comes out in the
    // order it was written; a host with no way to write bytes has none.
    const writeBytes = (typeof io.writeBytes === 'function')
      ? (/** @type {number} */ fd, /** @type {Uint8Array} */ bytes) => {
        buffer.flush();
        io.writeBytes(fd, bytes);
      }
      : undefined;

    try {
      return FlanRunner.#run(args, Object.freeze({ ...io, write, writeBytes }));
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
   * Parses the options, which come before the program: `--help` and
   * `--version` end the run; `--` ends the options.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment.
   * @returns {{ debugAst: boolean, docs: boolean, evaluate: boolean,
   *   tty: TtyOptions, rest: Array<string> }} The options, and the arguments
   *   from the program on.
   */
  static #parseArgs(args, io) {
    const tool     = FlanRunner.#TOOL;
    let   debugAst = false;
    let   docs     = false;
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

        case '--debug-ast': {
          if ((value !== null) && (value !== 'docs')) {
            tool.usageError(io,
              '`--debug-ast` takes no value, or `docs`.');
          }

          debugAst = true;
          docs     = (value === 'docs');
          break;
        }

        case '--eval': {
          if (value !== null) {
            tool.usageError(io, `\`${name}\` takes no value.`);
          }

          evaluate = true;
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
      docs,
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
      if (e instanceof FlanSyntaxError) {
        // Located in the file already.
        return FlanRunner.#fail(io, e.message);
      } else if (e instanceof FlanError) {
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
   * @returns {number} The exit status: `0`, or what the program gave
   *   `exit.break(...)`.
   * @throws {Exit} Thrown to end the run with any other status.
   */
  static #run(args, io) {
    const { debugAst, docs, evaluate, tty, rest } =
      FlanRunner.#parseArgs(args, io);

    // The terminal is asked for its background color at most once, for
    // whatever needs the answer.
    const queryBackground = StreamStyles.backgroundQueryOf(io);
    const streamStyles    = debugAst
      ? null
      : StreamStyles.forIo(tty, io, queryBackground);
    const { text, name }  = FlanRunner.#programOf(rest[0], evaluate, io);
    const isAst           = FlanRunner.#AST_REGEX.test(text);

    // The run's one vat is made from this import resolution. Its streams
    // print through the run's styles, which a run that only shows the
    // program's AST does not have, and does not print through.
    const styles  = /** @type {StreamStyles} */ (streamStyles);
    const stdout  = FlanRunner.#sinkFor(1, io, styles);
    const imports = StandardImports.of({
      stdout,
      stderr:     FlanRunner.#sinkFor(2, io, styles),
      stdin:      FlanRunner.#stdinOf(!evaluate && (rest[0] === '-'), io),
      fileSystem: FlanRunner.#fileOpenerOf(io),
      vats:       VatMaker.STANDARD,
      exit:       true,
      terminal:   io.terminal ?? null,
      args:       rest.slice(1).map((a) => new FabricString(a)),
      argv:       io.argv,
      env:        io.env ?? {}
    });

    // A program given with `--eval` (as text, not an AST) has the
    // command-line prelude's imports, before its own. A program from a
    // file, or given as an AST, has none.
    const prelude = (evaluate && !isAst)
      ? CommandLinePrelude.importsOf(imports)
      : [];

    // A program's body is a block without braces; with `--eval`, it may
    // instead be one expression. Text which begins `fval1:` is instead a
    // program's AST, as FVAL1, whose root must be a `Program`.
    /** @type {Program} */
    let program;

    try {
      if (isAst) {
        program = FlanAst.programFromValue(Fval1Parser.parseOne(text, name));
      } else {
        program = evaluate
          ? FlanParser.parseEvalProgram(text, name, prelude, { docs })
          : FlanParser.parseProgram(text, name, { docs });
      }
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        return FlanRunner.#fail(io, e.message);
      } else if (e instanceof FlanAstError) {
        return FlanRunner.#fail(io, `${name}: ${e.message}`);
      }
      throw e;
    }

    // Where the program's spans point: into the text, or, for an AST, into
    // the source it was parsed from, which this run does not have. Its
    // locations are then the spans' own (`<path>@<start>+<length>`), the
    // path inherited from the root's span, if it has one.
    const sourceText = isAst ? null : text;
    const sourcePath = isAst ? (program.span?.path ?? name) : name;

    if (debugAst) {
      FlanRunner.#writeAst(program, tty, io, queryBackground);
      return 0;
    }

    const vat     = new Vat(imports);
    const unbound = ProgramChecks.unboundOf(program, []);

    if (unbound !== null) {
      const location = (unbound.span === null)
        ? null
        : SpanLocations.locationOf(sourceText, sourcePath, unbound.span);

      FlanRunner.#fail(io, (location === null)
        ? `flan: ${unbound.message}`
        : `${location}: ${unbound.message}`);
    }

    const env = vat.globalEnvironment;

    // The program is translated with the vat's intrinsics and import sources;
    // an import of a source or a name which is not there is located in the
    // program, as an unbound variable is.
    let prepared;

    try {
      prepared = vat.prepareProgram(program);
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        return FlanRunner.#fail(io,
          SpanLocations.messageOf(e, sourceText, sourcePath));
      }
      throw e;
    }

    // With `--eval`, the program's value, if it produces one, is printed to
    // `stdout` as the program's own `core.dataFormats.debug.write(stdout, v)`
    // would with no options, except that an object of a user-defined class
    // shows its state (the host's own rendering, as tooling, may): the
    // expression's, or the block's (its `=>` result). A program run from a
    // file prints only what it prints itself.
    // The files the program opened and left open are closed when it ends,
    // however it ends. A call of `exit.break(...)` ends it at once, with the
    // status given (and prints no value).
    const fileSystem = vat.capabilityElseNull('fileSystem');

    try {
      const value = prepared.evaluateElseNull(env);

      if (evaluate && (value !== null)) {
        stdout.printValue(value, FlanRunner.#RESULT_FORMAT);
      }
    } catch (e) {
      const status = vat.exitStatusOf(e);

      if (status !== null) {
        return status;
      } else if (e instanceof FlanError) {
        return FlanRunner.#fail(io,
          SpanLocations.messageOf(e, sourceText, sourcePath));
      }
      throw e;
    } finally {
      vat.finish();

      if (fileSystem instanceof FabricFileSystem) {
        fileSystem.closeAll();
      }
    }

    return 0;
  }

  /**
   * Gets the file opener of the program's `fileSystem`: the host's opens,
   * if it has a way to open files to write; otherwise none, and the program
   * has no `fileSystem`. A path is a path: `-` is the file of that name, not
   * stdin.
   *
   * @param {object} io The I/O environment.
   * @returns {?{ openSource: Function, openOutput: Function }} The opener,
   *   or `null` for none.
   */
  static #fileOpenerOf(io) {
    if (typeof io.openOutput !== 'function') {
      return null;
    }

    return Object.freeze({
      openSource: (/** @type {string} */ path) =>
        io.openSource((path === '-') ? './-' : path),
      openOutput: (/** @type {string} */ path, /** @type {boolean} */ append) =>
        io.openOutput(path, append)
    });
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

      printer = new ValuePrinter(
        PrintFormat.fromOptions(record, null, 'print'));
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        FlanRunner.#TOOL.usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }

    printer.print(program, (t) => io.write(1, t));
  }

  /**
   * Gets the byte source of the program's `stdin`: stdin, opened as a file
   * named `-` is; or, if the program itself was read from stdin, a source
   * which has ended, stdin having been read to its end already. If stdin
   * cannot be opened, the program has no `stdin`.
   *
   * @param {boolean} programFromStdin Whether the program was read from
   *   stdin.
   * @param {object} io The I/O environment, with its fact about stdin
   *   (`stdinIsTTY`), which the stream's `isTerminal` gives.
   * @returns {?{ read: (buffer: Uint8Array) => number,
   *   isTerminal?: boolean }} The source, or `null` for none.
   */
  static #stdinOf(programFromStdin, io) {
    if (programFromStdin) {
      return FlanRunner.#ENDED_SOURCE;
    }

    let source;

    try {
      source = io.openSource('-');
    } catch {
      return null;
    }

    if (!io.stdinIsTTY) {
      return source;
    }

    return Object.freeze({
      read:       (/** @type {Uint8Array} */ buffer) => source.read(buffer),
      close:      () => source.close?.(),
      isTerminal: true
    });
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
   * @returns {{ printStr: Function, printValue: Function,
   *   writeBytes: (Function|undefined), isTerminal: boolean,
   *   columns: ?number }} The sink, with the I/O environment's facts about
   *   the stream (`isTTY` and `columns` for stdout, `stderrIsTTY` and
   *   `stderrColumns` for stderr).
   */
  static #sinkFor(fd, io, styles) {
    const sink = new TextPrintSink((t) => io.write(fd, t));

    /**
     * @param {Uint8Array} bytes The bytes.
     * @returns {void}
     */
    const writeBytes = (typeof io.writeBytes === 'function')
      ? (bytes) => io.writeBytes(fd, bytes)
      : undefined;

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

    const isTerminal = Boolean((fd === 1) ? io.isTTY : io.stderrIsTTY);
    const columns    = isTerminal
      ? (((fd === 1) ? io.columns : io.stderrColumns) ?? null)
      : null;

    return Object.freeze({
      printStr, printValue, writeBytes, isTerminal, columns
    });
  }

  static {
    Object.freeze(this);
  }
}
