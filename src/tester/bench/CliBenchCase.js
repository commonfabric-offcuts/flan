/**
 * A throughput case of the CLI bench (`run-cli.js`): one executable `fvi`
 * run over one generated input with one plumbing, that is, how the input
 * reaches it and where its output goes, and with one write format. The
 * cases are the combinations in {@link CliBenchCase.matrix}, each chosen for
 * a distinct code path rather than the whole cross product. Runtime-neutral:
 * a case makes the shell command line of a run, and the bench runs it.
 *
 * A case is named `<executable>/<input>/<from>-<to>/<format>` (or
 * `<executable>/startup`, for the run that reads nothing), where `<from>` is
 * `file` (stdin redirected from the input file), `pipe` (`cat <file> |`), or
 * `readfrom` (`--read-from=<file>`), and `<to>` is `null` (stdout to
 * `/dev/null`), `file` (to a regular file), or `pipe` (`| cat > /dev/null`);
 * and `<format>` is `indented` (the default writer), `compact`
 * (`--write-format=compact`), or either with `-incremental`
 * (`--incremental-writes=on`, so that each value's text is written as it is
 * made rather than made whole first; the default, away from a terminal, is
 * `off`).
 */
export class CliBenchCase {
  /** @type {string} The name. */
  #name;

  /** @type {string} The executable's name, such as `node` or `sea`. */
  #executable;

  /** @type {?string} The input's name, or `null` if it reads nothing. */
  #input;

  /**
   * @type {?string} How the input reaches `fvi`: `file`, `pipe`, or
   * `readfrom`; or `null` if it reads nothing.
   */
  #from;

  /** @type {string} Where the output goes: `null`, `file`, or `pipe`. */
  #to;

  /**
   * @type {ReadonlyArray<string>} The arguments to `fvi`, apart from
   * `--read-from`.
   */
  #args;

