import { CommandLine } from './CommandLine.js';
import { Inexpressible } from './Inexpressible.js';
import { QuotedOutput } from './QuotedOutput.js';

/** Strict UTF-8 decoder. */
const DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * Indicates whether two byte sequences are equal.
 *
 * @param {Uint8Array} a One.
 * @param {Uint8Array} b The other.
 * @returns {boolean} `true` iff they are equal.
 */
function bytesEqual(a, b) {
  return (a.length === b.length) && a.every((x, i) => x === b[i]);
}

/**
 * Rewriter of case files' expectations from observed command outcomes, for
 * `run-cli.js --update`: it replaces each command's expectation (its stdout
 * block, its `stderr:` block, and its `exit` line) with what the command
 * produced, and touches nothing else in the file, nor any other file of the
 * case. `conformance/README.md` ("Updating expectations") states what is
 * rewritten and what is kept.
 */
export class CaseUpdater {
  //
  // Static members
  //

  /** @type {RegExp} Matcher for a block terminator, as the parser's. */
  static #TERMINATOR_REGEX = /^--(?: (no-newline)| < (\S+))?$/;

  /**
   * Renders observed bytes as the lines of an expectation block, with its
   * terminator.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {Array<string>} The lines.
   * @throws {Inexpressible} Thrown if the bytes are not UTF-8 text, or hold
   *   a line that would read as a terminator.
   */
  static blockLines(bytes) {
    let text;

    try {
      text = DECODER.decode(bytes);
    } catch {
      throw new Inexpressible('not UTF-8 text');
    }

    if (text === '') {
      return ['--'];
    }

    const noNewline = !text.endsWith('\n');
    const body      = noNewline ? text : text.slice(0, -1);
    const lines     = body.split('\n');

    for (const line of lines) {
      if (CaseUpdater.#TERMINATOR_REGEX.test(line)) {
        throw new Inexpressible(`a line reads as a terminator: ${line}`);
      }
    }

    return [...lines, noNewline ? '-- no-newline' : '--'];
  }

  /**
   * Renders a `| quote` command's observed stdout as the lines of its
   * expectation block: the string it printed, as
   * `QuotedOutput.expectationLines()` writes it.
   *
   * @param {Uint8Array} bytes The observed stdout.
   * @param {{ contentOf: Function }} quoted The `QuotedOutput` comparer,
   *   which reads the output as one string value.
   * @returns {Array<string>} The lines.
   * @throws {Inexpressible} Thrown if the output is not one string value.
   */
  static quotedBlockLines(bytes, quoted) {
    let content;

    try {
      content = quoted.contentOf(bytes);
    } catch (e) {
      const message = (e instanceof Error) ? e.message : String(e);
      throw new Inexpressible(`not one string value: ${message}`);
    }

    return [...QuotedOutput.expectationLines(content), '--'];
  }

  /**
   * Renders a command's observed outcome as the lines of its expectation,
   * or gives the reason the expectation is kept as written.
   *
   * @param {object} command The `CommandSection`.
   * @param {{ status: ?number, stdout: Uint8Array, stderr: Uint8Array,
   *   timedOut?: boolean }} observed The outcome.
   * @param {object} file The `CaseFile`, for a referenced file.
   * @param {{ contentOf: Function }} quoted The `QuotedOutput` comparer.
   * @returns {{ lines: ?Array<string>, note: ?string }} The new lines, or
   *   `null` lines and a note giving the reason the expectation is kept.
   */
  static expectationOf(command, observed, file, quoted) {
    const kept = (why) => ({ lines: null, note: `kept: ${why}` });

    if (observed.timedOut) {
      return kept('the command timed out');
    } else if (observed.status === null) {
      return kept('the command did not exit normally');
    }

    let stdoutLines;

    try {
      if (command.stdoutReference !== null) {
        const name    = command.stdoutReference;
        const section = file.fileNamed(name);

        if (!bytesEqual(observed.stdout, section.bytes)) {
          return kept(`stdout differs from \`${name}\``);
        }
        stdoutLines = [`-- < ${name}`];
      } else if (CommandLine.endsInQuote(command.text)) {
        stdoutLines = CaseUpdater.quotedBlockLines(observed.stdout, quoted);
      } else {
        stdoutLines = CaseUpdater.blockLines(observed.stdout);
      }
    } catch (e) {
      if (e instanceof Inexpressible) {
        return kept(`stdout cannot be written: ${e.message}`);
      }
      throw e;
    }

    let stderrLines = [];

    if (command.stderrReference !== null) {
      const name = command.stderrReference;

      if (!bytesEqual(observed.stderr, file.fileNamed(name).bytes)) {
        return kept(`stderr differs from \`${name}\``);
      }
      stderrLines = ['stderr:', `-- < ${name}`];
    } else if (observed.stderr.length !== 0) {
      try {
        stderrLines = ['stderr:', ...CaseUpdater.blockLines(observed.stderr)];
      } catch (e) {
        if (e instanceof Inexpressible) {
          return kept(`stderr cannot be written: ${e.message}`);
        }
        throw e;
      }
    }

    const exitLines =
      (observed.status === 0) ? [] : [`exit ${observed.status}`];

    return {
      lines: [...stdoutLines, ...stderrLines, ...exitLines],
      note:  null
    };
  }

  /**
   * Rewrites a case file's text with the expectations observed for its
   * commands.
   *
   * @param {object} file The `CaseFile`.
   * @param {Array<?{ status: ?number, stdout: Uint8Array, stderr: Uint8Array,
   *   timedOut?: boolean }>} observations The outcomes, one per command, in
   *   order; `null` for a command which was not run, whose expectation stays as
   *   it is written.
   * @param {{ contentOf: Function }} quoted The `QuotedOutput` comparer.
   * @returns {{ text: string, changed: number, kept: Array<{ command:
   *   object, note: string }> }} The new text (the same as the old when
   *   nothing changed), how many commands' expectations changed, and the
   *   commands whose expectations were kept, each with the reason.
   */
  static update(file, observations, quoted) {
    const { commands } = file;

    if (observations.length !== commands.length) {
      throw new Error('One observation per command, please.');
    }

    const lines   = [...file.lines];
    const kept    = [];
    let   changed = 0;

    // From the last command backward, so that a splice never moves a span
    // still to be used.
    for (let i = commands.length - 1; i >= 0; i--) {
      const command     = commands[i];
      const observation = observations[i];

      if (observation === null) {
        continue;
      }

      const result =
        CaseUpdater.expectationOf(command, observation, file, quoted);

      const newLines = result.lines;

      if (newLines === null) {
        kept.unshift({ command, note: result.note ?? 'kept' });
        continue;
      }

      const { start, end } = command.span;
      const old            = file.lines.slice(start, end);
      const same           = (old.length === newLines.length)
        && old.every((line, j) => line === newLines[j]);

      if (!same) {
        lines.splice(start, end - start, ...newLines);
        changed++;
      }
    }

    return { text: `${lines.join('\n')}\n`, changed, kept };
  }

  static {
    Object.freeze(this);
  }
}
