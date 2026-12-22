/**
 * @typedef {{ path: string, commands: ReadonlyArray<{ text: string }> }} File A
 *   case file, as far as this needs one.
 */

/**
 * The list of the conformance suite's commands which an implementation is
 * expected to fail, each with why (`run-cli.js --xfail-file`). An entry is one
 * line:
 *
 * ```
 * <path>: <start of the command> [<id>] <reason>
 * ```
 *
 * The case file's path and the id name the command. The id is a hash of the
 * command's whole text, so it stays the same when the file changes around the
 * command; where a file has the same command more than once, those after the
 * first have `.2`, `.3`, and so on after the hash. The start of the command is
 * for a person to read. Blank lines are ignored, and so are lines which begin
 * with `#`; those before the first entry are the list's header, which stays as
 * it is when the list is written again. Runtime-neutral.
 */
export class ExpectedFailures {
  /** @type {string} The header, each line of it ended. */
  #header;

  /** @type {ReadonlyMap<string, string>} The reasons, by path and id. */
  #reasons;

  /**
   * Constructs an instance. Use {@link ExpectedFailures.parse}.
   *
   * @param {string} header The header, each line of it ended.
   * @param {ReadonlyMap<string, string>} reasons The reasons, by path and id
   *   as `<path> <id>`.
   */
  constructor(header, reasons) {
    this.#header  = header;
    this.#reasons = reasons;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets why a command is expected to fail.
   *
   * @param {string} path The case file's path.
   * @param {string} id The command's id (see {@link ExpectedFailures.idsOf}).
   * @returns {?string} The reason, or `null` if it is not listed.
   */
  reasonFor(path, id) {
    return this.#reasons.get(`${path} ${id}`) ?? null;
  }

  /**
   * Finds an entry which names no command of the suite.
   *
   * @param {ReadonlyArray<File>} files The suite's case files.
   * @returns {?string} The path and the id of the first one, as
   *   `<path> [<id>]`, or `null` if there is none.
   */
  unknownIn(files) {
    const known = new Set(files.flatMap(({ path, commands }) =>
      ExpectedFailures.idsOf(commands).map((id) => `${path} ${id}`)));

    for (const name of this.#reasons.keys()) {
      if (!known.has(name)) {
        const space = name.lastIndexOf(' ');
        return `${name.slice(0, space)} [${name.slice(space + 1)}]`;
      }
    }

    return null;
  }

  /**
   * Writes the list again, in the order of the suite. An entry which names no
   * command of the suite is left out.
   *
   * @param {ReadonlyArray<File>} files The suite's case files.
   * @param {(path: string, id: string) => ?string} reasonFor Function that
   *   gives the reason to list a command with, or `null` not to list it.
   * @returns {string} The list's text.
   */
  rewrite(files, reasonFor) {
    const lines = [];

    for (const { path, commands } of files) {
      const ids = ExpectedFailures.idsOf(commands);

      for (const [i, id] of ids.entries()) {
        const reason = reasonFor(path, id);

        if (reason !== null) {
          const start = ExpectedFailures.#startOf(commands[i].text);
          lines.push(`${path}: ${start} [${id}] ${reason}\n`);
        }
      }
    }

    return `${this.#header}${lines.join('')}`;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for an entry. */
  static #ENTRY_REGEX =
    /^(\S+): .* \[([0-9a-f]{8}(?:\.[1-9][0-9]*)?)\] (\S.*)$/;

  /**
   * @type {RegExp} Matcher for a line which `git` marks a conflict with, or for
   * the line between the two sides of one.
   */
  static #CONFLICT_REGEX = /^(?:<{7}|\|{7}|={7}|>{7})(?: |$)/;

  /** @type {number} The most characters of a command to show in its entry. */
  static #START_LENGTH = 60;

  /**
   * Gets the ids of a case file's commands.
   *
   * @param {ReadonlyArray<{ text: string }>} commands The commands, all of the
   *   file's, in order.
   * @returns {Array<string>} The id of each.
   */
  static idsOf(commands) {
    const counts = new Map();

    return commands.map(({ text }) => {
      const hash  = ExpectedFailures.#hashOf(text);
      const count = (counts.get(hash) ?? 0) + 1;

      counts.set(hash, count);
      return (count === 1) ? hash : `${hash}.${count}`;
    });
  }

  /**
   * Parses a list.
   *
   * @param {string} text The list's text.
   * @param {object} [options] Options.
   * @param {boolean} [options.withConflicts] Whether to take a list with
   *   conflicts in it, as `git merge` leaves them, for the entries of both
   *   sides of each. Of two entries for one command, the first gives the
   *   reason.
   * @param {?string} [options.withoutReason] A reason whose entries to leave
   *   out, or `null` to leave out none.
   * @returns {ExpectedFailures} The list.
   * @throws {Error} Thrown for a line which is not well-formed, naming it by
   *   its number.
   */
  static parse(text, { withConflicts = false, withoutReason = null } = {}) {
    const reasons = new Map();
    const header  = [];

    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (ExpectedFailures.#CONFLICT_REGEX.test(line)) {
        if (withConflicts) {
          continue;
        }
        throw new Error(`Line ${i + 1}: unresolved conflict, which \`--xfail-update\` resolves.`);
      } else if ((line === '') || line.startsWith('#')) {
        if (reasons.size === 0) {
          header.push(line);
        }
        continue;
      }

      const [, path, id, reason] =
        ExpectedFailures.#ENTRY_REGEX.exec(line) ?? [];

      if (path === undefined) {
        throw new Error(`Line ${i + 1}: expected \`<path>: <command> [<id>] <reason>\`: ${line}`);
      }

      if (reason === withoutReason) {
        continue;
      }

      const name = `${path} ${id}`;

      if (!reasons.has(name)) {
        reasons.set(name, reason);
      } else if (!withConflicts) {
        throw new Error(`Line ${i + 1}: \`${path}\` [${id}] is listed twice.`);
      }
    }

    // Where there is no entry, the last of these is what comes after the text's
    // last line break.
    if ((reasons.size === 0) && (header.at(-1) === '')) {
      header.pop();
    }

    return new ExpectedFailures(
      header.map((line) => `${line}\n`).join(''), reasons);
  }

  /**
   * Gets the hash of a command: the 32-bit FNV-1a (RFC 9923) of its UTF-16 code
   * units. Two different commands of one file with the same hash are told apart
   * as two alike are.
   *
   * @param {string} text The command's text.
   * @returns {string} The hash, as 8 hex digits.
   */
  static #hashOf(text) {
    let hash = 0x811c9dc5;

    for (let i = 0; i < text.length; i++) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }

    return hash.toString(16).padStart(8, '0');
  }

  /**
   * Gets the start of a command, on one line.
   *
   * @param {string} text The command's text.
   * @returns {string} The start.
   */
  static #startOf(text) {
    const line  = text.replace(/(?:\\\n|\s)+/g, ' ').trim();
    const chars = [...line];

    return (chars.length <= ExpectedFailures.#START_LENGTH)
      ? line
      : `${chars.slice(0, ExpectedFailures.#START_LENGTH).join('').trimEnd()}...`;
  }

  static {
    Object.freeze(this);
  }
}
