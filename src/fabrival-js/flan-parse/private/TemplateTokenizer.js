import { FabrivalArgError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer } from '@this/lexer';

/**
 * @typedef {{ count: number, marker: number, multiLine: boolean,
 *   empty: boolean }} TemplateOpener
 * What a template's opening delimiter says: how many backticks it has; the
 * length of its declared hole marker (a multi-line template's run of `$`
 * after its backticks), or `0` for none, in which case the default marker
 * (a lone `$`, with `$$` for a literal `$`) applies; whether it is
 * multi-line (three or more backticks); and whether it is the whole of an
 * empty single-line template (two backticks).
 */
/**
 * @typedef {{ opener: TemplateOpener, atLineStart: boolean,
 *   lineStarts: Array<number> }} TemplateState
 * A template's reading in progress: its opener; for a multi-line template,
 * whether the next character begins a line, and the positions where each
 * content line so far begins (for errors about a line).
 */
/**
 * @typedef {{ text: string, hole: ?{ name: ?string, start: number },
 *   close: ?{ dash: boolean, indentation: string, at: number } }}
 *   TemplatePiece
 * A stretch of a template's literal text, and what ended it: a hole, with
 * its directive name (or `null` for none) and the position its marker
 * starts at, the stream then being just past the hole's `{`; or the
 * template's close, with, for a multi-line template, whether its closing
 * line has a `-`, its indentation, and the position of the `-` or the
 * closing backticks.
 */

/**
 * Tokenizer for the literal text of a template (a backtick-quoted string
 * with holes), at the character level, as `StringTokenizer` reads a string
 * literal. The text is raw: there are no backslash escapes, and the one
 * special character is `$`, which begins a hole (see {@link #readPiece}).
 * The parser reads the holes' contents with the ordinary tokenizer, from
 * where this leaves the stream, and calls back here for the text after each
 * hole. {@link #readOpener} reads the opening delimiter (for
 * `StatementTokenizer`, which makes the `templateOpen` token of it).
 *
 * A single-line template is between single backticks, on one line, and can
 * hold no backtick. A multi-line template opens with a run of three or more
 * backticks, then optionally a declared hole marker (a run of two or more
 * `$`), then a line break; its lines are laid out as a multi-line string's
 * are: the closing line is the first which begins, after its indentation and
 * optionally a `-` (no final newline), with as many backticks as the opening
 * run; that indentation is taken off each content line (see
 * {@link #finishMultiLine}); and a hole spanning lines counts as if its
 * contents were not there.
 */
