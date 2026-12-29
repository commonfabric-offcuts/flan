import * as fs from 'node:fs';
import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import * as vm from 'node:vm';

import { TerminalReply } from '@this/cli-common';
import {
  EntryEditor, KeyReader, LineEntry, LineReader
} from '@this/session-editor';

import { TerminalQuery } from '#x/TerminalQuery';

/** @typedef {ReturnType<KeyReader['read']>[number]} KeyEvent */
/**
 * @typedef {object} ReplSessionDriver The runtime-neutral REPL session driven
 *   by {@link NodeRepl} (such as `FlanRepl`).
 * @property {boolean} [needsBackground] Whether `warmStyles()` needs the
 *   terminal's background color (absent meaning not).
 * @property {(background?: ?{ r: number, g: number, b: number }) => void}
 *   warmStyles Resolves terminal styling before the line editor reads the
 *   terminal, given the background color (`null` for no answer) if we asked.
 * @property {(text: string, options?: { run?: (fn: () => *) => * }) => {
 *   exitStatus: ?number, wrotePartialLine: boolean }} evaluate Evaluates one
 *   entry.
 * @property {() => void} close Finishes the session and releases resources.
 */

/**
 * Interactive Node terminal driver for `flan`: reads the terminal, and gives
 * what it reads to `@this/session-editor`, which edits and draws the entry;
 * switches stdin back to cooked mode during evaluation so synchronous `stdin`
 * reads and `SIGINT` interruption (`node:vm` `breakOnSigint`) both work; and
 * resolves to the process exit status.
 *
 * On a terminal which can only print (one whose `TERM` is `dumb`), or where
 * stdout is not a terminal, it leaves the terminal in cooked mode, so that the
 * terminal echoes and edits each line, and `Enter` sends it.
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

  /** @type {string} Enable bracketed paste and xterm `modifyOtherKeys=1`. */
  static #ENABLE_TERMINAL_MODES = '\x1b[?2004h\x1b[>4;1m';

  /** @type {string} Disable bracketed paste and xterm `modifyOtherKeys`. */
  static #DISABLE_TERMINAL_MODES = '\x1b[?2004l\x1b[>4;0m';

  /**
   * @type {string} The type of a terminal which can only print, whose `TERM` it
   * is.
   */
  static #DUMB_TERMINAL = 'dumb';

  /**
   * @type {number} How long to wait for the rest of what may be the start of an
   * escape sequence, in milliseconds.
   */
  static #ESC_TIMEOUT_MSEC = 25;

  /**
   * @type {number} How long to wait for the rest of what is surely the start of
   * a reply of the terminal's, in milliseconds.
   */
  static #REPLY_TIMEOUT_MSEC = 1000;

  /**
   * @type {number} How long after stopping the process for `Ctrl-Z` to go on
   * with the session, in milliseconds, if it was not stopped after all.
   */
  static #SUSPEND_TIMEOUT_MSEC = 100;

  /** @type {string} Hint printed on the first Ctrl-C on an empty prompt. */
  static #SIGINT_HINT =
    '(To exit, press Ctrl+C again or Ctrl+D or type /exit)\n';

  /**
   * Runs an interactive session on the given streams (by default
   * `process.stdin` and `process.stdout`), returning the exit status once the
   * user exits via Ctrl-D, double Ctrl-C, `/exit`, or `intrinsics.exit.break`,
   * or an entry's evaluation ends the session otherwise.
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
   *     isTTY?: boolean, columns?: number, rows?: number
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

    const realStdio = isTTY && (input === process.stdin)
      && (output === process.stdout);
    const decoder   = new StringDecoder('utf-8');
    const write     = (/** @type {string} */ text) => { output.write(text); };
    const reader    = canEdit ? new KeyReader() : new LineReader();
    const entry     = canEdit
      ? new EntryEditor(write, () => (
        { columns: output.columns || 80, rows: output.rows || 24 }))
      : new LineEntry(write, !isDumb);

    let inPromptMode = false;
    let closed       = false;

    /** @type {boolean} Whether we are asking for the background color. */
    let isAsking = false;

    /** @type {boolean} Whether the last thing done was a hinted `Ctrl-C`. */
    let sawInterrupt = false;

    /** @type {?Array<KeyEvent>} The keys held while the process is stopped. */
    let heldKeys = null;

    /** @type {?ReturnType<typeof setTimeout>} Timer for `reader.flush()`. */
    let flushTimer = null;

    /** @type {(exitStatus: number) => void} Resolves the promise returned. */
    let resolveStatus;

    /** @type {Promise<number>} The promise returned. */
    const status = new Promise((resolve) => {
      resolveStatus = resolve;
    });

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
     * Ends the session.
     *
     * @param {number} exitStatus The exit status.
     */
    const finish = (exitStatus) => {
      closed = true;
      clearTimeout(flushTimer ?? undefined);
      unregisterCrashHandlers();
      input.off('data', onInputData);
      input.off('end', onInputEnd);
      output.off('resize', onResize);
      leavePromptMode();
      session.close();
      resolveStatus(exitStatus);
    };

    /**
     * Evaluates the entry, and goes on to the next one or ends the session.
     */
    const evaluateEntry = () => {
      const text = entry.next(true);

      sawInterrupt = false;
      leavePromptMode();

      const { exitStatus, wrotePartialLine } = session.evaluate(text, {
        run: isTTY ? NodeRepl.#runInterruptible : undefined
      });

      if (exitStatus !== null) {
        finish(exitStatus);
        return;
      }

      enterPromptMode();
      restoreTerminalInput();

      if (wrotePartialLine && isTTY) {
        write('\n');
      }
    };

    /**
     * Gives up the entry, for `Ctrl-C`, or ends the session if it is the second
     * in a row on an empty one.
     */
    const interruptEntry = () => {
      const isHinted = sawInterrupt;

      sawInterrupt = entry.isEmpty;
      entry.next(false);

      if (!sawInterrupt) {
        return;
      } else if (isHinted) {
        finish(0);
      } else {
        write(NodeRepl.#SIGINT_HINT);
      }
    };

    /**
     * Stops the process, for `Ctrl-Z`, as a terminal does in cooked mode, with
     * the terminal as it was before the session, and has the session go on when
     * the process does. Until the session has the terminal again, a signal
     * which ends the process does so by default: the process may go on in the
     * background, only to be stopped as it sets the terminal's mode, and a
     * listener would not run then.
     */
    const suspend = () => {
      if (!realStdio) {
        return;
      }

      const resume = () => {
        process.off('SIGCONT', resume);
        clearTimeout(timer);

        const keys = heldKeys ?? [];

        heldKeys = null;

        if (!closed) {
          enterPromptMode();
          process.on('SIGTERM', onFatalSignal);
          process.on('SIGHUP', onFatalSignal);
          onKeys(keys);
        }
      };

      heldKeys = [];
      /** @type {EntryEditor} */ (entry).leave();
      leavePromptMode();
      process.off('SIGTERM', onFatalSignal);
      process.off('SIGHUP', onFatalSignal);
      process.on('SIGCONT', resume);

      // Nothing stops a process whose group has no shell to start it again. The
      // timer does not run while the process is stopped.
      const timer = setTimeout(resume, NodeRepl.#SUSPEND_TIMEOUT_MSEC);

      process.kill(0, 'SIGTSTP');
    };

    /**
     * Acts on keys, in order, and then draws the entry as they leave it. Any
     * after one which ends the session are dropped.
     *
     * @param {Array<KeyEvent>} keys The keys.
     */
    const onKeys = (keys) => {
      for (const key of keys) {
        if (heldKeys !== null) {
          heldKeys.push(key);
          continue;
        }

        switch (entry.apply(key)) {
          case 'end': {
            entry.next(false);
            finish(0);
            break;
          }

          case 'enter': {
            evaluateEntry();
            break;
          }

          case 'interrupt': {
            interruptEntry();
            break;
          }

          case 'suspend': {
            suspend();
            break;
          }
        }

        if (closed) {
          return;
        }
      }

      if ((heldKeys === null) && !closed) {
        entry.draw();
      }
    };

    /**
     * Sets the timer to take what `reader` holds as typed, if that may be all
     * there is of it. That can leave an Escape held, which ended what was held
     * before, and which is then waited for in its turn. What is held is shorter
     * each time.
     */
    const setFlushTimer = () => {
      if (reader.isWaiting && !closed) {
        flushTimer = setTimeout(
          () => {
            onKeys(reader.flush());
            setFlushTimer();
          },
          reader.isReplying
            ? NodeRepl.#REPLY_TIMEOUT_MSEC
            : NodeRepl.#ESC_TIMEOUT_MSEC);
      }
    };

    /**
     * Handles raw incoming chunks from `input`.
     *
     * @param {Uint8Array|string} chunk The incoming chunk.
     */
    const onInputData = (chunk) => {
      clearTimeout(flushTimer ?? undefined);
      onKeys(reader.read(
        (typeof chunk === 'string') ? chunk : decoder.write(chunk)));
      setFlushTimer();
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
     * Ends the session when `input` reaches EOF, once it has evaluated what was
     * sent without `Enter`.
     */
    const onInputEnd = () => {
      onKeys(reader.flush());

      if (!closed && !entry.isEmpty) {
        evaluateEntry();
      }

      if (!closed) {
        if (isTTY) {
          entry.next(false);
        }

        finish(0);
      }
    };

    /**
     * Draws the entry again for a new size of the terminal's window.
     */
    const onResize = () => {
      if (canEdit && inPromptMode) {
        entry.draw();
      }
    };

    /**
     * Restores terminal state on unexpected process exit.
     */
    const onProcessExit = () => {
      restoreTerminal();
    };

    /**
     * Restores terminal state, closes the session, and re-raises a fatal
     * termination signal (`SIGTERM` or `SIGHUP`, or `SIGINT` while we ask for
     * the background color).
     *
     * @param {string} signal The received signal.
     */
    const onFatalSignal = (signal) => {
      unregisterCrashHandlers();

      if (isAsking) {
        input.setRawMode?.(false);
        TerminalQuery.settle();
      }

      restoreTerminal();
      session.close();
      process.kill(process.pid, signal);
    };

    /**
     * Handles POSIX `SIGINT` arriving outside `vm.Script`'s `breakOnSigint`
     * boundary, so that Ctrl-C does not kill the session, except while we ask
     * for the background color, before the session starts. At the prompt of a
     * terminal in cooked mode, a `SIGINT` is how a Ctrl-C arrives, since Ctrl-C
     * is input only in raw mode. We ignore any other, such as one of a rapid
     * burst of Ctrl-C, or one which arrives while we switch between raw and
     * cooked mode.
     */
    const onSigint = () => {
      if (isAsking) {
        onFatalSignal('SIGINT');
      } else if (isDumb && inPromptMode && !closed) {
        interruptEntry();
        onKeys([]);
      }
    };

    /**
     * Handles what was typed in raw mode, while we asked for the background
     * color, at a terminal which is in line mode by now. A key for which the
     * terminal sends a signal in line mode does what it does when typed at the
     * prompt.
     *
     * @param {Uint8Array} typed What was typed.
     */
    const onTypedEarly = (typed) => {
      let from = 0;

      for (let at = 0; (at < typed.length) && !closed; at++) {
        const signal = TerminalReply.signalOfKey(typed[at]);

        if (signal !== null) {
          onInputData(typed.subarray(from, at));
          from = at + 1;

          if (signal === 'SIGINT') {
            onSigint();
          } else if (realStdio) {
            process.kill(0, signal);
          }
        }
      }

      if (!closed) {
        onInputData(typed.subarray(from));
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

    /**
     * Adds process-level cleanup handlers.
     */
    const registerCrashHandlers = () => {
      if (realStdio) {
        process.on('exit', onProcessExit);
        process.on('uncaughtExceptionMonitor', onProcessExit);
        process.on('SIGTERM', onFatalSignal);
        process.on('SIGHUP', onFatalSignal);
        process.on('SIGINT', onSigint);
      }
    };

    /**
     * Starts the session, up to its first prompt.
     *
     * @param {?{ r: number, g: number, b: number }} [background] The terminal's
     *   background color, or `null` for no answer, if we asked for it.
     * @param {Uint8Array} [typed] What was typed as we asked.
     */
    const start = (background = undefined, typed = new Uint8Array(0)) => {
      session.warmStyles(background);

      if (version !== null) {
        const newLineHint = canEdit ? 'Opt-Enter for a new line, ' : '';

        output.write(`flan ${version} (${newLineHint}/exit to exit)\n`);
      }

      // We enter raw mode before we write the first prompt, so that early input
      // is never echoed by cooked mode as well.
      enterPromptMode();
      entry.draw();

      input.on('data', onInputData);
      input.on('end', onInputEnd);
      output.on('resize', onResize);
      restoreTerminalInput();

      if (typed.length !== 0) {
        if (canEdit) {
          onInputData(typed);
        } else {
          onTypedEarly(typed);
        }
      }

      if (input.readableEnded && !closed) {
        onInputEnd();
      }
    };

    // The terminal is in raw mode from before the question to it to the prompt,
    // so that what the user types in the meantime is neither echoed nor edited
    // by the terminal's line discipline, but waits for the line editor, which
    // shows it once, at the prompt. We listen for signals from before that, to
    // put the terminal back as it was.
    registerCrashHandlers();
    isAsking = isTTY && Boolean(session.needsBackground);

    if (canEdit || isAsking) {
      input.setRawMode?.(true);
    }

    if (isAsking) {
      TerminalQuery.queryThrough(input, output).then((answer) => {
        isAsking = false;

        if (!canEdit) {
          input.setRawMode?.(false);
        }

        start(answer.color, answer.input);
      });
    } else {
      start();
    }

    return status;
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
