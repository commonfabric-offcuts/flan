import {
  CliTool, CommandLinePrelude, Exit, HostGrants, OutputBuffer, PartialLine,
  ProgramChecks, SpanLocations, StandardStreams, StreamStyles, TextInput,
  TtyOptions
} from '@this/cli-common';
import { Fval1Parser } from '@this/codec-fval1';
import { FabricString } from '@this/data-model';
import {
  FlanAstError, FlanError, FlanRuntimeError, FlanSyntaxError, LineLocator,
  SourceName
} from '@this/error';
import { FlanAst, Project } from '@this/flan-ast';
import {
  ProgramModules, StandardImports, SyntaxRecovery, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import {
  FabricFileSystem, FabricOutputStream, FabricVats
} from '@this/std-core';
import { PrintFormat, TextPrintSink, ValuePrinter } from '@this/std-print';
import { MessageText } from '@this/text-syntax';

import { ProjectFiles } from '#p/ProjectFiles';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/flan-ast').Program} Program */

/**
 * A run of `flan`: the command line read, the program read and parsed, and
 * then either its AST written (`--debug-ast`), or the program and its modules
 * checked (`--check`), or the program run. A class of static methods only.
 */
export class FlanRunner {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {RegExp} Text which is a program's AST rather than its source:
   * FVAL1 text beginning with the format prefix `fval1:`, which no Flan
   * program can begin with, after whitespace alone: FVAL1's whitespace
   * characters, which are Flan's too (space, tab, newline, and carriage
   * return), not the wider set of a regular expression's `\s`. A comment,
   * which FVAL1 and Flan take as whitespace, does not count here: text with
   * one before the prefix is read as Flan, which rejects the prefix.
   */
  static #AST_REGEX = /^[ \t\n\r]*fval1:/;

  /** @type {ReadonlyArray<string>} The options which take no value. */
  static #FLAGS = Object.freeze(['--check', '--eval', '--help', '--version']);

  /**
   * @type {PrintFormat} The format `--eval` prints the program's value in:
   * the default (`debug`, indented), showing an object's state.
   */
  static #RESULT_FORMAT = PrintFormat.DEFAULT.withState();

  /** @type {CliTool} The tool, for usage errors and `--tty`. */
  static #TOOL = new CliTool('flan');

  /**
   * Parses command-line options for a terminal invocation where no program
   * argument starts an interactive session. Returns `{ interactive: true,
   * tty }` when an interactive session should start, or `{ interactive: false,
   * tty: null }` when a program argument was given (so normal {@link #run}
   * handles the invocation). Throws {@link Exit} for `--help`, `--version`,
   * or a usage error.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment.
   * @returns {{ interactive: boolean, tty: ?TtyOptions }} Whether to start an
   *   interactive session, and its `--tty` options.
   * @throws {Exit} Thrown for `--help`, `--version`, or a usage error.
   */
  static parseInteractive(args, io) {
    // Quick scan: if any non-option argument follows the options, let `run()`
    // handle everything without reading option files twice.
    for (const arg of args) {
      if (arg === '--') {
        break;
      } else if ((arg === '-') || !arg.startsWith('-')) {
        return { interactive: false, tty: null };
      }
    }

    const parsed = FlanRunner.#parseArgs(args, io, true);

    if (parsed.rest.length !== 0) {
      return { interactive: false, tty: null };
    }

    return { interactive: true, tty: parsed.tty };
  }

  /**
   * Runs the tool, writing through a buffer which holds stdout's text until
   * it is full, something else is written, or stdin or a file is read, and
   * is flushed at the end; each write as `StandardStreams` does it, so that
   * one which finds the reader of stdout or stderr gone ends the run, and
   * one which fails otherwise is a runtime error.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
   * @param {number} bufferSize How much stdout text to hold, in bytes of UTF-8.
   * @returns {number} The exit status.
   */
  static run(args, io, bufferSize) {
    const streams = new StandardStreams(io);
    const buffer  =
      new OutputBuffer((text) => streams.write(1, text), bufferSize);
    const flush   = () => buffer.flush();

    // Text for stderr, and bytes for either stream, go after the text held,
    // so that everything comes out in the order it was written; a host with
    // no way to write bytes has none.
    streams.holdBack(flush);

    const runIo = streams.io;
    const write = (/** @type {number} */ fd, /** @type {string} */ text) => {
      if (fd === 1) {
        buffer.write(text);
      } else {
        runIo.write(fd, text);
      }
    };

    return streams.run(
      () => FlanRunner.#run(
        args, Object.freeze({ ...runIo, write }), flush, streams),
      flush);
  }

  /**
   * @returns {string} Usage summary, for `--help`. It is made only then, since
   * part of it is in system Flan.
   */
  static get #USAGE() {
    return `flan: Run a Flan program

Usage: flan [<option> ...]
       flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan [<option> ...] --check [--] <program-path>
       flan --help
       flan --version

With no program at a terminal, starts an interactive session. Otherwise reads
the Flan program at <program-path> (\`-\` for stdin, or a project's directory,
which has a \`project.flan\` or a \`project.fval1\`), or with \`--eval\` takes
<program> as the program's text, and runs it. A program which begins \`fval1:\`
is the program's AST, as FVAL1. The arguments after the program are \`args\`
(granted), as strings. Options come before the program; everything after it is
an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --check                   Load the program and all of its modules, and
                            report everything found to be wrong with them,
                            instead of running it.
  --debug-ast[=docs]        Write the program's AST, as FVAL1, instead of
                            running it; with \`=docs\`, with the text of its
                            doc comments.
  --tty=<record>            The tty options: a record in FVAL, \`@<path>\` to
                            read the record from a file, or \`none\` to treat
                            stdout and stderr as not terminals (no color and
                            no layout). Keys, all optional:
${TtyOptions.HELP_KEYS}
                            They apply to what the program prints to \`stdout\`
                            and \`stderr\` without saying how, and to what
                            \`flan\` writes itself: the value \`--eval\` prints,
                            the values of an interactive session, and the AST
                            \`--debug-ast\` writes.

Exit status: 0 on success; 1 if the program could not be read or parsed, or
failed as it ran, or if \`--check\` found anything wrong; 2 for a usage error;
141 if the reader of stdout or stderr went away.`;
  }

  /**
   * Makes the printer of a program's AST on stdout: FVAL1 in the default
   * layout, styled and laid out per `--tty` and what the output is.
   *
   * @param {TtyOptions} tty The tty options.
   * @param {object} io The I/O environment.
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the terminal for its background color.
   * @returns {ValuePrinter} The printer.
   * @throws {Exit} Thrown if the tty options cannot be drawn on the output,
   *   which is a usage error.
   */
  static #astPrinterFor(tty, io, queryBackground) {
    try {
      const record = tty.printOptions({
        isTTY:   io.isTTY ?? false,
        columns: io.columns ?? null,
        env:     io.env ?? {},
        queryBackground
      });

      return new ValuePrinter(PrintFormat.fromOptions(record, null, 'print'));
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        return FlanRunner.#TOOL.usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Ends the run with status 1, having reported a failure of the program.
   *
   * @param {object} io The I/O environment.
   * @param {string} message The message line.
   * @returns {never} Never returns.
   * @throws {Exit} Thrown, with status 1, once the message is written.
   * @throws {FlanRuntimeError} Thrown if a write fails: see
   *   `StandardStreams#writeMessage()`.
   */
  static #fail(io, message) {
    io.writeMessage(`${message}\n`);
    throw new Exit(1);
  }

  /**
   * Ends the run with status 1, reporting an error thrown in handling the
   * program: in parsing it, checking it, running it, or writing its value or
   * its AST. An error which is not a `FlanError`, such as a stack overflow's
   * `RangeError`, is a failure of the engine, and is reported as the runtime
   * error it is in the language, the problem `EngineFailure`, as a vat's
   * controller sees it. An {@link Exit} is the end of a run whose failure has
   * been reported, and is thrown again as it is.
   *
   * @param {object} io The I/O environment.
   * @param {*} error What was thrown.
   * @param {?LineLocator} locator The locator of places in the program's text,
   *   or `null` if this run does not have the text, or if the error is of
   *   another vat's code.
   * @param {?string} sourcePath The program's path, as its spans name it, or
   *   `null` if `locator` is.
   * @param {ReadonlyMap<string, LineLocator>} [moduleLocators] The locators of
   *   the texts of the program's modules, by the path which their spans have;
   *   none by default.
   * @returns {never} Never returns.
   * @throws {Exit} Always.
   */
  static #failWith(io, error, locator, sourcePath,
      moduleLocators = new Map()) {
    if (error instanceof Exit) {
      throw error;
    }

    FlanRunner.#fail(io, FlanRunner.#messageOf((error instanceof FlanError)
      ? error
      : FlanRuntimeError.engineFailure(error),
    locator, sourcePath, moduleLocators));
  }

  /**
   * Gets the message line for an error of the program's, or of a module's.
   *
   * @param {FlanError} error The error.
   * @param {?LineLocator} locator As in {@link #failWith}.
   * @param {?string} sourcePath As in {@link #failWith}.
   * @param {ReadonlyMap<string, LineLocator>} moduleLocators As in
   *   {@link #failWith}.
   * @returns {string} The message line.
   */
  static #messageOf(error, locator, sourcePath, moduleLocators) {
    // An error in a module is located in the module's text.
    const path          = /** @type {*} */ (error).span?.path ?? null;
    const moduleLocator = moduleLocators.get(path) ?? null;

    return (moduleLocator === null)
      ? SpanLocations.messageOf(error, locator, sourcePath)
      : SpanLocations.messageOf(error, moduleLocator, path);
  }

  /**
   * Gets the kind of the program which is read, if it is one which cannot
   * declare a project.
   *
   * @param {boolean} isStdin Whether it is read from stdin.
   * @param {string} path The path of its file, if it is not.
   * @returns {?('otherFile'|'stdin')} The kind, or `null` for a project's.
   */
  static #notInProjectOf(isStdin, path) {
    if (isStdin) {
      return 'stdin';
    }

    return Project.isProjectFile(path) ? null : 'otherFile';
  }

  /**
   * Parses the options, which come before the program: `--help` and
   * `--version` end the run; `--` ends the options.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment.
   * @param {boolean} [allowNoProgram] Whether omitting the program argument is
   *   allowed when none of `--eval`, `--debug-ast`, and `--check` is given (for
   *   interactive mode on a terminal); `false` by default.
   * @returns {{ check: boolean, debugAst: boolean, docs: boolean,
   *   evaluate: boolean, tty: TtyOptions, rest: Array<string> }} The options,
   *   and the arguments from the program on.
   */
  static #parseArgs(args, io, allowNoProgram = false) {
    const tool     = FlanRunner.#TOOL;
    let   check    = false;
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

      if ((value !== null) && FlanRunner.#FLAGS.includes(name)) {
        tool.usageError(io, `\`${name}\` takes no value.`);
      }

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

        case '--check': {
          check = true;
          break;
        }

        case '--eval': {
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
          tool.usageError(io, `Unknown option: ${MessageText.contentOf(arg)}`);
        }
      }
    }

    if (check && (evaluate || debugAst)) {
      tool.usageError(io,
        `Cannot combine \`--check\` with \`${evaluate ? '--eval' : '--debug-ast'}\`.`);
    }

    // With no program, an option which needs one is named, whether or not
    // stdin is a terminal; with neither, the program is missing only where
    // no interactive session can start.
    if (at === args.length) {
      if (evaluate) {
        tool.usageError(io, '`--eval` needs a program.');
      } else if (debugAst) {
        tool.usageError(io, '`--debug-ast` needs a program.');
      } else if (check) {
        tool.usageError(io, '`--check` needs a program.');
      } else if (!allowNoProgram) {
        tool.usageError(io,
          'Missing program path (use `flan -` to read a program from stdin).');
      }
    }

    if (check && (args[at] === '-')) {
      tool.usageError(io, 'Cannot read a program from stdin with `--check`.');
    }

    return {
      check,
      debugAst,
      docs,
      evaluate,
      tty:  tty ?? TtyOptions.DEFAULT,
      rest: args.slice(at)
    };
  }

  /**
   * Gets the program's text and its name in spans: with `--eval`, the
   * argument itself; otherwise the file, or stdin for `-`, read to its end
   * and then closed (stdin through the source the program shares, so that
   * it is closed for the program too). For a directory, the file is the project
   * file in it.
   *
   * @param {string} program The program argument.
   * @param {boolean} evaluate Whether `--eval` was given.
   * @param {object} io The I/O environment.
   * @param {?object} stdin Stdin, as the byte source the program shares
   *   (`HostGrants.stdinOf()`), or `null` if it cannot be opened.
   * @returns {{ text: string, name: string }} The text and the name.
   */
  static #programOf(program, evaluate, io, stdin) {
    if (evaluate) {
      return { text: program, name: SourceName.PROGRAM };
    }

    const isStdin       = (program === '-');
    const { path, why } = isStdin
      ? { path: program }
      : ProjectFiles.programPathOf(io, program);
    const name          = isStdin ? SourceName.STDIN : path;
    const noFile        = (/** @type {string} */ message) => FlanRunner.#fail(
      io, `flan: ${MessageText.visibleOf(name)}: ${message}`);
    let   input;

    if (why !== undefined) {
      return noFile(why);
    }

    try {
      input = (isStdin && (stdin !== null)) ? stdin : io.openSource(path);
    } catch (e) {
      return noFile(/** @type {Error} */ (e).message);
    }

    try {
      return {
        text: TextInput.readText(input, name),
        name
      };
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        // Located in the file already.
        return FlanRunner.#fail(io, e.message);
      } else if (e instanceof FlanError) {
        return FlanRunner.#fail(io, `${MessageText.visibleOf(name)}: ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Does the run.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment, writing through the buffer.
   * @param {() => void} flush Function that writes out what the buffer
   *   holds, which the program's `stdin` and the files its `fileSystem`
   *   opens call before each read.
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   which are told when the program closes `stderr`.
   * @returns {number} The exit status: `0`, or what the program gave
   *   `exit.break(...)`.
   * @throws {Exit} Thrown to end the run with any other status.
   */
  static #run(args, io, flush, streams) {
    const { check, debugAst, docs, evaluate, tty, rest } =
      FlanRunner.#parseArgs(args, io);

    // The terminal is asked for its background color at most once, for
    // whatever needs the answer.
    const queryBackground = StreamStyles.backgroundQueryOf(io);
    const streamStyles    = debugAst
      ? null
      : StreamStyles.forIo(tty, io, queryBackground);
    const stdin           = HostGrants.stdinOf(io, flush);
    const { text, name }  =
      FlanRunner.#programOf(rest[0], evaluate, io, stdin);
    const isStdin         = !evaluate && (rest[0] === '-');
    const notInProject    = evaluate
      ? 'eval'
      : FlanRunner.#notInProjectOf(isStdin, name);
    const isAst           = FlanRunner.#AST_REGEX.test(text);

    // Where the program's spans point: into the text, or, for an AST, into
    // the source it was parsed from, which this run does not have. Its
    // locations are then the spans' own (`<path>@<start>+<length>`).
    const locator    = isAst ? null : new LineLocator(text);
    let   sourcePath = name;
    /** @type {Map<string, LineLocator>} */
    const moduleLocators = new Map();

    // With `--check`, each problem is reported as it is found, and the check
    // goes on. The same message twice is of the same thing.
    /** @type {Set<string>} */
    const reports   = new Set();
    const report    = (/** @type {string} */ message) => {
      if (!check) {
        FlanRunner.#fail(io, message);
      } else if (!reports.has(message)) {
        reports.add(message);
        io.write(2, `${message}\n`);
      }
    };
    const onProblem = check
      ? (/** @type {FlanError} */ problem) => report(
        FlanRunner.#messageOf(problem, locator, sourcePath, moduleLocators))
      : null;

    // The run's one vat is made from this import resolution. Its streams
    // print through the run's styles, which a run that only shows the
    // program's AST does not have, and does not print through. Its `stdin`
    // is the one a program given as `-` was read from, closed once read, so
    // closed from the start for that program.
    const styles      = /** @type {StreamStyles} */ (streamStyles);
    const partialLine = new PartialLine();
    const imports     = StandardImports.of({
      stdout:     FlanRunner.#sinkFor(1, io, styles, partialLine),
      stderr:     Object.freeze({
        ...FlanRunner.#sinkFor(2, io, styles, partialLine),
        close: () => streams.closeStderr()
      }),
      stdin,
      fileSystem: HostGrants.fileOpenerOf(io, flush),
      vats:       VatMaker.STANDARD,
      terminal:   io.terminal ?? null,
      debugger:   true,
      args:       rest.slice(1).map((a) => new FabricString(a)),
      argv:       io.argv,
      env:        io.env ?? {}
    });

    // A program given with `--eval` (as text, not an AST) has the
    // command-line prelude's imports, before its own. A program from a
    // file, or given as an AST, has none.
    const prelude = (evaluate && !isAst)
      ? [...CommandLinePrelude.IMPORTS]
      : [];

    // A program's body is a block without braces; with `--eval`, it may
    // instead be one expression. Text which begins `fval1:` is instead a
    // program's AST, as FVAL1, whose root must be a `Program`.
    /** @type {Program} */
    let program;

    try {
      if (isAst) {
        program = FlanAst.programFromValue(Fval1Parser.parseOne(text, name));

        if (notInProject !== null) {
          FlanAst.checkNoProject(program, notInProject);
        }
      } else {
        program = evaluate
          ? FlanParser.parseEvalProgram(text, name, prelude, { docs })
          : FlanParser.parseProgram(text, name,
            { docs, notInProject, onProblem });
      }
    } catch (e) {
      if ((onProblem !== null) && !isAst && (e instanceof FlanSyntaxError)) {
        // More than one is reported, as far as they can be told apart from what
        // only follows from another.
        onProblem(e);
        SyntaxRecovery
          .laterErrorsOf(new Vat(imports), text, e, (left) =>
            FlanParser.parseProgram(left, name,
              { notInProject, onProblem: () => null }))
          .forEach(onProblem);

        return 1;
      }

      return (e instanceof FlanAstError)
        ? FlanRunner.#fail(io, `${MessageText.visibleOf(name)}: ${e.message}`)
        : FlanRunner.#failWith(io, e, locator, name);
    }

    if (debugAst) {
      const printer = FlanRunner.#astPrinterFor(tty, io, queryBackground);

      try {
        printer.print(program, (t) => io.write(1, t));
      } catch (e) {
        return FlanRunner.#failWith(io, e, locator, sourcePath);
      }

      return 0;
    }

    // The vat releases what it holds when the program ends, however it
    // ends, as any vat does: the files the program opened and left open are
    // closed, and the vats it made end. A call of `exit.break(...)` ends it
    // at once, with the status given (and prints no value).
    const vat        = new Vat(imports);
    const fileSystem = vat.capabilityElseNull('fileSystem');
    const vats       = vat.capabilityElseNull('vats');
    const isProject  = (notInProject === null);

    if (isAst) {
      // Whatever is in the spans of a project's program, it is this file which
      // is loaded. Any other program keeps the paths which its spans have.
      program = isProject
        ? FlanAst.withOnePath(program, name)
        : FlanAst.withPathWhereNone(program, name);
    }

    try {
      // The program takes the vat's grant through the names it uses free:
      // each one the grant has is bound to that member of it.
      for (const { message, span }
        of ProgramChecks.allUnboundOf(program, vat.grant.keys())) {
        const location = (span === null)
          ? null
          : SpanLocations.locationOf(locator, sourcePath, span);

        report((location === null)
          ? `flan: ${message}`
          : `${location}: ${message}`);
      }

      // The program is translated with the vat's intrinsics and import
      // sources; an import of a source or a name which is not there is
      // located in the program, as an unbound variable is. The program of a
      // project may have modules of its own, each of which is loaded before
      // anything is evaluated.
      const loaded = (evaluate || isStdin)
        ? null
        : new ProgramModules(
          vat, program, isProject, moduleLocators, onProblem);

      if (isProject) {
        loaded?.loadFrom(new ProjectFiles(io, name, program.project));
      }

      if (check) {
        // Everything has been checked, and nothing is to run.
        return (reports.size === 0) ? 0 : 1;
      }

      if (isProject) {
        // Nothing has the path of the file from here on.
        sourcePath = ProgramModules.pathOf(Project.FILE_MODULE_NAME);
      }

      const value = (loaded === null)
        ? vat.prepareProgram(program)
          .evaluateElseNull(vat.environmentFor(program))
        : loaded.evaluateElseNull();

      // What there is to tell the program's own supervisors has waited for it
      // to be done.
      vat.deliverMessages();

      // With `--eval`, the program's value, if it produces one, is printed to
      // `stdout` as the program's own `core.dataFormats.debug.write(stdout,
      // v)` would with no options, except that an object of a user-defined
      // class shows its state (the host's own rendering, as tooling, may): the
      // expression's, or the block's (its `=>` result). So it is an error if
      // the program has closed `stdout`. A program run from a file prints only
      // what it prints itself.
      if (evaluate && (value !== null)) {
        const stdout = /** @type {FabricOutputStream} */
          (vat.capabilityElseNull('stdout'));

        stdout.writeValue(value, FlanRunner.#RESULT_FORMAT);
      }
    } catch (e) {
      const status = vat.exitStatusOf(e);

      if (status !== null) {
        return status;
      }

      // The message, if there is a stderr for it, starts on a line of its own,
      // whatever the program left on the terminal.
      streams.endLineBy(() => {
        if (!streams.isStderrClosed && tty.isTerminal({ isTTY: true })) {
          partialLine.end();
        }
      });

      return vat.hasStackOf(e)
        ? FlanRunner.#failWith(io, e, locator, sourcePath, moduleLocators)
        : FlanRunner.#failWith(io, e, null, null);
    } finally {
      vat.finish();

      FlanRunner.#release(fileSystem, vats);
    }

    return 0;
  }

  /**
   * Closes the files which a program left open when it finished, and then ends
   * the vats which it made.
   *
   * @param {*} fileSystem The program's `fileSystem`, if it has one.
   * @param {*} vats The program's `vats`, if it has one.
   * @throws {FlanError} Thrown if a file can't be closed, once all else is
   *   done.
   */
  static #release(fileSystem, vats) {
    const failures = [
      ...((fileSystem instanceof FabricFileSystem)
        ? fileSystem.closeAll()
        : []),
      ...((vats instanceof FabricVats) ? vats.endAll() : [])
    ];

    if (failures.length !== 0) {
      throw failures[0];
    }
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
   * @param {PartialLine} partialLine Where what is written is noted.
   * @returns {{ printStr: Function, printValue: Function,
   *   writeBytes: (Function|undefined), isTerminal: boolean,
   *   columns: ?number }} The sink, with the I/O environment's facts about
   *   the stream (`isTTY` and `columns` for stdout, `stderrIsTTY` and
   *   `stderrColumns` for stderr).
   */
  static #sinkFor(fd, io, styles, partialLine) {
    const isTerminal = Boolean((fd === 1) ? io.isTTY : io.stderrIsTTY);
    const columns    = isTerminal
      ? (((fd === 1) ? io.columns : io.stderrColumns) ?? null)
      : null;

    /**
     * @param {string} text The text.
     * @returns {void}
     */
    const write = (text) => {
      io.write(fd, text);
      partialLine.note(isTerminal, text, write);
    };

    const sink = new TextPrintSink(write);

    /**
     * @param {Uint8Array} bytes The bytes.
     * @returns {void}
     */
    const writeBytes = (typeof io.writeBytes === 'function')
      ? (bytes) => {
        io.writeBytes(fd, bytes);
        partialLine.note(isTerminal, bytes, write);
      }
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

    return Object.freeze({
      printStr, printValue, writeBytes, isTerminal, columns
    });
  }

  static {
    Object.freeze(this);
  }
}