export class TemplateTokenizer extends BaseTokenizer {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Reads a template's opening delimiter, with the stream at its first
   * backtick: the backticks, and for a multi-line template its declared hole
   * marker, if any, and the line break that ends the opener line.
   *
   * @returns {TemplateOpener} What the opener says.
   * @throws {FabrivalSyntaxError} Thrown if a multi-line template's opener
   *   line holds anything else, or a declared hole marker is a single `$`.
   */
  readOpener() {
    const stream = this._prot_stream;

    if (stream.peek() !== '`') {
      throw FabrivalArgError.streamNotAt('an opening backtick');
    }

    const count = this._prot_scanRun(TemplateTokenizer.#TICKS_RUN_REGEX).length;

    if (count < 3) {
      return Object.freeze(
        { count, marker: 0, multiLine: false, empty: (count === 2) });
    }

    const markerAt = stream.position;
    const marker   =
      this._prot_scanRun(TemplateTokenizer.#DOLLARS_RUN_REGEX).length;

    if (marker === 1) {
      throw FabrivalSyntaxError.templateMarkerTooShort(
        stream.locationAt(markerAt));
    } else if (!this.#scanLineBreak()) {
      throw (stream.peek() === '')
        ? FabrivalSyntaxError.unterminatedTemplate(stream.location)
        : FabrivalSyntaxError.expected(
          'a line break after the opening backticks of a multi-line template',
          stream.location);
    }

    return Object.freeze({ count, marker, multiLine: true, empty: false });
  }

  /**
   * Reads a stretch of a template's literal text, up to a hole or the
   * template's close. With the default marker, `$` and then `{` (or an
   * identifier and then `{`) begins a hole, and `$$` is a literal `$`; any
   * other `$` is literal. With a declared marker of N `$`, the last N `$` of
   * a run of them, right before `{` (or an identifier and then `{`), begin a
   * hole, any before them being literal, and every other `$` is literal.
   *
   * @param {TemplateState} state The template's reading in progress, which
   *   this updates.
   * @returns {TemplatePiece} The text, and what ended it.
   * @throws {FabrivalSyntaxError} Thrown if the template is not as one must
   *   be.
   */
  readPiece(state) {
    return state.opener.multiLine
      ? this.#readMultiLinePiece(state)
      : this.#readSingleLinePiece(state);
  }

  /**
   * Finishes a multi-line template's literal text, once its closing line has
   * been read: takes the closing line's indentation off the start of each
   * content line, as a multi-line string does (a line of nothing but
   * whitespace which does not begin with it being an empty line), and, if
   * the closing line has a `-`, the final newline off its end. The pieces
   * are changed in place.
   *
   * @param {Array<string>} pieces The literal text, as read: a piece before
   *   each hole, and one after the last.
   * @param {TemplateState} state The template's finished reading.
   * @param {{ dash: boolean, indentation: string, at: number }} close What
   *   the closing line says.
   * @throws {FabrivalSyntaxError} Thrown if a content line does not begin
   *   with the closing line's indentation, or a `-` closes a template with no
   *   lines.
   */
  finishMultiLine(pieces, state, close) {
    const stream          = this._prot_stream;
    const { lineStarts }  = state;
    const { indentation } = close;
    let   lineIndex       = 0;

    for (let p = 0; p < pieces.length; p++) {
      const segments = pieces[p].split('\n');
      let   changed  = false;

      for (let s = 0; s < segments.length; s++) {
        if (((s === 0) && (p !== 0)) || (lineIndex >= lineStarts.length)) {
          // A piece's text after a hole continues the hole's line; and the
          // last line break leads to the closing line, which is no content.
          continue;
        }

        const segment = segments[s];

        if (segment.startsWith(indentation)) {
          if (indentation !== '') {
            segments[s] = segment.slice(indentation.length);
            changed     = true;
          }
        } else if ((s !== (segments.length - 1))
            && TemplateTokenizer.#WHITESPACE_REGEX.test(segment)) {
          // A line of nothing but whitespace, which need not begin with the
          // indentation, is an empty line.
          segments[s] = '';
          changed     = true;
        } else {
          throw FabrivalSyntaxError.multiLineTemplateIndentation(
            stream.locationAt(lineStarts[lineIndex]));
        }

        lineIndex++;
      }

      if (changed) {
        pieces[p] = segments.join('\n');
      }
    }

    if (close.dash) {
      if (lineStarts.length === 0) {
        throw FabrivalSyntaxError.multiLineTemplateDashNoLines(
          stream.locationAt(close.at));
      }

      // The last content line's newline, which the `-` takes off.
      const last = pieces.length - 1;

      pieces[last] = pieces[last].slice(0, -1);
    }
  }

  /**
   * Reads a stretch of a single-line template's text.
   *
   * @param {TemplateState} state The template's reading in progress.
   * @returns {TemplatePiece} The text, and what ended it.
   */
  #readSingleLinePiece(state) {
    const stream = this._prot_stream;
    let   text   = '';

    for (;;) {
      text += this._prot_scanRun(TemplateTokenizer.#SINGLE_LINE_RUN_REGEX);

      const c = stream.peek();

      if (c === '`') {
        stream.advance();
        return { text, hole: null, close: { dash: false, indentation: '', at: 0 } };
      } else if (c === '$') {
        const { literal, hole } = this.#scanDollars(state);

        text += literal;

        if (hole !== null) {
          return { text, hole, close: null };
        }
      } else if ((c === '') || (c === '\n') || (c === '\r')) {
        // A single-line template ends on the line it begins on.
        throw FabrivalSyntaxError.unterminatedTemplate(stream.location);
      } else {
        throw FabrivalSyntaxError.templateControlCharacter(
          c.charCodeAt(0), stream.location);
      }
    }
  }

  /**
   * Reads a stretch of a multi-line template's text, line by line: at the
   * start of each line, its indentation, and then either the closing run of
   * backticks (after a `-` or not), which ends the template, or the line's
   * content.
   *
   * @param {TemplateState} state The template's reading in progress.
   * @returns {TemplatePiece} The text, and what ended it.
   */
  #readMultiLinePiece(state) {
    const stream    = this._prot_stream;
    const { count } = state.opener;
    let   text      = '';

    for (;;) {
      if (state.atLineStart) {
        const lineStart = stream.position;
        const leading   =
          this._prot_scanRun(TemplateTokenizer.#INDENTATION_RUN_REGEX);
        const leadAt    = stream.position;
        const hasDash   = (stream.peek() === '-') && (stream.peek(1) === '`');
        let   lead      = leading;

        if (hasDash || (stream.peek() === '`')) {
          if (hasDash) {
            stream.advance();
          }

          const ticks =
            this._prot_scanRun(TemplateTokenizer.#TICKS_RUN_REGEX);

          if (ticks.length === count) {
            return {
              text, hole: null,
              close: { dash: hasDash, indentation: leading, at: leadAt }
            };
          } else if (ticks.length > count) {
            throw FabrivalSyntaxError.multiLineTemplateTicks(
              ticks.length, count, hasDash, stream.locationAt(leadAt));
          }

          lead = `${leading}${hasDash ? '-' : ''}${ticks}`;
        }

        state.lineStarts.push(lineStart);
        state.atLineStart = false;
        text += lead;
      }

      text += this._prot_scanRun(TemplateTokenizer.#MULTI_LINE_RUN_REGEX);

      const c = stream.peek();

      if (c === '$') {
        const { literal, hole } = this.#scanDollars(state);

        text += literal;

        if (hole !== null) {
          return { text, hole, close: null };
        }
      } else if (this.#scanLineBreak()) {
        text += '\n';
        state.atLineStart = true;
      } else if (c === '') {
        throw FabrivalSyntaxError.unterminatedTemplate(stream.location);
      } else {
        throw FabrivalSyntaxError.templateControlCharacter(
          c.charCodeAt(0), stream.location);
      }
    }
  }

  /**
   * Scans text which begins with `$`: a hole's marker and opener, or literal
   * text (see {@link #readPiece}). For a hole, the stream is left just past
   * its `{`; otherwise, just past the literal text.
   *
   * @param {TemplateState} state The template's reading in progress.
   * @returns {{ literal: string, hole: ?{ name: ?string, start: number } }}
   *   The literal text before any hole, and the hole, or `null`.
   */
  #scanDollars(state) {
    const stream = this._prot_stream;
    const marker = state.opener.marker;

    if (marker === 0) {
      const start = stream.position;
      const next  = stream.peek(1);

      if (next === '$') {
        stream.advance(2);
        return { literal: '$', hole: null };
      }

      stream.advance();

      const name = this.#scanHoleOpener();

      return (name === undefined)
        ? { literal: '$', hole: null }
        : { literal: '', hole: { name, start } };
    }

    const run   = this._prot_scanRun(TemplateTokenizer.#DOLLARS_RUN_REGEX);
    const after = stream.position;

    if (run.length >= marker) {
      const name = this.#scanHoleOpener();

      if (name !== undefined) {
        return {
          literal: run.slice(marker),
          hole:    { name, start: after - marker }
        };
      }
    }

    return { literal: run, hole: null };
  }

  /**
   * Scans a hole's opener after its marker, if there is one: `{`, or a
   * directive name (an identifier) and then `{`. If there is none, nothing
   * is consumed.
   *
   * @returns {string|null|undefined} The directive name, `null` for none, or
   *   `undefined` if no hole opener is there.
   */
  #scanHoleOpener() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '{') {
      stream.advance();
      return null;
    } else if (!TemplateTokenizer.#IDENTIFIER_START_REGEX.test(c)) {
      return undefined;
    }

    const mark = stream.mark();
    const name = this._prot_scanRun(TemplateTokenizer.#IDENTIFIER_RUN_REGEX);

    if (stream.peek() === '{') {
      mark.release();
      stream.advance();
      return name;
    }

    mark.reset();
    return undefined;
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

  /** @type {RegExp} Run regex for `$`. */
  static #DOLLARS_RUN_REGEX = /\$*/y;

  /** @type {RegExp} Matcher for the first character of an identifier. */
  static #IDENTIFIER_START_REGEX = /^[A-Za-z_]$/;

  /** @type {RegExp} Run regex for an identifier. */
  static #IDENTIFIER_RUN_REGEX = /[A-Za-z_][0-9A-Za-z_]*/y;

  /**
   * @type {RegExp} Run regex for the whitespace that begins a line of a
   * multi-line template, of which its indentation is made: spaces and tabs.
   */
  static #INDENTATION_RUN_REGEX = /[\t ]*/y;

  /**
   * @type {RegExp} Run regex for the characters that stand for themselves
   * within a line of a multi-line template: all but `$`, a line break, and
   * the ASCII control characters (`U+0000` through `U+001F` and `U+007F`)
   * other than tab. Written as the characters it takes: tab, space through
   * `~` less `$`, and every code unit from `U+0080` on.
   */
  static #MULTI_LINE_RUN_REGEX = /[\t -#%-~\u0080-￿]*/y;

  /**
   * @type {RegExp} Run regex for the characters that stand for themselves in
   * a single-line template: those of {@link #MULTI_LINE_RUN_REGEX} less the
   * backtick.
   */
  static #SINGLE_LINE_RUN_REGEX = /[\t -#%-_a-~\u0080-￿]*/y;

  /** @type {RegExp} Run regex for backticks. */
  static #TICKS_RUN_REGEX = /`*/y;

  /** @type {RegExp} Matcher for text of nothing but spaces and tabs. */
  static #WHITESPACE_REGEX = /^[\t ]*$/;

  /**
   * Makes the state of a template's reading, for {@link #readPiece}, from
   * its opener.
   *
   * @param {TemplateOpener} opener The opener.
   * @returns {TemplateState} The state.
   */
  static stateOf(opener) {
    return { opener, atLineStart: opener.multiLine, lineStarts: [] };
  }

  static {
    Object.freeze(this);
  }
}
