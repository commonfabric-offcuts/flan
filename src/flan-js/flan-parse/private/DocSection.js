import { FlanSyntaxError } from '@this/error';
import { VarRef } from '@this/flan-ast';

/** @typedef {import('@this/flan-ast').Arg} Arg */

/**
 * @typedef {(line: number, column: number) => object} DocLocator
 * What locates a place in a doc comment's text, for a syntax error: by its
 * line, counted from 0, and its column in that line, counted from 0 in UTF-16
 * code units, gives the location in the program's text.
 */

/**
 * @typedef {'constructor'|'voidResultGuard'|'noResult'|'voidBody'} VoidReason
 * Why the parse can tell that a function always produces `void`: it is a
 * constructor, its result guard is `:: void`, its body is a block with no
 * result which does not plainly throw, or its body is `void`.
 */

/**
 * @typedef {{ rest: string, line: number, more: Array<string> }} DocEntry
 * An entry of `* args:`, as read: what follows its `* ` on its first line,
 * that line, and the lines of its text after the first, without their
 * indentation.
 */

/**
 * The `* args:` and `* returns:` section of a function's doc comment, per
 * the manual's page on doc comments, as read from the doc comment's text:
 * from its first line outside a fenced code block which begins with
 * `* args:` or `* returns:` to its end. `* args:` (with nothing after it on
 * its line) has an entry for each argument the function binds,
 * `* <name>: <text>` indented by two spaces, whose text goes on in the lines
 * after it which are indented by four; `* returns: <text>` documents the
 * function's result, whose text goes on in the lines after it which are
 * indented by two. Each is optional, and `* args:` comes first. A blank line
 * may stand anywhere in the section.
 *
 * {@link DocSection.fromText} reads a section and checks its form; {@link
 * #checkArgs} and {@link #checkReturns} check it against the function it
 * documents, each as soon as the parse has what it checks.
 */
export class DocSection {
  /**
   * @type {?string} The doc comment's text before the section, without the
   * blank lines which end it, or `null` if there is none.
   */
  #prose;

  /**
   * @type {?Array<DocEntry>} The entries of `* args:`, or `null` if the
   * section has no `* args:`.
   */
  #args;

  /** @type {number} The line of `* args:`, if the section has one. */
  #argsLine;

  /** @type {?number} The line of `* returns:`, or `null` if none. */
  #returnsLine;

  /** @type {?string} The text of `* returns:`, or `null` if none. */
  #returns;

  /** @type {DocLocator} What locates a place in the text. */
  #locate;

