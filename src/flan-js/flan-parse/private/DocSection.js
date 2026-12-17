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
 * @typedef {'constructor'|'voidResultType'|'noResult'} VoidReason
 * Why the parse can tell that a function always produces `void`: it is a
 * constructor, its result type is `:: void`, or its body has no result.
 */

/**
 * The `* args:` and `* returns:` section of a function's doc comment, per
 * the manual's page on doc comments, as read from the doc comment's text:
 * from its first line which begins with `* args:` or `* returns:` to its
 * end. `* args:` (with nothing after it on its line) has an entry for each
 * argument the function binds, `* <name>: <text>` indented by two spaces,
 * whose text goes on in the lines after it which are indented by four;
 * `* returns: <text>` documents the function's result, whose text goes on in
 * the lines after it which are indented by two. Each is optional, and
 * `* args:` comes first. A blank line may stand anywhere in the section.
 *
 * {@link DocSection.fromText} reads a section and checks its form; {@link
 * #check} checks it against the function it documents.
 */
export class DocSection {
  /**
   * @type {?string} The doc comment's text before the section, without the
   * blank lines which end it, or `null` if there is none.
   */
  #prose;

  /**
   * @type {?Array<{ rest: string, line: number, more: Array<string> }>} The
   * entries of `* args:`, each what follows its `* ` on its first line, that
   * line, and the lines of its text after the first, without the
   * indentation; or `null` if the section has no `* args:`.
   */
  #args;

  /** @type {number} The line of `* args:`, if the section has one. */
  #argsLine;

  /** @type {?number} The line of `* returns:`, or `null` if none. */
  #returnsLine;

  /** @type {DocLocator} What locates a place in the text. */
  #locate;

