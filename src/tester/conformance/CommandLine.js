/**
 * A case's command line (which the CLI runner hands to a real shell), as the
 * partial command recognizer for the in-process conformance run reads it: in
 * the one shape the library can run without a shell, as
 * `conformance/README.md` documents it: optional `NAME=value` assignments,
 * then `fvi` and its arguments (plain or quoted words), optionally
 * `< <name>` to read a file section on stdin, optionally `| quote`. Anything
 * else is reported as not recognized, and the consumer skips the command.
 *
 * Quoting is the shell's for the forms used here: a single-quoted word is
 * literal; a double-quoted word takes `\"`, `\\`, `\$`, and ``\` `` as
 * escapes; an unquoted backslash escapes the next character. A backslash
 * followed by a newline, which is how a case file continues a command on the
 * next line, is dropped wherever the shell drops it: outside quotes and
 * inside double quotes, but not inside single quotes. One expansion is read:
 * `$(cat <name>)` inside a double-quoted word stands for the text of the
 * case's file section of that name, without the line breaks at its end, as
 * the shell gives it. Any other shell syntax (any other `$` expansion,
 * backquotes, `;`, `&&`, `>`, globbing) is not recognized.
 */
export class CommandLine {
  /** @type {Map<string, string>} The environment assignments. */
  #env;

  /**
   * @type {ReadonlyArray<string>} The arguments to `fvi`, after the command
   * name.
   */
  #args;

  /** @type {?string} The file section read on stdin, or `null`. */
  #stdinFile;

  /** @type {boolean} Whether the output is piped through `quote`. */
  #quoted;

  /**
   * Constructs an instance.
   *
   * @param {Map<string, string>} env The environment assignments.
   * @param {Array<string>} args The arguments.
   * @param {?string} stdinFile The stdin file section name, or `null`.
   * @param {boolean} quoted Whether piped through `quote`.
   */
  constructor(env, args, stdinFile, quoted) {
    this.#env       = env;
    this.#args      = Object.freeze([...args]);
    this.#stdinFile = stdinFile;
    this.#quoted    = quoted;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<string>} The arguments to `fvi`. */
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

  /** @returns {?string} The file section read on stdin, or `null`. */
  get stdinFile() {
    return this.#stdinFile;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for an environment assignment word. */
  static #ASSIGNMENT_REGEX = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

  /**
   * @type {RegExp} Matches, at a position inside a double-quoted word, the
   * one expansion which is read: `$(cat <name>)`, capturing the name.
   */
  static #CAT_REGEX = /\$\(cat ([A-Za-z0-9][A-Za-z0-9._-]*)\)/y;

  /** Strict UTF-8 decoder, for the text of a file section. */
  static #DECODER = new TextDecoder('utf-8', { fatal: true });

  /**
   * @type {RegExp} Matches a command line ending in `| quote`, for a line
   * outside the recognized shape.
   */
  static #ENDS_IN_QUOTE_REGEX = /\|\s*quote\s*$/;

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
   * @param {?{ fileNamed: (name: string) => ?{ bytes: Uint8Array } }} [file]
   *   The case file, for the file sections which `$(cat <name>)` names; with
   *   none, each such expansion is empty text, which is enough to tell the
   *   shape of the command.
   * @returns {?CommandLine} The recognized command, or `null` if the line is
   *   outside the recognized shape, or names a file section in `$(cat ...)`
   *   which the case file lacks or which is not text.
   */
  static recognize(text, file = null) {
    const words = CommandLine.#words(text, file);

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

    if ((i >= words.length) || words[i].quoted || (words[i].text !== 'fvi')) {
      return null;
    }

    i++;

    const args      = [];
    let   stdinFile = null;
    let   quoted    = false;

    while (i < words.length) {
      const word = words[i];

      if (!word.quoted && (word.text === '<')) {
        const next = words[i + 1];
        if ((stdinFile !== null) || !next || next.quoted) {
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
      } else if (!word.quoted && /[<>|;&`$*?()]/.test(word.text)) {
        return null;
      } else {
        args.push(word.text);
        i++;
      }
    }

    return new CommandLine(env, args, stdinFile, quoted);
  }

  /**
   * Splits a command line into words, honoring the quoting described in the
   * header comment.
   *
   * @param {string} text The command line.
   * @param {?{ fileNamed: Function }} file The case file, or `null` (see
   *   {@link CommandLine.recognize}).
   * @returns {?Array<{ text: string, quoted: boolean }>} The words, each
   *   flagged as to whether any part of it was quoted, or `null` if the
   *   quoting is unbalanced or an unsupported construct appears inside quotes.
   */
  static #words(text, file) {
    const words = [];
    let   current = null;
    let   quoted  = false;
    let   i       = 0;

    const push = (s) => {
      current = (current ?? '') + s;
    };
    const endWord = () => {
      if (current !== null) {
        words.push({ text: current, quoted });
        current = null;
        quoted  = false;
      }
    };

    while (i < text.length) {
      const c = text[i];

      if ((c === ' ') || (c === '\t')) {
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
          } else if (d === '$') {
            CommandLine.#CAT_REGEX.lastIndex = j;

            const cat = CommandLine.#CAT_REGEX.exec(text);

            if (cat === null) {
              return null;
            }

            const contents = CommandLine.#sectionText(file, cat[1]);

            if (contents === null) {
              return null;
            }

            s += contents;
            j += cat[0].length;
          } else if (d === '`') {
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

  /**
   * Gets what `$(cat <name>)` stands for: the text of a file section,
   * without the line breaks at its end.
   *
   * @param {?{ fileNamed: Function }} file The case file, or `null`.
   * @param {string} name The section's name.
   * @returns {?string} The text; empty with no case file; `null` if the
   *   case file has no such section, or the section is not UTF-8 text.
   */
  static #sectionText(file, name) {
    if (file === null) {
      return '';
    }

    const section = file.fileNamed(name);

    if (section === null) {
      return null;
    }

    try {
      return CommandLine.#DECODER.decode(section.bytes).replace(/\n+$/, '');
    } catch {
      return null;
    }
  }

  static {
    Object.freeze(this);
  }
}
