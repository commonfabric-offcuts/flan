import * as fs from 'node:fs';
import process from 'node:process';
import * as repl from 'node:repl';
import { PassThrough } from 'node:stream';
import * as vm from 'node:vm';

import { ReplInputFilter } from '#p/ReplInputFilter';

/**
 * @typedef {object} ReplSessionDriver The runtime-neutral REPL session driven
 *   by {@link NodeRepl} (such as `FlanRepl`).
 * @property {() => void} warmStyles Resolves terminal styling before stdin
 *   enters raw mode.
 * @property {(text: string, options?: { run?: (fn: () => *) => * }) => {
 *   exitStatus: ?number, wrotePartialLine: boolean }} evaluate Evaluates one
 *   entry.
 * @property {() => void} close Finishes the session and releases resources.
 */

/**
 * Interactive Node terminal driver for `flan`: layers {@link ReplInputFilter}
 * (for Opt-Enter, Shift-Enter, and bracketed paste) in front of Node's
 * built-in `node:repl` (for intra-line editing, multi-line buffer editing,
 * Up/Down history, Ctrl-C, and Ctrl-D), switches stdin back to cooked mode
 * during evaluation so synchronous `stdin` reads and `SIGINT` interruption
 * (`node:vm` `breakOnSigint`) both work, and resolves to the process exit
 * status.
 *
 * Node only, as is all of `@this/cli-node`.
 */
export class NodeRepl {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {symbol} Global symbol key used transiently by
   * {@link #runInterruptible} so `vm.Script` can invoke the evaluation
   * callback in the current realm with `breakOnSigint: true`.
   */
  static #RUN_KEY = Symbol.for('flan.cli-node.repl.run');

  /**
   * @type {vm.Script} Pre-compiled script invoking the callback stored at
   * {@link #RUN_KEY}.
   */
  static #RUN_SCRIPT = new vm.Script(
    "globalThis[Symbol.for('flan.cli-node.repl.run')]()");

  /** @type {string} Enable bracketed paste and xterm `modifyOtherKeys=1`. */
  static #ENABLE_TERMINAL_MODES = '\x1b[?2004h\x1b[>4;1m';

  /** @type {string} Disable bracketed paste and xterm `modifyOtherKeys`. */
  static #DISABLE_TERMINAL_MODES = '\x1b[?2004l\x1b[>4;0m';

  /** @type {string} Primary prompt. */
  static #PROMPT = '> ';

