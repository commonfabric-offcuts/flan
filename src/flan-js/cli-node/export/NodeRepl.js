import * as fs from 'node:fs';
import process from 'node:process';
import * as repl from 'node:repl';
import { PassThrough } from 'node:stream';
import * as vm from 'node:vm';

import { EntryHistory } from '@this/session-editor';

import { ReplInputFilter } from '#p/ReplInputFilter';

/**
 * @typedef {object} ReplSessionDriver The runtime-neutral REPL session driven
 *   by {@link NodeRepl} (such as `FlanRepl`).
 * @property {() => void} warmStyles Resolves terminal styling before the
 *   line editor reads the terminal.
 * @property {(text: string, options?: { run?: (fn: () => *) => * }) => {
 *   exitStatus: ?number, wrotePartialLine: boolean }} evaluate Evaluates one
 *   entry.
 * @property {() => void} close Finishes the session and releases resources.
 */

/**
 * Interactive Node terminal driver for `flan`: layers {@link ReplInputFilter}
 * (for Opt-Enter, Shift-Enter, bracketed paste, and the terminal's replies
 * which come too late) in front of Node's built-in `node:repl` (for intra-line
 * editing, multi-line buffer editing, Up/Down history, Ctrl-C, and Ctrl-D),
 * switches stdin back to cooked mode during evaluation so synchronous `stdin`
 * reads and `SIGINT` interruption (`node:vm` `breakOnSigint`) both work, and
 * resolves to the process exit status.
 *
 * On a terminal which can only print (one whose `TERM` is `dumb`), it does none
 * of the above but the reading and the interruption: it leaves the terminal in
 * cooked mode, so that the terminal echoes and edits each line, and `Enter`
 * sends it.
 *
 * What the user typed ahead of a prompt reaches it, as in a shell, even where
 * a question to the terminal read it from the terminal in the meantime (the
 * session's own, as it starts, or a program's, in an entry): each time the
 * session is about to wait at the prompt, it puts what was read that way and
 * not yet delivered back at the front of its input.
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

  /** @type {string} The keys which can end a session: Enter, Ctrl-C, Ctrl-D. */
  static #ENDING_KEYS = '\r\n\x03\x04';

  /** @type {RegExp} Matches just after each of {@link #ENDING_KEYS}. */
  static #AFTER_ENDING_KEY_REGEX =
    new RegExp(`(?<=[${NodeRepl.#ENDING_KEYS}])`);

  /** @type {string} Enable bracketed paste and xterm `modifyOtherKeys=1`. */
  static #ENABLE_TERMINAL_MODES = '\x1b[?2004h\x1b[>4;1m';

  /** @type {string} Disable bracketed paste and xterm `modifyOtherKeys`. */
  static #DISABLE_TERMINAL_MODES = '\x1b[?2004l\x1b[>4;0m';

  /**
   * @type {string} The type of a terminal which can only print, whose `TERM` it
   * is.
   */
  static #DUMB_TERMINAL = 'dumb';

  /** @type {string} Primary prompt. */
  static #PROMPT = '> ';

  /**
   * @type {string} Transient prefix inserted before lines starting with `.`
   * inside `node:repl`'s `'line'` listener so `node:repl` never intercepts
   * dot-prefixed text as a Node REPL keyword (and stripped before evaluation).
   */
  static #DOT_ESCAPE = '\x00flan-dot\x00';

  /** @type {string} Hint printed on the first Ctrl-C on an empty prompt. */
  static #SIGINT_HINT =
    '(To exit, press Ctrl+C again or Ctrl+D or type /exit)\n';

  /**
   * Runs an interactive session on the given streams (by default
   * `process.stdin` and `process.stdout`), returning the exit status once the
   * user exits via Ctrl-D, double Ctrl-C, `/exit`, or `intrinsics.exit.break`.
   *
   * @param {ReplSessionDriver} session The runtime-neutral session to drive.
   * @param {{
   *   version?: string,
   *   terminalType?: string,
   *   takeTerminalInput?: () => Uint8Array,
   *   input?: import('node:stream').Readable & {
   *     isTTY?: boolean, setRawMode?: (mode: boolean) => void
   *   },
   *   output?: import('node:stream').Writable & {
   *     isTTY?: boolean, columns?: number
   *   }
   * }} [options] Optional version banner string; the terminal's type, as
   *   `TERM` gives it; a function which takes the input which was read from the
   *   terminal that `input` reads, and which nothing has delivered yet
   *   (`NodeIo#takeTerminalInput`), for the session to read before anything
   *   else; and streams (for testing).
   * @returns {Promise<number>} The exit status.
   */
  static run(session, options = {}) {
    const input   = options.input ?? process.stdin;
    const output  = options.output ?? process.stdout;
    const version = options.version ?? null;
    const isTTY   = Boolean(input.isTTY && output.isTTY);
    const isDumb  = isTTY && (options.terminalType === NodeRepl.#DUMB_TERMINAL);
    const canEdit = isTTY && !isDumb;
    const takeTerminalInput =
      options.takeTerminalInput ?? (() => new Uint8Array(0));

    // The terminal is in raw mode from before the session's question to it
    // (in `warmStyles()`) to the prompt, so that what the user types once the
    // terminal has answered is neither echoed nor edited by the terminal's
    // line discipline, but waits for the line editor, which shows it once,
    // at the prompt. The question's own switch to raw mode and back leaves
    // the terminal as it finds it.
    if (canEdit) {
      input.setRawMode?.(true);
    }

    session.warmStyles();

    if (version !== null) {
      const newLineHint = canEdit ? 'Opt-Enter for a new line, ' : '';

      output.write(`flan ${version} (${newLineHint}/exit to exit)\n`);
    }

    const proxy       = new PassThrough();
    const realStdio   = isTTY && (input === process.stdin)
      && (output === process.stdout);
    const history     = new EntryHistory();
    let   wantNewline  = false;
    let   inPromptMode = false;
    let   exitStatus   = 0;
    let   closed       = false;

    /**
     * @type {?Array<string>} The array which `node:repl` goes through on `Up`
     *   and `Down`, the latest entry first, or `null` before it first gives it
     *   to us.
     */
    let liveHistory = null;

    /**
     * @type {?string} The entry being submitted as `node:repl` would keep it,
     *   or `null` for none. (Its lines are in the reverse order there.)
     */
    let submitted = null;

    /**
     * Synchronously disables terminal escape modes and raw mode if active.
     * Safe to call from signal handlers, `process.on('exit')`, or crash paths.
     *
     * On macOS, putting the terminal back in line mode marks the input it
     * holds as still to be processed as lines (the `PENDIN` flag), whether or
     * not it holds any, until something reads it, so the terminal a session
     * leaves behind can have that flag set, depending on timing. We leave it
     * set: the shell's next read of the terminal clears it, while a read
     * here, such as `TerminalQuery` makes once it has restored the terminal,
     * could take a line which the user typed ahead for the shell, and which
     * could not be put back (Node offers no way to tell whether there is any
     * input without reading it).
     */
    const restoreTerminal = () => {
      if (!isTTY || !inPromptMode) {
        return;
      }

      inPromptMode = false;

      if (!canEdit) {
        return;
      }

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
     * Enables raw mode and terminal escape modes, where we edit, while waiting
     * at the prompt.
     */
    const enterPromptMode = () => {
      if (isTTY && !closed && !inPromptMode) {
        if (canEdit) {
          input.setRawMode?.(true);
          output.write(NodeRepl.#ENABLE_TERMINAL_MODES);
        }

        input.resume();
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

    /**
     * Passes input on to `node:repl` up to the key which ends the session, if
     * it has one, and drops the rest. `node:repl` acts on every key of a
     * chunk, even after one which closes it, so we end a chunk at each key
     * which can end the session, and write the next only if that one did not.
     *
     * @param {string} text The input.
     */
    const writeToRepl = (text) => {
      for (const chunk of text.split(NodeRepl.#AFTER_ENDING_KEY_REGEX)) {
        if (closed) {
          return;
        }

        proxy.write(chunk);
      }
    };

    const filter = new ReplInputFilter(
      writeToRepl,
      () => {
        wantNewline = !isDumb;
        writeToRepl('\r');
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
     * Puts the input which was read from the terminal on the session's
     * behalf, and which nothing has delivered yet, back at the front of
     * `input`, so that it comes before anything `input` reads from then on.
     * `input` is paused for that, so that it delivers the input later, as
     * it delivers what it reads, and not in the middle of what is going on.
     */
    const restoreTerminalInput = () => {
      const typed = takeTerminalInput();

      if (typed.length !== 0) {
        input.pause();
        input.unshift(typed);
        input.resume();
      }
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
     * Handles POSIX `SIGINT` arriving outside `vm.Script`'s `breakOnSigint`
     * boundary, so Ctrl-C never kills the session. At the prompt of a terminal
     * in cooked mode, it is a Ctrl-C, which `node:repl` sees only in raw mode.
     * Any other we ignore, such as one of a rapid burst of Ctrl-C, or one which
     * arrives while we switch between raw and cooked mode.
     */
    const onSigint = () => {
      if (isDumb && inPromptMode && !closed) {
        server.emit('SIGINT');
      }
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
    restoreTerminalInput();

    /**
     * Makes the history which `node:repl` goes through the one we keep.
     */
    const syncHistory = () => {
      liveHistory?.splice(0, liveHistory.length, ...history.entries);
    };

    /**
     * Adds the entry just submitted to the history.
     */
    const addToHistory = () => {
      if (submitted !== null) {
        history.add(submitted);
        submitted = null;
        syncHistory();
      }
    };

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
        submitted   = null;
        callback(new repl.Recoverable(new Error()));
        return;
      }

      addToHistory();

      const entry = cmd
        .replaceAll('\r\n', '\n')
        .replaceAll('\r', '\n')
        .replace(/\n$/, '')
        .split('\n')
        .map((line) => line.startsWith(NodeRepl.#DOT_ESCAPE)
          ? line.slice(NodeRepl.#DOT_ESCAPE.length)
          : line)
        .join('\n');

      leavePromptMode();

      let outcome;

      try {
        outcome = session.evaluate(entry, {
          run: isTTY ? NodeRepl.#runInterruptible : undefined
        });
      } finally {
        if (outcome?.exitStatus === null) {
          enterPromptMode();
          restoreTerminalInput();
        }
      }

      if (outcome.exitStatus !== null) {
        exitStatus = outcome.exitStatus;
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
      terminal:        canEdit,
      useColors:       false,
      preview:         false,
      ignoreUndefined: true,
      completer:       () => [[], ''],
      eval:            evalEntry
    });

    // However the session ends (an entry's exit, `Ctrl-D`, or the second
    // `Ctrl-C`), it ends here, and at once for `writeToRepl()`: `close()`
    // itself closes the server only on a later tick.
    const closeServer = server.close.bind(server);

    server.close = () => {
      closed = true;
      closeServer();
    };

    // Clear all built-in Node dot commands and wrap `node:repl`'s `'line'`
    // listener so lines starting with `.` never trigger `Invalid REPL keyword`
    // and are always forwarded straight to Flan (without altering history).
    const commands = /** @type {Record<string, *>} */ (server.commands);

    for (const name of Object.keys(commands)) {
      delete commands[name];
    }

    // `node:repl` adds an entry to its history at each line of it, replacing
    // what it added at the line before, which goes wrong where it did not add
    // that one (a blank line, or one the same as the entry before). So we take
    // back each change it makes, and add an entry once it is whole.
    server.on('history', (/** @type {Array<string>} */ entries) => {
      liveHistory = entries;
      submitted   = entries[0];
      syncHistory();
    });

    let sawSigint = false;

    const lineListeners = server.listeners('line');

    server.removeAllListeners('line');
    server.on('line', (cmd) => {
      sawSigint = false;

      const safeCmd = /^\s*\./.test(cmd)
        ? `${NodeRepl.#DOT_ESCAPE}${cmd}`
        : cmd;

      for (const listener of lineListeners) {
        listener.call(server, safeCmd);
      }
    });

    // Replace `node:repl`'s built-in `SIGINT` handler so the empty-prompt hint
    // names `/exit` rather than `.exit`.
    server.removeAllListeners('SIGINT');
    server.on('SIGINT', () => {
      wantNewline = false;

      const empty = server.line.length === 0;

      (/** @type {*} */ (server)).clearLine();

      if (empty) {
        if (sawSigint) {
          sawSigint = false;
          server.close();
          return;
        }

        output.write(NodeRepl.#SIGINT_HINT);
        sawSigint = true;
      } else {
        sawSigint = false;
      }

      server.clearBufferedCommand();
      server.displayPrompt();
    });

    return new Promise((resolve) => {
      server.on('exit', () => {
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