  /**
   * Constructs an instance. Use {@link DocSection.fromText}.
   *
   * @param {?string} prose The text before the section, if any.
   * @param {?Array<DocEntry>} args The entries of `* args:`, or `null` for
   *   none.
   * @param {number} argsLine The line of `* args:`, if any.
   * @param {?number} returnsLine The line of `* returns:`, or `null`.
   * @param {?string} returns The text of `* returns:`, or `null`.
   * @param {DocLocator} locate What locates a place in the text.
   */
  constructor(prose, args, argsLine, returnsLine, returns, locate) {
    this.#prose       = prose;
    this.#args        = args;
    this.#argsLine    = argsLine;
    this.#returnsLine = returnsLine;
    this.#returns     = returns;
    this.#locate      = locate;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The doc comment's text before the section, without
   * the blank lines which end it, or `null` if there is none.
   */
  get prose() {
    return this.#prose;
  }

  /**
   * @returns {?string} The text of `* returns:`, a line of it followed by a
   * newline each, or `null` if the section has none.
   */
  get returns() {
    return this.#returns;
  }

  /**
   * Checks the section's `* args:`, if it has one, against the function's
   * argument declarations: it must list each argument which binds a name, in
   * order, by that name (as a reference to it is written), and no other.
   * Gives the doc comments' text of the arguments, by the entries.
   *
   * @param {ReadonlyArray<Arg>} args The function's argument declarations.
   * @returns {?Array<?string>} The text of each argument's entry, `null` for
   *   a placeholder; or `null` if the section has no `* args:`.
   * @throws {FlanSyntaxError} Thrown if `* args:` does not fit the
   *   arguments.
   */
  checkArgs(args) {
    const entries = this.#args;

    if (entries === null) {
      return null;
    }

    const named = args.filter((a) => a.name !== null);

    if (named.length === 0) {
      throw FlanSyntaxError.docSectionNoArgs(this.#locate(this.#argsLine, 2));
    }

    const names = named.map((a) => VarRef.referenceTextOf(
      /** @type {string} */ (a.name)));
    /** @type {Array<string>} */
    const texts = [];

    for (const [at, { rest, line, more }] of entries.entries()) {
      const name = names[at];

      if (name === undefined) {
        throw FlanSyntaxError.docSectionExtraEntry(DocSection.#entryName(rest),
          VarRef.variableTextOf(/** @type {string} */ (named.at(-1)?.name)),
          this.#locate(line, 4));
      } else if (!rest.startsWith(`${name}:`)) {
        throw this.#nameError(named[at], names, at, rest, line);
      }

      const firstLine = DocSection.#trimmed(rest.slice(name.length + 1));

      if (firstLine === '') {
        throw FlanSyntaxError.docSectionNoText(name,
          this.#locate(line, 4 + rest.length));
      }

      texts.push(`${[firstLine, ...more].join('\n')}\n`);
    }

    if (entries.length < names.length) {
      throw FlanSyntaxError.docSectionMissingArg(names[entries.length],
        this.#locate(this.#argsLine, 2));
    }

    let next = 0;

    return args.map((a) => ((a.name === null) ? null : texts[next++]));
  }

  /**
   * Checks the section's `* returns:`, if it has one, against what the parse
   * can tell of the function's result: it may have one only if the parse
   * cannot tell that the function always produces `void`.
   *
   * @param {?VoidReason} voidReason Why the function always produces `void`,
   *   if the parse can tell that it does, or `null`.
   * @throws {FlanSyntaxError} Thrown if `* returns:` documents a result the
   *   function never has.
   */
  checkReturns(voidReason) {
    if ((this.#returnsLine !== null) && (voidReason !== null)) {
      throw FlanSyntaxError.docSectionVoidReturns(voidReason,
        this.#locate(this.#returnsLine, 2));
    }
  }

  /**
   * Makes the error for an entry of `* args:` which does not begin with the
   * name of the argument in its place and a `:`, with what can be told of
   * the mistake: that the entry names that argument, but not as
   * `* <name>: ` (with a space before the name, or none or a space between it
   * and its `:`); that it writes the argument as its declaration does, with
   * its `?`, `...`, or keyword; or that it names an argument which has an
   * entry already, or one which comes later.
   *
   * @param {Arg} arg The argument in the entry's place.
   * @param {Array<string>} names The names of the arguments which bind one,
   *   in order.
   * @param {number} at The entry's index.
   * @param {string} rest What follows the entry's `* `.
   * @param {number} line The entry's line.
   * @returns {FlanSyntaxError} The error.
   */
  #nameError(arg, names, at, rest, line) {
    const name    = names[at];
    const written = DocSection.#trimmed(rest);
    const after   = written.slice(name.length);

    if (written.startsWith(name)
        && ((after === '') || /^[\t :]/.test(after))) {
      return FlanSyntaxError.docSectionEntryForm(
        VarRef.variableTextOf(/** @type {string} */ (arg.name)), name,
        this.#locate(line, 2));
    }

    const got     = DocSection.#entryName(rest);
    const bare    = DocSection.#bareName(got);
    const gotAt   = names.indexOf(got);
    /** @type {?('bare'|'key'|'later'|'again')} */
    let   why     = null;

    if ((bare === name) && (got !== name)) {
      why = 'bare';
    } else if ((arg.key !== null) && (got === arg.key)) {
      why = 'key';
    } else if (gotAt > at) {
      why = 'later';
    } else if (gotAt >= 0) {
      why = 'again';
    }

    return FlanSyntaxError.docSectionWrongArg(name, got, why,
      this.#locate(line, 4));
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} The start of a line which begins a section: `* args:` or
   * `* returns:` at the start of the text or after a newline. (A doc
   * comment's text has no other line break, and so no `m` flag, under which
   * `^` would match after U+2028 and U+2029 too.)
   */
  static #START_REGEX = /(?:^|\n)\* (?:args|returns):/;

  /**
   * @type {RegExp} The start of a line which begins or ends a fenced code
   * block: up to three spaces, then three or more backticks or tildes.
   */
  static #FENCE_REGEX = /(?:^|\n) {0,3}(?:```|~~~)/;

  /** @type {RegExp} A line of a section's own: `* args:` or `* returns:`. */
  static #PART_REGEX = /^\* (args|returns):([^\n]*)$/;

  /** @type {RegExp} A blank line: nothing but spaces and tabs. */
  static #BLANK_REGEX = /^[\t ]*$/;

  /**
   * @type {RegExp} The prefix of an argument's form which an entry names it
   * without: `...:` (the keyword rest argument), `...`, `:?` and `:` (the
   * shorthand keyword argument), or `?`, with any spaces and tabs after it.
   */
  static #PREFIX_REGEX = /^(?:\.\.\.:?|:\??|\?)[\t ]*/;

  /**
   * @type {RegExp} A name written `#ident("...")`. (Under the `s` flag, a `\`
   * may be before U+2028 or U+2029 too.)
   */
  static #IDENT_FORM_REGEX =
    /^#ident[\t ]*\([\t ]*"(?:[^"\\]|\\.)*"[\t ]*\)/s;

  /**
   * Reads the section of a doc comment's text, if it has one, and checks
   * its form.
   *
   * @param {string} text The doc comment's text.
   * @param {DocLocator} locate What locates a place in the text.
   * @returns {?DocSection} The section, or `null` if the text has none.
   * @throws {FlanSyntaxError} Thrown if the section is ill-formed.
   */
  static fromText(text, locate) {
    const start = DocSection.#startOf(text);

    if (start < 0) {
      return null;
    }

    const lines = text.slice(start).split('\n');
    const first = text.slice(0, start).split('\n').length - 1;

    // The text ends with a newline, so the split ends with an empty string.
    lines.pop();

    /** @type {?Array<DocEntry>} */
    let   args         = null;
    let   argsLine     = 0;
    /** @type {?number} */
    let   returnsLine  = null;
    /** @type {Array<string>} */
    const returnsLines = [];
    // The lines after the first of the part being read (an entry of
    // `* args:`, or `* returns:`), if any, and their indentation; and how
    // many blank lines have come since the last line of text.
    /** @type {?Array<string>} */
    let   partLines    = null;
    let   indentation  = 0;
    let   blanks       = 0;

    for (const [index, lineText] of lines.entries()) {
      const line = first + index;

      if (DocSection.#BLANK_REGEX.test(lineText)) {
        blanks++;
        continue;
      }

      const spaces = lineText.length - lineText.replace(/^ +/, '').length;
      const part   = (spaces === 0)
        ? DocSection.#PART_REGEX.exec(lineText)
        : null;

      if (part !== null) {
        const [, word, after] = part;

        partLines = null;
        blanks    = 0;

        if (word === 'args') {
          if ((args !== null) || (returnsLine !== null)) {
            throw FlanSyntaxError.docSectionPartOrder(word, locate(line, 2));
          } else if (!DocSection.#BLANK_REGEX.test(after)) {
            throw FlanSyntaxError.docSectionArgsText(locate(line,
              lineText.length - after.replace(/^[\t ]+/, '').length));
          }

          args     = [];
          argsLine = line;
        } else {
          if (returnsLine !== null) {
            throw FlanSyntaxError.docSectionPartOrder(word, locate(line, 2));
          } else if (DocSection.#BLANK_REGEX.test(after)) {
            throw FlanSyntaxError.docSectionNoText(null,
              locate(line, lineText.length));
          }

          returnsLine = line;
          returnsLines.push(DocSection.#trimmed(after));
          partLines   = returnsLines;
          indentation = 2;
        }
      } else if ((args !== null) && (returnsLine === null) && (spaces === 2)
          && lineText.startsWith('* ', 2)) {
        // An entry of `* args:`.
        partLines   = [];
        blanks      = 0;
        indentation = 4;
        args.push({ rest: lineText.slice(4), line, more: partLines });
      } else if ((partLines !== null) && (spaces >= indentation)) {
        // A line of the text of the part being read.
        for (; blanks > 0; blanks--) {
          partLines.push('');
        }

        partLines.push(lineText.slice(indentation).replace(/[\t ]+$/, ''));
      } else if (lineText[spaces] === '\t') {
        throw FlanSyntaxError.docSectionTab(locate(line, spaces));
      } else if (spaces === 0) {
        throw FlanSyntaxError.docSectionNotLast(locate(line, 0));
      } else {
        throw (returnsLine !== null)
          ? FlanSyntaxError.docSectionReturnsIndentation(locate(line, 0))
          : FlanSyntaxError.docSectionEntryExpected(partLines !== null,
            locate(line, spaces));
      }
    }

    const prose = text.slice(0, start).replace(/\n(?:[\t ]*\n)*$/, '\n');

    return new DocSection(
      (/^[\t\n ]*$/.test(prose) ? null : prose), args, argsLine, returnsLine,
      ((returnsLine === null) ? null : `${returnsLines.join('\n')}\n`),
      locate);
  }

  /**
   * Gets a name an entry of `* args:` gives without the prefix of an
   * argument's form (see {@link #PREFIX_REGEX}).
   *
   * @param {string} name The name, as written.
   * @returns {string} The name without its prefix.
   */
  static #bareName(name) {
    return name.replace(DocSection.#PREFIX_REGEX, '');
  }

  /**
   * Gets the name an entry of `* args:` gives, as written: what follows its
   * `* `, past any prefix of an argument's form (see
   * {@link #PREFIX_REGEX}), up to its first `:`, space, or tab, or else a
   * whole `#ident("...")`.
   *
   * @param {string} rest What follows the entry's `* `.
   * @returns {string} The name, as written.
   */
  static #entryName(rest) {
    const written = rest.replace(/^[\t ]+/, '');
    const prefix  = DocSection.#PREFIX_REGEX.exec(written)?.[0] ?? '';
    const after   = written.slice(prefix.length);
    const ident   = DocSection.#IDENT_FORM_REGEX.exec(after);
    const name    = (ident === null) ? after.split(/[\t :]/)[0] : ident[0];

    return `${prefix}${name}`;
  }

  /**
   * Finds where a doc comment's text begins a section, if anywhere: its
   * first line which begins with `* args:` or `* returns:`, but for one in a
   * fenced code block (from a line of three or more backticks or tildes,
   * after up to three spaces, through a line of as many or more of the same
   * after up to three spaces, with nothing else but spaces and tabs).
   *
   * @param {string} text The doc comment's text.
   * @returns {number} The index of the line's start, or `-1` if there is none.
   */
  static #startOf(text) {
    const found = DocSection.#START_REGEX.exec(text);

    if (found === null) {
      return -1;
    }

    const start = (found[0][0] === '\n') ? (found.index + 1) : found.index;

    if (!DocSection.#FENCE_REGEX.test(text.slice(0, start))) {
      return start;
    }

    // A fence comes before it: go a line at a time.
    /** @type {?string} */
    let fence = null;
    let at    = 0;

    while (at < text.length) {
      const end  = text.indexOf('\n', at);
      const line = text.slice(at, end);
      const run  = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? null;

      if (fence !== null) {
        if ((run !== null) && (run[0] === fence[0])
            && (run.length >= fence.length)
            && /^[\t ]*$/.test(line.slice(line.indexOf(run) + run.length))) {
          fence = null;
        }
      } else if (run !== null) {
        fence = run;
      } else if (/^\* (?:args|returns):/.test(line)) {
        return at;
      }

      at = end + 1;
    }

    return -1;
  }

  /**
   * Gets a string without the spaces and tabs at its ends.
   *
   * @param {string} string The string.
   * @returns {string} The string, trimmed.
   */
  static #trimmed(string) {
    return string.replace(/^[\t ]+|[\t ]+$/g, '');
  }

  static {
    Object.freeze(this);
  }
}