  /**
   * Constructs an instance. Use {@link DocSection.fromText}.
   *
   * @param {?string} prose The text before the section, if any.
   * @param {?Array<{ rest: string, line: number, more: Array<string> }>}
   *   args The entries of `* args:`, or `null` for none.
   * @param {number} argsLine The line of `* args:`, if any.
   * @param {?number} returnsLine The line of `* returns:`, or `null`.
   * @param {DocLocator} locate What locates a place in the text.
   */
  constructor(prose, args, argsLine, returnsLine, locate) {
    this.#prose       = prose;
    this.#args        = args;
    this.#argsLine    = argsLine;
    this.#returnsLine = returnsLine;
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
   * Checks the section against the function it documents: its `* args:`, if
   * it has one, must list each argument which binds a name, in order, by
   * that name (as a reference to it is written), and no other; and it may
   * have `* returns:` only if the parse cannot tell that the function always
   * produces `void`. Gives the doc comments' text of the arguments, by the
   * section's entries.
   *
   * @param {ReadonlyArray<Arg>} args The function's argument declarations.
   * @param {?VoidReason} voidReason Why the function always produces `void`,
   *   if the parse can tell that it does, or `null`.
   * @returns {?Array<?string>} The text of each argument's entry, `null` for
   *   a placeholder; or `null` if the section has no `* args:`.
   * @throws {FlanSyntaxError} Thrown if the section does not fit the
   *   function.
   */
  check(args, voidReason) {
    if ((this.#returnsLine !== null) && (voidReason !== null)) {
      throw FlanSyntaxError.docSectionVoidReturns(voidReason,
        this.#locate(this.#returnsLine, 2));
    }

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
          /** @type {string} */ (names.at(-1)), this.#locate(line, 4));
      } else if (!rest.startsWith(`${name}:`)) {
        throw this.#nameError(named[at], names, at, rest, line);
      }

      const firstLine = rest.slice(name.length + 1).trim();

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
   * Makes the error for an entry of `* args:` which names another argument
   * than the one in its place, with what can be told of the mistake: that
   * the entry writes the argument as its declaration does, with its `?`,
   * `...`, or keyword; or that it names an argument listed already, or one
   * which comes later.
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
    const name     = names[at];
    const got      = DocSection.#entryName(rest);
    const location = this.#locate(line, 4);
    const bare     = got.replace(/^(?:\?|\.\.\.:?)[ \t]*/, '');
    /** @type {?('bare'|'key'|'later'|'again')} */
    let   why      = null;

    if ((bare === name) && (got !== name)) {
      why = 'bare';
    } else if ((arg.key !== null) && (got === arg.key)) {
      why = 'key';
    } else if (names.indexOf(got) > at) {
      why = 'later';
    } else if (names.indexOf(got) >= 0) {
      why = 'again';
    }

    return FlanSyntaxError.docSectionWrongArg(name, got, why, location);
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} The start of a section: a line which begins with
   * `* args:` or `* returns:`.
   */
  static #START_REGEX = /^\* (?:args|returns):/m;

  /** @type {RegExp} A line of a section's own: `* args:` or `* returns:`. */
  static #PART_REGEX = /^\* (args|returns):(.*)$/;

  /** @type {RegExp} A blank line: nothing but spaces and tabs. */
  static #BLANK_REGEX = /^[\t ]*$/;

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
    const startMatch = DocSection.#START_REGEX.exec(text);

    if (startMatch === null) {
      return null;
    }

    const start = startMatch.index;
    const lines = text.slice(start).split('\n');
    const first = text.slice(0, start).split('\n').length - 1;

    // The text ends with a newline, so the split ends with an empty string.
    lines.pop();

    /** @type {?Array<{ rest: string, line: number, more: Array<string> }>} */
    let   args        = null;
    let   argsLine    = 0;
    /** @type {?number} */
    let   returnsLine = null;
    // The lines after the first of the part being read (an entry of
    // `* args:`, or `* returns:`), if any, and their indentation; and how
    // many blank lines have come since the last line of text.
    /** @type {?Array<string>} */
    let   partLines   = null;
    let   indentation = 0;
    let   blanks      = 0;
    const endPart = () => {
      partLines = null;
      blanks    = 0;
    };

    for (const [index, lineText] of lines.entries()) {
      const line = first + index;

      if (DocSection.#BLANK_REGEX.test(lineText)) {
        blanks++;
        continue;
      }

      const spaces = lineText.length - lineText.replace(/^ +/, '').length;

      if (spaces === 0) {
        const part = DocSection.#PART_REGEX.exec(lineText);

        if (part === null) {
          throw FlanSyntaxError.docSectionNotLast(locate(line, 0));
        }

        const [, word, after] = part;

        endPart();

        if (word === 'args') {
          if ((args !== null) || (returnsLine !== null)) {
            throw FlanSyntaxError.docSectionPartOrder(word, locate(line, 2));
          } else if (!DocSection.#BLANK_REGEX.test(after)) {
            throw FlanSyntaxError.docSectionArgsText(
              locate(line, lineText.length - after.trimStart().length));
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
          partLines   = [];
          indentation = 2;
        }
      } else if ((returnsLine === null) && (spaces === 2)
          && lineText.startsWith('* ', 2)) {
        // An entry of `* args:`.
        endPart();

        partLines   = [];
        indentation = 4;
        /** @type {*} */ (args).push(
          { rest: lineText.slice(4), line, more: partLines });
      } else if ((partLines !== null) && (spaces >= indentation)) {
        // A line of the text of the part being read.
        for (; blanks > 0; blanks--) {
          partLines.push('');
        }

        partLines.push(lineText.slice(indentation).trimEnd());
      } else {
        throw (returnsLine !== null)
          ? FlanSyntaxError.docSectionReturnsIndentation(locate(line, 0))
          : FlanSyntaxError.docSectionEntryExpected(partLines !== null,
            locate(line, spaces));
      }
    }

    endPart();

    const prose = text.slice(0, start).replace(/\n(?:[\t ]*\n)*$/, '\n');

    return new DocSection(
      (/^[\t\n ]*$/.test(prose) ? null : prose), args, argsLine, returnsLine,
      locate);
  }

  /**
   * Gets the name an entry of `* args:` gives, as written: what follows its
   * `* ` up to its first `:`, or to its first space or tab where there is
   * no `:`.
   *
   * @param {string} rest What follows the entry's `* `.
   * @returns {string} The name, as written.
   */
  static #entryName(rest) {
    const colon = rest.indexOf(':');

    return (colon < 0)
      ? rest.trim().split(/[\t ]/)[0]
      : rest.slice(0, colon).trim();
  }

  static {
    Object.freeze(this);
  }
}
