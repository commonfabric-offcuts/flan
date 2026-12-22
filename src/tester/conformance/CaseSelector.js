/**
 * Selection and expected-failure lists for `run-cli.js` (`--only-file` and
 * `--xfail-file`). Each non-blank, non-comment line selects either a whole
 * case file (`<path>`) or a single command within it (`<path>:<line>`, using
 * the 1-based line number of the command's `$` line). An `--xfail-file` entry
 * must also carry a non-empty `# <reason>` comment so unsupported cases are
 * always documented with why they fail.
 */
export class CaseSelector {
  /** @type {Set<string>} Whole case-file paths selected. */
  #wholeFiles;

  /**
   * @type {Map<string, Map<number, string>>} Command-level entries:
   * `path -> (line -> reason)`.
   */
  #commands;

  /**
   * @type {Map<string, string>} Whole-file reasons: `path -> reason`.
   */
  #fileReasons;

  /**
   * @type {ReadonlyArray<{ raw: string, path: string, line: ?number,
   *   reason: string }>}
   * Entries in source order, for validation against the loaded case files.
   */
  #entries;

  /**
   * Constructs an instance.
   *
   * @param {Array<{ raw: string, path: string, line: ?number,
   *   reason: string }>} entries Parsed entries.
   */
  constructor(entries) {
    this.#entries     = Object.freeze([...entries]);
    this.#wholeFiles  = new Set();
    this.#fileReasons = new Map();
    this.#commands    = new Map();

    for (const entry of entries) {
      if (entry.line === null) {
        this.#wholeFiles.add(entry.path);
        this.#fileReasons.set(entry.path, entry.reason);
      } else {
        let lines = this.#commands.get(entry.path);
        if (!lines) {
          lines = new Map();
          this.#commands.set(entry.path, lines);
        }
        lines.set(entry.line, entry.reason);
      }
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Tells whether a case file has any selection in this list.
   *
   * @param {string} path Case file path.
   * @returns {boolean} `true` iff the file or any command in it is selected.
   */
  matchesFile(path) {
    return this.#wholeFiles.has(path) || this.#commands.has(path);
  }

  /**
   * Tells whether a specific command in `path` is selected.
   *
   * @param {string} path Case file path.
   * @param {number} line 1-based line number of the command's `$` line.
   * @returns {boolean} `true` iff the whole file or that command is selected.
   */
  matchesCommand(path, line) {
    if (this.#wholeFiles.has(path)) {
      return true;
    }

    return this.#commands.get(path)?.has(line) ?? false;
  }

  /**
   * Gets the recorded reason for a selected command, or `null` if not matched.
   * A command-specific reason overrides a whole-file reason.
   *
   * @param {string} path Case file path.
   * @param {number} line 1-based line number of the command's `$` line.
   * @returns {?string} The reason string (may be empty for `--only-file`), or
   *   `null` if not selected.
   */
  reasonFor(path, line) {
    const cmdReason = this.#commands.get(path)?.get(line);

    if (cmdReason !== undefined) {
      return cmdReason;
    }

    if (this.#wholeFiles.has(path)) {
      return this.#fileReasons.get(path) ?? '';
    }

    return null;
  }

  /**
   * Validates every entry against the parsed conformance case files, returning
   * the first error message if any entry names an unknown file or line.
   *
   * @param {ReadonlyArray<{ path: string,
   *   commands: ReadonlyArray<{ line: number }> }>} allFiles Loaded case files.
   * @param {string} flagName Flag name for diagnostics (`--only-file` or
   *   `--xfail-file`).
   * @returns {?string} Error message, or `null` if all entries exist.
   */
  validateAgainst(allFiles, flagName) {
    /** @type {Map<string, Set<number>>} */
    const byPath = new Map();

    for (const file of allFiles) {
      byPath.set(file.path, new Set(file.commands.map((c) => c.line)));
    }

    for (const entry of this.#entries) {
      const lines = byPath.get(entry.path);

      if (!lines) {
        return `Unknown conformance case in \`${flagName}\`: ${entry.raw}`;
      }
      if ((entry.line !== null) && !lines.has(entry.line)) {
        return `Unknown conformance command line in \`${flagName}\`: ${entry.raw}`;
      }
    }

    return null;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matches `<path>:<positive-int>`. */
  static #LINE_SPEC_REGEX = /^(.+):([1-9][0-9]*)$/;

  /**
   * Parses a selection or expected-failure list file.
   *
   * @param {string} text File contents.
   * @param {object} [options] Parsing options.
   * @param {boolean} [options.requireReason] Whether every entry must carry a
   *   non-empty `# <reason>` comment.
   * @param {?string} [options.withoutReason] A reason whose entries to leave
   *   out, or `null` to leave out none.
   * @returns {{ selector: ?CaseSelector, error: ?string }} Parsed selector or
   *   an error message.
   */
  static parse(text, options = {}) {
    const { requireReason = false, withoutReason = null } = options;
    const entries = [];
    const lines   = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i].trim();

      if ((rawLine === '') || rawLine.startsWith('#')) {
        continue;
      }

      const hashAt = rawLine.indexOf('#');
      const spec   = (hashAt === -1)
        ? rawLine
        : rawLine.slice(0, hashAt).trim();
      const reason = (hashAt === -1)
        ? ''
        : rawLine.slice(hashAt + 1).trim();

      if (spec === '') {
        continue;
      }

      if (requireReason && (reason === '')) {
        return {
          selector: null,
          error:    `Line ${i + 1}: expected \`# <reason>\` after \`${spec}\`.`
        };
      }

      if ((withoutReason !== null) && (reason === withoutReason)) {
        continue;
      }

      const lineMatch = CaseSelector.#LINE_SPEC_REGEX.exec(spec);
      const path      = lineMatch ? lineMatch[1] : spec;
      const line      = lineMatch ? Number(lineMatch[2]) : null;

      if ((line !== null) && !Number.isSafeInteger(line)) {
        return {
          selector: null,
          error:    `Line ${i + 1}: invalid command line number in \`${spec}\`.`
        };
      }

      entries.push({ raw: spec, path, line, reason });
    }

    return { selector: new CaseSelector(entries), error: null };
  }

  static {
    Object.freeze(this);
  }
}
