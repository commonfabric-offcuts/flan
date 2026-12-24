import { FlanArgError } from '@this/error';

import { IntfOutputSink } from '#x/IntfOutputSink';
import { SpanKind } from '#x/SpanKind';

/**
 * An output sink that passes what it is given on to another sink, up to a limit
 * on the length of the text and another on its lines, and at the first piece
 * which would go past either, calls a breaker: a function which does not
 * return, but throws what its maker catches around the whole write. So the
 * writer stops wherever it is, and does not itself know that there is a limit.
 *
 * What is passed on is whole pieces only, never part of one, since part of a
 * number or of a string would read as another. (A piece is what a call of
 * {@link #emit} is given, or a group of {@link #emitLines}.) Whitespace is held
 * until the piece after it, so that what is passed on before the breaker is
 * called does not end with any; {@link #end} passes on what is held at the end
 * of a text which is within the limit.
 *
 * @implements {IntfOutputSink}
 */
export class LimitSink {
  /** @type {IntfOutputSink} Where the text goes. */
  #out;

  /** @type {number} How many more code points may be passed on. */
  #room;

  /** @type {number} How many more line ends may be passed on. */
  #lineRoom;

  /**
   * @type {(limit: string) => never} Function called at a limit, which throws.
   */
  #breaker;

  /**
   * @type {Array<[?SpanKind, string]>} The whitespace held: each piece's kind
   * and text, or for a line end, `null` and the next line's indentation.
   */
  #held = [];

  /** @type {number} How many code points are in {@link #held}. */
  #heldLength = 0;

  /** @type {number} How many line ends are in {@link #held}. */
  #heldLines = 0;

  /** @type {boolean} Whether nothing has been passed on. */
  #isEmpty = true;

  /**
   * Constructs an instance.
   *
   * @param {IntfOutputSink} out Where the text goes.
   * @param {number} maxLength The most code points to pass on, a positive
   *   integer, or `Infinity` for no limit. Line ends and indentation count.
   * @param {number} maxLines The most lines to pass on, likewise.
   * @param {(limit: string) => never} breaker Function called in place of
   *   passing on what would go past a limit, with which limit it is,
   *   {@link LimitSink.LENGTH} or {@link LimitSink.LINES} (which it is where
   *   both are passed). It must throw, and the instance is of no more use once
   *   it has.
   */
  constructor(out, maxLength, maxLines, breaker) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    } else if (!LimitSink.#isLimit(maxLength)) {
      throw FlanArgError.mustBeOneOf(
        'maxLength', ['positive integer', 'Infinity']);
    } else if (!LimitSink.#isLimit(maxLines)) {
      throw FlanArgError.mustBeOneOf(
        'maxLines', ['positive integer', 'Infinity']);
    } else if (typeof breaker !== 'function') {
      throw FlanArgError.mustBe('breaker', 'function');
    }

    this.#out      = out;
    this.#room     = maxLength;
    this.#lineRoom = maxLines - 1;
    this.#breaker  = breaker;
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether nothing has been passed on. */
  get isEmpty() {
    return this.#isEmpty;
  }

  /**
   * Passes on a piece of text, or holds it if it is whitespace.
   *
   * @param {SpanKind} kind The text's kind.
   * @param {string} text The text.
   */
  emit(kind, text) {
    const length = LimitSink.#lengthOf(text);

    if (kind === SpanKind.WHITESPACE) {
      this.#held.push([kind, text]);
      this.#heldLength += length;
    } else {
      this.#take(length, 0);
      this.#out.emit(kind, text);
    }
  }

  /**
   * Passes on text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` specifies: all of it at once if it is within
   * the limits, and otherwise a group at a time, up to the one reached.
   *
   * @param {SpanKind} kind The kind of each group.
   * @param {string} text The text, with nothing between its groups: digits, as
   *   those of a `blob`, each character one code point.
   * @param {number} lineLength How many of its characters go on each line, a
   *   multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   */
  emitLines(kind, text, lineLength, groupLength, indentation) {
    if (text === '') {
      return;
    }

    // Each line but the first of its groups has a space before each group, and
    // each line has its end and its indentation.
    const lines  = Math.ceil(text.length / lineLength);
    const groups = Math.ceil(text.length / groupLength);
    const length = text.length + (groups - lines)
      + (lines * (1 + indentation.length));

    if (((this.#heldLength + length) <= this.#room)
        && ((this.#heldLines + lines) <= this.#lineRoom)) {
      this.#take(length, lines);
      this.#out.emitLines(kind, text, lineLength, groupLength, indentation);
      return;
    }

    for (let at = 0; at < text.length; at += groupLength) {
      if ((at % lineLength) === 0) {
        this.newline(indentation);
      } else {
        this.emit(SpanKind.WHITESPACE, ' ');
      }

      this.emit(kind, text.slice(at, at + groupLength));
    }
  }

  /**
   * Ends the text, all of it being within the limit but for the whitespace
   * which is held: passes that on, or calls the breaker if it is not.
   */
  end() {
    this.#take(0, 0);
  }

  /**
   * Holds a line end, and the next line's indentation.
   *
   * @param {string} indentation The indentation, which may be empty.
   */
  newline(indentation) {
    this.#held.push([null, indentation]);
    this.#heldLength += 1 + indentation.length;
    this.#heldLines++;
  }

  /**
   * Makes ready to pass on text of a given length: calls the breaker if the
   * text would go past a limit, with what is held before it, and otherwise
   * passes on what is held.
   *
   * @param {number} length The length, in code points.
   * @param {number} lines How many line ends are in the text.
   */
  #take(length, lines) {
    const total      = this.#heldLength + length;
    const totalLines = this.#heldLines + lines;

    if (totalLines > this.#lineRoom) {
      this.#breaker(LimitSink.LINES);
    } else if (total > this.#room) {
      this.#breaker(LimitSink.LENGTH);
    }

    this.#room -= total;
    this.#lineRoom -= totalLines;
    this.#isEmpty = false;

    if (this.#held.length !== 0) {
      for (const [kind, text] of this.#held) {
        if (kind === null) {
          this.#out.newline(text);
        } else {
          this.#out.emit(kind, text);
        }
      }

      this.#held       = [];
      this.#heldLength = 0;
      this.#heldLines  = 0;
    }
  }

  //
  // Static members
  //

  /** @type {string} The limit on the length, as a breaker is given it. */
  static LENGTH = 'length';

  /** @type {string} The limit on the lines, as a breaker is given it. */
  static LINES = 'lines';

  /** @type {RegExp} Matcher for a surrogate pair. */
  static #PAIR_REGEX = /[\ud800-\udbff][\udc00-\udfff]/;

  /**
   * Indicates whether an argument is a limit.
   *
   * @param {number} value The argument.
   * @returns {boolean} `true` iff it is.
   */
  static #isLimit(value) {
    return (value === Infinity)
      || (Number.isSafeInteger(value) && (value >= 1));
  }

  /**
   * Gets the length of a piece of text, in code points.
   *
   * @param {string} text The text.
   * @returns {number} The length.
   */
  static #lengthOf(text) {
    if ((text.length === 1) || !LimitSink.#PAIR_REGEX.test(text)) {
      return text.length;
    }

    let result = 0;

    for (let i = 0; i < text.length; result++) {
      i += (/** @type {number} */ (text.codePointAt(i)) > 0xffff) ? 2 : 1;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