  /** @type {string} Help text printed by `.help`. */
  static #HELP_TEXT = [
    '.exit   Exit the session',
    '.help   Print this help message',
    '',
    'Keys:',
    '  Enter           Evaluate the entry',
    '  Opt-Enter       Add a new line to the entry',
    '  Up / Down       Move within a multi-line entry, or through history',
    '  Ctrl-C          Clear entry, interrupt, or press twice to exit',
    '  Ctrl-D          Exit the session (on an empty line)',
    ''
  ].join('\n');

  /**
   * Runs an interactive session on the given streams (by default
   * `process.stdin` and `process.stdout`), returning the exit status once the
   * user exits via Ctrl-D, double Ctrl-C, `.exit`, or `intrinsics.exit.break`.
   *
   * @param {ReplSessionDriver} session The runtime-neutral session to drive.
   * @param {{
   *   version?: string,
   *   input?: import('node:stream').Readable & {
   *     isTTY?: boolean, setRawMode?: (mode: boolean) => void
   *   },
   *   output?: import('node:stream').Writable & {
   *     isTTY?: boolean, columns?: number
   *   }
   * }} [options] Optional version banner string and streams (for testing).
   * @returns {Promise<number>} The exit status.
   */
  static run(session, options = {}) {
    const input   = options.input ?? process.stdin;
    const output  = options.output ?? process.stdout;
    const version = options.version ?? null;
    const isTTY   = Boolean(input.isTTY && output.isTTY);

    // Resolve terminal colors/background while stdin is still in cooked mode.
    session.warmStyles();

    if (version !== null) {
      output.write(
        `flan ${version} (Opt-Enter for a new line, Ctrl-D to exit)\n`);
    }

    const proxy       = new PassThrough();
    const realStdio   = isTTY && (input === process.stdin)
      && (output === process.stdout);
    let   wantNewline  = false;
    let   inPromptMode = false;
    let   exitStatus   = 0;
    let   closed       = false;

    /**
     * Synchronously disables terminal escape modes and raw mode if active.
     * Safe to call from signal handlers, `process.on('exit')`, or crash paths.
     */
    const restoreTerminal = () => {
      if (!isTTY || !inPromptMode) {
        return;
      }

      inPromptMode = false;

      try {
        if (realStdio) {
          fs.writeSync(1, NodeRepl.#DISABLE_TERMINAL_MODES);
        } else {
          output.write(NodeRepl.#DISABLE_TERMINAL_MODES);
        }
      } catch {
        // Output stream may already be closed during teardown.
      }

      try {
        input.setRawMode?.(false);
      } catch {
        // Input stream may already be closed during teardown.
      }
    };

    /**
     * Enables raw mode and terminal escape modes while waiting at the prompt.
     */
    const enterPromptMode = () => {
      if (isTTY && !closed && !inPromptMode) {
        input.setRawMode?.(true);
        input.resume();
        output.write(NodeRepl.#ENABLE_TERMINAL_MODES);
        inPromptMode = true;
      }
    };

    /**
     * Restores cooked mode and pauses stdin while evaluating an entry (or when
     * exiting), so synchronous `stdin` reads and OS `SIGINT` work normally.
     */
    const leavePromptMode = () => {
      if (isTTY) {
        restoreTerminal();
        input.pause();
      }
    };

    /** @type {?Record<string, *>} */
    let commands    = null;
    /** @type {?Record<string, *>} */
    let dotCommands = null;

    /**
     * Enables or disables top-level dot commands (`.exit`, `.help`), turning
     * them off on continuation lines so method-call chains like `.exit` or
     * `.help` are passed straight to Flan.
     *
     * @param {boolean} enabled Whether dot commands should be active.
     */
    const setDotCommands = (enabled) => {
      if ((commands === null) || (dotCommands === null)) {
        return;
      }

      for (const [name, def] of Object.entries(dotCommands)) {
        if (enabled) {
          commands[name] = def;
        } else {
          delete commands[name];
        }
      }
    };

    const filter = new ReplInputFilter(
      (text) => {
        proxy.write(text);
      },
      () => {
        wantNewline = true;
        setDotCommands(false);
        proxy.write('\r');
      });

    /**
     * Handles raw incoming chunks from `input`.
     *
     * @param {Uint8Array|string} chunk The incoming chunk.
     */
    const onInputData = (chunk) => {
      filter.push(chunk);
    };

    /**
     * Ends the proxy stream when `input` reaches EOF.
     */
    const onInputEnd = () => {
      filter.dispose();
      proxy.end();
    };

    /**
     * Restores terminal state on unexpected process exit.
     */
    const onProcessExit = () => {
      restoreTerminal();
    };

    /**
     * Restores terminal state, closes the session, and re-raises a fatal
     * termination signal (`SIGTERM` or `SIGHUP`).
     *
     * @param {string} signal The received signal.
     */
    const onFatalSignal = (signal) => {
      unregisterCrashHandlers();
      restoreTerminal();
      session.close();
      process.kill(process.pid, signal);
    };

    /**
     * Ignores POSIX `SIGINT` arriving outside `vm.Script`'s `breakOnSigint`
     * boundary (e.g. rapid bursts of Ctrl-C or signals arriving while switching
     * between raw and cooked mode), so Ctrl-C never kills the session.
     */
    const onSigint = () => {
      // Handled by `vm.Script` during evaluation/printing, or by `node:repl`
      // in raw mode.
    };

    /**
     * Removes process-level cleanup handlers once the session exits normally.
     */
    const unregisterCrashHandlers = () => {
      if (realStdio) {
        process.off('exit', onProcessExit);
        process.off('uncaughtExceptionMonitor', onProcessExit);
        process.off('SIGTERM', onFatalSignal);
        process.off('SIGHUP', onFatalSignal);
        process.off('SIGINT', onSigint);
      }
    };

    if (realStdio) {
      process.on('exit', onProcessExit);
      process.on('uncaughtExceptionMonitor', onProcessExit);
      process.on('SIGTERM', onFatalSignal);
      process.on('SIGHUP', onFatalSignal);
      process.on('SIGINT', onSigint);
    }

    input.on('data', onInputData);
    input.on('end', onInputEnd);

    /**
     * Evaluates one entry submitted by `node:repl`.
     *
     * @param {string} cmd The raw command text from `node:repl`.
     * @param {object} _ctx_unused Unused VM context.
     * @param {string} _file_unused Unused filename.
     * @param {(err: ?Error, result?: *) => void} callback Completion callback.
     */
    const evalEntry = (cmd, _ctx_unused, _file_unused, callback) => {
      if (wantNewline) {
        wantNewline = false;
        callback(new repl.Recoverable(new Error()));
        return;
      }

      setDotCommands(true);

      const entry = cmd
        .replaceAll('\r\n', '\n')
        .replaceAll('\r', '\n')
        .replace(/\n$/, '');

      leavePromptMode();

      let outcome;

      try {
        outcome = session.evaluate(entry, {
          run: isTTY ? NodeRepl.#runInterruptible : undefined
        });
      } finally {
        if (outcome?.exitStatus === null) {
          enterPromptMode();
        }
      }

      if (outcome.exitStatus !== null) {
        exitStatus = outcome.exitStatus;
        closed     = true;
        server.close();
        return;
      }

      if (outcome.wrotePartialLine && isTTY) {
        output.write('\n');
      }

      callback(null, undefined);
    };

    // Enter raw mode before `repl.start()` prints the first prompt, so early
    // input is never double-echoed by cooked mode.
    enterPromptMode();

    const server = repl.start({
      input:           proxy,
      output,
      prompt:          NodeRepl.#PROMPT,
      terminal:        isTTY,
      useColors:       false,
      preview:         false,
      ignoreUndefined: true,
      completer:       () => [[], ''],
      eval:            evalEntry
    });

    // Drop JavaScript-specific dot commands and replace `.help` with Flan's.
    commands = /** @type {Record<string, *>} */ (server.commands);

    for (const name of ['break', 'clear', 'editor', 'load', 'save']) {
      delete commands[name];
    }

    server.defineCommand('help', {
      help:   'Print this help message',
      action: () => {
        output.write(NodeRepl.#HELP_TEXT);
        server.displayPrompt();
      }
    });

    dotCommands = {
      exit: commands.exit,
      help: commands.help
    };

    server.on('SIGINT', () => {
      wantNewline = false;
      setDotCommands(true);
    });

    return new Promise((resolve) => {
      server.on('exit', () => {
        closed = true;
        unregisterCrashHandlers();
        filter.dispose();
        input.off('data', onInputData);
        input.off('end', onInputEnd);
        leavePromptMode();
        session.close();
        resolve(exitStatus);
      });
    });
  }

  /**
   * Runs `fn` inside V8's `breakOnSigint` execution boundary so Ctrl-C
   * interrupts synchronous endless loops and returns to the prompt.
   *
   * @template T
   * @param {() => T} fn The synchronous evaluation callback.
   * @returns {T} What `fn` returns.
   */
  static #runInterruptible(fn) {
    globalThis[NodeRepl.#RUN_KEY] = fn;

    try {
      return NodeRepl.#RUN_SCRIPT.runInThisContext({ breakOnSigint: true });
    } finally {
      delete globalThis[NodeRepl.#RUN_KEY];
    }
  }

  static {
    Object.freeze(this);
  }
}
