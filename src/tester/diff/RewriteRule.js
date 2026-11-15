/**
 * A named rewrite of text by a regular expression, as the diff tool's
 * `--expect` and `--map` files give them. A file holds one rule per line,
 * written in the manner of `sed`'s substitution:
 *
 * ```
 * <name>: s/<pattern>/<replacement>/<flags>
 * ```
 *
 * The character after `s` is the delimiter, which may be any character; one
 * written with a backslash before it inside the pattern or the replacement is
 * part of that, not a delimiter. The pattern is a JavaScript regular
 * expression, the replacement is in the syntax of `String.replace()` (`$1`,
 * `$&`, `$$`), and the flags are a JavaScript regular expression's (`g` for
 * every match rather than the first, `i`, `m`, `s`, `u`, `v`). Blank lines
 * and lines whose first non-blank character is `#` are ignored. Every rule
 * of a file applies, in the order written. Runtime-neutral.
 */
export class RewriteRule {
  /** @type {string} The name. */
  #name;

  /** @type {RegExp} The pattern. */
  #pattern;

  /** @type {string} The replacement. */
  #replacement;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {RegExp} pattern The pattern.
   * @param {string} replacement The replacement.
   */
  constructor(name, pattern, replacement) {
    this.#name        = name;
    this.#pattern     = pattern;
    this.#replacement = replacement;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Rewrites a text.
   *
   * @param {string} text The text.
   * @returns {string} The text, rewritten.
   */
  apply(text) {
    // A global or sticky pattern keeps its place in `lastIndex`, which
    // `replace()` resets; a fresh copy keeps this instance unchanged.
    return text.replace(new RegExp(this.#pattern), this.#replacement);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a rule line: the name, and the rest. */
  static #LINE_REGEX = /^([^\s:][^:]*?)\s*:\s*s(.*)$/s;

  /**
   * Applies rules to a text in turn, noting which of them changed it.
   *
   * @param {ReadonlyArray<RewriteRule>} rules The rules.
   * @param {string} text The text.
   * @param {Set<string>} [changedBy] Where to add the name of each rule that
   *   changed the text.
   * @returns {string} The text, rewritten.
   */
  static applyAll(rules, text, changedBy = new Set()) {
    let result = text;

    for (const rule of rules) {
      const next = rule.apply(result);

      if (next !== result) {
        changedBy.add(rule.name);
        result = next;
      }
    }

    return result;
  }

  /**
   * Parses a file of rules.
   *
   * @param {string} text The file's text.
   * @param {string} path The file's path, for errors.
   * @returns {Array<RewriteRule>} The rules, in order.
   * @throws {Error} Thrown for a line that is not a rule, a comment, or
   *   blank, naming the file and the line.
   */
  static parseFile(text, path) {
    const result = [];
    const lines  = text.split(/\r\n|\r|\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();

      if ((line === '') || line.startsWith('#')) {
        continue;
      }

      try {
        result.push(RewriteRule.parseLine(line));
      } catch (e) {
        throw new Error(`${path}:${i + 1}: ${RewriteRule.#messageOf(e)}`);
      }
    }

    return result;
  }

  /**
   * Parses one rule.
   *
   * @param {string} line The rule, `<name>: s/<pattern>/<replacement>/<flags>`.
   * @returns {RewriteRule} The rule.
   * @throws {Error} Thrown if the line is not a rule.
   */
  static parseLine(line) {
    const match = RewriteRule.#LINE_REGEX.exec(line);

    if ((match === null) || (match[2].length === 0)) {
      throw new Error(`Expected \`<name>: s/<pattern>/<replacement>/<flags>\`: ${line}`);
    }

    return RewriteRule.parseSubstitution(match[1], `s${match[2]}`);
  }

  /**
   * Parses a pattern written as `/<pattern>/<flags>`: a JavaScript regular
   * expression, with `/` inside it written as `\/`, and its flags, other than
   * `g` and `y`, which a pattern that is only tested for a match has no use
   * for.
   *
   * @param {string} text The pattern, as written.
   * @returns {RegExp} The pattern.
   * @throws {Error} Thrown if the text is not a pattern.
   */
  static parsePattern(text) {
    const parts = text.startsWith('/')
      ? RewriteRule.#split(text.slice(1), '/')
      : [];

    if (parts.length !== 2) {
      throw new Error(`Expected \`/<pattern>/<flags>\`: ${text}`);
    } else if (/[gy]/.test(parts[1])) {
      throw new Error(`A pattern takes no \`g\` or \`y\` flag: ${text}`);
    }

    try {
      return new RegExp(parts[0], parts[1]);
    } catch (e) {
      throw new Error(`Bad pattern or flags: ${RewriteRule.#messageOf(e)}`);
    }
  }

  /**
   * Parses a substitution, `s/<pattern>/<replacement>/<flags>`, as a rule of
   * the given name.
   *
   * @param {string} name The name.
   * @param {string} text The substitution.
   * @returns {RewriteRule} The rule.
   * @throws {Error} Thrown if the text is not a substitution.
   */
  static parseSubstitution(name, text) {
    if (!/^s./s.test(text)) {
      throw new Error(`Expected \`s/<pattern>/<replacement>/<flags>\`: ${text}`);
    }

    const delimiter = text[1];
    const parts     = RewriteRule.#split(text.slice(2), delimiter);

    if (parts.length !== 3) {
      throw new Error(`Expected three \`${delimiter}\`s after \`s\`: ${text}`);
    }

    const [pattern, replacement, flags] = parts;
    let   regex;

    try {
      regex = new RegExp(pattern, flags);
    } catch (e) {
      throw new Error(`Bad pattern or flags in \`${name}\`: ${RewriteRule.#messageOf(e)}`);
    }

    return new RewriteRule(name,
      regex, replacement.replaceAll(`\\${delimiter}`, delimiter));
  }

  /**
   * Gets the message of a thrown value.
   *
   * @param {*} thrown The thrown value.
   * @returns {string} Its message, or the value as a string if it is not an
   *   `Error`.
   */
  static #messageOf(thrown) {
    return (thrown instanceof Error) ? thrown.message : String(thrown);
  }

  /**
   * Splits text at each delimiter not written with a backslash before it.
   *
   * @param {string} text The text.
   * @param {string} delimiter The delimiter.
   * @returns {Array<string>} The parts, the escapes kept as written.
   */
  static #split(text, delimiter) {
    const result = [];
    let   part   = '';

    for (let i = 0; i < text.length; i++) {
      const c = text[i];

      if ((c === '\\') && (i + 1 < text.length)) {
        part += c + text[i + 1];
        i++;
      } else if (c === delimiter) {
        result.push(part);
        part = '';
      } else {
        part += c;
      }
    }

    result.push(part);
    return result;
  }

  static {
    Object.freeze(this);
  }
}
