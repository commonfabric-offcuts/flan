import { FlanArgError, FlanSyntaxError } from '@this/error';
import { BaseTokenizer } from '@this/lexer';
import { TextBuilder } from '@this/text-syntax';

/**
 * @typedef {{ text: string, blankLineAfter: boolean, commentAfter: boolean,
 *   endAfter: boolean }} DocComment
 * A doc comment, as read: its text, and what lies between its closing dashes
 * and what follows them (the next token), for the parser to check its
 * attachment: whether that has a blank line in it (two or more line
 * breaks), whether a comment is the first thing after the whitespace, and
 * whether the text ends there.
 */

/**
 * Tokenizer for a doc comment, per the manual's Flan page, for
 * `StatementTokenizer`, which makes the `docComment` token of what {@link
 * #readDocComment} reads. A doc comment is laid out as a multi-line string
 * is, with dashes in place of quotes: it opens with a run of three or more
 * `-`, which ends its line; its content lines run up to the first line
 * which begins, after its indentation, with a run of as many dashes as the
 * opening run, which closes it; and that indentation is taken off each
 * content line, a line which does not begin with it being a syntax error
 * unless it holds nothing but spaces and tabs. Unlike a string's, its text
 * is raw: there are no escapes, a `\` stands for itself, and no `-` before
 * the closing run takes off the last newline (a `-` is a dash). Its text is
 * each content line's, each followed by a newline.
 */
