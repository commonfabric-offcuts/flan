/** @typedef {import('./CaseFile.js').CaseFile} CaseFile */

/**
 * A case's command line (which the CLI runner hands to a real shell), as the
 * partial command recognizer for the in-process conformance run reads it: in
 * the one shape the library can run without a shell, as
 * `conformance/README.md` documents it: optional `NAME=value` assignments,
 * then `fvi` or `flan` and its arguments (plain or quoted words), optionally
 * `< <name>` to read one of the case's files on stdin, optionally `| quote`.
 * Anything else is reported as not recognized, and the consumer skips the
 * command.
 *
 * Quoting is the shell's for the forms used here: a single-quoted word is
 * literal; a double-quoted word takes `\"`, `\\`, `\$`, and ``\` `` as
 * escapes; an unquoted backslash escapes the next character. A backslash
 * followed by a newline, which is how a case file continues a command on the
 * next line, is dropped wherever the shell drops it: outside quotes and
 * inside double quotes, but not inside single quotes.
 *
 * One expansion is recognized, `"$(cat <name> ...)"`, as the program which
 * `flan`'s `--eval` takes, with each `<name>` one of the case's files: the
 * argument is then those files' texts, one after another, without the newlines
 * at the end, as the shell has it. Any other shell syntax (any other `$`
 * expansion, backquotes, `;`, `&&`, `>`, globbing) is not recognized.
 */
export class CommandLine {
  /** @type {Map<string, string>} The environment assignments. */
  #env;

  /** @type {string} The tool the command runs: `fvi` or `flan`. */
  #tool;

  /**
   * @type {ReadonlyArray<string>} The arguments to the tool, after its
   * name.
   */
  #args;

  /** @type {?string} The case's file read on stdin, or `null`. */
  #stdinFile;

  /** @type {boolean} Whether the output is piped through `quote`. */
  #quoted;

