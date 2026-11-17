/**
 * One of the ways the diff tool runs each corpus item through `fvi`: the
 * options and, for a mode that evaluates something other than `value`, the
 * program, as `fvi`'s expression argument. The standard modes are
 * {@link Mode.ALL}; a program given to the tool makes a mode of its own
 * ({@link Mode.program}).
 */
export class Mode {
  /** @type {string} The name. */
  #name;

  /** @type {ReadonlyArray<string>} The options. */
  #options;

  /** @type {?string} The program, or `null` for the default (`value`). */
  #program;

  /** @type {string} What it does, for `--help`. */
  #description;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {ReadonlyArray<string>} options The options.
   * @param {?string} program The program, or `null`.
   * @param {string} description What it does.
   */
  constructor(name, options, program, description) {
    this.#name        = name;
    this.#options     = Object.freeze([...options]);
    this.#program     = program;
    this.#description = description;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} What it does. */
  get description() {
    return this.#description;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {ReadonlyArray<string>} The options. */
  get options() {
    return this.#options;
  }

  /** @returns {?string} The program, or `null` for the default. */
  get program() {
    return this.#program;
  }

  /**
   * Makes the arguments of a run in this mode: the read format, the mode's
   * options, the given input arguments (`--read-from` options, for a series),
   * and the program, after `--`, if the mode has one.
   *
   * @param {string} format The format the input is read in.
   * @param {ReadonlyArray<string>} [inputArgs] The input arguments.
   * @returns {Array<string>} The arguments.
   */
  argsFor(format, inputArgs = []) {
    return [
      `--read-format=${format}`, ...this.#options, ...inputArgs,
      ...((this.#program === null) ? [] : ['--', this.#program])
    ];
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<Mode>} The standard modes: every write format and
   * layout, and the hashes and the type.
   */
  static ALL = Object.freeze([
    new Mode('fval1', ['--write-format=fval1'], null,
      'FVAL1, simple indented'),
    new Mode('fval1-compact', ['--write-format=compact'], null,
      'FVAL1, compact'),
    new Mode('fval1-prefixed', ['--write-format=prefixed'], null,
      'FVAL1, simple indented, with the `fval1:` prefix'),
    new Mode('fvj1', ['--write-format=fvj1'], null, 'FVJ1'),
    new Mode('json', ['--write-format=json'], null,
      'JSON, simple indented'),
    new Mode('json-compact', ['--write-format=json:compact'], null,
      'JSON, compact'),
    new Mode('jsonc', ['--write-format=jsonc'], null,
      'JSONC, simple indented'),
    new Mode('jsonc-compact', ['--write-format=jsonc:compact'], null,
      'JSONC, compact'),
    new Mode('debug', ['--write-format=debug'], null,
      'the `debug` form, simple indented'),
    new Mode('debug-compact', ['--write-format=debug:compact'], null,
      'the `debug` form, compact'),
    new Mode('hash', ['--write-format=compact'], 'value.hash(@fid1)',
      '`value.hash(@fid1)`, compact'),
    new Mode('hash-sha256', ['--write-format=compact'],
      'value.hash(@sha256)', '`value.hash(@sha256)`, compact'),
    new Mode('hash-flan', ['--write-format=compact'], 'value.hash(@flan)',
      '`value.hash(@flan)`, compact'),
    new Mode('type', ['--write-format=compact'], 'value.type',
      '`value.type`, compact')
  ]);

  /**
   * Gets a standard mode by name.
   *
   * @param {string} name The name.
   * @returns {Mode} The mode.
   * @throws {Error} Thrown if there is none by that name.
   */
  static named(name) {
    const result = Mode.ALL.find((m) => m.name === name);

    if (result === undefined) {
      throw new Error(`No mode named: ${name}`);
    }

    return result;
  }

  /**
   * Makes the mode of a program given to the tool: `program-<n>`, written
   * compact.
   *
   * @param {number} number The program's number, from 1.
   * @param {string} text The program.
   * @returns {Mode} The mode.
   */
  static program(number, text) {
    return new Mode(`program-${number}`, ['--write-format=compact'], text,
      'a program given to the tool, compact');
  }

  static {
    Object.freeze(this);
  }
}