  /**
   * Constructs an instance.
   *
   * @param {object} options The parts.
   * @param {string} options.name The name.
   * @param {string} options.executable The executable's name.
   * @param {?string} options.input The input's name, or `null`.
   * @param {?string} options.from How the input reaches `fvi`, or `null`.
   * @param {string} options.to Where the output goes.
   * @param {ReadonlyArray<string>} options.args The arguments to `fvi`.
   */
  constructor({ name, executable, input, from, to, args }) {
    if ((input === null) !== (from === null)) {
      throw new Error('`input` and `from` must both be given, or neither.');
    } else if ((from !== null) && !CliBenchCase.#FROMS.includes(from)) {
      throw new Error(`Unknown \`from\`: ${from}`);
    } else if (!CliBenchCase.#TOS.includes(to)) {
      throw new Error(`Unknown \`to\`: ${to}`);
    }

    this.#name       = name;
    this.#executable = executable;
    this.#input      = input;
    this.#from       = from;
    this.#to         = to;
    this.#args       = Object.freeze([...args]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The arguments to `fvi`, apart from
   * `--read-from`.
   */
  get args() {
    return this.#args;
  }

  /** @returns {string} The executable's name. */
  get executable() {
    return this.#executable;
  }

  /**
   * @returns {?string} How the input reaches `fvi`: `file`, `pipe`, or
   * `readfrom`; or `null` if it reads nothing.
   */
  get from() {
    return this.#from;
  }

  /** @returns {?string} The input's name, or `null` if it reads nothing. */
  get input() {
    return this.#input;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {string} Where the output goes: `null`, `file`, or `pipe`. */
  get to() {
    return this.#to;
  }

  /**
   * Makes the command line of a run, for `bash -c`.
   *
   * @param {object} paths What the command line names.
   * @param {ReadonlyArray<string>} paths.fvi How to run the executable: a
   *   command and its arguments.
   * @param {?string} paths.input The input file, or `null` if the case reads
   *   nothing.
   * @param {string} paths.output The file to write the output to, if it goes
   *   to a file.
   * @param {ReadonlyArray<string>} paths.time The command and arguments to
   *   run `fvi` under, so that it alone is measured (`/usr/bin/time` and its
   *   options), or none.
   * @returns {string} The command line.
   */
  commandText({ fvi, input, output, time }) {
    if ((this.#from !== null) && (input === null)) {
      throw new Error('This case needs an input file.');
    }

    const q     = CliBenchCase.#shellQuote;
    const path  = input ?? '';
    const words = [...time, ...fvi, ...this.#args];

    if (this.#from === 'readfrom') {
      words.push(`--read-from=${path}`);
    }

    let text = words.map(q).join(' ');

    switch (this.#from) {
      case 'file': {
        text = `${text} < ${q(path)}`;
        break;
      }

      case 'pipe': {
        text = `cat ${q(path)} | ${text}`;
        break;
      }
    }

    switch (this.#to) {
      case 'null': {
        return `${text} > /dev/null`;
      }

      case 'file': {
        return `${text} > ${q(output)}`;
      }

      default: {
        return `${text} | cat > /dev/null`;
      }
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The ways the input can reach `fvi`. */
  static #FROMS = Object.freeze(['file', 'pipe', 'readfrom']);

  /** @type {ReadonlyArray<string>} The places the output can go. */
  static #TOS = Object.freeze(['null', 'file', 'pipe']);

  /**
   * @type {ReadonlyArray<string>} The inputs, in the order the matrix uses
   * them: a series of small values in compact FVAL1 (`stream`), the same
   * values in FVJ1 (`stream-fvj1`), and one large record-heavy value in
   * compact FVAL1 (`records`).
   */
  static INPUTS = Object.freeze(['stream', 'stream-fvj1', 'records']);

  /**
   * @type {ReadonlyArray<ReadonlyArray<string>>} The throughput
   * combinations, each `[input, from, to, format]`, and what each one is
   * for:
   *
   * * `stream/file-null/indented`: the base case, the per-value loop with the
   *   cheapest reads and writes: stdin read from a file, writes to
   *   `/dev/null`, the default (indented) writer.
   * * `stream/file-file/indented`: writes that cost what writing a file
   *   costs, so that the number of writes shows.
   * * `stream/pipe-pipe/indented`: pipes on both sides, where reads deliver
   *   what the writer has written so far and writes wait for the reader.
   * * `stream/readfrom-null/indented`: a file `fvi` opens itself, through
   *   `--read-from`, rather than stdin.
   * * `stream/file-file/compact`: the compact writer.
   * * `stream-fvj1/file-null/indented`: the FVJ1 reader.
   * * `records/file-null/indented` and `records/file-file/compact`: one large
   *   value, so that the cost per byte shows apart from the cost per value.
   * * `stream/file-file/indented-incremental` and
   *   `stream/file-file/compact-incremental`: each value written as it is
   *   made, beside the `stream/file-file` cases, which make each whole first,
   *   so that a cost per value of the incremental path shows.
   * * `records/file-file/indented`, `records/file-file/indented-incremental`,
   *   and `records/file-file/compact-incremental`: one large value written as
   *   it is made, beside the same made whole, so that the cost per byte of the
   *   incremental path shows (and, in the peak memory, the whole text it does
   *   not hold).
   */
  static #COMBINATIONS = Object.freeze([
    ['stream', 'file', 'null', 'indented'],
    ['stream', 'file', 'file', 'indented'],
    ['stream', 'pipe', 'pipe', 'indented'],
    ['stream', 'readfrom', 'null', 'indented'],
    ['stream', 'file', 'file', 'compact'],
    ['stream-fvj1', 'file', 'null', 'indented'],
    ['records', 'file', 'null', 'indented'],
    ['records', 'file', 'file', 'compact'],
    ['stream', 'file', 'file', 'indented-incremental'],
    ['stream', 'file', 'file', 'compact-incremental'],
    ['records', 'file', 'file', 'indented'],
    ['records', 'file', 'file', 'indented-incremental'],
    ['records', 'file', 'file', 'compact-incremental']
  ].map((c) => Object.freeze(c)));

  /**
   * @type {ReadonlyArray<string>} The write formats, each the name of a
   * case's last part: see {@link CliBenchCase.writeArgsOf}.
   */
  static FORMATS = Object.freeze([
    'indented', 'compact', 'indented-incremental', 'compact-incremental'
  ]);

  /**
   * Gets the names of the inputs some cases read, in {@link
   * CliBenchCase.INPUTS} order.
   *
   * @param {ReadonlyArray<CliBenchCase>} cases The cases.
   * @returns {Array<string>} The names.
   */
  static inputsOf(cases) {
    return CliBenchCase.INPUTS
      .filter((name) => cases.some((c) => c.input === name));
  }

  /**
   * Makes the throughput cases for some executables: for each, in order, a
   * run that reads nothing (`--no-read 1`), whose time is the cost of
   * starting `fvi` that every other run includes, and then the combinations
   * of {@link CliBenchCase.#COMBINATIONS}.
   *
   * @param {ReadonlyArray<string>} executables The executables' names.
   * @returns {Array<CliBenchCase>} The cases.
   */
  static matrix(executables) {
    const result = [];

    for (const executable of executables) {
      result.push(new CliBenchCase({
        name:  `${executable}/startup`,
        executable,
        input: null,
        from:  null,
        to:    'null',
        args:  ['--no-read', '1']
      }));

      for (const [input, from, to, format] of CliBenchCase.#COMBINATIONS) {
        const readArgs  = (input === 'stream-fvj1')
          ? ['--read-format=fvj1']
          : [];
        const writeArgs = CliBenchCase.writeArgsOf(format);

        result.push(new CliBenchCase({
          name: `${executable}/${input}/${from}-${to}/${format}`,
          executable,
          input,
          from,
          to,
          args: [...readArgs, ...writeArgs]
        }));
      }
    }

    return result;
  }

  /**
   * Selects the cases whose name contains some text, as `--only` does.
   *
   * @param {ReadonlyArray<CliBenchCase>} cases The cases.
   * @param {string} only The text; the empty string selects every case.
   * @returns {Array<CliBenchCase>} The selected cases, in order.
   */
  static selected(cases, only) {
    return cases.filter((c) => c.name.includes(only));
  }

  /**
   * Gets the arguments to `fvi` that select a write format: `compact` adds
   * `--write-format=compact` to the default (`indented`), and `-incremental`
   * adds `--incremental-writes=on`.
   *
   * @param {string} format The format, one of {@link CliBenchCase.FORMATS}.
   * @returns {Array<string>} The arguments.
   */
  static writeArgsOf(format) {
    if (!CliBenchCase.FORMATS.includes(format)) {
      throw new Error(`Unknown format: ${format}`);
    }

    return [
      ...(format.startsWith('compact') ? ['--write-format=compact'] : []),
      ...(format.endsWith('-incremental') ? ['--incremental-writes=on'] : [])
    ];
  }

  /**
   * Quotes a word for the shell, leaving a word of only safe characters as
   * it is, so that a command line stays readable.
   *
   * @param {string} word The word.
   * @returns {string} The quoted word.
   */
  static #shellQuote(word) {
    return /^[-A-Za-z0-9_./=:@%+,]+$/.test(word)
      ? word
      : `'${word.replace(/'/g, '\'\\\'\'')}'`;
  }

  static {
    Object.freeze(this);
  }
}