  /**
   * Constructs an instance.
   *
   * @param {Map<string, string>} env The environment assignments.
   * @param {string} tool The tool: `fvi` or `flan`.
   * @param {Array<string>} args The arguments.
   * @param {?string} stdinFile The stdin file's name, or `null`.
   * @param {boolean} quoted Whether piped through `quote`.
   */
  constructor(env, tool, args, stdinFile, quoted) {
    this.#env       = env;
    this.#tool      = tool;
    this.#args      = Object.freeze([...args]);
    this.#stdinFile = stdinFile;
    this.#quoted    = quoted;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<string>} The arguments to the tool. */
  get args() {
    return this.#args;
  }

  /** @returns {Map<string, string>} The environment assignments. */
  get env() {
    return this.#env;
  }

  /** @returns {boolean} Whether the output is piped through `quote`. */
  get quoted() {
    return this.#quoted;
  }

  /** @returns {?string} The case's file read on stdin, or `null`. */
  get stdinFile() {
    return this.#stdinFile;
  }

  /** @returns {string} The tool the command runs: `fvi` or `flan`. */
  get tool() {
    return this.#tool;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The tools a command may run. */
  static TOOLS = Object.freeze(['fvi', 'flan']);

  /** @type {RegExp} Matcher for an environment assignment word. */
  static #ASSIGNMENT_REGEX = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

  /**
   * @type {RegExp} Matcher for a whole word which is the text of one or more
   * files, `"$(cat <name> ...)"`, at a position in a command line.
   */
  static #CAT_WORD_REGEX =
    /"\$\(cat ([a-zA-Z0-9][-._a-zA-Z0-9]*(?: [a-zA-Z0-9][-._a-zA-Z0-9]*)*)\)"(?=\s|$)/y;

  /**
   * @type {RegExp} Matches a command line ending in `| quote`, for a line
   * outside the recognized shape.
   */
  static #ENDS_IN_QUOTE_REGEX = /\|\s*quote\s*$/;

  /**
   * @type {RegExp} Matcher for an unquoted word holding shell syntax outside
   * the recognized shape.
   */
  static #SHELL_CHARS_REGEX = /[<>|;&`$*?()]/;

  /**
   * Tells whether a command line pipes its output through `quote`, which
   * decides how its expected output is compared: through the recognizer for
   * a line of the recognized shape, and by the line's ending otherwise.
   *
   * @param {string} text The command line.
   * @returns {boolean} `true` iff it ends in `| quote`.
   */
  static endsInQuote(text) {
    const recognized = CommandLine.recognize(text);

    return (recognized !== null)
      ? recognized.quoted
      : CommandLine.#ENDS_IN_QUOTE_REGEX.test(text.replaceAll('\\\n', ''));
  }

  /**
   * Recognizes a command line.
   *
   * @param {string} text The command line.
   * @param {?CaseFile} [file] The case which the command is of, whose files a
   *   `"$(cat <name> ...)"` may name. Without it, a command with one is not
   *   recognized.
   * @returns {?CommandLine} The recognized command, or `null` if the line is
   *   outside the recognized shape.
   */
  static recognize(text, file = null) {
    const words = CommandLine.#words(text);

    if (words === null) {
      return null;
    }

    const env = new Map();
    let   i   = 0;

    for (; i < words.length; i++) {
      const word  = words[i];
      const match = word.quoted
        ? null
        : CommandLine.#ASSIGNMENT_REGEX.exec(word.text);

      if (!match) {
        break;
      }

      env.set(match[1], match[2]);
    }

    if ((i >= words.length) || words[i].quoted
        || !CommandLine.TOOLS.includes(words[i].text)) {
      return null;
    }

    const tool = words[i].text;

    i++;

    const args      = [];
    let   stdinFile = null;
    let   quoted    = false;

    while (i < words.length) {
      const word = words[i];

      if (!word.quoted && (word.text === '<')) {
        const next = words[i + 1];
        // A file's name, not other shell syntax (such as a process
        // substitution, `< <(...)`).
        if ((stdinFile !== null) || !next || next.quoted
            || CommandLine.#SHELL_CHARS_REGEX.test(next.text)) {
          return null;
        }
        stdinFile = next.text;
        i += 2;
      } else if (!word.quoted && (word.text === '|')) {
        const next = words[i + 1];
        if (quoted || !next || next.quoted || (next.text !== 'quote')
            || (i + 2 !== words.length)) {
          return null;
        }
        quoted = true;
        i += 2;
      } else if (!word.quoted
          && CommandLine.#SHELL_CHARS_REGEX.test(word.text)) {
        return null;
      } else if (word.fileNames !== null) {
        const program = ((tool === 'flan') && (args.at(-1) === '--eval'))
          ? CommandLine.#expansionOf(file, word.fileNames)
          : null;
        if (program === null) {
          return null;
        }
        args.push(program);
        i++;
      } else {
        args.push(word.text);
        i++;
      }
    }

    return new CommandLine(env, tool, args, stdinFile, quoted);
  }

  /**
   * Gets what the shell expands `"$(cat <name> ...)"` to.
   *
   * @param {?CaseFile} file The case which the command is of, if given.
   * @param {ReadonlyArray<string>} names The names.
   * @returns {?string} The texts of the files, one after another, without the
   *   newlines at the end, or `null` if a name is not one of the case's files,
   *   or the whole is not text which an argument can hold.
   */
  static #expansionOf(file, names) {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let   text    = '';

    try {
      for (const name of names) {
        const named = file?.fileNamed(name) ?? null;

        if (named === null) {
          return null;
        }

        text += decoder.decode(named.bytes, { stream: true });
      }
      text += decoder.decode();
    } catch {
      return null;
    }

    return text.includes('\0') ? null : text.replace(/\n+$/, '');
  }

  /**
   * Splits a command line into words, honoring the quoting described in the
   * header comment.
   *
   * @param {string} text The command line.
   * @returns {?Array<{
   *   text: string, quoted: boolean, fileNames: ?Array<string>
   * }>} The words, each flagged as to whether any part of it was quoted, and
   *   with the names in it if it is a `"$(cat <name> ...)"`, or `null` if the
   *   quoting is unbalanced or an unsupported construct appears inside quotes.
   */
  static #words(text) {
    const words = [];
    let   current = null;
    let   quoted  = false;
    let   i       = 0;

    const push = (s) => {
      current = (current ?? '') + s;
    };
    const endWord = () => {
      if (current !== null) {
        words.push({ text: current, quoted, fileNames: null });
        current = null;
        quoted  = false;
      }
    };

    while (i < text.length) {
      const c = text[i];

      CommandLine.#CAT_WORD_REGEX.lastIndex = i;
      const cat = (current === null)
        ? CommandLine.#CAT_WORD_REGEX.exec(text)
        : null;

      if (cat !== null) {
        words.push({
          text:      cat[0],
          quoted:    true,
          fileNames: cat[1].split(' ')
        });
        i += cat[0].length;
      } else if ((c === ' ') || (c === '\t')) {
        endWord();
        i++;
      } else if (c === '\'') {
        const end = text.indexOf('\'', i + 1);
        if (end === -1) {
          return null;
        }
        push(text.slice(i + 1, end));
        quoted = true;
        i = end + 1;
      } else if (c === '"') {
        let j = i + 1;
        let s = '';
        for (;;) {
          if (j >= text.length) {
            return null;
          }
          const d = text[j];
          if (d === '"') {
            break;
          } else if (d === '\\') {
            const e = text[j + 1];
            if (e === '\n') {
              j += 2;
            } else if ((e === '"') || (e === '\\') || (e === '$') || (e === '`')) {
              s += e;
              j += 2;
            } else {
              s += d;
              j++;
            }
          } else if ((d === '$') || (d === '`')) {
            return null;
          } else {
            s += d;
            j++;
          }
        }
        push(s);
        quoted = true;
        i = j + 1;
      } else if (c === '\\') {
        if (i + 1 >= text.length) {
          return null;
        } else if (text[i + 1] === '\n') {
          i += 2;
        } else {
          push(text[i + 1]);
          i += 2;
        }
      } else if ((c === '$') || (c === '`')) {
        // Expansion, including `$'...'` quoting, which this does not read.
        return null;
      } else {
        push(c);
        i++;
      }
    }

    endWord();

    return words;
  }

  static {
    Object.freeze(this);
  }
}