export class DocCommentTokenizer extends BaseTokenizer {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Reads a doc comment, with the stream at the first `-` of its opening
   * run (of three or more), through its closing run, where it leaves the
   * stream; and notes what lies between there and the next token, without
   * consuming it.
   *
   * @returns {DocComment} The doc comment.
   * @throws {FlanArgError} Thrown if the stream is not at three dashes.
   * @throws {FlanSyntaxError} Thrown if the opening run is not the last
   *   thing on its line, a line begins with more dashes than the opening
   *   run has, a line with text does not begin with the closing line's
   *   indentation, a line has a control character other than a tab, or the
   *   text ends before the closing run.
   */
  readDocComment() {
    const stream = this._prot_stream;

    if (!stream.startsWith('---')) {
      throw FlanArgError.streamNotAt('three dashes');
    }

    const count = this._prot_scanRun(DocCommentTokenizer.#DASHES_RUN_REGEX)
      .length;

    if (!this.#scanLineBreak()) {
      throw (stream.peek() === '')
        ? FlanSyntaxError.docCommentUnterminated(stream.location)
        : FlanSyntaxError.expected(
          'a line break after the opening dashes of a doc comment',
          stream.location);
    }

    const mark        = stream.mark();
    const indentation = this.#scanToClosingRun(count);
    const builder     = new TextBuilder();

    mark.reset();

    for (;;) {
      const position = stream.position;
      const leading  =
        this._prot_scanRun(DocCommentTokenizer.#INDENTATION_RUN_REGEX);
      const leadAt   = stream.position;
      let   lead     = '';

      if (stream.peek() === '-') {
        const dashes =
          this._prot_scanRun(DocCommentTokenizer.#DASHES_RUN_REGEX);

        if (dashes.length === count) {
          break;
        } else if (dashes.length > count) {
          throw FlanSyntaxError.docCommentDashes(
            dashes.length, count, stream.locationAt(leadAt));
        }

        lead = dashes;
      }

      // With no closing run ahead, a problem ends the read at this line or a
      // later one, and no line is checked against an indentation.
      if (indentation !== null) {
        if (leading.startsWith(indentation)) {
          if (leading.length !== indentation.length) {
            lead = `${leading.slice(indentation.length)}${lead}`;
          }
        } else {
          // A line of nothing but whitespace need not begin with the
          // indentation, and one that does not is an empty line.
          const next = (lead === '') ? stream.peek() : '-';

          if ((next !== '\n') && (next !== '\r')) {
            throw FlanSyntaxError.docCommentIndentation(
              stream.locationAt(position));
          }
        }
      }

      builder.add(lead);
      this.#scanLineRest(builder);
      builder.add('\n');
    }

    return { text: builder.text, ...this.#gapAfter() };
  }

  /**
   * Notes what lies between the stream's position (just past a doc
   * comment's closing run) and the next token, without consuming it.
   *
   * @returns {{ blankLineAfter: boolean, commentAfter: boolean,
   *   endAfter: boolean }} What it is (see {@link DocComment}).
   */
  #gapAfter() {
    const stream = this._prot_stream;
    const mark   = stream.mark();
    let   breaks = 0;

    for (;;) {
      stream.skipRun(DocCommentTokenizer.#INDENTATION_RUN_REGEX);

      if (this.#scanLineBreak()) {
        breaks++;
      } else {
        break;
      }
    }

    const c            = stream.peek();
    const commentAfter = (c === '/')
      && ((stream.peek(1) === '/') || (stream.peek(1) === '*'));
    const endAfter     = (c === '');

    mark.reset();

    return { blankLineAfter: (breaks >= 2), commentAfter, endAfter };
  }

  /**
   * Scans ahead from the start of the first content line of a doc comment to
   * its closing run, for the closing line's indentation: the spaces and tabs
   * before the closing run. This looks only at how each line begins: the
   * problems within lines are left for the read of the content lines to
   * report, in order.
   *
   * @param {number} count How many dashes the opening run has.
   * @returns {?string} The indentation of the closing line, or `null` if
   *   there is none ahead: a line begins with a longer run of dashes first,
   *   or the text ends.
   */
  #scanToClosingRun(count) {
    const stream = this._prot_stream;

    for (;;) {
      const indentation =
        this._prot_scanRun(DocCommentTokenizer.#INDENTATION_RUN_REGEX);

      if (stream.peek() === '-') {
        const dashes =
          this._prot_scanRun(DocCommentTokenizer.#DASHES_RUN_REGEX);

        if (dashes.length >= count) {
          return (dashes.length === count) ? indentation : null;
        }
      }

      stream.skipRun(DocCommentTokenizer.#LINE_RUN_REGEX);

      if (!this.#scanLineBreak()) {
        return null;
      }
    }
  }

  /**
   * Scans the rest of a content line of a doc comment, through its line
   * break: the characters which stand for themselves, everything but a line
   * break and a control character other than a tab. Their text goes into the
   * given builder, with no newline for the line break.
   *
   * @param {TextBuilder} builder Where the text goes.
   * @throws {FlanSyntaxError} Thrown at the end of the text, or at a control
   *   character other than a tab.
   */
  #scanLineRest(builder) {
    const stream = this._prot_stream;

    builder.add(this._prot_scanRun(DocCommentTokenizer.#LINE_CHARS_RUN_REGEX));

    if (this.#scanLineBreak()) {
      return;
    }

    const c = stream.peek();

    if (c === '') {
      throw FlanSyntaxError.docCommentUnterminated(stream.location);
    }

    throw FlanSyntaxError.docCommentControlCharacter(
      c.charCodeAt(0), stream.location);
  }

  /**
   * Consumes a line break (`\n`, `\r`, or `\r\n` as one), if the stream is
   * at one.
   *
   * @returns {boolean} Whether it was.
   */
  #scanLineBreak() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '\n') {
      stream.advance();
    } else if (c === '\r') {
      stream.advance((stream.peek(1) === '\n') ? 2 : 1);
    } else {
      return false;
    }

    return true;
  }

  //
  // Static members
  //

  /** @type {RegExp} Run regex for a run of dashes. */
  static #DASHES_RUN_REGEX = /-*/y;

  /** @type {RegExp} Run regex for a line's indentation: spaces and tabs. */
  static #INDENTATION_RUN_REGEX = /[\t ]*/y;

  /**
   * @type {RegExp} Run regex for the characters of a content line which
   * stand for themselves: all but a line break and a control character
   * other than a tab.
   */
  static #LINE_CHARS_RUN_REGEX = /[\t -~\u0080-\uffff]*/y;

  /** @type {RegExp} Run regex for the rest of a line. */
  static #LINE_RUN_REGEX = /[^\n\r]*/y;

  static {
    Object.freeze(this);
  }
}
